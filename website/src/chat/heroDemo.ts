import { createWidgetApi } from '../../../chat-widget/src/api/client.ts'
import { ChatController, isHandoffStatus, type ChatState } from '../../../chat-widget/src/chat/controller.ts'
import { browserSessionStore, createSessionStorage, type KeyValueStore } from '../../../chat-widget/src/chat/storage.ts'
import type { OnusSyncWidgetConfig } from '../config/onussync.ts'

export const DEFAULT_HERO_QUICK_REPLIES = [
  'What services does TuneOnus offer?',
  'What are your opening hours?',
  'Can I book a discovery call?',
] as const

export const DEFAULT_HERO_WELCOME =
  'Hi! Ask me a question about OnusSync, our services, opening hours, or booking a discovery call.'

export const IDLE_CHAT_STATE: ChatState = {
  status: 'idle',
  assistant: null,
  businessHours: null,
  template: 'system',
  conversationStatus: null,
  messages: [],
  sending: false,
  requestingHandoff: false,
  returningToAi: false,
  pendingConsent: null,
  awaitingBookingDecision: false,
  error: null,
  notice: null,
  unreadCount: 0,
}

/**
 * Namespaces sessionStorage keys so the Hero demo never shares or overwrites the floating
 * corner widget's stored visitor session.
 */
export function createPrefixedStore(prefix: string, store: KeyValueStore | null): KeyValueStore | null {
  if (!store) return null
  return {
    getItem: (key) => store.getItem(`${prefix}${key}`),
    setItem: (key, value) => store.setItem(`${prefix}${key}`, value),
    removeItem: (key) => store.removeItem(`${prefix}${key}`),
  }
}

export interface HeroDemoDeps {
  fetchImpl?: typeof fetch
  store?: KeyValueStore | null
  now?: () => number
  randomId?: () => string
}

export function createHeroDemoController(
  config: OnusSyncWidgetConfig,
  deps: HeroDemoDeps = {},
): ChatController {
  const storageTarget = deps.store !== undefined ? deps.store : browserSessionStore()
  return new ChatController({
    installationId: config.installationId,
    api: createWidgetApi({ apiBaseUrl: config.apiUrl, fetchImpl: deps.fetchImpl }),
    storage: createSessionStorage(config.installationId, createPrefixedStore('hero:', storageTarget)),
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.randomId ? { randomId: deps.randomId } : {}),
  })
}

export interface HeroDemoHolder {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => ChatState
  attach: () => () => void
  getController: () => ChatController | null
}

/**
 * Bridges ChatController to React's useSyncExternalStore while surviving React StrictMode
 * double mount/unmount cycles without creating eager sessions on passive page views.
 */
export function createHeroDemoHolder(
  config: OnusSyncWidgetConfig,
  deps: HeroDemoDeps = {},
): HeroDemoHolder {
  const listeners = new Set<() => void>()
  let controller: ChatController | null = null
  let snapshot: ChatState = IDLE_CHAT_STATE

  const notify = () => {
    snapshot = controller ? controller.getState() : IDLE_CHAT_STATE
    for (const listener of listeners) listener()
  }

  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
    getController: () => controller,
    attach: () => {
      const next = createHeroDemoController(config, deps)
      controller = next
      const unsubscribe = next.subscribe(notify)
      next.resumeIfStored()
      notify()
      return () => {
        unsubscribe()
        next.dispose()
        if (controller === next) {
          controller = null
          snapshot = IDLE_CHAT_STATE
        }
      }
    },
  }
}

export function heroPresence(
  state: ChatState,
  configured: boolean,
): { label: string; tone: 'online' | 'waiting' | 'offline' } {
  if (!configured) return { label: 'Unavailable', tone: 'offline' }
  if (state.status === 'starting') return { label: 'Connecting…', tone: 'waiting' }
  if (state.status === 'failed') return { label: 'Offline', tone: 'offline' }
  if (state.conversationStatus === 'pending_human') return { label: 'Waiting for team', tone: 'waiting' }
  if (state.conversationStatus === 'human_active') return { label: 'Team online', tone: 'online' }
  if (state.conversationStatus === 'closed') return { label: 'Ended', tone: 'offline' }
  return { label: 'Live demo', tone: 'online' }
}

export function heroStatusBanner(state: ChatState): string | null {
  if (state.conversationStatus === 'pending_human') {
    return 'Waiting for a team member to join. You can keep writing.'
  }
  if (state.conversationStatus === 'human_active') {
    return 'You are chatting with a team member.'
  }
  if (state.conversationStatus === 'closed') {
    return 'This conversation has ended.'
  }
  if (state.awaitingBookingDecision) {
    return 'Your booking request is waiting for staff review.'
  }
  return null
}

export { isHandoffStatus }
