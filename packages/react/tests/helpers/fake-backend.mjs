import { randomUUID } from 'node:crypto';

const token = (prefix) => `${prefix}_${'A'.repeat(35)}${Math.random().toString(36).slice(2, 10).padEnd(8, '0')}`.slice(0, 47);

export function createFakeBackend(options = {}) {
  const now = { value: options.initialNow ?? 1_700_000_000_000 };
  const app = {
    publicAppId: options.publicAppId ?? 'wa_test_clinic_123456',
    status: 'active',
    assistant: {
      name: 'Clinic Assistant',
      personaName: 'Ava',
      greetingMessage: 'Welcome to Clinic Support!',
    },
    ui: {
      mode: 'prebuilt',
      theme: 'light',
      primaryColor: '#1A56DB',
      secondaryColor: '#0F766E',
      logoUrl: null,
      headerTitle: 'Clinic Support',
      welcomeMessage: 'How can we help you today?',
      language: 'en',
      showHandoff: true,
      suggestedQuestions: ['Clinic hours?', 'Book appointment'],
      composer: { placeholder: 'Type a message…', borderRadius: 12 },
    },
  };

  const counters = {
    sessionsCreated: 0,
    refreshes: 0,
    logouts: 0,
    conversationsCreated: 0,
    messagesSent: 0,
    handoffsRequested: 0,
    returnsToAi: 0,
  };

  const sessions = new Map();
  const refreshReplays = new Map();
  const conversations = new Map();
  const idempotencyResults = new Map();
  const hooks = { nextResponse: null, onRequest: null };

  const json = (status, body, headers = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', ...headers },
    });

  const errorJson = (status, code, message, headers = {}) =>
    json(status, { error: { code, message } }, headers);

  function requireAuth(headers) {
    const auth = headers.get('authorization') ?? '';
    const match = /^Bearer (owa_[A-Za-z0-9_-]{43})$/.exec(auth);
    if (!match) return { error: errorJson(401, 'WEB_SESSION_REQUIRED', 'Missing web session.') };
    const s = [...sessions.values()].find((item) => item.accessToken === match[1]);
    if (!s || s.revoked) return { error: errorJson(401, 'WEB_SESSION_INVALID', 'Invalid web session.') };
    if (s.accessTokenExpiresAt <= now.value) return { error: errorJson(401, 'WEB_SESSION_EXPIRED', 'Expired web session.') };
    return { session: s };
  }

  async function fetch(url, init = {}) {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/^\/api\/v1\/web/, '');
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = new Headers(init.headers ?? {});
    const body = init.body ? JSON.parse(init.body) : undefined;

    if (hooks.onRequest) hooks.onRequest({ method, path, headers, body });
    if (hooks.nextResponse) {
      const override = hooks.nextResponse;
      hooks.nextResponse = null;
      if (override instanceof Error) throw override;
      return typeof override === 'function' ? override({ method, path, headers, body }) : override;
    }

    if (app.status !== 'active') {
      return errorJson(403, 'WEB_APP_DISABLED', 'Web app is disabled.');
    }

    if (method === 'GET' && path === '/config') {
      return json(200, { publicAppId: app.publicAppId, assistant: app.assistant, ui: app.ui });
    }

    if (method === 'POST' && path === '/sessions') {
      counters.sessionsCreated += 1;
      const sessionId = randomUUID();
      const accessToken = token('owa');
      const refreshToken = token('owr');
      const refreshOperationId = randomUUID();
      const record = {
        sessionId,
        accessToken,
        refreshToken,
        refreshOperationId,
        accessTokenExpiresAt: now.value + 15 * 60_000,
        refreshTokenExpiresAt: now.value + 7 * 24 * 60 * 60_000,
        revoked: false,
      };
      sessions.set(sessionId, record);
      return json(201, {
        sessionId,
        tokenType: 'Bearer',
        accessToken,
        accessTokenExpiresAt: new Date(record.accessTokenExpiresAt).toISOString(),
        refreshToken,
        refreshTokenExpiresAt: new Date(record.refreshTokenExpiresAt).toISOString(),
        refreshOperationId,
        assistant: app.assistant,
        ui: app.ui,
      });
    }

    if (method === 'POST' && path === '/sessions/refresh') {
      const opId = headers.get('x-refresh-operation-id');
      if (opId && refreshReplays.has(opId)) {
        return json(200, refreshReplays.get(opId));
      }

      const s = [...sessions.values()].find((item) => item.refreshToken === body?.refreshToken && !item.revoked);
      if (!s || s.refreshTokenExpiresAt <= now.value) {
        return errorJson(401, 'WEB_REFRESH_TOKEN_INVALID', 'Refresh token invalid.');
      }

      counters.refreshes += 1;
      s.accessToken = token('owa');
      s.refreshToken = token('owr');
      s.accessTokenExpiresAt = now.value + 15 * 60_000;
      s.refreshTokenExpiresAt = now.value + 7 * 24 * 60 * 60_000;
      s.refreshOperationId = randomUUID();

      const payload = {
        sessionId: s.sessionId,
        tokenType: 'Bearer',
        accessToken: s.accessToken,
        accessTokenExpiresAt: new Date(s.accessTokenExpiresAt).toISOString(),
        refreshToken: s.refreshToken,
        refreshTokenExpiresAt: new Date(s.refreshTokenExpiresAt).toISOString(),
        refreshOperationId: s.refreshOperationId,
      };
      if (opId) refreshReplays.set(opId, payload);
      return json(200, payload);
    }

    const auth = requireAuth(headers);
    if (auth.error) return auth.error;

    if (method === 'POST' && path === '/logout') {
      counters.logouts += 1;
      auth.session.revoked = true;
      return json(200, { revoked: true });
    }

    if (method === 'POST' && path === '/conversations') {
      const key = headers.get('idempotency-key');
      if (!key) return errorJson(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key required.');
      const cacheKey = `conv:${key}`;
      if (idempotencyResults.has(cacheKey)) {
        return json(200, { conversation: idempotencyResults.get(cacheKey), idempotentReplay: true });
      }
      counters.conversationsCreated += 1;
      const conv = {
        id: randomUUID(),
        status: 'active',
        messageCount: 0,
        createdAt: new Date(now.value).toISOString(),
        lastMessageAt: null,
        messages: [],
        handoffAccepted: false,
      };
      conversations.set(conv.id, conv);
      const serialized = serializeConv(conv);
      idempotencyResults.set(cacheKey, serialized);
      return json(201, { conversation: serialized, idempotentReplay: false });
    }

    if (method === 'GET' && path === '/conversations') {
      const limit = Number(parsed.searchParams.get('limit') ?? '20');
      const cursor = parsed.searchParams.get('cursor');
      const all = [...conversations.values()].reverse();
      const start = cursor ? Number(cursor) : 0;
      const slice = all.slice(start, start + limit);
      const nextCursor = start + limit < all.length ? String(start + limit) : null;
      return json(200, { conversations: slice.map(serializeConv), nextCursor });
    }

    const convMatch = /^\/conversations\/([0-9a-f-]+)$/.exec(path);
    if (method === 'GET' && convMatch) {
      const conv = conversations.get(convMatch[1]);
      if (!conv) return errorJson(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
      return json(200, { conversation: serializeConv(conv) });
    }

    const msgMatch = /^\/conversations\/([0-9a-f-]+)\/messages$/.exec(path);
    if (msgMatch) {
      const conv = conversations.get(msgMatch[1]);
      if (!conv) return errorJson(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');

      if (method === 'GET') {
        const afterSequence = Number(parsed.searchParams.get('afterSequence') ?? '0');
        const limit = Number(parsed.searchParams.get('limit') ?? '50');
        const filtered = conv.messages.filter((m) => m.sequenceNumber > afterSequence);
        const page = filtered.slice(0, limit);
        const hasMore = filtered.length > limit;
        return json(200, {
          conversationId: conv.id,
          messages: page,
          hasMore,
          nextAfterSequence: hasMore ? page.at(-1).sequenceNumber : null,
        });
      }

      if (method === 'POST') {
        const key = headers.get('idempotency-key');
        if (!key) return errorJson(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key required.');
        const cacheKey = `msg:${conv.id}:${key}`;
        if (idempotencyResults.has(cacheKey)) {
          return json(200, { ...idempotencyResults.get(cacheKey), idempotentReplay: true });
        }

        counters.messagesSent += 1;
        const userMessage = {
          id: randomUUID(),
          sequenceNumber: conv.messages.length + 1,
          role: 'user',
          content: body.content,
          citations: [],
          createdAt: new Date(now.value).toISOString(),
        };
        conv.messages.push(userMessage);

        if (conv.status === 'pending_human' || conv.status === 'human_active') {
          conv.messageCount = conv.messages.length;
          conv.lastMessageAt = userMessage.createdAt;
          const payload = {
            conversationId: conv.id,
            mode: 'human',
            userMessage,
            assistantMessage: null,
            answer: null,
            actions: [],
            idempotentReplay: false,
          };
          idempotencyResults.set(cacheKey, payload);
          return json(201, payload);
        }

        const assistantMessage = {
          id: randomUUID(),
          sequenceNumber: conv.messages.length + 1,
          role: 'assistant',
          content: `Echo: ${body.content}`,
          citations: [{ sourceId: 'doc-1', title: 'Clinic Guide' }],
          createdAt: new Date(now.value + 10).toISOString(),
        };
        conv.messages.push(assistantMessage);
        conv.messageCount = conv.messages.length;
        conv.lastMessageAt = assistantMessage.createdAt;

        const payload = {
          conversationId: conv.id,
          mode: 'ai',
          userMessage,
          assistantMessage,
          answer: { grounded: true, status: 'answered' },
          actions: [],
          idempotentReplay: false,
        };
        idempotencyResults.set(cacheKey, payload);
        return json(201, payload);
      }
    }

    const handoffMatch = /^\/conversations\/([0-9a-f-]+)\/handoff$/.exec(path);
    if (method === 'POST' && handoffMatch) {
      const conv = conversations.get(handoffMatch[1]);
      if (!conv) return errorJson(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
      counters.handoffsRequested += 1;
      const created = conv.status === 'active';
      if (created) conv.status = 'pending_human';
      return json(created ? 201 : 200, {
        conversation: serializeConv(conv),
        handoff: { status: 'pending', createdAt: new Date(now.value).toISOString() },
        created,
      });
    }

    const returnMatch = /^\/conversations\/([0-9a-f-]+)\/handoff\/return-to-ai$/.exec(path);
    if (method === 'POST' && returnMatch) {
      const conv = conversations.get(returnMatch[1]);
      if (!conv) return errorJson(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
      if (conv.handoffAccepted) {
        return errorJson(409, 'HANDOFF_ALREADY_ACCEPTED', 'A team member has already joined this conversation.');
      }
      counters.returnsToAi += 1;
      conv.status = 'active';
      return json(200, { conversation: serializeConv(conv) });
    }

    return errorJson(404, 'NOT_FOUND', `No route for ${method} ${path}`);
  }

  return {
    app,
    now,
    counters,
    sessions,
    conversations,
    hooks,
    fetch,
    expireAccessTokens() {
      for (const s of sessions.values()) s.accessTokenExpiresAt = now.value - 1000;
    },
    expireAllTokens() {
      for (const s of sessions.values()) {
        s.accessTokenExpiresAt = now.value - 1000;
        s.refreshTokenExpiresAt = now.value - 1000;
      }
    },
  };
}

function serializeConv(c) {
  return {
    id: c.id,
    status: c.status,
    messageCount: c.messageCount,
    createdAt: c.createdAt,
    lastMessageAt: c.lastMessageAt,
  };
}
