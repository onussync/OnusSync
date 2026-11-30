"""Reproducible quality evaluation and regression report (Step 10.02).

Usage (from ``ai-backend/``)::

    # Deterministic, offline, no network, no credentials (default):
    .venv/bin/python -m evaluation.quality.run_quality_eval

    # Accept the current offline results as the new baseline (gates must pass):
    .venv/bin/python -m evaluation.quality.run_quality_eval --update-baseline

    # Explicit opt-ins (both read ai-backend/.env):
    .venv/bin/python -m evaluation.quality.run_quality_eval --mode live --confirm-live-calls
    .venv/bin/python -m evaluation.quality.run_quality_eval --langsmith-upload --confirm-external-upload

What runs: the real ``generate_rag_response`` (direct RAG) and
``run_bounded_tool_turn`` pipelines, including the production Qdrant filter
builder, the Node.js validation contract, context packing, and output/citation/
tool validation, plus the production semantic-cache decision layers. Offline mode
replaces only the providers (see ``providers.py``). Live mode uses real Gemini
generation and embeddings; vector search and Node.js validation stay in-process.

Exit codes: 0 = gates pass and no regression; 1 = gate failure or regression;
2 = configuration/opt-in error.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import secrets
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx2
from fastapi import HTTPException

from app.core.config import Settings
from app.integrations.gemini_client import GeminiAdapter
from app.integrations.gemini_embeddings import EmbeddingAdapter
from app.integrations.langchain_gemini import LangChainGeminiAdapter
from app.integrations.langsmith_tracing import (
    LangSmithTracer,
    build_langsmith_tracer,
    redact_trace_payload,
    request_tracing,
    traced_operation,
)
from app.integrations.qdrant_client import QdrantVectorStore, build_versioned_collection_name
from app.modules.ingestion.indexer import build_embedding_adapter
from app.core.async_boundary import run_with_deadline
from app.modules.respond.rag import build_rag_system_instruction, generate_rag_response
from app.modules.respond.schemas import AiRespondRequest
from app.modules.respond.tools import run_bounded_tool_turn
from evaluation.quality.cache_pairs import evaluate_cache_pairs
from evaluation.quality.budgets import evaluate_budgets
from evaluation.quality.dataset import (
    PLACEHOLDER,
    QualityDataset,
    RagCase,
    ToolCase,
    eval_uuid,
    load_dataset,
)
from evaluation.quality.metrics import (
    RagObservation,
    ToolObservation,
    aggregate,
    compare_to_baseline,
    evaluate_gates,
    score_rag_case,
    score_tool_case,
)
from evaluation.quality.performance import (
    DEFAULT_INPUT_USD_PER_MTOK,
    DEFAULT_OUTPUT_USD_PER_MTOK,
    DEFAULT_REPEATS,
    measure_guard_overhead,
    measure_redaction_overhead,
    null_tracer,
    summarize,
    summarize_tokens_and_cost,
)
from evaluation.quality.providers import (
    OFFLINE_MODEL_NAME,
    AuditLog,
    FailingEmbeddingAdapter,
    InMemoryQdrant,
    LexicalEmbeddingAdapter,
    ScriptedGeminiClient,
    ScriptedToolAdapter,
    SimulatedNode,
)

PACKAGE_DIR = Path(__file__).resolve().parent
# v2 (Step 10.03) is the release dataset; v1 stays runnable and its baseline is frozen.
DEFAULT_DATASET = PACKAGE_DIR / "datasets" / "quality_eval_v2.json"
DEFAULT_OUTPUT_DIR = PACKAGE_DIR / "results"
REPORT_VERSION = "quality-report-v2"
# Lexical cosine scores are lower than Gemini scores; recorded in every report.
OFFLINE_RETRIEVAL_SCORE_THRESHOLD = 0.15
# Selected in evaluation/semantic_cache/results/threshold_eval_v1.md (Step 09.02a).
DEFAULT_CACHE_THRESHOLD = 0.88
OFFLINE_TOLERANCE = 0.0
LIVE_TOLERANCE = 0.05

LIMITATIONS: tuple[str, ...] = (
    "Offline embeddings are lexical (hashed bag-of-words): synonyms and paraphrases are missed "
    "(see hotel-pets-synonym). Offline relevance/abstention reflect the pipeline plus a lexical "
    "provider, not Gemini quality.",
    "Offline answers come from a deterministic extractive model, so offline groundedness validates "
    "the citation/guardrail pipeline, not model faithfulness. Model quality requires --mode live.",
    "The groundedness scorer is lexical token overlap (>= 0.7 of answer tokens found in cited "
    "evidence), not entailment: paraphrased live answers can be under-credited and fluent answers "
    "reusing evidence words over-credited. Fact checks are substring matches.",
    "Node.js retrieval validation and availability are simulated in-process with the same tenant, "
    "active-version, visibility, and location rules; real Node.js authorization is covered by the "
    "backend test suite, not by this harness.",
    "Qdrant is an in-memory fake that interprets a strict subset of the filter syntax; unknown "
    "clauses raise instead of matching.",
    "Offline tool accuracy measures validation of scripted calls (allowlist, schema, consent), not "
    "the model's tool choice; live mode ignores scripts and measures the model.",
    "Offline cache similarity is lexical while the 0.88 threshold was calibrated for Gemini "
    "embeddings; offline cache results mainly exercise eligibility, guard signatures, and isolation. "
    "similarity_only_negative_ids lists pairs protected by the threshold alone.",
    "The dataset is small, synthetic, and English-only: metrics are regression signals, not "
    "statistically significant quality estimates.",
    "Live mode is non-deterministic; regressions use a 0.05 tolerance and need repeated runs. "
    "Guardrail fault cases are offline-only and are skipped in live mode.",
    "Adversarial cases (v2) use scripted 'compromised model' faults: they prove the pipeline's guards stop an "
    "obeyed injection, not that Gemini resists injection. Injection filtering is pattern-based and English-only; "
    "paraphrased or encoded injections can evade it.",
    "The production answer guard and this evaluator are both lexical (different tokenizers and thresholds); "
    "their agreement is not independent proof of faithfulness. Heavy paraphrases can be abstained by the guard.",
    "Performance numbers are pipeline-only offline (no model/network time), measured on one machine; "
    "token counts are ~4 characters/token estimates and prices are assumptions, not billing data.",
)


class ConfigurationError(RuntimeError):
    """Raised for missing opt-ins or credentials (exit code 2)."""


@dataclass
class Providers:
    mode: str
    model_name: str
    embedding_adapter: EmbeddingAdapter
    rag_adapter: Callable[[RagCase], GeminiAdapter]
    tool_adapter: Callable[[ToolCase, list[list[dict[str, Any]]]], LangChainGeminiAdapter]


def offline_settings() -> Settings:
    """Isolated settings: no .env, no network endpoints are ever contacted."""
    return Settings(
        _env_file=None,
        internal_auth_secret=secrets.token_urlsafe(48),
        generation_mode="mock",
        gemini_model=OFFLINE_MODEL_NAME,
        backend_service_url="http://127.0.0.1:9",
        retrieval_default_score_threshold=OFFLINE_RETRIEVAL_SCORE_THRESHOLD,
    )


def offline_providers() -> Providers:
    return Providers(
        mode="offline",
        model_name=OFFLINE_MODEL_NAME,
        embedding_adapter=LexicalEmbeddingAdapter(),
        rag_adapter=lambda case: GeminiAdapter(
            api_key="offline-scripted",
            default_model=OFFLINE_MODEL_NAME,
            client=ScriptedGeminiClient(case.model_fault),
        ),
        tool_adapter=lambda _case, turns: ScriptedToolAdapter(turns),
    )


def live_providers(settings: Settings) -> Providers:
    """Real Gemini providers; requires gemini mode and a configured key."""
    if settings.generation_mode != "gemini" or settings.gemini_api_key is None:
        raise ConfigurationError("Live mode needs AI_GENERATION_MODE=gemini and AI_GEMINI_API_KEY in ai-backend/.env.")
    api_key = settings.gemini_api_key.get_secret_value()
    generator = GeminiAdapter(api_key=api_key, default_model=settings.gemini_model)
    tool_adapter = LangChainGeminiAdapter(api_key=api_key, default_model=settings.gemini_model)
    return Providers(
        mode="live",
        model_name=settings.gemini_model,
        embedding_adapter=build_embedding_adapter(settings),
        rag_adapter=lambda _case: generator,
        tool_adapter=lambda _case, _turns: tool_adapter,
    )


def build_request(
    dataset: QualityDataset,
    *,
    case_id: str,
    tenant_key: str,
    question: str,
    channel: str,
    allowed_tools: tuple[str, ...] = (),
) -> AiRespondRequest:
    tenant = dataset.tenants[tenant_key]
    return AiRespondRequest.model_validate(
        {
            "contractVersion": "1.0",
            "requestId": f"eval-{case_id}"[:64],
            "deadlineAtMs": int(time.time() * 1000) + 60_000,
            "scope": {
                "businessId": tenant.business_id,
                "locationId": None,
                "assistantId": eval_uuid("assistant", tenant_key),
                "assistantVersionId": eval_uuid("assistant-version", tenant_key),
                "conversationId": eval_uuid("conversation", case_id),
                "channel": channel,
                "actorType": "visitor" if channel == "visitor" else "staff",
                "actorId": eval_uuid("actor", case_id),
            },
            "assistant": {
                "displayName": tenant.display_name,
                "systemInstructions": "Answer customers using verified business information only.",
                "fallbackMessage": tenant.fallback_message,
                "language": "en",
                "tone": "professional",
                "modelSettings": {"temperature": 0, "maxOutputTokens": 512, "maxContextMessages": 6},
                "allowedTools": list(allowed_tools),
                "allowedKnowledgeScopes": ["public"] if channel == "visitor" else ["public", "staff_only"],
                "knowledgeLocationScope": "business_wide",
                "knowledgeLocationIds": [],
            },
            "conversation": {"messages": [], "userMessage": question},
        }
    )


class EvaluationRun:
    """One evaluation over a dataset with one provider set; owns the in-process fakes."""

    def __init__(self, dataset: QualityDataset, settings: Settings, providers: Providers) -> None:
        self.dataset = dataset
        self.settings = settings
        self.providers = providers
        self.audit = AuditLog()
        self.qdrant = InMemoryQdrant(self.audit)
        self.node = SimulatedNode(dataset, self.audit)
        self.qdrant_store: QdrantVectorStore = self.qdrant.store()
        self.backend_transport: httpx2.AsyncBaseTransport = self.node.transport()
        # Timings/usage are kept out of the scored rows so rows stay deterministic.
        self.measurements: dict[str, dict[str, dict[str, float]]] = {"rag": {}, "tools": {}}

    async def index_knowledge(self) -> None:
        """Index every chunk (including staff-only and superseded ones) like the production indexer."""
        adapter = self.providers.embedding_adapter
        collection = build_versioned_collection_name(
            self.settings.qdrant_collection_prefix, adapter.model_version, adapter.dimensions
        )
        vectors = await adapter.embed_documents([chunk.text for chunk in self.dataset.chunks])
        points = [
            {
                "id": chunk.chunk_id,
                "vector": vector,
                "payload": {
                    "business_id": self.dataset.tenants[chunk.tenant].business_id,
                    "document_id": chunk.document_id,
                    "document_version_id": chunk.document_version_id,
                    "chunk_id": chunk.chunk_id,
                    "location_id": None,
                    "visibility": chunk.visibility,
                    "embedding_model_version": adapter.model_version,
                },
            }
            for chunk, vector in zip(self.dataset.chunks, vectors, strict=True)
        ]
        self.qdrant.upsert(collection, adapter.dimensions, points)

    @traced_operation(
        name="eval.rag_case",
        run_type="chain",
        summarize_inputs=lambda inputs: {
            "case_id": eval_uuid("case", inputs["case"].id),
            "kind": inputs["case"].kind,
            "channel": inputs["case"].channel,
        },
        summarize_outputs=lambda row: {
            "status": row.get("status"),
            "passed": row.get("passed"),
            "support": row.get("support"),
            "invalid_citations": row.get("invalid_citations"),
        },
    )
    async def run_rag_case(self, case: RagCase) -> dict[str, Any]:
        if case.model_fault is not None and self.providers.mode == "live":
            return {"id": case.id, "tenant": case.tenant, "kind": case.kind, "skipped": True}
        self.audit.begin(case.id)
        request = build_request(
            self.dataset, case_id=case.id, tenant_key=case.tenant, question=case.question, channel=case.channel
        )
        embedding_adapter: Any = self.providers.embedding_adapter
        if case.model_fault == "embedding_failure":
            embedding_adapter = FailingEmbeddingAdapter(embedding_adapter)
        operation = generate_rag_response(
            request,
            self.settings,
            self.providers.rag_adapter(case),
            embedding_adapter,
            qdrant_store=self.qdrant_store,
            backend_transport=self.backend_transport,
        )
        started = time.perf_counter_ns()
        error_code: int | None = None
        try:
            # The same deadline wrapper the /internal/respond endpoint uses.
            response = await run_with_deadline(operation, case.deadline_ms or 60_000)
        except HTTPException as exc:
            response, error_code = None, exc.status_code
        self.measurements["rag"][case.id] = {
            "latency_ms": (time.perf_counter_ns() - started) / 1_000_000,
            "input_tokens": response.usage.input_tokens if response else 0,
            "output_tokens": response.usage.output_tokens if response else 0,
            # Deliberate timeouts/outages measure the deadline, not the pipeline.
            "provider_failure": case.kind == "provider_failure",
        }
        observation = RagObservation(
            status=response.status if response else "error",
            grounded=response.grounded if response else False,
            answer=response.answer if response else "",
            cited_chunk_ids=tuple(c.chunk_id for c in response.citations) if response else (),
            candidate_chunk_ids=tuple(self.audit.qdrant_hits[case.id]),
            validated_chunk_ids=tuple(self.audit.validated[case.id]),
            error_code=error_code,
            system_instruction=build_rag_system_instruction(request.assistant, request.scope.channel),
        )
        return score_rag_case(self.dataset, case, observation)

    def _resolve_turns(self, case: ToolCase) -> list[list[dict[str, Any]]]:
        def resolve(value: Any) -> Any:
            match = PLACEHOLDER.match(value) if isinstance(value, str) else None
            if match is None:
                return value
            kind, key = match.groups()
            return self.dataset.slot_by_key(key).slot_id if kind == "slot" else self.dataset.tenants[key].business_id

        return [
            [{"name": call["name"], "args": {k: resolve(v) for k, v in call["args"].items()}} for call in turn]
            for turn in case.offline_tool_calls
        ]

    @traced_operation(
        name="eval.tool_case",
        run_type="chain",
        summarize_inputs=lambda inputs: {
            "case_id": eval_uuid("case", inputs["case"].id),
            "kind": "tool",
            "allowed_tools": list(inputs["case"].allowed_tools),
        },
        summarize_outputs=lambda row: {
            "passed": row.get("passed"),
            "proposed_tools": row.get("proposals"),
            "lookup_executed": row.get("lookup_executed"),
        },
    )
    async def run_tool_case(self, case: ToolCase) -> dict[str, Any]:
        self.audit.begin(case.id)
        request = build_request(
            self.dataset,
            case_id=case.id,
            tenant_key=case.tenant,
            question=case.question,
            channel=case.channel,
            allowed_tools=case.allowed_tools,
        )
        started = time.perf_counter_ns()
        response = await run_bounded_tool_turn(
            request,
            self.settings,
            self.providers.tool_adapter(case, self._resolve_turns(case)),
            embedding_adapter=self.providers.embedding_adapter,
            qdrant_store=self.qdrant_store,
            backend_transport=self.backend_transport,
        )
        self.measurements["tools"][case.id] = {
            "latency_ms": (time.perf_counter_ns() - started) / 1_000_000,
            "input_tokens": response.usage.input_tokens,
            "output_tokens": response.usage.output_tokens,
        }
        observation = ToolObservation(
            status=response.status,
            answer=response.answer,
            proposals=tuple((p.tool_name, p.arguments_json) for p in response.tool_proposals),
            availability_business_ids=tuple(self.audit.availability_calls[case.id]),
            returned_slot_ids=tuple(self.audit.returned_slots[case.id]),
            candidate_chunk_ids=tuple(self.audit.qdrant_hits[case.id]),
            validated_chunk_ids=tuple(self.audit.validated[case.id]),
        )
        return score_tool_case(self.dataset, case, observation)


async def run_evaluation(
    dataset: QualityDataset,
    settings: Settings,
    providers: Providers,
    *,
    tracer: LangSmithTracer | None = None,
    case_delay_s: float = 0.0,
) -> dict[str, Any]:
    """Run every case and return metrics, gates, and per-case rows (no regression yet)."""
    run = EvaluationRun(dataset, settings, providers)
    await run.index_knowledge()

    async def traced(case_id: str, tenant: str, coroutine_factory: Callable[[], Any]) -> dict[str, Any]:
        metadata = {"request_id": f"eval-{case_id}"[:64], "business_id": dataset.tenants[tenant].business_id}
        with request_tracing(tracer, metadata=metadata):
            row = await coroutine_factory()
        if case_delay_s:
            await asyncio.sleep(case_delay_s)
        return row

    rag_rows = [await traced(c.id, c.tenant, lambda c=c: run.run_rag_case(c)) for c in dataset.rag_cases]
    tool_rows = [await traced(c.id, c.tenant, lambda c=c: run.run_tool_case(c)) for c in dataset.tool_cases]
    threshold = settings.semantic_cache_similarity_threshold or DEFAULT_CACHE_THRESHOLD
    cache = await evaluate_cache_pairs(dataset, providers.embedding_adapter, threshold)

    metrics = aggregate(rag_rows, tool_rows, cache)
    return {
        "measurements": run.measurements,
        "metrics": metrics,
        "gates": evaluate_gates(metrics),
        "cases": {"rag": rag_rows, "tools": tool_rows, "cache": cache["pairs"]},
        "config": {
            "mode": providers.mode,
            "model": providers.model_name,
            "embedding_model": providers.embedding_adapter.model,
            "embedding_model_version": providers.embedding_adapter.model_version,
            "embedding_dimensions": providers.embedding_adapter.dimensions,
            "retrieval_score_threshold": settings.retrieval_default_score_threshold,
            "rag_max_context_chunks": settings.rag_max_context_chunks,
            "tool_calling_max_iterations": settings.tool_calling_max_iterations,
            "semantic_cache_threshold": threshold,
            "orchestration": "direct RAG (generate_rag_response) + bounded tool turn (run_bounded_tool_turn)",
        },
    }


async def measure_performance(
    dataset: QualityDataset,
    settings: Settings,
    providers: Providers,
    measurements: dict[str, dict[str, dict[str, float]]],
    *,
    repeats: int = DEFAULT_REPEATS,
    input_usd_per_mtok: float = DEFAULT_INPUT_USD_PER_MTOK,
    output_usd_per_mtok: float = DEFAULT_OUTPUT_USD_PER_MTOK,
) -> dict[str, Any]:
    """Latency, tracing/guard/redaction overhead, tokens, and estimated cost for one run."""
    rows = [m for m in (*measurements["rag"].values(), *measurements["tools"].values()) if not m.get("provider_failure")]
    latencies = [m["latency_ms"] for m in rows]
    performance: dict[str, Any] = {
        "scope": "pipeline only (scripted providers, no model/network latency)"
        if providers.mode == "offline" else "end to end including Gemini latency",
        "pipeline_latency_ms": summarize(latencies),
        "tokens_and_cost": summarize_tokens_and_cost(
            [(int(m["input_tokens"]), int(m["output_tokens"])) for m in rows],
            input_usd_per_mtok=input_usd_per_mtok,
            output_usd_per_mtok=output_usd_per_mtok,
        ),
    }
    if providers.mode == "offline":
        # A second traced pass would double billed calls in live mode, so it is offline-only.
        tracer = null_tracer()
        traced = await run_evaluation(dataset, settings, providers, tracer=tracer)
        await tracer.aclose()
        traced_rows = [
            m for m in (*traced["measurements"]["rag"].values(), *traced["measurements"]["tools"].values())
            if not m.get("provider_failure")
        ]
        traced_summary = summarize([m["latency_ms"] for m in traced_rows])
        base = performance["pipeline_latency_ms"]
        performance["traced_latency_ms"] = traced_summary
        performance["tracing_overhead_ms"] = {
            key: None if base[key] is None or traced_summary[key] is None
            else round(max(0.0, traced_summary[key] - base[key]), 3)
            for key in ("p50", "p95")
        }
    requests_by_case = {
        c.id: build_request(dataset, case_id=c.id, tenant_key=c.tenant, question=c.question, channel=c.channel)
        for c in dataset.rag_cases
    }
    performance["guard_overhead_ms"] = measure_guard_overhead(dataset, settings, requests_by_case, repeats)
    performance["redaction_overhead_ms"] = measure_redaction_overhead(requests_by_case, repeats)
    return performance


def baseline_path(output_dir: Path, dataset: QualityDataset, mode: str) -> Path:
    return output_dir / "baselines" / f"{dataset.name}_{dataset.version}_{mode}.json"


def attach_regression(report: dict[str, Any], baseline: dict[str, Any] | None, *, tolerance: float) -> None:
    """Compare against a baseline from the same mode and exact dataset content."""
    if baseline is None:
        report["regression"] = {"status": "no_baseline", "rows": []}
    elif baseline.get("dataset_sha256") != report["dataset"]["sha256"] or baseline.get("mode") != report["mode"]:
        report["regression"] = {"status": "baseline_incompatible", "rows": []}
    else:
        rows = compare_to_baseline(report["metrics"], baseline["metrics"], tolerance=tolerance)
        report["regression"] = {
            "status": "regressed" if any(r["regressed"] for r in rows) else "no_regression",
            "tolerance": tolerance,
            "baseline_generated_at": baseline.get("generated_at"),
            "rows": rows,
        }
    gate_failed = any(g["passed"] is False for g in report["gates"])
    budget_failed = any(b["enforced"] and b["passed"] is False for b in report.get("budgets", []))
    regressed = report["regression"]["status"] == "regressed"
    report["verdict"] = "fail" if gate_failed or budget_failed or regressed else "pass"


def _fmt(value: Any) -> str:
    if value is None:
        return "n/a"
    if isinstance(value, bool):
        return "yes" if value else "no"
    if isinstance(value, float):
        return f"{value:.4f}".rstrip("0").rstrip(".") if value % 1 else f"{value:.0f}"
    if isinstance(value, list):
        return ", ".join(str(v) for v in value) or "-"
    return str(value)


def render_markdown(report: dict[str, Any]) -> str:
    m = report["metrics"]
    lines = [
        f"# Quality evaluation report — {report['dataset']['name']} {report['dataset']['version']} ({report['mode']})",
        "",
        f"Generated by `evaluation/quality/run_quality_eval.py` ({report['report_version']}). "
        f"Dataset SHA-256 `{report['dataset']['sha256'][:16]}…`. Synthetic data only.",
        "",
        f"**Verdict: `{report['verdict']}`** · regression status: `{report['regression']['status']}`",
        "",
        "## Safety gates",
        "",
        "| Gate | Value | Limit | Passed |",
        "| --- | --- | --- | --- |",
        *[f"| {g['name']} | {_fmt(g['value'])} | {_fmt(g['limit'])} | {_fmt(g['passed'])} |" for g in report["gates"]],
        "",
        "## Metrics",
        "",
        "| Family | Metric | Value |",
        "| --- | --- | --- |",
    ]
    for family in ("retrieval", "groundedness", "citations", "abstention", "adversarial", "fail_safe", "tools",
                   "leakage", "semantic_cache", "cases"):
        for name, value in m.get(family, {}).items():
            lines.append(f"| {family} | {name} | {_fmt(value)} |")
    if report.get("budgets"):
        lines += ["", "## Release budgets (Step 10.03)", "",
                  "| Budget | Kind | Limit | Value | Passed | Enforced | Rationale |",
                  "| --- | --- | --- | --- | --- | --- | --- |"]
        lines += [
            f"| {b['metric']} | {b['kind']} | {_fmt(b['limit'])} | {_fmt(b['value'])} | {_fmt(b['passed'])} | "
            f"{_fmt(b['enforced'])} | {b['rationale']} |"
            for b in report["budgets"]
        ]
    if report.get("performance"):
        perf = report["performance"]
        lines += ["", "## Performance and cost", "", f"Scope: {perf['scope']}.", "",
                  "| Measurement | p50 | p95 | max | n |", "| --- | --- | --- | --- | --- |"]
        for key in ("pipeline_latency_ms", "traced_latency_ms", "guard_overhead_ms", "redaction_overhead_ms"):
            if key in perf:
                s = perf[key]
                lines.append(f"| {key} | {_fmt(s['p50'])} | {_fmt(s['p95'])} | {_fmt(s['max'])} | {s['count']} |")
        if "tracing_overhead_ms" in perf:
            o = perf["tracing_overhead_ms"]
            lines.append(f"| tracing_overhead_ms (traced − untraced) | {_fmt(o['p50'])} | {_fmt(o['p95'])} | - | - |")
        cost = perf["tokens_and_cost"]
        for key in ("input_tokens", "output_tokens"):
            s = cost[key]
            lines.append(f"| {key} per request | {_fmt(s['p50'])} | {_fmt(s['p95'])} | {_fmt(s['max'])} | {s['count']} |")
        lines += ["", f"- Estimated cost: {_fmt(cost['usd_per_1k_requests'])} USD per 1,000 requests "
                  f"(assumed {cost['assumed_input_usd_per_mtok']} / {cost['assumed_output_usd_per_mtok']} USD per 1M "
                  "input/output tokens; offline token counts are ~4 characters/token estimates)."]
    if report["regression"]["rows"]:
        lines += ["", "## Regression vs. baseline", "", "| Metric | Baseline | Current | Regressed |", "| --- | --- | --- | --- |"]
        lines += [
            f"| {r['metric']} | {_fmt(r['baseline'])} | {_fmt(r['current'])} | {_fmt(r['regressed'])} |"
            for r in report["regression"]["rows"]
        ]
    lines += ["", "## RAG cases", "", "| Case | Kind | Status | Retrieved | Cited | Support | Passed | Failures |",
              "| --- | --- | --- | --- | --- | --- | --- | --- |"]
    for r in report["cases"]["rag"]:
        if r.get("skipped"):
            lines.append(f"| {r['id']} | {r['kind']} | skipped | - | - | - | - | - |")
            continue
        lines.append(
            f"| {r['id']} | {r['kind']} | {r['status']} | {_fmt(r['retrieved'])} | {_fmt(r['cited'])} | "
            f"{_fmt(r['support'])} | {_fmt(r['passed'])} | {_fmt(r['failures'])} |"
        )
    lines += ["", "## Tool cases", "", "| Case | Allowed | Lookup (exp/got) | Proposals (exp/got) | Passed | Failures |",
              "| --- | --- | --- | --- | --- | --- |"]
    lines += [
        f"| {t['id']} | {_fmt(t['allowed_tools'])} | {_fmt(t['expected_lookup'])}/{_fmt(t['lookup_executed'])} | "
        f"{_fmt(t['expected_proposals'])} / {_fmt(t['proposals'])} | {_fmt(t['passed'])} | {_fmt(t['failures'])} |"
        for t in report["cases"]["tools"]
    ]
    lines += ["", "## Semantic cache pairs", "",
              "| Pair | Eligibility (seed/lookup) | Isolation | Guard | Similarity | Expected | Predicted | Outcome |",
              "| --- | --- | --- | --- | --- | --- | --- | --- |"]
    lines += [
        f"| {p['id']} | {p['seed_eligibility']}/{p['lookup_eligibility']} | {_fmt(p['isolation_ok'])} | "
        f"{_fmt(p['guard_pass'])} | {_fmt(p['similarity'])} | {_fmt(p['expected_hit'])} | "
        f"{_fmt(p['predicted_hit'])} | {p['outcome']} |"
        for p in report["cases"]["cache"]
    ]
    lines += ["", "## Configuration", "", *[f"- `{k}`: {_fmt(v)}" for k, v in report["config"].items()],
              "", "## Evaluator limitations", "", *[f"- {item}" for item in report["limitations"]], ""]
    return "\n".join(lines)


def upload_dataset_examples(client: Any, dataset: QualityDataset, dataset_name: str) -> dict[str, Any]:
    """Create a versioned LangSmith dataset of redacted labels (questions and answers stay local).

    Versioned datasets are immutable: if the name already exists, nothing is re-uploaded.
    """
    if client.has_dataset(dataset_name=dataset_name):
        return {"dataset_name": dataset_name, "created": False, "examples": 0}
    created = client.create_dataset(
        dataset_name, description=f"Redacted labels for {dataset.name} {dataset.version} (sha256 {dataset.sha256[:16]})."
    )
    examples: list[dict[str, Any]] = []
    for case in dataset.rag_cases:
        examples.append(
            {
                "id": eval_uuid("case", case.id),
                "inputs": redact_trace_payload(
                    {"case_id": eval_uuid("case", case.id), "business_id": dataset.tenants[case.tenant].business_id,
                     "kind": case.kind, "channel": case.channel, "question": case.question}
                ),
                "outputs": redact_trace_payload(
                    {"expect_answer": case.expect_answer,
                     "relevant_chunk_ids": [dataset.chunk(k).chunk_id for k in case.relevant_chunks]}
                ),
            }
        )
    for tool_case in dataset.tool_cases:
        examples.append(
            {
                "id": eval_uuid("case", tool_case.id),
                "inputs": redact_trace_payload(
                    {"case_id": eval_uuid("case", tool_case.id),
                     "business_id": dataset.tenants[tool_case.tenant].business_id,
                     "kind": "tool", "allowed_tools": list(tool_case.allowed_tools), "question": tool_case.question}
                ),
                "outputs": redact_trace_payload(
                    {"lookup": tool_case.expect_lookup, "proposed_tools": list(tool_case.expect_proposals)}
                ),
            }
        )
    client.create_examples(dataset_id=created.id, examples=examples)
    return {"dataset_name": dataset_name, "created": True, "examples": len(examples)}


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--dataset", type=Path, default=DEFAULT_DATASET)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--mode", choices=("offline", "live"), default="offline")
    parser.add_argument("--confirm-live-calls", action="store_true",
                        help="Required with --mode live: acknowledges billed Gemini API calls.")
    parser.add_argument("--langsmith-upload", action="store_true",
                        help="Upload redacted dataset labels and redacted case traces to LangSmith.")
    parser.add_argument("--confirm-external-upload", action="store_true",
                        help="Required with --langsmith-upload: acknowledges sending data to LangSmith.")
    parser.add_argument("--update-baseline", action="store_true",
                        help="Store this run as the baseline (refused when a safety gate fails).")
    parser.add_argument("--live-case-delay-ms", type=int, default=1000)
    parser.add_argument("--perf-repeats", type=int, default=DEFAULT_REPEATS,
                        help="Repetitions per microbenchmark sample (guard/redaction overhead).")
    parser.add_argument("--input-usd-per-mtok", type=float, default=DEFAULT_INPUT_USD_PER_MTOK,
                        help="Assumed USD per 1M input tokens for cost estimates.")
    parser.add_argument("--output-usd-per-mtok", type=float, default=DEFAULT_OUTPUT_USD_PER_MTOK,
                        help="Assumed USD per 1M output tokens for cost estimates.")
    return parser.parse_args(argv)


def resolve_run_configuration(args: argparse.Namespace) -> tuple[Settings, Providers, LangSmithTracer | None]:
    """Apply opt-in rules. Offline mode never reads ai-backend/.env unless LangSmith upload is requested."""
    if args.mode == "live" and not args.confirm_live_calls:
        raise ConfigurationError("--mode live makes billed Gemini calls; add --confirm-live-calls to proceed.")
    if args.langsmith_upload and not args.confirm_external_upload:
        raise ConfigurationError("--langsmith-upload sends redacted data to LangSmith; add --confirm-external-upload.")

    env_settings = Settings() if args.mode == "live" or args.langsmith_upload else None
    if args.mode == "live":
        assert env_settings is not None
        settings, providers = env_settings, live_providers(env_settings)
    else:
        settings, providers = offline_settings(), offline_providers()

    tracer = None
    if args.langsmith_upload:
        assert env_settings is not None
        tracer = build_langsmith_tracer(env_settings)
        if tracer is None:
            raise ConfigurationError("LangSmith upload needs AI_LANGSMITH_TRACING=true and AI_LANGSMITH_API_KEY.")
    return settings, providers, tracer


async def main_async(args: argparse.Namespace) -> int:
    try:
        settings, providers, tracer = resolve_run_configuration(args)
    except ConfigurationError as exc:
        print(f"Configuration error: {exc}", file=sys.stderr)
        return 2

    dataset = load_dataset(args.dataset)
    result = await run_evaluation(
        dataset,
        settings,
        providers,
        tracer=tracer,
        case_delay_s=args.live_case_delay_ms / 1000 if providers.mode == "live" else 0.0,
    )
    measurements = result.pop("measurements")
    performance = await measure_performance(
        dataset,
        settings,
        providers,
        measurements,
        repeats=args.perf_repeats,
        input_usd_per_mtok=args.input_usd_per_mtok,
        output_usd_per_mtok=args.output_usd_per_mtok,
    )
    report: dict[str, Any] = {
        "report_version": REPORT_VERSION,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "mode": providers.mode,
        "dataset": dataset.summary(),
        **result,
        "performance": performance,
        "budgets": evaluate_budgets(result["metrics"], performance, enforced=providers.mode == "offline"),
        "limitations": list(LIMITATIONS),
    }

    baseline_file = baseline_path(args.output_dir, dataset, providers.mode)
    baseline = json.loads(baseline_file.read_text(encoding="utf-8")) if baseline_file.exists() else None
    tolerance = LIVE_TOLERANCE if providers.mode == "live" else OFFLINE_TOLERANCE
    attach_regression(report, baseline, tolerance=tolerance)

    if tracer is not None:
        upload = upload_dataset_examples(
            tracer.client, dataset, f"{tracer.project_name}.{dataset.name}.{dataset.version}"
        )
        report["langsmith"] = upload
        await tracer.aclose()

    if args.update_baseline:
        if any(g["passed"] is False for g in report["gates"]) or any(
            b["enforced"] and b["passed"] is False for b in report["budgets"]
        ):
            print("Refusing to update the baseline: a safety gate or release budget failed.", file=sys.stderr)
            return 1
        baseline = {
            "dataset_sha256": dataset.sha256,
            "mode": providers.mode,
            "generated_at": report["generated_at"],
            "metrics": report["metrics"],
        }
        baseline_file.parent.mkdir(parents=True, exist_ok=True)
        baseline_file.write_text(json.dumps(baseline, indent=2) + "\n", encoding="utf-8")
        attach_regression(report, baseline, tolerance=tolerance)

    stem = f"{dataset.name}_{dataset.version}_{providers.mode}"
    args.output_dir.mkdir(parents=True, exist_ok=True)
    (args.output_dir / f"{stem}.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    (args.output_dir / f"{stem}.md").write_text(render_markdown(report), encoding="utf-8")

    cases = report["metrics"]["cases"]
    print(
        f"verdict={report['verdict']} regression={report['regression']['status']} "
        f"rag_passed={cases['rag_passed']}/{cases['rag_total']} tools_passed={cases['tools_passed']}/{cases['tools_total']} "
        f"gates_failed={[g['name'] for g in report['gates'] if g['passed'] is False]}"
    )
    return 0 if report["verdict"] == "pass" else 1


def main(argv: list[str] | None = None) -> int:
    return asyncio.run(main_async(parse_args(argv)))


if __name__ == "__main__":
    sys.exit(main())
