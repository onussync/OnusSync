import assert from 'node:assert/strict'
import test from 'node:test'
import type { KeyValueStore } from '../../chat-widget/src/chat/storage.ts'
import {
  createHeroDemoController,
  createHeroDemoHolder,
  createPrefixedStore,
  heroPresence,
  heroStatusBanner,
  IDLE_CHAT_STATE,
} from '../src/chat/heroDemo.ts'
import {
  PUBLIC_TUNEONUS_CONFIG,
  PUBLIC_TUNEONUS_ORIGIN,
  resolveOnusSyncWidgetConfig,
} from '../src/config/onussync.ts'

const INSTALLATION_ID = 'ea06c08f-ae58-416d-845b-ca4916550054'
const API_URL = 'http://127.0.0.1:3000'
const TEST_CONFIG = { installationId: INSTALLATION_ID, apiUrl: API_URL, scriptUrl: `${API_URL}/onussync-widget.js` }

function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    },
    removeItem: (key) => {
      data.delete(key)
    },
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

test('resolveOnusSyncWidgetConfig respects explicit env vars and disables on blank env vars', () => {
  assert.deepEqual(
    resolveOnusSyncWidgetConfig(
      {
        VITE_ONUSSYNC_INSTALLATION_ID: INSTALLATION_ID.toUpperCase(),
        VITE_ONUSSYNC_API_URL: 'https://api.example.com/',
        VITE_ONUSSYNC_WIDGET_URL: '',
      },
      'http://localhost:5180',
    ),
    {
      installationId: INSTALLATION_ID,
      apiUrl: 'https://api.example.com',
      scriptUrl: 'http://localhost:5180/onussync-widget.js',
    },
  )

  assert.equal(
    resolveOnusSyncWidgetConfig(
      { VITE_ONUSSYNC_INSTALLATION_ID: '', VITE_ONUSSYNC_API_URL: '' },
      PUBLIC_TUNEONUS_ORIGIN,
    ),
    null,
  )

  assert.equal(
    resolveOnusSyncWidgetConfig(
      { VITE_ONUSSYNC_INSTALLATION_ID: 'not-a-uuid', VITE_ONUSSYNC_API_URL: API_URL },
      'http://localhost:5180',
    ),
    null,
  )

  assert.equal(
    resolveOnusSyncWidgetConfig(
      { VITE_ONUSSYNC_INSTALLATION_ID: INSTALLATION_ID, VITE_ONUSSYNC_API_URL: 'javascript:alert(1)' },
      'http://localhost:5180',
    ),
    null,
  )
})

test('resolveOnusSyncWidgetConfig only falls back to public TuneOnus defaults on its origin when env vars are unset', () => {
  assert.equal(resolveOnusSyncWidgetConfig({}, 'http://localhost:5180'), null)
  assert.equal(resolveOnusSyncWidgetConfig({}, 'https://preview.vercel.app'), null)
  assert.deepEqual(resolveOnusSyncWidgetConfig({}, PUBLIC_TUNEONUS_ORIGIN), PUBLIC_TUNEONUS_CONFIG)
})

test('createPrefixedStore keeps hero demo sessions separate from the floating widget store', () => {
  const raw = memoryStore()
  const heroStore = createPrefixedStore('hero:', raw)!
  raw.setItem(`onussync-widget:${INSTALLATION_ID}`, 'floating-session')
  heroStore.setItem(`onussync-widget:${INSTALLATION_ID}`, 'hero-session')

  assert.equal(raw.getItem(`onussync-widget:${INSTALLATION_ID}`), 'floating-session')
  assert.equal(heroStore.getItem(`onussync-widget:${INSTALLATION_ID}`), 'hero-session')
  assert.equal(raw.getItem(`hero:onussync-widget:${INSTALLATION_ID}`), 'hero-session')
})

test('hero demo holder does not open a session passively and ignores empty messages', async () => {
  const requests: string[] = []
  const store = memoryStore()
  const holder = createHeroDemoHolder(TEST_CONFIG, {
    store,
    fetchImpl: (async (url) => {
      requests.push(String(url))
      return json({})
    }) as typeof fetch,
  })

  const detach = holder.attach()
  assert.equal(requests.length, 0)
  assert.equal(holder.getSnapshot().status, 'idle')

  await holder.getController()!.send('   \n\t  ')
  assert.equal(requests.length, 0)
  detach()
})

test('hero demo executes real session, conversation, loading state, and grounded turn flow', async () => {
  const store = memoryStore()
  const calls: Array<{ url: string; headers: Headers; body: string | undefined }> = []
  let releaseTurn: (() => void) | null = null

  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    calls.push({ url, headers: new Headers(init.headers), body: init.body as string | undefined })

    if (url.endsWith('/sessions')) {
      return json({
        session: { token: 'tok_hero_secret', tokenType: 'Bearer', expiresAt: '2030-01-01T00:00:00.000Z' },
        assistant: {
          displayName: 'TuneOnus Assistant',
          description: null,
          welcomeMessage: 'Hello from TuneOnus!',
          language: 'en',
          tone: 'helpful',
        },
        businessHours: null,
        template: 'professional-dark',
        limits: { maxConversations: 3, maxTurns: 25 },
      }, 201)
    }

    if (url.endsWith('/conversations')) {
      return json({ conversation: { id: 'conv-1', status: 'active' } }, 201)
    }

    if (url.endsWith('/turns')) {
      await new Promise<void>((resolve) => {
        releaseTurn = resolve
      })
      return json({
        conversationId: 'conv-1',
        userMessage: {
          id: 'm1',
          sequenceNumber: 1,
          role: 'user',
          content: 'What services does TuneOnus offer?',
          citations: [],
          createdAt: '2026-12-03T00:00:00.000Z',
        },
        assistantMessage: {
          id: 'm2',
          sequenceNumber: 2,
          role: 'assistant',
          content: 'TuneOnus builds AI website assistants.',
          citations: [{ sourceId: 'doc-1', title: 'TuneOnus Services' }],
          createdAt: '2026-12-03T00:00:01.000Z',
        },
        answer: { grounded: true, status: 'completed' },
        actions: [],
        idempotentReplay: false,
      }, 201)
    }

    return json({ error: { code: 'NOT_FOUND' } }, 404)
  }) as typeof fetch

  const controller = createHeroDemoController(TEST_CONFIG, { store, fetchImpl })
  const sendingStates: boolean[] = []
  controller.subscribe(() => sendingStates.push(controller.getState().sending))

  const sendPromise = controller.send('What services does TuneOnus offer?')
  assert.equal(controller.getState().sending, true)
  assert.equal(controller.getState().messages[0]?.local, 'sending')

  while (!releaseTurn) await new Promise((resolve) => setTimeout(resolve, 5))
  releaseTurn()
  await sendPromise

  const state = controller.getState()
  assert.equal(state.sending, false)
  assert.equal(sendingStates.includes(true), true)
  assert.equal(state.assistant?.displayName, 'TuneOnus Assistant')
  assert.equal(state.messages.length, 2)
  assert.equal(state.messages[1].content, 'TuneOnus builds AI website assistants.')
  assert.deepEqual(state.messages[1].citations, [{ sourceId: 'doc-1', title: 'TuneOnus Services' }])
  assert.equal(calls.map((c) => c.url.replace(API_URL, '')).join(' -> '), '/api/v1/widget/sessions -> /api/v1/widget/conversations -> /api/v1/widget/conversations/conv-1/turns')
  assert.equal(calls[2].headers.get('authorization'), 'Bearer tok_hero_secret')
  assert.match(calls[2].headers.get('idempotency-key') ?? '', /^[0-9a-f-]{36}$/)
  assert.ok(store.data.has(`hero:onussync-widget:${INSTALLATION_ID}`))
  controller.dispose()
})

test('hero demo handles API failures safely without exposing internal codes and retries with same idempotency key', async () => {
  const store = memoryStore()
  const turnKeys: string[] = []
  let failTurn = true

  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    const headers = new Headers(init.headers)
    if (url.endsWith('/sessions')) {
      return json({
        session: { token: 'tok_retry', tokenType: 'Bearer', expiresAt: '2030-01-01T00:00:00.000Z' },
        assistant: {
          displayName: 'TuneOnus Assistant',
          description: null,
          welcomeMessage: 'Hello!',
          language: 'en',
          tone: 'helpful',
        },
        limits: { maxConversations: 3, maxTurns: 25 },
      }, 201)
    }
    if (url.endsWith('/conversations')) {
      return json({ conversation: { id: 'conv-2', status: 'active' } }, 201)
    }
    if (url.endsWith('/turns')) {
      turnKeys.push(headers.get('idempotency-key') ?? '')
      if (failTurn) {
        return json({ error: { code: 'AI_SERVICE_UNAVAILABLE', message: 'internal trace' } }, 503)
      }
      return json({
        conversationId: 'conv-2',
        userMessage: { id: 'u1', sequenceNumber: 1, role: 'user', content: 'Hi', citations: [], createdAt: 'x' },
        assistantMessage: { id: 'a1', sequenceNumber: 2, role: 'assistant', content: 'Recovered!', citations: [], createdAt: 'x' },
        answer: { grounded: false, status: 'completed' },
        actions: [],
        idempotentReplay: false,
      }, 201)
    }
    return json({}, 404)
  }) as typeof fetch

  const controller = createHeroDemoController(TEST_CONFIG, { store, fetchImpl })
  await controller.send('Hi')

  let state = controller.getState()
  assert.equal(state.sending, false)
  assert.equal(state.messages[0]?.local, 'failed')
  assert.equal(state.error?.retryable, true)
  assert.equal(state.error?.message.includes('AI_SERVICE_UNAVAILABLE'), false)
  assert.equal(state.error?.message.includes('internal trace'), false)

  failTurn = false
  await controller.retry()

  state = controller.getState()
  assert.equal(state.error, null)
  assert.equal(state.messages.length, 2)
  assert.equal(state.messages[1].content, 'Recovered!')
  assert.equal(turnKeys.length, 2)
  assert.equal(turnKeys[0], turnKeys[1])
  controller.dispose()
})

test('hero demo treats origin rejection as non-retryable and maps presence/status banners', async () => {
  const controller = createHeroDemoController(TEST_CONFIG, {
    store: memoryStore(),
    fetchImpl: (async () => json({ error: { code: 'WIDGET_ORIGIN_DENIED' } }, 403)) as typeof fetch,
  })

  await controller.send('Hello')
  const state = controller.getState()
  assert.equal(state.error?.retryable, false)
  assert.equal(state.error?.message, 'Chat is not available on this website right now.')
  assert.equal(state.error?.message.includes('WIDGET_ORIGIN_DENIED'), false)
  controller.dispose()

  assert.deepEqual(heroPresence(IDLE_CHAT_STATE, false), { label: 'Unavailable', tone: 'offline' })
  assert.deepEqual(heroPresence({ ...IDLE_CHAT_STATE, status: 'starting' }, true), { label: 'Connecting…', tone: 'waiting' })
  assert.deepEqual(heroPresence({ ...IDLE_CHAT_STATE, conversationStatus: 'pending_human' }, true), { label: 'Waiting for team', tone: 'waiting' })
  assert.equal(heroStatusBanner({ ...IDLE_CHAT_STATE, awaitingBookingDecision: true }), 'Your booking request is waiting for staff review.')
  assert.equal(heroStatusBanner({ ...IDLE_CHAT_STATE, conversationStatus: 'closed' }), 'This conversation has ended.')
})

test('hero demo startNewConversation ignores an earlier in-flight conversation response', async () => {
  const store = memoryStore()
  let convCount = 0
  let releaseFirstTurn: (() => void) | null = null

  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/sessions')) {
      return json({
        session: { token: 'tok_race', tokenType: 'Bearer', expiresAt: '2030-01-01T00:00:00.000Z' },
        assistant: {
          displayName: 'TuneOnus Assistant',
          description: null,
          welcomeMessage: 'Hello!',
          language: 'en',
          tone: 'helpful',
        },
        limits: { maxConversations: 3, maxTurns: 25 },
      }, 201)
    }
    if (url.endsWith('/conversations')) {
      convCount += 1
      return json({ conversation: { id: `conv-race-${convCount}`, status: 'active' } }, 201)
    }
    if (url.endsWith('/conv-race-1/turns')) {
      await new Promise<void>((resolve) => {
        releaseFirstTurn = resolve
      })
      return json({
        conversationId: 'conv-race-1',
        userMessage: { id: 'u-old', sequenceNumber: 1, role: 'user', content: 'First', citations: [], createdAt: 'x' },
        assistantMessage: { id: 'a-old', sequenceNumber: 2, role: 'assistant', content: 'Old conversation reply', citations: [], createdAt: 'x' },
        answer: { grounded: false, status: 'completed' },
        actions: [],
        idempotentReplay: false,
      }, 201)
    }
    if (url.endsWith('/conv-race-2/turns')) {
      return json({
        conversationId: 'conv-race-2',
        userMessage: { id: 'u-new', sequenceNumber: 1, role: 'user', content: 'Second', citations: [], createdAt: 'x' },
        assistantMessage: { id: 'a-new', sequenceNumber: 2, role: 'assistant', content: 'New conversation reply', citations: [], createdAt: 'x' },
        answer: { grounded: false, status: 'completed' },
        actions: [],
        idempotentReplay: false,
      }, 201)
    }
    return json({}, 404)
  }) as typeof fetch

  const controller = createHeroDemoController(TEST_CONFIG, { store, fetchImpl })
  const firstSend = controller.send('First')
  while (!releaseFirstTurn) await new Promise((resolve) => setTimeout(resolve, 5))

  controller.startNewConversation()
  await controller.send('Second')
  releaseFirstTurn!()
  await firstSend

  const state = controller.getState()
  assert.deepEqual(state.messages.map((m) => m.content), ['Second', 'New conversation reply'])
  assert.equal(state.sending, false)
  assert.equal(state.error, null)
  controller.dispose()
})
