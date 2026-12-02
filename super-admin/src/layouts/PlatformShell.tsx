import { useEffect, useState, type ReactNode } from 'react';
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

function SectionIcon({ section }: { section: PlatformSection }) {
  const common = {
    width: 16,
    height: 16,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    className: 'platform-shell__nav-icon',
  };

  switch (section) {
    case 'overview':
      return (
        <svg {...common}>
          <rect x="3" y="3" width="7" height="9" rx="1.5" />
          <rect x="14" y="3" width="7" height="5" rx="1.5" />
          <rect x="14" y="12" width="7" height="9" rx="1.5" />
          <rect x="3" y="16" width="7" height="5" rx="1.5" />
        </svg>
      );
    case 'tenants':
      return (
        <svg {...common}>
          <path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z" />
          <path d="M10 6h4M10 10h4M10 14h4M10 18h4" />
        </svg>
      );
    case 'users':
      return (
        <svg {...common}>
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      );
    case 'billing':
      return (
        <svg {...common}>
          <rect x="2" y="5" width="20" height="14" rx="2" />
          <path d="M2 10h20" />
        </svg>
      );
    case 'assistants':
      return (
        <svg {...common}>
          <path d="M12 8V4H8" />
          <rect x="4" y="8" width="16" height="12" rx="2" />
          <path d="M9 13v2M15 13v2" />
        </svg>
      );
    case 'knowledge-bases':
      return (
        <svg {...common}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
          <path d="M14 2v6h6M8 13h8M8 17h6" />
        </svg>
      );
    case 'widgets':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="10" />
          <path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z" />
        </svg>
      );
    case 'apps':
      return (
        <svg {...common}>
          <rect x="5" y="2" width="14" height="20" rx="2" />
          <path d="M12 18h.01" />
        </svg>
      );
    case 'ai-usage':
      return (
        <svg {...common}>
          <path d="M3 3v18h18" />
          <path d="m19 9-5 5-4-4-3 3" />
        </svg>
      );
    case 'infrastructure':
      return (
        <svg {...common}>
          <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
        </svg>
      );
    case 'platform-settings':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
        </svg>
      );
    case 'audit-logs':
      return (
        <svg {...common}>
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
        </svg>
      );
  }
}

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
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    if (!mobileMenuOpen) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  function selectSection(section: PlatformSection) {
    onSelectSection(section);
    setMobileMenuOpen(false);
  }

  return (
    <div className="platform-shell">
      {mobileMenuOpen && (
        <div
          className="platform-shell__backdrop"
          aria-hidden="true"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      <aside
        className={`platform-shell__sidebar ${mobileMenuOpen ? 'platform-shell__sidebar--open' : ''}`}
        aria-label="Platform navigation sidebar"
      >
        <div className="platform-shell__brand">
          <div className="platform-shell__brand-mark" aria-hidden="true">
            {getBrandInitials(branding)}
          </div>
          <div className="platform-shell__brand-copy">
            <div className="platform-shell__brand-name">{branding.productName}</div>
            <div className="platform-shell__brand-sub">Platform Admin</div>
          </div>
          <button
            type="button"
            className="sa-btn platform-shell__drawer-close"
            aria-label="Close navigation menu"
            onClick={() => setMobileMenuOpen(false)}
          >
            ✕
          </button>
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
                  aria-current={activeSection === section ? 'page' : undefined}
                  onClick={() => selectSection(section)}
                >
                  <SectionIcon section={section} />
                  <span>{SECTION_TITLES[section]}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>

        <div className="platform-shell__footer">
          <div className="platform-shell__user-card">
            <div className="platform-shell__user-name">{user.displayName}</div>
            <div className="platform-shell__user-email">{user.email}</div>
            {sessionExpiresAt && (
              <div className="platform-shell__user-expiry">
                Session expires: {formatDateTime(sessionExpiresAt)}
              </div>
            )}
          </div>
          <button type="button" className="sa-btn platform-shell__signout" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </aside>

      <div className="platform-shell__content">
        <header className="platform-shell__topbar">
          <div className="platform-shell__topbar-left">
            <button
              type="button"
              className="sa-btn platform-shell__menu-btn"
              aria-label="Open navigation menu"
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen((open) => !open)}
            >
              ☰
            </button>
            <h1 className="platform-shell__title">{SECTION_TITLES[activeSection]}</h1>
          </div>
          <select
            className="sa-select platform-shell__theme-select"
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
