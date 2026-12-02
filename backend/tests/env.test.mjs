import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'dotenv';

// Keep module loading independent of any developer-specific .env values.
const aiInternalAuthSecret = 'test-internal-auth-secret-at-least-32-characters';
process.env.PORT = '3000';
process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';
process.env.AI_SERVICE_URL = 'http://127.0.0.1:8001';
process.env.AI_SERVICE_TIMEOUT_MS = '5000';
process.env.AI_INTERNAL_AUTH_SECRET = aiInternalAuthSecret;
const databaseUrl = 'postgresql://test:example-password@127.0.0.1:9/never_used';
process.env.DATABASE_URL = databaseUrl;
process.env.DATABASE_CONNECTION_TIMEOUT_MS = '5000';
process.env.DATABASE_IDLE_TIMEOUT_MS = '30000';
process.env.DATABASE_QUERY_TIMEOUT_MS = '5000';
const { validateEnv: validateEnvironment } = await import('../dist/config/env.js');
const validateEnv = (values) =>
  validateEnvironment({
    DATABASE_URL: databaseUrl,
    AI_INTERNAL_AUTH_SECRET: aiInternalAuthSecret,
    ...values,
  });

const webhookDefaults = {
  webhookWorkerEnabled: false, webhookSecretEncryptionKey: null, webhookSecretEncryptionKeyVersion: 1,
  webhookDeliveryTimeoutMs: 5000, webhookMaxAttempts: 6, webhookRetryBaseSeconds: 30,
  webhookRetryMaxSeconds: 3600, webhookLeaseSeconds: 60, webhookWorkerPollIntervalMs: 5000,
  webhookWorkerBatchSize: 10, webhookAllowLoopbackTargets: false, webhookSecretRotationGraceSeconds: 86_400,
  retentionWorkerEnabled: false, retentionWorkerPollIntervalMs: 60_000,
  tenantRlsRuntimeEnabled: false,
  trustProxyHops: 0,
  mobileAttestationMode: 'app_config', mobileChallengeTtlSeconds: 300, mobileIntegrityTokenMaxAgeSeconds: 600,
  mobileChallengesPerAppPerHour: 600, mobileRateLimitIpMax: 20, mobileRateLimitAppMax: 120,
  mobileRateLimitWindowSeconds: 60, mobilePlayIntegrityServiceAccountJson: null,
  mobilePushWorkerEnabled: false, mobileFcmProjectId: null, mobileFcmServiceAccountJson: null,
  mobilePushMaxAttempts: 5, mobilePushRetryBaseSeconds: 30, mobilePushLeaseSeconds: 60,
  mobilePushPollIntervalMs: 5000, mobilePushBatchSize: 20, mobilePushRateLimitMax: 30,
  mobileAccessTokenTtlSeconds: 900, mobileRefreshTokenTtlSeconds: 2_592_000,
  mobileAuthChallengesPerDevicePerHour: 60, mobileAuthChallengesPerAppPerHour: 6000,
  mobileMessageRateLimitMax: 10, mobileApiRateLimitMax: 120,
  mobileMaxConversationsPerUser: 100, mobileMaxMessagesPerConversation: 400,
  accountInvitationEmailApiKey: '', accountInvitationEmailFrom: '',
  accountInvitationBaseUrl: 'http://localhost:5173/login',
};

test('unspecified optional settings receive safe development defaults', () => {
  assert.deepEqual(validateEnv({}), {
    port: 3000, host: '127.0.0.1', nodeEnv: 'development', corsOrigins: ['http://localhost:5173'],
    aiServiceUrl: 'http://127.0.0.1:8001', aiServiceTimeoutMs: 5000,
    aiInternalAuthSecret, aiInternalAuthTokenTtlSeconds: 60,
    aiInternalAuthIssuer: 'onussync-backend', aiInternalAuthAudience: 'onussync-ai-backend',
    aiInputCostMicrosPerMillionTokens: 0, aiOutputCostMicrosPerMillionTokens: 0,
    databaseUrl, databaseConnectionTimeoutMs: 5000, databaseIdleTimeoutMs: 30000,
    databaseQueryTimeoutMs: 5000, authSessionTtlMs: 28_800_000,
    authLoginMaxAttempts: 5, authLoginWindowMs: 900_000, authLoginLockoutMs: 900_000,
    conversationRetentionDays: 90, documentMaxBytes: 262_144,
    redisEnabled: false, redisUrl: null, redisConnectTimeoutMs: 5000,
    redisCommandTimeoutMs: 2000, redisKeyPrefix: 'onussync',
    redisExactCacheEnabled: true, redisExactCacheTtlSeconds: 300,
    redisSingleflightWaitMs: 1500, redisSingleflightLockTtlSeconds: 15,
    redisRateLimitEnabled: true, redisRateLimitFailClosed: true,
    redisRateLimitLoginMax: 20, redisRateLimitLoginWindowSeconds: 60,
    redisRateLimitAiMax: 30, redisRateLimitAiWindowSeconds: 60,
    widgetSessionTtlSeconds: 1800, widgetSessionsPerInstallationPerHour: 300,
    widgetSessionMaxConversations: 3, widgetSessionMaxTurns: 30,
    mcpServerEnabled: false,
    ...webhookDefaults,
  });
});

test('valid environment values and multiple origins are parsed', () => {
  const overrideSecret = 'override-internal-auth-secret-32-chars-minimum';
  const result = validateEnv({
    PORT: '4100', HOST: '0.0.0.0', NODE_ENV: 'production',
    CORS_ORIGIN: 'https://dashboard.example.com/, http://localhost:5173',
    AI_SERVICE_URL: 'https://ai.example.com:8443/', AI_SERVICE_TIMEOUT_MS: '2500',
    AI_INTERNAL_AUTH_SECRET: overrideSecret,
    AI_INTERNAL_AUTH_TOKEN_TTL_SECONDS: '120',
    AI_INTERNAL_AUTH_ISSUER: 'custom-backend',
    AI_INTERNAL_AUTH_AUDIENCE: 'custom-ai-backend',
    AUTH_SESSION_TTL_MS: '60000', AUTH_LOGIN_MAX_ATTEMPTS: '8',
    AUTH_LOGIN_WINDOW_MS: '120000', AUTH_LOGIN_LOCKOUT_MS: '300000',
    CONVERSATION_RETENTION_DAYS: '180', DOCUMENT_MAX_BYTES: '524288',
  });
  assert.deepEqual(result, {
    port: 4100, host: '0.0.0.0', nodeEnv: 'production',
    corsOrigins: ['https://dashboard.example.com', 'http://localhost:5173'],
    aiServiceUrl: 'https://ai.example.com:8443', aiServiceTimeoutMs: 2500,
    aiInternalAuthSecret: overrideSecret, aiInternalAuthTokenTtlSeconds: 120,
    aiInternalAuthIssuer: 'custom-backend', aiInternalAuthAudience: 'custom-ai-backend',
    aiInputCostMicrosPerMillionTokens: 0, aiOutputCostMicrosPerMillionTokens: 0,
    databaseUrl, databaseConnectionTimeoutMs: 5000, databaseIdleTimeoutMs: 30000,
    databaseQueryTimeoutMs: 5000, authSessionTtlMs: 60_000,
    authLoginMaxAttempts: 8, authLoginWindowMs: 120_000, authLoginLockoutMs: 300_000,
    conversationRetentionDays: 180, documentMaxBytes: 524_288,
    redisEnabled: false, redisUrl: null, redisConnectTimeoutMs: 5000,
    redisCommandTimeoutMs: 2000, redisKeyPrefix: 'onussync',
    redisExactCacheEnabled: true, redisExactCacheTtlSeconds: 300,
    redisSingleflightWaitMs: 1500, redisSingleflightLockTtlSeconds: 15,
    redisRateLimitEnabled: true, redisRateLimitFailClosed: true,
    redisRateLimitLoginMax: 20, redisRateLimitLoginWindowSeconds: 60,
    redisRateLimitAiMax: 30, redisRateLimitAiWindowSeconds: 60,
    widgetSessionTtlSeconds: 1800, widgetSessionsPerInstallationPerHour: 300,
    widgetSessionMaxConversations: 3, widgetSessionMaxTurns: 30,
    mcpServerEnabled: false,
    ...webhookDefaults,
    mobileAttestationMode: 'enforce',
  });
});

test('invalid ports and runtime modes fail validation', () => {
  for (const PORT of ['', '0', '-1', '65536', '3.5', '3000abc', '1e3', '   ']) {
    assert.throws(() => validateEnv({ PORT }), /PORT must be an integer between 1 and 65535/);
  }
  assert.throws(() => validateEnv({ NODE_ENV: 'staging' }), /NODE_ENV must be development, test, or production/);
});

test('invitation delivery configuration validates sender, API-key pairing, and safe dashboard URLs', () => {
  const configured = validateEnv({
    ACCOUNT_INVITATION_EMAIL_API_KEY: 'provider-key',
    ACCOUNT_INVITATION_EMAIL_FROM: 'OnusSync <invite@example.test>',
    ACCOUNT_INVITATION_BASE_URL: 'https://dashboard.example.test/login',
  });
  assert.equal(configured.accountInvitationEmailApiKey, 'provider-key');
  assert.equal(configured.accountInvitationEmailFrom, 'OnusSync <invite@example.test>');
  assert.equal(configured.accountInvitationBaseUrl, 'https://dashboard.example.test/login');
  assert.throws(() => validateEnv({ ACCOUNT_INVITATION_EMAIL_API_KEY: 'provider-key' }), /EMAIL_FROM is required/);
  assert.throws(() => validateEnv({ ACCOUNT_INVITATION_EMAIL_FROM: 'invite@example.test\r\nBcc: attacker@example.test' }), /valid sender address/);
  for (const ACCOUNT_INVITATION_BASE_URL of [
    'javascript:alert(1)', 'https://user:pass@example.test/login',
    'https://example.test/login?token=leak', 'https://example.test/login#token=leak',
  ]) {
    assert.throws(() => validateEnv({ ACCOUNT_INVITATION_BASE_URL }), /valid HTTP\(S\) URL/);
  }
});

test('wildcards, opaque origins, credentials, and URL paths cannot enter the allowlist', () => {
  for (const CORS_ORIGIN of [
    '', '*', 'null', 'not-a-url', 'ftp://example.com', 'https://user:password@example.com',
    'https://example.com/path', 'https://example.com?token=value', 'https://example.com#fragment',
    'https://example.com,',
  ]) {
    assert.throws(() => validateEnv({ CORS_ORIGIN }), /CORS_ORIGIN must contain HTTP\(S\) origins/);
  }
});

test('the trackable example contains valid non-secret configuration', () => {
  const example = parse(readFileSync(new URL('../.env.example', import.meta.url)));
  assert.deepEqual(Object.keys(example).sort(), [
    'ACCOUNT_INVITATION_BASE_URL', 'ACCOUNT_INVITATION_EMAIL_API_KEY', 'ACCOUNT_INVITATION_EMAIL_FROM',
    'AI_INPUT_COST_MICROS_PER_MILLION_TOKENS', 'AI_INTERNAL_AUTH_AUDIENCE', 'AI_INTERNAL_AUTH_ISSUER', 'AI_INTERNAL_AUTH_SECRET',
    'AI_INTERNAL_AUTH_TOKEN_TTL_SECONDS', 'AI_OUTPUT_COST_MICROS_PER_MILLION_TOKENS', 'AI_SERVICE_TIMEOUT_MS', 'AI_SERVICE_URL',
    'AUTH_LOGIN_LOCKOUT_MS', 'AUTH_LOGIN_MAX_ATTEMPTS', 'AUTH_LOGIN_WINDOW_MS', 'AUTH_SESSION_TTL_MS',
    'CONVERSATION_RETENTION_DAYS', 'CORS_ORIGIN', 'DATABASE_CONNECTION_TIMEOUT_MS', 'DATABASE_IDLE_TIMEOUT_MS',
    'DATABASE_QUERY_TIMEOUT_MS', 'DATABASE_URL', 'DOCUMENT_MAX_BYTES', 'MCP_SERVER_ENABLED',
    'MOBILE_ACCESS_TOKEN_TTL_SECONDS', 'MOBILE_API_RATE_LIMIT_MAX', 'MOBILE_ATTESTATION_MODE',
    'MOBILE_FCM_PROJECT_ID', 'MOBILE_FCM_SERVICE_ACCOUNT_JSON',
    'MOBILE_MESSAGE_RATE_LIMIT_MAX', 'MOBILE_PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON',
    'MOBILE_PUSH_BATCH_SIZE', 'MOBILE_PUSH_LEASE_SECONDS', 'MOBILE_PUSH_MAX_ATTEMPTS', 'MOBILE_PUSH_POLL_INTERVAL_MS',
    'MOBILE_PUSH_RATE_LIMIT_MAX', 'MOBILE_PUSH_RETRY_BASE_SECONDS', 'MOBILE_PUSH_WORKER_ENABLED',
    'MOBILE_RATE_LIMIT_APP_MAX', 'MOBILE_RATE_LIMIT_IP_MAX', 'MOBILE_REFRESH_TOKEN_TTL_SECONDS',
    'NODE_ENV', 'PORT',
    'REDIS_COMMAND_TIMEOUT_MS', 'REDIS_CONNECT_TIMEOUT_MS', 'REDIS_ENABLED',
    'REDIS_EXACT_CACHE_ENABLED', 'REDIS_EXACT_CACHE_TTL_SECONDS', 'REDIS_KEY_PREFIX',
    'REDIS_RATE_LIMIT_AI_MAX', 'REDIS_RATE_LIMIT_AI_WINDOW_SECONDS',
    'REDIS_RATE_LIMIT_ENABLED', 'REDIS_RATE_LIMIT_FAIL_CLOSED',
    'REDIS_RATE_LIMIT_LOGIN_MAX', 'REDIS_RATE_LIMIT_LOGIN_WINDOW_SECONDS',
    'REDIS_SINGLEFLIGHT_LOCK_TTL_SECONDS', 'REDIS_SINGLEFLIGHT_WAIT_MS', 'REDIS_URL',
    'TENANT_RLS_RUNTIME_ENABLED', 'TRUST_PROXY_HOPS',
    'WEBHOOK_ALLOW_LOOPBACK_TARGETS', 'WEBHOOK_DELIVERY_TIMEOUT_MS', 'WEBHOOK_LEASE_SECONDS',
    'WEBHOOK_MAX_ATTEMPTS', 'WEBHOOK_RETRY_BASE_SECONDS', 'WEBHOOK_RETRY_MAX_SECONDS',
    'WEBHOOK_SECRET_ENCRYPTION_KEY', 'WEBHOOK_SECRET_ENCRYPTION_KEY_VERSION',
    'WEBHOOK_SECRET_ROTATION_GRACE_SECONDS', 'WEBHOOK_WORKER_BATCH_SIZE',
    'WEBHOOK_WORKER_ENABLED', 'WEBHOOK_WORKER_POLL_INTERVAL_MS',
    'WIDGET_SESSIONS_PER_INSTALLATION_PER_HOUR', 'WIDGET_SESSION_MAX_CONVERSATIONS',
    'WIDGET_SESSION_MAX_TURNS', 'WIDGET_SESSION_TTL_SECONDS',
  ]);
  assert.equal(validateEnvironment(example).port, 3000);
});

test('database URLs are required and invalid values never appear in validation errors', () => {
  assert.throws(
    () => validateEnvironment({ AI_INTERNAL_AUTH_SECRET: aiInternalAuthSecret }),
    /DATABASE_URL must be a PostgreSQL URL/,
  );

  for (const DATABASE_URL of [
    '', 'private-value', 'https://user:private-value@example.com/db',
    'postgresql://user:private-value@/db', 'postgresql://example.com/db',
    'postgresql://user:private-value@example.com', 'postgresql://user:private-value@example.com/',
    'postgresql://user:private-value@example.com:0/db',
    'postgresql://user:private-value@example.com:65536/db',
    'postgresql://user:private-value@example.com/db#fragment',
    'postgresql://user:private-value%ZZ@example.com/db',
    ' postgresql://user:private-value@example.com/db ',
  ]) {
    assert.throws(() => validateEnv({ DATABASE_URL }), (error) => {
      assert.equal(error.message, 'DATABASE_URL must be a PostgreSQL URL with a host, user, and database.');
      assert.ok(!error.message.includes('private-value'));
      assert.equal(error.cause, undefined);
      return true;
    });
  }
});

test('local and cloud PostgreSQL URLs retain encoded credentials and TLS options', () => {
  for (const DATABASE_URL of [
    databaseUrl,
    'postgres://user:encoded%40password@localhost:5432/database?sslmode=disable',
    'postgresql://user:example-password@database.example.com:5432/database?sslmode=verify-full',
    'postgresql://user:example-password@database.example.com/database?sslmode=verify-full&sslrootcert=%2Fcerts%2Fca.pem',
  ]) {
    assert.equal(validateEnv({ DATABASE_URL }).databaseUrl, DATABASE_URL);
  }
});

test('database timeouts reject unbounded or invalid settings without exposing values', () => {
  for (const name of ['DATABASE_CONNECTION_TIMEOUT_MS', 'DATABASE_IDLE_TIMEOUT_MS', 'DATABASE_QUERY_TIMEOUT_MS']) {
    for (const value of ['', '0', '-1', '1.5', '1e3', '5000ms', ' ', '60001', 'private-value']) {
      assert.throws(() => validateEnv({ [name]: value }), (error) => {
        assert.equal(error.message, `${name} must be an integer between 1 and 60000.`);
        return true;
      });
    }
    for (const value of ['1', '60000']) {
      const result = validateEnv({ [name]: value });
      const property = {
        DATABASE_CONNECTION_TIMEOUT_MS: 'databaseConnectionTimeoutMs',
        DATABASE_IDLE_TIMEOUT_MS: 'databaseIdleTimeoutMs',
        DATABASE_QUERY_TIMEOUT_MS: 'databaseQueryTimeoutMs',
      }[name];
      assert.equal(result[property], Number(value));
    }
  }
});

test('invalid AI service URLs are rejected without echoing their values', () => {
  for (const AI_SERVICE_URL of [
    '', 'not-a-url', 'file:///private', 'ftp://example.com',
    'http://user:private-value@example.com', 'http://example.com/api/v1',
    'http://example.com?token=private-value', 'http://example.com#private-value',
  ]) {
    assert.throws(() => validateEnv({ AI_SERVICE_URL }), (error) => {
      assert.match(error.message, /AI_SERVICE_URL must be an HTTP\(S\) origin/);
      assert.ok(!error.message.includes('private-value'));
      return true;
    });
  }
});

test('AI request timeouts must be bounded positive integer milliseconds', () => {
  for (const AI_SERVICE_TIMEOUT_MS of ['', '0', '-1', '1.5', '1e3', '5000ms', ' ', '60001']) {
    assert.throws(
      () => validateEnv({ AI_SERVICE_TIMEOUT_MS }),
      /AI_SERVICE_TIMEOUT_MS must be an integer between 1 and 60000/,
    );
  }
  for (const AI_SERVICE_TIMEOUT_MS of ['1', '60000']) {
    assert.equal(validateEnv({ AI_SERVICE_TIMEOUT_MS }).aiServiceTimeoutMs, Number(AI_SERVICE_TIMEOUT_MS));
  }
});

test('auth session and rate-limit settings reject invalid values', () => {
  for (const [name, invalid, valid] of [
    ['AUTH_SESSION_TTL_MS', ['0', '999', '2592000001', 'abc'], ['1000', '2592000000']],
    ['AUTH_LOGIN_MAX_ATTEMPTS', ['0', '101', '-1', '1.5'], ['1', '100']],
    ['AUTH_LOGIN_WINDOW_MS', ['0', '999', '86400001', ''], ['1000', '86400000']],
    ['AUTH_LOGIN_LOCKOUT_MS', ['0', '999', '86400001', ' '], ['1000', '86400000']],
    ['CONVERSATION_RETENTION_DAYS', ['0', '3651', '-1', '1.5', ''], ['1', '3650']],
    ['AI_INTERNAL_AUTH_TOKEN_TTL_SECONDS', ['0', '301', '-1', '1.5', ''], ['1', '300']],
  ]) {
    for (const value of invalid) {
      assert.throws(() => validateEnv({ [name]: value }), new RegExp(`${name} must be an integer`));
    }
    for (const value of valid) {
      assert.ok(validateEnv({ [name]: value }));
    }
  }
});

test('internal AI auth secret, issuer, and audience are validated without echoing values', () => {
  assert.throws(
    () => validateEnvironment({ DATABASE_URL: databaseUrl }),
    /AI_INTERNAL_AUTH_SECRET must be at least 32 characters/,
  );

  for (const AI_INTERNAL_AUTH_SECRET of [
    '',
    'short-private-value',
    'x'.repeat(31),
    ` ${'private-value'.repeat(3)} `,
  ]) {
    assert.throws(() => validateEnv({ AI_INTERNAL_AUTH_SECRET }), (error) => {
      assert.match(error.message, /AI_INTERNAL_AUTH_SECRET must be at least 32 characters/);
      assert.ok(!error.message.includes('private-value'));
      return true;
    });
  }

  for (const name of ['AI_INTERNAL_AUTH_ISSUER', 'AI_INTERNAL_AUTH_AUDIENCE']) {
    for (const value of ['', '   ', ' private-value ', 'x'.repeat(101)]) {
      assert.throws(() => validateEnv({ [name]: value }), (error) => {
        assert.match(error.message, new RegExp(`${name} must be between 1 and 100 characters`));
        assert.ok(!error.message.includes('private-value'));
        return true;
      });
    }
  }
});

test('Redis settings validate URL, booleans, prefix, and bounds without leaking secrets', () => {
  assert.throws(
    () => validateEnv({ REDIS_ENABLED: 'true' }),
    /REDIS_URL must be a valid redis:\/\/ or rediss:\/\/ URL/,
  );

  assert.throws(
    () => validateEnv({ REDIS_ENABLED: 'maybe' }),
    /REDIS_ENABLED must be true or false/,
  );

  assert.throws(
    () => validateEnv({ REDIS_URL: 'http://secret:pass@localhost:6379' }),
    (error) => {
      assert.match(error.message, /REDIS_URL must be a valid redis:\/\/ or rediss:\/\/ URL/);
      assert.ok(!error.message.includes('secret'));
      assert.ok(!error.message.includes('pass'));
      return true;
    },
  );

  assert.throws(
    () => validateEnv({ REDIS_KEY_PREFIX: 'bad:prefix*' }),
    /REDIS_KEY_PREFIX must be 1 to 32/,
  );

  const valid = validateEnv({
    REDIS_ENABLED: 'true',
    REDIS_URL: 'redis://127.0.0.1:6379/0',
    REDIS_KEY_PREFIX: 'onussync_test',
  });
  assert.equal(valid.redisEnabled, true);
  assert.equal(valid.redisUrl, 'redis://127.0.0.1:6379/0');
  assert.equal(valid.redisKeyPrefix, 'onussync_test');
});

test('MCP server flag defaults off and accepts only booleans', () => {
  const base = { AI_INTERNAL_AUTH_SECRET: aiInternalAuthSecret, DATABASE_URL: databaseUrl };
  assert.equal(validateEnvironment(base).mcpServerEnabled, false);
  assert.equal(validateEnvironment({ ...base, MCP_SERVER_ENABLED: 'true' }).mcpServerEnabled, true);
  assert.throws(() => validateEnvironment({ ...base, MCP_SERVER_ENABLED: 'yes-please' }));
});

test('webhook settings: worker off by default, key required to enable, unsafe combinations rejected', () => {
  const base = { AI_INTERNAL_AUTH_SECRET: aiInternalAuthSecret, DATABASE_URL: databaseUrl };
  const key = Buffer.alloc(32, 7).toString('base64');
  assert.equal(validateEnvironment(base).webhookWorkerEnabled, false);
  assert.throws(() => validateEnvironment({ ...base, WEBHOOK_WORKER_ENABLED: 'true' }), /WEBHOOK_SECRET_ENCRYPTION_KEY is required/);
  const enabled = validateEnvironment({ ...base, WEBHOOK_WORKER_ENABLED: 'true', WEBHOOK_SECRET_ENCRYPTION_KEY: key });
  assert.equal(enabled.webhookWorkerEnabled, true);
  assert.equal(enabled.webhookSecretEncryptionKey.length, 32);
  for (const bad of ['short', Buffer.alloc(16).toString('base64'), 'not base64 !!']) {
    assert.throws(
      () => validateEnvironment({ ...base, WEBHOOK_SECRET_ENCRYPTION_KEY: bad }),
      (error) => /32-byte key/.test(error.message) && !error.message.includes(bad),
    );
  }
  assert.throws(() => validateEnvironment({ ...base, NODE_ENV: 'production', WEBHOOK_ALLOW_LOOPBACK_TARGETS: 'true' }), /must be false in production/);
  assert.throws(() => validateEnvironment({ ...base, WEBHOOK_RETRY_BASE_SECONDS: '60', WEBHOOK_RETRY_MAX_SECONDS: '30' }));
  assert.throws(() => validateEnvironment({ ...base, WEBHOOK_LEASE_SECONDS: '10', WEBHOOK_DELIVERY_TIMEOUT_MS: '6000' }));
  assert.throws(() => validateEnvironment({ ...base, WEBHOOK_MAX_ATTEMPTS: '0' }));
});

test('TRUST_PROXY_HOPS defaults to trusting no proxy and is bounded', () => {
  assert.equal(validateEnv({ NODE_ENV: 'test' }).trustProxyHops, 0);
  assert.equal(validateEnv({ NODE_ENV: 'test', TRUST_PROXY_HOPS: '1' }).trustProxyHops, 1);
  assert.throws(() => validateEnv({ NODE_ENV: 'test', TRUST_PROXY_HOPS: '-1' }));
  assert.throws(() => validateEnv({ NODE_ENV: 'test', TRUST_PROXY_HOPS: 'true' }));
  assert.throws(() => validateEnv({ NODE_ENV: 'test', TRUST_PROXY_HOPS: '99' }));
});
