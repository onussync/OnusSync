import type { AssistantProfile, BusinessHoursInfo, WidgetTemplate } from '../api/types.ts';

/**
 * What survives a page navigation on the host site (same tab only): the visitor token, its
 * expiry, the current conversation, and the public assistant profile.
 *
 * Tradeoff: sessionStorage belongs to the host origin, so host-page scripts can read it. They can
 * already read anything the widget holds (the widget runs in the host page's JavaScript context),
 * so the token is short-lived, origin-bound, public-knowledge-only, and quota-limited on the
 * server. sessionStorage, not localStorage: it is cleared when the tab closes.
 */
export interface StoredSession {
  token: string;
  expiresAt: string;
  conversationId: string | null;
  assistant: AssistantProfile;
  businessHours?: BusinessHoursInfo | null;
  template?: WidgetTemplate;
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const keyFor = (installationId: string) => `onussync-widget:${installationId}`;

export function createSessionStorage(installationId: string, store: KeyValueStore | null) {
  const key = keyFor(installationId);

  return {
    load(now: number): StoredSession | null {
      try {
        const raw = store?.getItem(key);
        if (!raw) return null;
        const value = JSON.parse(raw) as Partial<StoredSession>;
        const expiresAt = typeof value.expiresAt === 'string' ? Date.parse(value.expiresAt) : Number.NaN;
        if (
          typeof value.token !== 'string' || Number.isNaN(expiresAt) || expiresAt <= now ||
          (value.conversationId !== null && typeof value.conversationId !== 'string') ||
          typeof value.assistant !== 'object' || value.assistant === null ||
          typeof value.assistant.displayName !== 'string' || typeof value.assistant.welcomeMessage !== 'string'
        ) {
          store?.removeItem(key);
          return null;
        }
        return value as StoredSession;
      } catch {
        return null;
      }
    },
    save(session: StoredSession): void {
      try {
        store?.setItem(key, JSON.stringify(session));
      } catch {
        // Storage can be full or blocked (private mode, sandboxed iframes): keep working in memory.
      }
    },
    clear(): void {
      try {
        store?.removeItem(key);
      } catch {
        // See save().
      }
    },
  };
}

/** The browser's sessionStorage, or null where it is unavailable or throws on access. */
export function browserSessionStore(): KeyValueStore | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}
