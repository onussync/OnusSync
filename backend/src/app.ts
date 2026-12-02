import cors from 'cors';
import express from 'express';
import { env } from './config/env.js';
import { errorHandler } from './middlewares/error-handler.js';
import { notFound } from './middlewares/not-found.js';
import { requestIdMiddleware } from './middlewares/request-id.js';
import { widgetPublicRouter } from './modules/widget/widget.routes.js';
import { webPublicRouter } from './modules/web/web.routes.js';
import { accountStaffRouter, invitationPublicRouter, platformAccountsRouter } from './modules/account-onboarding/account-onboarding.routes.js';
import { apiRouter } from './routes/index.js';
import { HttpError } from './utils/http-error.js';

export const app = express();

app.disable('x-powered-by');
// Needed for correct per-client rate limiting behind a reverse proxy; 0 trusts no forwarded headers.
app.set('trust proxy', env.trustProxyHops);
app.use(requestIdMiddleware);

// Public widget API (Step 12.01): mounted before the dashboard CORS allowlist because it runs on
// customer websites; it applies its own CORS policy and server-side origin/token checks.
app.use('/api/v1/widget', widgetPublicRouter);

// Public Web SDK API (@onus-sync/react): mounted before the dashboard CORS allowlist with its own
// webCors policy and server-side origin/session checks.
app.use('/api/v1/web', webPublicRouter);

app.use(cors({
  credentials: true,
  origin(origin, callback) {
    // Non-browser requests may omit Origin; CORS is not authentication.
    if (!origin || env.corsOrigins.includes(origin)) {
      callback(null, true);
      return;
    }

    callback(new HttpError(403, 'CORS_ORIGIN_DENIED', 'Origin is not allowed.'));
  },
}));

app.use(express.json({ limit: '100kb' }));
app.use('/api/v1', apiRouter);
// Account onboarding is mounted beside existing auth/tenant systems and reuses their guards.
app.use('/api/v1/onboarding', invitationPublicRouter);
app.use('/api/v1/businesses', accountStaffRouter);
app.use('/api/v1/platform/accounts', platformAccountsRouter);
app.use(notFound);
app.use(errorHandler);
