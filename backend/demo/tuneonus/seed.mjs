#!/usr/bin/env node
// Idempotent TuneOnus demo seed (Step 12.03). Uses only the public staff API of a running backend
// (same validation, authorization, and audit as the dashboard); it never writes to the database
// directly. Safe to re-run: existing records are reused, and changed knowledge files are uploaded
// as new document versions.
//
// Prerequisite: a staff owner account, e.g. created with `npm run db:seed:staff`.
// Usage (from backend/):
//   DEMO_STAFF_EMAIL=... DEMO_STAFF_PASSWORD=... node demo/tuneonus/seed.mjs
// Optional: DEMO_API_URL (default http://127.0.0.1:3000),
//           DEMO_WIDGET_ORIGINS (comma-separated; default: local website + https://ai.tuneonus.com)
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { ASSISTANT, BUSINESS, DOCUMENTS, INSTALLATION, RESOURCE, SLOTS } from './config.mjs';

const KNOWLEDGE_DIR = new URL('./knowledge/', import.meta.url);

class SeedError extends Error {}

function readOptions(env) {
  const apiUrl = (env.DEMO_API_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const email = env.DEMO_STAFF_EMAIL?.trim();
  const password = env.DEMO_STAFF_PASSWORD;
  if (!email || !password) throw new SeedError('Set DEMO_STAFF_EMAIL and DEMO_STAFF_PASSWORD (an owner account).');
  const origins = env.DEMO_WIDGET_ORIGINS
    ? env.DEMO_WIDGET_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean)
    : INSTALLATION.defaultOrigins;
  return { apiUrl, email, password, origins };
}

/** Minimal staff API client: cookie session + CSRF header, JSON in/out, clear errors. */
async function createStaffClient(apiUrl, email, password) {
  const login = await fetch(`${apiUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (login.status !== 200) throw new SeedError(`Staff login failed (HTTP ${login.status}).`);
  const cookies = login.headers.getSetCookie().map((cookie) => cookie.split(';')[0]);
  const csrf = cookies.find((cookie) => cookie.startsWith('onussync_csrf='));
  if (!csrf) throw new SeedError('Login response did not include a CSRF cookie.');
  const headers = { cookie: cookies.join('; '), 'x-csrf-token': decodeURIComponent(csrf.split('=')[1]) };

  return async function call(method, path, body, extraHeaders = {}) {
    const response = await fetch(`${apiUrl}/api/v1${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers, ...extraHeaders },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const json = text ? JSON.parse(text) : null;
    if (!response.ok) {
      const detail = [json?.error?.code, json?.error?.message].filter(Boolean).join(': ');
      throw new SeedError(`${method} ${path} failed: HTTP ${response.status} ${detail}`.trim());
    }
    return json;
  };
}

async function ensureBusiness(call, log) {
  const { businesses } = await call('GET', '/businesses');
  const existing = businesses.find((item) => item.businessName === BUSINESS.name && item.role === 'owner');
  if (existing) {
    await call('PATCH', `/businesses/${existing.businessId}`, BUSINESS);
    log('business', 'updated');
    return existing.businessId;
  }
  const created = await call('POST', '/businesses', BUSINESS);
  log('business', 'created');
  return created.business.id;
}

/**
 * Explains whether the demo tenant can be served. The seed only uses the staff API, so it cannot
 * assign a trial or plan itself (that is a platform-admin action); it reports the state instead of
 * leaving a silently blocked demo. A tenant created after the free-trial migration needs a trial or
 * plan; one created before it is unmetered. Both look like "no subscription" to the staff API.
 */
export function describeDemoEntitlement(usage) {
  const subscription = usage?.subscription ?? null;
  if (subscription === null) {
    return {
      level: 'warning',
      message:
        'no subscription is attached. If this backend has the free-trial migration, a business created by this seed is refused AI service until it has a trial or plan. ' +
        'Enable the automatic trial with an active plan (Super Admin, Free Trials) before seeding, or assign a trial or plan to this business there. Businesses created before the migration are unmetered and unaffected.',
    };
  }
  if (!subscription.serviceable) {
    return {
      level: 'warning',
      message: `the ${subscription.status} subscription is not serviceable, so the demo is refused AI service. Extend the trial or assign a plan in Super Admin.`,
    };
  }
  if (subscription.status === 'trialing') {
    return {
      level: 'info',
      message: `on a free trial until ${subscription.periodEnd}. The demo stops being served then; assign a plan in Super Admin for a long-lived demo.`,
    };
  }
  return { level: 'ok', message: `${subscription.status} subscription, serviceable` };
}

async function reportEntitlement(call, businessId, log) {
  try {
    const { usage } = await call('GET', `/businesses/${businessId}/analytics/usage`);
    const entitlement = describeDemoEntitlement(usage);
    log('subscription', `${entitlement.level === 'warning' ? 'WARNING: ' : ''}${entitlement.message}`);
    return entitlement;
  } catch {
    // Informational only: never fail the seed because usage reporting is unavailable.
    log('subscription', 'could not be checked (usage endpoint unavailable)');
    return { level: 'unknown', message: 'not checked' };
  }
}

const ASSISTANT_FIELDS = Object.keys(ASSISTANT);
const sameConfig = (version) =>
  ASSISTANT_FIELDS.every((field) => JSON.stringify(version?.[field] ?? null) === JSON.stringify(ASSISTANT[field]));

/**
 * One business-level assistant. Created and published on the first run; on later runs a changed
 * config.mjs is applied as a new published version (the normal draft -> publish flow, so the
 * version history and conversation bindings stay intact).
 */
async function ensureAssistant(call, businessId, log) {
  const base = `/businesses/${businessId}/assistants`;
  const { assistants } = await call('GET', base);
  const existing = assistants.find((item) => item.locationId === null);

  if (!existing) {
    const created = await call('POST', base, ASSISTANT);
    await call('POST', `${base}/${created.assistant.id}/versions/${created.version.id}/publish`, {});
    log('assistant', 'created and published');
    return created.assistant.id;
  }
  if (existing.publishedVersion && sameConfig(existing.publishedVersion)) {
    log('assistant', 'unchanged');
    return existing.id;
  }

  const draft = existing.draftVersion
    ? (await call('PATCH', `${base}/${existing.id}/versions/${existing.draftVersion.id}`, ASSISTANT)).version
    : (await call('POST', `${base}/${existing.id}/versions`, ASSISTANT)).version;
  await call('POST', `${base}/${existing.id}/versions/${draft.id}/publish`, {});
  log('assistant', existing.publishedVersion ? 'updated (new version published)' : 'published');
  return existing.id;
}

async function ensureDocuments(call, businessId, log) {
  const { documents } = await call('GET', `/businesses/${businessId}/documents`);
  let uploads = 0;
  for (const spec of DOCUMENTS) {
    const content = await readFile(new URL(spec.file, KNOWLEDGE_DIR), 'utf8');
    const sha = createHash('sha256').update(content, 'utf8').digest('hex');
    const existing = documents.find((doc) => doc.title === spec.title);

    if (!existing) {
      await call('POST', `/businesses/${businessId}/documents`, {
        filename: spec.file, content, title: spec.title, visibility: spec.visibility,
      });
      uploads += 1;
      log(`document "${spec.title}"`, `uploaded (${spec.visibility})`);
      continue;
    }
    if (existing.visibility !== spec.visibility) {
      await call('PATCH', `/businesses/${businessId}/documents/${existing.id}`, { visibility: spec.visibility });
      log(`document "${spec.title}"`, `visibility set to ${spec.visibility}`);
    }
    if (existing.latestVersion?.contentSha256 !== sha) {
      await call('POST', `/businesses/${businessId}/documents/${existing.id}/versions`, { filename: spec.file, content });
      uploads += 1;
      log(`document "${spec.title}"`, 'new version uploaded');
    } else {
      log(`document "${spec.title}"`, 'unchanged');
    }
  }
  return uploads;
}

function upcomingSlotTimes(now) {
  const times = [];
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  while (times.length < SLOTS.businessDays * SLOTS.startTimesUtc.length) {
    day.setUTCDate(day.getUTCDate() + 1);
    const weekday = day.getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    for (const time of SLOTS.startTimesUtc) {
      const [hours, minutes] = time.split(':').map(Number);
      const start = new Date(day);
      start.setUTCHours(hours, minutes, 0, 0);
      times.push({ startsAt: start.toISOString(), endsAt: new Date(start.getTime() + SLOTS.durationMinutes * 60_000).toISOString() });
    }
  }
  return times;
}

async function ensureSlots(call, businessId, log) {
  const base = `/businesses/${businessId}/appointments`;
  const { resources } = await call('GET', `${base}/resources`);
  const resource = resources.find((item) => item.name === RESOURCE.name)
    ?? (await call('POST', `${base}/resources`, RESOURCE)).resource;
  const now = new Date();
  const { slots } = await call('GET', `${base}/slots?resourceId=${resource.id}&from=${encodeURIComponent(now.toISOString())}`);
  const existing = new Set(slots.map((slot) => new Date(slot.startsAt).toISOString()));
  let created = 0;
  for (const slot of upcomingSlotTimes(now)) {
    if (existing.has(slot.startsAt)) continue;
    await call('POST', `${base}/slots`, { resourceId: resource.id, ...slot, capacity: 1 });
    created += 1;
  }
  log('discovery-call slots', `${created} created, ${existing.size} already present`);
}

async function ensureInstallation(call, businessId, assistantId, origins, log) {
  const path = `/businesses/${businessId}/widget-installations`;
  const { installations } = await call('GET', path);
  const existing = installations.find((item) => item.name === INSTALLATION.name);
  if (!existing) {
    const created = await call('POST', path, { assistantId, name: INSTALLATION.name, allowedOrigins: origins });
    log('widget installation', 'created');
    return created.installation;
  }
  const sameOrigins = JSON.stringify([...existing.allowedOrigins].sort()) === JSON.stringify([...origins].sort());
  if (!sameOrigins || existing.status !== 'active') {
    const updated = await call('PATCH', `${path}/${existing.id}`, { allowedOrigins: origins, status: 'active' });
    log('widget installation', 'updated (origins/status)');
    return updated.installation;
  }
  log('widget installation', 'unchanged');
  return existing;
}

export async function seedTuneOnusDemo(env = process.env, log = (label, outcome) => console.log(`- ${label}: ${outcome}`)) {
  const options = readOptions(env);
  const call = await createStaffClient(options.apiUrl, options.email, options.password);
  const businessId = await ensureBusiness(call, log);
  const entitlement = await reportEntitlement(call, businessId, log);
  const assistantId = await ensureAssistant(call, businessId, log);
  const uploads = await ensureDocuments(call, businessId, log);
  await ensureSlots(call, businessId, log);
  const installation = await ensureInstallation(call, businessId, assistantId, options.origins, log);
  return { businessId, installationId: installation.id, allowedOrigins: installation.allowedOrigins, uploads, apiUrl: options.apiUrl, entitlement };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const result = await seedTuneOnusDemo();
    console.log('\nTuneOnus demo is seeded.');
    if (result.entitlement.level === 'warning') {
      console.log(`\nATTENTION: ${result.entitlement.message}`);
    }
    if (result.uploads > 0) {
      console.log('Index the new documents: cd ../ai-backend && .venv/bin/python -m app.modules.ingestion.run_once');
    }
    console.log('Website configuration (website/.env.local):');
    console.log(`  VITE_ONUSSYNC_INSTALLATION_ID=${result.installationId}`);
    console.log(`  VITE_ONUSSYNC_API_URL=${result.apiUrl}`);
    console.log(`Allowed origins: ${result.allowedOrigins.join(', ')}`);
  } catch (error) {
    console.error(error instanceof SeedError ? `Seed failed: ${error.message}` : 'Seed failed unexpectedly.');
    process.exitCode = 1;
  }
}
