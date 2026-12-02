import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getPathForSection,
  isKnownSectionPath,
  resolveSectionFromPathname,
  SECTION_PATHS,
  SECTION_TITLES,
  type PlatformSection,
} from '../src/config/routes.ts';
import {
  readSidebarCollapsed,
  SIDEBAR_COLLAPSED_STORAGE_KEY,
  writeSidebarCollapsed,
} from '../src/hooks/useSidebarCollapsed.ts';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    data,
  };
}

test('URL routing resolves every PlatformSection path and handles trailing slashes', () => {
  const sections = Object.keys(SECTION_PATHS) as PlatformSection[];
  for (const section of sections) {
    const path = getPathForSection(section);
    assert.equal(resolveSectionFromPathname(path), section);
    assert.equal(isKnownSectionPath(path), true);
    assert.ok(SECTION_TITLES[section].length > 0);
    if (path !== '/') {
      assert.equal(resolveSectionFromPathname(`${path}/`), section);
      assert.equal(isKnownSectionPath(`${path}/`), true);
    }
  }

  assert.equal(resolveSectionFromPathname('/overview'), 'overview');
  assert.equal(isKnownSectionPath('/overview'), true);
});

test('unknown paths resolve safely to overview and are flagged as unknown', () => {
  assert.equal(resolveSectionFromPathname('/does-not-exist'), 'overview');
  assert.equal(isKnownSectionPath('/does-not-exist'), false);
  assert.equal(resolveSectionFromPathname(''), 'overview');
});

test('super-admin sidebar collapsed preference round-trips and handles restricted storage', () => {
  const storage = memoryStorage();
  assert.equal(readSidebarCollapsed(storage), false);

  writeSidebarCollapsed(true, storage);
  assert.equal(storage.data.get(SIDEBAR_COLLAPSED_STORAGE_KEY), 'true');
  assert.equal(readSidebarCollapsed(storage), true);

  writeSidebarCollapsed(false, storage);
  assert.equal(readSidebarCollapsed(storage), false);

  const blocked = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
  };
  assert.equal(readSidebarCollapsed(blocked), false);
  assert.doesNotThrow(() => writeSidebarCollapsed(true, blocked));
  assert.equal(readSidebarCollapsed(undefined), false);
});
