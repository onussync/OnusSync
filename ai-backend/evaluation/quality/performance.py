"""Offline latency, guard/redaction overhead, token, and cost measurement (Step 10.03).

All numbers here are *pipeline* measurements on the local machine. Offline runs use
scripted providers, so model and network latency are excluded; live runs include them.

- Pipeline latency: wall time per case (retrieval + validation + generation call +
  guards), p50/p95/max, untraced.
- Tracing overhead: the same cases with tracing enabled through the production
  redacting client (``langsmith_client_options``) on an in-memory HTTP session, so
  anonymizer/scrubbing/serialization cost is real but nothing leaves the machine.
- Guard overhead: microbenchmark of retrieved-content sanitization plus answer guards
  (support + system-prompt leak) on representative answers built from the dataset.
- Redaction overhead: microbenchmark of ``redact_trace_payload`` on the run payloads a
  traced request produces (request, prompt messages, response).
- Tokens and cost: per-request input/output token estimates (offline: ~4 characters
  per token over the real prompt; live: provider usage) times configurable prices.
"""

from __future__ import annotations

import math
import time
from collections.abc import Callable, Sequence
from typing import Any

import requests

from app.core.config import Settings
from app.integrations.langsmith_tracing import (
    LangSmithTracer,
    RedactingLangSmithClient,
    langsmith_client_options,
    redact_trace_payload,
)
from app.modules.respond.answer_support import enforce_answer_guards, guard_settings
from app.modules.respond.prompt_injection import strip_instruction_like_sentences
from app.modules.respond.rag import build_rag_system_instruction
from app.modules.respond.schemas import AiCitation
from app.modules.retrieval.schemas import ValidatedRetrievalResult
from evaluation.quality.dataset import QualityDataset

# Assumed list prices (USD per 1M tokens) for a Gemini Flash-Lite class model. These are
# assumptions recorded in every report, not verified billing data; override with
# --input-usd-per-mtok / --output-usd-per-mtok and check current provider pricing.
DEFAULT_INPUT_USD_PER_MTOK = 0.10
DEFAULT_OUTPUT_USD_PER_MTOK = 0.40
DEFAULT_REPEATS = 30


def percentile(values: Sequence[float], q: float) -> float | None:
    """Nearest-rank percentile (q in 0..100)."""
    if not values:
        return None
    ordered = sorted(values)
    rank = max(1, math.ceil(q / 100 * len(ordered)))
    return ordered[rank - 1]


def summarize(values: Sequence[float], digits: int = 3) -> dict[str, Any]:
    def rounded(value: float | None) -> float | None:
        return None if value is None else round(value, digits)

    return {
        "count": len(values),
        "p50": rounded(percentile(values, 50)),
        "p95": rounded(percentile(values, 95)),
        "max": rounded(max(values) if values else None),
    }


class NullSession(requests.Session):
    """In-memory LangSmith transport: accepts every upload, sends nothing."""

    def request(self, method: str, url: str, **kwargs: Any) -> requests.Response:  # type: ignore[override]
        response = requests.Response()
        response.status_code = 200
        response._content = b"{}"
        response.url = url
        response.headers["content-type"] = "application/json"
        return response


def null_tracer() -> LangSmithTracer:
    """Production redacting client options with an in-memory transport."""
    settings = Settings(
        _env_file=None,
        internal_auth_secret="x" * 48,
        generation_mode="mock",
        langsmith_tracing=True,
        langsmith_api_key="offline-overhead-benchmark",
        langsmith_endpoint="http://127.0.0.1:9",
        langsmith_project="offline-overhead-benchmark",
    )
    client = RedactingLangSmithClient(**langsmith_client_options(settings), session=NullSession(), info={})
    return LangSmithTracer(client=client, project_name=settings.langsmith_project)


def _time_ms(operation: Callable[[], Any], repeats: int) -> list[float]:
    samples = []
    for _ in range(repeats):
        started = time.perf_counter_ns()
        operation()
        samples.append((time.perf_counter_ns() - started) / 1_000_000)
    return samples


def _as_result(dataset: QualityDataset, chunk_key: str) -> ValidatedRetrievalResult:
    chunk = dataset.chunk(chunk_key)
    citation = {
        "documentId": chunk.document_id, "documentVersionId": chunk.document_version_id,
        "chunkId": chunk.chunk_id, "title": chunk.document_title,
        "sourceFilename": f"{chunk.document_key}.txt", "versionNumber": 1, "headingPath": [],
    }
    return ValidatedRetrievalResult.model_validate(
        {**citation, "chunkIndex": chunk.index, "score": 0.9, "chunkText": chunk.text, "sourceType": "txt",
         "mimeType": "text/plain", "visibility": chunk.visibility, "locationId": None, "chunkVersion": "chunk-v1",
         "charStart": 0, "charEnd": len(chunk.text), "citation": citation}
    )


def measure_guard_overhead(
    dataset: QualityDataset, settings: Settings, requests_by_case: dict[str, Any], repeats: int
) -> dict[str, Any]:
    """Per request: sanitize a full context (up to rag_max_context_chunks) + answer guards."""
    samples: list[float] = []
    for case in dataset.rag_cases:
        if not case.relevant_chunks or case.id not in requests_by_case:
            continue
        request = requests_by_case[case.id]
        tenant_chunks = [c.key for c in dataset.chunks if c.tenant == case.tenant and c.active]
        context = [_as_result(dataset, key) for key in tenant_chunks[: settings.rag_max_context_chunks]]
        cited = _as_result(dataset, case.relevant_chunks[0])
        citation_map = {"C1": cited}
        citations = [AiCitation(sourceId=cited.document_id, chunkId=cited.chunk_id, title=cited.title)]
        answer = f"{cited.chunk_text} [C1]"
        system_instruction = build_rag_system_instruction(request.assistant, request.scope.channel)
        guard_kwargs = guard_settings(settings)

        def run_guards() -> None:
            for item in context:
                strip_instruction_like_sentences(item.chunk_text)
            enforce_answer_guards(
                "completed", True, answer, citations, citation_map=citation_map,
                system_instruction=system_instruction, fallback_message="fallback", **guard_kwargs,
            )

        samples.extend(_time_ms(run_guards, repeats))
    return summarize(samples)


def measure_redaction_overhead(requests_by_case: dict[str, Any], repeats: int) -> dict[str, Any]:
    """Per request: redact three representative run payloads (request, messages, response)."""
    samples: list[float] = []
    for request in requests_by_case.values():
        request_payload = request.model_dump(mode="json", by_alias=True)
        messages_payload = {
            "messages": [[
                {"lc": 1, "type": "constructor", "id": ["langchain", "schema", "messages", "SystemMessage"],
                 "kwargs": {"content": build_rag_system_instruction(request.assistant, request.scope.channel),
                            "type": "system"}},
                {"lc": 1, "type": "constructor", "id": ["langchain", "schema", "messages", "HumanMessage"],
                 "kwargs": {"content": request.conversation.user_message, "type": "human"}},
            ]]
        }
        response_payload = {"status": "completed", "answer": request.conversation.user_message,
                            "usage_metadata": {"input_tokens": 900, "output_tokens": 40, "total_tokens": 940}}

        def redact_all() -> None:
            for payload in (request_payload, messages_payload, response_payload):
                redact_trace_payload(payload)

        samples.extend(_time_ms(redact_all, repeats))
    return summarize(samples)


def summarize_tokens_and_cost(
    usage: Sequence[tuple[int, int]], *, input_usd_per_mtok: float, output_usd_per_mtok: float
) -> dict[str, Any]:
    inputs = [u[0] for u in usage]
    outputs = [u[1] for u in usage]
    costs = [(i * input_usd_per_mtok + o * output_usd_per_mtok) / 1_000_000 for i, o in usage]
    return {
        "requests": len(usage),
        "input_tokens": summarize(inputs, 0),
        "output_tokens": summarize(outputs, 0),
        "total_input_tokens": sum(inputs),
        "total_output_tokens": sum(outputs),
        "assumed_input_usd_per_mtok": input_usd_per_mtok,
        "assumed_output_usd_per_mtok": output_usd_per_mtok,
        "usd_per_request_mean": round(sum(costs) / len(costs), 8) if costs else None,
        "usd_per_1k_requests": round(1000 * sum(costs) / len(costs), 5) if costs else None,
    }
