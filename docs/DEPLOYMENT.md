# OnusSync Deployment, Migration, Backup, and Rollback Guide

Selected target (Step `13.04`): **Render** (Dockerized `backend` + `ai-backend` + Managed PostgreSQL) + **Vercel** (`website` + `dashboard` static Vite SPAs) + **Qdrant Cloud** (managed vector store).

## 1. Architecture and Service Mapping

| Component | Platform | Root / Context | Build / Runtime | Health / Entry |
| --- | --- | --- | --- | --- |
| `backend/` | Render Web Service | Repo root `.` (`backend/Dockerfile`) | Multi-stage Node 24 (`NODE_ENV=production`, `HOST=0.0.0.0`) | `GET /api/v1/health` |
| `ai-backend/` | Render Web Service | `ai-backend/` (`ai-backend/Dockerfile`) | Python 3.12 + Uvicorn (`--host 0.0.0.0 --port ${PORT}`) | `GET /api/v1/health` |
| PostgreSQL | Render Managed Postgres | — | PostgreSQL 17 | `preDeployCommand: npm run db:migrate` |
| Qdrant | Qdrant Cloud | — | Managed cluster (Free/Starter) | `QDRANT_URL` + `QDRANT_API_KEY` |
| `website/` | Vercel | `website/` (`website/vercel.json`) | `npm run build:vercel` (set in `website/vercel.json`: builds `chat-widget`, copies `onussync-widget.js` into `public/`, then `npm run build`) -> `dist/` | `https://ai.tuneonus.com` (widget script: `https://ai.tuneonus.com/onussync-widget.js`) |
| `dashboard/` | Vercel | `dashboard/` (`dashboard/vercel.json`) | `npm run build` -> `dist/` | Staff dashboard SPA |

## 2. Staging and Production Environments

- **Staging:** Create a separate Render environment / service pair (`onussync-backend-staging`, `onussync-ai-backend-staging`, staging Postgres, staging Qdrant collection) and Vercel Preview deployments. Never share `AI_INTERNAL_AUTH_SECRET`, `DATABASE_URL`, or Qdrant collections between staging and production.
- **Production:** Deploy from `main` after `.github/workflows/ci.yml` passes.
- **Cross-origin Dashboard Sessions:** `dashboard/` uses cookie sessions + CSRF. When `dashboard/` is hosted on Vercel and `backend/` on Render, either:
  1. Add a Vercel `/api/(.*)` rewrite in `dashboard/vercel.json` pointing to `https://<render-backend>.onrender.com/api/$1` (same-origin cookies, no `VITE_API_BASE_URL` needed), or
  2. Configure `CORS_ORIGIN` on `backend` to the exact Vercel origin and ensure `SameSite=None; Secure` cookie settings are enabled.

## 3. Required Environment Variables

### Render — `onussync-backend`
- `NODE_ENV=production`
- `HOST=0.0.0.0`
- `DATABASE_URL` (from Render Postgres)
- `AI_SERVICE_URL=https://onussync-ai-backend.onrender.com` (Node.js backend → AI service origin)
- `AI_INTERNAL_AUTH_SECRET` (minimum 32 random chars, must match `ai-backend`)
- `CORS_ORIGIN` (comma-separated exact origins, e.g. `https://dashboard.example.com`)
- `RETENTION_WORKER_ENABLED=true`
- `WEBHOOK_ALLOW_LOOPBACK_TARGETS=false` (enforced in production by `env.ts`)

### Render — `onussync-ai-backend`
- `AI_GENERATION_MODE=gemini`
- `AI_GEMINI_API_KEY`
- `AI_INTERNAL_AUTH_SECRET` (must match `backend`)
- `AI_BACKEND_SERVICE_URL=https://onussync-backend.onrender.com` (AI service → Node.js backend origin; the AI service appends its internal API paths)
- `QDRANT_URL` and `QDRANT_API_KEY`
- `LANGGRAPH_POSTGRES_DSN` (from Render Postgres)
- `LANGSMITH_API_KEY` (optional, for tracing)

### Vercel — `website/` and `dashboard/`
- `website/`: `VITE_ONUSSYNC_API_URL`, `VITE_ONUSSYNC_INSTALLATION_ID` (from `npm run demo:seed` or dashboard), `VITE_DASHBOARD_URL`
- `dashboard/`: `VITE_API_BASE_URL` (if not using a Vercel `/api` rewrite)
- `dashboard/` (Widget page embed script, public values): `VITE_WIDGET_SCRIPT_URL` (hosted `onussync-widget.js`: `https://ai.tuneonus.com/onussync-widget.js`, served by the `website/` deployment) and `VITE_WIDGET_API_BASE_URL` (absolute backend origin that visitor widgets call; required when the dashboard uses the `/api` rewrite, otherwise defaults to an absolute `VITE_API_BASE_URL`). Unset values are shown as placeholders, never guessed.

## 4. Database Migrations (`db:verify` and `db:migrate`)

1. Migrations in `backend/database/migrations/0001`–`0032` are immutable once applied.
2. Before deploying a schema change, run `cd backend && npm run db:verify` against staging/local to confirm zero checksum drift and clean isolated-schema execution.
3. Render runs `preDeployCommand: npm run db:migrate` before routing traffic to the new `onussync-backend` container.
4. For the `website/` live demo tenant, run `npm run demo:seed` once against the target backend, then `python -m app.modules.ingestion.run_once` against `ai-backend` to index the seed documents into Qdrant.
5. Migration `0049_create_tenant_trials.sql` changes the default for every business created afterwards (see *Free trials and the active-plan prerequisite* below). Follow [Free Trial Rollout and Recovery Runbook](TRIAL_ROLLOUT_RUNBOOK.md) instead of deploying it as an ordinary migration.

### Platform Settings (Phase 14.12)

Migration `0036_create_platform_settings.sql` adds persistent platform settings and immutable setting history. This implementation does not apply the migration or alter production configuration. Validate the full migration chain with `cd backend && npm run db:verify` before applying it through the deployment process. Platform settings add no environment variables; current security and AI provider controls remain environment-managed. See [Platform Settings](PLATFORM_SETTINGS.md) for supported runtime behavior, API routes, and restart requirements.

### Free trials and the active-plan prerequisite

Migration `0049` adds `businesses.subscription_required` and flips its column default to `true`. Businesses that already exist keep `false` and stay unmetered; **every business created afterwards must have a serviceable subscription or it is refused AI service (`SUBSCRIPTION_INACTIVE`, fail-closed).** Automatic trials supply that subscription only when all of the following hold:

1. At least one **active** subscription plan exists (Super Admin, Billing).
2. Super Admin, Free Trials: automatic trials are **enabled**, a **valid duration (1-90 days)** is saved, and that **active plan is selected**.
3. The backend that serves registration includes the trial code (migration and code ship together; the Render pre-deploy command migrates first).

If any item is missing, registration still succeeds but the new business is blocked until an administrator assigns a trial or plan. The Free Trials page shows a warning in that state. Before deploying the migration, pause customer business creation (Platform Settings, Registration, *New business registration*; this gates `POST /auth/register` and `POST /businesses`, not platform-admin account creation), configure the plan and trial settings, then resume. The development seed `db:seed:staff` creates unmetered businesses (it refuses production), and `demo:seed` reports the demo tenant's trial state and prints a warning when it cannot be served.

## 5. Backups, Restore Drill, and Rollback

- **PostgreSQL Backups:** Enable automated daily snapshots (and PITR on paid tiers) in Render Postgres. Before risky migrations, take a manual `pg_dump --format=custom --no-owner --no-privileges` snapshot.
- **Qdrant Backups:** Use Qdrant Cloud collection snapshots before re-indexing or deleting tenant data.
- **Restore Drill Procedure (verified locally in `13.04`):**
  1. Take a logical dump (`pg_dump`) of the database.
  2. Restore into a clean target database/schema (`psql` / `pg_restore`).
  3. Run `npm run db:verify` on the restored database to confirm all 32 migrations and checksums match (`pending=0, isolatedSchema=ok`).
- **Application Rollback:**
  - **Render:** Trigger **Rollback to previous deploy** in the Render Dashboard. Because migrations are forward-only and backward-compatible within a release window, the previous container continues serving against the migrated schema.
  - **Vercel:** Use **Instant Rollback** in the Vercel Dashboard to restore the previous immutable frontend deployment.
  - **Migration `0049`:** the previous backend container is compatible with the migrated schema (it ignores the new column and tables). Schema recovery options and the approval gate are in the [trial runbook](TRIAL_ROLLOUT_RUNBOOK.md#recovery).

## 6. Protected Delivery and Budget Measurements

- **Protected Delivery:** TLS termination at Render/Vercel edges; `X-Powered-By` disabled; `AI_INTERNAL_AUTH_SECRET` HS256 short-lived tokens between `backend` and `ai-backend`; non-root container users (`uid=1000` Node, `uid=100` Python); PostgreSQL RLS (`0032_enable_tenant_rls.sql`); SSRF-pinned webhook delivery with `WEBHOOK_ALLOW_LOOPBACK_TARGETS=false`.
- **Agreed Budget / Resource Baseline:**
  - Render Free/Starter Web Services: 512 MB RAM (sufficient for `backend` and `ai-backend` with `uvicorn` single worker; free tier spins down after 15 min idle, causing ~15–30 s cold starts).
  - Vercel Hobby/Pro: static CDN hosting for `website/` (`~268 kB` JS + `252 kB` widget IIFE) and `dashboard/` (`~537 kB` JS).
  - Qdrant Cloud Free Tier: 1 GB cluster (sufficient for MVP knowledge chunks and semantic cache).
  - Gemini Free Tier: subject to RPM/TPM rate limits (`429 AI_RATE_LIMITED` observed after ~10 rapid calls in `12.03`); upgrade to paid tier for public demo traffic.
