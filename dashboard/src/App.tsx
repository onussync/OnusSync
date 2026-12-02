import { useEffect } from 'react';
import { createBrowserRouter, RouterProvider, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { DASHBOARD_NAV_ITEMS, getRouteTitle, ROUTES } from './config/routes';
import { AuthProvider } from './features/auth/AuthProvider';
import { ProtectedRoute } from './features/auth/components/ProtectedRoute';
import { TenantProvider } from './features/businesses/TenantProvider';
import { useSystemStatus } from './hooks/useSystemStatus';
import { useTheme } from './hooks/useTheme';
import { AppShell } from './layouts/AppShell';
import { BusinessProfilePage } from './pages/BusinessProfilePage';
import { DashboardHomePage } from './pages/DashboardHomePage';
import { DiagnosticsPage } from './pages/DiagnosticsPage';
import { LocationsPage } from './pages/LocationsPage';
import { LoginPage } from './pages/LoginPage';
import { MobileAppsPage } from './pages/MobileAppsPage';
import { ModulePlaceholderPage } from './pages/ModulePlaceholderPage';
import { AssistantsPage } from './pages/AssistantsPage';
import { ApprovalsPage } from './pages/ApprovalsPage';
import { ConversationsPage } from './pages/ConversationsPage';
import { KnowledgePage } from './pages/KnowledgePage';
import { OperationsPage } from './pages/OperationsPage';
import { StaffPage } from './pages/StaffPage';
import { WidgetPage } from './pages/WidgetPage';
import { BillingPage } from './pages/BillingPage';

function DashboardRoutes() {
  const { pathname } = useLocation();
  const { preference, setPreference } = useTheme();
  const system = useSystemStatus();
  const pageTitle = getRouteTitle(pathname);

  useEffect(() => {
    document.title = `${pageTitle} · ${system.branding.productName}`;
  }, [pageTitle, system.branding.productName]);

  return (
    <Routes>
      <Route
        path={ROUTES.login}
        element={
          <LoginPage
            branding={system.branding}
            themePreference={preference}
            onSelectTheme={setPreference}
          />
        }
      />

      <Route element={<ProtectedRoute />}>
        {/* One shell instance for every staff page; pages render into its <Outlet />. */}
        <Route
          element={
            <AppShell
              branding={system.branding}
              themePreference={preference}
              onSelectTheme={setPreference}
              pageTitle={pageTitle}
            />
          }
        >
          <Route path={ROUTES.overview} element={<DashboardHomePage />} />
          <Route path={ROUTES.businesses} element={<BusinessProfilePage />} />
          <Route path={ROUTES.locations} element={<LocationsPage />} />
          <Route path={ROUTES.staff} element={<StaffPage />} />
          <Route path={ROUTES.assistants} element={<AssistantsPage />} />
          <Route path={ROUTES.knowledge} element={<KnowledgePage />} />
          <Route path={ROUTES.operations} element={<OperationsPage />} />
          <Route path={ROUTES.approvals} element={<ApprovalsPage />} />
          <Route path={ROUTES.conversations} element={<ConversationsPage />} />
          <Route path={ROUTES.billing} element={<BillingPage />} />
          <Route path={ROUTES.widget} element={<WidgetPage />} />
          <Route path="/web-apps" element={<Navigate to={ROUTES.widget} replace />} />
          <Route path={ROUTES.mobileApps} element={<MobileAppsPage />} />
          <Route
            path={ROUTES.diagnostics}
            element={<DiagnosticsPage system={system} onRefreshStatus={system.refresh} />}
          />

          {DASHBOARD_NAV_ITEMS.filter((item) => !item.implemented).map((item) => (
            <Route key={item.path} path={item.path} element={<ModulePlaceholderPage module={item} />} />
          ))}
        </Route>
      </Route>

      <Route path="*" element={<Navigate to={ROUTES.overview} replace />} />
    </Routes>
  );
}

function DashboardProviders() {
  return (
    <AuthProvider>
      <TenantProvider>
        <DashboardRoutes />
      </TenantProvider>
    </AuthProvider>
  );
}

const router = createBrowserRouter([{ path: '*', element: <DashboardProviders /> }]);

export function App() { return <RouterProvider router={router} />; }

export default App;
