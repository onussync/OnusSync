// Step 12.03 live demo check on the actual TuneOnus website.
//
// Builds this website twice into temporary folders (never touching dist/ or public/):
//   1. without widget configuration: the site must be unchanged and show no widget;
//   2. with VITE_ONUSSYNC_* pointing at a compiled backend (isolated schema) seeded with the real
//      TuneOnus demo seed, and a mocked AI service.
// Then drives the real chat widget on the real site in Chromium.
//
// Requires: TEST_DATABASE_URL, PLAYWRIGHT_MODULE_PATH, CHROMIUM_EXECUTABLE_PATH, a built backend
// (backend/dist) and a built widget (chat-widget/dist). Adds no dependencies.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { extname, join, normalize } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const websiteDir = fileURLToPath(new URL('..', import.meta.url))
const repo = (path) => new URL(`../../${path}`, import.meta.url)
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' }

function buildWebsite(env) {
  const outDir = mkdtempSync(join(tmpdir(), 'onussync-website-'))
  const result = spawnSync('npx', ['vite', 'build', '--outDir', outDir, '--emptyOutDir'], {
    cwd: websiteDir,
    env: { ...process.env, VITE_ONUSSYNC_INSTALLATION_ID: '', VITE_ONUSSYNC_API_URL: '', VITE_ONUSSYNC_WIDGET_URL: '', ...env },
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  // The widget script is served next to the site, as `npm run widget:sync` would place it.
  copyFileSync(repo('chat-widget/dist/onussync-widget.js'), join(outDir, 'onussync-widget.js'))
  return outDir
}

/** Static server with SPA fallback (like vercel.json rewrites). Root can change between builds. */
async function staticServer() {
  let root = null
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '')
    let file = join(root, path)
    if (!existsSync(file) || path === '/') file = join(root, 'index.html')
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { server, origin: `http://127.0.0.1:${server.address().port}`, setRoot: (dir) => { root = dir } }
}

test('TuneOnus website live demo: unchanged site, working widget, RAG answer, consent, booking approval, handoff, mobile', { timeout: 180_000 }, async (t) => {
  assert.ok(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL must explicitly enable the live test')
  assert.ok(process.env.PLAYWRIGHT_MODULE_PATH && process.env.CHROMIUM_EXECUTABLE_PATH, 'Existing Playwright Core and Chromium are required')
  const tempDirs = []
  t.after(() => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

  // --- Mocked AI service: records what Node.js sent; answers like the RAG path would.
  const aiCalls = []
  let bookingSlotId = null
  const aiServer = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
      const message = body.conversation?.userMessage ?? ''
      aiCalls.push(body)
      const base = { contractVersion: '1.0', requestId: body.requestId, mode: 'gemini', model: 'mock', promptVersion: 'respond-v1', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, latencyMs: 1 } }
      let reply = { grounded: false, status: 'abstained', answer: body.assistant?.fallbackMessage ?? 'unknown', citations: [], toolProposals: [] }
      if (/services/i.test(message)) {
        reply = { grounded: true, status: 'completed', answer: 'TuneOnus builds OnusSync AI website assistants and helps with knowledge setup.', citations: [{ sourceId: 'doc-services', chunkId: 'c1', title: 'TuneOnus services' }], toolProposals: [] }
      } else if (/call me/i.test(message)) {
        reply = { grounded: false, status: 'completed', answer: 'I can share your details with the team.', citations: [], toolProposals: [{ toolName: 'request_lead_capture', argumentsJson: JSON.stringify({ contact_name: 'Asha Visitor', contact_email: 'asha@example.com', consent_granted: true }) }] }
      } else if (/discovery call/i.test(message) && bookingSlotId) {
        reply = { grounded: false, status: 'completed', answer: 'I can request that slot for you.', citations: [], toolProposals: [{ toolName: 'request_appointment_booking', argumentsJson: JSON.stringify({ slot_id: bookingSlotId, customer_name: 'Asha Visitor', customer_email: 'asha@example.com', consent_granted: true }) }] }
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ...base, ...reply }))
    })
  }).listen(0, '127.0.0.1')
  await once(aiServer, 'listening')
  t.after(() => new Promise((resolve) => { aiServer.closeAllConnections(); aiServer.close(() => resolve()) }))

  // --- Compiled backend on an isolated schema.
  const requireBackend = createRequire(repo('backend/package.json'))
  const { Pool } = requireBackend('pg')
  const observer = new Pool({ connectionString: process.env.TEST_DATABASE_URL })
  const schema = `onussync_website_demo_${randomUUID().replaceAll('-', '')}`
  let closeDatabasePool
  t.after(async () => {
    try { await closeDatabasePool?.(); await observer.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`) } finally { await observer.end() }
  })
  await observer.query(`CREATE SCHEMA "${schema}"`)
  const scopedUrl = new URL(process.env.TEST_DATABASE_URL)
  scopedUrl.searchParams.set('options', `-c search_path=${schema},pg_catalog`)
  Object.assign(process.env, {
    NODE_ENV: 'test', CORS_ORIGIN: 'http://localhost:5173', REDIS_ENABLED: 'false', DATABASE_URL: scopedUrl.href,
    AI_SERVICE_URL: `http://127.0.0.1:${aiServer.address().port}`, AI_SERVICE_TIMEOUT_MS: '5000',
    AI_INTERNAL_AUTH_SECRET: randomUUID() + randomUUID(),
  })
  const database = await import(repo('backend/dist/integrations/database/postgres.js'))
  closeDatabasePool = database.closeDatabasePool
  const { postgresPool } = database
  await (await import(repo('backend/dist/integrations/database/migrations.js'))).runMigrations()
  const { hashPassword } = await import(repo('backend/dist/utils/password.js'))
  const { app } = await import(repo('backend/dist/app.js'))
  const api = app.listen(0, '127.0.0.1')
  await once(api, 'listening')
  t.after(() => new Promise((resolve) => { api.closeAllConnections(); api.close(() => resolve()) }))
  const apiUrl = `http://127.0.0.1:${api.address().port}`

  // --- Static website server (origin known before seeding, so it can be allowlisted).
  const site = await staticServer()
  t.after(() => new Promise((resolve) => { site.server.closeAllConnections(); site.server.close(() => resolve()) }))

  // --- Real TuneOnus demo seed through the staff API.
  const password = `${randomUUID()}-Demo`
  const ownerId = (await postgresPool.query("INSERT INTO users (email, display_name) VALUES ('tuneonus-owner@example.test', 'Priya') RETURNING id")).rows[0].id
  await postgresPool.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [ownerId, await hashPassword(password)])
  const { seedTuneOnusDemo } = await import(repo('backend/demo/tuneonus/seed.mjs'))
  const seeded = await seedTuneOnusDemo({ DEMO_API_URL: apiUrl, DEMO_STAFF_EMAIL: 'tuneonus-owner@example.test', DEMO_STAFF_PASSWORD: password, DEMO_WIDGET_ORIGINS: site.origin }, () => {})
  bookingSlotId = (await postgresPool.query('SELECT id FROM appointment_slots WHERE business_id = $1 ORDER BY starts_at LIMIT 1', [seeded.businessId])).rows[0].id

  const login = await fetch(`${apiUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'tuneonus-owner@example.test', password }) })
  const cookies = login.headers.getSetCookie()
  const staff = { cookie: cookies.map((c) => c.split(';')[0]).join('; '), 'x-csrf-token': decodeURIComponent(cookies.find((c) => c.startsWith('onussync_csrf=')).split(';')[0].split('=')[1]) }
  const staffCall = async (method, path, body, extra = {}) => {
    const res = await fetch(`${apiUrl}/api/v1/businesses/${seeded.businessId}${path}`, { method, headers: { 'content-type': 'application/json', ...staff, ...extra }, body: body ? JSON.stringify(body) : undefined })
    return { status: res.status, json: await res.json() }
  }

  const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href)
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH, headless: true })
  t.after(() => browser.close())
  const openPage = async (viewport = { width: 1280, height: 860 }) => {
    const page = await (await browser.newContext({ viewport })).newPage()
    page.setDefaultTimeout(15_000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()) })
    await page.goto(`${site.origin}/`)
    await page.locator('h1').first().waitFor()
    return { page, errors }
  }
  const headings = (page) => page.locator('h1, h2').evaluateAll((nodes) => nodes.map((node) => node.textContent.trim()))

  // 1. Without widget configuration the site is unchanged.
  const plainDir = buildWebsite({})
  tempDirs.push(plainDir)
  site.setRoot(plainDir)
  const plain = await openPage()
  const plainHeadings = await headings(plain.page)
  assert.ok(plainHeadings.length >= 6, plainHeadings.join(' | '))
  assert.equal(await plain.page.locator('onussync-chat-widget').count(), 0)
  assert.equal(await plain.page.locator('#onussync-chat-widget-script').count(), 0)
  assert.deepEqual(plain.errors.filter((e) => !/fonts\.(googleapis|gstatic)/.test(e)), [])

  // 2. With the demo configuration: same site, plus the widget.
  const demoDir = buildWebsite({ VITE_ONUSSYNC_INSTALLATION_ID: seeded.installationId, VITE_ONUSSYNC_API_URL: apiUrl })
  tempDirs.push(demoDir)
  site.setRoot(demoDir)
  const { page, errors } = await openPage()
  assert.deepEqual(await headings(page), plainHeadings, 'existing sections and content unchanged')
  const widget = page.locator('onussync-chat-widget')
  const log = widget.getByRole('log', { name: 'Conversation' })
  const input = widget.getByRole('textbox', { name: 'Message' })
  const send = async (text) => { await input.fill(text); await input.press('Enter') }

  await widget.getByRole('button', { name: 'Chat with us' }).click()
  await log.getByText('Hi! I am the TuneOnus assistant.', { exact: false }).waitFor()
  assert.equal(await page.locator('script#onussync-chat-widget-script').count(), 1, 'script injected once (StrictMode-safe)')

  await t.test('grounded answer with a citation; the AI is asked for public knowledge only', async () => {
    await send('What services does TuneOnus offer?')
    await log.getByText('TuneOnus builds OnusSync AI website assistants', { exact: false }).waitFor()
    await log.getByRole('list', { name: 'Sources' }).getByText('TuneOnus services').waitFor()
    const call = aiCalls.at(-1)
    assert.deepEqual(call.assistant.allowedKnowledgeScopes, ['public'], 'staff-only knowledge excluded for visitors')
    assert.equal(call.scope.channel, 'visitor')
    assert.deepEqual(call.assistant.allowedTools, ['lookup_availability', 'request_lead_capture', 'request_appointment_booking'])
  })

  await t.test('unknown questions get the safe fallback, not an invented answer', async () => {
    await send('What is the CEO\'s home address?')
    await log.getByText('I do not have that information yet.', { exact: false }).waitFor()
  })

  await t.test('lead capture only after the visitor agrees to the exact consent text', async () => {
    await send('Please call me about a website assistant')
    const consent = widget.getByRole('group', { name: 'Share your contact details?' })
    const shown = await consent.getByTestId('consent-text').textContent()
    assert.equal((await postgresPool.query('SELECT count(*)::int AS n FROM leads WHERE business_id = $1', [seeded.businessId])).rows[0].n, 0)
    await consent.getByRole('button', { name: 'I agree' }).click()
    await log.getByText('Your contact details were shared with the business.').waitFor()
    const leads = (await postgresPool.query('SELECT consent_text, created_by_user_id FROM leads WHERE business_id = $1', [seeded.businessId])).rows
    assert.deepEqual(leads, [{ consent_text: shown, created_by_user_id: null }])
  })

  await t.test('discovery call request stays pending until staff approve; the visitor then sees the outcome', async () => {
    await send('Can I book a discovery call?')
    await widget.getByRole('group', { name: 'Request this appointment?' }).getByRole('button', { name: 'I agree' }).click()
    await log.getByText(/Booking request sent/).waitFor()
    const pending = (await staffCall('GET', '/approvals?status=pending')).json.approvals
    assert.equal(pending.length, 1)
    assert.equal((await postgresPool.query('SELECT status FROM booking_requests WHERE business_id = $1', [seeded.businessId])).rows[0].status, 'pending_approval')
    assert.equal(await widget.getByRole('button', { name: /approve/i }).count(), 0)

    const approved = await staffCall('POST', `/approvals/${pending[0].id}/approve`, {}, { 'idempotency-key': 'demo-approve-1' })
    assert.equal(approved.status, 200)
    assert.equal((await postgresPool.query('SELECT status FROM booking_requests WHERE business_id = $1', [seeded.businessId])).rows[0].status, 'confirmed')
    await log.getByText('Your appointment request has been approved and confirmed.').waitFor({ timeout: 20_000 })
  })

  await t.test('human handoff and a staff reply; the dashboard API shows the conversation and its status', async () => {
    await widget.getByRole('button', { name: 'Talk to a person' }).click()
    await widget.getByRole('status').getByText(/Waiting for a team member/).waitFor()
    await send('I would like to talk about pricing.')
    await log.getByText('I would like to talk about pricing.').waitFor()

    const { conversations } = (await staffCall('GET', '/conversations?channel=visitor')).json
    assert.equal(conversations.length, 1)
    assert.equal(conversations[0].status, 'pending_human')
    const id = conversations[0].id
    assert.equal((await staffCall('POST', `/conversations/${id}/handoff/accept`, {})).status, 200)
    assert.equal((await staffCall('POST', `/conversations/${id}/operator-messages`, { content: 'Hi, this is Priya from TuneOnus.' })).status, 201)
    await log.locator('[data-role="operator"]').getByText('Hi, this is Priya from TuneOnus.').waitFor({ timeout: 15_000 })

    const history = (await staffCall('GET', `/conversations/${id}/messages?limit=100`)).json.messages.map((m) => m.role)
    assert.ok(history.includes('operator') && history.includes('assistant') && history.includes('user'))
    assert.equal((await staffCall('GET', `/conversations/${id}`)).json.conversation.status, 'human_active')
  })

  await t.test('no internal IDs, staff-only text, or console errors reach the visitor', async () => {
    const visible = await widget.evaluate((host) => host.shadowRoot.textContent)
    for (const hidden of [seeded.businessId, bookingSlotId, 'ORCHID-7731', 'Internal sales notes']) {
      assert.equal(visible.includes(hidden), false, hidden)
    }
    assert.deepEqual(errors.filter((e) => !/fonts\.(googleapis|gstatic)/.test(e)), [])
  })

  await t.test('mobile: site and widget work at phone width', async () => {
    const mobile = await openPage({ width: 375, height: 760 })
    assert.deepEqual(await headings(mobile.page), plainHeadings)
    const mobileWidget = mobile.page.locator('onussync-chat-widget')
    await mobileWidget.getByRole('button', { name: /Chat with/ }).click()
    const box = await mobileWidget.getByRole('dialog').boundingBox()
    await mobile.page.waitForTimeout(250)
    const settled = await mobileWidget.getByRole('dialog').boundingBox()
    assert.deepEqual([settled.width, settled.height].map(Math.round), [375, 760])
    assert.ok(box)
    const scrollWidth = await mobile.page.evaluate(() => document.documentElement.scrollWidth)
    assert.ok(scrollWidth <= 375, `no horizontal page scroll (${scrollWidth})`)
  })
})
