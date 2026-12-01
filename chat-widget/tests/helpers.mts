// Shared fakes for controller unit tests: a scriptable widget API, an in-memory store, and a
// manual clock/interval scheduler.
import type { WidgetApi } from '../src/api/client.ts';
import { WidgetApiError } from '../src/api/client.ts';
import type { ConversationStatus, VisitorAction, VisitorMessage } from '../src/api/types.ts';
import { ChatController } from '../src/chat/controller.ts';
import { createSessionStorage, type KeyValueStore } from '../src/chat/storage.ts';

export const INSTALLATION_ID = '11111111-1111-4111-8111-111111111111';
export const T0 = Date.parse('2026-12-01T10:00:00.000Z');

export const assistant = { displayName: 'Sunrise Front Desk', description: null, welcomeMessage: 'Hello! How can I help?', language: 'en', tone: 'friendly' };

export function message(sequenceNumber: number, role: VisitorMessage['role'], content: string, extra: Partial<VisitorMessage> = {}): VisitorMessage {
  return { id: `m-${sequenceNumber}`, sequenceNumber, role, content, citations: [], createdAt: '2026-12-01T10:00:00.000Z', ...extra };
}

export const httpError = (status: number, code: string) => new WidgetApiError('http', status, code);

export function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

type Call = { method: string; args: unknown[] };
type Handler = (...args: never[]) => unknown;

/**
 * A fake API whose methods record calls and run the next queued handler for that method, or a
 * default. Handlers may return a value or throw.
 */
export function fakeApi() {
  const calls: Call[] = [];
  const queues = new Map<string, Handler[]>();
  let sessionCounter = 0;
  let conversationCounter = 0;
  let sequence = 0;
  const state = { status: 'active' as ConversationStatus, expiresAt: '2026-12-01T10:30:00.000Z' };

  const defaults: Record<keyof WidgetApi, Handler> = {
    createSession: () => ({ token: `token-${++sessionCounter}`, expiresAt: state.expiresAt, assistant, limits: { maxConversations: 3, maxTurns: 30 } }),
    createConversation: () => ({ id: `conv-${++conversationCounter}`, status: 'active' }),
    getConversation: ((_token: string, id: string) => ({ id, status: state.status })) as Handler,
    listMessages: () => ({ messages: [], hasMore: false }),
    sendTurn: ((_token: string, _id: string, input: { content: string }) => ({
      userMessage: message(++sequence, 'user', input.content),
      assistantMessage: message(++sequence, 'assistant', `Answer to: ${input.content}`),
      grounded: false,
      actions: [] as VisitorAction[],
      idempotentReplay: false,
    })) as Handler,
    sendHandoffMessage: ((_token: string, _id: string, content: string) => message(++sequence, 'user', content)) as Handler,
    requestHandoff: ((_token: string, id: string) => ({ id, status: 'pending_human' })) as Handler,
    returnToAi: ((_token: string, id: string) => ({ id, status: 'active' })) as Handler,
  };

  const api = {} as WidgetApi;
  for (const method of Object.keys(defaults) as Array<keyof WidgetApi>) {
    (api as Record<string, unknown>)[method] = async (...args: unknown[]) => {
      calls.push({ method, args });
      const handler = queues.get(method)?.shift() ?? defaults[method];
      return (handler as (...a: unknown[]) => unknown)(...args);
    };
  }

  return {
    api,
    calls,
    state,
    nextSequence: () => ++sequence,
    /** Queue a one-off handler for the next call of `method`. */
    once(method: keyof WidgetApi, handler: Handler) {
      queues.set(method, [...(queues.get(method) ?? []), handler]);
    },
    callsTo: (method: keyof WidgetApi) => calls.filter((call) => call.method === method),
  };
}

export function scheduler() {
  let now = T0;
  const intervals = new Map<number, { callback: () => void; ms: number }>();
  let nextHandle = 1;
  return {
    now: () => now,
    advance(ms: number) { now += ms; },
    setInterval: (callback: () => void, ms: number) => {
      const handle = nextHandle++;
      intervals.set(handle, { callback, ms });
      return handle;
    },
    clearInterval: (handle: unknown) => void intervals.delete(handle as number),
    active: () => [...intervals.values()].map((entry) => entry.ms),
  };
}

export function createController(overrides: { visible?: () => boolean; store?: KeyValueStore } = {}) {
  const fake = fakeApi();
  const clock = scheduler();
  const store = overrides.store ?? memoryStore();
  let id = 0;
  const controller = new ChatController({
    installationId: INSTALLATION_ID,
    api: fake.api,
    storage: createSessionStorage(INSTALLATION_ID, store),
    now: clock.now,
    randomId: () => `key-${++id}`,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    isPageVisible: overrides.visible ?? (() => true),
    handoffPollMs: 4000,
    bookingPollMs: 10_000,
  });
  return { controller, fake, clock, store };
}
