import { Router } from 'express';
import {
  getPlatformSettingsCategoryHandler,
  getPlatformSettingsHistoryHandler,
  listPlatformSettingsHandler,
  resetPlatformSettingsCategoryHandler,
  updatePlatformSettingsCategoryHandler,
} from './settings.controller.js';

export const platformSettingsRouter = Router();

platformSettingsRouter.get('/', listPlatformSettingsHandler);
platformSettingsRouter.get('/:category', getPlatformSettingsCategoryHandler);
platformSettingsRouter.get('/:category/history', getPlatformSettingsHistoryHandler);
platformSettingsRouter.patch('/:category', updatePlatformSettingsCategoryHandler);
platformSettingsRouter.post('/:category/reset', resetPlatformSettingsCategoryHandler);
