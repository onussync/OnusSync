export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
  };
}

// Single source of truth for the branding shape is the shared package.
export type { PublicBranding } from '../../../packages/branding/index.js';

export interface ApiHealthStatus {
  status: string;
  service: string;
  timestamp: string;
}

export interface DatabaseReadinessStatus {
  status: string;
  database: string;
}

export interface AiHealthStatus {
  status: string;
}

