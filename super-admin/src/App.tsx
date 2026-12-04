import { useCallback, useEffect, useState } from 'react';
import { defaultBranding } from './config/branding.ts';
import {
  getPathForSection,
  isKnownSectionPath,
  resolveSectionFromPathname,
  SECTION_TITLES,
  type PlatformSection,
} from './config/routes.ts';
import { AiUsageView } from './features/ai-usage/AiUsageView.tsx';
import { AppsView } from './features/apps/AppsView.tsx';
import { AssistantsView } from './features/assistants/AssistantsView.tsx';
import { AuditLogsView } from './features/audit-logs/AuditLogsView.tsx';
import { LoginForm } from './features/auth/LoginForm.tsx';
import { BillingView } from './features/billing/BillingView.tsx';
import { InfrastructureView } from './features/infrastructure/InfrastructureView.tsx';
import { PlatformSettingsView } from './features/settings/PlatformSettingsView.tsx';
import { KnowledgeBasesView } from './features/knowledge-bases/KnowledgeBasesView.tsx';
import { OverviewView } from './features/overview/OverviewView.tsx';
import { TenantsView } from './features/tenants/TenantsView.tsx';
import { TrialsView } from './features/trials/TrialsView.tsx';
import { UsersView } from './features/users/UsersView.tsx';
import { WidgetsView } from './features/widgets/WidgetsView.tsx';
import { useTheme } from './hooks/useTheme.ts';
import { AuthLayout } from './layouts/AuthLayout.tsx';
import { PlatformShell } from './layouts/PlatformShell.tsx';
import { setCsrfToken, setUnauthorizedHandler } from './services/api-client.ts';
import { fetchPlatformMe, logoutPlatformAdmin } from './services/platform-api.ts';
import type { PlatformAuthSessionResponse, TenantStatus } from './types/platform.ts';

export function App() {
  const [session, setSession] = useState<PlatformAuthSessionResponse | null>(null);
  const [bootstrapping, setBootstrapping] = useState(true);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<PlatformSection>(() =>
    resolveSectionFromPathname(window.location.pathname),
  );
  const [tenantStatusFilter, setTenantStatusFilter] = useState<TenantStatus | ''>('');
  const [tenantFilterVersion, setTenantFilterVersion] = useState(0);
  const [auditTargetId, setAuditTargetId] = useState('');
  const [auditFilterVersion, setAuditFilterVersion] = useState(0);
  const { preference: themePreference, updatePreference: updateThemePreference } = useTheme();

  const navigateToSection = useCallback((section: PlatformSection) => {
    setActiveSection(section);
    const targetPath = getPathForSection(section);
    if (window.location.pathname !== targetPath) {
      window.history.pushState({ section }, '', targetPath);
    }
  }, []);

  useEffect(() => {
    if (!isKnownSectionPath(window.location.pathname)) {
      window.history.replaceState({ section: 'overview' }, '', getPathForSection('overview'));
    }

    const handlePopState = () => {
      setActiveSection(resolveSectionFromPathname(window.location.pathname));
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    if (!session) {
      document.title = `${defaultBranding.productName} Platform Admin`;
      return;
    }
    document.title = `${SECTION_TITLES[activeSection]} — ${defaultBranding.productName} Platform Admin`;
  }, [activeSection, session]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setCsrfToken(null);
      setSession(null);
      setSessionNotice('Your platform admin session expired. Please sign in again.');
    });

    const controller = new AbortController();
    async function restoreSession() {
      try {
        const me = await fetchPlatformMe({ signal: controller.signal });
        if (!controller.signal.aborted) {
          if (me.platformAdmin.status !== 'active') {
            setCsrfToken(null);
            setSession(null);
            setSessionNotice('Platform administrator access is not active.');
            return;
          }
          setCsrfToken(me.session.csrfToken);
          setSession(me);
          setSessionNotice(null);
        }
      } catch {
        if (!controller.signal.aborted) {
          setCsrfToken(null);
          setSession(null);
        }
      } finally {
        if (!controller.signal.aborted) {
          setBootstrapping(false);
        }
      }
    }

    void restoreSession();
    return () => {
      controller.abort();
      setUnauthorizedHandler(null);
    };
  }, []);

  async function handleLogout() {
    try {
      await logoutPlatformAdmin();
    } catch {
      // Clear local session state even if the server session already expired.
    } finally {
      setCsrfToken(null);
      setSession(null);
      setSessionNotice(null);
    }
  }

  if (bootstrapping) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'grid',
          placeItems: 'center',
          color: 'var(--color-text-muted)',
          fontSize: 'var(--text-sm)',
        }}
      >
        Verifying platform admin session...
      </div>
    );
  }

  if (!session) {
    return (
      <AuthLayout
        branding={defaultBranding}
        themePreference={themePreference}
        onSelectTheme={updateThemePreference}
        title="Platform Administrator Sign In"
        subtitle="Authenticate with your dedicated platform-admin credentials."
      >
        <LoginForm
          sessionNotice={sessionNotice}
          onSuccess={(nextSession) => {
            setSessionNotice(null);
            setSession(nextSession);
          }}
        />
      </AuthLayout>
    );
  }

  function handleOpenTenants(status: TenantStatus | '' = '') {
    setTenantStatusFilter(status);
    setTenantFilterVersion((prev) => prev + 1);
    navigateToSection('tenants');
  }

  function handleOpenTenantAuditLogs(tenantId: string) {
    setAuditTargetId(tenantId);
    setAuditFilterVersion((prev) => prev + 1);
    navigateToSection('audit-logs');
  }

  return (
    <PlatformShell
      branding={defaultBranding}
      user={session.user}
      sessionExpiresAt={session.session.expiresAt}
      activeSection={activeSection}
      onSelectSection={navigateToSection}
      themePreference={themePreference}
      onSelectTheme={updateThemePreference}
      onSignOut={() => void handleLogout()}
    >
      {activeSection === 'overview' && (
        <OverviewView
          onOpenTenants={handleOpenTenants}
          onOpenBilling={() => navigateToSection('billing')}
          onOpenAiUsage={() => navigateToSection('ai-usage')}
          onOpenAuditLogs={() => navigateToSection('audit-logs')}
        />
      )}
      {activeSection === 'tenants' && (
        <TenantsView
          key={`tenants-${tenantFilterVersion}`}
          initialStatusFilter={tenantStatusFilter}
          onViewAuditLogs={handleOpenTenantAuditLogs}
        />
      )}
      {activeSection === 'assistants' && (
        <AssistantsView onViewAuditLogs={handleOpenTenantAuditLogs} />
      )}
      {activeSection === 'knowledge-bases' && (
        <KnowledgeBasesView onViewAuditLogs={handleOpenTenantAuditLogs} />
      )}
      {activeSection === 'widgets' && (
        <WidgetsView onViewAuditLogs={handleOpenTenantAuditLogs} />
      )}
      {activeSection === 'apps' && <AppsView />}
      {activeSection === 'ai-usage' && <AiUsageView />}
      {activeSection === 'billing' && (
        <BillingView onViewAuditLogs={handleOpenTenantAuditLogs} />
      )}
      {activeSection === 'trials' && <TrialsView />}
      {activeSection === 'infrastructure' && <InfrastructureView />}
      {activeSection === 'platform-settings' && <PlatformSettingsView />}
      {activeSection === 'users' && (
        <UsersView
          currentUserId={session.user.id}
          onViewAuditLogs={handleOpenTenantAuditLogs}
        />
      )}
      {activeSection === 'audit-logs' && (
        <AuditLogsView
          key={`audit-${auditFilterVersion}`}
          initialTargetId={auditTargetId}
          onClearInitialTarget={() => setAuditTargetId('')}
        />
      )}
    </PlatformShell>
  );
}

export default App;
