import { useState, type FormEvent } from 'react';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { FormField } from '../../../components/ui/FormField';
import { Icon } from '../../../components/ui/Icons';
import { ApiClientError } from '../../../services/api/client';
import { useAuth } from '../useAuth';
import { validateRegisterForm, type RegisterFormErrors } from '../validation';
import './LoginForm.css';

interface RegisterFormProps {
  onSuccess?: () => void;
}

export function RegisterForm({ onSuccess }: RegisterFormProps) {
  const { register, clearSessionNotice } = useAuth();
  const [displayName, setDisplayName] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<RegisterFormErrors>({});
  const [submitError, setSubmitError] = useState<{
    title: string;
    message: string;
  } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    clearSessionNotice();
    setSubmitError(null);

    const detectedTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const validation = validateRegisterForm({
      email,
      displayName,
      businessName,
      password,
      timezone: detectedTimezone,
    });
    setFieldErrors(validation.errors);

    if (!validation.valid) {
      return;
    }

    setIsSubmitting(true);

    try {
      await register(validation.normalized);
      onSuccess?.();
    } catch (error) {
      if (error instanceof ApiClientError) {
        setSubmitError({
          title: error.status === 409 ? 'Email already registered' : 'Unable to create account',
          message: error.message,
        });
      } else {
        setSubmitError({
          title: 'Unable to create account',
          message: 'An unexpected error occurred while creating your workspace.',
        });
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form className="login-form" onSubmit={handleSubmit} noValidate>
      {submitError && (
        <Alert tone="danger" title={submitError.title}>
          {submitError.message}
        </Alert>
      )}

      <FormField
        id="register-display-name"
        name="displayName"
        type="text"
        autoComplete="name"
        label="Your name"
        placeholder="Priya Sharma"
        required
        disabled={isSubmitting}
        value={displayName}
        error={fieldErrors.displayName}
        onChange={(event) => {
          setDisplayName(event.target.value);
          if (fieldErrors.displayName) {
            setFieldErrors((prev) => ({ ...prev, displayName: undefined }));
          }
        }}
      />

      <FormField
        id="register-business-name"
        name="businessName"
        type="text"
        autoComplete="organization"
        label="Business name"
        placeholder="TuneOnus"
        required
        disabled={isSubmitting}
        value={businessName}
        error={fieldErrors.businessName}
        onChange={(event) => {
          setBusinessName(event.target.value);
          if (fieldErrors.businessName) {
            setFieldErrors((prev) => ({ ...prev, businessName: undefined }));
          }
        }}
      />

      <FormField
        id="register-email"
        name="email"
        type="email"
        autoComplete="email"
        label="Work email"
        placeholder="owner@business.example"
        required
        disabled={isSubmitting}
        value={email}
        error={fieldErrors.email}
        onChange={(event) => {
          setEmail(event.target.value);
          if (fieldErrors.email) {
            setFieldErrors((prev) => ({ ...prev, email: undefined }));
          }
        }}
      />

      <FormField
        id="register-password"
        name="password"
        type={showPassword ? 'text' : 'password'}
        autoComplete="new-password"
        label="Password"
        placeholder="Minimum 12 characters"
        required
        disabled={isSubmitting}
        value={password}
        error={fieldErrors.password}
        onChange={(event) => {
          setPassword(event.target.value);
          if (fieldErrors.password) {
            setFieldErrors((prev) => ({ ...prev, password: undefined }));
          }
        }}
        endAdornment={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="login-form__toggle"
            disabled={isSubmitting}
            aria-label={showPassword ? 'Hide password' : 'Show password'}
            title={showPassword ? 'Hide password' : 'Show password'}
            onClick={() => setShowPassword((visible) => !visible)}
          >
            <Icon name={showPassword ? 'eyeOff' : 'eye'} size={15} />
          </Button>
        }
      />

      <Button type="submit" loading={isSubmitting} className="login-form__submit">
        {isSubmitting ? 'Creating workspace...' : 'Create workspace'}
      </Button>

      <div className="login-form__security-note">
        <Icon name="shield" size={14} />
        <span>Creates an isolated tenant workspace with owner access</span>
      </div>
    </form>
  );
}

