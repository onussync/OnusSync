import { config } from 'dotenv';

// This resolves to backend/.env in both src/config and dist/config.
const result = config({ path: new URL('../../.env', import.meta.url), quiet: true });

if (result.error && result.error.code !== 'ENOENT') {
  throw new Error('Unable to read the backend environment file.');
}

export function validateEnv(values: NodeJS.ProcessEnv) {
  const portValue = values.PORT ?? '3000';
  const port = Number(portValue);

  if (!/^\d+$/.test(portValue) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }

  const host = (values.HOST ?? '127.0.0.1').trim();
  if (!host || /\s/.test(host)) {
    throw new Error('HOST must be a valid non-empty bind address.');
  }

  const nodeEnv = values.NODE_ENV ?? 'development';

  if (nodeEnv !== 'development' && nodeEnv !== 'test' && nodeEnv !== 'production') {
    throw new Error('NODE_ENV must be development, test, or production.');
  }

  const corsOrigins = (values.CORS_ORIGIN ?? 'http://localhost:5173')
    .split(',')
    .map((value) => {
      try {
        const origin = new URL(value.trim());

        if (
          (origin.protocol !== 'http:' && origin.protocol !== 'https:') ||
          origin.username || origin.password || origin.pathname !== '/' ||
          origin.search || origin.hash
        ) {
          throw new Error('Invalid origin.');
        }

        return origin.origin;
      } catch {
        throw new Error('CORS_ORIGIN must contain HTTP(S) origins without credentials, paths, queries, or fragments.');
      }
    });

  let aiServiceUrl: string;

  try {
    const serviceUrl = new URL(values.AI_SERVICE_URL ?? 'http://127.0.0.1:8001');

    if (
      (serviceUrl.protocol !== 'http:' && serviceUrl.protocol !== 'https:') ||
      serviceUrl.username || serviceUrl.password || serviceUrl.pathname !== '/' ||
      serviceUrl.search || serviceUrl.hash
    ) {
      throw new Error('Invalid AI service URL.');
    }

    aiServiceUrl = serviceUrl.origin;
  } catch {
    throw new Error('AI_SERVICE_URL must be an HTTP(S) origin without credentials, paths, queries, or fragments.');
  }

  const aiServiceTimeoutValue = values.AI_SERVICE_TIMEOUT_MS ?? '5000';
  const aiServiceTimeoutMs = Number(aiServiceTimeoutValue);

  if (
    !/^\d+$/.test(aiServiceTimeoutValue) || !Number.isInteger(aiServiceTimeoutMs) ||
    aiServiceTimeoutMs < 1 || aiServiceTimeoutMs > 60_000
  ) {
    throw new Error('AI_SERVICE_TIMEOUT_MS must be an integer between 1 and 60000.');
  }

  const aiInternalAuthSecret = values.AI_INTERNAL_AUTH_SECRET ?? '';

  if (
    aiInternalAuthSecret.length < 32 ||
    aiInternalAuthSecret !== aiInternalAuthSecret.trim()
  ) {
    throw new Error(
      'AI_INTERNAL_AUTH_SECRET must be at least 32 characters without surrounding whitespace.',
    );
  }

  const aiInternalAuthTokenTtlSeconds = boundedInt(
    values,
    'AI_INTERNAL_AUTH_TOKEN_TTL_SECONDS',
    60,
    1,
    300,
  );
  const aiInternalAuthIssuer = nonEmptyBoundedString(
    values,
    'AI_INTERNAL_AUTH_ISSUER',
    'onussync-backend',
    100,
  );
  const aiInternalAuthAudience = nonEmptyBoundedString(
    values,
    'AI_INTERNAL_AUTH_AUDIENCE',
    'onussync-ai-backend',
    100,
  );

  const databaseUrl = values.DATABASE_URL ?? '';

  const accountInvitationEmailApiKey = values.ACCOUNT_INVITATION_EMAIL_API_KEY?.trim() ?? '';
  const accountInvitationEmailFrom = values.ACCOUNT_INVITATION_EMAIL_FROM?.trim() ?? '';
  if (accountInvitationEmailApiKey && !accountInvitationEmailFrom) {
    throw new Error('ACCOUNT_INVITATION_EMAIL_FROM is required when email delivery is configured.');
  }
  const invitationSenderAddress = /<([^<>]+)>/.exec(accountInvitationEmailFrom)?.[1] ?? accountInvitationEmailFrom;
  if (
    accountInvitationEmailFrom.length > 254 || /[\r\n]/.test(accountInvitationEmailFrom) ||
    (accountInvitationEmailFrom !== '' && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(invitationSenderAddress))
  ) {
    throw new Error('ACCOUNT_INVITATION_EMAIL_FROM must be a valid sender address.');
  }
  const accountInvitationBaseUrlValue = values.ACCOUNT_INVITATION_BASE_URL ?? 'http://localhost:5173/login';
  let accountInvitationBaseUrl: string;
  try {
    const url = new URL(accountInvitationBaseUrlValue);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) {
      throw new Error('Invalid URL.');
    }
    accountInvitationBaseUrl = url.toString();
  } catch {
    throw new Error('ACCOUNT_INVITATION_BASE_URL must be a valid HTTP(S) URL without credentials, query, or fragment.');
  }

  try {
    const url = new URL(databaseUrl);

    if (
      (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') ||
      !url.hostname || !url.username || url.pathname.length <= 1 ||
      url.hash || url.port === '0' || databaseUrl !== databaseUrl.trim()
    ) {
      throw new Error('Invalid database URL.');
    }

    // Reject malformed percent escapes before the driver decodes credentials.
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
    decodeURIComponent(url.pathname);
  } catch {
    throw new Error('DATABASE_URL must be a PostgreSQL URL with a host, user, and database.');
  }

  const databaseConnectionTimeoutMs = boundedInt(values, 'DATABASE_CONNECTION_TIMEOUT_MS', 5000, 1, 60_000);
  const databaseIdleTimeoutMs = boundedInt(values, 'DATABASE_IDLE_TIMEOUT_MS', 30_000, 1, 60_000);
  const databaseQueryTimeoutMs = boundedInt(values, 'DATABASE_QUERY_TIMEOUT_MS', 5000, 1, 60_000);
  const authSessionTtlMs = boundedInt(values, 'AUTH_SESSION_TTL_MS', 28_800_000, 1000, 2_592_000_000);
  const authLoginMaxAttempts = boundedInt(values, 'AUTH_LOGIN_MAX_ATTEMPTS', 5, 1, 100);
  const authLoginWindowMs = boundedInt(values, 'AUTH_LOGIN_WINDOW_MS', 900_000, 1000, 86_400_000);
  const authLoginLockoutMs = boundedInt(values, 'AUTH_LOGIN_LOCKOUT_MS', 900_000, 1000, 86_400_000);
  const conversationRetentionDays = boundedInt(values, 'CONVERSATION_RETENTION_DAYS', 90, 1, 3650);
  const documentMaxBytes = boundedInt(values, 'DOCUMENT_MAX_BYTES', 262_144, 1024, 1_048_576);

  const redisEnabled = booleanFlag(values, 'REDIS_ENABLED', false);
  const rawRedisUrl = values.REDIS_URL;
  let redisUrl: string | null = null;
  if (rawRedisUrl !== undefined && rawRedisUrl !== '') {
    redisUrl = validateRedisUrl(rawRedisUrl);
  }
  if (redisEnabled && redisUrl === null) {
    throw new Error('REDIS_URL must be a valid redis:// or rediss:// URL when REDIS_ENABLED is true.');
  }

  const redisConnectTimeoutMs = boundedInt(values, 'REDIS_CONNECT_TIMEOUT_MS', 5000, 1, 60_000);
  const redisCommandTimeoutMs = boundedInt(values, 'REDIS_COMMAND_TIMEOUT_MS', 2000, 1, 60_000);
  const redisKeyPrefix = safePrefixString(values, 'REDIS_KEY_PREFIX', 'onussync', 32);
  const redisExactCacheEnabled = booleanFlag(values, 'REDIS_EXACT_CACHE_ENABLED', true);
  const redisExactCacheTtlSeconds = boundedInt(values, 'REDIS_EXACT_CACHE_TTL_SECONDS', 300, 10, 86_400);
  const redisSingleflightWaitMs = boundedInt(values, 'REDIS_SINGLEFLIGHT_WAIT_MS', 1500, 0, 10_000);
  const redisSingleflightLockTtlSeconds = boundedInt(values, 'REDIS_SINGLEFLIGHT_LOCK_TTL_SECONDS', 15, 2, 60);
  const redisRateLimitEnabled = booleanFlag(values, 'REDIS_RATE_LIMIT_ENABLED', true);
  const redisRateLimitFailClosed = booleanFlag(values, 'REDIS_RATE_LIMIT_FAIL_CLOSED', true);
  const redisRateLimitLoginMax = boundedInt(values, 'REDIS_RATE_LIMIT_LOGIN_MAX', 20, 1, 1000);
  const redisRateLimitLoginWindowSeconds = boundedInt(values, 'REDIS_RATE_LIMIT_LOGIN_WINDOW_SECONDS', 60, 1, 3600);
  const redisRateLimitAiMax = boundedInt(values, 'REDIS_RATE_LIMIT_AI_MAX', 30, 1, 1000);
  const redisRateLimitAiWindowSeconds = boundedInt(values, 'REDIS_RATE_LIMIT_AI_WINDOW_SECONDS', 60, 1, 3600);
  // Step 12.01: public widget visitor sessions (lifetime and durable PostgreSQL quotas).
  const widgetSessionTtlSeconds = boundedInt(values, 'WIDGET_SESSION_TTL_SECONDS', 1800, 60, 86_400);
  const widgetSessionsPerInstallationPerHour = boundedInt(
    values, 'WIDGET_SESSIONS_PER_INSTALLATION_PER_HOUR', 300, 1, 100_000,
  );
  const widgetSessionMaxConversations = boundedInt(values, 'WIDGET_SESSION_MAX_CONVERSATIONS', 3, 1, 50);
  const widgetSessionMaxTurns = boundedInt(values, 'WIDGET_SESSION_MAX_TURNS', 30, 1, 500);
  // Step 09.03: internal MCP server for the AI worker (opt-in; direct tool transport stays default).
  const mcpServerEnabled = booleanFlag(values, 'MCP_SERVER_ENABLED', false);

  // Step 09.04: outbound webhooks. The delivery worker is opt-in.
  const webhookWorkerEnabled = booleanFlag(values, 'WEBHOOK_WORKER_ENABLED', false);
  const webhookSecretEncryptionKey = optionalAes256Key(values, 'WEBHOOK_SECRET_ENCRYPTION_KEY');
  const webhookSecretEncryptionKeyVersion = boundedInt(values, 'WEBHOOK_SECRET_ENCRYPTION_KEY_VERSION', 1, 1, 1000);
  const webhookDeliveryTimeoutMs = boundedInt(values, 'WEBHOOK_DELIVERY_TIMEOUT_MS', 5000, 100, 15_000);
  const webhookMaxAttempts = boundedInt(values, 'WEBHOOK_MAX_ATTEMPTS', 6, 1, 20);
  const webhookRetryBaseSeconds = boundedInt(values, 'WEBHOOK_RETRY_BASE_SECONDS', 30, 1, 3600);
  const webhookRetryMaxSeconds = boundedInt(values, 'WEBHOOK_RETRY_MAX_SECONDS', 3600, 1, 86_400);
  const webhookLeaseSeconds = boundedInt(values, 'WEBHOOK_LEASE_SECONDS', 60, 10, 600);
  const webhookWorkerPollIntervalMs = boundedInt(values, 'WEBHOOK_WORKER_POLL_INTERVAL_MS', 5000, 250, 60_000);
  const webhookWorkerBatchSize = boundedInt(values, 'WEBHOOK_WORKER_BATCH_SIZE', 10, 1, 50);
  const webhookAllowLoopbackTargets = booleanFlag(values, 'WEBHOOK_ALLOW_LOOPBACK_TARGETS', false);
  const webhookSecretRotationGraceSeconds = boundedInt(
    values, 'WEBHOOK_SECRET_ROTATION_GRACE_SECONDS', 86_400, 0, 604_800,
  );
  if (webhookWorkerEnabled && webhookSecretEncryptionKey === null) {
    throw new Error('WEBHOOK_SECRET_ENCRYPTION_KEY is required when WEBHOOK_WORKER_ENABLED is true.');
  }
  if (webhookAllowLoopbackTargets && nodeEnv === 'production') {
    throw new Error('WEBHOOK_ALLOW_LOOPBACK_TARGETS must be false in production.');
  }
  if (webhookRetryMaxSeconds < webhookRetryBaseSeconds) {
    throw new Error('WEBHOOK_RETRY_MAX_SECONDS must be greater than or equal to WEBHOOK_RETRY_BASE_SECONDS.');
  }
  if (webhookLeaseSeconds * 1000 < webhookDeliveryTimeoutMs + 5000) {
    throw new Error('WEBHOOK_LEASE_SECONDS must exceed WEBHOOK_DELIVERY_TIMEOUT_MS by at least 5 seconds.');
  }

  // Step 13.01: automated retention & cross-store cleanup worker (opt-in).
  const retentionWorkerEnabled = booleanFlag(values, 'RETENTION_WORKER_ENABLED', false);
  const retentionWorkerPollIntervalMs = boundedInt(
    values,
    'RETENTION_WORKER_POLL_INTERVAL_MS',
    60_000,
    1_000,
    3_600_000,
  );

  // Mobile 12: number of reverse-proxy hops in front of the app (Render = 1). Every per-IP rate
  // limiter keys on req.ip, which behind a proxy is the proxy's address unless Express is told how
  // many hops to trust. 0 (default) trusts none, so X-Forwarded-For can never be spoofed.
  const trustProxyHops = boundedInt(values, 'TRUST_PROXY_HOPS', 0, 0, 5);

  // Mobile 02: opt-in runtime RLS pilot. When true, selected read paths run through
  // runWithTenantRls (SET LOCAL ROLE onussync_tenant_app + app.current_business_id). Requires the
  // connecting database user to be allowed to SET ROLE onussync_tenant_app.
  const tenantRlsRuntimeEnabled = booleanFlag(values, 'TENANT_RLS_RUNTIME_ENABLED', false);

  // Mobile 05: Android installation registration. Attestation modes: "enforce" always requires a
  // valid Play Integrity verdict; "app_config" requires it when the app's requireDeviceIntegrity is
  // set; "disabled" skips it (development only). Production is always "enforce" and may not relax it.
  const mobileAttestationModeValue = values.MOBILE_ATTESTATION_MODE ?? (nodeEnv === 'production' ? 'enforce' : 'app_config');
  if (mobileAttestationModeValue !== 'enforce' && mobileAttestationModeValue !== 'app_config' && mobileAttestationModeValue !== 'disabled') {
    throw new Error('MOBILE_ATTESTATION_MODE must be enforce, app_config, or disabled.');
  }
  const mobileAttestationMode: 'enforce' | 'app_config' | 'disabled' = mobileAttestationModeValue;
  const mobileChallengeTtlSeconds = boundedInt(values, 'MOBILE_CHALLENGE_TTL_SECONDS', 300, 30, 900);
  const mobileIntegrityTokenMaxAgeSeconds = boundedInt(values, 'MOBILE_INTEGRITY_TOKEN_MAX_AGE_SECONDS', 600, 30, 3600);
  const mobileChallengesPerAppPerHour = boundedInt(values, 'MOBILE_CHALLENGES_PER_APP_PER_HOUR', 600, 1, 100_000);
  const mobileRateLimitIpMax = boundedInt(values, 'MOBILE_RATE_LIMIT_IP_MAX', 20, 1, 1000);
  const mobileRateLimitAppMax = boundedInt(values, 'MOBILE_RATE_LIMIT_APP_MAX', 120, 1, 10_000);
  const mobileRateLimitWindowSeconds = boundedInt(values, 'MOBILE_RATE_LIMIT_WINDOW_SECONDS', 60, 1, 3600);
  // Mobile 06: device sessions. Access tokens are short-lived; the refresh token's lifetime is an
  // absolute cap per session family (rotation never extends it), after which the device signs a
  // fresh challenge with its key.
  const mobileAccessTokenTtlSeconds = boundedInt(values, 'MOBILE_ACCESS_TOKEN_TTL_SECONDS', 900, 60, 3600);
  const mobileRefreshTokenTtlSeconds = boundedInt(values, 'MOBILE_REFRESH_TOKEN_TTL_SECONDS', 2_592_000, 3600, 7_776_000);
  const mobileAuthChallengesPerDevicePerHour = boundedInt(values, 'MOBILE_AUTH_CHALLENGES_PER_DEVICE_PER_HOUR', 60, 1, 10_000);
  const mobileAuthChallengesPerAppPerHour = boundedInt(values, 'MOBILE_AUTH_CHALLENGES_PER_APP_PER_HOUR', 6000, 1, 1_000_000);
  // Mobile 07: conversation APIs. Rate limits are per verified end user (Redis, when enabled);
  // the two caps are durable, database-enforced limits per end user / per conversation.
  const mobileMessageRateLimitMax = boundedInt(values, 'MOBILE_MESSAGE_RATE_LIMIT_MAX', 10, 1, 1000);
  const mobileApiRateLimitMax = boundedInt(values, 'MOBILE_API_RATE_LIMIT_MAX', 120, 1, 10_000);
  const mobileMaxConversationsPerUser = boundedInt(values, 'MOBILE_MAX_CONVERSATIONS_PER_USER', 100, 1, 10_000);
  const mobileMaxMessagesPerConversation = boundedInt(values, 'MOBILE_MAX_MESSAGES_PER_CONVERSATION', 400, 2, 100_000);
  // Mobile 09: server-side AI price book, in micro-USD per one million tokens (0 = not configured,
  // in which case cost is reported as unavailable rather than guessed). Never taken from clients.
  const aiInputCostMicrosPerMillionTokens = boundedInt(values, 'AI_INPUT_COST_MICROS_PER_MILLION_TOKENS', 0, 0, 1_000_000_000);
  const aiOutputCostMicrosPerMillionTokens = boundedInt(values, 'AI_OUTPUT_COST_MICROS_PER_MILLION_TOKENS', 0, 0, 1_000_000_000);
  // Server-only Google service account (JSON) used to call playintegrity.googleapis.com. A secret:
  // it is never logged, returned, or sent to a client.
  const mobilePlayIntegrityServiceAccountJson = optionalServiceAccountJson(values, 'MOBILE_PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON');
  // Mobile 11: FCM push. The worker is off by default; FCM credentials are server-only secrets
  // (a Firebase service account with the Cloud Messaging send permission), never sent to clients.
  const mobilePushWorkerEnabled = booleanFlag(values, 'MOBILE_PUSH_WORKER_ENABLED', false);
  const mobileFcmProjectId = values.MOBILE_FCM_PROJECT_ID?.trim() || null;
  if (mobileFcmProjectId !== null && !/^[a-z][a-z0-9-]{4,29}$/.test(mobileFcmProjectId)) {
    throw new Error('MOBILE_FCM_PROJECT_ID must be a Firebase project ID.');
  }
  const mobileFcmServiceAccountJson = optionalServiceAccountJson(values, 'MOBILE_FCM_SERVICE_ACCOUNT_JSON');
  const mobilePushMaxAttempts = boundedInt(values, 'MOBILE_PUSH_MAX_ATTEMPTS', 5, 1, 10);
  const mobilePushRetryBaseSeconds = boundedInt(values, 'MOBILE_PUSH_RETRY_BASE_SECONDS', 30, 1, 3600);
  const mobilePushLeaseSeconds = boundedInt(values, 'MOBILE_PUSH_LEASE_SECONDS', 60, 10, 600);
  const mobilePushPollIntervalMs = boundedInt(values, 'MOBILE_PUSH_POLL_INTERVAL_MS', 5000, 100, 60_000);
  const mobilePushBatchSize = boundedInt(values, 'MOBILE_PUSH_BATCH_SIZE', 20, 1, 200);
  const mobilePushRateLimitMax = boundedInt(values, 'MOBILE_PUSH_RATE_LIMIT_MAX', 30, 1, 1000);

  return {
    port, host, nodeEnv, corsOrigins, aiServiceUrl, aiServiceTimeoutMs,
    aiInternalAuthSecret, aiInternalAuthTokenTtlSeconds, aiInternalAuthIssuer, aiInternalAuthAudience,
    databaseUrl, databaseConnectionTimeoutMs, databaseIdleTimeoutMs, databaseQueryTimeoutMs,
    authSessionTtlMs, authLoginMaxAttempts, authLoginWindowMs, authLoginLockoutMs,
    conversationRetentionDays, documentMaxBytes,
    redisEnabled, redisUrl, redisConnectTimeoutMs, redisCommandTimeoutMs, redisKeyPrefix,
    redisExactCacheEnabled, redisExactCacheTtlSeconds, redisSingleflightWaitMs, redisSingleflightLockTtlSeconds,
    redisRateLimitEnabled, redisRateLimitFailClosed,
    redisRateLimitLoginMax, redisRateLimitLoginWindowSeconds,
    redisRateLimitAiMax, redisRateLimitAiWindowSeconds,
    widgetSessionTtlSeconds, widgetSessionsPerInstallationPerHour,
    widgetSessionMaxConversations, widgetSessionMaxTurns,
    mcpServerEnabled,
    webhookWorkerEnabled, webhookSecretEncryptionKey, webhookSecretEncryptionKeyVersion,
    webhookDeliveryTimeoutMs, webhookMaxAttempts, webhookRetryBaseSeconds, webhookRetryMaxSeconds,
    webhookLeaseSeconds, webhookWorkerPollIntervalMs, webhookWorkerBatchSize,
    webhookAllowLoopbackTargets, webhookSecretRotationGraceSeconds,
    retentionWorkerEnabled, retentionWorkerPollIntervalMs,
    tenantRlsRuntimeEnabled,
    trustProxyHops,
    mobileAttestationMode, mobileChallengeTtlSeconds, mobileIntegrityTokenMaxAgeSeconds,
    mobileChallengesPerAppPerHour, mobileRateLimitIpMax, mobileRateLimitAppMax, mobileRateLimitWindowSeconds,
    mobilePlayIntegrityServiceAccountJson,
    mobilePushWorkerEnabled, mobileFcmProjectId, mobileFcmServiceAccountJson,
    mobilePushMaxAttempts, mobilePushRetryBaseSeconds, mobilePushLeaseSeconds,
    mobilePushPollIntervalMs, mobilePushBatchSize, mobilePushRateLimitMax,
    mobileAccessTokenTtlSeconds, mobileRefreshTokenTtlSeconds,
    mobileAuthChallengesPerDevicePerHour, mobileAuthChallengesPerAppPerHour,
    mobileMessageRateLimitMax, mobileApiRateLimitMax, mobileMaxConversationsPerUser, mobileMaxMessagesPerConversation,
    aiInputCostMicrosPerMillionTokens, aiOutputCostMicrosPerMillionTokens,
    accountInvitationEmailApiKey, accountInvitationEmailFrom, accountInvitationBaseUrl,
  } as const;
}

function booleanFlag(
  values: NodeJS.ProcessEnv,
  name: string,
  defaultValue: boolean,
): boolean {
  const value = values[name];
  if (value === undefined) {
    return defaultValue;
  }
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  throw new Error(`${name} must be true or false.`);
}

function optionalServiceAccountJson(
  values: NodeJS.ProcessEnv,
  name: string,
): { clientEmail: string; privateKey: string } | null {
  const value = values[name];
  if (value === undefined || value === '') {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    const record = parsed as { client_email?: unknown; private_key?: unknown };
    if (
      typeof record.client_email !== 'string' || !record.client_email.includes('@') ||
      typeof record.private_key !== 'string' || !record.private_key.includes('PRIVATE KEY')
    ) {
      throw new Error('Invalid service account.');
    }
    return { clientEmail: record.client_email, privateKey: record.private_key };
  } catch {
    // Never echo the value: it contains a private key.
    throw new Error(`${name} must be a Google service account JSON object with client_email and private_key.`);
  }
}

function optionalAes256Key(values: NodeJS.ProcessEnv, name: string): Buffer | null {
  const value = values[name];
  if (value === undefined || value === '') {
    return null;
  }
  const key = /^[A-Za-z0-9+/]+={0,2}$/.test(value) ? Buffer.from(value, 'base64') : Buffer.alloc(0);
  if (key.length !== 32) {
    throw new Error(`${name} must be a base64-encoded 32-byte key.`);
  }
  return key;
}

function safePrefixString(
  values: NodeJS.ProcessEnv,
  name: string,
  defaultValue: string,
  maxLength: number,
): string {
  const value = values[name] ?? defaultValue;
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length > maxLength) {
    throw new Error(`${name} must be 1 to ${maxLength} alphanumeric, underscore, or hyphen characters.`);
  }
  return value;
}

function validateRedisUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    if (
      (url.protocol !== 'redis:' && url.protocol !== 'rediss:') ||
      !url.hostname ||
      url.search ||
      url.hash ||
      url.port === '0' ||
      rawUrl !== rawUrl.trim()
    ) {
      throw new Error('Invalid Redis URL.');
    }
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
    decodeURIComponent(url.pathname);
    return rawUrl;
  } catch {
    throw new Error('REDIS_URL must be a valid redis:// or rediss:// URL with a host.');
  }
}

function nonEmptyBoundedString(
  values: NodeJS.ProcessEnv,
  name: string,
  defaultValue: string,
  maxLength: number,
): string {
  const value = values[name] ?? defaultValue;

  if (value.length < 1 || value.length > maxLength || value !== value.trim()) {
    throw new Error(`${name} must be between 1 and ${maxLength} characters without surrounding whitespace.`);
  }

  return value;
}

function boundedInt(
  values: NodeJS.ProcessEnv,
  name: string,
  defaultValue: number,
  min: number,
  max: number,
): number {
  const value = values[name] ?? String(defaultValue);
  const parsed = Number(value);

  if (!/^\d+$/.test(value) || !Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }

  return parsed;
}

export const env = validateEnv(process.env);
