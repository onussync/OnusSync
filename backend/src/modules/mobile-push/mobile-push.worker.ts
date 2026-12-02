import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { env } from '../../config/env.js';
import { createFcmSender } from './mobile-push.fcm.js';
import {
  claimPushDeliveries, completePushDelivery, invalidatePushToken, loadSendContext, recoverExpiredPushLeases,
  type DeliveryCompletion,
} from './mobile-push.repository.js';
import type { ClaimedPushDelivery, FcmSender } from './mobile-push.types.js';

// Drains the push outbox. Same shape as the webhook worker: claim with SKIP LOCKED leases, send
// outside any database transaction, complete under the lease. Delivery is at-least-once from the
// outbox's point of view, but the unique (device, event key) index guarantees one row per event.

/** Exponential backoff with +/-20% jitter, honoring an FCM Retry-After hint, capped at one hour. */
export function computePushBackoffSeconds(attemptCount: number, retryAfterSeconds: number | null, random: () => number = Math.random): number {
  const exponential = Math.min(3600, env.mobilePushRetryBaseSeconds * 2 ** Math.max(0, attemptCount - 1));
  const jittered = Math.round(exponential * (0.8 + random() * 0.4));
  return Math.max(1, Math.min(3600, Math.max(jittered, retryAfterSeconds ?? 0)));
}

export function createConfiguredFcmSender(): FcmSender | null {
  if (!env.mobileFcmProjectId || !env.mobileFcmServiceAccountJson) return null;

  return createFcmSender({ projectId: env.mobileFcmProjectId, serviceAccount: env.mobileFcmServiceAccountJson });
}

async function processDelivery(delivery: ClaimedPushDelivery, sender: FcmSender): Promise<DeliveryCompletion> {
  const context = await loadSendContext(delivery);

  if (!context.eligible) return { kind: 'skipped', reason: context.reason };

  const result = await sender.send({
    token: context.fcmToken, eventType: delivery.eventType, conversationId: delivery.conversationId,
  });

  switch (result.outcome) {
    case 'sent':
      return { kind: 'sent' };
    case 'invalid_token':
      await invalidatePushToken(delivery, context.tokenHash);
      return { kind: 'failed', errorCode: result.code };
    case 'retryable':
      return { kind: 'retry', errorCode: result.code, delaySeconds: computePushBackoffSeconds(delivery.attemptCount, result.retryAfterSeconds) };
    default:
      return { kind: 'failed', errorCode: result.code };
  }
}

export interface PushBatchResult {
  recovered: number; claimed: number; sent: number; skipped: number; retried: number; failed: number; leaseLost: number;
}

export async function runPushDeliveryBatch(options: { sender: FcmSender; workerId?: string; limit?: number }): Promise<PushBatchResult> {
  const workerId = options.workerId ?? `${hostname()}:${process.pid}`;
  const recovered = await recoverExpiredPushLeases();
  const claimed = await claimPushDeliveries(workerId, options.limit ?? env.mobilePushBatchSize);
  const result: PushBatchResult = { recovered, claimed: claimed.length, sent: 0, skipped: 0, retried: 0, failed: 0, leaseLost: 0 };

  await Promise.all(claimed.map(async (delivery) => {
    try {
      const completion = await processDelivery(delivery, options.sender);
      const applied = await completePushDelivery(delivery, completion);

      if (!applied) result.leaseLost += 1;
      else if (completion.kind === 'sent') result.sent += 1;
      else if (completion.kind === 'skipped') result.skipped += 1;
      else if (completion.kind === 'retry' && delivery.attemptCount < delivery.maxAttempts) result.retried += 1;
      else result.failed += 1;
    } catch {
      // Unexpected (e.g. database) error: the lease expires and recoverExpiredPushLeases() requeues it.
      result.leaseLost += 1;
    }
  }));

  return result;
}

let timer: NodeJS.Timeout | undefined;
let inFlight: Promise<unknown> | undefined;
let stopped = true;

export function startMobilePushWorker(sender: FcmSender | null = createConfiguredFcmSender()): boolean {
  if (!stopped) return true;
  if (!sender) return false;

  stopped = false;
  const workerId = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  const tick = () => {
    if (stopped) return;
    inFlight = runPushDeliveryBatch({ sender, workerId })
      .catch(() => { console.error('Mobile push batch failed.'); })
      .finally(() => {
        inFlight = undefined;
        if (!stopped) timer = setTimeout(tick, env.mobilePushPollIntervalMs);
      });
  };
  timer = setTimeout(tick, 0);

  return true;
}

export async function stopMobilePushWorker(): Promise<void> {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = undefined;
  await inFlight;
}
