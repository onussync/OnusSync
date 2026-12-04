export type PlatformSection =
  | 'overview'
  | 'tenants'
  | 'assistants'
  | 'knowledge-bases'
  | 'widgets'
  | 'apps'
  | 'ai-usage'
  | 'billing'
  | 'trials'
  | 'infrastructure'
  | 'platform-settings'
  | 'users'
  | 'audit-logs';

export const SECTION_TITLES: Record<PlatformSection, string> = {
  overview: 'Platform Overview',
  tenants: 'Tenant Directory',
  assistants: 'AI Assistants',
  'knowledge-bases': 'Knowledge Bases',
  widgets: 'Widgets',
  apps: 'Mobile & Web Apps',
  'ai-usage': 'AI Usage & Costs',
  billing: 'Billing & Subscriptions',
  trials: 'Free Trials',
  infrastructure: 'Infrastructure',
  'platform-settings': 'Platform Settings',
  users: 'Users & Access',
  'audit-logs': 'Platform Audit Logs',
};

export const SECTION_PATHS: Record<PlatformSection, string> = {
  overview: '/',
  tenants: '/tenants',
  assistants: '/assistants',
  'knowledge-bases': '/knowledge-bases',
  widgets: '/widgets',
  apps: '/apps',
  'ai-usage': '/ai-usage',
  billing: '/billing',
  trials: '/trials',
  infrastructure: '/infrastructure',
  'platform-settings': '/platform-settings',
  users: '/users',
  'audit-logs': '/audit-logs',
};

const PATH_TO_SECTION: Record<string, PlatformSection> = {
  '/': 'overview',
  '/overview': 'overview',
  '/tenants': 'tenants',
  '/assistants': 'assistants',
  '/knowledge-bases': 'knowledge-bases',
  '/widgets': 'widgets',
  '/apps': 'apps',
  '/ai-usage': 'ai-usage',
  '/billing': 'billing',
  '/trials': 'trials',
  '/infrastructure': 'infrastructure',
  '/platform-settings': 'platform-settings',
  '/users': 'users',
  '/audit-logs': 'audit-logs',
};

function normalizePathname(pathname: string): string {
  const trimmed = pathname.trim();
  if (!trimmed || trimmed === '/') {
    return '/';
  }
  return trimmed.replace(/\/+$/, '') || '/';
}

export function resolveSectionFromPathname(pathname: string): PlatformSection {
  const normalized = normalizePathname(pathname);
  return PATH_TO_SECTION[normalized] ?? 'overview';
}

export function isKnownSectionPath(pathname: string): boolean {
  const normalized = normalizePathname(pathname);
  return Object.prototype.hasOwnProperty.call(PATH_TO_SECTION, normalized);
}

export function getPathForSection(section: PlatformSection): string {
  return SECTION_PATHS[section];
}
