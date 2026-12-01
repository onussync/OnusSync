// Desktop sidebar "icons only" preference storage.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readSidebarCollapsed, SIDEBAR_COLLAPSED_STORAGE_KEY, writeSidebarCollapsed } from '../src/hooks/useSidebarCollapsed.ts';

function memoryStorage() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}

test('saved preference round-trips and defaults to expanded', () => {
  const storage = memoryStorage();
  assert.equal(readSidebarCollapsed(storage), false);
  writeSidebarCollapsed(true, storage);
  assert.equal(storage.data.get(SIDEBAR_COLLAPSED_STORAGE_KEY), 'true');
  assert.equal(readSidebarCollapsed(storage), true);
  writeSidebarCollapsed(false, storage);
  assert.equal(readSidebarCollapsed(storage), false);
});

test('unexpected values and unavailable storage fall back to expanded without throwing', () => {
  const storage = memoryStorage();
  storage.data.set(SIDEBAR_COLLAPSED_STORAGE_KEY, 'yes');
  assert.equal(readSidebarCollapsed(storage), false);
  const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  assert.equal(readSidebarCollapsed(blocked), false);
  assert.doesNotThrow(() => writeSidebarCollapsed(true, blocked));
  assert.equal(readSidebarCollapsed(undefined), false);
});
