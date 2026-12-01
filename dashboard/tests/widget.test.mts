import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAbsoluteHttpUrl } from '../src/config/env.ts';
import type { Assistant, AssistantVersion } from '../src/features/assistants/types.ts';
import type { UserMembershipSummary } from '../src/features/auth/types.ts';
import { createWidgetInstallation, listWidgetInstallations } from '../src/features/widget/api.ts';
import {
  buildEmbedSnippet,
  parseQuickRepliesInput,
  WIDGET_API_BASE_URL_PLACEHOLDER,
  WIDGET_SCRIPT_URL_PLACEHOLDER,
} from '../src/features/widget/embed.ts';
import {
  checkOrigin,
  getAssistantEligibility,
  MAX_ALLOWED_ORIGINS,
  validateCreateInstallationForm,
} from '../src/features/widget/validation.ts';
import { ApiClientError, setCsrfToken } from '../src/services/api/client.ts';

const ASSISTANT_ID = '8f1c2d3e-4a5b-4c6d-8e7f-901234567890';
const INSTALLATION_ID = '3b6e1f2a-9c8d-4e7f-a1b2-c3d4e5f60718';

const owner: UserMembershipSummary = { membershipId: 'm-1', businessId: 'biz-1', businessName: 'Northstar', role: 'owner' };
const operator: UserMembershipSummary = { ...owner, membershipId: 'm-2', role: 'operator' };

function version(overrides: Partial<AssistantVersion> = {}): AssistantVersion {
  return {
    id: 'v-1', assistantId: ASSISTANT_ID, businessId: 'biz-1', versionNumber: 1, status: 'published', publishedAt: '2026-11-30T00:00:00.000Z',
    createdAt: '2026-11-30T00:00:00.000Z', updatedAt: '2026-11-30T00:00:00.000Z', displayName: 'Front desk', description: null,
    systemInstructions: 'Help visitors.', language: 'en', tone: 'friendly', welcomeMessage: 'Hi', fallbackMessage: 'Sorry',
    modelSettings: { temperature: 0.2, maxOutputTokens: 512, maxContextMessages: 10 }, allowedTools: [], allowedKnowledgeScopes: ['public'],
    knowledgeLocationScope: 'business_wide', knowledgeLocationIds: [], ...overrides,
  };
}

function assistant(overrides: Partial<Assistant> = {}): Assistant {
  return { id: ASSISTANT_ID, businessId: 'biz-1', locationId: null, scope: 'business', draftVersion: null, publishedVersion: version(), ...overrides };
}

function serializedInstallation(overrides: Record<string, unknown> = {}) {
  return {
    id: INSTALLATION_ID, businessId: 'biz-1', assistantId: ASSISTANT_ID, name: 'Main Website',
    allowedOrigins: ['https://shop.example.com'], template: 'system', status: 'active', createdByUserId: 'user-1',
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...overrides,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

test('checkOrigin accepts plain HTTP(S) origins and normalizes them like the backend', () => {
  assert.deepEqual(checkOrigin('https://shop.example.com'), { ok: true, origin: 'https://shop.example.com' });
  assert.deepEqual(checkOrigin('  HTTPS://Shop.Example.com/ '), { ok: true, origin: 'https://shop.example.com' });
  assert.deepEqual(checkOrigin('http://localhost:5173'), { ok: true, origin: 'http://localhost:5173' });
});

test('checkOrigin rejects paths, wildcards, credentials, queries, fragments, and non-HTTP schemes with clear messages', () => {
  const cases: Array<[string, RegExp]> = [
    ['', /Enter a website origin/],
    ['https://*.example.com', /Wildcards are not allowed/],
    ['shop.example.com', /Enter a full origin/],
    ['ftp://shop.example.com', /must start with https:\/\/ or http:\/\//],
    ['https://user:pw@shop.example.com', /username or password/],
    ['https://shop.example.com/contact', /without a path, query, or fragment/],
    ['https://shop.example.com?x=1', /without a path, query, or fragment/],
    ['https://shop.example.com#top', /without a path, query, or fragment/],
    ['https://shop.example.com?', /without a path, query, or fragment/],
    ['https://shop.example.com/x/..', /exactly as scheme:\/\/host/],
    ['https://shop.example.com:443', /exactly as scheme:\/\/host/],
    [`https://${'a'.repeat(250)}.com`, /at most 255 characters/],
  ];

  for (const [input, message] of cases) {
    const result = checkOrigin(input);
    assert.equal(result.ok, false, input);
    assert.match((result as { error: string }).error, message, input);
  }
});

test('assistant eligibility requires a published version that may use public knowledge', () => {
  assert.deepEqual(getAssistantEligibility(assistant()), { eligible: true });
  assert.deepEqual(getAssistantEligibility(assistant({ publishedVersion: null, draftVersion: version({ status: 'draft' }) })), {
    eligible: false, reason: 'not published',
  });
  assert.deepEqual(getAssistantEligibility(assistant({ publishedVersion: version({ allowedKnowledgeScopes: ['staff_only'] }) })), {
    eligible: false, reason: 'public knowledge not allowed',
  });
});

test('validateCreateInstallationForm rejects empty fields and builds a normalized payload when valid', () => {
  const eligible = new Set([ASSISTANT_ID]);

  const empty = validateCreateInstallationForm({ name: '   ', assistantId: '', origins: [''] }, eligible);
  assert.equal(empty.payload, null);
  assert.match(empty.errors.name ?? '', /Enter an installation name/);
  assert.match(empty.errors.assistantId ?? '', /Select an assistant/);
  assert.match(empty.errors.origins?.[0] ?? '', /Enter a website origin/);

  const longName = validateCreateInstallationForm({ name: 'x'.repeat(121), assistantId: ASSISTANT_ID, origins: ['https://a.example'] }, eligible);
  assert.match(longName.errors.name ?? '', /at most 120 characters/);

  const ineligible = validateCreateInstallationForm({ name: 'Site', assistantId: 'other-id', origins: ['https://a.example'] }, eligible);
  assert.match(ineligible.errors.assistantId ?? '', /published assistant/);

  const duplicate = validateCreateInstallationForm(
    { name: 'Site', assistantId: ASSISTANT_ID, origins: ['https://a.example', 'HTTPS://A.example/'] }, eligible,
  );
  assert.equal(duplicate.errors.origins?.[0], undefined);
  assert.match(duplicate.errors.origins?.[1] ?? '', /already in the list/);

  const tooMany = validateCreateInstallationForm(
    { name: 'Site', assistantId: ASSISTANT_ID, origins: Array.from({ length: MAX_ALLOWED_ORIGINS + 1 }, (_, i) => `https://s${i}.example`) },
    eligible,
  );
  assert.match(tooMany.errors.originList ?? '', /between 1 and 10/);
  assert.equal(tooMany.payload, null);

  const valid = validateCreateInstallationForm(
    { name: '  Main Website ', assistantId: ASSISTANT_ID, origins: [' https://Shop.Example.com/', 'http://localhost:5173'] }, eligible,
  );
  assert.deepEqual(valid.errors, {});
  assert.deepEqual(valid.payload, {
    assistantId: ASSISTANT_ID, name: 'Main Website', allowedOrigins: ['https://shop.example.com', 'http://localhost:5173'],
  });
});

test('buildEmbedSnippet uses configured URLs and never guesses missing ones', () => {
  const configured = buildEmbedSnippet(INSTALLATION_ID, {
    scriptUrl: 'https://cdn.example.test/onussync-widget.js', apiBaseUrl: 'https://api.example.test',
  });
  assert.deepEqual(configured.missing, []);
  assert.equal(configured.snippet, [
    '<script',
    '  src="https://cdn.example.test/onussync-widget.js"',
    `  data-installation-id="${INSTALLATION_ID}"`,
    '  data-api-base-url="https://api.example.test">',
    '</script>',
  ].join('\n'));

  const unconfigured = buildEmbedSnippet(INSTALLATION_ID, { scriptUrl: '', apiBaseUrl: '' });
  assert.deepEqual(unconfigured.missing, ['scriptUrl', 'apiBaseUrl']);
  assert.ok(unconfigured.snippet.includes(`src="${WIDGET_SCRIPT_URL_PLACEHOLDER.replace(/</g, '&lt;').replace(/>/g, '&gt;')}"`));
  assert.ok(unconfigured.snippet.includes(`data-api-base-url="${WIDGET_API_BASE_URL_PLACEHOLDER.replace(/</g, '&lt;').replace(/>/g, '&gt;')}"`));
  assert.ok(!unconfigured.snippet.includes('localhost'));

  const hostile = buildEmbedSnippet('"><img src=x>', { scriptUrl: 'https://cdn.example.test/w.js', apiBaseUrl: 'https://api.example.test' });
  assert.ok(!hostile.snippet.includes('"><img'));
});

test('normalizeAbsoluteHttpUrl accepts only absolute HTTP(S) URLs without credentials, query, or fragment', () => {
  assert.equal(normalizeAbsoluteHttpUrl('https://api.example.test/'), 'https://api.example.test');
  assert.equal(normalizeAbsoluteHttpUrl(' https://cdn.example.test/widget/onussync-widget.js '), 'https://cdn.example.test/widget/onussync-widget.js');
  assert.equal(normalizeAbsoluteHttpUrl(''), '');
  assert.equal(normalizeAbsoluteHttpUrl(undefined), '');
  assert.equal(normalizeAbsoluteHttpUrl('/api'), '');
  assert.equal(normalizeAbsoluteHttpUrl('javascript:alert(1)'), '');
  assert.equal(normalizeAbsoluteHttpUrl('https://u:p@api.example.test'), '');
  assert.equal(normalizeAbsoluteHttpUrl('https://api.example.test?x=1'), '');
});

test('createWidgetInstallation posts to the membership business with CSRF and verifies the 201 response', async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; method: string; csrf: string | null; credentials?: RequestCredentials; body: unknown }> = [];

  try {
    setCsrfToken('csrf-widget-token');
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input), method: init?.method ?? 'GET', csrf: new Headers(init?.headers).get('X-CSRF-Token'),
        credentials: init?.credentials, body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return json({ businessId: 'biz-1', installation: serializedInstallation() }, 201);
    }) as typeof fetch;

    const payload = { assistantId: ASSISTANT_ID, name: 'Main Website', allowedOrigins: ['https://shop.example.com'] };
    const installation = await createWidgetInstallation(owner, payload);

    assert.equal(installation.id, INSTALLATION_ID);
    assert.equal(installation.status, 'active');
    assert.deepEqual(requests, [{
      url: '/api/v1/businesses/biz-1/widget-installations', method: 'POST', csrf: 'csrf-widget-token', credentials: 'include', body: payload,
    }]);
  } finally {
    globalThis.fetch = originalFetch;
    setCsrfToken(null);
  }
});

test('createWidgetInstallation blocks operators before any request and surfaces backend and verification errors', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  const payload = { assistantId: ASSISTANT_ID, name: 'Main Website', allowedOrigins: ['https://shop.example.com'] };

  try {
    globalThis.fetch = (async () => {
      calls += 1;
      return json({ error: { code: 'ASSISTANT_NOT_FOUND', message: 'Assistant not found.' } }, 404);
    }) as typeof fetch;

    await assert.rejects(createWidgetInstallation(operator, payload), (error: unknown) =>
      error instanceof ApiClientError && error.status === 403 && error.code === 'INSUFFICIENT_PERMISSIONS');
    assert.equal(calls, 0);

    await assert.rejects(createWidgetInstallation(owner, payload), (error: unknown) =>
      error instanceof ApiClientError && error.status === 404 && error.code === 'ASSISTANT_NOT_FOUND');

    globalThis.fetch = (async () => json({ businessId: 'foreign-biz', installation: serializedInstallation({ businessId: 'foreign-biz' }) }, 201)) as typeof fetch;
    await assert.rejects(createWidgetInstallation(owner, payload), (error: unknown) =>
      error instanceof ApiClientError && error.code === 'INVALID_WIDGET_INSTALLATION_RESPONSE');

    globalThis.fetch = (async () => json({ businessId: 'biz-1', installation: serializedInstallation({ assistantId: 'other' }) }, 201)) as typeof fetch;
    await assert.rejects(createWidgetInstallation(owner, payload), (error: unknown) =>
      error instanceof ApiClientError && error.code === 'INVALID_WIDGET_INSTALLATION_RESPONSE');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('listWidgetInstallations verifies the tenant and every installation', async () => {
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = (async () => json({ businessId: 'biz-1', installations: [serializedInstallation()] })) as typeof fetch;
    const list = await listWidgetInstallations('biz-1');
    assert.deepEqual(list.map((item) => [item.id, item.assistantId, item.status]), [[INSTALLATION_ID, ASSISTANT_ID, 'active']]);

    globalThis.fetch = (async () => json({ businessId: 'biz-1', installations: [serializedInstallation({ status: 'unknown' })] })) as typeof fetch;
    await assert.rejects(listWidgetInstallations('biz-1'), /could not be verified/);

    globalThis.fetch = (async () => json({ businessId: 'biz-2', installations: [] })) as typeof fetch;
    await assert.rejects(listWidgetInstallations('biz-1'), /could not be verified/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('embed appearance: brand colour and quick replies become data attributes; invalid input is dropped', () => {
  const config = { scriptUrl: 'https://cdn.example.test/onussync-widget.js', apiBaseUrl: 'https://api.example.test' };
  const { snippet } = buildEmbedSnippet(INSTALLATION_ID, config, {
    accentColor: '#7C3AED', quickReplies: ['Track my order', ' Return | policy ', 'Track my order', '', 'x'.repeat(61), 'Hours', 'Parking', 'Fifth'],
  });
  assert.equal(snippet, [
    '<script',
    '  src="https://cdn.example.test/onussync-widget.js"',
    `  data-installation-id="${INSTALLATION_ID}"`,
    '  data-api-base-url="https://api.example.test"',
    '  data-accent-color="#7c3aed"',
    '  data-quick-replies="Track my order|Return policy|Hours|Parking">',
    '</script>',
  ].join('\n'));

  const hostile = buildEmbedSnippet(INSTALLATION_ID, config, { accentColor: 'red" onload="x', quickReplies: ['"><script>alert(1)</script>'] }).snippet;
  assert.ok(!hostile.includes('data-accent-color'));
  assert.ok(hostile.includes('data-quick-replies="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"'));
  assert.equal(buildEmbedSnippet(INSTALLATION_ID, config, { accentColor: null, quickReplies: [] }).snippet, buildEmbedSnippet(INSTALLATION_ID, config).snippet);
  assert.deepEqual(parseQuickRepliesInput('a\r\nb\n\n a  b \n'), ['a', 'b', 'a b']);
});
