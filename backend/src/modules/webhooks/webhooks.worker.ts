import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { branding } from '../../config/branding.js';
import { env } from '../../config/env.js';
import { WEBHOOK_HEADERS, WEBHOOK_CONTRACT_VERSION, buildWebhookEnvelope } from './webhooks.contract.js';
import { signWebhookPayload } from './webhooks.crypto.js';
import {
  claimDeliveries,
  completeAttempt,
  loadSigningSecrets,
  recoverExpiredLeases,
  type AttemptCompletion,
} from './webhooks.repository.js';
import {
  DestinationError,
  parseWebhookUrl,
  postToPinnedAddress,
  resolvePinnedAddress,
  type DestinationPolicy,
} from './webhooks.transport.js';
import type { ClaimedDelivery } from './webhooks.types.js';

const RETRYABLE_STATUSES = new Set([408, 425, 429]);
const USER_AGENT = `${branding.shortName.replace(/[^A-Za-z0-9_-]/g, '')}-Webhooks/1.0`;

export function computeBackoffSeconds(
  attemptCount: number,
  retryAfterSeconds: number | null,
  random: () => number = Math.random,
): number {
  const exponential = Math.min(
    env.webhookRetryMaxSeconds,
    env.webhookRetryBaseSeconds * 2 ** Math.max(0, attemptCount - 1),
  );
  // +/-20% jitter spreads retries from many deliveries that failed together.
  const jittered = Math.round(exponential * (0.8 + random() * 0.4));
  const hinted = retryAfterSeconds === null ? 0 : Math.min(retryAfterSeconds, env.webhookRetryMaxSeconds);
  return Math.max(1, Math.min(env.webhookRetryMaxSeconds, Math.max(jittered, hinted)));
}

export function classifyHttpStatus(status: number): Pick<AttemptCompletion, 'outcome' | 'errorCode'> {
  if (status >= 200 && status < 300) return { outcome: 'succeeded', errorCode: null };
  if (status >= 300 && status < 400) return { outcome: 'permanent_failure', errorCode: 'redirect_not_followed' };
  if (status >= 500 || RETRYABLE_STATUSES.has(status)) return { outcome: 'retryable_failure', errorCode: 'http_error' };
  return { outcome: 'permanent_failure', errorCode: 'http_error' };
}

async function attemptDelivery(delivery: ClaimedDelivery, policy: DestinationPolicy): Promise<AttemptCompletion> {
  const startedAt = Date.now();
  const elapsed = () => Date.now() - startedAt;
  const fail = (outcome: AttemptCompletion['outcome'], errorCode: string, httpStatus: number | null = null,
    retryAfter: number | null = null, signatureTimestamp: number | null = null): AttemptCompletion => ({
    outcome,
    errorCode,
    httpStatus,
    durationMs: elapsed(),
    signatureTimestamp,
    nextAttemptDelaySeconds: outcome === 'retryable_failure'
      ? computeBackoffSeconds(delivery.attemptCount, retryAfter)
      : null,
  });

  let url: URL;
  try {
    url = parseWebhookUrl(delivery.url, policy);
  } catch (error) {
    return fail('permanent_failure', error instanceof DestinationError ? error.code : 'invalid_destination');
  }

  const secrets = await loadSigningSecrets(delivery.businessId, delivery.endpointId);
  if (secrets.length === 0) {
    return fail('permanent_failure', 'no_signing_secret');
  }

  let pinned;
  try {
    pinned = await resolvePinnedAddress(url, policy);
  } catch (error) {
    const code = error instanceof DestinationError ? error.code : 'dns_error';
    // DNS failures can be transient; a policy block is not.
    return fail(code === 'dns_error' ? 'retryable_failure' : 'permanent_failure', code);
  }

  const body = JSON.stringify(buildWebhookEnvelope({ ...delivery.event, businessId: delivery.businessId }));
  // Fresh timestamp and signature on every attempt (including manual redelivery).
  const signatureTimestamp = Math.floor(Date.now() / 1000);
  const headers = {
    [WEBHOOK_HEADERS.id]: delivery.id,
    [WEBHOOK_HEADERS.timestamp]: String(signatureTimestamp),
    [WEBHOOK_HEADERS.signature]: signWebhookPayload(secrets, delivery.id, signatureTimestamp, body),
    [WEBHOOK_HEADERS.contractVersion]: WEBHOOK_CONTRACT_VERSION,
    [WEBHOOK_HEADERS.eventType]: delivery.event.eventType,
    'user-agent': USER_AGENT,
  };

  try {
    const result = await postToPinnedAddress({ url, pinned, headers, body, timeoutMs: env.webhookDeliveryTimeoutMs });
    const classified = classifyHttpStatus(result.status);
    if (classified.outcome === 'succeeded') {
      return { ...classified, httpStatus: result.status, durationMs: elapsed(), signatureTimestamp, nextAttemptDelaySeconds: null };
    }
    return fail(classified.outcome, classified.errorCode!, result.status, result.retryAfterSeconds, signatureTimestamp);
  } catch (error) {
    const code = (error as Error).message === 'timeout' ? 'timeout' : 'connection_error';
    return fail('retryable_failure', code, null, null, signatureTimestamp);
  }
}

export interface BatchResult {
  recovered: number;
  claimed: number;
  succeeded: number;
  retried: number;
  failed: number;
  leaseLost: number;
}

export async function runWebhookDeliveryBatch(options: {
  workerId?: string;
  limit?: number;
  policy?: DestinationPolicy;
} = {}): Promise<BatchResult> {
  const workerId = options.workerId ?? `${hostname()}:${process.pid}`;
  const policy = options.policy ?? { allowLoopback: env.webhookAllowLoopbackTargets };
  const recovered = await recoverExpiredLeases();
  const claimed = await claimDeliveries(workerId, options.limit ?? env.webhookWorkerBatchSize);
  const result: BatchResult = { recovered, claimed: claimed.length, succeeded: 0, retried: 0, failed: 0, leaseLost: 0 };

  await Promise.all(claimed.map(async (delivery) => {
    try {
      const completion = await attemptDelivery(delivery, policy);
      const applied = await completeAttempt(delivery, completion);
      if (!applied.applied) result.leaseLost += 1;
      else if (applied.status === 'succeeded') result.succeeded += 1;
      else if (applied.status === 'queued') result.retried += 1;
      else result.failed += 1;
    } catch {
      // Unexpected (e.g. database) error: isolate it from sibling deliveries. The lease
      // expires and recoverExpiredLeases() re-queues the delivery or fails it at budget.
      result.leaseLost += 1;
    }
  }));
  return result;
}

let timer: NodeJS.Timeout | undefined;
let inFlight: Promise<unknown> | undefined;
let stopped = true;

export function startWebhookWorker(): void {
  if (!stopped) return;
  stopped = false;
  const workerId = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  const tick = () => {
    if (stopped) return;
    inFlight = runWebhookDeliveryBatch({ workerId })
      .catch(() => {
        console.error('Webhook delivery batch failed.');
      })
      .finally(() => {
        inFlight = undefined;
        if (!stopped) timer = setTimeout(tick, env.webhookWorkerPollIntervalMs);
      });
  };
  timer = setTimeout(tick, 0);
}

export async function stopWebhookWorker(): Promise<void> {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = undefined;
  await inFlight;
}
