import type { Request, Response } from 'express';
import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import { requireSessionContext } from '../mobile-auth/mobile-auth.middleware.js';
import {
  createIdentityKey,
  listIdentityKeys,
  revokeIdentityKey,
  type IdentityKeySummary,
} from './mobile-identity.repository.js';
import { getIdentityStatus, issueIdentityNonce, linkCustomer, unlinkCustomer } from './mobile-identity.service.js';
import {
  validateCreateIdentityKey,
  validateEmptyBody,
  validateKeyIdParam,
  validateLinkRequest,
} from './mobile-identity.validation.js';

const requestIdOf = (req: Request): string | null => req.requestId ?? null;

// ---- Mobile (device session) ------------------------------------------------------------------

export async function handleGetIdentity(req: Request, res: Response): Promise<void> {
  res.status(200).json(await getIdentityStatus(requireSessionContext(req)));
}

export async function handleCreateNonce(req: Request, res: Response): Promise<void> {
  validateEmptyBody(req.body);
  const result = await issueIdentityNonce(requireSessionContext(req));

  res.status(201).json({ nonce: result.nonce, expiresAt: result.expiresAt.toISOString() });
}

export async function handleLink(req: Request, res: Response): Promise<void> {
  const input = validateLinkRequest(req.body);
  const result = await linkCustomer(requireSessionContext(req), input, requestIdOf(req));

  res.status(200).json(result);
}

export async function handleUnlink(req: Request, res: Response): Promise<void> {
  validateEmptyBody(req.body);
  const result = await unlinkCustomer(requireSessionContext(req), requestIdOf(req));

  res.status(200).json({ identified: false, ...result });
}

// ---- Staff (tenant membership) ----------------------------------------------------------------

function requireTenant(req: Request) {
  if (!req.tenant) {
    throw new HttpError(403, 'TENANT_ACCESS_DENIED', 'You do not have access to this business.');
  }

  return req.tenant;
}

function requireUserId(req: Request): string {
  if (!req.auth) {
    throw new HttpError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
  }

  return req.auth.user.id;
}

const appNotFound = () => new HttpError(404, 'MOBILE_APP_NOT_FOUND', 'Mobile app not found.');

function serializeKey(key: IdentityKeySummary) {
  return {
    keyId: key.keyId,
    algorithm: key.algorithm,
    publicKeyFingerprint: key.publicKeyFingerprint,
    status: key.status,
    createdAt: key.createdAt.toISOString(),
    revokedAt: key.revokedAt ? key.revokedAt.toISOString() : null,
  };
}

export async function handleListIdentityKeys(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const tenant = requireTenant(req);
  const keys = await listIdentityKeys(tenant.businessId, validateUuid(req.params.mobileAppId, 'mobileAppId'));

  if (!keys) throw appNotFound();

  res.status(200).json({ keys: keys.map(serializeKey) });
}

export async function handleCreateIdentityKey(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const tenant = requireTenant(req);
  const input = validateCreateIdentityKey(req.body);
  const key = await createIdentityKey({
    businessId: tenant.businessId,
    mobileAppId: validateUuid(req.params.mobileAppId, 'mobileAppId'),
    actorUserId: requireUserId(req),
    requestId: requestIdOf(req),
    ...input,
  });

  if (!key) throw appNotFound();

  res.status(201).json({ key: serializeKey(key) });
}

export async function handleRevokeIdentityKey(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const tenant = requireTenant(req);
  const revoked = await revokeIdentityKey({
    businessId: tenant.businessId,
    mobileAppId: validateUuid(req.params.mobileAppId, 'mobileAppId'),
    keyId: validateKeyIdParam(req.params.keyId),
    actorUserId: requireUserId(req),
    requestId: requestIdOf(req),
  });

  if (!revoked) throw new HttpError(404, 'IDENTITY_KEY_NOT_FOUND', 'Identity key not found.');

  res.status(204).end();
}
