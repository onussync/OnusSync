import assert from 'node:assert/strict';
import test from 'node:test';
import { createWidgetApi, isSessionError, WidgetApiError } from '../src/api/client.ts';
import { parseMessage, parseSession, parseTurn } from '../src/api/parse.ts';
import { CONSENT_TEXT, consentScopeFor, describeAction, describeError } from '../src/chat/copy.ts';
import { createSessionStorage } from '../src/chat/storage.ts';
import { parseWidgetConfig } from '../src/config.ts';
import { INSTALLATION_ID, memoryStore, T0 } from './helpers.mts';

const TOKEN = 'tok_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

function recordingFetch(responder: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const requests: Array<{ url: string; init: RequestInit; headers: Headers }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    requests.push({ url: String(input), init, headers: new Headers(init.headers) });
    return responder(String(input), init);
  }) as typeof fetch;
  return { fetchImpl, requests };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

test('config accepts an installation UUID and a plain HTTP(S) API base only', () => {
  assert.deepEqual(parseWidgetConfig({ installationId: INSTALLATION_ID.toUpperCase(), apiBaseUrl: 'https://api.example.com/' }), {
    installationId: INSTALLATION_ID, apiBaseUrl: 'https://api.example.com',
  });
  assert.equal(parseWidgetConfig({ installationId: INSTALLATION_ID, apiBaseUrl: 'https://example.com/onussync/' }).apiBaseUrl, 'https://example.com/onussync');
  for (const apiBaseUrl of ['javascript:alert(1)', 'ftp://api.example.com', 'https://u:p@api.example.com', 'https://api.example.com/?x=1', 'https://api.example.com/#x', 'api.example.com', undefined]) {
    assert.throws(() => parseWidgetConfig({ installationId: INSTALLATION_ID, apiBaseUrl }), /apiBaseUrl/, String(apiBaseUrl));
  }
  assert.throws(() => parseWidgetConfig({ installationId: 'not-a-uuid', apiBaseUrl: 'https://api.example.com' }), /installationId/);
});

test('the token travels only in the Authorization header; no cookies; keys in Idempotency-Key', async () => {
  const { fetchImpl, requests } = recordingFetch((url) => url.includes('/messages?') ? json({ messages: [], hasMore: false }) : json({
    userMessage: { id: 'u', sequenceNumber: 1, role: 'user', content: 'hi', citations: [], createdAt: 'x' },
    assistantMessage: { id: 'a', sequenceNumber: 2, role: 'assistant', content: 'hello', citations: [], createdAt: 'x' },
    answer: { grounded: false, status: 'completed' }, actions: [], idempotentReplay: false,
  }));
  const api = createWidgetApi({ apiBaseUrl: 'https://api.example.com', fetchImpl });
  await api.sendTurn(TOKEN, 'conv/../x', { content: 'hi' }, 'key-1');

  const [request] = requests;
  assert.equal(request.url, 'https://api.example.com/api/v1/widget/conversations/conv%2F..%2Fx/turns');
  assert.equal(request.url.includes(TOKEN), false);
  assert.equal(request.headers.get('authorization'), `Bearer ${TOKEN}`);
  assert.equal(request.headers.get('idempotency-key'), 'key-1');
  assert.equal(request.init.credentials, 'omit');
  assert.deepEqual(JSON.parse(String(request.init.body)), { content: 'hi' });

  await api.listMessages(TOKEN, 'c1', 7);
  assert.equal(requests[1].url, 'https://api.example.com/api/v1/widget/conversations/c1/messages?afterSequence=7&limit=100');
  assert.equal(requests[1].url.includes(TOKEN), false);
});

test('API errors carry the backend code and Retry-After; network, timeout, and bad bodies are typed', async () => {
  const api = createWidgetApi({
    apiBaseUrl: 'https://api.example.com',
    fetchImpl: recordingFetch(() => json({ error: { code: 'RATE_LIMIT_EXCEEDED', message: 'x' } }, 429, { 'retry-after': '12' })).fetchImpl,
  });
  await assert.rejects(api.createSession(INSTALLATION_ID), (error: unknown) =>
    error instanceof WidgetApiError && error.status === 429 && error.code === 'RATE_LIMIT_EXCEEDED' && error.retryAfterSeconds === 12);

  const offline = createWidgetApi({ apiBaseUrl: 'https://api.example.com', fetchImpl: (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch });
  await assert.rejects(offline.createSession(INSTALLATION_ID), { kind: 'network', code: 'NETWORK_ERROR' });

  const slow = createWidgetApi({
    apiBaseUrl: 'https://api.example.com',
    timeoutMs: 10,
    fetchImpl: ((_input: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })) as typeof fetch,
  });
  await assert.rejects(slow.createSession(INSTALLATION_ID), { kind: 'timeout', code: 'TIMEOUT' });

  const splitTimeouts = createWidgetApi({
    apiBaseUrl: 'https://api.example.com',
    timeoutMs: 10,
    chatTimeoutMs: 250,
    fetchImpl: ((input: RequestInfo | URL, init?: RequestInit) => new Promise((resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      if (String(input).endsWith('/turns')) {
        setTimeout(() => resolve(json({
          userMessage: { id: 'u', sequenceNumber: 1, role: 'user', content: 'hi', citations: [], createdAt: 'x' },
          assistantMessage: { id: 'a', sequenceNumber: 2, role: 'assistant', content: 'ok', citations: [], createdAt: 'x' },
          answer: { grounded: false, status: 'completed' }, actions: [], idempotentReplay: false,
        })), 25);
      }
    })) as typeof fetch,
  });
  await assert.rejects(splitTimeouts.createSession(INSTALLATION_ID), { kind: 'timeout', code: 'TIMEOUT' });
  const turnResult = await splitTimeouts.sendTurn(TOKEN, 'c1', { content: 'hi' }, 'key-timeout');
  assert.equal(turnResult.assistantMessage.content, 'ok');

  const sessionTimeoutOverride = createWidgetApi({
    apiBaseUrl: 'https://api.example.com',
    timeoutMs: 10,
    sessionTimeoutMs: 250,
    fetchImpl: ((input: RequestInfo | URL, init?: RequestInit) => new Promise((resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      if (String(input).endsWith('/sessions')) {
        setTimeout(() => resolve(json({
          session: { token: TOKEN, tokenType: 'Bearer', expiresAt: '2030-01-01T00:00:00.000Z' },
          assistant: { displayName: 'A', description: null, welcomeMessage: 'Hi', language: 'en', tone: 'friendly' },
          limits: { maxConversations: 3, maxTurns: 30 },
        }, 201)), 25);
      }
    })) as typeof fetch,
  });
  const createdSession = await sessionTimeoutOverride.createSession(INSTALLATION_ID);
  assert.equal(createdSession.token, TOKEN);
  await assert.rejects(sessionTimeoutOverride.createConversation(TOKEN), { kind: 'timeout', code: 'TIMEOUT' });

  const garbage = createWidgetApi({ apiBaseUrl: 'https://api.example.com', fetchImpl: recordingFetch(() => new Response('<html>', { status: 200 })).fetchImpl });
  await assert.rejects(garbage.createSession(INSTALLATION_ID), { kind: 'invalid_response', code: 'INVALID_RESPONSE' });

  const nonJsonError = createWidgetApi({ apiBaseUrl: 'https://api.example.com', fetchImpl: recordingFetch(() => new Response('Bad gateway', { status: 502 })).fetchImpl });
  await assert.rejects(nonJsonError.createSession(INSTALLATION_ID), { status: 502, code: 'HTTP_502' });

  assert.equal(isSessionError(new WidgetApiError('http', 401, 'VISITOR_SESSION_EXPIRED')), true);
  assert.equal(isSessionError(new WidgetApiError('http', 403, 'WIDGET_ORIGIN_DENIED')), false);
});

test('response parsers reject unexpected shapes and keep only visitor fields', () => {
  assert.throws(() => parseMessage({ id: 'm', sequenceNumber: 1, role: 'system', content: 'x', citations: [], createdAt: 'x' }), /role/);
  assert.throws(() => parseMessage({ id: 'm', sequenceNumber: -1, role: 'user', content: 'x', citations: [], createdAt: 'x' }), /sequenceNumber/);
  assert.throws(() => parseMessage({ id: 'm', sequenceNumber: 1, role: 'user', content: 5, citations: [], createdAt: 'x' }), /content/);
  assert.throws(() => parseSession({ session: { token: 't', expiresAt: 'not a date' }, assistant: {}, limits: {} }));

  const parsed = parseMessage({
    id: 'm', sequenceNumber: 1, role: 'assistant', content: '<b>hi</b>', createdAt: 'x',
    citations: [{ sourceId: 's', title: 'Hours', chunkId: 'internal' }], authorUserId: 'leak',
  });
  assert.deepEqual(parsed, { id: 'm', sequenceNumber: 1, role: 'assistant', content: '<b>hi</b>', citations: [{ sourceId: 's', title: 'Hours' }], createdAt: 'x' });

  const turn = parseTurn({
    userMessage: { id: 'u', sequenceNumber: 1, role: 'user', content: 'a', createdAt: 'x' },
    assistantMessage: { id: 'a', sequenceNumber: 2, role: 'assistant', content: 'b', createdAt: 'x' },
    answer: { grounded: true }, actions: [{ toolName: 'request_lead_capture', status: 'executed', resourceId: 'secret' }],
  });
  assert.deepEqual(turn.actions, [{ toolName: 'request_lead_capture', status: 'executed' }]);
});

test('visitor-facing copy: consent scopes, action outcomes, and errors without internal codes', () => {
  assert.equal(consentScopeFor({ toolName: 'request_lead_capture', status: 'rejected', code: 'CONSENT_REQUIRED' }), 'lead_capture');
  assert.equal(consentScopeFor({ toolName: 'request_appointment_booking', status: 'rejected', code: 'CONSENT_REQUIRED' }), 'appointment_booking');
  assert.equal(consentScopeFor({ toolName: 'request_lead_capture', status: 'rejected', code: 'TOOL_NOT_ALLOWED' }), null);
  assert.match(CONSENT_TEXT.appointment_booking, /confirmed only after a staff member approves/);

  assert.match(describeAction({ toolName: 'request_appointment_booking', status: 'executed', bookingStatus: 'pending_approval' }) ?? '', /staff member will review/);
  assert.match(describeAction({ toolName: 'request_appointment_booking', status: 'rejected', code: 'SLOT_UNAVAILABLE' }) ?? '', /no longer available/);
  assert.equal(describeAction({ toolName: 'lookup_availability', status: 'recorded' }), null);

  for (const code of ['NETWORK_ERROR', 'TIMEOUT', 'VISITOR_TURN_QUOTA_EXCEEDED', 'WIDGET_ORIGIN_DENIED', 'SOMETHING_NEW']) {
    const { message } = describeError(new WidgetApiError('http', 400, code));
    assert.equal(/[A-Z]{3,}_[A-Z]/.test(message), false, `${code} message has no internal code`);
  }
  assert.notEqual(
    describeError(new WidgetApiError('timeout', 0, 'TIMEOUT')).message,
    describeError(new WidgetApiError('network', 0, 'NETWORK_ERROR')).message,
  );
});

test('session storage: per installation, expired or corrupt entries are dropped, and a throwing store is tolerated', () => {
  const store = memoryStore();
  const storage = createSessionStorage(INSTALLATION_ID, store);
  const session = { token: 't', expiresAt: new Date(T0 + 60_000).toISOString(), conversationId: 'c', assistant: { displayName: 'A', description: null, welcomeMessage: 'Hi', language: 'en', tone: 'friendly' } };
  storage.save(session);
  assert.deepEqual(storage.load(T0), session);
  assert.equal(createSessionStorage('22222222-2222-4222-8222-222222222222', store).load(T0), null);
  assert.equal(storage.load(T0 + 60_000), null, 'expired');
  assert.equal(store.data.size, 0, 'expired entry removed');

  store.setItem(`onussync-widget:${INSTALLATION_ID}`, '{not json');
  assert.equal(storage.load(T0), null);

  const throwing = createSessionStorage(INSTALLATION_ID, {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
    removeItem: () => { throw new Error('blocked'); },
  });
  assert.doesNotThrow(() => throwing.save(session));
  assert.equal(throwing.load(T0), null);
  assert.doesNotThrow(() => throwing.clear());
});

test('default timeouts give session creation and turns 60s while preserving 20s for other operations', async (t) => {
  const scheduledDelays: number[] = [];
  const originalSetTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', ((fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    if (typeof delay === 'number') scheduledDelays.push(delay);
    return originalSetTimeout(fn, 0, ...args);
  }) as typeof setTimeout);

  const api = createWidgetApi({
    apiBaseUrl: 'https://api.example.com',
    fetchImpl: ((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/sessions')) {
        return Promise.resolve(json({
          session: { token: TOKEN, tokenType: 'Bearer', expiresAt: '2030-01-01T00:00:00.000Z' },
          assistant: { displayName: 'A', description: null, welcomeMessage: 'Hi', language: 'en', tone: 'friendly' },
          limits: { maxConversations: 3, maxTurns: 30 },
        }, 201));
      }
      if (url.endsWith('/conversations')) {
        return Promise.resolve(json({ conversation: { id: 'c1', status: 'active' } }, 201));
      }
      return Promise.resolve(json({
        userMessage: { id: 'u', sequenceNumber: 1, role: 'user', content: 'hi', citations: [], createdAt: 'x' },
        assistantMessage: { id: 'a', sequenceNumber: 2, role: 'assistant', content: 'ok', citations: [], createdAt: 'x' },
        answer: { grounded: false, status: 'completed' }, actions: [], idempotentReplay: false,
      }));
    }) as typeof fetch,
  });

  await api.createSession(INSTALLATION_ID);
  await api.createConversation(TOKEN);
  await api.sendTurn(TOKEN, 'c1', { content: 'hi' }, 'key-default-timeouts');
  assert.deepEqual(scheduledDelays, [60_000, 20_000, 60_000]);
});
