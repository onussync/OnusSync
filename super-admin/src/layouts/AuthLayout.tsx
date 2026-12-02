import type { ReactNode } from 'react';
import { ThemeToggle } from '../components/ThemeToggle';
import { getBrandInitials, type PublicBranding } from '../config/branding.ts';
import type { ThemePreference } from '../hooks/useTheme.ts';
import './AuthLayout.css';

interface AuthLayoutProps {
  branding: PublicBranding;
  themePreference: ThemePreference;
  onSelectTheme: (next: ThemePreference) => void;
  title: string;
  subtitle: string;
  children: ReactNode;
}

export function AuthLayout({
  branding,
  themePreference,
  onSelectTheme,
  title,
  subtitle,
  children,
}: AuthLayoutProps) {
  return (
    <div className="auth-layout">
      <header className="auth-layout__header">
        <div className="auth-layout__brand">
          <span className="auth-layout__brand-mark" aria-hidden="true">
            {getBrandInitials(branding)}
          </span>
          <div>
            <span className="auth-layout__brand-name">{branding.productName}</span>
            <span className="auth-layout__brand-tagline">Platform Admin Console</span>
          </div>
        </div>
        <ThemeToggle preference={themePreference} onSelectPreference={onSelectTheme} />
      </header>

      <main className="auth-layout__main">
        <div className="auth-layout__container">
          <div className="auth-layout__hero">
            <span className="auth-layout__pill">{branding.productName} Platform Operations</span>
            <h1 className="auth-layout__headline">{title}</h1>
            <p className="auth-layout__subhead">{subtitle}</p>
          </div>

          <div className="sa-card sa-card--accent">{children}</div>
        </div>
      </main>

      <footer className="auth-layout__footer">
        {branding.tagline} · {branding.attributionText}
      </footer>
    </div>
  );
}

