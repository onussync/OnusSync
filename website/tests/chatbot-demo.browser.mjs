// Step 1.2 browser verification for the public website Hero chatbot demo and widget integration.
// Builds website/ into temp folders (never modifying dist/ or public/) and drives Chromium
// against a local mocked `/api/v1/widget` server.
// Requires PLAYWRIGHT_MODULE_PATH and CHROMIUM_EXECUTABLE_PATH.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, normalize } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const websiteDir = fileURLToPath(new URL('..', import.meta.url))
const repo = (path) => new URL(`../../${path}`, import.meta.url)
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
}

const INSTALLATION_ID = 'ea06c08f-ae58-416d-845b-ca4916550054'
const TOKEN = 'tok_mock_browser_visitor_token_1234567890'

function buildWebsite(env) {
  const outDir = mkdtempSync(join(tmpdir(), 'onussync-website-demo-'))
  const result = spawnSync('npx', ['vite', 'build', '--outDir', outDir, '--emptyOutDir'], {
    cwd: websiteDir,
    env: {
      ...process.env,
      VITE_ONUSSYNC_INSTALLATION_ID: '',
      VITE_ONUSSYNC_API_URL: '',
      VITE_ONUSSYNC_WIDGET_URL: '',
      ...env,
    },
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  const widgetBundle = repo('chat-widget/dist/onussync-widget.js')
  if (existsSync(widgetBundle)) {
    copyFileSync(widgetBundle, join(outDir, 'onussync-widget.js'))
  }
  return outDir
}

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

async function mockWidgetApiServer() {
  const state = {
    requests: [],
    turnDelayMs: 0,
    nextTurnFailure: null,
    sequence: 0,
  }

  const server = createServer(async (req, res) => {
    const origin = req.headers.origin
    if (origin) {
      res.setHeader('access-control-allow-origin', origin)
      res.setHeader('access-control-allow-methods', 'GET, POST')
      res.setHeader('access-control-allow-headers', 'Authorization, Content-Type, Idempotency-Key, X-Request-Id')
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null
    state.requests.push({ method: req.method, url: req.url, headers: req.headers, body })

    const respond = (status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
    }

    if (req.method === 'POST' && req.url === '/api/v1/widget/sessions') {
      if (body?.installationId !== INSTALLATION_ID) {
        return respond(404, { error: { code: 'WIDGET_INSTALLATION_NOT_FOUND', message: 'Not found' } })
      }
      return respond(201, {
        session: { token: TOKEN, tokenType: 'Bearer', expiresAt: '2030-01-01T00:00:00.000Z' },
        installationId: INSTALLATION_ID,
        assistant: {
          displayName: 'TuneOnus Assistant',
          description: null,
          welcomeMessage: 'Hi! Ask me about TuneOnus and OnusSync.',
          language: 'en',
          tone: 'helpful',
        },
        businessHours: null,
        template: 'professional-dark',
        limits: { maxConversations: 5, maxTurns: 25 },
      })
    }

    if (req.method === 'POST' && req.url === '/api/v1/widget/conversations') {
      return respond(201, { conversation: { id: randomUUID(), status: 'active' } })
    }

    if (req.method === 'POST' && req.url?.endsWith('/turns')) {
      if (state.turnDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, state.turnDelayMs))
      }
      if (state.nextTurnFailure) {
        const failure = state.nextTurnFailure
        state.nextTurnFailure = null
        return respond(failure.status, { error: { code: failure.code, message: 'internal failure detail' } })
      }
      const content = String(body?.content ?? '')
      state.sequence += 1
      const userSeq = state.sequence
      state.sequence += 1
      const botSeq = state.sequence
      return respond(201, {
        conversationId: 'conv-1',
        userMessage: {
          id: `u-${userSeq}`,
          sequenceNumber: userSeq,
          role: 'user',
          content,
          citations: [],
          createdAt: '2026-12-03T00:00:00.000Z',
        },
        assistantMessage: {
          id: `a-${botSeq}`,
          sequenceNumber: botSeq,
          role: 'assistant',
          content: `Live reply to: ${content}`,
          citations: [{ sourceId: 'doc-services', title: 'TuneOnus Services Guide' }],
          createdAt: '2026-12-03T00:00:01.000Z',
        },
        answer: { grounded: true, status: 'completed' },
        actions: [],
        idempotentReplay: false,
      })
    }

    respond(404, { error: { code: 'NOT_FOUND', message: 'Not found' } })
  }).listen(0, '127.0.0.1')

  await once(server, 'listening')
  return { server, apiUrl: `http://127.0.0.1:${server.address().port}`, state }
}

test('public website hero chatbot demo: real API conversation, loading, empty input, failures, security, accessibility, mobile', { timeout: 120_000 }, async (t) => {
  assert.ok(process.env.PLAYWRIGHT_MODULE_PATH && process.env.CHROMIUM_EXECUTABLE_PATH, 'Existing Playwright Core and Chromium are required')

  const tempDirs = []
  t.after(() => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

  const site = await staticServer()
  t.after(() => new Promise((resolve) => { site.server.closeAllConnections(); site.server.close(() => resolve()) }))

  const mockApi = await mockWidgetApiServer()
  t.after(() => new Promise((resolve) => { mockApi.server.closeAllConnections(); mockApi.server.close(() => resolve()) }))

  const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href)
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH, headless: true })
  t.after(() => browser.close())

  const openPage = async (viewport = { width: 1280, height: 860 }) => {
    const context = await browser.newContext({ viewport })
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    await page.goto(`${site.origin}/`)
    await page.locator('h1').first().waitFor()
    return { page, errors, context }
  }

  // 1. Unconfigured build: honest unavailable state, no fake looping demo, no widget script.
  const plainDir = buildWebsite({})
  tempDirs.push(plainDir)
  site.setRoot(plainDir)
  const plain = await openPage()
  const plainHero = plain.page.locator('section[aria-labelledby="hero-chat-title"]')
  await plainHero.getByText('Live chat demo is currently unavailable in this environment.').waitFor()
  assert.equal(await plainHero.getByRole('textbox', { name: 'Message' }).isDisabled(), true)
  assert.equal(await plainHero.getByRole('button', { name: 'Send message' }).isDisabled(), true)
  assert.equal(await plain.page.locator('onussync-chat-widget').count(), 0)
  assert.equal(await plain.page.locator('#onussync-chat-widget-script').count(), 0)
  assert.deepEqual(plain.errors.filter((e) => !/fonts\.(googleapis|gstatic)/.test(e)), [])
  await plain.context.close()

  // 2. Configured build: interactive hero chatbot connected to real /api/v1/widget flow.
  const demoDir = buildWebsite({
    VITE_ONUSSYNC_INSTALLATION_ID: INSTALLATION_ID,
    VITE_ONUSSYNC_API_URL: mockApi.apiUrl,
  })
  tempDirs.push(demoDir)
  site.setRoot(demoDir)

  const demo = await openPage()
  const hero = demo.page.locator('section[aria-labelledby="hero-chat-title"]')
  const log = hero.getByRole('log', { name: 'Chat conversation' })
  const input = hero.getByRole('textbox', { name: 'Message' })
  const sendButton = hero.getByRole('button', { name: 'Send message' })

  // No passive session created on page load; no fake scripted demo strings.
  assert.equal(mockApi.state.requests.length, 0)
  const initialText = await hero.textContent()
  assert.equal(initialText.includes('Booking & Cancellation Policy.pdf'), false)
  assert.equal(initialText.includes('check_availability'), false)
  assert.equal(await demo.page.locator('script#onussync-chat-widget-script').count(), 1)

  // Empty / whitespace input cannot submit.
  assert.equal(await sendButton.isDisabled(), true)
  await input.fill('   ')
  assert.equal(await sendButton.isDisabled(), true)
  await input.press('Enter')
  assert.equal(mockApi.state.requests.length, 0)

  // Loading state + successful conversation + citation rendering.
  mockApi.state.turnDelayMs = 350
  await input.fill('What services do you offer?')
  assert.equal(await sendButton.isDisabled(), false)
  await input.press('Enter')
  await hero.getByRole('status').filter({ hasText: /is thinking/ }).waitFor()
  assert.equal(await sendButton.isDisabled(), true)
  assert.equal(await hero.getByRole('button', { name: 'New chat' }).isDisabled(), true)
  await log.getByText('Live reply to: What services do you offer?').waitFor()
  await log.getByRole('list', { name: 'Sources' }).getByText('TuneOnus Services Guide').waitFor()
  assert.equal(await hero.getByRole('button', { name: 'New chat' }).isDisabled(), false)
  assert.equal(await input.inputValue(), '')
  mockApi.state.turnDelayMs = 0

  // New chat button + quick reply click.
  await hero.getByRole('button', { name: 'New chat' }).click()
  await hero.getByRole('button', { name: 'What are your opening hours?' }).click()
  await log.getByText('Live reply to: What are your opening hours?').waitFor()

  // API failure (503) shows safe alert without leaking internal code, and Retry reuses Idempotency-Key.
  mockApi.state.nextTurnFailure = { status: 503, code: 'AI_SERVICE_UNAVAILABLE' }
  await input.fill('Will retry work?')
  await sendButton.click()
  const alert = hero.getByRole('alert')
  await alert.getByText('Something went wrong. Please try again.').waitFor()
  assert.equal((await alert.textContent()).includes('AI_SERVICE_UNAVAILABLE'), false)
  await log.getByText('Not sent.').waitFor()
  await alert.getByRole('button', { name: 'Retry' }).click()
  await log.getByText('Live reply to: Will retry work?').waitFor()
  assert.equal(await hero.getByRole('alert').count(), 0)

  const turnRequests = mockApi.state.requests.filter((r) => r.url.endsWith('/turns'))
  assert.equal(turnRequests.at(-1).headers['idempotency-key'], turnRequests.at(-2).headers['idempotency-key'])

  // Security: visitor token never appears in URLs, DOM text, or console; no cookies sent.
  for (const request of mockApi.state.requests) {
    assert.equal(request.url.includes(TOKEN), false)
    assert.equal(request.headers.cookie, undefined)
  }
  assert.equal((await demo.page.textContent('body')).includes(TOKEN), false)
  // Ignore expected 503 resource error logged by Chromium on the intentional failure turn.
  const unexpectedErrors = demo.errors.filter(
    (e) => !/fonts\.(googleapis|gstatic)/.test(e) && !/status of 503/.test(e),
  )
  assert.deepEqual(unexpectedErrors, [])
  await demo.context.close()

  // 3. Responsive mobile layout check (375px width, no horizontal overflow).
  const mobile = await openPage({ width: 375, height: 760 })
  const scrollWidth = await mobile.page.evaluate(() => document.documentElement.scrollWidth)
  assert.ok(scrollWidth <= 375, `expected no horizontal overflow on mobile, got scrollWidth=${scrollWidth}`)
  const mobileHero = mobile.page.locator('section[aria-labelledby="hero-chat-title"]')
  await mobileHero.getByRole('textbox', { name: 'Message' }).waitFor()
  await mobile.context.close()
})
