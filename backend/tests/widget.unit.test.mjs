// Step 12.01: widget installation and visitor-session unit tests (no database).
import assert from 'node:assert/strict';
import { test } from 'node:test';

const baseEnv = {
  PORT: '3000',
  NODE_ENV: 'test',
  CORS_ORIGIN: 'http://localhost:5173',
  AI_SERVICE_URL: 'http://127.0.0.1:8001',
  AI_SERVICE_TIMEOUT_MS: '5000',
  AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-at-least-32-characters',
  DATABASE_URL: 'postgresql://test:example-password@127.0.0.1:5433/onussync',
  DATABASE_CONNECTION_TIMEOUT_MS: '5000',
  DATABASE_IDLE_TIMEOUT_MS: '30000',
  DATABASE_QUERY_TIMEOUT_MS: '5000',
};
Object.assign(process.env, baseEnv);

const {
  normalizeOrigin,
  parseVisitorBearerToken,
  validateAllowedOrigins,
  validateCreateVisitorSessionInput,
  validateCreateWidgetInstallationInput,
  validateUpdateWidgetInstallationInput,
  validateVisitorHandoffInput,
  validateVisitorMessageInput,
  validateVisitorMessagesQuery,
  validateVisitorTurnInput,
} = await import('../dist/modules/widget/widget.validation.js');
const { toVisitorActions, toVisitorCitations, serializeVisitorMessage } = await import('../dist/modules/widget/widget.service.js');
const { buildToolIdempotencyBase } = await import('../dist/modules/conversations/tool-proposal-executor.js');
const { resolveTurnPolicy } = await import('../dist/modules/conversations/conversations.service.js');
const { validateEnv } = await import('../dist/config/env.js');
const { generateOpaqueToken } = await import('../dist/utils/tokens.js');

const assistantId = '11111111-1111-4111-8111-111111111111';
const validationError = { statusCode: 400, code: 'VALIDATION_ERROR' };

test('normalizeOrigin accepts plain HTTP(S) origins and rejects everything else', () => {
  assert.equal(normalizeOrigin('https://shop.example'), 'https://shop.example');
  assert.equal(normalizeOrigin('https://shop.example/'), 'https://shop.example');
  assert.equal(normalizeOrigin('HTTPS://Shop.Example'), 'https://shop.example');
  assert.equal(normalizeOrigin('http://localhost:5174'), 'http://localhost:5174');

  for (const bad of [
    undefined, null, 42, '', 'null', ' https://shop.example', 'https://shop.example/path',
    'https://shop.example?x=1', 'https://shop.example#x', 'https://user:pw@shop.example',
    'https://*.shop.example', '*', 'ftp://shop.example', 'javascript:alert(1)',
    'https://shop.example/x/..', `https://${'a'.repeat(260)}.example`,
  ]) {
    assert.equal(normalizeOrigin(bad), null, `rejects ${String(bad)}`);
  }
});

test('allowedOrigins are normalized, de-duplicated, and bounded', () => {
  assert.deepEqual(
    validateAllowedOrigins(['https://shop.example/', 'https://shop.example', 'http://localhost:5174']),
    ['https://shop.example', 'http://localhost:5174'],
  );
  assert.throws(() => validateAllowedOrigins([]), validationError);
  assert.throws(() => validateAllowedOrigins('https://shop.example'), validationError);
  assert.throws(() => validateAllowedOrigins(['https://shop.example/path']), validationError);
  assert.throws(
    () => validateAllowedOrigins(Array.from({ length: 11 }, (_, i) => `https://s${i}.example`)),
    validationError,
  );
});

test('installation create/update inputs are strict', () => {
  assert.deepEqual(
    validateCreateWidgetInstallationInput({ assistantId, name: '  Main site ', allowedOrigins: ['https://shop.example'] }),
    { assistantId, name: 'Main site', allowedOrigins: ['https://shop.example'] },
  );
  assert.throws(() => validateCreateWidgetInstallationInput({ assistantId, name: 'x', allowedOrigins: ['https://a.example'], status: 'active' }), validationError);
  assert.throws(() => validateCreateWidgetInstallationInput({ assistantId: 'nope', name: 'x', allowedOrigins: ['https://a.example'] }), validationError);
  assert.throws(() => validateCreateWidgetInstallationInput({ assistantId, name: ' ', allowedOrigins: ['https://a.example'] }), validationError);
  assert.throws(() => validateCreateWidgetInstallationInput(null), validationError);

  assert.deepEqual(validateUpdateWidgetInstallationInput({ status: 'disabled' }), { status: 'disabled' });
  assert.throws(() => validateUpdateWidgetInstallationInput({}), validationError);
  assert.throws(() => validateUpdateWidgetInstallationInput({ status: 'deleted' }), validationError);
  assert.throws(() => validateUpdateWidgetInstallationInput({ assistantId }), validationError);
});

test('visitor session, turn, and message-query inputs are strict', () => {
  assert.deepEqual(validateCreateVisitorSessionInput({ installationId: assistantId }), { installationId: assistantId });
  assert.throws(() => validateCreateVisitorSessionInput({ installationId: assistantId, businessId: assistantId }), validationError);
  assert.throws(() => validateCreateVisitorSessionInput({}), validationError);

  assert.deepEqual(validateVisitorTurnInput({ content: ' Hi ' }, 'k-1'), { content: 'Hi', idempotencyKey: 'k-1' });
  // Step 12.01b: visitors may send their own consent; roles, metadata, and other fields are refused.
  assert.deepEqual(
    validateVisitorTurnInput({ content: 'Hi', consent: { granted: true, consentText: 'Yes, contact me', scope: ['lead_capture'] } }, undefined).consent,
    { granted: true, consentText: 'Yes, contact me', scope: ['lead_capture'] },
  );
  assert.throws(() => validateVisitorTurnInput({ content: 'Hi', consent: { granted: true, scope: ['admin'] } }, undefined), validationError);
  assert.throws(() => validateVisitorTurnInput({ content: 'Hi', role: 'assistant' }, undefined), validationError);
  assert.throws(() => validateVisitorTurnInput({ content: 'Hi', metadata: {} }, undefined), validationError);
  assert.throws(() => validateVisitorTurnInput({ content: '' }, undefined), validationError);

  assert.deepEqual(validateVisitorMessagesQuery({}), { afterSequence: 0, limit: 50 });
  assert.deepEqual(validateVisitorMessagesQuery({ afterSequence: '4', limit: '10' }), { afterSequence: 4, limit: 10 });
  assert.throws(() => validateVisitorMessagesQuery({ limit: '0' }), validationError);
  assert.throws(() => validateVisitorMessagesQuery({ offset: '1' }), validationError);
});

test('bearer token parsing accepts only well-formed opaque tokens', () => {
  const token = generateOpaqueToken();
  assert.equal(parseVisitorBearerToken(`Bearer ${token}`), token);
  for (const bad of [undefined, '', token, `bearer ${token}`, `Bearer ${token} extra`, 'Bearer short', `Bearer ${token}=`]) {
    assert.equal(parseVisitorBearerToken(bad), null, `rejects ${String(bad)}`);
  }
});

test('visitor turn policy keeps public knowledge and only the visitor tool allowlist', () => {
  const version = {
    allowedTools: ['lookup_availability', 'request_lead_capture', 'request_appointment_booking', 'request_human_handoff'],
    allowedKnowledgeScopes: ['public', 'staff_only'],
  };
  assert.deepEqual(resolveTurnPolicy({ type: 'visitor', sessionId: assistantId }, version), {
    allowedTools: ['lookup_availability', 'request_lead_capture', 'request_appointment_booking'],
    allowedKnowledgeScopes: ['public'],
  });
  // Never more than the assistant itself allows.
  assert.deepEqual(
    resolveTurnPolicy({ type: 'visitor', sessionId: assistantId }, { allowedTools: ['request_human_handoff'], allowedKnowledgeScopes: ['public'] }).allowedTools,
    [],
  );
  assert.deepEqual(resolveTurnPolicy({ type: 'staff', userId: assistantId }, version), version);
  assert.deepEqual(
    resolveTurnPolicy({ type: 'visitor', sessionId: assistantId }, { allowedTools: [], allowedKnowledgeScopes: ['staff_only'] }).allowedKnowledgeScopes,
    [],
  );
});

test('visitor projections expose only safe citation and message fields', () => {
  const citationsJson = JSON.stringify([
    { sourceId: 'doc-1', chunkId: 'chunk-1', title: 'Opening hours', score: 0.9 },
    { sourceId: 'doc-1', chunkId: 'chunk-2', title: 'Opening hours' },
    { sourceId: 7, title: 'bad' },
    'junk',
  ]);
  assert.deepEqual(toVisitorCitations({ citationsJson }), [{ sourceId: 'doc-1', title: 'Opening hours' }]);
  assert.deepEqual(toVisitorCitations({ citationsJson: '{not json' }), []);
  assert.deepEqual(toVisitorCitations({}), []);

  const serialized = serializeVisitorMessage({
    id: 'm1', sequenceNumber: 2, role: 'assistant', content: 'Open 9-5',
    metadata: { citationsJson, model: 'secret-model', inputTokens: 10, requestId: 'r' },
    createdAt: new Date('2026-12-01T00:00:00Z'),
  });
  assert.deepEqual(Object.keys(serialized).sort(), ['citations', 'content', 'createdAt', 'id', 'role', 'sequenceNumber']);
  assert.equal(JSON.stringify(serialized).includes('secret-model'), false);
});

test('widget environment settings have bounded defaults', () => {
  const values = validateEnv(baseEnv);
  assert.equal(values.widgetSessionTtlSeconds, 1800);
  assert.equal(values.widgetSessionsPerInstallationPerHour, 300);
  assert.equal(values.widgetSessionMaxConversations, 3);
  assert.equal(values.widgetSessionMaxTurns, 30);
  assert.throws(() => validateEnv({ ...baseEnv, WIDGET_SESSION_TTL_SECONDS: '59' }), /WIDGET_SESSION_TTL_SECONDS/);
  assert.throws(() => validateEnv({ ...baseEnv, WIDGET_SESSION_MAX_TURNS: '0' }), /WIDGET_SESSION_MAX_TURNS/);
});

test('visitor handoff and handoff-message inputs are strict; message idempotency is mandatory', () => {
  assert.deepEqual(validateVisitorHandoffInput(undefined), { reason: 'Visitor requested a human.' });
  assert.deepEqual(validateVisitorHandoffInput({ reason: '  Need help with an invoice ' }), { reason: 'Need help with an invoice' });
  assert.throws(() => validateVisitorHandoffInput({ reason: '' }), validationError);
  assert.throws(() => validateVisitorHandoffInput({ reason: 'x'.repeat(501) }), validationError);
  assert.throws(() => validateVisitorHandoffInput({ reason: 'ok', priority: 'high' }), validationError);

  assert.deepEqual(validateVisitorMessageInput({ content: ' Hello ' }, 'msg-1'), { content: 'Hello', idempotencyKey: 'msg-1' });
  assert.throws(() => validateVisitorMessageInput({ content: 'Hello' }, undefined), { statusCode: 400, code: 'IDEMPOTENCY_KEY_REQUIRED' });
  assert.throws(() => validateVisitorMessageInput({ content: 'Hello', consent: { granted: true } }, 'k'), validationError);
  assert.throws(() => validateVisitorMessageInput({ content: 'Hello', role: 'operator' }, 'k'), validationError);
});

test('visitor tool idempotency keys are scoped to the conversation; staff keys are unchanged', () => {
  const base = { turnIdempotencyKey: 'same-key', aiRequestId: 'req-12345678' };
  const convA = '11111111-1111-4111-8111-111111111111';
  const convB = '22222222-2222-4222-8222-222222222222';
  assert.equal(buildToolIdempotencyBase({ ...base, conversationId: convA }), 'same-key');
  assert.equal(buildToolIdempotencyBase({ ...base, conversationId: convA, actorType: 'staff' }), 'same-key');
  const visitorA = buildToolIdempotencyBase({ ...base, conversationId: convA, actorType: 'visitor' });
  const visitorB = buildToolIdempotencyBase({ ...base, conversationId: convB, actorType: 'visitor' });
  assert.match(visitorA, /^v:[0-9a-f]{64}$/);
  assert.notEqual(visitorA, visitorB);
  assert.equal(visitorA.includes('same-key'), false);
  assert.ok(`${visitorA}:t4:booking`.length <= 128);
});

test('visitor action projection hides resource IDs and server messages', () => {
  assert.deepEqual(toVisitorActions([
    { toolName: 'request_appointment_booking', status: 'executed', message: 'internal text', resourceType: 'booking_request', resourceId: 'secret-id', bookingStatus: 'pending_approval' },
    { toolName: 'request_lead_capture', status: 'rejected', code: 'CONSENT_REQUIRED', message: 'internal text' },
  ]), [
    { toolName: 'request_appointment_booking', status: 'executed', resourceType: 'booking_request', bookingStatus: 'pending_approval' },
    { toolName: 'request_lead_capture', status: 'rejected', code: 'CONSENT_REQUIRED' },
  ]);
});
