import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Spinner } from '../components/ui/Spinner';
import { ROUTES } from '../config/routes';
import { LoginForm } from '../features/auth/components/LoginForm';
import { AcceptInvitationForm } from '../features/auth/components/AcceptInvitationForm';
import { useAuth } from '../features/auth/useAuth';
import type { ThemePreference } from '../hooks/useTheme';
import { AuthLayout } from '../layouts/AuthLayout';
import type { PublicBranding } from '../types/api';

interface LoginPageProps {
  branding: PublicBranding;
  themePreference: ThemePreference;
  onSelectTheme: (next: ThemePreference) => void;
}

interface RedirectLocationState {
  from?: {
    pathname?: string;
    search?: string;
  };
}

function resolvePostLoginPath(state: unknown): string {
  if (typeof state !== 'object' || state === null) {
    return ROUTES.overview;
  }

  const from = (state as RedirectLocationState).from;

  if (!from?.pathname || from.pathname === ROUTES.login) {
    return ROUTES.overview;
  }

  return `${from.pathname}${from.search ?? ''}`;
}

export function LoginPage({
  branding,
  themePreference,
  onSelectTheme,
}: LoginPageProps) {
  const { status } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const destination = resolvePostLoginPath(location.state);
  const acceptingInvitation = new URLSearchParams(location.hash.replace(/^#/, '')).has('token');

  if (status === 'loading') {
    return (
      <div
        role="status"
        aria-live="polite"
        style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}
      >
        <Spinner size="md" label="Checking session" />
      </div>
    );
  }

  if (status === 'authenticated' && !acceptingInvitation) {
    return <Navigate to={destination} replace />;
  }

  return (
    <AuthLayout
      branding={branding}
      themePreference={themePreference}
      onSelectTheme={onSelectTheme}
      title={acceptingInvitation ? 'Activate your account' : 'Welcome back'}
      subtitle={acceptingInvitation ? 'Set a password to accept your secure invitation.' : `Sign in to manage your ${branding.productName} business workspace.`}
    >
      {acceptingInvitation ? <AcceptInvitationForm /> : <LoginForm onSuccess={() => navigate(destination, { replace: true })} />}
    </AuthLayout>
  );
}
