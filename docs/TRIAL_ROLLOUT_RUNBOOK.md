# Free Trial Rollout and Recovery Runbook

Applies to migration `0049_create_tenant_trials.sql` and the trial code (Phases 1-3). For the general
deployment process see [DEPLOYMENT.md](DEPLOYMENT.md). This runbook is **a plan, not an approval**:
nothing here should be run against production until the release owner has signed off each gate.

## What changes in production

| Item | Before | After |
| --- | --- | --- |
| Schema | up to `0048` | adds `tenant_trial_claims`, `tenant_trial_events`, `businesses.subscription_required` |
| Existing businesses | no subscription = unmetered | **unchanged** (`subscription_required = false`) |
| Businesses created afterwards | unmetered | `subscription_required = true`: need a serviceable subscription or are refused (`SUBSCRIPTION_INACTIVE`) |
| New-business trial | none | automatic trial (14 days by default) **only if** an active plan is selected |

State observed by a read-only check on 2026-12-04: 47 migrations applied (`0001`-`0048`, intentional gap at
`0039`), no checksum drift, `0049` pending; 3 businesses, **0 subscriptions, 0 active plans**; 1 platform
admin. Re-check before the rollout: the database may have moved.

**Pinned migration checksum (SHA-256):** `e2c5aa5717cede11bf1908c4928e19a2e207060a222a96f57939f32a55ba430d`.
A different value means the file changed after review; stop.

## Why the order matters

- The new entitlement code selects `businesses.subscription_required`. New code against an un-migrated
  database fails on every AI request. **Migrate first, then run the new code.** Render's
  `preDeployCommand: npm run db:migrate` already does this per deploy.
- Old code against the migrated database is fine (it ignores the column), **but** a business created by an old
  instance defaults to `subscription_required = true` with no trial, and is blocked once the new code serves.
- With no active plan, the automatic trial is skipped and the new business is blocked. Production has no plan today.

Therefore: **pause customer business creation, make a plan exist, deploy, configure, verify, resume.**

## Gates (all must be true before starting)

1. A trial-only commit has been reviewed and merged by the release owner (no unrelated changes ride along).
2. `sha256sum backend/database/migrations/0049_create_tenant_trials.sql` equals the pinned value above.
3. CI is green for the trial test files (see the commit's test list). Known unrelated failure:
   `migrations.integration.test.mjs` "expected tables, indexes, and tracking constraints exist" fails at `HEAD`
   because its expected index list lacks the Web SDK (`0048`) indexes. Fix it separately or knowingly accept it.
4. A restore point exists (Neon branch or a fresh `pg_dump --format=custom --no-owner --no-privileges`), and the
   Neon restore window for the project is confirmed.
5. The deployment target and role are the intended ones; the operator can read production read-only.
6. An owner is on hand to run the steps and to decide on a rollback.

## Rollout

Every step that changes production is an **operator action requiring explicit approval**.

1. **Pause customer business creation.** Super Admin, Platform Settings, Registration, turn off *New business
   registration* with a reason. Verify: `POST /api/v1/auth/register` returns `403 BUSINESS_REGISTRATION_DISABLED`.
   (Platform-admin account creation stays available.) The old code already enforces this setting.
2. **Create an active plan** in Super Admin, Billing (existing feature). Note its name; it will be the trial plan.
3. **Deploy the backend** (Render). The pre-deploy command applies `0049` atomically before traffic moves; a failed
   migration applies nothing and the old container keeps serving.
4. **Verify the migration read-only** (SQL below): 48 versions applied through `0049`, the checksum matches, the two
   tables and the column exist, the 3 existing businesses still have `subscription_required = false`.
5. **Deploy Super Admin** (Vercel). It needs the new backend routes.
6. **Configure trials** in Super Admin, Free Trials: select the active plan, set the duration (default 14, allowed
   1-90), enable automatic trials, save with a reason. The page must show **no warning**.
7. **Smoke test** with registration still paused: create a platform-admin account for a throwaway business; it
   must show an *Automatic* trial under Free Trials and be able to run a chat turn.
8. **Resume customer business creation**, then create one real or test registration and confirm it gets a trial.
9. **Blocked-tenant check** (SQL below) must return no rows, or each row must be given a trial or plan.
10. Deploy `dashboard/` and `website/` last if they changed.

**Stop and recover if:** the migration fails, the Free Trials page keeps a warning, the smoke test has no trial,
or the blocked-tenant query returns rows you cannot fix with a manual assignment.

## Read-only verification SQL

Use a read-only session (`BEGIN READ ONLY; ... ROLLBACK;`).

```sql
-- Migration state
SELECT count(*) AS applied, max(version) AS latest FROM schema_migrations;      -- 48 / 49
SELECT checksum FROM schema_migrations WHERE version = 49;                      -- pinned value
SELECT to_regclass('tenant_trial_claims'), to_regclass('tenant_trial_events');  -- both non-null
SELECT column_default FROM information_schema.columns
 WHERE table_name = 'businesses' AND column_name = 'subscription_required';     -- true

-- Legacy tenants untouched
SELECT subscription_required, count(*) FROM businesses GROUP BY 1;

-- Blocked tenants: required, but no serviceable subscription
SELECT b.id, b.name, b.created_at
  FROM businesses b
 WHERE b.subscription_required
   AND NOT EXISTS (SELECT 1 FROM tenant_subscriptions ts
                    WHERE ts.business_id = b.id AND ts.status IN ('trialing', 'active', 'past_due'));
```

## Recovery

**Migration fails during deploy.** All pending migrations run in one transaction, so nothing is applied. Fix the
cause and redeploy. No data action is needed.

**Application problem after the migration.** Use *Rollback to previous deploy* in Render. The previous container
works against the migrated schema. Note that businesses created while the old code runs get
`subscription_required = true` and no trial; assign them a trial from Super Admin before redeploying the new code.

**Tenants blocked after deploy.** Free Trials, *Assign trial* (or Billing, assign a subscription) for each row from
the blocked-tenant query. If automatic trials were mis-set, fix the settings; existing trials are never changed.

**Wrong settings saved.** Change them in Free Trials (audited). Settings affect only businesses created afterwards.

**Need to undo the schema.** Prefer a forward-fix migration (`0050_*`) over editing history. Migrations are
immutable once applied, and `schema_migrations` must not be edited without explicit approval. If a full revert is
unavoidable and approved, only do it **after rolling the code back** and **before any real trial data matters**
(it destroys claim and history rows):

```sql
-- REQUIRES EXPLICIT APPROVAL. Run in one transaction, after code rollback.
BEGIN;
DROP TABLE tenant_trial_events;
DROP TABLE tenant_trial_claims;
ALTER TABLE businesses DROP COLUMN subscription_required;
DELETE FROM schema_migrations WHERE version = 49;
COMMIT;
```

**Data loss or corruption.** Restore from the Neon branch or point-in-time restore taken in gate 4, then re-run
`db:verify` against the restored copy before pointing the app at it.

## Seeds and demo data

- `npm run db:seed:staff` (development only; refuses `NODE_ENV=production`) creates businesses with
  `subscription_required = false`, so seeded development tenants stay unmetered.
- `npm run demo:seed` creates the demo business through the staff API. It prints a `subscription:` line and an
  `ATTENTION` note when the demo cannot be served. Configure automatic trials first, or assign a trial or plan to the
  demo business. A trial ends; give the long-lived demo a plan.
- Existing tests that insert businesses directly use `tests/helpers/legacy-tenant-defaults.mjs` to model pre-`0049` tenants.
