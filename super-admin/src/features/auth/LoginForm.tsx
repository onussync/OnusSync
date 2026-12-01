import { useState, type FormEvent } from 'react';
import { ApiClientError, setCsrfToken } from '../../services/api-client.ts';
import { loginPlatformAdmin } from '../../services/platform-api.ts';
import type { PlatformAuthSessionResponse } from '../../types/platform.ts';

interface LoginFormProps {
  sessionNotice?: string | null;
  onSuccess: (session: PlatformAuthSessionResponse) => void;
}

export function LoginForm({ sessionNotice = null, onSuccess }: LoginFormProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) {
      return;
    }
    setError(null);
    setSubmitting(true);

    try {
      const result = await loginPlatformAdmin({
        email: email.trim(),
        password,
      });
      setCsrfToken(result.session.csrfToken);
      onSuccess(result);
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.retryAfterSeconds) {
          setError(`${err.message} Try again in ${err.retryAfterSeconds}s.`);
        } else {
          setError(`${err.message} (${err.code})`);
        }
      } else {
        setError('Unable to sign in. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      {!error && sessionNotice && (
        <div className="sa-alert error" role="alert">
          {sessionNotice}
        </div>
      )}

      {error && (
        <div className="sa-alert error" role="alert">
          {error}
        </div>
      )}

      <div className="sa-field">
        <label htmlFor="platform-email">Platform Admin Email</label>
        <input
          id="platform-email"
          className="sa-input"
          type="email"
          autoComplete="username"
          required
          disabled={submitting}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </div>

      <div className="sa-field">
        <label htmlFor="platform-password">Password</label>
        <input
          id="platform-password"
          className="sa-input"
          type="password"
          autoComplete="current-password"
          required
          disabled={submitting}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>

      <button
        type="submit"
        className="sa-btn primary"
        style={{ width: '100%', padding: '10px 14px' }}
        disabled={submitting}
      >
        {submitting ? 'Signing in...' : 'Sign in to Platform Admin'}
      </button>
    </form>
  );
}

