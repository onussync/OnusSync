import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { env } from '../dist/config/env.js';
import { errorHandler } from '../dist/middlewares/error-handler.js';
import { validateMcpDelegation, exposedMcpTools } from '../dist/modules/mcp/mcp.delegation.js';
import { createInternalMcpRouter } from '../dist/modules/mcp/mcp.routes.js';
import { createBusinessMcpServer } from '../dist/modules/mcp/mcp.server.js';
import { HttpError } from '../dist/utils/http-error.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const OTHER_BUSINESS = '99999999-9999-4999-8999-999999999999';
const LOCATION = '66666666-6666-4666-8666-666666666666';
const RESOURCE = '77777777-7777-4777-8777-777777777777';

function delegation(overrides = {}) {
  return {
    businessId: BUSINESS,
    locationId: LOCATION,
    assistantId: '22222222-2222-4222-8222-222222222222',
    assistantVersionId: '33333333-3333-4333-8333-333333333333',
    conversationId: '44444444-4444-4444-8444-444444444444',
    allowedTools: ['lookup_availability'],
    ...overrides,
  };
}

const SLOT = {
  slotId: '88888888-8888-4888-8888-888888888888',
  businessId: BUSINESS,
  locationId: LOCATION,
  resourceId: RESOURCE,
  resourceName: 'Room A',
  serviceType: 'Consultation',
  startsAt: new Date('2027-01-05T10:00:00.000Z'),
  endsAt: new Date('2027-01-05T10:30:00.000Z'),
  capacity: 1,
};

function fakeDeps({ allowed = true, slots = [SLOT], error } = {}) {
  const calls = { authorize: [], query: [] };
  return {
    calls,
    deps: {
      async authorizeTool(d, tool) {
        calls.authorize.push({ d, tool });
        return allowed;
      },
      async queryAvailability(query) {
        calls.query.push(query);
        if (error) throw error;
        return slots;
      },
    },
  };
}

async function connectInMemory(d, deps) {
  const server = createBusinessMcpServer(d, deps);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function signWorkerToken({ scope = 'mcp:tools', delegation: claim, subject = 'service:ai-worker' } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const enc = (v) => Buffer.from(JSON.stringify(v), 'utf8').toString('base64url');
  const payload = {
    iss: env.aiInternalAuthAudience,
    aud: env.aiInternalAuthIssuer,
    sub: subject,
    iat: now,
    exp: now + 60,
    jti: randomBytes(8).toString('base64url'),
    scope,
  };
  if (claim !== undefined) payload.delegation = claim;
  const input = `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(payload)}`;
  const sig = createHmac('sha256', env.aiInternalAuthSecret).update(input, 'ascii').digest('base64url');
  return `${input}.${sig}`;
}

async function startHttpServer(deps) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));
  app.use('/mcp', createInternalMcpRouter(deps));
  app.use(errorHandler);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  return { url: new URL(`http://127.0.0.1:${port}/mcp`), close: () => new Promise((r) => server.close(r)) };
}

test('delegation validation is strict and fails closed', () => {
  assert.deepEqual(validateMcpDelegation(delegation()), delegation());
  assert.equal(validateMcpDelegation(delegation({ locationId: null })).locationId, null);
  const bad = [
    undefined,
    null,
    [],
    'x',
    delegation({ businessId: 'not-a-uuid' }),
    delegation({ allowedTools: 'lookup_availability' }),
    delegation({ allowedTools: ['DROP TABLE'] }),
    { ...delegation(), extra: true },
    (() => { const d = delegation(); delete d.conversationId; return d; })(),
  ];
  for (const raw of bad) {
    assert.throws(() => validateMcpDelegation(raw), (e) => e instanceof HttpError && e.statusCode === 403);
  }
  assert.deepEqual(exposedMcpTools(delegation({ allowedTools: ['request_lead_capture'] })), []);
  assert.deepEqual(
    exposedMcpTools(delegation({ allowedTools: ['request_lead_capture', 'lookup_availability'] })),
    ['lookup_availability'],
  );
});

test('only lookup_availability is exposed, and only when delegated (permission parity)', async () => {
  const allTools = delegation({
    allowedTools: ['lookup_availability', 'request_lead_capture', 'request_appointment_booking', 'request_human_handoff'],
  });
  const client = await connectInMemory(allTools, fakeDeps().deps);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), ['lookup_availability']);
  assert.equal(tools[0].annotations.readOnlyHint, true);
  assert.equal(tools[0].inputSchema.additionalProperties, false);
  assert.ok(!('businessId' in tools[0].inputSchema.properties));
  await client.close();

  const { deps, calls } = fakeDeps();
  const denied = await connectInMemory(delegation({ allowedTools: [] }), deps);
  // With zero delegated tools the SDK omits the tools capability entirely (-32601).
  const listed = await denied.listTools().catch((e) => e);
  assert.ok(listed instanceof Error ? listed.code === -32601 : listed.tools.length === 0);
  const result = await denied.callTool({ name: 'lookup_availability', arguments: {} }).catch((e) => e);
  assert.ok(result instanceof Error || result.isError === true);
  assert.equal(calls.query.length, 0);
  await denied.close();
});

test('tenant scope comes only from delegation; tenant fields in arguments are rejected', async () => {
  const { deps, calls } = fakeDeps();
  const client = await connectInMemory(delegation(), deps);

  const ok = await client.callTool({
    name: 'lookup_availability',
    arguments: { resourceId: RESOURCE, serviceType: ' Consultation ', limit: 3 },
  });
  assert.equal(ok.isError, undefined);
  assert.equal(ok.structuredContent.businessId, BUSINESS);
  assert.equal(ok.structuredContent.slots[0].startsAt, '2027-01-05T10:00:00.000Z');
  assert.deepEqual(calls.query[0], {
    businessId: BUSINESS,
    locationId: LOCATION,
    resourceId: RESOURCE,
    serviceType: 'Consultation',
    from: undefined,
    to: undefined,
    limit: 3,
  });

  for (const args of [
    { businessId: OTHER_BUSINESS },
    { locationId: LOCATION },
    { limit: 21 },
    { resourceId: 'nope' },
    { serviceType: '' },
  ]) {
    const res = await client.callTool({ name: 'lookup_availability', arguments: args }).catch((e) => e);
    assert.ok(res instanceof Error || res.isError === true, JSON.stringify(args));
  }
  const bad = await client.callTool({ name: 'lookup_availability', arguments: { from: 'yesterday' } });
  assert.equal(bad.isError, true);
  assert.equal(calls.query.length, 1);
  await client.close();
});

test('database re-authorization and repository failures map to safe tool errors', async () => {
  const denied = fakeDeps({ allowed: false });
  let client = await connectInMemory(delegation(), denied.deps);
  let res = await client.callTool({ name: 'lookup_availability', arguments: {} });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /not permitted/);
  assert.equal(denied.calls.query.length, 0);
  await client.close();

  const notFound = fakeDeps({ error: new HttpError(404, 'LOCATION_NOT_FOUND', 'Location not found.') });
  client = await connectInMemory(delegation(), notFound.deps);
  res = await client.callTool({ name: 'lookup_availability', arguments: {} });
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /not found for this business/);
  await client.close();

  const dbDown = fakeDeps({ error: new Error('connection refused at 10.0.0.5') });
  client = await connectInMemory(delegation(), dbDown.deps);
  const originalError = console.error;
  console.error = () => {};
  try {
    res = await client.callTool({ name: 'lookup_availability', arguments: {} });
  } finally {
    console.error = originalError;
  }
  assert.equal(res.isError, true);
  assert.equal(res.content[0].text, 'Availability lookup failed.');
  await client.close();
});

test('HTTP endpoint enforces worker auth, mcp:tools scope, and delegation', async () => {
  const { deps, calls } = fakeDeps();
  const http = await startHttpServer(deps);
  const initBody = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } },
  });
  const post = (token) =>
    fetch(http.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: initBody,
    });
  try {
    assert.equal((await post()).status, 401);
    assert.equal((await post(signWorkerToken({ scope: 'appointments:read', delegation: delegation() }))).status, 403);
    assert.equal((await post(signWorkerToken({}))).status, 403);
    assert.equal((await post(signWorkerToken({ delegation: { ...delegation(), businessId: 'x' } }))).status, 403);
    assert.equal((await post(signWorkerToken({ subject: 'service:backend', delegation: delegation() }))).status, 401);
    assert.equal((await fetch(http.url, { method: 'GET' })).status, 405);

    const token = signWorkerToken({ delegation: delegation() });
    const transport = new StreamableHTTPClientTransport(http.url, {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    const client = new Client({ name: 'http-test', version: '1.0.0' });
    await client.connect(transport);
    const res = await client.callTool({ name: 'lookup_availability', arguments: { limit: 2 } });
    assert.equal(res.structuredContent.slots.length, 1);
    assert.equal(calls.query[0].businessId, BUSINESS);
    assert.equal(calls.authorize[0].d.assistantVersionId, delegation().assistantVersionId);
    await client.close();
  } finally {
    await http.close();
  }
});
