import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

const SECRET_PREFIX = 'whsec_';

export function generateWebhookSecret(): string {
  return `${SECRET_PREFIX}${randomBytes(32).toString('base64')}`;
}

function secretKeyBytes(secret: string): Buffer {
  if (!secret.startsWith(SECRET_PREFIX)) {
    throw new Error('Invalid webhook secret format.');
  }
  const bytes = Buffer.from(secret.slice(SECRET_PREFIX.length), 'base64');
  if (bytes.length < 24) {
    throw new Error('Invalid webhook secret format.');
  }
  return bytes;
}

// Associated data binds ciphertext to its row, so a ciphertext copied to another
// endpoint or tenant fails authentication instead of decrypting.
function secretAad(ref: SecretRef): Buffer {
  return Buffer.from(`webhook-secret:v1:${ref.businessId}:${ref.endpointId}:${ref.secretId}`);
}

export interface SecretRef {
  businessId: string;
  endpointId: string;
  secretId: string;
}

export interface EncryptedSecret {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
}

export function encryptWebhookSecret(key: Buffer, ref: SecretRef, secret: string): EncryptedSecret {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(secretAad(ref));
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return { ciphertext, iv, authTag: cipher.getAuthTag() };
}

export function decryptWebhookSecret(key: Buffer, ref: SecretRef, encrypted: EncryptedSecret): string {
  const decipher = createDecipheriv('aes-256-gcm', key, encrypted.iv);
  decipher.setAAD(secretAad(ref));
  decipher.setAuthTag(encrypted.authTag);
  return Buffer.concat([decipher.update(encrypted.ciphertext), decipher.final()]).toString('utf8');
}

function sign(secret: string, deliveryId: string, timestamp: number, body: string): string {
  return createHmac('sha256', secretKeyBytes(secret))
    .update(`${deliveryId}.${timestamp}.${body}`)
    .digest('base64');
}

export function signWebhookPayload(
  secrets: readonly string[],
  deliveryId: string,
  timestamp: number,
  body: string,
): string {
  if (secrets.length === 0) {
    throw new Error('At least one signing secret is required.');
  }
  return secrets.map((secret) => `v1,${sign(secret, deliveryId, timestamp, body)}`).join(' ');
}

export type SignatureVerification =
  | { valid: true }
  | { valid: false; reason: 'missing_headers' | 'timestamp_out_of_tolerance' | 'signature_mismatch' };

// Receiver-side verification (used by the local mock receiver and tests).
export function verifyWebhookSignature(params: {
  secrets: readonly string[];
  deliveryId: string | undefined;
  timestamp: string | undefined;
  signatureHeader: string | undefined;
  body: string;
  toleranceSeconds?: number;
  nowSeconds?: number;
}): SignatureVerification {
  const { deliveryId, timestamp, signatureHeader } = params;
  if (!deliveryId || !timestamp || !signatureHeader || !/^\d{1,12}$/.test(timestamp)) {
    return { valid: false, reason: 'missing_headers' };
  }
  const ts = Number(timestamp);
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > (params.toleranceSeconds ?? 300)) {
    return { valid: false, reason: 'timestamp_out_of_tolerance' };
  }
  const provided = signatureHeader
    .split(' ')
    .filter((part) => part.startsWith('v1,'))
    .map((part) => Buffer.from(part.slice(3), 'base64'));
  for (const secret of params.secrets) {
    const expected = Buffer.from(sign(secret, deliveryId, ts, params.body), 'base64');
    if (provided.some((candidate) => candidate.length === expected.length && timingSafeEqual(candidate, expected))) {
      return { valid: true };
    }
  }
  return { valid: false, reason: 'signature_mismatch' };
}
