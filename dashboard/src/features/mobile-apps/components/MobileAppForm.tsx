import { useState, type FormEvent } from 'react';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { FormField } from '../../../components/ui/FormField';
import { SelectField } from '../../../components/ui/SelectField';
import type { Assistant } from '../../assistants/types.ts';
import { getAssistantLabel } from '../../widget/validation.ts';
import type { MobileAppConfig, MobileAppFormErrors, MobileAppFormValues } from '../types.ts';
import { ANDROID_PACKAGE_EXAMPLE, MAX_MOBILE_APP_NAME_LENGTH } from '../validation.ts';

export type AssistantOptions =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'loaded'; assistants: Assistant[] };

interface MobileAppFormProps {
  mode: 'create' | 'edit';
  idPrefix: string;
  initialValues: MobileAppFormValues;
  assistants: AssistantOptions;
  onRetryAssistants: () => void;
  /** Validates and submits; returns field errors or a request error message to show. */
  onSubmit: (values: MobileAppFormValues) => Promise<{ errors?: MobileAppFormErrors; message?: string } | void>;
  onCancel: () => void;
}

const CONFIG_OPTIONS: { key: keyof MobileAppConfig; label: string; hint: string }[] = [
  {
    key: 'allowAnonymousUsers',
    label: 'Allow anonymous users',
    hint: 'When off, the app must pass a user ID from your own login system before chatting.',
  },
  {
    key: 'requireDeviceIntegrity',
    label: 'Require device integrity check',
    hint: 'When on, only devices that pass an Android integrity check can start a chat session.',
  },
];

export function MobileAppForm({
  mode, idPrefix, initialValues, assistants, onRetryAssistants, onSubmit, onCancel,
}: MobileAppFormProps) {
  const [values, setValues] = useState(initialValues);
  const [errors, setErrors] = useState<MobileAppFormErrors>({});
  const [requestError, setRequestError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const id = (field: string) => `${idPrefix}-${field}`;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setRequestError(null);
    try {
      const result = await onSubmit(values);
      if (result?.errors) setErrors(result.errors);
      if (result?.message) setRequestError(result.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="mobile-app-form" onSubmit={(event) => void submit(event)} noValidate>
      <FormField
        id={id('name')}
        label="App name"
        value={values.name}
        maxLength={MAX_MOBILE_APP_NAME_LENGTH + 20}
        error={errors.name}
        required
        onChange={(event) => setValues({ ...values, name: event.target.value })}
      />
      <FormField
        id={id('package')}
        label="Android package name"
        value={values.androidPackageName}
        placeholder={ANDROID_PACKAGE_EXAMPLE}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        error={errors.androidPackageName}
        hint={mode === 'edit'
          ? 'Fixed at registration. Register a new app to use a different package.'
          : 'The applicationId from your app’s build.gradle. It cannot be changed later.'}
        disabled={mode === 'edit'}
        required
        onChange={(event) => setValues({ ...values, androidPackageName: event.target.value })}
      />
      {assistants.kind === 'error' ? (
        <Alert tone="danger">
          <span>{assistants.message}</span> <Button size="sm" variant="secondary" onClick={onRetryAssistants}>Retry</Button>
        </Alert>
      ) : (
        <SelectField
          id={id('assistant')}
          label="Assistant"
          value={values.assistantId}
          error={errors.assistantId}
          disabled={assistants.kind === 'loading'}
          required
          onChange={(event) => setValues({ ...values, assistantId: event.target.value })}
        >
          <option value="">{assistants.kind === 'loading' ? 'Loading assistants…' : 'Select an assistant'}</option>
          {assistants.kind === 'loaded' && assistants.assistants.map((assistant) => (
            <option key={assistant.id} value={assistant.id}>
              {getAssistantLabel(assistant)}{assistant.publishedVersion ? '' : ' (not published)'}
            </option>
          ))}
        </SelectField>
      )}

      <fieldset className="mobile-app-form__options">
        <legend>App settings</legend>
        {CONFIG_OPTIONS.map((option) => (
          <label key={option.key} className="mobile-app-form__check" htmlFor={id(option.key)}>
            <input
              id={id(option.key)}
              type="checkbox"
              checked={values.config[option.key]}
              onChange={(event) => setValues({ ...values, config: { ...values.config, [option.key]: event.target.checked } })}
            />
            <span><strong>{option.label}</strong><small>{option.hint}</small></span>
          </label>
        ))}
      </fieldset>

      {requestError && <Alert tone="danger">{requestError}</Alert>}
      <div className="mobile-app-form__actions">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={submitting}>Cancel</Button>
        <Button type="submit" disabled={submitting || assistants.kind !== 'loaded'}>
          {submitting ? 'Saving…' : mode === 'create' ? 'Register app' : 'Save changes'}
        </Button>
      </div>
    </form>
  );
}
