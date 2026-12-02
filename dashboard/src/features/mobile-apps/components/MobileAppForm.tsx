import { useState, type FormEvent } from 'react';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { FormField } from '../../../components/ui/FormField';
import { SelectField } from '../../../components/ui/SelectField';
import { TextareaField } from '../../../components/ui/TextareaField';
import type { Assistant } from '../../assistants/types.ts';
import { getAssistantLabel } from '../../widget/validation.ts';
import {
  MOBILE_UI_LANGUAGES,
  MOBILE_UI_MODES,
  MOBILE_UI_THEMES,
  type MobileAppFormErrors,
  type MobileAppFormValues,
} from '../types.ts';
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

const CONFIG_OPTIONS: { key: 'allowAnonymousUsers' | 'requireDeviceIntegrity'; label: string; hint: string }[] = [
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

      <fieldset className="mobile-app-form__options">
        <legend>Chat UI Configuration</legend>
        <SelectField
          id={id('ui-mode')}
          label="Chat UI mode"
          value={values.config.ui.mode}
          onChange={(event) => setValues({
            ...values,
            config: { ...values.config, ui: { ...values.config.ui, mode: event.target.value as MobileAppFormValues['config']['ui']['mode'] } },
          })}
        >
          {MOBILE_UI_MODES.map((m) => (
            <option key={m} value={m}>{m === 'prebuilt' ? 'Prebuilt UI' : m === 'customizable' ? 'Customizable UI' : 'Headless SDK'}</option>
          ))}
        </SelectField>
        <SelectField
          id={id('ui-theme')}
          label="Theme"
          value={values.config.ui.theme}
          onChange={(event) => setValues({
            ...values,
            config: { ...values.config, ui: { ...values.config.ui, theme: event.target.value as MobileAppFormValues['config']['ui']['theme'] } },
          })}
        >
          {MOBILE_UI_THEMES.map((t) => (
            <option key={t} value={t}>{t === 'light' ? 'Light' : 'Dark'}</option>
          ))}
        </SelectField>
        <SelectField
          id={id('ui-language')}
          label="Language"
          value={values.config.ui.language}
          onChange={(event) => setValues({
            ...values,
            config: { ...values.config, ui: { ...values.config.ui, language: event.target.value as MobileAppFormValues['config']['ui']['language'] } },
          })}
        >
          {MOBILE_UI_LANGUAGES.map((l) => (
            <option key={l} value={l}>{l === 'en' ? 'English (en)' : 'Tamil (ta)'}</option>
          ))}
        </SelectField>
        <FormField
          id={id('ui-primary')}
          label="Primary brand color"
          value={values.config.ui.primaryColor}
          placeholder="#1A56DB"
          error={errors.primaryColor}
          onChange={(event) => setValues({ ...values, config: { ...values.config, ui: { ...values.config.ui, primaryColor: event.target.value } } })}
        />
        <FormField
          id={id('ui-secondary')}
          label="Secondary brand color"
          value={values.config.ui.secondaryColor}
          placeholder="#0F766E"
          error={errors.secondaryColor}
          onChange={(event) => setValues({ ...values, config: { ...values.config, ui: { ...values.config.ui, secondaryColor: event.target.value } } })}
        />
        <FormField
          id={id('ui-logo')}
          label="Business logo URL"
          value={values.config.ui.logoUrl}
          placeholder="https://example.com/logo.png"
          error={errors.logoUrl}
          onChange={(event) => setValues({ ...values, config: { ...values.config, ui: { ...values.config.ui, logoUrl: event.target.value } } })}
        />
        <FormField
          id={id('ui-title')}
          label="Chat header title"
          value={values.config.ui.headerTitle}
          maxLength={80}
          error={errors.headerTitle}
          onChange={(event) => setValues({ ...values, config: { ...values.config, ui: { ...values.config.ui, headerTitle: event.target.value } } })}
        />
        <TextareaField
          id={id('ui-welcome')}
          label="Welcome message"
          value={values.config.ui.welcomeMessage}
          maxLength={500}
          error={errors.welcomeMessage}
          onChange={(event) => setValues({ ...values, config: { ...values.config, ui: { ...values.config.ui, welcomeMessage: event.target.value } } })}
        />
        <TextareaField
          id={id('ui-questions')}
          label="Suggested questions (one per line, max 6)"
          value={values.config.ui.suggestedQuestionsText}
          error={errors.suggestedQuestions}
          onChange={(event) => setValues({ ...values, config: { ...values.config, ui: { ...values.config.ui, suggestedQuestionsText: event.target.value } } })}
        />
        <FormField
          id={id('ui-placeholder')}
          label="Composer placeholder"
          value={values.config.ui.composerPlaceholder}
          maxLength={120}
          error={errors.composerPlaceholder}
          onChange={(event) => setValues({ ...values, config: { ...values.config, ui: { ...values.config.ui, composerPlaceholder: event.target.value } } })}
        />
        <FormField
          id={id('ui-radius')}
          label="Composer border radius (0–32 px)"
          value={values.config.ui.composerBorderRadius}
          error={errors.composerBorderRadius}
          onChange={(event) => setValues({ ...values, config: { ...values.config, ui: { ...values.config.ui, composerBorderRadius: event.target.value } } })}
        />
        <label className="mobile-app-form__check" htmlFor={id('ui-handoff')}>
          <input
            id={id('ui-handoff')}
            type="checkbox"
            checked={values.config.ui.showHandoff}
            onChange={(event) => setValues({ ...values, config: { ...values.config, ui: { ...values.config.ui, showHandoff: event.target.checked } } })}
          />
          <span><strong>Show human handoff button</strong><small>Allow customers to request a human agent from the chat UI.</small></span>
        </label>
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
