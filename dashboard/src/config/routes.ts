import type { IconName } from '../components/ui/Icons';
import type { BusinessRole } from '../features/auth/types';
import { canViewStaff } from '../features/staff/permissions.ts';

export const ROUTES = {
  login: '/login',
  overview: '/',
  businesses: '/businesses',
  locations: '/locations',
  staff: '/staff',
  assistants: '/assistants',
  knowledge: '/knowledge',
  operations: '/operations',
  approvals: '/approvals',
  conversations: '/conversations',
  widget: '/widget',
  mobileApps: '/mobile-apps',
  billing: '/billing',
  diagnostics: '/diagnostics',
} as const;

export type AppRoutePath = (typeof ROUTES)[keyof typeof ROUTES];

export type NavGroup = 'overview' | 'engagement' | 'ai' | 'channels' | 'organization' | 'system';

export interface NavItemConfig {
  path: Exclude<AppRoutePath, '/login'>;
  label: string;
  description: string;
  icon: IconName;
  implemented: boolean;
  section: 'workspace' | 'integrations' | 'system';
  group: NavGroup;
}

export const NAV_GROUP_LABELS: Record<NavGroup, string> = {
  overview: 'Home',
  engagement: 'Engagement',
  ai: 'AI & Knowledge',
  channels: 'Channels',
  organization: 'Organization',
  system: 'System',
};

export const DASHBOARD_NAV_ITEMS: readonly NavItemConfig[] = [
  {
    path: ROUTES.overview,
    label: 'Overview',
    description: 'Active workspace summary, role access, and recent activity.',
    icon: 'dashboard',
    implemented: true,
    section: 'workspace',
    group: 'overview',
  },
  {
    path: ROUTES.conversations,
    label: 'Playground & Inbox',
    description: 'Staff test sessions, AI turns, operator notes, and conversation lifecycle.',
    icon: 'message',
    implemented: true,
    section: 'workspace',
    group: 'engagement',
  },
  {
    path: ROUTES.operations,
    label: 'Leads & Bookings',
    description: 'Consented lead capture, fixed appointment slots, and pending booking requests.',
    icon: 'clock',
    implemented: true,
    section: 'workspace',
    group: 'engagement',
  },
  {
    path: ROUTES.approvals,
    label: 'Approvals',
    description: 'Staff booking approvals, audit history, and suspended AI workflow resumption.',
    icon: 'check',
    implemented: true,
    section: 'workspace',
    group: 'engagement',
  },
  {
    path: ROUTES.assistants,
    label: 'Assistants',
    description: 'Assistant personas, model guardrails, tool scopes, and version publishing.',
    icon: 'bot',
    implemented: true,
    section: 'workspace',
    group: 'ai',
  },
  {
    path: ROUTES.knowledge,
    label: 'Knowledge Base',
    description: 'TXT and Markdown uploads, visibility, versions, ingestion jobs, and chunks.',
    icon: 'fileText',
    implemented: true,
    section: 'workspace',
    group: 'ai',
  },
  {
    path: ROUTES.widget,
    label: 'Web Apps',
    description: 'Manage website chat widget installations and React Web SDK integration.',
    icon: 'globe',
    implemented: true,
    section: 'integrations',
    group: 'channels',
  },
  {
    path: ROUTES.mobileApps,
    label: 'Mobile Apps',
    description: 'Register Android apps, copy their public app IDs, and enable or disable them.',
    icon: 'smartphone',
    implemented: true,
    section: 'integrations',
    group: 'channels',
  },
  {
    path: ROUTES.businesses,
    label: 'Business Profile',
    description: 'Company details, timezone, operating hours, and conversation retention.',
    icon: 'building',
    implemented: true,
    section: 'workspace',
    group: 'organization',
  },
  {
    path: ROUTES.locations,
    label: 'Locations',
    description: 'Branch addresses, per-location timezones, hours, and active status.',
    icon: 'mapPin',
    implemented: true,
    section: 'workspace',
    group: 'organization',
  },
  {
    path: ROUTES.staff,
    label: 'Staff & Access',
    description: 'Owner and operator role permissions and team membership directory.',
    icon: 'users',
    implemented: true,
    section: 'workspace',
    group: 'organization',
  },
  {
    path: ROUTES.billing,
    label: 'Billing & Subscription',
    description: 'Review your subscription, plan options, payment history, and invoices.',
    icon: 'creditCard',
    implemented: true,
    section: 'workspace',
    group: 'organization',
  },
  {
    path: ROUTES.diagnostics,
    label: 'System Diagnostics',
    description: 'Live API health, database readiness, AI bridge status, and session tokens.',
    icon: 'activity',
    implemented: true,
    section: 'system',
    group: 'system',
  },
] as const;

/**
 * Single source for the visible page heading and document title.
 * Unknown paths are redirected to Overview by the router, so they share its title.
 */
export function getRouteTitle(pathname: string): string {
  if (pathname === ROUTES.login) {
    return 'Sign in';
  }
  return DASHBOARD_NAV_ITEMS.find((item) => item.path === pathname)?.label ?? 'Overview';
}

export function getVisibleNavItems(role: BusinessRole | null | undefined): readonly NavItemConfig[] {
  return DASHBOARD_NAV_ITEMS.filter((item) => item.path !== ROUTES.staff || canViewStaff(role));
}
