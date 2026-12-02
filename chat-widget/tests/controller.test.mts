import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUuid } from '../src/chat/controller.ts';
import { CONSENT_TEXT } from '../src/chat/copy.ts';
import { createController, httpError, INSTALLATION_ID, memoryStore, message, T0 } from './helpers.mts';

const storageKey = `onussync-widget:${INSTALLATION_ID}`;

test('session bootstrap is lazy (on first open), stored for the tab, and restored without a new session', async () => {
  const store = memoryStore();
  const { controller, fake } = createController({ store });
  controller.resumeIfStored();
  assert.equal(fake.callsTo('createSession').length, 0, 'nothing stored: no session until the visitor opens the chat');

  controller.setOpen(true);
  await controller.start();
  assert.equal(fake.callsTo('createSession').length, 1);
  assert.deepEqual(fake.callsTo('createSession')[0].args, [INSTALLATION_ID]);
  assert.equal(controller.getState().status, 'ready');
  assert.equal(controller.getState().assistant?.displayName, 'Sunrise Front Desk');

  await controller.send('Hello');
  const saved = JSON.parse(store.data.get(storageKey) ?? '{}');
  assert.equal(saved.token, 'token-1');
  assert.equal(saved.conversationId, 'conv-1');

  // A new page in the same tab restores the session and history instead of bootstrapping.
  const next = createController({ store });
  next.fake.once('listMessages', () => ({ messages: [message(1, 'user', 'Hello'), message(2, 'assistant', 'Hi there')], hasMore: false }));
  next.controller.resumeIfStored();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(next.fake.callsTo('createSession').length, 0);
  assert.deepEqual(next.fake.callsTo('getConversation')[0].args, ['token-1', 'conv-1']);
  assert.deepEqual(next.controller.getState().messages.map((m) => m.content), ['Hello', 'Hi there']);
});

test('sending creates one conversation, uses a unique Idempotency-Key per message, and merges the answer', async () => {
  const { controller, fake } = createController();
  await controller.start();
  await controller.send('  What are your hours?  ');
  await controller.send('And on Sunday?');
  await controller.send('   ');

  assert.equal(fake.callsTo('createConversation').length, 1);
  const turns = fake.callsTo('sendTurn');
  assert.equal(turns.length, 2, 'blank messages are not sent');
  assert.deepEqual(turns.map((call) => call.args[2]), [{ content: 'What are your hours?' }, { content: 'And on Sunday?' }]);
  assert.deepEqual(turns.map((call) => call.args[3]), ['key-1', 'key-2']);
  assert.deepEqual(controller.getState().messages.map((m) => [m.role, m.content]), [
    ['user', 'What are your hours?'], ['assistant', 'Answer to: What are your hours?'],
    ['user', 'And on Sunday?'], ['assistant', 'Answer to: And on Sunday?'],
  ]);
  assert.equal(controller.getState().sending, false);
});

test('a failed send is shown, kept, and retried with the same Idempotency-Key', async () => {
  const { controller, fake } = createController();
  await controller.start();
  fake.once('sendTurn', () => { throw httpError(503, 'AI_SERVICE_UNAVAILABLE'); });

  await controller.send('Is parking free?');
  const failed = controller.getState();
  assert.equal(failed.error?.operation, 'send');
  assert.equal(failed.error?.retryable, true);
  assert.equal(failed.error?.message.includes('AI_SERVICE'), false, 'internal codes are not shown');
  assert.deepEqual(failed.messages.map((m) => [m.content, m.local]), [['Is parking free?', 'failed']]);

  await controller.retry();
  const turns = fake.callsTo('sendTurn');
  assert.equal(turns[0].args[3], turns[1].args[3], 'retry reuses the key so the server can replay');
  assert.equal(controller.getState().error, null);
  assert.deepEqual(controller.getState().messages.map((m) => [m.content, m.local]), [
    ['Is parking free?', undefined], ['Answer to: Is parking free?', undefined],
  ]);
});

test('quota and availability errors are not retryable; start failures can be retried', async () => {
  const { controller, fake } = createController();
  fake.once('createSession', () => { throw httpError(429, 'WIDGET_SESSION_QUOTA_EXCEEDED'); });
  await controller.start();
  assert.equal(controller.getState().status, 'failed');
  assert.equal(controller.getState().error?.retryable, true);
  await controller.retry();
  assert.equal(controller.getState().status, 'ready');

  fake.once('sendTurn', () => { throw httpError(429, 'VISITOR_TURN_QUOTA_EXCEEDED'); });
  await controller.send('one more');
  assert.equal(controller.getState().error?.retryable, false);
  assert.equal(controller.getState().error?.message, 'This chat has reached its message limit.');

  const other = createController();
  other.fake.once('createSession', () => { throw httpError(403, 'WIDGET_ORIGIN_DENIED'); });
  await other.controller.start();
  assert.deepEqual(other.controller.getState().error, { message: 'Chat is not available on this website right now.', retryable: false, operation: 'start' });
});

test('consent: the exact statement is shown, and accepting sends that identical text and scope', async () => {
  const { controller, fake } = createController();
  await controller.start();
  fake.once('sendTurn', (_t: never, _c: never, input: { content: string }) => ({
    userMessage: message(1, 'user', input.content),
    assistantMessage: message(2, 'assistant', 'I can pass your details on.'),
    grounded: false,
    actions: [{ toolName: 'request_lead_capture', status: 'rejected', code: 'CONSENT_REQUIRED' }],
    idempotentReplay: false,
  }));

  await controller.send('Please have someone call me');
  const pending = controller.getState().pendingConsent;
  assert.deepEqual(pending, { scope: 'lead_capture', text: CONSENT_TEXT.lead_capture, content: 'Please have someone call me' });
  assert.equal(fake.callsTo('sendTurn').length, 1, 'nothing is sent with consent until the visitor agrees');

  await controller.acceptConsent();
  const [, , input, key] = fake.callsTo('sendTurn')[1].args as [string, string, { content: string; consent: unknown }, string];
  assert.deepEqual(input, {
    content: 'Please have someone call me',
    consent: { granted: true, consentText: CONSENT_TEXT.lead_capture, scope: ['lead_capture'] },
  });
  assert.equal(key, 'key-2', 'a new turn gets a new key');
  assert.equal(controller.getState().pendingConsent, null);

  // Declining sends nothing.
  fake.once('sendTurn', () => ({
    userMessage: message(5, 'user', 'book me'), assistantMessage: message(6, 'assistant', 'ok'), grounded: false, idempotentReplay: false,
    actions: [{ toolName: 'request_appointment_booking', status: 'rejected', code: 'CONSENT_REQUIRED' }],
  }));
  await controller.send('book me');
  assert.equal(controller.getState().pendingConsent?.text, CONSENT_TEXT.appointment_booking);
  controller.declineConsent();
  assert.equal(controller.getState().pendingConsent, null);
  assert.equal(fake.callsTo('sendTurn').length, 3);
});

test('a pending booking is polled until the staff decision arrives; visitors never approve', async () => {
  const { controller, fake, clock } = createController();
  await controller.start();
  fake.once('sendTurn', () => ({
    userMessage: message(1, 'user', 'book 10am'), assistantMessage: message(2, 'assistant', 'Requested.'), grounded: false, idempotentReplay: false,
    actions: [{ toolName: 'request_appointment_booking', status: 'executed', resourceType: 'booking_request', bookingStatus: 'pending_approval' }],
  }));
  await controller.send('book 10am');
  assert.equal(controller.getState().awaitingBookingDecision, true);
  assert.deepEqual(clock.active(), [10_000], 'slow polling while waiting for staff');
  assert.equal('approve' in controller, false);

  await controller.poll();
  assert.equal(controller.getState().awaitingBookingDecision, true, 'no decision yet');
  fake.once('listMessages', () => ({ messages: [message(3, 'assistant', 'Your booking is confirmed.')], hasMore: false }));
  await controller.poll();
  assert.equal(fake.callsTo('listMessages').at(-1)?.args[2], 2, 'polls after the last known sequence');
  assert.equal(controller.getState().awaitingBookingDecision, false);
  assert.deepEqual(clock.active(), [], 'polling stops');
  assert.equal(controller.getState().messages.at(-1)?.content, 'Your booking is confirmed.');
});

test('handoff: request, messages go to the operator endpoint, replies are polled, and AI mode resumes', async () => {
  const { controller, fake, clock } = createController();
  await controller.start();
  await controller.requestHandoff();
  assert.equal(fake.callsTo('createConversation').length, 1, 'a conversation is created for the handoff');
  assert.equal(controller.getState().conversationStatus, 'pending_human');
  assert.deepEqual(clock.active(), [4000]);

  fake.state.status = 'pending_human';
  await controller.send('Anyone there?');
  assert.equal(fake.callsTo('sendTurn').length, 0, 'no AI turn during a handoff');
  assert.deepEqual(fake.callsTo('sendHandoffMessage')[0].args.slice(2), ['Anyone there?', 'key-1']);

  // Panel closed: operator replies count as unread.
  controller.setOpen(false);
  fake.state.status = 'human_active';
  fake.once('listMessages', () => ({ messages: [message(fake.nextSequence(), 'operator', 'Hi, Priya here.')], hasMore: false }));
  await controller.poll();
  assert.equal(controller.getState().conversationStatus, 'human_active');
  assert.equal(controller.getState().unreadCount, 1);
  controller.setOpen(true);
  assert.equal(controller.getState().unreadCount, 0);

  fake.state.status = 'active';
  await controller.poll();
  assert.deepEqual(clock.active(), [], 'back to AI: polling stops');
  await controller.send('Thanks!');
  assert.equal(fake.callsTo('sendTurn').length, 1);
});

test('a mode change discovered on send is resolved by resending through the right endpoint with the same key', async () => {
  const { controller, fake } = createController();
  await controller.start();
  await controller.send('hi');
  fake.state.status = 'human_active';
  fake.once('sendTurn', () => { throw httpError(409, 'CONVERSATION_NOT_ACTIVE'); });

  await controller.send('are you a person?');
  assert.equal(controller.getState().error, null);
  assert.equal(controller.getState().conversationStatus, 'human_active');
  assert.equal(fake.callsTo('sendHandoffMessage')[0].args[3], fake.callsTo('sendTurn').at(-1)?.args[3]);
});

test('closed conversation: sending is refused and a new conversation can be started', async () => {
  const { controller, fake } = createController();
  await controller.start();
  await controller.send('hi');
  fake.state.status = 'closed';
  fake.once('sendTurn', () => { throw httpError(409, 'CONVERSATION_NOT_ACTIVE'); });
  await controller.send('hello?');
  assert.equal(controller.getState().conversationStatus, 'closed');
  assert.equal(fake.callsTo('sendTurn').length, 2, 'not resent into a closed conversation');
  assert.equal(fake.callsTo('sendHandoffMessage').length, 0);
  assert.deepEqual(controller.getState().error, {
    message: 'This conversation has ended. Start a new conversation to continue.', retryable: false, operation: 'send',
  });

  controller.startNewConversation();
  fake.state.status = 'active';
  await controller.send('new question');
  assert.equal(fake.callsTo('createConversation').length, 2);
  assert.deepEqual(controller.getState().messages.map((m) => m.content), ['new question', 'Answer to: new question']);
});

test('session expiry: a 401 renews the session once, starts a new conversation, and delivers the message', async () => {
  const { controller, fake, store } = createController();
  await controller.start();
  await controller.send('first');
  fake.once('sendTurn', () => { throw httpError(401, 'VISITOR_SESSION_EXPIRED'); });

  await controller.send('second');
  assert.equal(fake.callsTo('createSession').length, 2);
  assert.equal(fake.callsTo('createConversation').length, 2);
  const last = fake.callsTo('sendTurn').at(-1);
  assert.deepEqual(last?.args.slice(0, 2), ['token-2', 'conv-2']);
  assert.match(controller.getState().notice ?? '', /new conversation has started/);
  assert.deepEqual(controller.getState().messages.map((m) => m.content), ['second', 'Answer to: second']);
  assert.equal(JSON.parse(store.data.get(storageKey) ?? '{}').token, 'token-2');

  // A second consecutive session failure is not retried forever.
  fake.once('sendTurn', () => { throw httpError(401, 'VISITOR_SESSION_INVALID'); });
  fake.once('sendTurn', () => { throw httpError(401, 'VISITOR_SESSION_INVALID'); });
  await controller.send('third');
  assert.equal(controller.getState().error?.operation, 'send');
  assert.equal(fake.callsTo('createSession').length, 3);
});

test('stale expired-session notice is cleared after successful recovery on retry or next send', async () => {
  const { controller, fake } = createController();
  await controller.start();
  await controller.send('first');

  fake.once('sendTurn', () => { throw httpError(401, 'VISITOR_SESSION_EXPIRED'); });
  fake.once('sendTurn', () => { throw new WidgetApiError('timeout', 0, 'TIMEOUT'); });
  await controller.send('second');
  assert.match(controller.getState().notice ?? '', /new conversation has started/);
  assert.equal(controller.getState().error?.operation, 'send');

  await controller.retry();
  assert.equal(controller.getState().error, null);
  assert.equal(controller.getState().notice, null);
  assert.deepEqual(controller.getState().messages.map((m) => m.content), ['second', 'Answer to: second']);
});

test('a token close to expiry is renewed before use (no failed request)', async () => {
  const { controller, fake, clock } = createController();
  await controller.start();
  await controller.send('first');
  clock.advance(29 * 60_000 + 50_000); // 10 s before expiry: inside the renewal margin
  fake.state.expiresAt = '2026-12-01T11:00:00.000Z';

  await controller.send('second');
  assert.equal(fake.callsTo('createSession').length, 2);
  assert.deepEqual(fake.callsTo('sendTurn').map((call) => call.args[0]), ['token-1', 'token-2']);
  assert.equal(controller.getState().error, null);
  assert.ok(clock.now() > T0);
});

test('polling never creates sessions; an expired session stops polling until the visitor writes', async () => {
  const { controller, fake, clock } = createController();
  await controller.start();
  await controller.requestHandoff();
  clock.advance(31 * 60_000);

  await controller.poll();
  assert.equal(fake.callsTo('createSession').length, 1, 'polling does not bootstrap');
  assert.equal(fake.callsTo('listMessages').length, 0);
  assert.deepEqual(clock.active(), []);
  assert.match(controller.getState().notice ?? '', /Send a message to start a new conversation/);

  fake.state.expiresAt = '2026-12-01T11:30:00.000Z';
  await controller.send('back again');
  assert.equal(fake.callsTo('createSession').length, 2);
  assert.equal(fake.callsTo('createConversation').length, 2);
});

test('polling pauses while the page is hidden and ignores transient failures', async () => {
  let visible = false;
  const { controller, fake } = createController({ visible: () => visible });
  await controller.start();
  await controller.requestHandoff();
  await controller.poll();
  assert.equal(fake.callsTo('listMessages').length, 0);

  visible = true;
  fake.once('getConversation', () => { throw httpError(503, 'DATABASE_UNAVAILABLE'); });
  await controller.poll();
  assert.equal(controller.getState().error, null, 'a failed poll is silent');
  await controller.poll();
  assert.equal(fake.callsTo('listMessages').length, 1);
});

test('idempotency keys are UUID v4 even without crypto.randomUUID (plain-HTTP host pages)', () => {
  const insecure = { getRandomValues: <T extends ArrayBufferView | null>(array: T) => globalThis.crypto.getRandomValues(array as Uint8Array) as T };
  const keys = new Set(Array.from({ length: 50 }, () => randomUuid(insecure)));
  assert.equal(keys.size, 50);
  for (const key of keys) assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(randomUuid({ getRandomValues: insecure.getRandomValues, randomUUID: () => 'native' }), 'native');
});

test('tenant and billing errors (Mobile 02) show a clear message and are never retryable', async () => {
  const unavailable = 'Chat is temporarily unavailable. Please contact the business directly.';
  const limited = 'The assistant cannot answer more questions right now. Please try again later or contact the business directly.';
  for (const [status, code, text] of [
    [403, 'TENANT_SUSPENDED', unavailable],
    [403, 'SUBSCRIPTION_INACTIVE', unavailable],
    [429, 'PLAN_AI_REQUEST_LIMIT_EXCEEDED', limited],
    [429, 'PLAN_AI_TOKEN_LIMIT_EXCEEDED', limited],
    [403, 'PLAN_WIDGET_LIMIT_EXCEEDED', 'Chat is not available on this website right now.'],
  ] as const) {
    const { controller, fake } = createController();
    await controller.start();
    fake.once('sendTurn', () => { throw httpError(status, code); });
    await controller.send('hello');
    assert.deepEqual(controller.getState().error, { message: text, retryable: false, operation: 'send' }, code);
    assert.equal(fake.callsTo('sendTurn').length, 1, `${code}: no automatic resend`);
    assert.equal(fake.callsTo('createSession').length, 1, `${code}: no session re-bootstrap`);
  }

  const blocked = createController();
  blocked.fake.once('createSession', () => { throw httpError(403, 'TENANT_SUSPENDED'); });
  await blocked.controller.start();
  assert.deepEqual(blocked.controller.getState().error, { message: unavailable, retryable: false, operation: 'start' });
});

test('a suspended tenant stops background polling instead of retrying every tick', async () => {
  const { controller, fake, clock } = createController();
  await controller.start();
  await controller.requestHandoff();
  assert.deepEqual(clock.active(), [4000], 'handoff polling is running');

  fake.once('getConversation', () => { throw httpError(403, 'TENANT_SUSPENDED'); });
  await controller.poll();
  assert.deepEqual(clock.active(), [], 'polling stopped');
  assert.equal(controller.getState().error?.retryable, false);
  assert.equal(controller.getState().error?.message, 'Chat is temporarily unavailable. Please contact the business directly.');

  // Later state changes do not silently restart polling.
  await controller.requestHandoff();
  assert.deepEqual(clock.active(), [], 'polling stays off until the widget starts again');
});

test('starting a new conversation discards in-flight responses from the previous conversation', async () => {
  const { controller, fake, store } = createController();
  await controller.start();

  let releaseOldTurn: (() => void) | null = null;
  fake.once('sendTurn', (_t: never, _c: never, input: { content: string }) => new Promise((resolve) => {
    releaseOldTurn = () => resolve({
      userMessage: message(1, 'user', input.content),
      assistantMessage: message(2, 'assistant', 'Stale answer from old conversation'),
      grounded: false,
      actions: [{ toolName: 'request_appointment_booking', status: 'executed', bookingStatus: 'pending_approval' }],
      idempotentReplay: false,
    });
  }));

  const oldSend = controller.send('Old question');
  while (!releaseOldTurn) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.getState().sending, true);

  controller.startNewConversation();
  assert.equal(controller.getState().sending, false);
  assert.equal(controller.getState().messages.length, 0);
  assert.equal(controller.getState().conversationStatus, null);
  assert.equal(JSON.parse(store.data.get(storageKey) ?? '{}').conversationId, null);

  // Send in the new conversation, then let the stale turn resolve later.
  await controller.send('New question');
  releaseOldTurn!();
  await oldSend;

  const state = controller.getState();
  assert.equal(state.sending, false);
  assert.equal(state.awaitingBookingDecision, false);
  assert.equal(state.error, null);
  assert.deepEqual(state.messages.map((m) => m.content), ['New question', 'Answer to: New question']);
  assert.equal(JSON.parse(store.data.get(storageKey) ?? '{}').conversationId, 'conv-2');
});
