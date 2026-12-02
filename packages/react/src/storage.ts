import type { WebStorageAdapter } from './types.js';

/** In-memory fallback storage used in SSR or when `localStorage` is unavailable/blocked. */
export function createMemoryStorage(): WebStorageAdapter {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
}

/**
 * Default browser storage backed by `window.localStorage` with an automatic in-memory fallback
 * if `localStorage` is unavailable (SSR, sandboxed iframes, or disabled storage).
 */
export function createDefaultStorage(): WebStorageAdapter {
  const memory = createMemoryStorage();

  const resolveLocalStorage = (): Storage | null => {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return null;
      const probe = '__onussync_probe__';
      window.localStorage.setItem(probe, '1');
      window.localStorage.removeItem(probe);
      return window.localStorage;
    } catch {
      return null;
    }
  };

  return {
    getItem(key) {
      const ls = resolveLocalStorage();
      if (!ls) return memory.getItem(key);
      try {
        return ls.getItem(key);
      } catch {
        return memory.getItem(key);
      }
    },
    setItem(key, value) {
      const ls = resolveLocalStorage();
      if (!ls) {
        memory.setItem(key, value);
        return;
      }
      try {
        ls.setItem(key, value);
      } catch {
        memory.setItem(key, value);
      }
    },
    removeItem(key) {
      const ls = resolveLocalStorage();
      if (!ls) {
        memory.removeItem(key);
        return;
      }
      try {
        ls.removeItem(key);
      } catch {
        memory.removeItem(key);
      }
    },
  };
}
