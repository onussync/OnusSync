import { createServer } from 'node:http';
import { app } from './app.js';
import { branding } from './config/branding.js';
import { env } from './config/env.js';
import { closeDatabasePool } from './integrations/database/postgres.js';
import { closeRedisClient } from './integrations/redis/redis.js';
import { startRetentionWorker, stopRetentionWorker } from './modules/conversations/retention.worker.js';
import { startMobilePushWorker, stopMobilePushWorker } from './modules/mobile-push/mobile-push.worker.js';
import { startWebhookWorker, stopWebhookWorker } from './modules/webhooks/webhooks.worker.js';

const host = env.host;
const shutdownTimeoutMs = 10_000;

const server = createServer(app);

server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(`Server startup failed (${error.code ?? 'UNKNOWN_ERROR'}).`);
  process.exitCode = 1;
  void closeDatabasePool().catch(() => {
    console.error('PostgreSQL pool shutdown failed.');
  });
  void closeRedisClient().catch(() => {
    console.error('Redis client shutdown failed.');
  });
});

server.listen(env.port, host, () => {
  console.info(`${branding.productName} business API listening at http://${host}:${env.port}`);
  // Opt-in (WEBHOOK_WORKER_ENABLED=false by default): delivers queued outbox rows.
  if (env.webhookWorkerEnabled) {
    startWebhookWorker();
    console.info('Webhook delivery worker started.');
  }
  // Opt-in (MOBILE_PUSH_WORKER_ENABLED=false by default): sends queued FCM notifications.
  if (env.mobilePushWorkerEnabled) {
    console.info(startMobilePushWorker()
      ? 'Mobile push worker started.'
      : 'Mobile push worker not started: MOBILE_FCM_PROJECT_ID and MOBILE_FCM_SERVICE_ACCOUNT_JSON are required.');
  }
  // Opt-in (RETENTION_WORKER_ENABLED=false by default): purges expired conversations and checkpoints.
  if (env.retentionWorkerEnabled) {
    startRetentionWorker();
    console.info('Retention purge worker started.');
  }
});

let shuttingDown = false;

function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  console.info(`Received ${signal}; stopping the HTTP server.`);

  const timeout = setTimeout(() => {
    console.error('Shutdown timed out; closing remaining connections.');
    server.closeAllConnections();
    process.exit(1);
  }, shutdownTimeoutMs);
  timeout.unref();

  // Stop accepting connections and allow in-flight requests to finish.
  server.close(async (error) => {
    if (error) {
      console.error('HTTP server shutdown failed.');
      process.exitCode = 1;
    } else {
      console.info('HTTP server stopped.');
    }

    try {
      // Let an in-flight delivery or retention batch record its outcome before the pool closes.
      await stopWebhookWorker();
      await stopMobilePushWorker();
      await stopRetentionWorker();
    } catch {
      console.error('Webhook worker shutdown failed.');
      process.exitCode = 1;
    }

    try {
      // HTTP requests have drained, so no request can acquire another client.
      await closeDatabasePool();
      console.info('PostgreSQL pool closed.');
    } catch {
      console.error('PostgreSQL pool shutdown failed.');
      process.exitCode = 1;
    }

    try {
      await closeRedisClient();
      console.info('Redis client closed.');
    } catch {
      console.error('Redis client shutdown failed.');
      process.exitCode = 1;
    } finally {
      clearTimeout(timeout);
    }
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
