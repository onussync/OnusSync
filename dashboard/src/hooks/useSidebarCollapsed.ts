import { useCallback, useState } from 'react';

export const SIDEBAR_COLLAPSED_STORAGE_KEY = 'onussync_dashboard_sidebar_collapsed';

/** Reads the saved choice; storage can be unavailable (private mode, blocked site data). */
export function readSidebarCollapsed(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): boolean {
  try {
    return storage?.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeSidebarCollapsed(collapsed: boolean, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(collapsed));
  } catch {
    // Preference simply is not remembered.
  }
}

/** Desktop-only "icons only" sidebar preference, remembered per browser. */
export function useSidebarCollapsed() {
  const [collapsed, setCollapsed] = useState(() => readSidebarCollapsed());
  const toggle = useCallback(() => {
    setCollapsed((current) => {
      const next = !current;
      writeSidebarCollapsed(next);
      return next;
    });
  }, []);
  return { collapsed, toggle };
}
