import { Router } from 'express';
import {
  infrastructureHistoryHandler,
  infrastructureMetricsHandler,
  infrastructureOverviewHandler,
  infrastructureServiceDetailHandler,
  infrastructureServicesHandler,
} from './infrastructure.controller.js';

export const platformInfrastructureRouter = Router();

platformInfrastructureRouter.get('/overview', infrastructureOverviewHandler);
platformInfrastructureRouter.get('/services', infrastructureServicesHandler);
platformInfrastructureRouter.get('/services/:serviceName', infrastructureServiceDetailHandler);
platformInfrastructureRouter.get('/metrics', infrastructureMetricsHandler);
platformInfrastructureRouter.get('/history', infrastructureHistoryHandler);

