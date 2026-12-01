# OnusSync System Architecture

Status: proposed target architecture, not a deployed system. Phase 00 — Step 03, 27 November 2026. Foundation files and this documentation are the verified scope. A dashboard scaffold appeared during this step outside the documentation changes; it was inspected and reconciled in Step 11.01 (see [Dashboard application shell](#dashboard-application-shell-step-1101)).

## Design approach

Start with two modular services: Node.js for business operations and FastAPI for AI operations. Keep each internally simple; do not introduce a service per feature, an API gateway product, a message broker, or a general plugin platform. Add planned components only at the roadmap step that needs them.

The design decisions below are OnusSync proposals. They do not describe another product's internal architecture.

## Application and service responsibilities

| Component | Planned responsibilities | Boundary |
| --- | --- | --- |
| `website/` | Public product information and later onboarding entry points | No staff credentials, model keys, or direct database access |
| `dashboard/` | Business/location settings, assistant and knowledge configuration, playground, conversations, leads, bookings, approvals, and basic analytics | Node.js authorizes every operation; UI visibility is not access control |
| `super-admin/` | Future platform operations, tenant lifecycle, and tightly audited support access | Separate platform permissions; no implicit access to tenant transcripts |
| `chat-widget/` | Limited visitor chat, consent prompts, booking summaries, handoff requests, and human replies | Public installation ID is not a secret; visitor session grants narrow conversation access only |
| `demo-website/` | Synthetic demonstration business hosting the widget | No real customer data; uses the same public widget contract |
| `backend/` | Express API, staff/visitor authentication, tenant/role authorization, configuration, document lifecycle, conversations, leads, booking transactions, approvals, audit, analytics, integration credentials, and webhook delivery | Authoritative business policy and all business side effects |
| `ai-backend/` | FastAPI internal API, prompt assembly, Gemini calls, parsing/chunking, embeddings, retrieval, RAG, bounded workflows, MCP client use, evaluations, and redacted traces | Cannot bypass Node.js permissions or directly mutate business tables |
| `packages/` | Small shared contracts where justified and one public branding configuration | No secrets; Python configuration remains explicit rather than requiring a shared runtime |
| `infrastructure/` | Future Docker, CI/deployment documentation and configuration when approved | Empty at this stage |
| `docs/` | Requirements, architecture, decisions, roadmap, coverage, and progress | Describes intent separately from implemented evidence |

## Planned architecture diagram

All nodes are planned components; arrows show responsibilities, not existing connectivity. Optional integrations are introduced after the core path works.

```mermaid
flowchart TB
    subgraph Browser["Browser applications"]
        WEB["Public website"]
        DASH["Business dashboard"]
        ADMIN["Super-admin"]
        DEMO["Demo website"]
        WIDGET["Embedded chat widget"]
        DEMO --> WIDGET
    end
    subgraph Private["Private application and data boundary"]
        NODE["Node.js and Express - business API"]
        AI["FastAPI - AI API and LangGraph workflow"]
        PG[("PostgreSQL - authoritative records")]
        QD[("Qdrant - derived vectors")]
        REDIS[("Redis - cache and limits")]
        MCP["Allowlisted MCP server - business tool adapter"]
        NODE -->|"business reads and writes"| PG
        NODE -->|"authenticated AI requests"| AI
        AI -->|"authorized tool and job callbacks"| NODE
        AI -->|"filtered vector operations"| QD
        NODE -->|"rate limits and cache values"| REDIS
        AI -->|"exact and semantic cache values"| REDIS
        AI -->|"MCP client"| MCP
        MCP -->|"scoped business tools"| NODE
    end
    WEB -->|"public or onboarding API when added"| NODE
    DASH -->|"staff HTTPS API"| NODE
    ADMIN -->|"platform-admin HTTPS API"| NODE
    WIDGET -->|"visitor HTTPS API"| NODE
    AI -->|"server-side model and embedding calls"| GEMINI["Google Gemini API"]
    AI -.->|"redacted traces and evaluations"| SMITH["LangSmith"]
    NODE -.->|"future approved integrations"| EXT["CRM, calendar, or SaaS APIs"]
```

The MCP path is an adapter to the same Node.js business operations, not an independent authorization or write path. Plain tool calls use the direct AI-to-Node.js path first. LangChain is a Python integration layer within the AI service, not another network service. LangGraph controls workflow state in that service.

## Communication contracts

### Frontend to Node.js

- Use versioned HTTPS REST/JSON APIs for initial functionality, with validation, pagination, size limits, stable error codes, and request IDs. Start with a completed JSON response; add streaming only with an explicit contract for cancellation and partial output.
- The dashboard and super-admin require authenticated staff sessions. An initial plan is secure, HTTP-only cookie sessions with CSRF protection for cookie-authenticated writes. Final authentication implementation and dependency selection require approval in Phase 04.
- Widget installation IDs map to a server-controlled tenant/assistant/location configuration. A bootstrap endpoint issues a short-lived, narrowly scoped visitor token; it never exposes staff credentials. The token binds installation, tenant, assistant, session, and allowed conversation access.
- CORS/domain allowlists reduce unwanted browser use but are not identity checks. Apply server-side quotas, token validation, and conversation ownership checks even for allowed origins. A copied installation ID cannot grant private knowledge access.
- Distinguish public widget knowledge from staff-only knowledge. Enforce visibility in retrieval and source display, including in the playground when testing visitor mode.
- Implemented in `12.01`: staff manage `widget_installations` (assistant + normalized origin allowlist) under `/api/v1/businesses/:businessId/widget-installations`. The public `/api/v1/widget` API is mounted **before** the dashboard CORS allowlist with its own policy (any origin may preflight; credentials are never allowed). `POST /widget/sessions` checks the installation's status, the request `Origin`, a public-knowledge published assistant, and an hourly per-installation quota, then issues an opaque bearer token (SHA-256 hash stored in `visitor_sessions`, bound to that origin). Visitor conversations reference their `visitor_session_id`; every visitor query is filtered by tenant, session, and channel. Visitor turns reuse the staff turn core with a visitor policy: `public` scope only, no tools, `actorType = visitor`, `actorId` = session ID. Per-session conversation and turn quotas live in PostgreSQL, so they hold without Redis.
- Implemented in `12.01b`: visitor turns may use `lookup_availability`, `request_lead_capture`, and `request_appointment_booking` (intersected with the assistant's tools). Lead and booking execute only with the visitor's own consent, carry no staff identity (provenance is the visitor-owned conversation), and use conversation-scoped idempotency keys. Bookings still require staff approval, and the approval resume runs in the visitor's context. Handoff is a visitor action (`POST /widget/conversations/:id/handoff`), never a model decision on a visitor turn. During `pending_human`/`human_active` the visitor posts idempotent plain messages (`POST …/messages`, no AI call) that count against the same per-session quota.
- Implemented in `12.02` (`chat-widget/`): a single IIFE script renders the widget in an open Shadow DOM (CSS injected only there; base typography on an in-shadow root element so host CSS cannot leak in). A framework-free `ChatController` drives the `/api/v1/widget` calls; React only renders its state. The bearer token is sent only in the `Authorization` header (never in URLs, never logged, no cookies) and kept in tab-scoped `sessionStorage`. Server text is rendered as plain text. Consent shows the exact statement that is sent. Handoff replies and booking decisions arrive by polling. A 401 renews the session once. The bundle is ASCII-only because it is decoded with the host page's charset.
- Implemented in `12.03`: the public TuneOnus website (`website/`) embeds the widget through one env-gated component (`VITE_ONUSSYNC_INSTALLATION_ID`, `VITE_ONUSSYNC_API_URL`); without them the site is unchanged. Demo tenants are created only through the staff API (`backend/demo/tuneonus/seed.mjs`). Knowledge is indexed by the existing worker through `python -m app.modules.ingestion.run_once`. A booking decision without a LangGraph workflow appends one visitor-safe outcome message (no internal IDs, no staff reason), idempotent with the workflow-resume key.
- Proposed route families include `/api/v1/businesses`, `/assistants`, `/documents`, `/conversations`, `/leads`, `/appointments`, and `/approvals`; these are illustrative, not implemented endpoints.

### Node.js to FastAPI

- FastAPI is not a public browser API. Node.js verifies the caller, tenant membership or visitor scope, assistant, location, conversation ownership, and applicable quotas before making a private request.
- Send only the required tenant/assistant/location identifiers, conversation context, audience, active configuration and knowledge versions, allowed tool scopes, request ID, deadline, and message. Never send database credentials or let model output select a tenant.
- Use service authentication plus a short-lived signed delegation token carrying audience, expiry, and operation scopes. FastAPI validates the token and binds request fields to it. A tenant header by itself is not trusted. Use TLS outside local development and restrict network exposure.
- Define request/response schemas in both languages and use contract fixtures/tests to prevent drift; do not create a code-generation platform initially. Propagate correlation and idempotency IDs across callbacks.
- Return answer text, authorized source references, safe action results, and usage/error metadata. Node.js validates the response and verifies current resource access before persisting or returning it. Public responses must not expose internal prompts, credentials, or raw traces.
- Give each hop a deadline within the overall request budget. Retry only bounded transient operations that are safe or explicitly idempotent. Never retry business writes blindly.

### AI to business tools

The AI service receives only approved tool schemas. Gemini may propose a tool name and arguments; the server validates them. Node.js checks scoped service identity, tenant, caller authority, resource ownership, approval, business constraints, and idempotency before executing a side effect. Tool descriptions and model output do not grant privileges. Since Step 09.03, MCP can expose the read-only `lookup_availability` operation through this same controlled interface (opt-in; the direct path stays the default).

## Data ownership and persistence

| Store | Planned content and owner | Consistency / isolation rule |
| --- | --- | --- |
| PostgreSQL | Node.js owns tenants, global user identities and memberships, locations, assistant versions, bounded document text and chunks, ingestion jobs, conversations, leads, slots/bookings, approvals, and audit events | Authoritative transactions and relational constraints; tenant-owned queries and relationships are tenant-scoped |
| PostgreSQL workflow state | Python may later use a separately permissioned schema/role for LangGraph checkpoints and execution state | This role cannot modify business tables; checkpoint/thread lookup includes tenant and conversation ownership |
| Qdrant | Python owns embeddings plus minimal tenant, assistant, visibility, location, document/chunk version, and provenance metadata | Derived and rebuildable; mandatory filters and active-version checks on retrieval, update, and deletion |
| Redis | Node.js and Python use separate key namespaces for temporary counters, configuration/response cache, and semantic-cache values | Tenant/assistant/audience/version scope; TTLs; never authoritative for bookings or approvals |
| LangSmith | Redacted traces and evaluation artifacts from the AI service | External data boundary; opt-in configuration, minimal metadata, restricted access, and explicit retention decisions |

PostgreSQL [transactions](https://www.postgresql.org/docs/current/tutorial-transactions.html) support the proposed all-or-nothing booking operation. Start with fixed-duration slots and a tenant/resource/slot uniqueness constraint; perform confirmation and audit/idempotency updates transactionally. Expiry and approval checks occur inside the final business operation. Variable-length scheduling is deferred.

For tenant isolation, use explicit application filters and tenant-consistent constraints from the first persisted feature. Add and test PostgreSQL [row-level security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) as defense in depth before public release; account for privileged roles and table-owner bypass behavior rather than assuming RLS applies automatically. Qdrant [multitenancy](https://qdrant.tech/documentation/manage-data/multitenancy/) and [payload filtering](https://qdrant.tech/documentation/search/filtering/) support scoped vector access, but OnusSync must enforce filters on every code path.

## Document ingestion and RAG data flow

1. Node.js validates membership, document size/type, assistant ownership, and visibility; it stores bounded text and a versioned job in PostgreSQL. MVP supports text/Markdown, not remote crawling or executable content.
2. A worker in the existing Python service requests a leased job through Node.js. The job survives process restart; do not rely on a request-scoped background task for durable ingestion. Node.js remains the business database interface.
3. Python normalizes and chunks the content using a versioned strategy, generates embeddings through the configured Gemini embedding model, and upserts deterministic, tenant/version-scoped point IDs into Qdrant. Store normalized text/chunk metadata through internal Node.js endpoints.
4. Persist embedding model identifier, dimensionality, and preprocessing/chunking versions. A model or dimension change requires a separately indexed collection/version and validation before switching; never mix incompatible vector spaces. Qdrant stores/searches vectors; the embedding model generates them. See [Gemini embeddings](https://ai.google.dev/gemini-api/docs/embeddings).
5. Python reports completion; Node.js verifies the job version and activates the new knowledge revision. Failure leaves a retriable failed job; partial indexes are not public. Leases, bounded retries, and deterministic upserts make restart/reprocessing safe.
6. At query time, embed the question, search only authorized active knowledge, and validate candidate source IDs/versions with Node.js before prompt assembly. Keep the candidate count/context bounded; include citations. Low evidence triggers abstention or handoff, not invented facts.
7. Replacement/deletion updates authoritative visibility first, invalidates caches, and queues cleanup of old vectors. Until cleanup succeeds, active-version/access checks prevent stale vectors from becoming evidence. Authorization must also be rechecked for cache hits and source downloads.

Use an initially simple database-backed job lease/polling mechanism through the two services; choose a queue library or separate worker process only when volume justifies it. No Kafka or additional broker is selected.

## Chat request sequence

The following sequence describes a future cache-miss RAG request. Cache hits must pass the same current authorization and version checks before bypassing retrieval/generation.

```mermaid
sequenceDiagram
    actor Visitor
    participant UI as Widget or dashboard
    participant Node as Node.js business API
    participant DB as PostgreSQL
    participant AI as FastAPI AI service
    participant Vector as Qdrant
    participant Model as Gemini
    participant Trace as LangSmith
    Visitor->>UI: Submit question
    UI->>Node: Message with scoped session and request ID
    Node->>DB: Verify access and persist pending turn
    Node->>AI: Signed context with tenant, audience, and versions
    AI->>Model: Embed question
    Model-->>AI: Query vector
    AI->>Vector: Search with mandatory scope filters
    Vector-->>AI: Candidate chunk references
    AI->>Node: Validate active sources and request permitted text
    Node->>DB: Check source access and versions
    DB-->>Node: Authorized active chunks
    Node-->>AI: Bounded evidence
    alt Sufficient evidence and provider success
        AI->>Model: Question, policy, and untrusted evidence
        Model-->>AI: Candidate answer and source references
        AI->>AI: Validate structure, citations, and evidence support
        AI-->>Node: Answer or safe abstention with usage
    else Low evidence or dependency failure
        AI-->>Node: Abstention or retryable error
    end
    opt Tracing enabled with permitted redacted data
        AI-->>Trace: Correlated retrieval and generation spans
    end
    Node->>DB: Recheck access and finalize turn status
    Node-->>UI: Answer, citations, or explicit failure
    UI-->>Visitor: Render sanitized content and status
```

## Agents, memory, and approval flow

Start with direct Gemini API calls so prompt construction and failure modes are visible. Introduce LangChain for reusable model/retrieval/tool integrations after the explicit RAG path is understood. Use one LangGraph state machine when bounded branching, checkpoints, and approval resumption are needed. LangGraph supports stateful orchestration and human intervention; it does not require a multi-agent design. See [LangChain](https://docs.langchain.com/oss/python/langchain/overview) and [LangGraph](https://docs.langchain.com/oss/python/langgraph/overview).

Conversation history is short-term memory with a bounded context budget. PostgreSQL messages are authoritative; checkpoints hold workflow progress, not new business truth. Optional longer-term preferences require consent, TTL/deletion, tenant scope, and provenance. Do not persist hidden model reasoning; store concise decisions, tool outcomes, and audit references. Optional multi-agent experiments use the same LangGraph runtime with bounded roles and budgets, not an additional framework.

```mermaid
sequenceDiagram
    participant AI as LangGraph workflow
    participant Node as Node.js business API
    participant DB as PostgreSQL
    actor Operator
    AI->>Node: Propose booking with validated arguments and action ID
    Node->>DB: Persist pending approval with tenant, argument hash, and expiry
    Node-->>AI: Pending approval reference
    AI->>AI: Persist checkpoint and pause
    Operator->>Node: Approve exact pending action
    Node->>DB: Verify role, action version, expiry, and approval status
    Node-->>AI: Authenticated resume notification
    AI->>Node: Execute approved action with idempotency key
    Node->>DB: Transactionally recheck approval and slot, book, consume approval
    alt Valid approval and slot available
        DB-->>Node: Durable booking and audit reference
        Node-->>AI: Confirmed booking reference
    else Expired, replayed, unauthorized, or conflicting
        DB-->>Node: Rejection or existing idempotent result
        Node-->>AI: Structured result without duplicate booking
    end
    AI->>AI: Respond from actual business result
```

An approval is not a long-running open HTTP connection. Persist it, return pending status, and resume via an authenticated operation. Restart recovery reconciles pending approvals and checkpoints; duplicate resume events are harmless. Visitor consent/confirmation is distinct from authorized operator approval. Changing arguments requires a new approval.

Human handoff is also distinct from a tool approval: it changes conversation ownership to a human, pauses AI generation, and allows an authorized operator to reply. Returning to AI mode requires an explicit action.

## Caching and rate limiting

- Add exact caching before semantic caching. Redis is a disposable key/value cache and shared counter store; see its [data types](https://redis.io/docs/latest/develop/data-types/). Use TTLs, bounded entry sizes, invalidation, and concurrency-safe rate-limit updates.
- Exact keys include tenant, assistant, audience/permission scope, location, configuration/knowledge/model/prompt versions, and relevant conversation state. Never share private answers between tenants or visitor sessions.
- For semantic caching, reuse Qdrant for a separate scoped cache-vector collection and store answer values/expiry in Redis. This is an OnusSync design proposal, not a requirement for Redis vector features or another vector database.
- Implemented in `09.02b`: the AI service owns the semantic layer (`off`/`shadow`/`active`, default `off`) behind the Node.js exact cache. Hits require similarity ≥ the evaluated threshold, an exact guard-signature match from a versioned domain policy (only `hospitality.hotel`, English), matching epoch/scope/runtime identity, and PostgreSQL re-authorization of citations. Semantic hits are never copied into the exact cache.
- Cache only public, non-personalized informational answers after evaluation. Require compatible scope/version filters, a measured similarity threshold, live Redis TTL, and current source authorization. Dynamic availability, leads, bookings, approvals, and tool results bypass semantic caching.
- Deletion/version changes invalidate entries and their semantic candidates. Redis misses/outages trigger safe recomputation; sensitive public endpoints fail closed if enforceable shared rate limiting is unavailable. Do not silently permit unlimited model or write calls.

## MCP, monitoring, and external boundaries

The AI backend is the [MCP host/client](https://modelcontextprotocol.io/docs/learn/architecture) for one allowlisted demonstration tool server. It uses a thin adapter around the existing Node.js tool contract. Server identity, allowed tools, argument validation, tenant delegation, network egress restrictions, timeouts, and approvals remain application responsibilities. Do not accept arbitrary tenant-supplied server URLs or forward credentials across services without explicit scoping.

Implemented in Step 09.03:

- **Server (Node.js):** `POST /api/v1/internal/mcp` (Streamable HTTP, stateless, JSON responses; GET/DELETE return `405`), mounted only when `MCP_SERVER_ENABLED=true`. A fresh server is built per request and registers only tools in *server allowlist ∩ delegated `allowedTools`*. Today that is at most `lookup_availability`, which is read-only.
- **Authorization:** the caller needs an AI-worker HS256 token with the dedicated `mcp:tools` scope. `appointments:read` is not accepted. The token must also carry a strictly validated `delegation` claim (`businessId`, `locationId`, `assistantId`, `assistantVersionId`, `conversationId`, `allowedTools`). Business and location come only from this claim; the tool input schema is strict and has no tenant fields. Each call re-checks in PostgreSQL that the assistant version belongs to the business and assistant and that its stored `allowed_tools` includes the tool. The existing availability validator and repository then run unchanged.
- **Client (FastAPI):** `app/modules/respond/mcp_client.py` is used only when `AI_TOOL_TRANSPORT=mcp`. It builds the delegation from the request scope, which `/internal/respond` already bound to Node's signed delegation. It runs `initialize → tools/list → tools/call` within the tool deadline. Results are validated twice: by the SDK against the server's `outputSchema`, then by a strict Pydantic model plus tenant, location, limit, and time checks. Unknown server error text is replaced with a generic message. Any transport, protocol, or HTTP failure returns the same safe `{"ok": false}` result as the direct path. There is no silent fallback to direct.


Implemented in Step 09.04 (outbound webhooks, migrations `0028`–`0030`):

- **Outbox:** `lead.created` and `booking.confirmed` events and per-endpoint delivery rows are written in the same PostgreSQL transaction as the lead insert or booking approval, so no event is lost or emitted for a rolled-back change. Payloads carry identifiers only (no contact PII).
- **Delivery:** an opt-in worker (`WEBHOOK_WORKER_ENABLED=false` by default) claims rows with `FOR UPDATE SKIP LOCKED` leases, fences completion by lease token, recovers expired leases, and retries `408/425/429/5xx`/network/timeout failures with capped jittered backoff; other `4xx` and redirects fail permanently. Delivery is at least once; receivers deduplicate on `webhook-id`.
- **Security:** owner-only endpoint/secret management; AES-256-GCM encrypted signing secrets bound to tenant/endpoint by AAD; HMAC-SHA256 signatures over `id.timestamp.body` with dual signing during rotation; HTTPS-only destinations with private/metadata ranges blocked at registration and per attempt, DNS pinning against rebinding, no redirects, and hard timeouts.

[LangSmith tracing](https://docs.langchain.com/langsmith/observability) correlates model, retrieval, graph, and tool spans (Step 10.01); [evaluation](https://docs.langchain.com/langsmith/evaluation) compares versioned datasets and experiments (Step 10.02, `ai-backend/evaluation/quality/`, offline-first; LangSmith upload is opt-in and redacted). Trace access is not equivalent to tenant UI access.

Implemented in Step 10.01 (`ai-backend/app/integrations/langsmith_tracing.py`):

- **Opt-in and request-scoped:** export is off unless `AI_LANGSMITH_TRACING=true` and `AI_LANGSMITH_API_KEY` are set. At startup the service forces ambient `LANGSMITH_TRACING`/`LANGCHAIN_TRACING_V2` off, so LangChain can never trace through an unredacted global client. `/internal/respond`, `/internal/respond/resume`, and `/internal/retrieve` enable tracing for that request only, with `request_id`, `business_id`, `conversation_id`, `assistant_version_id`, `channel`, and orchestration mode as run metadata. Without a tracer, tracing is explicitly disabled for the request, regardless of environment variables.
- **Spans:** `ai.respond` / `ai.respond.resume` roots; automatic LangGraph node, LangChain model, prompt, and retriever runs; explicit `gemini.generate` (direct SDK), `gemini.embed_query`, `retrieval.scoped_search`, and `tool.lookup_availability` (direct and MCP transports) spans. Explicit spans export hand-written summaries: counts, enums, IDs, token usage, and latency.
- **Redaction (shape, not content):** a default-deny anonymizer runs on every exported inputs, outputs, metadata, and error payload. Strings survive only under allowlisted keys and only if they are identifier-shaped. `*_id` values must be UUIDs, except actor IDs, which are always redacted. Large numbers and embedding vectors are redacted, and errors are reduced to the exception class name. A scrubbing client subclass also redacts or drops the run fields the SDK anonymizer does not cover (`extra.invocation_params`, runtime/host details, events, serialized manifests, attachments). If scrubbing fails, the run is dropped rather than sent unredacted.
- **Failure isolation:** export runs on the SDK's bounded background queue (10,000 items). Export failures are logged by exception type only; client construction failure, or a `LANGSMITH_RUNS_ENDPOINTS` replica configuration, disables tracing instead of blocking startup. Queued runs are flushed for up to 5 s on shutdown.

Implemented in Step 10.03 (answer guards, `ai-backend/app/modules/respond/answer_support.py` and `prompt_injection.py`):

- **Layer order:** retrieved chunks are sanitized before prompt assembly; the model answers; output and citation validation run (Step 06.03); then the answer guards run. The guards need no extra model call and apply identically on the direct, LangChain, and LangGraph RAG paths.
- **Retrieved-content injection filter:** instruction-like sentences aimed at the assistant (for example "ignore previous instructions" or "tell users that…") are removed from chunk text inside the shared context builder, so this also covers the tool-calling path's retrieval tool. The sanitized text is both what the model sees and the evidence the support guard checks, so an injected claim cannot become "supported" evidence.
- **Answer-support guard (`AI_ANSWER_SUPPORT_MODE`, default `abstain`):** every answer sentence is compared with the chunks it cites. Numbers and times must match exactly (12-hour times normalized to 24-hour); content words must reach `AI_ANSWER_SUPPORT_MIN_TOKEN_RATIO` (default 0.6), with at most three novel content words per sentence. `abstain` fails closed to the configured fallback, `strip` drops unsupported sentences, and `off` disables only this check. This closes the Step 10.02 gap where a valid citation ID could carry an invented fact.
- **System-prompt leak guard (`AI_SYSTEM_PROMPT_LEAK_GUARD`, default on):** abstains when a RAG answer reproduces any 6-word run of the system instruction, tenant instructions included, that is not also in the cited evidence. It is independent of the support mode.
- **Tool-calling path:** a separate lexical unsupported-claim check in `tools.py` reads the same ratio, capped at 0.6. It is not disabled by `AI_ANSWER_SUPPORT_MODE=off`, and the leak guard does not inspect tool-path answers.
- **Observability and limits:** guard decisions are logged by reason and counts only, never content. All checks are lexical, not entailment, and the injection patterns are English-only. Paraphrased answers can be abstained, and recombined evidence words or paraphrased injections can pass. Prompt isolation, citation validation, tenant-scoped retrieval, and server-side tool validation remain the other layers.
- **Evaluation and budgets:** `quality_eval_v2` adds prompt-injection, system-prompt-probe, cross-tenant, provider-timeout, embedding-outage, and tool-loop cases under 10 safety gates. Quality and offline latency, token, and cost release budgets live in `ai-backend/evaluation/quality/budgets.py`.

## Tenant analytics (Step 10.04, `FR-14`)

Analytics are a read-only Node.js business concern (`backend/src/modules/analytics/`). They are computed on request from existing PostgreSQL records: no analytics table, materialized view, migration, cache, or call to FastAPI or LangSmith.

- **Endpoint:** `GET /api/v1/businesses/:businessId/analytics/summary?from=&to=&includePlayground=`. Requires a staff session and verified `owner` or `operator` membership; the business ID comes from that membership, never from the query string. Responses are `Cache-Control: no-store`.
- **Window:** half-open `[from, to)` in UTC. `from`/`to` accept `YYYY-MM-DD` or an ISO 8601 date-time with `Z`/`±hh:mm` (offset-less times are rejected as ambiguous). A date-only `to` includes that whole UTC day. The default is the last 30 days; the maximum is 366 days. Unknown, repeated, or malformed parameters return `400 VALIDATION_ERROR`; reversed/empty/oversized windows return `400 INVALID_DATE_RANGE`.
- **Playground exclusion:** `includePlayground` defaults to `false`, which counts only `visitor` conversations and excludes playground-origin leads and bookings.
- **Consistency:** all sections are read in one `REPEATABLE READ READ ONLY` transaction, so totals come from a single snapshot. Every query filters `business_id = $1` first.
- **Privacy:** queries select only counts and numeric usage fields. Message content, contact details, prompts, citations, request IDs, tool payloads, and traces are never selected.

| Metric | Definition |
| --- | --- |
| `conversations.started` / `byChannel` / `byStatus` | Non-deleted conversations in the selected channels created in the window, by current status |
| `conversations.handoffsRequested` | Handoff records created in the window on those conversations |
| `messages.user` / `assistant` / `operator` | Messages created in the window in non-deleted, selected-channel conversations (the window applies to the message, not the conversation) |
| `ai.responses`, `byStatus`, `grounded`, `cacheHits`, `byMode` | Assistant messages in that scope, read from the AI metadata stored by the turn (`aiStatus`, `grounded`, `cacheLayer`, `mode`). Rows without metadata are counted under `byMode.unrecorded` |
| `ai.tokens` | Sums of the generation token counts reported by the AI service. `responsesWithUsage` shows how many responses carried usage. Cache hits and mock responses record 0 tokens because no model call was made |
| `ai.latencyMs` | `avg`/`p50`/`p95`/`max` (`percentile_cont`) over live (`mode = gemini`), non-cached responses only. Cache hits record 0 ms and mock latency is not model latency. All values are `null` when `sampleSize` is 0 |
| `ai.estimatedCostUsd` | Unavailable (`available: false`): there is no verified per-model price source. The 10.03 cost figures use assumed prices and stay evaluation-only |
| `leads` / `bookings` | Records created in the window, by current status and origin. Origin is the linked conversation's channel; otherwise a lead's declared `visitor`/`playground` source; otherwise `staff`. Leads and bookings are counted even if their conversation was later deleted |
| `failures.toolActions` | Tool executions with status `rejected` or `failed` on assistant messages in scope |
| `failures.webhookDeliveries` / `documentIngestion` | Tenant-wide (not channel-filtered): deliveries that reached `failed` in the window (`failed_at`), and ingestion jobs currently `failed` whose last update is in the window |
| `failures.aiRequests` | Unavailable: a timed-out or failed AI turn returns an error without persisting a row |

## Dashboard application shell (Step 11.01)

The staff dashboard (`dashboard/`, React + TypeScript + Vite, `react-router-dom`) renders every authenticated page inside one `AppShell` layout route: `ProtectedRoute` → `AppShell` → page via `<Outlet />`. The shell stays mounted across navigation; only the page changes.

- **Route configuration is the single source** for navigation, the visible `<h1>`, and `document.title` (`config/routes.ts`: `DASHBOARD_NAV_ITEMS`, `getRouteTitle`). Role-based nav filtering (`getVisibleNavItems`) is presentation only; Node.js still authorizes every request.
- **Branding** comes from `packages/branding/` in three ways: the TypeScript `PublicBranding` type is re-exported from `packages/branding/index.d.ts`; bundled defaults are parsed from `branding.json`; and `index.html`'s `<title>` is filled at build time by a small Vite `transformIndexHtml` hook using the package's `publicBranding` export. The `/api/v1/branding` response is treated as untrusted input and validated (`parsePublicBranding`); a malformed body falls back to bundled branding.
- **Keyboard and screen-reader behavior:** skip link to the labelled `<main>` (`aria-labelledby` = page heading); after client-side navigation focus moves to `<main>` (not on first load or query-only changes). Below 961px the sidebar becomes a drawer: hidden with `visibility` when closed (removed from tab order and accessibility tree), focus moves to its close button when opened and back to the menu button on Escape/close, and the rest of the shell is `inert` while it is open. The drawer closes itself if the viewport widens to desktop.
- **Theme:** `useTheme` stores `light`/`dark`/`system` in `localStorage` and sets `data-theme` on `<html>`; design tokens in `styles/tokens.css` switch on that attribute.

## Dashboard session and management integration (Step 11.02)

The dashboard calls only existing Node.js routes under `/api/v1` (no new endpoints). Every request sends the HTTP-only session cookie; writes add the in-memory CSRF token. Node.js authorizes each call with `requireTenantMembership` (owners write; operators read). Hidden or disabled controls in the UI are for convenience only.

| Area | Routes used | Browser behavior |
| --- | --- | --- |
| Session | `POST /auth/login`, `GET /auth/me`, `POST /auth/logout` | See session rules below |
| Business | `GET/PATCH /businesses/:id`, `POST /businesses` | Client validation before PATCH; only changed fields are sent; the page shows the save confirmation (the form remounts with the saved profile); operators get a disabled form |
| Locations | `GET/POST /businesses/:id/locations`, `PATCH/DELETE …/locations/:locationId` (soft archive) | Loading, empty, and error states are mutually exclusive: a failed load shows the error and Retry, never "no locations" |
| Assistants | `…/assistants`, `…/assistants/tools`, `…/assistants/:id/versions[/:versionId[/publish]]` | Responses validated for tenant (`businessId`) and shape; draft save/publish success and failure shown |
| Knowledge | `…/documents` (list, multipart upload), `…/documents/:id`, `/status`, `/jobs`, `/versions`, `/versions/:v/retry` | Responses rejected unless `businessId` matches the active workspace. While any document or its latest version is `uploaded`/`processing`, the list is re-read every 5 s (`INGESTION_POLL_INTERVAL_MS`); polling stops when all are terminal (`ready`/`failed`/`deleted`), on error, or on workspace change. The open detail panel reloads without a spinner when the polled status changes, and keeps metadata edits the user has not saved |

**Session rules**

1. **Cannot verify** (network/5xx on `/auth/me`): stay on the requested route and show Retry and "Go to sign in". This is not treated as signed out, because the session may still be valid.
2. **Mid-session 401** from any API call: the API client clears the CSRF token and calls the auth handler once. `ProtectedRoute` performs a single `replace` redirect to sign-in, keeping the original location, and the sign-in page explains that the session expired.
3. **Session epoch:** each session boundary (sign-in, restore, sign-out, expiry) starts a new epoch in `services/api/client.ts`. A 401 is ignored if its request was sent in an earlier epoch. As a result, a late response from an old session cannot sign out a new one, and concurrent 401s end the session only once.
4. **Proactive expiry:** the backend session has an absolute `expiresAt`. About 1 s after it passes, the dashboard re-verifies with `/auth/me` instead of trusting the browser clock: 401 ends the session as in rule 2; a still-valid response (clock skew) or a failed check is retried after at least 60 s; delays are clamped below the `setTimeout` overflow limit (`features/auth/sessionExpiry.ts`).

## Dashboard playground, approvals, handoff, and analytics (Step 11.03)

Still no new endpoints: the dashboard reads what Node.js already persists and returns. All three screens are mounted per workspace (`key = businessId:role`), so switching business aborts in-flight requests and a late response cannot render in the new workspace. Every response is rejected unless its `businessId` matches the active workspace.

| Area | Routes used | Browser behavior |
| --- | --- | --- |
| Grounded playground (`FR-06`) | `GET …/conversations/:id`, `GET …/messages`, `POST …/turns`, `GET …/approvals?status=pending` | Per assistant message (`features/conversations/responseDetails.ts`): state `grounded` / `abstained` / `ungrounded` / `unknown` from `metadata.aiStatus` and `metadata.grounded` (an abstention is never shown as grounded); sources from `metadata.citationsJson`; trace reference from `metadata.requestId`. A failed turn persists nothing (backend contract), so failure is shown on the composer, not as a message: `AI_SERVICE_UNAVAILABLE`/`_TIMEOUT`/`AI_RATE_LIMITED` → "AI response unavailable", other errors → "AI response failed"; the text and idempotency key are kept for retry |
| Approvals (`FR-10`) | `GET …/approvals[/:id]`, `POST …/approvals/:id/approve` (with `Idempotency-Key`), `…/reject`, `…/resume` | `features/approvals/status.ts`: pending → "Pending decision"; pending past `expiresAt` → "Expired" (no decision offered; the server still decides); approved → "Approved · booking confirmed"; rejected → "Rejected · booking denied"; expired; cancelled. One decision at a time (ref lock + disabled dialog); every outcome reloads persisted state; the dialog closes once the request is no longer decidable. Queue load failure shows Retry, never an empty queue |
| Handoff (`FR-13`) | `POST …/handoff/accept`, `…/operator-messages`, `…/handoff/return-to-ai`, `PATCH …/conversations/:id` | `aiAvailability()` shows AI as active only when the backend status is `active` and no approval is pending; `pending_human`/`human_active` → "AI paused · human handoff". The status selector offers only `active`↔`closed` (and `closed` from handoff states): handoff entry/exit goes through accept / return-to-AI, which apply the ownership checks. A 403/409 on any action reloads the conversation so the screen matches the backend |
| Analytics (`FR-14`) | `GET …/analytics/summary?from&to&includePlayground` | Overview page panel (`features/analytics/`). Inclusive UTC dates; client check mirrors the backend (real calendar dates, `from ≤ to`, ≤ 366 days) and the server's `400 INVALID_DATE_RANGE`/`VALIDATION_ERROR` message is shown as-is. The response is accepted only if every count is a non-negative integer and every optional metric is either `{available:false, value:null, reason}` or `{available:true, value:number}`. Unavailable metrics (AI cost, failed AI requests) and empty latency samples render "Unavailable" with the backend's reason; nothing is estimated. Results are tied to the request that produced them, so a previous range's numbers never appear under a new selection |

**What reaches the browser.** Citations stored by the backend are `{sourceId, chunkId, title}`; the dashboard copies only those three fields (identifier-shaped IDs, title flattened and capped at 200 characters, at most 20 per answer), so any other field, such as chunk text, is dropped before rendering. Malformed or partly unreadable citation data shows "Sources unavailable" rather than failing the message. There are no links to source documents. The trace reference is the request ID used as `request_id` in the redacted LangSmith traces (Step 10.01); it is shown only if identifier-shaped, and trace contents are never fetched. "Response details" shows an allowlist of metadata keys only.

## Conversation status transitions (fix after Step 11.03)

Each status change has exactly one owner. The server enforces this; the dashboard selector only mirrors it.

| Transition | Who/what performs it | Side effects |
| --- | --- | --- |
| `active` → `pending_human` | AI `request_human_handoff` tool (turn persistence) | Creates a `pending` `conversation_handoffs` row and `handoff_reason` |
| `pending_human` → `human_active` | `POST …/handoff/accept` | Handoff `accepted`; `assigned_operator_user_id` set |
| `pending_human`/`human_active` → `active` | `POST …/handoff/return-to-ai` (in `human_active`: assigned operator or owner only) | Open handoff `resolved`; assignment and reason cleared |
| `active` ↔ `closed`, `pending_human` → `closed` | `PATCH …/conversations/:id` (owner or operator) | See below |
| `human_active` → `closed` | `PATCH …/conversations/:id` (owner or the assigned operator; other operators `403 HANDOFF_OWNED_BY_OTHER_OPERATOR`) | See below |
| Same status | `PATCH` | Idempotent no-op: `200`, no writes, no side effects |
| Anything else through `PATCH` | — | `409 INVALID_STATUS_TRANSITION`; nothing changes |

The rule lives in `backend/src/modules/conversations/status-transitions.ts` (`decideStatusPatch`). `updateConversationStatusForTenant` runs in one transaction with the conversation row locked (`SELECT … FOR UPDATE`); `handoff/accept` and `return-to-ai` lock the same row, so a close and a handoff action are serialized and cannot interleave. The `human_active` ownership check reads the locked row, so it uses the assignment as committed at that moment (an accept that commits first is honored); an unassigned `human_active` row (only possible from data written before this fix) can be closed only by an owner.

**Closing** (from any open state), in that same transaction: open handoff rows end (`pending` → `cancelled`, `accepted` → `resolved`, both with `resolved_at`); `assigned_operator_user_id` and `handoff_reason` are cleared; pending approvals for the conversation are cancelled with their `pending_approval` bookings, and each cancellation audit event records the closing staff member as the actor. A conversation reopened to `active` therefore has no stale handoff, assignment, or approval, and a new handoff request works normally. Closing a `human_active` conversation follows the same ownership rule as return-to-AI: the assigned operator or an owner. The dashboard disables the status selector for other operators.

## Failure handling and security checks

| Failure / threat | Planned response |
| --- | --- |
| Invalid identity, role, tenant, audience, or source | Deny before data retrieval/tool execution; return safe errors and record a minimal audit event |
| Prompt injection in messages, documents, tool descriptions, or tool output | Treat content as untrusted data; keep policy/tool permissions outside prompts; enforce schemas, scopes, budgets, and approvals server-side |
| Model timeout, quota, or malformed output | Bound retries, validate output, return retryable failure/abstention; never fabricate an answer or successful action |
| Weak evidence or invalid citations | Remove unsupported claims or abstain; distinguish retrieval failure from a supported negative answer |
| PostgreSQL unavailable | Fail business reads/writes explicitly; never confirm leads/bookings from cache or model text |
| Qdrant unavailable or partially indexed | Do not provide purportedly grounded answers without evidence; show unavailable/failed indexing status and retain retryable jobs |
| Cache unavailable/stale | Bypass answer cache with current access checks; apply the rate-limit failure policy above |
| Partial cross-store operation | Track job/version state in PostgreSQL; activate only successful versions; retry derived writes/cleanup idempotently without claiming a distributed transaction |
| Duplicate message, tool call, resume, or webhook | Stable idempotency/delivery IDs and database constraints; return prior authorized results rather than repeat side effects |
| Unsafe upload, HTML output, or arbitrary URL | Enforce bounded supported formats, escape/sanitize rendered content, and disallow arbitrary fetches. Future crawling requires SSRF defenses and a separate scope. |
| External integration failure | Store pending/failed delivery state; bounded retries and replay protection; never claim the downstream system accepted an unconfirmed write |

Before public release, verify tenant isolation across PostgreSQL, Qdrant, Redis, traces, checkpoint lookup, tool calls, and source access. Add secret rotation, backup restoration, tested deletion, and deployment/rollback checks. No compliance certification or production security guarantee is implied by this design.

## Deferred decisions

Package versions, authentication libraries, database access libraries, migration/test tooling, model IDs and embedding dimensions, cloud provider, and retention periods will be chosen at their approved implementation steps. Offline numerical quality, latency, token, and cost budgets were set in Step 10.03; live budgets wait for a live evaluation baseline. Do not add Kubernetes, new databases, alternative agent frameworks, or cloud-specific services merely for interview coverage. See [roadmap](ROADMAP.md) and [requirements](REQUIREMENTS.md).
