import type { Request, Response } from 'express';
import {
  getPlatformSettingsCategory,
  getPlatformSettingsHistory,
  listPlatformSettings,
  resetPlatformSettingsCategory,
  updatePlatformSettingsCategory,
} from './settings.service.js';
import {
  validateResetSettingsBody,
  validateSettingsCategory,
  validateSettingsHistoryLimit,
  validateUpdateSettingsBody,
} from './settings.validation.js';

export async function listPlatformSettingsHandler(_req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  res.status(200).json(await listPlatformSettings());
}

export async function getPlatformSettingsCategoryHandler(req: Request, res: Response): Promise<void> {
  const category = validateSettingsCategory(req.params.category);
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ category: await getPlatformSettingsCategory(category) });
}

export async function getPlatformSettingsHistoryHandler(req: Request, res: Response): Promise<void> {
  const category = validateSettingsCategory(req.params.category);
  const limit = validateSettingsHistoryLimit(req.query.limit);
  res.set('Cache-Control', 'no-store');
  res.status(200).json({ category, history: await getPlatformSettingsHistory(category, limit) });
}

export async function updatePlatformSettingsCategoryHandler(req: Request, res: Response): Promise<void> {
  const category = validateSettingsCategory(req.params.category);
  const body = validateUpdateSettingsBody(category, req.body);
  const result = await updatePlatformSettingsCategory(category, body.settings, {
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
    reason: body.reason,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}

export async function resetPlatformSettingsCategoryHandler(req: Request, res: Response): Promise<void> {
  const category = validateSettingsCategory(req.params.category);
  const body = validateResetSettingsBody(req.body);
  const result = await resetPlatformSettingsCategory(category, {
    platformAdminId: req.platformAdmin!.id,
    actorUserId: req.auth!.user.id,
    requestId: req.requestId ?? null,
    reason: body.reason,
  });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(result);
}
