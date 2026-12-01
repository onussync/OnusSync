import type { Request, Response } from 'express';
import {
  getPlatformInfrastructureHistory,
  getPlatformInfrastructureMetrics,
  getPlatformInfrastructureOverview,
  getPlatformInfrastructureServiceDetail,
  getPlatformInfrastructureServices,
} from './infrastructure.service.js';
import {
  validateInfrastructureRefreshQuery,
  validateServiceNameParam,
} from './infrastructure.validation.js';

export async function infrastructureOverviewHandler(req: Request, res: Response): Promise<void> {
  const { refresh } = validateInfrastructureRefreshQuery(req.query);
  const overview = await getPlatformInfrastructureOverview({ refresh });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(overview);
}

export async function infrastructureServicesHandler(req: Request, res: Response): Promise<void> {
  const { refresh } = validateInfrastructureRefreshQuery(req.query);
  const payload = await getPlatformInfrastructureServices({ refresh });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(payload);
}

export async function infrastructureServiceDetailHandler(req: Request, res: Response): Promise<void> {
  const serviceName = validateServiceNameParam(req.params.serviceName);
  const { refresh } = validateInfrastructureRefreshQuery(req.query);
  const service = await getPlatformInfrastructureServiceDetail(serviceName, { refresh });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(service);
}

export async function infrastructureMetricsHandler(req: Request, res: Response): Promise<void> {
  const { refresh } = validateInfrastructureRefreshQuery(req.query);
  const metrics = await getPlatformInfrastructureMetrics({ refresh });
  res.set('Cache-Control', 'no-store');
  res.status(200).json(metrics);
}

export async function infrastructureHistoryHandler(_req: Request, res: Response): Promise<void> {
  const history = await getPlatformInfrastructureHistory();
  res.set('Cache-Control', 'no-store');
  res.status(200).json(history);
}

