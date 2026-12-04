# Platform Settings (Phase 14.12)

Platform settings are available to active Platform Admins in the Super Admin Dashboard. Tenant roles cannot read or modify them. The APIs use the existing `/api/v1/platform/*` authentication, authorization, and CSRF middleware.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/v1/platform/settings` | Overview and all ten categories |
| `GET` | `/api/v1/platform/settings/:category` | One category |
| `PATCH` | `/api/v1/platform/settings/:category` | Update allowlisted editable settings |
| `GET` | `/api/v1/platform/settings/:category/history` | Recent category history (default 50, max 100) |
| `POST` | `/api/v1/platform/settings/:category/reset` | Restore editable category values to safe defaults |

Update bodies contain `settings` and a required `reason`. Reset bodies require `confirmation: "RESET"` and a reason. Changes are written in one database transaction to `platform_settings`, `platform_setting_history`, and `platform_audit_logs`. History contains safe previous and next values, actor, timestamp, request ID, and reason. No secrets are configurable or returned.

## Runtime-managed values

| Category | Setting | Safe default | Runtime effect |
| --- | --- | --- | --- |
| General | Platform display name | `OnusSync` from shared branding | Returned by public `GET /api/v1/branding` |
| General | Support email | `onussync@gmail.com` | Returned by public `GET /api/v1/branding` |
| General | Support website URL | Empty | Returned as `null` until configured |
| General | Maintenance mode | Off | Blocks `/api/v1/businesses/*` with `503`; platform administration, authentication, health, and public widget routes stay available |
| General | Maintenance announcement | “The platform is temporarily undergoing maintenance.” | Returned in the maintenance error response |
| Registration | New business registration | Enabled | Disabling rejects both customer creation paths with `403 BUSINESS_REGISTRATION_DISABLED`: public self-registration (`POST /api/v1/auth/register`) and additional businesses (`POST /api/v1/businesses`). Platform-admin account creation (`POST /api/v1/platform/accounts`) is not affected. Existing sign-in, membership access, and tenant operations stay available |
| Widget | Global widget availability | Enabled | Disabling returns `503` from public widget endpoints, including active visitor sessions. Sessions remain valid until normal expiry if availability is restored before expiry |
| Billing | Subscription creation | Enabled | Disabling rejects new subscription creation. Existing subscriptions and billing records are unchanged |
| Billing | Trial availability | Enabled | Disabling stops platform admins from manually assigning a trial (including trial days on a new subscription). It does not affect automatic trials, extensions, or existing trials |
| Billing | Automatic free trial | Enabled | Each business created afterwards receives a free trial in the same transaction, only when an active plan is selected and the duration is valid. Existing businesses and trials are never changed. Without an active plan the new business is created but refused AI service until a trial or plan is assigned (see the [trial runbook](TRIAL_ROLLOUT_RUNBOOK.md)) |
| Billing | Automatic trial duration (days) | 14 | Whole days from 1 to 90 for trials created from now on |
| Billing | Automatic trial plan | None | An active subscription plan. Managed on the Super Admin Free Trials page, which warns when none is usable |

Settings are cached per backend process for up to five seconds. A successful update or reset immediately invalidates the cache on the process handling that request; other backend replicas may retain the old value for at most five seconds. Public branding uses a five-second HTTP cache lifetime.

If the settings database is unavailable or migration 0036 has not been applied, `GET /api/v1/branding` falls back to the shared build-time branding object so the public branding endpoint remains available. Runtime enforcement paths still fail closed when settings cannot be read.

## Read-only and environment-managed values

The UI includes all ten requested categories. Controls without a real runtime consumer are read-only and explain the missing dependency. In particular:

- Tenant plan, quota, and status defaults are not changed because tenant onboarding does not consume a central defaults record. Plans and subscriptions retain their current snapshots.
- AI provider credentials and selection remain with the AI backend/environment. Provider status does not expose API keys. Assistant-specific model settings are not overwritten.
- Widget theme, templates, and session limits remain installation-specific or environment-managed. Only global availability is runtime-editable.
- Email delivery is not configured in the backend, so sender controls and notification preferences are unavailable. No delivery capability is claimed.
- Session lifetime, login rate limits, CORS origins, cookie security, and CSRF behavior remain environment/code-managed. CORS origin values and secrets are withheld. Environment changes may require restart or deployment.
- API and webhook availability reflect existing routes. No API rate-limit or gateway controls are invented.
- Billing is manual. No live gateway, payment collection, or configurable invoice numbering is reported.

## Defaults, deployment, and migration

Database defaults are safe code-level defaults and are not inserted as stored overrides. Values persist only after an admin changes them. Reset removes category overrides and writes audit history for each changed value. Read-only and environment-managed settings cannot be reset.

Schema is introduced by forward migration `0036_create_platform_settings.sql`; prior migration files remain unchanged. The migration is **not applied by this implementation**. Before deployment, run `cd backend && npm run db:verify` against the intended development/staging setup, then apply migrations through the approved deployment process. This change adds no environment variables. No production configuration, database, or service is changed automatically.

## Security notes and Phase 14.11 dependency

All writes require Platform Admin authorization, CSRF, allowlisted keys, type validation, URL/email validation, and an audit reason. Category reset requires explicit confirmation. Runtime toggles fail closed when the settings database is unavailable. Tenant RLS role access to settings and history is revoked by the migration.

The progress record available at implementation time documents Phase 14.02–14.03 but does not establish completion of Phase 14.11. Existing authentication, CSRF, rate limiting, session, cookie, and CORS controls were inspected and are shown read-only; this phase does not weaken or edit them. Confirm Phase 14.11 completion separately before making additional security-default changes.
