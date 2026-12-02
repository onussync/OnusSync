import type { ReactNode } from 'react';
import { getBrandInitials, type PublicBranding } from '../config/branding.ts';
import type { ThemePreference } from '../hooks/useTheme.ts';
import type { PlatformUser } from '../types/platform.ts';
import { formatDateTime } from '../utils/validation.ts';
import './PlatformShell.css';

export type PlatformSection =
  | 'overview'
  | 'tenants'
  | 'assistants'
  | 'knowledge-bases'
  | 'widgets'
  | 'apps'
  | 'ai-usage'
  | 'billing'
  | 'infrastructure'
  | 'platform-settings'
  | 'users'
  | 'audit-logs';

interface PlatformShellProps {
  branding: PublicBranding;
  user: PlatformUser;
  sessionExpiresAt?: string;
  activeSection: PlatformSection;
  onSelectSection: (section: PlatformSection) => void;
  themePreference: ThemePreference;
  onSelectTheme: (next: ThemePreference) => void;
  onSignOut: () => void;
  children: ReactNode;
}

const SECTION_TITLES: Record<PlatformSection, string> = {
  overview: 'Platform Overview',
  tenants: 'Tenant Directory',
  assistants: 'AI Assistants',
  'knowledge-bases': 'Knowledge Bases',
  widgets: 'Widgets',
  apps: 'Mobile & Web Apps',
  'ai-usage': 'AI Usage & Costs',
  billing: 'Billing & Subscriptions',
  infrastructure: 'Infrastructure',
  'platform-settings': 'Platform Settings',
  users: 'Users & Access',
  'audit-logs': 'Platform Audit Logs',
};

const NAV_GROUPS: Array<{ label: string; sections: PlatformSection[] }> = [
  { label: 'Overview', sections: ['overview'] },
  { label: 'Tenants & Access', sections: ['tenants', 'users', 'billing'] },
  { label: 'AI & Channels', sections: ['assistants', 'knowledge-bases', 'widgets', 'apps', 'ai-usage'] },
  { label: 'System & Governance', sections: ['infrastructure', 'platform-settings', 'audit-logs'] },
];

export function PlatformShell({
  branding,
  user,
  sessionExpiresAt,
  activeSection,
  onSelectSection,
  themePreference,
  onSelectTheme,
  onSignOut,
  children,
}: PlatformShellProps) {
  return (
    <div className="platform-shell">
      <aside className="platform-shell__sidebar">
        <div className="platform-shell__brand">
          <div className="platform-shell__brand-mark" aria-hidden="true">
            {getBrandInitials(branding)}
          </div>
          <div>
            <div className="platform-shell__brand-name">{branding.productName}</div>
            <div className="platform-shell__brand-sub">Platform Admin</div>
          </div>
        </div>

        <nav className="platform-shell__nav" aria-label="Platform sections">
          {NAV_GROUPS.map((group) => (
            <div key={group.label} className="platform-shell__nav-group">
              <div className="platform-shell__nav-group-label">{group.label}</div>
              {group.sections.map((section) => (
                <button
                  key={section}
                  type="button"
                  className={`platform-shell__nav-btn ${activeSection === section ? 'active' : ''}`}
                  onClick={() => onSelectSection(section)}
                >
                  {SECTION_TITLES[section]}
                </button>
              ))}
            </div>
          ))}
        </nav>

        <div className="platform-shell__footer">
          <div>
            <div style={{ fontWeight: 600, fontSize: 'var(--text-sm)' }}>{user.displayName}</div>
            <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>
              {user.email}
            </div>
            {sessionExpiresAt && (
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)', marginTop: 4 }}>
                Session expires: {formatDateTime(sessionExpiresAt)}
              </div>
            )}
          </div>
          <button type="button" className="sa-btn" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </aside>

      <div className="platform-shell__content">
        <header className="platform-shell__topbar">
          <h1 className="platform-shell__title">{SECTION_TITLES[activeSection]}</h1>
          <select
            className="sa-select"
            style={{ width: 'auto' }}
            aria-label="Theme preference"
            value={themePreference}
            onChange={(e) => onSelectTheme(e.target.value as ThemePreference)}
          >
            <option value="system">System theme</option>
            <option value="light">Light theme</option>
            <option value="dark">Dark theme</option>
          </select>
        </header>

        <main className="platform-shell__main">{children}</main>
      </div>
    </div>
  );
}

