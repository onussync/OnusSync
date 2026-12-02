import { Router } from 'express';
import { env } from '../config/env.js';
import { aiRouter } from '../modules/ai/ai.routes.js';
import { internalAppointmentsRouter } from '../modules/appointments/appointments.routes.js';
import { authRouter } from '../modules/auth/auth.routes.js';
import { brandingRouter } from '../modules/branding/branding.routes.js';
import { businessesRouter } from '../modules/businesses/businesses.routes.js';
import { healthRouter } from '../modules/health/health.routes.js';
import { createInternalMcpRouter } from '../modules/mcp/mcp.routes.js';
import { internalIngestionJobsRouter } from '../modules/ingestion-jobs/ingestion-jobs.routes.js';
import { mobileAuthRouter } from '../modules/mobile-auth/mobile-auth.routes.js';
import { mobileConfigRouter } from '../modules/mobile-config/mobile-config.routes.js';
import { mobileConversationsRouter } from '../modules/mobile-conversations/mobile-conversations.routes.js';
import { mobileIdentityRouter } from '../modules/mobile-identity/mobile-identity.routes.js';
import { mobilePushRouter } from '../modules/mobile-push/mobile-push.routes.js';
import { mobileInstallationsRouter } from '../modules/mobile-installations/mobile-installations.routes.js';
import { platformAdminRouter } from '../modules/platform-admin/platform-admin.routes.js';
import { internalRetrievalRouter } from '../modules/retrieval/retrieval.routes.js';
import { internalVectorCleanupRouter } from '../modules/vector-cleanup/vector-cleanup.routes.js';

export const apiRouter = Router();

apiRouter.use('/health', healthRouter);
apiRouter.use('/branding', brandingRouter);
apiRouter.use('/ai', aiRouter);
apiRouter.use('/auth', authRouter);
apiRouter.use('/businesses', businessesRouter);
// Public Android installation registration (Mobile 05): no staff session; authorized by public
// app ID plus device proof of possession.
apiRouter.use('/mobile/config', mobileConfigRouter);
apiRouter.use('/mobile/installations', mobileInstallationsRouter);
// Mobile 06: device authentication and session management (challenge + proof of possession,
// then opaque access/refresh tokens).
apiRouter.use('/mobile/auth', mobileAuthRouter);
// Mobile 07: conversation API for the SDK, authenticated by a Mobile 06 access token.
apiRouter.use('/mobile/conversations', mobileConversationsRouter);
// Mobile 08: optional verified customer identity, authenticated by a Mobile 06 access token.
apiRouter.use('/mobile/identity', mobileIdentityRouter);
// Mobile 11: FCM token registration and notification preferences, authenticated by a Mobile 06 access token.
apiRouter.use('/mobile/push', mobilePushRouter);
apiRouter.use('/platform', platformAdminRouter);
apiRouter.use('/internal/appointments', internalAppointmentsRouter);
apiRouter.use('/internal/ingestion-jobs', internalIngestionJobsRouter);
apiRouter.use('/internal/retrieval', internalRetrievalRouter);
apiRouter.use('/internal/vector-cleanup-jobs', internalVectorCleanupRouter);

if (env.mcpServerEnabled) {
  apiRouter.use('/internal/mcp', createInternalMcpRouter());
}
