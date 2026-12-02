import type { Request, Response } from 'express';
import { issueChallenge, registerInstallation } from './mobile-installations.service.js';
import { validateChallengeRequest, validateRegisterInstallation } from './mobile-installations.validation.js';

export async function handleCreateChallenge(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const result = await issueChallenge(validateChallengeRequest(req.body), req.requestId ?? null);

  res.status(201).json({
    challengeId: result.challengeId,
    challenge: result.challenge,
    expiresAt: result.expiresAt.toISOString(),
    signing: result.signing,
    integrity: result.integrity,
  });
}

export async function handleRegisterInstallation(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const result = await registerInstallation(validateRegisterInstallation(req.body), req.requestId ?? null);

  res.status(result.created ? 201 : 200).json({ device: result });
}
