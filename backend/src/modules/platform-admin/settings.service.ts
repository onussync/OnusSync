import type { PoolClient } from 'pg';
import { branding } from '../../config/branding.js';
import { env } from '../../config/env.js';
import { postgresPool } from '../../integrations/database/postgres.js';
import { HttpError } from '../../utils/http-error.js';

export const PLATFORM_SETTING_CATEGORIES = [
  'general', 'branding', 'registration', 'tenant-defaults', 'ai-providers',
  'widget', 'email-notifications', 'security', 'api-integrations', 'billing',
] as const;
export type PlatformSettingCategory = (typeof PLATFORM_SETTING_CATEGORIES)[number];
export type SettingValue = string | number | boolean;

type SettingDefinition = {
  key: string;
  label: string;
  description: string;
  valueType: 'string' | 'number' | 'boolean';
  defaultValue: SettingValue;
  editable: boolean;
  readOnlyReason?: string;
};

type CategoryDefinition = { id: PlatformSettingCategory; label: string; description: string; settings: SettingDefinition[] };

const editable = (key: string, label: string, description: string, valueType: SettingDefinition['valueType'], defaultValue: SettingValue): SettingDefinition => ({
  key, label, description, valueType, defaultValue, editable: true,
});
const readOnly = (key: string, label: string, description: string, value: SettingValue, reason: string): SettingDefinition => ({
  key, label, description, valueType: typeof value === 'boolean' ? 'boolean' : typeof value === 'number' ? 'number' : 'string',
  defaultValue: value, editable: false, readOnlyReason: reason,
});

const definitions: CategoryDefinition[] = [
  { id: 'general', label: 'General', description: 'Platform identity and service availability.', settings: [
    editable('platformDisplayName', 'Platform display name', 'Shown in the shared platform branding response.', 'string', branding.productName),
    editable('supportEmail', 'Support email', 'Published as the platform support contact.', 'string', 'onussync@gmail.com'),
    editable('supportWebsiteUrl', 'Support website URL', 'Published as the platform support link.', 'string', ''),
    editable('maintenanceMode', 'Maintenance mode', 'Blocks tenant business API operations while platform admin and authentication routes remain available.', 'boolean', false),
    editable('maintenanceMessage', 'Maintenance announcement', 'Message returned with maintenance responses.', 'string', 'The platform is temporarily undergoing maintenance.'),
    readOnly('platformDescription', 'Platform description', 'Description from centralized build branding.', branding.tagline, 'Build-time branding; changing it requires a deployment.'),
    readOnly('defaultTimezone', 'Default timezone', 'Tenant profiles require their own timezone.', 'UTC', 'No platform-wide tenant default is consumed by onboarding.'),
    readOnly('defaultLanguage', 'Default language', 'Assistant and tenant language are configured per tenant.', '—', 'No platform-wide language default is consumed by onboarding.'),
    readOnly('defaultCurrency', 'Default currency', 'Plans and subscription snapshots store their own currency.', 'USD', 'Billing defaults are not connected to tenant onboarding.'),
  ] },
  { id: 'branding', label: 'Branding', description: 'Platform-wide brand assets; tenant branding remains independent.', settings: [
    readOnly('platformLogoUrl', 'Platform logo URL', 'No platform logo URL is currently configured.', 'Not configured', 'The shared branding contract does not support runtime logo assets.'),
    readOnly('platformFaviconUrl', 'Platform favicon URL', 'No platform favicon URL is currently configured.', 'Not configured', 'Favicon assets are build-time frontend assets.'),
    readOnly('primaryBrandColor', 'Primary brand color', 'Color tokens come from the frontend design system.', 'Build-time', 'No runtime theme token system exists.'),
    readOnly('secondaryBrandColor', 'Secondary brand color', 'Color tokens come from the frontend design system.', 'Build-time', 'No runtime theme token system exists.'),
    readOnly('loginPageBranding', 'Login page branding', 'Platform login uses centralized OnusSync branding.', branding.productName, 'Login branding is compiled into the Super Admin app.'),
    readOnly('emailBrandingName', 'Email branding name', 'Email delivery infrastructure is not configured.', 'Not configured', 'No platform email delivery service exists.'),
  ] },
  { id: 'registration', label: 'Registration', description: 'Business creation and account verification behavior.', settings: [
    editable('businessRegistrationEnabled', 'New business registration', 'Controls creation of new businesses by customers: public self-registration (POST /auth/register) and additional businesses created by signed-in users (POST /businesses). Platform-admin account creation is not affected. Existing memberships and sign-in remain available.', 'boolean', true),
    readOnly('newUserRegistrationEnabled', 'New user registration', 'User accounts are provisioned through existing account flows.', false, 'There is no public self-service user registration endpoint.'),
    readOnly('emailVerificationRequired', 'Email verification requirement', 'Existing account verification rules are not configurable here.', true, 'Verification is enforced by the authentication/account flow.'),
    readOnly('defaultTenantStatus', 'Default tenant status', 'New businesses use the database safe default.', 'active', 'Tenant status defaults are owned by the tenant lifecycle migration.'),
    readOnly('defaultTrialAvailability', 'Default trial availability', 'Automatic free trials for new businesses are managed in Billing.', true, 'See Billing: Automatic free trials. New businesses receive the configured trial when it is enabled and an active trial plan is selected.'),
    readOnly('registrationAnnouncement', 'Registration announcement', 'No registration page announcement is currently supported.', '', 'No public registration page exists.'),
  ] },
  { id: 'tenant-defaults', label: 'Tenant Defaults', description: 'New-tenant defaults are read-only until onboarding consumes them.', settings: [
    readOnly('defaultSubscriptionPlan', 'Default subscription plan', 'Only the automatic free trial assigns a plan to new businesses; it is selected in Billing.', 'Billing: trial plan', 'Managed by the Billing category (autoTrialPlanId).'),
    readOnly('defaultTrialDuration', 'Default trial duration', 'The automatic free trial length for new businesses is configured in Billing.', 'Billing: trial duration', 'Managed by the Billing category (autoTrialDurationDays).'),
    readOnly('defaultAiUsageLimits', 'Default AI usage limits', 'AI limits come from an assigned subscription plan.', 'Plan-defined', 'No separate tenant default is consumed.'),
    readOnly('defaultWidgetLimits', 'Default widget limits', 'Widget quotas come from plan entitlements.', 'Plan-defined', 'No separate tenant default is consumed.'),
    readOnly('defaultStaffLimits', 'Default staff limits', 'Staff quotas come from plan entitlements.', 'Plan-defined', 'No separate tenant default is consumed.'),
    readOnly('defaultStorageLimits', 'Default storage limits', 'Storage quotas come from plan entitlements.', 'Plan-defined', 'No separate tenant default is consumed.'),
    readOnly('defaultTenantStatus', 'Default tenant status', 'Business rows default to active in the database.', 'active', 'Changing this requires onboarding/lifecycle design.'),
  ] },
  { id: 'ai-providers', label: 'AI Providers', description: 'Provider credentials are never exposed; provider selection is environment-managed.', settings: [
    readOnly('defaultAiProvider', 'Default AI provider', 'The AI backend owns provider selection.', 'Environment-managed', 'No safe runtime provider selector is exposed by the AI service.'),
    readOnly('defaultAiModel', 'Default AI model', 'Assistant model settings are stored per assistant version.', 'Assistant-specific', 'Global model changes must not override assistant configuration.'),
    readOnly('aiProviderAvailability', 'AI provider availability', 'AI service endpoint configuration status.', env.aiServiceUrl ? 'Configured' : 'Not configured', 'Controlled by backend environment and AI service health.'),
    readOnly('aiFallbackConfiguration', 'AI fallback configuration', 'Fallback behavior is defined by the AI service.', 'Service-managed', 'No platform runtime fallback editor exists.'),
    readOnly('aiRequestTimeout', 'AI request timeout', 'Timeout is configured by AI_SERVICE_TIMEOUT_MS.', `${env.aiServiceTimeoutMs} ms`, 'Environment-managed; restart required after environment changes.'),
    readOnly('aiResponseLimits', 'AI response limits', 'Limits are enforced by the AI backend and assistant configuration.', 'Service-managed', 'No global runtime limit setting is supported.'),
    readOnly('globalAiAvailability', 'Global AI availability', 'AI calls depend on AI service health and assistant state.', 'Service-managed', 'No global AI kill switch is implemented.'),
  ] },
  { id: 'widget', label: 'Widget', description: 'Global widget and mobile UI defaults.', settings: [
    editable('widgetAvailabilityEnabled', 'Widget availability', 'When disabled, widget endpoints return 503. Existing sessions are unusable during the disable window and remain valid until their normal expiry if re-enabled.', 'boolean', true),
    editable('mobileUiDefaultMode', 'Mobile UI default mode', 'Default integration mode for mobile apps (prebuilt, customizable, headless).', 'string', 'prebuilt'),
    editable('mobileUiDefaultTheme', 'Mobile UI default theme', 'Default color theme for mobile chat UI (light or dark).', 'string', 'light'),
    editable('mobileUiDefaultPrimaryColor', 'Mobile UI default primary color', 'Default 6-digit hex primary color for mobile chat UI.', 'string', '#1A56DB'),
    editable('mobileUiDefaultSecondaryColor', 'Mobile UI default secondary color', 'Default 6-digit hex secondary color for mobile chat UI.', 'string', '#0F766E'),
    editable('mobileUiDefaultLanguage', 'Mobile UI default language', 'Default UI language for mobile chat UI (en or ta).', 'string', 'en'),
    editable('mobileUiDefaultHeaderTitle', 'Mobile UI default header title', 'Default chat header title for mobile apps.', 'string', 'Support Chat'),
    editable('mobileUiDefaultShowHandoff', 'Mobile UI default handoff visibility', 'Default visibility for human handoff controls in mobile apps.', 'boolean', true),
    readOnly('defaultWidgetTheme', 'Default widget theme', 'Theme is stored on each installation/template.', 'Installation-specific', 'Tenant widget configuration is preserved.'),
    readOnly('defaultWelcomeBehavior', 'Default welcome behavior', 'Welcome behavior is configured by assistant and widget templates.', 'Installation-specific', 'No global default consumer exists.'),
    readOnly('defaultSessionLimits', 'Default session limits', 'Visitor session limits use environment variables.', `${env.widgetSessionTtlSeconds}s; ${env.widgetSessionMaxConversations} conversations; ${env.widgetSessionMaxTurns} turns`, 'Environment-managed; restart required after environment changes.'),
    readOnly('allowedDefaultWidgetFeatures', 'Allowed default widget features', 'Feature availability is defined by the widget API.', 'API-defined', 'No runtime feature allowlist exists.'),
  ] },
  { id: 'email-notifications', label: 'Email & Notifications', description: 'Account invitation email delivery is configured through environment-managed provider credentials.', settings: [
    readOnly('emailNotificationAvailability', 'Email notification availability', 'Account invitation email provider configuration status.', env.accountInvitationEmailApiKey && env.accountInvitationEmailFrom ? 'Configured' : 'Not configured', 'Account invitations only; general platform, billing, and security notifications are not delivered.'),
    readOnly('senderDisplayName', 'Invitation sender identity', 'Sender identity used for account invitation emails.', env.accountInvitationEmailFrom || 'Not configured', 'Environment-managed; secret provider credentials are never shown.'),
    readOnly('supportReplyToAddress', 'Support/reply-to address', 'Email reply-to configuration.', 'Not configured', 'No email delivery integration exists.'),
    readOnly('platformNotificationPreferences', 'Platform notifications', 'Notification preferences are not backed by delivery workers.', 'Unavailable', 'No platform notification service exists.'),
    readOnly('securityAlertPreferences', 'Security alerts', 'Security alert preferences are not backed by delivery workers.', 'Unavailable', 'No notification delivery service exists.'),
    readOnly('billingNotificationPreferences', 'Billing notifications', 'Billing is manual and has no delivery integration.', 'Unavailable', 'No payment or email gateway is configured.'),
  ] },
  { id: 'security', label: 'Security', description: 'Security controls remain environment-managed and are shown without secret values.', settings: [
    readOnly('loginRateLimit', 'Login rate limit', 'Redis login limiter values.', `${env.redisRateLimitLoginMax} requests / ${env.redisRateLimitLoginWindowSeconds}s`, 'Environment-managed; restart required.'),
    readOnly('sessionLifetime', 'Session lifetime', 'Platform session lifetime.', `${env.authSessionTtlMs} ms`, 'Environment-managed; restart required.'),
    readOnly('idleTimeout', 'Idle timeout', 'No separate idle-timeout control is configured.', 'Not configured', 'No idle timeout setting exists.'),
    readOnly('passwordPolicy', 'Password policy', 'Account password validation is enforced by auth flows.', 'Authentication-managed', 'No global runtime policy editor exists.'),
    readOnly('csrfProtection', 'CSRF protection', 'Mutation routes require the existing CSRF middleware.', true, 'Code-managed and enabled for protected mutations.'),
    readOnly('secureCookies', 'Secure cookie status', 'Derived from runtime environment.', env.nodeEnv === 'production', 'Environment-managed; do not change through runtime settings.'),
    readOnly('allowedCorsOrigins', 'Allowed CORS origins', 'Origin values are deliberately not returned.', env.corsOrigins.length > 0 ? 'Configured' : 'Not configured', 'Environment-managed; origin values are withheld.'),
  ] },
  { id: 'api-integrations', label: 'API & Integrations', description: 'Status reflects implemented backend routes; unavailable integrations remain read-only.', settings: [
    readOnly('publicApiAvailability', 'Public API availability', 'Versioned API routes are mounted.', true, 'Route availability is deployment-managed.'),
    readOnly('widgetApiAvailability', 'Widget API availability', 'Controlled by the Widget category.', true, 'Use the Widget availability switch.'),
    readOnly('integrationFeatureAvailability', 'Integration features', 'Webhook and MCP routes are enabled only where configured.', env.mcpServerEnabled ? 'MCP enabled; webhooks available' : 'Webhooks available; MCP disabled', 'Integration availability is environment-managed.'),
    readOnly('webhookAvailability', 'Webhook availability', 'Webhook endpoints and delivery workers are implemented.', true, 'No global runtime switch is available.'),
    readOnly('apiRequestLimits', 'API request limits', 'Rate limits are configured by environment.', 'Environment-managed', 'No global runtime request-limit setting exists.'),
    readOnly('publicApiVersion', 'Public API version', 'Mounted versioned route prefix.', 'v1', 'Version is deployment-managed.'),
  ] },
  { id: 'billing', label: 'Billing', description: 'Billing is manual. These controls do not imply payment collection.', settings: [
    editable('subscriptionCreationEnabled', 'Subscription creation', 'Controls whether platform admins may create new tenant subscriptions.', 'boolean', true),
    editable('trialAvailabilityEnabled', 'Trial availability', 'Controls whether platform admins may manually assign a free trial (including trial days on a new subscription). Does not affect automatic trials or existing trials.', 'boolean', true),
    editable('autoTrialEnabled', 'Automatic free trial', 'When enabled, each newly created business receives a free trial of the configured length. Existing businesses and trials are never changed.', 'boolean', true),
    editable('autoTrialDurationDays', 'Automatic trial duration (days)', 'Whole days from 1 to 90 for trials created automatically from now on. Existing trials keep their dates.', 'number', 14),
    editable('autoTrialPlanId', 'Automatic trial plan', 'Plan id (an active subscription plan) given to automatic trials. Without an active plan no automatic trial is created.', 'string', ''),
    readOnly('billingFeatureAvailability', 'Billing feature availability', 'Manual subscription and invoice ledger is implemented.', true, 'Existing billing views remain available; payment collection is not configured.'),
    readOnly('defaultBillingCurrency', 'Default billing currency', 'Each plan and subscription stores an explicit currency.', 'Plan-defined', 'Currency changes will not alter existing price snapshots.'),
    readOnly('invoiceNumbering', 'Invoice numbering', 'Invoices are ledger records; no numbering configuration exists.', 'Unavailable', 'No configurable invoice numbering system exists.'),
    readOnly('paymentGatewayStatus', 'Payment gateway status', 'No payment gateway is configured.', 'Not configured', 'Manual billing only; no live payment collection claim.'),
  ] },
];

const definitionsByCategory = new Map(definitions.map((category) => [category.id, category]));
const RUNTIME_CACHE_TTL_MS = 5_000;
let runtimeValues: Map<string, SettingValue> | null = null;
let runtimeValuesExpiresAt = 0;

export function isPlatformSettingCategory(value: string): value is PlatformSettingCategory {
  return (PLATFORM_SETTING_CATEGORIES as readonly string[]).includes(value);
}

export function getEditablePlatformSetting(category: PlatformSettingCategory, key: string) {
  const definition = definitionsByCategory.get(category)?.settings.find((setting) => setting.key === key);
  return definition?.editable ? definition : undefined;
}

export function invalidatePlatformSettingsCache(): void {
  runtimeValues = null;
  runtimeValuesExpiresAt = 0;
}

async function loadStoredValues(): Promise<Map<string, SettingValue>> {
  const result = await postgresPool.query<{ category: string; setting_key: string; setting_value: SettingValue }>(
    'SELECT category, setting_key, setting_value FROM platform_settings',
  );
  return new Map(result.rows.map((row) => [`${row.category}.${row.setting_key}`, row.setting_value]));
}

async function getRuntimeValues(): Promise<Map<string, SettingValue>> {
  if (runtimeValues && Date.now() < runtimeValuesExpiresAt) return runtimeValues;
  runtimeValues = await loadStoredValues();
  runtimeValuesExpiresAt = Date.now() + RUNTIME_CACHE_TTL_MS;
  return runtimeValues;
}

export async function getRuntimePlatformSetting<T extends SettingValue>(
  category: PlatformSettingCategory,
  key: string,
): Promise<T> {
  const definition = definitionsByCategory.get(category)?.settings.find((item) => item.key === key);
  if (!definition) throw new HttpError(500, 'PLATFORM_SETTING_UNKNOWN', 'Platform setting is not defined.');
  const values = await getRuntimeValues();
  return (values.get(`${category}.${key}`) ?? definition.defaultValue) as T;
}

export async function listPlatformSettings() {
  const storedResult = await postgresPool.query<{
    category: string; setting_key: string; setting_value: SettingValue; updated_at: Date;
    updated_by: string | null; display_name: string | null; email: string | null;
  }>(
    `SELECT s.category, s.setting_key, s.setting_value, s.updated_at, s.updated_by,
            u.display_name, u.email
       FROM platform_settings s LEFT JOIN users u ON u.id = s.updated_by`,
  );
  const stored = new Map(storedResult.rows.map((row) => [`${row.category}.${row.setting_key}`, row]));
  const lastUpdated = await postgresPool.query<{ last_updated: Date | null }>(
    'SELECT MAX(created_at) AS last_updated FROM platform_setting_history',
  );
  const categories = definitions.map((category) => ({
    id: category.id,
    label: category.label,
    description: category.description,
    settings: category.settings.map((setting) => {
      const storedSetting = stored.get(`${category.id}.${setting.key}`);
      return {
        key: setting.key,
        label: setting.label,
        description: setting.description,
        value: storedSetting?.setting_value ?? setting.defaultValue,
        valueType: setting.valueType,
        editable: setting.editable,
        readOnlyReason: setting.readOnlyReason ?? null,
        isConfigured: storedSetting !== undefined || setting.defaultValue !== '' && setting.defaultValue !== 'Not configured',
        updatedAt: storedSetting?.updated_at.toISOString() ?? null,
        updatedBy: storedSetting?.updated_by && storedSetting.display_name && storedSetting.email
          ? { userId: storedSetting.updated_by, displayName: storedSetting.display_name, email: storedSetting.email }
          : null,
      };
    }),
  }));
  const settings = categories.flatMap((category) => category.settings);
  return {
    categories,
    overview: {
      totalCategories: categories.length,
      configuredSettings: settings.filter((setting) => setting.isConfigured).length,
      environmentManagedSettings: settings.filter((setting) => setting.readOnlyReason?.includes('Environment-managed')).length,
      readOnlySettings: settings.filter((setting) => !setting.editable).length,
      requiringAttention: settings.filter((setting) => setting.value === 'Not configured').length,
      lastUpdatedAt: lastUpdated.rows[0]?.last_updated?.toISOString() ?? null,
    },
  };
}

export async function getPlatformSettingsCategory(category: PlatformSettingCategory) {
  const all = await listPlatformSettings();
  const result = all.categories.find((item) => item.id === category);
  if (!result) throw new HttpError(404, 'SETTINGS_CATEGORY_NOT_FOUND', 'Settings category was not found.');
  return result;
}

export async function getPlatformSettingsHistory(category: PlatformSettingCategory, limit = 100) {
  const result = await postgresPool.query<{
    id: string; setting_key: string; previous_value: SettingValue | null; new_value: SettingValue | null;
    changed_by: string; display_name: string; email: string; request_id: string | null; reason: string; created_at: Date;
  }>(
    `SELECT h.id, h.setting_key, h.previous_value, h.new_value, h.changed_by,
            u.display_name, u.email, h.request_id, h.reason, h.created_at
       FROM platform_setting_history h
       JOIN users u ON u.id = h.changed_by
      WHERE h.category = $1
      ORDER BY h.created_at DESC, h.id DESC
      LIMIT $2`,
    [category, limit],
  );
  return result.rows.map((row) => ({
    id: row.id, settingKey: row.setting_key, previousValue: row.previous_value, newValue: row.new_value,
    changedBy: { userId: row.changed_by, displayName: row.display_name, email: row.email },
    requestId: row.request_id, reason: row.reason, createdAt: row.created_at.toISOString(),
  }));
}

type MutationContext = { platformAdminId: string; actorUserId: string; requestId: string | null; reason: string };

async function insertHistoryAndAudit(
  client: PoolClient,
  category: PlatformSettingCategory,
  key: string,
  previousValue: SettingValue | null,
  newValue: SettingValue | null,
  context: MutationContext,
): Promise<void> {
  await client.query(
    `INSERT INTO platform_setting_history (category, setting_key, previous_value, new_value, changed_by, request_id, reason)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7)`,
    [category, key, previousValue === null ? null : JSON.stringify(previousValue), newValue === null ? null : JSON.stringify(newValue), context.actorUserId, context.requestId, context.reason],
  );
  await client.query(
    `INSERT INTO platform_audit_logs (platform_admin_id, actor_user_id, action, target_type, target_id, reason, metadata, request_id)
     VALUES ($1, $2, $3, 'platform_setting', NULL, $4, $5::jsonb, $6)`,
    [context.platformAdminId, context.actorUserId, newValue === null ? 'settings.reset' : 'settings.updated', context.reason,
      JSON.stringify({ category, settingKey: key, previousValue, newValue }), context.requestId],
  );
}

export async function updatePlatformSettingsCategory(
  category: PlatformSettingCategory,
  values: Record<string, SettingValue>,
  context: MutationContext,
) {
  const client = await postgresPool.connect();
  const changes: Array<{ key: string; previousValue: SettingValue | null; newValue: SettingValue }> = [];
  try {
    await client.query('BEGIN');
    for (const [key, newValue] of Object.entries(values)) {
      const setting = getEditablePlatformSetting(category, key);
      if (!setting) throw new HttpError(400, 'UNSUPPORTED_SETTING', `Setting '${key}' is not editable in this category.`);
      const existing = await client.query<{ setting_value: SettingValue }>(
        'SELECT setting_value FROM platform_settings WHERE category = $1 AND setting_key = $2 FOR UPDATE', [category, key],
      );
      const previousValue = existing.rows[0]?.setting_value ?? setting.defaultValue;
      if (Object.is(previousValue, newValue)) continue;
      await client.query(
        `INSERT INTO platform_settings (category, setting_key, setting_value, value_type, updated_by)
         VALUES ($1, $2, $3::jsonb, $4, $5)
         ON CONFLICT (category, setting_key) DO UPDATE
           SET setting_value = EXCLUDED.setting_value, value_type = EXCLUDED.value_type, updated_by = EXCLUDED.updated_by`,
        [category, key, JSON.stringify(newValue), setting.valueType, context.actorUserId],
      );
      await insertHistoryAndAudit(client, category, key, previousValue, newValue, context);
      changes.push({ key, previousValue, newValue });
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  invalidatePlatformSettingsCache();
  return { changes, category: await getPlatformSettingsCategory(category) };
}

export async function resetPlatformSettingsCategory(category: PlatformSettingCategory, context: MutationContext) {
  const client = await postgresPool.connect();
  const changes: Array<{ key: string; previousValue: SettingValue; newValue: SettingValue }> = [];
  try {
    await client.query('BEGIN');
    for (const setting of definitionsByCategory.get(category)!.settings.filter((item) => item.editable)) {
      const result = await client.query<{ setting_value: SettingValue }>(
        'DELETE FROM platform_settings WHERE category = $1 AND setting_key = $2 RETURNING setting_value', [category, setting.key],
      );
      if (!result.rows[0] || Object.is(result.rows[0].setting_value, setting.defaultValue)) continue;
      const previousValue = result.rows[0].setting_value;
      await insertHistoryAndAudit(client, category, setting.key, previousValue, setting.defaultValue, context);
      changes.push({ key: setting.key, previousValue, newValue: setting.defaultValue });
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  invalidatePlatformSettingsCache();
  return { changes, category: await getPlatformSettingsCategory(category) };
}

export const PLATFORM_SETTINGS_CACHE_TTL_MS = RUNTIME_CACHE_TTL_MS;

export async function getMobileUiPlatformDefaults() {
  const [mode, theme, primaryColor, secondaryColor, language, headerTitle, showHandoff] = await Promise.all([
    getRuntimePlatformSetting<string>('widget', 'mobileUiDefaultMode'),
    getRuntimePlatformSetting<string>('widget', 'mobileUiDefaultTheme'),
    getRuntimePlatformSetting<string>('widget', 'mobileUiDefaultPrimaryColor'),
    getRuntimePlatformSetting<string>('widget', 'mobileUiDefaultSecondaryColor'),
    getRuntimePlatformSetting<string>('widget', 'mobileUiDefaultLanguage'),
    getRuntimePlatformSetting<string>('widget', 'mobileUiDefaultHeaderTitle'),
    getRuntimePlatformSetting<boolean>('widget', 'mobileUiDefaultShowHandoff'),
  ]);

  return {
    mode: mode === 'customizable' || mode === 'headless' ? mode : 'prebuilt',
    theme: theme === 'dark' ? 'dark' : 'light',
    primaryColor,
    secondaryColor,
    language: language === 'ta' ? 'ta' : 'en',
    headerTitle,
    showHandoff,
  } as const;
}
