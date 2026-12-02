import { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Button } from '../components/ui/Button';
import { Spinner } from '../components/ui/Spinner';
import { ROUTES } from '../config/routes';
import { LoginForm } from '../features/auth/components/LoginForm';
import { RegisterForm } from '../features/auth/components/RegisterForm';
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
  const [mode, setMode] = useState<'login' | 'register'>(() =>
    new URLSearchParams(location.search).get('mode') === 'register' ? 'register' : 'login',
  );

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
      title={
        acceptingInvitation
          ? 'Activate your account'
          : mode === 'register'
            ? 'Create your workspace'
            : 'Welcome back'
      }
      subtitle={
        acceptingInvitation
          ? 'Set a password to accept your secure invitation.'
          : mode === 'register'
            ? `Register your business and launch an AI chatbot on ${branding.productName}.`
            : `Sign in to manage your ${branding.productName} business workspace.`
      }
    >
      {acceptingInvitation ? (
        <AcceptInvitationForm />
      ) : mode === 'register' ? (
        <>
          <RegisterForm onSuccess={() => navigate(destination, { replace: true })} />
          <div style={{ marginTop: '1rem', textAlign: 'center' }}>
            <Button type="button" variant="ghost" size="sm" onClick={() => setMode('login')}>
              Already have an account? Sign in
            </Button>
          </div>
        </>
      ) : (
        <>
          <LoginForm onSuccess={() => navigate(destination, { replace: true })} />
          <div style={{ marginTop: '1rem', textAlign: 'center' }}>
            <Button type="button" variant="ghost" size="sm" onClick={() => setMode('register')}>
              New customer? Create a workspace
            </Button>
          </div>
        </>
      )}
    </AuthLayout>
  );
}
