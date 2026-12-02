import { useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { FormField } from '../../../components/ui/FormField';
import { ROUTES } from '../../../config/routes';
import { ApiClientError, apiRequest } from '../../../services/api/client';

interface AcceptedAccount {
  email: string;
  displayName: string;
  businessId: string;
  role: 'owner' | 'operator';
}

export function AcceptInvitationForm() {
  const location = useLocation();
  const token = new URLSearchParams(location.hash.replace(/^#/, '')).get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [accepted, setAccepted] = useState<AcceptedAccount | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!token) {
      setError('This invitation link is invalid. Check that you opened the complete link from your email.');
      return;
    }
    if (password.length < 12 || password.length > 256) {
      setError('Choose a password between 12 and 256 characters.');
      return;
    }
    if (password !== confirmation) {
      setError('The passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const response = await apiRequest<{ account: AcceptedAccount }>('/onboarding/accept', {
        method: 'POST', body: { token, password }, skipUnauthorizedHandler: true,
      });
      setAccepted(response.account);
      setPassword('');
      setConfirmation('');
      window.history.replaceState(null, '', `${location.pathname}${location.search}`);
    } catch (cause) {
      setError(cause instanceof ApiClientError ? cause.message : 'Unable to activate this account. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  if (accepted) {
    return (
      <div className="login-form">
        <Alert tone="success" title="Account activated">
          Your OnusSync account for {accepted.email} is ready. Sign in to open your {accepted.role === 'owner' ? 'business workspace' : 'staff workspace'}.
        </Alert>
        <Button type="button" onClick={() => { window.location.assign(ROUTES.login); }}>Continue to sign in</Button>
      </div>
    );
  }

  return (
    <form className="login-form" onSubmit={(event) => void submit(event)} noValidate>
      <p>Create a password to verify your email and activate your OnusSync account. Invitation links expire after 7 days and can only be used once.</p>
      {error && <Alert tone="danger" title="Unable to accept invitation">{error}</Alert>}
      <FormField id="invite-password" name="new-password" type="password" autoComplete="new-password" label="Create password" required minLength={12} maxLength={256} value={password} onChange={(event) => setPassword(event.target.value)} disabled={submitting} hint="Use at least 12 characters." />
      <FormField id="invite-password-confirm" name="confirm-password" type="password" autoComplete="new-password" label="Confirm password" required minLength={12} maxLength={256} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} disabled={submitting} />
      <Button type="submit" disabled={submitting || !token}>{submitting ? 'Activating…' : 'Activate account'}</Button>
      <Link to={ROUTES.login}>Return to sign in</Link>
    </form>
  );
}
