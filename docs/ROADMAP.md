# OnusSync Incremental Implementation Roadmap

Status: reorganized backend-first, AI-first plan (27 November 2026). This plan preserves all existing requirements (`FR-01`–`FR-16`), verified foundations, architecture boundaries, technology stack, and pending features. Completed status is recorded only where verified in [PROGRESS.md](PROGRESS.md); incomplete work remains explicitly marked as pending. The separately appearing `dashboard/` scaffold was inspected and reconciled with `packages/branding/` in Step `11.01` (verified in [PROGRESS.md](PROGRESS.md)).

## Execution rules

Each numbered row is a separately approved step, not authorization to implement an entire phase. Read `AGENTS.md`, inspect current files, agree on the step's scope, explain commands/dependencies/files, implement only that scope, verify it, record evidence and learning separately, then stop. Later requirements may refine this plan with approval.

Dependencies refer to step IDs. Within each phase, steps run in listed order unless stated otherwise. Because backend persistence and tenancy (`Phase 04`) were implemented and verified before completing the remaining Phase 02/03 AI integration steps, the remaining roadmap follows a **backend-first, AI-first, dependency-based learning sequence**: internal service authentication, LLM integration, document ingestion, RAG, LangChain, LangGraph, Agentic AI, MCP, and observability/evaluation precede frontend applications (`Phase 11` and `Phase 12`). Optional Phases 14 and 15 are not prerequisites for the interview MVP.

Use mocked providers and synthetic data for deterministic tests. Keep unexposed internal services on loopback and enforce authentication/tenant checks at every boundary. Tests accompany behavior from the first service step; Phase 13 strengthens delivery checks rather than postponing testing until the end.

## Phase 00 — Foundation and design (Verified)

| Step | Deliverable | Dependency | Status & verification condition |
| --- | --- | --- | --- |
| 00.01 | Inspect workspace and create project instructions | None | **Verified** in [PROGRESS.md](PROGRESS.md) |
| 00.02 | Git, root directories, README, and ignore rules | 00.01 | **Verified** in [PROGRESS.md](PROGRESS.md) |
| 00.03 | Requirements, architecture, stack, roadmap, interview matrix, and progress | 00.02 | **Verified** in [PROGRESS.md](PROGRESS.md) |

## Phase 01 — Node.js business service foundation (Verified)

| Step | Deliverable | Dependency | Status & verification condition |
| --- | --- | --- | --- |
| 01.01 | Minimal Node.js, Express, and TypeScript setup with validated local configuration and a health route | 00.03 | **Verified** |
| 01.02 | Small route/service structure, request validation, safe error responses, correlation IDs, and shutdown handling | 01.01 | **Verified**: routing, validation, safe errors, shutdown, and `X-Request-Id` correlation IDs verified in `03.02` |
| 01.03 | Select proportionate test tooling and establish API tests | 01.02 | **Verified** using Node.js native test runner |

## Phase 02 — Python AI service foundation (Verified)

| Step | Deliverable | Dependency | Status & verification condition |
| --- | --- | --- | --- |
| 02.01 | Minimal FastAPI setup with typed settings and health route | 01.03 | **Verified** |
| 02.02 | Validated AI request/response contract and safe errors | 02.01 | **Verified** in `03.02` (`/api/v1/internal/respond`, `413`/`422`/`504` safe error guards, mock mode without LLM) |
| 02.03 | Minimal Python test tooling and async boundary checks | 02.02 | **Verified** in `03.02` (`unittest` suite, `run_cpu_bound` thread offloading, `run_with_deadline` cancellation) |

## Phase 04 — PostgreSQL, tenancy, and business configuration (Verified ahead of AI integration)

| Step | Deliverable | Dependency | Status & verification condition |
| --- | --- | --- | --- |
| 04.01 | PostgreSQL pool, migration runner (`schema_migrations`), and core tenant, user, membership, and location schema (`0001`–`0005`) | 01.03 | **Verified** against Docker PostgreSQL |
| 04.02 | Staff sessions, owner/operator permissions, CSRF protection, lockouts, and tenant-aware access layer (`0006`–`0008`) | 04.01 | **Verified** |
| 04.03 | Business profile and location CRUD, IANA timezone and opening-hours validation, and soft-archival (`0009`–`0010`) | 04.02 | **Verified** (`FR-01`, `FR-03`) |
| 04.04 | Versioned assistant configuration, tool scopes, knowledge visibility, and centralized branding in `packages/branding/` (`0011`–`0012`) | 04.03 | **Verified** (`FR-04`) |
| 04.05 | Persistent conversation/message records and retention/deletion contract (`0013`–`0015`) | 04.04 | **Verified** (`FR-08`); automated retention purge job, cross-store cleanup, RLS (`13.01`), and visitor sessions (`12.01`) remain deferred |

PostgreSQL isolation is enforced in application queries and composite foreign keys. Row-level security is added and verified before public release in `13.01`.

## Phase 03 — Internal service auth, AI contracts, and Google Gemini (Verified)

| Step | Deliverable | Dependency | Verification / exit condition |
| --- | --- | --- | --- |
| 03.01 | Secure internal service authentication between Node.js and FastAPI, validated auth configuration, short-lived scoped tokens with expiration, and safe error handling | 02.01 and explicit approval | **Verified** in [PROGRESS.md](PROGRESS.md) |
| 03.02 | Private Node-to-FastAPI AI request/response contract, request correlation IDs across both services (completing `01.02`), scoped delegation fields, deadlines, and FastAPI async-boundary checks (completing `02.02` and `02.03`) | 03.01 | **Verified** in [PROGRESS.md](PROGRESS.md) |
| 03.03 | Direct Google Gemini generation adapter, prompt versioning, output/usage validation, and Node.js backend AI turn orchestration connected to persisted conversations/assistants | 03.02 and 04.05 | **Verified** in [PROGRESS.md](PROGRESS.md) (mocked SDK tests; live-model smoke test verified in `03.04`) |
| 03.04 | Explicit synthetic-data live-model smoke test and small baseline | 03.03 plus configured server-only credentials | **Verified** in [PROGRESS.md](PROGRESS.md) (`gemini-3.5-flash-lite` 2-turn baseline, token usage, latency, and `grounded: false` recorded) |

No general provider factory or second provider is required. This backend-only integration does not authorize public widget chat.

## Phase 05 — Documents, ingestion, and chunking (Backend + AI Worker) (Verified)

| Step | Deliverable | Dependency | Verification / exit condition |
| --- | --- | --- | --- |
| 05.01 | Text/Markdown upload metadata and bounded text storage with version/state transitions (`FR-05`) | 03.04 | **Verified** in [PROGRESS.md](PROGRESS.md) (size/type/encoding/tenant-access tests; upload not marked indexed prematurely) |
| 05.02 | Durable PostgreSQL job records through Node.js; Python leases/processes jobs via authenticated internal callbacks | 05.01 | **Verified** in [PROGRESS.md](PROGRESS.md) (restart, lease expiry, duplicate delivery, retry, and failed-job recovery) |
| 05.03 | Versioned normalization/chunking, source metadata, and backend processing-status endpoints | 05.02 | **Verified** in [PROGRESS.md](PROGRESS.md) (boundary/overlap tests and deterministic UUIDv5 chunk IDs) |

## Phase 06 — Embeddings, Qdrant, semantic search, and grounded RAG (Verified)

| Step | Deliverable | Dependency | Verification / exit condition |
| --- | --- | --- | --- |
| 06.01 | Select embedding model/dimensions and create versioned Qdrant indexing path | 05.03 | **Verified** in [PROGRESS.md](PROGRESS.md) (vector compatibility, idempotent upserts, mandatory tenant/audience/version filters, failed-index tests) |
| 06.02 | Query embedding and scoped semantic search with candidate validation | 06.01 | **Verified** in [PROGRESS.md](PROGRESS.md) (cross-tenant, inactive-version, and forbidden-visibility candidates excluded) |
| 06.03 | Explicit RAG prompt, citations, output validation, and abstention | 06.02 | **Verified** in [PROGRESS.md](PROGRESS.md) (supported/unsupported questions, valid citations, retrieved injection, dependency-outage cases) |
| 06.04 | Document replace/delete, source validation, cache invalidation contract, and cleanup retries | 06.03 | **Verified** in [PROGRESS.md](PROGRESS.md) (superseded/deleted knowledge stops answering immediately; `vector_cleanup_jobs` & `knowledgeEpoch`) |

Keep a small local evaluation dataset from `06.02` onward. Hosted evaluation tooling follows in Phase 10; quality checking does not wait for it.

## Phase 07 — LangChain, deterministic business operations, and tool calling (Verified)

| Step | Deliverable | Dependency | Verification / exit condition |
| --- | --- | --- | --- |
| 07.01 | Introduce only useful LangChain model/retrieval/tool primitives inside `ai-backend/` | 06.04 | **Verified** in [PROGRESS.md](PROGRESS.md) (compared against direct RAG baseline from `06.03`; retained abstractions documented) |
| 07.02 | Node.js lead capture with consent, fixed appointment slots, and pending booking requests (`FR-09`) | 07.01 | **Verified** in [PROGRESS.md](PROGRESS.md) (validation/idempotency tests, tenant/resource/slot constraints, no unapproved final booking) |
| 07.03 | Gemini function schemas and read-only availability tool (`FR-11`) | 07.02 | **Verified** in [PROGRESS.md](PROGRESS.md) (unknown tool, malformed arguments, foreign resources, loop limits, and tool timeout tests) |
| 07.04 | Tool proposals for consented lead capture and pending booking creation | 07.03 | **Verified** in [PROGRESS.md](PROGRESS.md) (policy/schema validation, independent consent check, idempotency, no booking confirmation before Phase 08) |

Function calling proposes an operation; business execution remains deterministic Node.js code.

## Phase 08 — LangGraph, memory, and human-in-the-loop approvals (Backend)

| Step | Deliverable | Dependency | Verification / exit condition |
| --- | --- | --- | --- |
| 08.01 | One bounded intent/retrieve/tool-proposal LangGraph workflow with explicit state and decision summaries (`FR-12`) | 07.04 | **Verified** in [PROGRESS.md](PROGRESS.md) (branch tests, max steps/time/tool calls, and deterministic fallback verified) |
| 08.02 | Tenant/conversation-scoped checkpoints and bounded short-term message memory | 08.01 | **Verified** in [PROGRESS.md](PROGRESS.md) (PostgreSQL `langgraph_checkpoints` schema, least-privilege role, restart/resume, turn leases, cleanup retries, and grounding fix verified) |
| 08.03 | Durable approvals, authorized resume API, human handoff state transitions, operator reply API, explicit return-to-AI API, and transactional final booking (`FR-10`, `FR-13`) | 08.02 | **Verified** in [PROGRESS.md](PROGRESS.md) (backend + Phase 08 dashboard UI for approvals, capacity/cancellation, and handoffs verified locally) |

Long-term cross-session preferences and multi-agent teams remain optional in Phase 15. Planning/decision-making means observable bounded choices, not unbounded autonomous execution.

## Phase 09 — Redis, semantic caching, MCP, and asynchronous integrations

| Step | Deliverable | Dependency | Verification / exit condition |
| --- | --- | --- | --- |
| 09.01 | Shared Redis rate limits and scoped exact caching | 08.03 | **Verified** in [PROGRESS.md](PROGRESS.md) (tenant isolation, TTL, epoch invalidation, concurrent rate limits, singleflight, outage policy, and live benchmark tested) |
| 09.02 | Evaluate and add semantic caching for safe informational answers only | 09.01 | **Verified** in [PROGRESS.md](PROGRESS.md) (09.02a threshold evaluation; 09.02b off/shadow/active runtime with Qdrant candidates plus Redis values, guard signatures, epoch/citation invalidation, personalized/tool/multi-turn bypass, live benchmark) |
| 09.03 | One allowlisted MCP server and client adapter around existing Node.js operations (`FR-11`) | 09.02 | **Verified** in [PROGRESS.md](PROGRESS.md) (Node.js MCP server exposing only `lookup_availability`, Python MCP client adapter behind `AI_TOOL_TRANSPORT=direct` default; permission parity, `mcp:tools` scoped delegation with PostgreSQL re-authorization, malformed output, and server outage tested; live cross-SDK and LangChain/LangGraph end-to-end runs) |
| 09.04 | Versioned REST integration contract and durable outbound webhook delivery to a local mock receiver | 09.03 | **Verified** in [PROGRESS.md](PROGRESS.md) (migrations `0028`–`0030`; transactional outbox for `lead.created`/`booking.confirmed`, HMAC-signed `v1` envelope with stable `webhook-id`, leased worker with backoff/fencing, SSRF-pinned transport, rotation, redelivery, and failed-delivery status tested live) |

Use existing PostgreSQL job state for asynchronous work until measured needs justify a queue dependency. A local mock demonstrates SaaS integration patterns; real CRM/ERP OAuth credentials and external writes are future commercial scope.

## Phase 10 — LangSmith, evaluation, guardrails, and backend analytics

| Step | Deliverable | Dependency | Verification / exit condition |
| --- | --- | --- | --- |
| 10.01 | Redacted LangSmith traces for model, retrieval, graph, tool, and approval-resume operations (`FR-15`) | 09.04 | **Verified offline** in [PROGRESS.md](PROGRESS.md) (trace correlation, privacy review, and nonblocking telemetry failure tests against the production client configuration with an in-memory transport); live export to a LangSmith workspace pending user verification |
| 10.02 | Versioned evaluation dataset, reproducible experiments, and regression report | 10.01 and 06.02 baseline | **Verified offline** in [PROGRESS.md](PROGRESS.md) (`ai-backend/evaluation/quality/`: two-tenant `quality_eval_v1` dataset, deterministic offline runner over the production RAG/tool/cache pipelines, seven safety gates, committed offline baseline with regression check in the test suite, evaluator limits recorded); opt-in live Gemini run and LangSmith upload not executed |
| 10.03 | Strengthen guardrails from observed failures; measure latency/token/cost tradeoffs | 10.02 | **Verified offline** in [PROGRESS.md](PROGRESS.md) (evidence-based answer-support guard closes the 10.02 `fault-unsupported-claim` gap; system-prompt leak guard; retrieved-content injection filter on direct/LangChain/LangGraph paths; `quality_eval_v2` adversarial, cross-tenant, timeout, and tool-loop cases with 10 safety gates; quality and latency/token/cost release budgets in `budgets.py`; v1 artifacts frozen by SHA-256); live Gemini false-abstention rate not yet measured |
| 10.04 | Tenant-scoped analytics backend API (`FR-14`) | 10.03 | **Verified** in [PROGRESS.md](PROGRESS.md) (`GET /businesses/:businessId/analytics/summary`: counts for visitor conversations, leads, bookings, handoffs, AI responses/tokens/latency, and tool/webhook/ingestion failures agree with a two-tenant fixture; playground excluded by default; no content, contact details, or traces exposed; no migration). AI cost and failed-AI-request counts are reported as unavailable, not estimated |

Input limits, permission checks, groundedness checks, and approvals start in earlier phases. This phase consolidates evidence; it does not introduce safety for the first time.

## Phase 11 — React dashboard and staff interfaces (Frontend)

| Step | Deliverable | Dependency | Verification / exit condition |
| --- | --- | --- | --- |
| 11.01 | Inspect and reconcile existing `dashboard/` scaffold with shared `packages/branding/`, accessible shell, and approved build tooling | 10.04 | **Verified** in [PROGRESS.md](PROGRESS.md) (single layout route and route-config titles; branding type/runtime/`index.html` from the shared package with validated `/branding` fallback; skip link, route-change focus, hidden/inert-aware mobile drawer; build/type check, lint, 62 unit and 36 mocked Chromium tests). No new dependencies |
| 11.02 | Sign-in, business/location/assistant forms, and document upload/processing-status management connected to Node.js | 11.01 | **Verified (mocked API)** in [PROGRESS.md](PROGRESS.md) (`ProtectedRoute` Retry fixed; proactive expiry re-check at `session.expiresAt`; mid-session 401s end only the current session, once; business save confirmation, effect-driven profile Retry; no false empty states after load failures; automatic ingestion-status polling with silent detail refresh; upload validation vs. server failure; 65 unit and 47 mocked Chromium tests). Live database suites not run. No new dependencies, endpoints, or backend changes |
| 11.03 | Grounded staff-only playground (`FR-06`), operator approval/handoff UI, and tenant analytics summary UI | 11.02 | **Verified (mocked API)** in [PROGRESS.md](PROGRESS.md) (citation allowlist with "Sources unavailable" fallback, identifier-only trace reference, grounded/abstained/unavailable/failed states; approval labels for pending/approved-confirmed/rejected-denied/expired/cancelled with single-flight decisions and conflict reload; explicit AI-paused state during handoff or pending approval and no handoff bypass through the status selector; analytics panel with date-range validation, empty state, and "Unavailable" for cost and failed AI requests; 78 unit and 14 new mocked Chromium tests). Live database suites not run. No new dependencies, endpoints, or backend changes; one backend defect reported (unrestricted status `PATCH`), fixed in the approved follow-up below |

**Follow-up fix (approved after 11.03, 1 December 2026): conversation status transitions.** **Verified** in [PROGRESS.md](PROGRESS.md). `PATCH /conversations/:id` now allows only `active ↔ closed` and `pending_human`/`human_active` → `closed` (same status = idempotent no-op); other transitions return `409 INVALID_STATUS_TRANSITION`. Closing `human_active` is limited to the owner or the assigned operator (`403` otherwise), checked inside the locked transaction. Closing ends open handoffs (`pending` → `cancelled`, `accepted` → `resolved`) and cancels pending approvals in the same transaction. No migration; 214 backend tests (211 passed, 3 opt-in Redis skipped), dashboard unit/mocked/live suites passed.

## Phase 12 — Chat widget and synthetic demo website (Frontend)

| Step | Deliverable | Dependency | Verification / exit condition |
| --- | --- | --- | --- |
| 12.01 | Installation configuration and scoped visitor-session API (`FR-07`) | 11.03 | **Verified** in [PROGRESS.md](PROGRESS.md) (migration `0031`: `widget_installations`, `visitor_sessions`, `conversations.visitor_session_id`; owner-managed installations with normalized origin allowlists; public `/api/v1/widget` API with its own CORS, origin-bound opaque bearer tokens stored as hashes, session-owned conversations, PostgreSQL quotas, public-knowledge-only and tool-free visitor turns; 8 unit tests and 11 live subtests covering copied ID, forged/expired/revoked token, ownership, origin, quota, and public knowledge). Visitor consent/lead/booking/handoff actions not included |
| 12.01b | Visitor backend capabilities: visitor handoff request, idempotent visitor messages during a handoff, consented lead capture and booking requests with a visitor actor (staff approval still required) | 12.01 | **Verified** in [PROGRESS.md](PROGRESS.md) (no migration; visitor tool allowlist `lookup_availability`/`request_lead_capture`/`request_appointment_booking` ∩ assistant tools; no staff identity on visitor-created records; conversation-scoped visitor idempotency keys; approval resume now runs in the visitor context; 11 unit tests and 6 new live subtests for ownership, consent, idempotency, quota, and unauthorized tools) |
| 12.02 | Minimal React widget (`chat-widget/`) with accessible chat, citations, consent, handoff, and booking status | 12.01 | **Verified** in [PROGRESS.md](PROGRESS.md) (new `chat-widget/` package pinned to the dashboard's versions (approved install); single ASCII-only IIFE bundle in an open Shadow DOM; framework-free `ChatController`; exact consent text; handoff, operator-reply polling, booking status; session renewal; 20 unit, 10 mocked Chromium, 1 live Chromium test against the compiled backend) |
| 12.03 | Live product demo: the existing TuneOnus website (`website/`, ai.tuneonus.com) embedding the widget, with a synthetic TuneOnus tenant (scope changed by the user from a separate `demo-website/`) | 12.02 | **Verified locally** in [PROGRESS.md](PROGRESS.md) (env-gated website embed; idempotent API-only TuneOnus seed with five public documents and one staff-only document; `run_once` ingestion runner; approved backend fix so booking decisions reach the visitor without LangGraph; website live test 8/8; seed test 6/6; real-Gemini runs with recorded misses). Not deployed: the public site needs a deployed backend and AI service (Phase 13) |

Streaming is optional after a reliable completed-response path; if approved, verify disconnects, partial answers, cancellation, and that actions cannot be confirmed from partial text.

## Phase 13 — Testing, Docker, CI/CD, and deployment

| Step | Deliverable | Dependency | Verification / exit condition |
| --- | --- | --- | --- |
| 13.01 | Consolidate API/contract/end-to-end tests, PostgreSQL RLS defense in depth, automated retention/cross-store deletion, and security checks (`FR-16`) | 12.03 | **Verified** in [PROGRESS.md](PROGRESS.md) (migration `0032` RLS + `onussync_tenant_app`, `runWithTenantRls`, `runRetentionPurgeOnce` + `retention.worker.ts`, adversarial RLS/retention/secrets suites, consolidated frontend/backend checks) |
| 13.02 | Approved service Dockerfiles and local multi-service setup | 13.01 | **Verified** in [PROGRESS.md](PROGRESS.md) (`HOST` env binding, `backend/Dockerfile`, `ai-backend/Dockerfile`, `.dockerignore`, `compose.yaml` `app` profile, non-root users, and `/api/v1/health` container smoke tests) |
| 13.03 | GitHub Actions checks and reproducible build artifacts | 13.02 | **Verified** in [PROGRESS.md](PROGRESS.md) (`.github/workflows/ci.yml` with `contents: read`, PostgreSQL 17 service, backend/ai-backend/frontend/Docker jobs, and build artifact uploads; live GitHub runner execution pending push) |
| 13.04 | Choose one deployment target and document staging, migrations, backups, rollback, and protected delivery | 13.03 | **Implemented** in [PROGRESS.md](PROGRESS.md) (`render.yaml`, `dashboard/vercel.json`, [DEPLOYMENT.md](DEPLOYMENT.md), `pg_dump`/`psql` restore drill; `db:verify` flagged `0032` checksum drift awaiting user approval to sync or re-apply) |
| 13.05 | Review MVP acceptance evidence and learning evidence independently | 13.04 | **Verified** in [PROGRESS.md](PROGRESS.md) (`FR-01`–`FR-16` acceptance review, evaluation summary, and explicit non-production-readiness / learning-status boundaries recorded) |

Publishing/deploying requires approval of the concrete result. Do not deploy merely because it appears on this roadmap. AWS, Azure, and Google Cloud are comparison topics until one target is selected; Kubernetes is not required.

## Phase 14 — Optional commercial applications

| Step | Deliverable | Dependency | Verification / exit condition |
| --- | --- | --- | --- |
| 14.01 | Public product website (`website/`) with approved content, responsive UI, and onboarding entry | 13.05 and commercial scope approval | Branding, accessibility, rendering/search needs, and claims reviewed against actual capabilities |
| 14.02 | Separate platform-admin permissions and audited operational APIs | 14.01 | **Verified** in [PROGRESS.md](PROGRESS.md) (migration `0034`, `platform_admins` + `platform_audit_logs` + `businesses.status`, `requirePlatformAdmin`, `/api/v1/platform/*` directory/suspend/activate/overview/audit-logs APIs, boundary & RLS tests) |
| 14.03 | Minimal super-admin UI (`super-admin/`) for approved operations | 14.02 | **Verified** in [PROGRESS.md](PROGRESS.md) (standalone Vite/React/TS app in `super-admin/` using `/api/v1/platform/*`, CSRF protection, no staff auth or transcript endpoints, `typecheck`/`build`/`test` passed) |
| 14.04 | Select next commercial requirement from FR-01 through FR-16 | 14.03 | Separate acceptance scope for billing, connectors, calendars, enterprise controls, or other chosen feature |

## Phase 15 — Optional advanced learning experiments

These can be proposed independently after the interview MVP. Their order is not a production architecture commitment.

| Step | Deliverable | Dependency | Verification / exit condition |
| --- | --- | --- | --- |
| 15.01 | Compare one-agent workflow with a bounded two-role LangGraph workflow | 13.05 and explicit experiment approval | Measure quality, latency, token use, tool authority, and loop termination; retain only if useful |
| 15.02 | Consent-based, tenant-scoped long-term memory | 08.02, 13.05, and explicit scope approval | Provenance, correction, deletion, TTL, and no cross-tenant/session leakage |
| 15.03 | One real CRM/ERP/calendar integration using scoped OAuth 2.0 when appropriate | 09.04, 13.05, and provider-specific approval | Refresh/revocation, scopes, webhook signatures, idempotency, and external-write confirmation |
| 15.04 | Evaluate fine-tuning only for a measured problem not solved by prompts/RAG | 10.02 and explicit experiment approval | Data rights/privacy, baseline comparison, cost, and regression assessment before adoption |

CrewAI, AutoGen, alternative databases/providers, Django, .NET, and Kubernetes remain conceptual study topics rather than parallel implementations. Practice data structures and algorithms alongside each phase without expanding the product stack; see [JD coverage](JD_COVERAGE.md).

## Per-step evidence and learning

Record in [PROGRESS.md](PROGRESS.md): approved scope, changed files, commands/dependencies explained, checks executed and their results, known limitations, and the next proposed step. Track implementation as not started/in progress/verified separately from learning as not assessed/studied/demonstrated. Learning is demonstrated through explanation, a tradeoff discussion, and a small exercise or debugging walkthrough; generated documentation alone does not prove understanding.
