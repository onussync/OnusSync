import { useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { Card, CardBody, CardHeader } from '../../../components/ui/Card';
import { FormField } from '../../../components/ui/FormField';
import { SelectField } from '../../../components/ui/SelectField';
import { ROUTES } from '../../../config/routes';
import { ApiClientError } from '../../../services/api/client';
import { cn } from '../../../utils/cn';
import type { Assistant } from '../../assistants/types';
import type { UserMembershipSummary } from '../../auth/types';
import { createWidgetInstallation } from '../api';
import type { CreateInstallationFormErrors, WidgetInstallation } from '../types';
import {
  MAX_ALLOWED_ORIGINS,
  MAX_INSTALLATION_NAME_LENGTH,
  ORIGIN_EXAMPLE,
  createEmptyInstallationFormValues,
  getAssistantEligibility,
  getAssistantLabel,
  validateCreateInstallationForm,
} from '../validation';

export type AssistantOptionsState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'loaded'; assistants: Assistant[] };

interface CreateInstallationFormProps {
  membership: UserMembershipSummary;
  assistants: AssistantOptionsState;
  onRetryAssistants: () => void;
  onCancel: () => void;
  onCreated: (installation: WidgetInstallation) => void;
}

interface OriginRow {
  key: number;
  value: string;
}

const GENERIC_SUBMIT_ERROR = 'Unable to create the widget installation. Please try again.';

function describeSubmitError(error: unknown): string {
  if (error instanceof ApiClientError) {
    if (error.status === 403) {
      if (error.code === 'INSUFFICIENT_PERMISSIONS') return 'Only business owners can create widget installations.';
      // Other 403s (for example TENANT_SUSPENDED or TENANT_ACCESS_DENIED) carry a user-facing
      // backend message. HTTP_ERROR means the response had no valid API error body.
      return error.code !== 'HTTP_ERROR' && error.message.trim() ? error.message : GENERIC_SUBMIT_ERROR;
    }
    if (error.status === 401) return 'Your session has expired. Please sign in again.';
    if (error.code === 'VALIDATION_ERROR') return `The installation was not created: ${error.message}`;
    return error.message;
  }

  return GENERIC_SUBMIT_ERROR;
}

export function CreateInstallationForm({
  membership,
  assistants,
  onRetryAssistants,
  onCancel,
  onCreated,
}: CreateInstallationFormProps) {
  const initial = createEmptyInstallationFormValues();
  const [name, setName] = useState(initial.name);
  const [assistantId, setAssistantId] = useState(initial.assistantId);
  const [origins, setOrigins] = useState<OriginRow[]>(() => initial.origins.map((value, key) => ({ key, value })));
  const nextOriginKey = useRef(initial.origins.length);
  const [errors, setErrors] = useState<CreateInstallationFormErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // A ref, unlike state, blocks a second submit fired before React re-renders the disabled button.
  const submittingRef = useRef(false);

  const assistantList = useMemo(() => (assistants.kind === 'loaded' ? assistants.assistants : []), [assistants]);
  const eligibleIds = useMemo(
    () => new Set(assistantList.filter((item) => getAssistantEligibility(item).eligible).map((item) => item.id)),
    [assistantList],
  );
  const noEligibleAssistants = assistants.kind === 'loaded' && eligibleIds.size === 0;

  function updateOrigin(key: number, value: string) {
    setOrigins((rows) => rows.map((row) => (row.key === key ? { ...row, value } : row)));
  }

  function addOrigin() {
    if (origins.length >= MAX_ALLOWED_ORIGINS) return;
    const key = nextOriginKey.current;
    nextOriginKey.current += 1;
    setOrigins((rows) => [...rows, { key, value: '' }]);
    setErrors((current) => ({ ...current, originList: undefined, origins: current.origins && [...current.origins, undefined] }));
  }

  function removeOrigin(key: number) {
    if (origins.length <= 1) return;
    const index = origins.findIndex((row) => row.key === key);
    setOrigins((rows) => rows.filter((row) => row.key !== key));
    setErrors((current) => ({ ...current, origins: current.origins?.filter((_, i) => i !== index) }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) return;

    const { errors: nextErrors, payload } = validateCreateInstallationForm(
      { name, assistantId, origins: origins.map((row) => row.value) },
      eligibleIds,
    );
    setErrors(nextErrors);
    setSubmitError(null);
    if (!payload) return;

    submittingRef.current = true;
    setSubmitting(true);

    try {
      const installation = await createWidgetInstallation(membership, payload);
      onCreated(installation);
    } catch (error) {
      if (error instanceof ApiClientError && error.code === 'ASSISTANT_NOT_FOUND') {
        setErrors((current) => ({ ...current, assistantId: 'This assistant no longer exists. Choose another one.' }));
        onRetryAssistants();
      } else {
        setSubmitError(describeSubmitError(error));
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  const assistantHint = assistants.kind === 'loaded' && !noEligibleAssistants
    ? 'Only published assistants that can use public knowledge can serve website visitors.'
    : undefined;

  return (
    <Card accent>
      <CardHeader
        title="Create installation"
        subtitle="Connect an assistant to the websites where the chat widget will appear."
      />
      <CardBody>
        <form className="widget-create" onSubmit={(event) => void handleSubmit(event)} noValidate aria-busy={submitting}>
          <FormField
            id="widget-create-name"
            label="Installation name"
            required
            value={name}
            placeholder="Main Website"
            autoComplete="off"
            hint={`Shown only in this dashboard. Up to ${MAX_INSTALLATION_NAME_LENGTH} characters.`}
            error={errors.name}
            disabled={submitting}
            onChange={(event) => {
              setName(event.target.value);
              if (errors.name) setErrors((current) => ({ ...current, name: undefined }));
            }}
          />

          {assistants.kind === 'error' ? (
            <Alert tone="danger" title="Assistants could not be loaded">
              <span>{assistants.message}</span>{' '}
              <Button size="sm" variant="secondary" onClick={onRetryAssistants}>Retry</Button>
            </Alert>
          ) : (
            <SelectField
              id="widget-create-assistant"
              label="Assistant"
              required
              value={assistantId}
              disabled={submitting || assistants.kind === 'loading' || noEligibleAssistants}
              hint={assistantHint}
              error={errors.assistantId}
              onChange={(event) => {
                setAssistantId(event.target.value);
                if (errors.assistantId) setErrors((current) => ({ ...current, assistantId: undefined }));
              }}
            >
              <option value="">{assistants.kind === 'loading' ? 'Loading assistants…' : 'Select an assistant'}</option>
              {assistantList.map((item) => {
                const eligibility = getAssistantEligibility(item);
                return (
                  <option key={item.id} value={item.id} disabled={!eligibility.eligible}>
                    {getAssistantLabel(item)}{eligibility.eligible ? '' : ` (${eligibility.reason})`}
                  </option>
                );
              })}
            </SelectField>
          )}

          {noEligibleAssistants && (
            <Alert tone="warning" title="No assistant can serve website visitors yet">
              <span>
                Publish an assistant with public knowledge enabled, then return here.{' '}
                <Link to={ROUTES.assistants}>Open assistants</Link>
              </span>
            </Alert>
          )}

          <fieldset className="widget-create__origins" disabled={submitting}>
            <legend className="ui-field__label">
              Allowed website origins
              <span className="ui-field__required" aria-hidden="true">*</span>
            </legend>
            <p id="widget-create-origins-hint" className="ui-field__hint">
              The widget only runs on these websites. Enter each as scheme://host[:port], for example {ORIGIN_EXAMPLE}.
              No paths or wildcards. Up to {MAX_ALLOWED_ORIGINS}.
            </p>
            {origins.map((row, index) => {
              const error = errors.origins?.[index];
              const inputId = `widget-create-origin-${row.key}`;
              return (
                <div key={row.key} className="widget-create__origin-row">
                  <div className="widget-create__origin-input">
                    <label htmlFor={inputId} className="sr-only">Website origin {index + 1}</label>
                    <input
                      id={inputId}
                      type="url"
                      inputMode="url"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={ORIGIN_EXAMPLE}
                      value={row.value}
                      aria-invalid={Boolean(error)}
                      aria-describedby={error ? `${inputId}-error` : 'widget-create-origins-hint'}
                      className={cn('ui-field__input', Boolean(error) && 'ui-field__input--error')}
                      onChange={(event) => updateOrigin(row.key, event.target.value)}
                    />
                    {error && <span id={`${inputId}-error`} role="alert" className="ui-field__error">{error}</span>}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => removeOrigin(row.key)}
                    disabled={origins.length <= 1}
                    aria-label={`Remove website origin ${index + 1}`}
                  >
                    Remove
                  </Button>
                </div>
              );
            })}
            {errors.originList && <span role="alert" className="ui-field__error">{errors.originList}</span>}
            <div>
              <Button variant="secondary" size="sm" onClick={addOrigin} disabled={origins.length >= MAX_ALLOWED_ORIGINS}>
                Add origin
              </Button>
            </div>
          </fieldset>

          {submitError && <Alert tone="danger">{submitError}</Alert>}

          <div className="widget-create__actions">
            <Button variant="secondary" onClick={onCancel} disabled={submitting}>Cancel</Button>
            <Button type="submit" loading={submitting} disabled={assistants.kind !== 'loaded' || noEligibleAssistants}>
              {submitting ? 'Creating…' : 'Create installation'}
            </Button>
          </div>
        </form>
      </CardBody>
    </Card>
  );
}
