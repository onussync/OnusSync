import { createHash, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, sign, verify } from 'node:crypto';

// A faithful in-memory model of the OnusSync mobile API (Mobile 05-08): same routes, strict body
// validation, signing messages, token formats, error codes, rotation with reuse detection,
// idempotent sends, and identity assertions. It verifies real ECDSA signatures, so tests prove
// the SDK's cryptography, not just its request shapes.

const INSTALL_CONTEXT = 'onussync.mobile.installation.v1';
const AUTH_CONTEXT = 'onussync.mobile.authentication.v1';
const ACCESS_TTL_MS = 900_000;
const REFRESH_TTL_MS = 30 * 86_400_000;
const PUBLIC_APP_ID = 'pub_app_0123456789abcdef';
const b64url = (buffer) => Buffer.from(buffer).toString('base64url');
const sha256Hex = (buffer) => createHash('sha256').update(buffer).digest('hex');

export function createFakeBackend(options = {}) {
  const now = { value: Date.UTC(2026, 11, 2, 12, 0, 0) };
  const app = {
    publicAppId: options.publicAppId ?? PUBLIC_APP_ID,
    packageName: options.packageName ?? 'com.example.shop',
    disabled: false,
    requireIntegrity: options.requireIntegrity ?? false,
  };
  const tenant = { suspended: false };
  const devices = new Map();
  const authChallenges = new Map();
  const installChallenges = new Map();
  const sessionsByAccess = new Map();
  const sessionsById = new Map();
  const endUsers = new Map();
  const conversations = new Map();
  const idempotency = new Map();
  const conversationCreates = new Map();
  const nonces = new Map();
  // Mobile 11: one FCM token per device, and the generic payloads the server would send.
  const pushTokens = new Map();
  const pushOutbox = [];
  const identityPair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const identityKeys = new Map([['key-1', identityPair.publicKey]]);

  const log = [];
  const faults = [];
  const counters = { aiCalls: 0, refreshes: 0, refreshReuseDetected: 0, registrations: 0, authentications: 0, pushRegistrations: 0 };

  const newEndUser = (externalUserId = null) => {
    const user = { id: randomUUID(), externalUserId };
    endUsers.set(user.id, user);
    return user;
  };

  const iso = (ms) => new Date(ms).toISOString();
  const json = (status, body, headers = {}) =>
    new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const err = (status, code, message = code, headers) => json(status, { error: { code, message } }, headers);

  class Reply extends Error {
    constructor(response) {
      super('reply');
      this.response = response;
    }
  }
  const stop = (status, code, message, headers) => {
    throw new Reply(err(status, code, message, headers));
  };
  const strict = (body, allowed) => {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) stop(400, 'VALIDATION_ERROR', 'Request body must be a JSON object.');
    if (Object.keys(body).some((key) => !allowed.includes(key))) stop(400, 'VALIDATION_ERROR', 'Request body contains unsupported fields.');
    return body;
  };

  function requireApp(publicAppId) {
    if (publicAppId !== app.publicAppId) stop(404, 'MOBILE_APP_NOT_FOUND', 'Mobile app not found.');
    if (app.disabled) stop(403, 'MOBILE_APP_DISABLED', 'This mobile app is disabled.');
    if (tenant.suspended) stop(403, 'TENANT_SUSPENDED', 'This business account is currently suspended.');
  }

  function parseP256(base64) {
    try {
      const der = Buffer.from(base64, 'base64');
      const key = createPublicKey({ key: der, format: 'der', type: 'spki' });
      if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
      return { key, der, fingerprint: sha256Hex(der), publicKey: der.toString('base64') };
    } catch {
      return null;
    }
  }

  const proofValid = (device, message, signature) => {
    try {
      return verify('sha256', Buffer.from(message), { key: device.keyObject, dsaEncoding: 'der' }, Buffer.from(signature, 'base64'));
    } catch {
      return false;
    }
  };

  function issueSession(device) {
    const session = {
      id: randomUUID(),
      deviceId: device.id,
      accessToken: `oma_${b64url(randomBytes(32))}`,
      accessExpiresAt: now.value + ACCESS_TTL_MS,
      refreshToken: `omr_${b64url(randomBytes(32))}`,
      refreshOperationId: randomUUID(),
      replayByToken: new Map(),
      refreshExpiresAt: now.value + REFRESH_TTL_MS,
      retired: new Set(),
      revoked: false,
    };
    sessionsByAccess.set(session.accessToken, session);
    sessionsById.set(session.id, session);
    return session;
  }

  const serializeSession = (session) => ({
    sessionId: session.id,
    tokenType: 'Bearer',
    accessToken: session.accessToken,
    accessTokenExpiresAt: iso(session.accessExpiresAt),
    refreshToken: session.refreshToken,
    refreshTokenExpiresAt: iso(session.refreshExpiresAt),
    refreshOperationId: session.refreshOperationId,
  });

  function authenticate(headers) {
    const match = /^Bearer (oma_[A-Za-z0-9_-]{43})$/.exec(headers.get('authorization') ?? '');
    const session = match ? sessionsByAccess.get(match[1]) : undefined;
    const device = session ? devices.get(session.deviceId) : undefined;

    if (!session || session.revoked || session.accessExpiresAt <= now.value || !device || device.status !== 'active') {
      stop(401, 'MOBILE_SESSION_INVALID', 'The session is not valid.', { 'WWW-Authenticate': 'Bearer' });
    }
    if (app.disabled) stop(403, 'MOBILE_APP_DISABLED', 'This mobile app is disabled.');
    if (tenant.suspended) stop(403, 'TENANT_SUSPENDED', 'This business account is currently suspended.');
    return { session, device };
  }

  const liveSessions = (deviceId) => [...sessionsById.values()].filter((s) => s.deviceId === deviceId && !s.revoked);
  const dropTokenIfSignedOut = (deviceId) => {
    if (liveSessions(deviceId).length === 0) pushTokens.delete(deviceId);
  };
  const revokeDeviceSessions = (deviceId) => {
    let count = 0;
    for (const session of sessionsById.values()) {
      if (session.deviceId === deviceId && !session.revoked) {
        session.revoked = true;
        count += 1;
      }
    }
    pushTokens.delete(deviceId);
    return count;
  };

  const serializeConversation = (c) => ({
    id: c.id,
    status: c.status,
    messageCount: c.messages.length,
    createdAt: iso(c.createdAt),
    lastMessageAt: c.messages.length ? iso(c.messages.at(-1).createdAtMs) : null,
  });
  const serializeMessage = (m) => ({
    id: m.id,
    sequenceNumber: m.sequenceNumber,
    role: m.role,
    content: m.content,
    citations: m.citations ?? [],
    createdAt: iso(m.createdAtMs),
  });

  function ownedConversation(device, id) {
    const conversation = conversations.get(id);
    if (!conversation || conversation.endUserId !== device.endUserId) stop(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
    return conversation;
  }

  const addMessage = (conversation, role, content) => {
    const message = { id: randomUUID(), sequenceNumber: conversation.messages.length + 1, role, content, createdAtMs: now.value };
    conversation.messages.push(message);
    return message;
  };

  // ---- Route handlers ---------------------------------------------------------------------------

  const routes = {
    'POST /installations/challenges': ({ body }) => {
      const input = strict(body, ['publicAppId', 'packageName', 'publicKey', 'publicKeyAlgorithm']);
      requireApp(input.publicAppId);
      if (input.packageName !== app.packageName) stop(403, 'MOBILE_PACKAGE_MISMATCH', 'The package does not match this mobile app.');
      const parsed = parseP256(input.publicKey);
      if (!parsed) stop(400, 'INVALID_PUBLIC_KEY', 'publicKey must be a base64 SubjectPublicKeyInfo P-256 (prime256v1) key.');
      const challenge = b64url(randomBytes(32));
      const id = randomUUID();
      const message = [INSTALL_CONTEXT, id, app.publicAppId, app.packageName, parsed.fingerprint, challenge].join('\n');
      installChallenges.set(id, { challenge, parsed, message, used: false });
      return json(201, {
        challengeId: id,
        challenge,
        expiresAt: iso(now.value + 300_000),
        signing: { algorithm: 'SHA256withECDSA', message },
        integrity: { required: app.requireIntegrity, requestHash: b64url(createHash('sha256').update(message).digest()) },
      });
    },

    'POST /installations': ({ body }) => {
      const input = strict(body, ['publicAppId', 'challengeId', 'challenge', 'signature', 'integrityToken', 'installation']);
      requireApp(input.publicAppId);
      const challenge = installChallenges.get(input.challengeId);
      if (!challenge || challenge.challenge !== input.challenge) stop(400, 'MOBILE_CHALLENGE_INVALID', 'The challenge is not valid.');
      if (challenge.used) stop(400, 'MOBILE_CHALLENGE_REPLAYED', 'The challenge has already been used.');
      challenge.used = true;
      if (input.installation !== undefined) strict(input.installation, ['appVersionName', 'appVersionCode', 'androidSdkInt', 'manufacturer', 'model', 'sdkVersion']);
      if (app.requireIntegrity) {
        const expected = `fake-integrity.${createHash('sha256').update(challenge.message).digest('base64url')}`;
        if (!input.integrityToken) stop(403, 'MOBILE_ATTESTATION_REQUIRED', 'Device attestation is required.');
        if (input.integrityToken !== expected) stop(403, 'MOBILE_ATTESTATION_FAILED', 'Device attestation failed.');
      }
      const device = { id: randomUUID(), status: 'active', keyObject: challenge.parsed.key, fingerprint: challenge.parsed.fingerprint, endUserId: newEndUser().id, meta: input.installation ?? {}, integrityStatus: input.integrityToken ? 'verified' : 'unverified' };
      if (!proofValid(device, challenge.message, input.signature)) stop(403, 'MOBILE_PROOF_INVALID', 'Proof of key possession could not be verified.');
      devices.set(device.id, device);
      counters.registrations += 1;
      return json(201, { device: { deviceId: device.id, created: true, integrityStatus: device.integrityStatus, integrityRequired: app.requireIntegrity } });
    },

    'POST /auth/challenges': ({ body }) => {
      const input = strict(body, ['publicAppId', 'deviceId']);
      requireApp(input.publicAppId);
      const device = devices.get(input.deviceId);
      if (!device || device.status !== 'active') stop(403, 'MOBILE_DEVICE_NOT_AUTHORIZED', 'This device is not allowed to authenticate.');
      const challenge = b64url(randomBytes(32));
      const id = randomUUID();
      const message = [AUTH_CONTEXT, id, app.publicAppId, app.packageName, device.id, device.fingerprint, challenge].join('\n');
      authChallenges.set(id, { challenge, message, deviceId: device.id, used: false });
      return json(201, { challengeId: id, challenge, expiresAt: iso(now.value + 300_000), signing: { algorithm: 'SHA256withECDSA', message } });
    },

    'POST /auth/sessions': ({ body }) => {
      const input = strict(body, ['publicAppId', 'deviceId', 'challengeId', 'challenge', 'signature']);
      requireApp(input.publicAppId);
      const device = devices.get(input.deviceId);
      const challenge = authChallenges.get(input.challengeId);
      if (!device || device.status !== 'active') stop(403, 'MOBILE_DEVICE_NOT_AUTHORIZED', 'This device is not allowed to authenticate.');
      if (!challenge || challenge.deviceId !== device.id || challenge.challenge !== input.challenge) stop(400, 'MOBILE_CHALLENGE_INVALID', 'The challenge is not valid.');
      if (challenge.used) stop(400, 'MOBILE_CHALLENGE_REPLAYED', 'The challenge has already been used.');
      challenge.used = true;
      if (!proofValid(device, challenge.message, input.signature)) stop(403, 'MOBILE_PROOF_INVALID', 'Proof of key possession could not be verified.');
      counters.authentications += 1;
      return json(201, { session: serializeSession(issueSession(device)) });
    },

    'POST /auth/sessions/refresh': ({ body, headers }) => {
      const input = strict(body, ['publicAppId', 'refreshToken']);
      requireApp(input.publicAppId);
      const owner = [...sessionsById.values()].find((s) => s.refreshToken === input.refreshToken || s.retired.has(input.refreshToken));
      const invalid = () => stop(401, 'MOBILE_REFRESH_TOKEN_INVALID', 'The refresh token is not valid.');
      if (!owner || owner.revoked) invalid();
      if (owner.retired.has(input.refreshToken)) {
        const replay = owner.replayByToken.get(input.refreshToken);
        if (replay && headers.get('x-refresh-operation-id') === replay.operationId) {
          if (now.value <= replay.until) return json(200, { session: replay.response });
          invalid(); // Same operation outside its recovery window is expired, not a theft signal.
        }
        counters.refreshReuseDetected += 1;
        revokeDeviceSessions(owner.deviceId);
        invalid();
      }
      if (owner.refreshExpiresAt <= now.value) invalid();
      const device = devices.get(owner.deviceId);
      if (device.status !== 'active') stop(403, 'MOBILE_DEVICE_REVOKED', 'This device is no longer allowed.');
      if (headers.get('x-refresh-operation-id') !== owner.refreshOperationId) invalid();
      counters.refreshes += 1;
      const oldToken = owner.refreshToken;
      const operationId = owner.refreshOperationId;
      owner.retired.add(owner.refreshToken);
      sessionsByAccess.delete(owner.accessToken);
      owner.accessToken = `oma_${b64url(randomBytes(32))}`;
      owner.accessExpiresAt = now.value + ACCESS_TTL_MS;
      owner.refreshToken = `omr_${b64url(randomBytes(32))}`;
      owner.refreshOperationId = randomUUID();
      sessionsByAccess.set(owner.accessToken, owner);
      const response = serializeSession(owner);
      owner.replayByToken.set(oldToken, { operationId, response, until: now.value + 60_000 });
      return json(200, { session: response });
    },

    'GET /auth/sessions': ({ headers }) => {
      const { session, device } = authenticate(headers);
      const list = [...sessionsById.values()].filter((s) => s.deviceId === device.id && !s.revoked);
      return json(200, { sessions: list.map((s) => ({ sessionId: s.id, current: s.id === session.id, createdAt: iso(now.value), lastUsedAt: null, expiresAt: iso(s.refreshExpiresAt) })) });
    },

    'DELETE /auth/sessions/:id': ({ headers, params }) => {
      const { device } = authenticate(headers);
      const target = sessionsById.get(params.id);
      if (!target || target.deviceId !== device.id || target.revoked) stop(404, 'MOBILE_SESSION_NOT_FOUND', 'Session not found.');
      target.revoked = true;
      dropTokenIfSignedOut(device.id);
      return json(204);
    },

    'POST /auth/logout': ({ headers }) => {
      const { session, device } = authenticate(headers);
      session.revoked = true;
      dropTokenIfSignedOut(device.id);
      return json(204);
    },

    'POST /auth/logout-all': ({ headers }) => json(200, { revokedSessions: revokeDeviceSessions(authenticate(headers).device.id) }),

    'POST /conversations': ({ headers, body }) => {
      const { device } = authenticate(headers);
      strict(body ?? {}, []);
      const clientKey = headers.get('idempotency-key');
      if (typeof clientKey !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(clientKey)) {
        stop(400, 'IDEMPOTENCY_KEY_REQUIRED', 'A valid Idempotency-Key header is required.');
      }
      const createKey = `${device.endUserId}:${clientKey}`;
      const existing = conversationCreates.get(createKey);
      if (existing) return json(200, { conversation: serializeConversation(existing), idempotentReplay: true });
      const conversation = { id: randomUUID(), endUserId: device.endUserId, status: 'active', messages: [], createdAt: now.value };
      conversations.set(conversation.id, conversation);
      conversationCreates.set(createKey, conversation);
      now.value += 1000;
      return json(201, { conversation: serializeConversation(conversation), idempotentReplay: false });
    },

    'GET /conversations': ({ headers, query }) => {
      const { device } = authenticate(headers);
      const limit = Number(query.get('limit') ?? 20);
      const offset = query.get('cursor') ? Number(Buffer.from(query.get('cursor'), 'base64url').toString()) : 0;
      const mine = [...conversations.values()].filter((c) => c.endUserId === device.endUserId).sort((a, b) => b.createdAt - a.createdAt);
      const page = mine.slice(offset, offset + limit);
      return json(200, {
        conversations: page.map(serializeConversation),
        nextCursor: offset + limit < mine.length ? Buffer.from(String(offset + limit)).toString('base64url') : null,
      });
    },

    'GET /conversations/:id': ({ headers, params }) =>
      json(200, { conversation: serializeConversation(ownedConversation(authenticate(headers).device, params.id)) }),

    'GET /conversations/:id/messages': ({ headers, params, query }) => {
      const conversation = ownedConversation(authenticate(headers).device, params.id);
      const after = Number(query.get('afterSequence') ?? 0);
      const limit = Number(query.get('limit') ?? 50);
      const rest = conversation.messages.filter((m) => m.sequenceNumber > after);
      const page = rest.slice(0, limit);
      return json(200, {
        conversationId: conversation.id,
        messages: page.map(serializeMessage),
        hasMore: rest.length > page.length,
        nextAfterSequence: rest.length > page.length ? page.at(-1).sequenceNumber : null,
      });
    },

    'POST /conversations/:id/messages': ({ headers, params, body }) => {
      const { device } = authenticate(headers);
      const key = headers.get('idempotency-key');
      if (!key) stop(400, 'IDEMPOTENCY_KEY_REQUIRED', 'An Idempotency-Key header is required.');
      const input = strict(body, ['content', 'consent']);
      const conversation = ownedConversation(device, params.id);
      const replayKey = `${conversation.id}:${key}`;
      const previous = idempotency.get(replayKey);
      if (previous) {
        if (previous.content !== input.content) stop(409, 'IDEMPOTENCY_KEY_CONFLICT', 'Idempotency key was already used with a different message.');
        return json(200, { ...previous.response, idempotentReplay: true });
      }
      if (conversation.status === 'closed') stop(409, 'CONVERSATION_CLOSED', 'This conversation is closed.');
      if (typeof input.content !== 'string' || input.content.length < 1 || input.content.length > 4000) stop(400, 'VALIDATION_ERROR', 'content must be between 1 and 4000 characters.');
      let response;
      if (conversation.status !== 'active') {
        response = { conversationId: conversation.id, mode: 'human', userMessage: serializeMessage(addMessage(conversation, 'user', input.content)), assistantMessage: null, answer: null, actions: [], idempotentReplay: false };
      } else {
        counters.aiCalls += 1;
        const user = addMessage(conversation, 'user', input.content);
        const assistant = addMessage(conversation, 'assistant', `Echo: ${input.content}`);
        assistant.citations = [{ sourceId: 'doc-1', title: 'FAQ' }];
        response = { conversationId: conversation.id, mode: 'ai', userMessage: serializeMessage(user), assistantMessage: serializeMessage(assistant), answer: { grounded: true, status: 'answered' }, actions: [], idempotentReplay: false };
      }
      idempotency.set(replayKey, { content: input.content, response });
      return json(201, response);
    },

    'POST /conversations/:id/handoff': ({ headers, params, body }) => {
      const conversation = ownedConversation(authenticate(headers).device, params.id);
      strict(body ?? {}, ['reason']);
      if (conversation.status === 'closed') stop(409, 'CONVERSATION_CLOSED', 'This conversation is closed.');
      const created = conversation.status === 'active';
      if (created) conversation.status = 'pending_human';
      return json(created ? 201 : 200, { conversation: serializeConversation(conversation), handoff: { status: 'pending', createdAt: iso(now.value) }, created });
    },

    'POST /conversations/:id/handoff/return-to-ai': ({ headers, params }) => {
      const conversation = ownedConversation(authenticate(headers).device, params.id);
      if (conversation.status === 'closed') stop(409, 'CONVERSATION_CLOSED', 'Closed conversations cannot return to AI.');
      conversation.status = 'active';
      return json(200, { conversation: serializeConversation(conversation) });
    },

    'PUT /push/token': ({ headers, body }) => {
      const { device } = authenticate(headers);
      const input = strict(body, ['token', 'appVersionName', 'preferences']);
      if (typeof input.token !== 'string' || !/^[A-Za-z0-9_:.-]{20,4096}$/.test(input.token)) stop(400, 'VALIDATION_ERROR', 'token is not a valid FCM registration token.');
      const prefs = input.preferences === undefined ? {} : strict(input.preferences, ['handoffReplies', 'handoffStatus', 'conversationUpdates']);
      for (const [deviceId, entry] of pushTokens) {
        if (entry.token === input.token && deviceId !== device.id) stop(409, 'PUSH_TOKEN_CONFLICT', 'This push token cannot be registered for this device.');
      }
      const existing = pushTokens.get(device.id);
      const preferences = { handoffReplies: true, handoffStatus: true, conversationUpdates: true, ...(existing?.preferences ?? {}), ...prefs };
      const status = !existing ? 'registered' : existing.token === input.token ? 'updated' : 'rotated';
      pushTokens.set(device.id, { token: input.token, preferences, registeredAt: now.value });
      counters.pushRegistrations += 1;
      return json(status === 'registered' ? 201 : 200, { status, preferences });
    },

    'GET /push/token': ({ headers }) => {
      const { device } = authenticate(headers);
      const entry = pushTokens.get(device.id);
      return json(200, {
        registered: Boolean(entry),
        preferences: entry?.preferences ?? { handoffReplies: true, handoffStatus: true, conversationUpdates: true },
        lastRegisteredAt: entry ? iso(entry.registeredAt) : null,
      });
    },

    'DELETE /push/token': ({ headers }) => {
      pushTokens.delete(authenticate(headers).device.id);
      return json(204);
    },

    'PATCH /push/preferences': ({ headers, body }) => {
      const { device } = authenticate(headers);
      const input = strict(body, ['handoffReplies', 'handoffStatus', 'conversationUpdates']);
      const entry = pushTokens.get(device.id);
      if (!entry) stop(404, 'PUSH_TOKEN_NOT_REGISTERED', 'No push token is registered for this device.');
      entry.preferences = { ...entry.preferences, ...input };
      return json(200, { preferences: entry.preferences });
    },

    'GET /identity': ({ headers }) => {
      const { device } = authenticate(headers);
      return json(200, { identified: endUsers.get(device.endUserId).externalUserId !== null });
    },

    'POST /identity/nonces': ({ headers, body }) => {
      const { device } = authenticate(headers);
      strict(body ?? {}, []);
      const nonce = b64url(randomBytes(24));
      nonces.set(nonce, { deviceId: device.id, expiresAt: now.value + 300_000, spent: false });
      return json(201, { nonce, expiresAt: iso(now.value + 300_000) });
    },

    'POST /identity/link': ({ headers, body }) => {
      const { device } = authenticate(headers);
      const { assertion } = strict(body, ['assertion']);
      const rejected = () => stop(403, 'MOBILE_IDENTITY_ASSERTION_INVALID', 'The identity assertion could not be verified.');
      const parts = typeof assertion === 'string' ? assertion.split('.') : [];
      if (parts.length !== 3) rejected();
      let header;
      let payload;
      try {
        header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
        payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
      } catch {
        rejected();
      }
      const key = identityKeys.get(header.kid);
      if (!key || header.alg !== 'ES256') rejected();
      if (!verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(parts[2], 'base64url'))) rejected();
      if (payload.aud !== app.publicAppId || typeof payload.sub !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(payload.sub)) rejected();
      if (payload.exp * 1000 <= now.value) stop(400, 'MOBILE_IDENTITY_ASSERTION_EXPIRED', 'The identity assertion has expired. Request a new one.');
      const nonce = nonces.get(payload.nonce);
      if (!nonce || nonce.deviceId !== device.id || nonce.spent || nonce.expiresAt <= now.value) stop(400, 'MOBILE_IDENTITY_NONCE_INVALID', 'The identity nonce is invalid, expired, or already used.');
      const current = endUsers.get(device.endUserId);
      if (current.externalUserId === payload.sub) return json(200, { identified: true, mergedWithExistingCustomer: false, movedConversations: 0, alreadyLinked: true });
      if (current.externalUserId !== null) stop(409, 'MOBILE_IDENTITY_ALREADY_LINKED', 'This device is linked to a different customer. Unlink it first.');
      nonce.spent = true;
      const existing = [...endUsers.values()].find((u) => u.externalUserId === payload.sub);
      let moved = 0;
      if (existing) {
        for (const c of conversations.values()) {
          if (c.endUserId === current.id) {
            c.endUserId = existing.id;
            moved += 1;
          }
        }
        device.endUserId = existing.id;
      } else {
        current.externalUserId = payload.sub;
      }
      return json(200, { identified: true, mergedWithExistingCustomer: Boolean(existing), movedConversations: moved, alreadyLinked: false });
    },

    'POST /identity/unlink': ({ headers, body }) => {
      const { device } = authenticate(headers);
      strict(body ?? {}, []);
      const linked = endUsers.get(device.endUserId).externalUserId !== null;
      if (linked) device.endUserId = newEndUser().id;
      return json(200, { identified: false, unlinked: linked });
    },
  };

  const compiled = Object.entries(routes).map(([signature, handler]) => {
    const [method, pattern] = signature.split(' ');
    const regex = new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`);
    return { method, regex, handler };
  });

  // ---- Fetch entry point with fault injection -----------------------------------------------------

  async function handle(request) {
    const { pathname, searchParams } = request.url;
    const path = pathname.replace(/^.*\/api\/v1\/mobile/, '');

    for (const route of compiled) {
      const match = route.method === request.method ? route.regex.exec(path) : null;
      if (!match) continue;
      try {
        return await route.handler({ body: request.body, headers: request.headers, query: searchParams, params: match.groups ?? {} });
      } catch (error) {
        if (error instanceof Reply) return error.response;
        throw error;
      }
    }
    return err(404, 'NOT_FOUND', 'Not found.');
  }

  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    let body;
    if (typeof init.body === 'string') body = JSON.parse(init.body);
    const route = `${init.method ?? 'GET'} ${url.pathname.replace(/^.*\/api\/v1\/mobile/, '')}`;
    const entry = { method: init.method ?? 'GET', path: url.pathname, route, headers, body, url };
    log.push(entry);

    const fault = faults.find((f) => f.match.test(route) && f.times > 0);
    if (fault) {
      fault.times -= 1;
      if (fault.kind === 'network') throw new TypeError('fetch failed');
      if (fault.kind === 'response') return fault.response();
      if (fault.kind === 'hang') {
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
      }
      if (fault.kind === 'drop-response') {
        // The server processes the request, but the client never hears back.
        await handle({ ...entry, url });
        throw new TypeError('fetch failed');
      }
    }

    return handle({ ...entry, url });
  };

  const fail = (kind, match, times, extra = {}) => faults.push({ kind, match, times, ...extra });

  return {
    app,
    tenant,
    now,
    fetch: fetchImpl,
    log,
    counters,
    devices,
    endUsers,
    conversations,
    sessionsById,
    pushTokens,
    pushOutbox,
    identityPrivateKey: identityPair.privateKey,

    requestsTo: (route) => log.filter((entry) => entry.route === route),
    advance: (ms) => {
      now.value += ms;
    },
    failNetwork: (match, times = 1) => fail('network', match, times),
    dropResponse: (match, times = 1) => fail('drop-response', match, times),
    hang: (match, times = 1) => fail('hang', match, times),
    failWith: (match, status, code, times = 1, headers) => fail('response', match, times, { response: () => err(status, code, code, headers) }),
    respondWith: (match, make, times = 1) => fail('response', match, times, { response: make }),
    clearFaults: () => {
      faults.length = 0;
    },

    revokeDevice: (deviceId) => {
      devices.get(deviceId).status = 'revoked';
      revokeDeviceSessions(deviceId);
    },
    revokeAllSessions: (deviceId) => revokeDeviceSessions(deviceId),
    operatorReply: (conversationId, text) => {
      const conversation = conversations.get(conversationId);
      conversation.status = 'human_active';
      addMessage(conversation, 'operator', text);
      // The server's generic push: identifiers only (see backend buildFcmMessage), addressed by token.
      const device = [...devices.values()].find((d) => d.endUserId === conversation.endUserId);
      const entry = device && pushTokens.get(device.id);
      if (entry?.preferences.handoffReplies) {
        pushOutbox.push({ token: entry.token, data: { onussync: '1', type: 'handoff_reply', conversationId } });
      }
    },
    closeConversation: (conversationId) => {
      conversations.get(conversationId).status = 'closed';
    },

    /** Mint an identity assertion the way a customer's business backend would. */
    signAssertion({ customerId, nonce, aud = app.publicAppId, kid = 'key-1', lifetimeSeconds = 120, key = identityPair.privateKey }) {
      const iat = Math.floor(now.value / 1000);
      const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid })).toString('base64url');
      const payload = Buffer.from(JSON.stringify({ aud, sub: customerId, nonce, iat, exp: iat + lifetimeSeconds })).toString('base64url');
      const signature = sign('sha256', Buffer.from(`${header}.${payload}`), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      return `${header}.${payload}.${signature}`;
    },
  };
}

export { PUBLIC_APP_ID };
