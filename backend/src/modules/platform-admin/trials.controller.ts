import type { Request, Response } from 'express';
import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import { getRuntimePlatformSetting } from './settings.service.js';
import {
  assignPlatformTrial,
  extendPlatformTrial,
  getPlatformTrialHistory,
  getPlatformTrials,
  getTrialSettings,
  updateTrialSettings,
} from './trials.service.js';
import {
  validateAssignTrialBody,
  validateExtendTrialBody,
  validateListTrialsQuery,
  validateUpdateTrialSettingsBody,
} from './trials.validation.js';

// Every handler runs behind requireAuth, requireCsrf and requirePlatformAdmin (billing router).

export async function getTrialSettingsHandler(_req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ settings: await getTrialSettings() });
}

export async function updateTrialSettingsHandler(req: Request, res: Response): Promise<void> {
  const body = validateUpdateTrialSettingsBody(req.body);
  const result = await updateTrialSettings({
    ...body,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function listTrialsHandler(req: Request, res: Response): Promise<void> {
  const query = validateListTrialsQuery(req.query);
  res.set('Cache-Control', 'no-store');
  res.status(200).json(await getPlatformTrials(query));
}

export async function assignTrialHandler(req: Request, res: Response): Promise<void> {
  const body = validateAssignTrialBody(req.body);
  if (!(await getRuntimePlatformSetting<boolean>('billing', 'trialAvailabilityEnabled'))) {
    throw new HttpError(409, 'TRIAL_AVAILABILITY_DISABLED', 'Trial availability is disabled by platform settings.');
  }
  const result = await assignPlatformTrial({
    ...body,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(201).json(result);
}

export async function extendTrialHandler(req: Request, res: Response): Promise<void> {
  const subscriptionId = validateUuid(req.params.subscriptionId, 'subscriptionId');
  const body = validateExtendTrialBody(req.body);
  const result = await extendPlatformTrial({
    subscriptionId,
    ...body,
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function getTrialHistoryHandler(req: Request, res: Response): Promise<void> {
  const subscriptionId = validateUuid(req.params.subscriptionId, 'subscriptionId');
  res.set('Cache-Control', 'no-store');
  res.status(200).json(await getPlatformTrialHistory(subscriptionId));
}
