# OnusSync Technical Interview Coverage

Status: active implementation tracking (updated 30 November 2026). Practical implementation through Phase `09`, Steps `10.01`–`10.03` (offline), and Step `10.04` (tenant analytics API) is locally verified in [PROGRESS.md](PROGRESS.md); remaining steps (`11.01`–`15.04`) remain planned/optional, and formal learner proficiency assessments remain pending.

## Classification rules

- **Planned practical implementation:** Use the selected technology or technique in an approved product step and record working evidence. The label does not mean implementation has begun.
- **Conceptual interview preparation:** Explain concepts, compare alternatives, and practice interview questions without adding a product dependency.
- **Optional future implementation:** Requires separate approval after the core product or prerequisite is verified. It is not a requirement for the interview MVP.

Phases `00`–`07` have verified local implementation evidence in [PROGRESS.md](PROGRESS.md) (Node.js/PostgreSQL multi-tenant business service, FastAPI AI service, Google Gemini, document ingestion/chunking, Qdrant embeddings/semantic search/RAG, LangChain model/retriever/tool primitives, lead capture/slots/pending bookings, Gemini function schemas + read-only availability tool, and deterministic Node.js tool-proposal execution). Dashboard UI for Phases `01`–`06` and the public `website/` landing page were also implemented ahead of Phases `11` and `14`. No learning topic has yet been assessed as demonstrated.

## Coverage matrix

Phase/step references below point to [ROADMAP.md](ROADMAP.md). A product artifact plus its tests/measurements supports implementation evidence; an explanation or exercise supports learning evidence. They are recorded separately in [PROGRESS.md](PROGRESS.md).

| Topic | Classification | Planned evidence or preparation focus |
| --- | --- | --- |
| Python | Planned practical implementation | 02.01–02.03 and 03.01–03.02: typed API and tests; async I/O, collections, exceptions, generators |
| JavaScript | Planned practical implementation | 01.01 and 11.01: explain runtime behavior underneath TypeScript, promises, closures, and event loop |
| TypeScript | Planned practical implementation | 01.01–01.03 and 11.01: types, narrowing, contracts, and runtime validation differences |
| React.js | Planned practical implementation | 11.01–11.03 and 12.02: components, state, effects, forms, loading/errors |
| HTML | Planned practical implementation | 11.01 and 12.02: semantic forms, labels, focus, keyboard accessibility |
| CSS | Planned practical implementation | 11.01 and 12.02: responsive layout, cascade, specificity, and widget isolation |
| Node.js | Planned practical implementation | Phase 01: lifecycle, nonblocking I/O, service boundaries, graceful shutdown |
| FastAPI | Planned practical implementation | Phase 02 and 03.01–03.02: validated schemas, async boundary, HTTP errors, and OpenAPI |
| Django | Conceptual interview preparation | Compare batteries-included framework, ORM/admin, and request handling with FastAPI; no second Python API |
| .NET | Conceptual interview preparation | Compare ASP.NET Core, dependency injection, runtime, and API conventions with Express/FastAPI |
| OpenAI GPT | Conceptual interview preparation | Compare provider contracts, model selection, structured tools, evaluation, cost, and data policies with Gemini |
| Anthropic Claude | Conceptual interview preparation | Compare messages/tool-use patterns, model tradeoffs, and evaluation with Gemini; no second provider integration |
| Google Gemini | Planned practical implementation | 03.03–03.04 and 06.01: server-only generation/embedding calls, failure tests, usage measurements |
| LangChain | Planned practical implementation | 07.01: small integration layer evaluated against explicit RAG baseline |
| LangGraph | Planned practical implementation | Phase 08: state/edges, checkpoints, bounded execution, and approval resume |
| CrewAI | Conceptual interview preparation | Compare role-oriented multi-agent composition with a single explicit LangGraph workflow; no installation |
| AutoGen | Conceptual interview preparation | Compare agent collaboration patterns, control, and failure modes; no parallel orchestrator |
| Prompt Engineering | Practical implementation (03.03, 06.03; 10.02 regression harness verified offline) | 03.03, 06.03, 10.02: versioned prompts, evidence delimiters, structured outputs, and baseline regression comparisons of prompt/pipeline changes |
| LLM Integration | Planned practical implementation | Phase 03: timeouts, quotas, output validation, model configuration, and mocked/live checks |
| Function Calling | Planned practical implementation | 07.03–07.04: model proposes schema-bound functions; server validates and authorizes |
| Embeddings | Planned practical implementation | 06.01: model/dimension/preprocessing versions, deterministic indexing, and compatible query vectors |
| Semantic Search | Planned practical implementation | 06.02: scoped vector retrieval, labeled relevance examples, recall/latency discussion |
| RAG | Planned practical implementation | 06.03–06.04: evidence selection, citations, abstention, replacement/deletion tests |
| Pinecone | Conceptual interview preparation | Compare hosted vector-service operations and filtering with Qdrant; no second vector store |
| Qdrant | Planned practical implementation | Phase 06 and 09.02: filtered knowledge and semantic-cache vector collections |
| Weaviate | Conceptual interview preparation | Compare data modeling, vector/search capabilities, and deployment tradeoffs with Qdrant |
| Chroma | Conceptual interview preparation | Compare lightweight retrieval prototyping and operational requirements with Qdrant |
| PostgreSQL | Planned practical implementation | Phase 04 and 08.03: migrations, joins, constraints, tenant isolation, transactions, and booking race tests; 10.04: tenant-scoped aggregate queries (`FILTER`, `percentile_cont`, guarded JSONB parsing) in one `REPEATABLE READ READ ONLY` snapshot |
| MySQL | Conceptual interview preparation | Compare relational modeling, SQL, isolation, indexing, and operational tradeoffs; no duplicate business database |
| MongoDB | Conceptual interview preparation | Compare document modeling, consistency, indexing, and joins against business relational requirements |
| Redis | Practical implementation (`09.01`–`09.02` verified locally) | 09.01–09.02: TTL, shared rate limiting, exact cache, epoch invalidation, singleflight, and failure policy |
| REST APIs | Practical implementation (Phases 01–04 and `09.04` verified locally) | Phases 01–04 and 09.04: resources, status codes, pagination, validation, auth, and idempotency |
| Webhooks | Implemented and verified (09.04) | Transactional outbox; HMAC-SHA256 signed `v1` envelope (`webhook-id`/`webhook-timestamp`/`webhook-signature`); leased at-least-once worker with jittered backoff, lease fencing, manual redelivery, secret rotation, and SSRF-safe DNS-pinned transport; verified against a local mock receiver |
| OAuth 2.0 | Conceptual interview preparation | Explain delegated authorization, scopes, authorization code with PKCE where appropriate, refresh/revocation, and OAuth versus authentication; real integration deferred to 15.03 |
| AWS | Conceptual interview preparation | Map services to compute, database, secrets, networking, and monitoring needs; compare one-target deployment choices in 13.04 |
| Azure | Conceptual interview preparation | Compare the same hosting, identity, network, and managed-data responsibilities without deploying a second cloud |
| Google Cloud | Conceptual interview preparation | Compare compute/data/secret/identity options and Gemini API versus cloud deployment choices; exact target deferred |
| Docker | Planned practical implementation | 13.02: images, containers, volumes, network boundaries, health checks, and reproducible startup |
| Kubernetes | Conceptual interview preparation | Explain pods, deployments, services, config/secrets, scaling, probes, and when operational cost is justified; not an MVP dependency |
| CI/CD | Planned practical implementation | 13.03–13.04: GitHub Actions validation/build artifacts and approved delivery/rollback gates |
| Git | Planned practical implementation | Initial README commit/push already verified; continue approved changes and explain index, branches, remotes, merge/rebase, and revert |
| LangSmith | Partially implemented (10.01 and 10.02 verified offline; live upload pending) | 10.01: opt-in redacted tracing through a scrubbing `langsmith` client (default-deny anonymizer plus envelope scrubbing), bounded background export, and nonblocking failure handling; 10.02: opt-in upload of redacted, versioned dataset labels and redacted per-case experiment traces (`eval.rag_case`/`eval.tool_case`) through the same redacting client |
| Agent Tracing | Implemented and verified offline (10.01) | `ai.respond`/`ai.respond.resume` root spans with request/tenant/conversation correlation IDs; LangGraph node, LangChain model/retriever, `gemini.generate`, `gemini.embed_query`, `retrieval.scoped_search`, and `tool.lookup_availability` spans; content redacted before export; live LangSmith export pending user verification |
| AI Evaluation | Implemented and verified offline (10.02–10.03) | `evaluation/quality/`: versioned two-tenant datasets (`quality_eval_v1` frozen by SHA-256; `quality_eval_v2` adds adversarial, cross-tenant, timeout, and tool-loop cases); retrieval recall/precision/MRR, lexical groundedness, citation validity, abstention, tool accuracy, cross-tenant/staff-only/stale leakage, system-prompt exposure, and semantic-cache false hits; 10 pre-registered safety gates, numerical release budgets, deterministic baseline regression, and documented evaluator limits (lexical scorer, no LLM judge, live run pending) |
| Cursor | Conceptual interview preparation | Discuss AI-assisted development, context management, reviewing generated changes, protecting secrets, and verifying claims; no required editor switch |
| MCP | Implemented and verified (09.03) | Node.js Streamable HTTP MCP server (`@modelcontextprotocol/sdk@1.32.2`) exposing only `lookup_availability`; Python `mcp==2.3.0` client adapter behind opt-in `AI_TOOL_TRANSPORT=mcp`; tenant delegation in an `mcp:tools` token, re-checked against PostgreSQL |
| Tool Calling | Planned practical implementation | 07.03–07.04 and 09.03: schema validation, allowlists, scoped execution, limits, and tool-result handling |
| Multi-agent orchestration | Optional future implementation | 15.01: bounded two-role LangGraph experiment measured against one-agent quality, latency, cost, and failure rate |
| Agent memory — short-term | Planned practical implementation | 08.02: bounded conversation context and tenant-owned checkpoints with restart/deletion checks |
| Agent memory — long-term | Optional future implementation | 15.02: consented preferences with provenance, expiry, correction, and deletion; no indefinite hidden profiles |
| Agent reasoning | Planned practical implementation | 08.01: explain observable routing/decision summaries and their evidence; no claim to expose hidden model reasoning |
| Agent planning | Planned practical implementation | 08.01: bounded next-step selection, explicit state, stop conditions, and fallback |
| Agent decision-making | Planned practical implementation | 08.01–08.03: route by intent/evidence, choose allowed tools, and defer sensitive actions for approval |
| Human-in-the-loop approvals | Planned practical implementation | 08.03 and 11.03: exact-action approval, expiry, pause/resume, replay prevention, and human handoff |
| Guardrails | Practical implementation (verified offline through 10.03) | Validation in Phases 01–04; retrieval/tool constraints in 06–08; 10.03: evidence-based answer-support guard (`abstain`/`strip`/`off`), system-prompt leak guard, and retrieved-content injection filter on direct/LangChain/LangGraph paths, measured by adversarial eval gates. Lexical, not entailment: paraphrases can cause false abstention |
| Hallucination handling | Practical implementation (06.03; measured in 10.02; gap closed in 10.03, verified offline) | 06.03 grounding, citation checks, and abstention; 10.02 found that a valid citation ID with an added unsupported claim passed production validation (`fault-unsupported-claim`); 10.03 checks every answer sentence against its cited evidence (exact numbers/times, content-word overlap, bounded novel words) and abstains, so that case now abstains. RAG does not guarantee truth |
| AI security | Practical implementation in progress (injection and leak guards verified offline in 10.03) | Signed delegation and scoped tools (03, 07, 09.03); 10.03 retrieved-chunk injection filter, system-prompt leak guard, and adversarial eval cases (prompt injection, system-prompt probes, cross-tenant impersonation, injected tool calls). Pattern-based and English-only; egress restrictions, quotas, and consolidated adversarial tests remain for 13.01 |
| Privacy | Planned practical implementation | Synthetic demos, consent, redacted traces, retention/deletion across stores, and provider processing review before release |
| Access control | Planned practical implementation | 04.02 onward: staff roles, visitor scope, tenant/resource ownership, and platform-admin separation |
| Event-driven workflows | Practical implementation (`05.02` jobs and `09.04` outbox/delivery verified locally) | 05.02 and 09.04: durable job/delivery state transitions, at-least-once handling, retries, and idempotency without an extra broker |
| Asynchronous workflows | Planned practical implementation | 05.02 and 08.02–08.03: leased ingestion jobs, restart recovery, durable approval pause/resume, and cancellation boundaries |
| CRM integrations | Optional future implementation | 15.03: one scoped connector only after local mock webhook pattern is verified |
| ERP integrations | Optional future implementation | 14.04 or 15.03: define a narrow business operation, data contract, authorization, and reconciliation before implementation |
| SaaS integrations | Optional future implementation | 15.03: choose one provider, handle OAuth where applicable, signatures, revocation, retries, and confirmed external results |
| Fine-tuning | Optional future implementation | 15.04: first compare prompts/RAG with measured failure cases; dataset rights, privacy, overfitting, and cost must justify an experiment |
| Observability | Practical implementation (03.02 request IDs/logs; 10.01 AI spans verified offline) | Request IDs/logs begin in 03.02; redacted AI spans in 10.01; deployment health checks in 13.04 |
| Performance optimization | Practical implementation (10.03 measurement and budgets verified offline) | 06.02, 09.01–09.02, 10.03: profile before optimizing; bounded context/concurrency and cache comparison; 10.03 measures pipeline, tracing, guard, and redaction overhead p95 and enforces release budgets |
| Latency optimization | Practical implementation (10.03 offline budgets; live latency pending) | 03.04 and 10.03: p50/p95 measurements by stage (pipeline-only p95 ≤ 100 ms, tracing ≤ 40 ms, guards ≤ 5 ms, redaction ≤ 2 ms), request deadlines returning 504 without partial answers, cache hit/miss impact, and optional streaming tradeoffs; model/network latency requires a live run |
| Cost optimization | Practical implementation (10.03 estimated budgets; billing data pending) | 03.04 and 10.03: estimated input-token p95 (≤ 1200) and cost per 1k requests (≤ 0.10 USD at assumed Flash-Lite prices), model/context/retrieval choices, and quotas; estimates use ~4 chars/token and assumed prices, not billing data |
| Semantic caching | Practical implementation (`09.02a` evaluation and `09.02b` runtime verified locally) | 09.02: Qdrant candidate similarity plus Redis TTL values, scope/version checks, threshold evaluation, guard signatures, and dynamic-query bypass |
| Data structures and algorithms | Conceptual interview preparation | Practice arrays/maps/sets, queues, heaps, trees/graphs, traversal, sorting/search, and Big-O; relate graph routing and retrieval to real code without replacing production libraries |
| System design | Planned practical implementation | 00.03 proposal and subsequent measured revisions: boundaries, tenancy, consistency, async recovery, capacity, security, and failure handling |

## Preparation method and evidence

For each practical topic, be able to explain the concrete code path, the chosen boundary, one rejected alternative, a failure mode, and the test or measurement that supports the behavior. An implementation marked verified does not automatically mark the corresponding learning topic demonstrated.

For conceptual topics, prepare a short definition, a comparison with the selected stack, an appropriate use case, and an operational/security tradeoff. Do not claim hands-on experience with a technology merely because it appears in this matrix.

For optional topics, explain why they were deferred and what measured problem would justify them. A complete MVP does not require optional work.

Useful discussion exercises:

1. Trace a question from the browser through authorization, retrieval, generation, source validation, and persistence. Identify where forged tenant context is rejected.
2. Explain why Qdrant is not the authoritative booking database and why a Redis cache hit still needs current authorization.
3. Walk through a booking timeout, retry, and duplicate approval resume without double-booking.
4. Compare RAG with fine-tuning and describe how to detect an answer that cites an unrelated source.
5. Explain function calling versus MCP, and LangChain integrations versus LangGraph control flow.
6. Propose a semantic-cache threshold experiment and measure false reuse, latency, and token savings.
7. Compare a single graph with a multi-agent design using measured quality, failure rate, cost, and latency.
8. Practice a graph traversal, queue/backoff exercise, and indexed SQL query; discuss time/space complexity and when library behavior differs from a textbook model.
