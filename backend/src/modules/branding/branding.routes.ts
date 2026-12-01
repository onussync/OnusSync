import { Router } from 'express';
import { branding } from '../../config/branding.js';
import { getRuntimePlatformSetting } from '../platform-admin/settings.service.js';

export const brandingRouter = Router();

brandingRouter.get('/', async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=5');
  try {
    const [productName, supportEmail, supportWebsiteUrl] = await Promise.all([
      getRuntimePlatformSetting<string>('general', 'platformDisplayName'),
      getRuntimePlatformSetting<string>('general', 'supportEmail'),
      getRuntimePlatformSetting<string>('general', 'supportWebsiteUrl'),
    ]);
    res.status(200).json({ ...branding, productName, supportEmail, supportWebsiteUrl: supportWebsiteUrl || null });
  } catch {
    // Keep the public branding endpoint usable while a database is unavailable or before 0036 is applied.
    res.status(200).json(branding);
  }
});

