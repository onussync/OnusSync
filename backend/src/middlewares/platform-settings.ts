import type { NextFunction, Request, Response } from 'express';
import { getRuntimePlatformSetting } from '../modules/platform-admin/settings.service.js';
import { HttpError } from '../utils/http-error.js';

export async function requireBusinessRegistrationEnabled(
  _req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  if (!(await getRuntimePlatformSetting<boolean>('registration', 'businessRegistrationEnabled'))) {
    next(new HttpError(403, 'BUSINESS_REGISTRATION_DISABLED', 'Creating new businesses is currently disabled. Existing accounts remain available.'));
    return;
  }
  next();
}

export async function requireGlobalWidgetAvailability(
  _req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  if (!(await getRuntimePlatformSetting<boolean>('widget', 'widgetAvailabilityEnabled'))) {
    next(new HttpError(503, 'WIDGET_GLOBALLY_DISABLED', 'The platform widget service is temporarily unavailable.'));
    return;
  }
  next();
}

export async function requirePlatformMaintenanceOff(
  _req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  if (await getRuntimePlatformSetting<boolean>('general', 'maintenanceMode')) {
    const message = await getRuntimePlatformSetting<string>('general', 'maintenanceMessage');
    next(new HttpError(503, 'PLATFORM_MAINTENANCE', message, { 'Retry-After': '300' }));
    return;
  }
  next();
}
