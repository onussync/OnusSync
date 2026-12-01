import { env } from '../../config/env.js';
import { runRetentionPurgeOnce } from './conversations.service.js';

let timer: NodeJS.Timeout | undefined;
let inFlight: Promise<void> | undefined;
let stopped = false;

/**
 * Starts the periodic automated retention purge and cross-store cleanup worker.
 */
export function startRetentionWorker(): void {
  if (timer) {
    return;
  }
  stopped = false;

  const tick = (): void => {
    if (stopped) {
      return;
    }

    inFlight = runRetentionPurgeOnce()
      .then((result) => {
        if (result.purgedConversations > 0 || result.checkpointCleanup.processed > 0) {
          console.info(
            `Retention purge: conversations=${result.purgedConversations}, ` +
              `visitorSessions=${result.purgedVisitorSessions}, ` +
              `checkpointsCompleted=${result.checkpointCleanup.completed}, ` +
              `checkpointsFailed=${result.checkpointCleanup.failed}`,
          );
        }
      })
      .catch(() => {
        console.error('Retention purge worker tick failed.');
      })
      .finally(() => {
        inFlight = undefined;
        if (!stopped) {
          timer = setTimeout(tick, env.retentionWorkerPollIntervalMs);
          timer.unref();
        }
      });
  };

  timer = setTimeout(tick, env.retentionWorkerPollIntervalMs);
  timer.unref();
}

/**
 * Stops the retention worker and awaits any active purge batch before shutdown.
 */
export async function stopRetentionWorker(): Promise<void> {
  stopped = true;
  if (timer) {
    clearTimeout(timer);
    timer = undefined;
  }
  if (inFlight) {
    await inFlight;
  }
}

