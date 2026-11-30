"""Opt-in, redacted LangSmith tracing for AI operations (Step 10.01).

Privacy model: traces describe the *shape* of an AI turn (which steps ran, how long
they took, token usage, routing decisions, and opaque tenant/request identifiers),
never its *content*. Prompts, user messages, history, retrieved chunk text, model
answers, tool arguments, and exception messages stay inside OnusSync, where
PostgreSQL access control applies. Trace access is not tenant UI access.

Three layers enforce this:

1. Span summaries: each explicitly traced operation exports a small, hand-picked
   summary of its inputs and outputs instead of its raw arguments.
2. Default-deny redaction (``redact_trace_payload``): the LangSmith client's
   anonymizer runs on every exported inputs/outputs/metadata/error payload,
   including runs created automatically by LangChain and LangGraph. Strings
   survive only under allowlisted keys and only if they look like identifiers.
3. Envelope scrubbing (``RedactingLangSmithClient``): run fields the anonymizer
   does not cover (``extra.invocation_params``, runtime details, events,
   serialized manifests, attachments) are redacted or dropped before export.

Tracing never decides a business outcome. Export happens on the SDK's bounded
background queue; export failures are logged by exception type only, and any
failure inside the redaction code drops the run instead of sending it unredacted.
"""

from __future__ import annotations

import asyncio
import logging
import os
import re
from collections.abc import Callable, Iterator, Mapping
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, TypeVar

from langsmith import Client, traceable
from langsmith import utils as langsmith_utils
from langsmith.run_helpers import tracing_context

if TYPE_CHECKING:
    from app.core.config import Settings

logger = logging.getLogger(__name__)

F = TypeVar("F", bound=Callable[..., Any])

REDACTED = "[REDACTED]"
TRACE_TAG = "ai-backend"

_MAX_DEPTH = 12
_MAX_LIST_ITEMS = 50
# Large integers are usually identifiers (phone, card, account numbers), not metrics.
_MAX_SAFE_NUMBER = 1_000_000
# Numeric lists at least this long are treated as embedding vectors. Embeddings can
# be partially inverted back into text, so they are never exported.
_MIN_VECTOR_LENGTH = 16

_SAFE_TOKEN = re.compile(r"^[A-Za-z0-9._:=\-]{1,128}$")
_SAFE_KEY = re.compile(r"^[A-Za-z0-9_.:\-]{1,64}$")
_UUID = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)
_ID_KEY = re.compile(r"(?:^id|_id|Id|_ids|Ids)$")
_EXCEPTION_REPR = re.compile(r"^\s*([A-Za-z_][A-Za-z0-9_.]{0,127})\(")

# Keys whose values are code-defined identifiers or enums. Values must still match
# _SAFE_TOKEN (no whitespace or free text), so a misplaced sentence is redacted.
_TOKEN_VALUE_KEYS = frozenset(
    {
        "request_id",
        "requestId",
        "thread_id",
        "threadId",
        "workflow_run_id",
        "workflowRunId",
        "interrupt_id",
        "interruptId",
        "checkpoint_ns",
        "langgraph_checkpoint_ns",
        "langgraph_node",
        "langgraph_triggers",
        "langgraph_path",
        "ls_provider",
        "ls_model_name",
        "ls_model_type",
        "ls_method",
        "ls_integration",
        "model",
        "model_name",
        "model_used",
        "embedding_model",
        "embedding_model_version",
        "prompt_version",
        "promptVersion",
        "mode",
        "orchestration_mode",
        "transport",
        "channel",
        "status",
        "finish_reason",
        "fallback_reason",
        "decision",
        "decision_summary",
        "booking_status",
        "bookingStatus",
        "intent",
        "type",
        "run_type",
        "kind",
        "layer",
        "tool_name",
        "toolName",
        "allowed_tools",
        "proposed_tools",
        "knowledge_scopes",
    }
)
# Pseudonymous end-user identifiers are not exported even though they are UUIDs.
_DENIED_KEYS = frozenset({"actor_id", "actorId"})
# Run envelope fields with no diagnostic value that can carry content.
_DROPPED_ENVELOPE_FIELDS = ("serialized", "events", "attachments")
# Ambient LangSmith settings that would send copies of runs to other endpoints.
_UNSUPPORTED_ENV_VARS = ("LANGSMITH_RUNS_ENDPOINTS", "LANGCHAIN_RUNS_ENDPOINTS")


def _redact_string(value: str, key: str | None) -> str:
    if key is None or key in _DENIED_KEYS:
        return REDACTED
    if key == "error":
        # Keep only the exception class: messages and tracebacks can echo user input.
        match = _EXCEPTION_REPR.match(value)
        return match.group(1) if match else REDACTED
    if key in _TOKEN_VALUE_KEYS and _SAFE_TOKEN.match(value):
        return value
    if _ID_KEY.search(key) and _UUID.match(value):
        return value
    return REDACTED


def _is_numeric_vector(value: list[Any] | tuple[Any, ...]) -> bool:
    return len(value) >= _MIN_VECTOR_LENGTH and all(
        isinstance(item, (int, float)) and not isinstance(item, bool) for item in value
    )


def _redact(value: Any, key: str | None, depth: int) -> Any:
    if depth > _MAX_DEPTH:
        return "[TRUNCATED]"
    if key in _DENIED_KEYS:
        return REDACTED
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value if abs(value) < _MAX_SAFE_NUMBER else "[REDACTED_NUMBER]"
    if isinstance(value, str):
        return _redact_string(value, key)
    if isinstance(value, Mapping):
        redacted: dict[str, Any] = {}
        for index, (raw_key, item) in enumerate(value.items()):
            item_key = str(raw_key)
            if not _SAFE_KEY.match(item_key):
                redacted[f"[REDACTED_KEY_{index}]"] = REDACTED
                continue
            redacted[item_key] = _redact(item, item_key, depth + 1)
        return redacted
    if isinstance(value, (list, tuple)):
        if _is_numeric_vector(value):
            return f"[REDACTED_VECTOR:{len(value)}]"
        # List items inherit the parent key, so ["a", "b"] under "allowed_tools" is
        # judged by the same rule as a single value.
        items = [_redact(item, key, depth + 1) for item in value[:_MAX_LIST_ITEMS]]
        if len(value) > _MAX_LIST_ITEMS:
            items.append(f"[TRUNCATED:{len(value) - _MAX_LIST_ITEMS}]")
        return items
    return f"[REDACTED:{type(value).__name__}]"


def redact_trace_payload(payload: Any) -> dict[str, Any]:
    """Default-deny redaction applied to every exported run payload. Never raises."""
    try:
        result = _redact(payload, None, 0)
    except Exception:  # noqa: BLE001 - redaction must never break a request
        return {"redaction_failed": True}
    return result if isinstance(result, dict) else {"value": result}


def _scrub_run_envelope(fields: dict[str, Any]) -> dict[str, Any]:
    """Redact or drop run fields that bypass the client's anonymizer."""
    scrubbed = dict(fields)
    for field in _DROPPED_ENVELOPE_FIELDS:
        scrubbed.pop(field, None)
    extra = scrubbed.get("extra")
    if isinstance(extra, Mapping):
        # "runtime" (host platform and library details) is dropped; everything else,
        # including LangChain's invocation_params, goes through the same policy.
        scrubbed["extra"] = {
            str(name): _redact(value, str(name), 1)
            for name, value in extra.items()
            if name != "runtime" and _SAFE_KEY.match(str(name))
        }
    tags = scrubbed.get("tags")
    if tags is not None:
        scrubbed["tags"] = [
            tag for tag in tags if isinstance(tag, str) and _SAFE_TOKEN.match(tag)
        ]
    return scrubbed


class RedactingLangSmithClient(Client):
    """LangSmith client that scrubs every run before the SDK serializes it.

    LangSmith's RunTree and LangChain's tracer both send runs through ``create_run``
    and ``update_run``, so these two public methods are the single export choke point.
    If scrubbing fails the run is dropped (fail closed), never sent unredacted.
    """

    def create_run(self, *args: Any, **kwargs: Any) -> None:
        try:
            scrubbed = _scrub_run_envelope(kwargs)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Dropped LangSmith run: scrubbing failed (%s).", type(exc).__name__)
            return None
        return super().create_run(*args, **scrubbed)

    def update_run(self, *args: Any, **kwargs: Any) -> None:
        try:
            scrubbed = _scrub_run_envelope(kwargs)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Dropped LangSmith run update: scrubbing failed (%s).", type(exc).__name__)
            return None
        return super().update_run(*args, **scrubbed)


def _report_export_failure(exc: Exception) -> None:
    """Telemetry outages are logged by type only; exception text can contain URLs."""
    logger.warning(
        "LangSmith trace export failed (%s); continuing without telemetry.",
        type(exc).__name__,
    )


@dataclass(frozen=True)
class LangSmithTracer:
    """Configured redacting client plus the destination project."""

    client: Client
    project_name: str

    async def aclose(self, timeout_s: float = 5.0) -> None:
        """Best-effort flush of queued runs on shutdown, bounded by ``timeout_s``."""
        try:
            await asyncio.wait_for(
                asyncio.to_thread(self.client.flush, timeout_s), timeout=timeout_s + 1
            )
        except Exception as exc:  # noqa: BLE001 - shutdown must not fail on telemetry
            logger.warning("LangSmith flush on shutdown failed (%s).", type(exc).__name__)


def disable_ambient_langsmith_tracing() -> None:
    """Turn off env-driven tracing so only ``request_tracing`` can enable export.

    LangChain would otherwise trace every runnable with an unredacted global client
    whenever LANGSMITH_TRACING/LANGCHAIN_TRACING_V2 is set in the environment.
    """
    os.environ["LANGSMITH_TRACING"] = "false"
    os.environ["LANGCHAIN_TRACING_V2"] = "false"
    # The SDK memoizes env lookups; clear it so the override takes effect immediately.
    langsmith_utils.get_env_var.cache_clear()


def langsmith_client_options(settings: Settings) -> dict[str, Any]:
    """Production client options (shared by the builder and offline overhead benchmarks)."""
    if settings.langsmith_api_key is None:
        raise ValueError("A LangSmith API key is required to build client options.")
    return {
        "api_url": settings.langsmith_endpoint,
        "api_key": settings.langsmith_api_key.get_secret_value(),
        "anonymizer": redact_trace_payload,
        "omit_traced_runtime_info": True,
        "tracing_mode": "langsmith",
        "tracing_sampling_rate": settings.langsmith_sample_rate,
        "tracing_error_callback": _report_export_failure,
    }


def build_langsmith_tracer(settings: Settings) -> LangSmithTracer | None:
    """Create the redacting tracer when enabled. Returns None instead of failing startup."""
    if not settings.langsmith_tracing or settings.langsmith_api_key is None:
        return None
    for env_name in _UNSUPPORTED_ENV_VARS:
        if os.environ.get(env_name):
            logger.warning(
                "%s is set; LangSmith tracing disabled because replica endpoints "
                "are not supported.",
                env_name,
            )
            return None
    try:
        client = RedactingLangSmithClient(**langsmith_client_options(settings))
    except Exception as exc:  # noqa: BLE001 - observability must not block startup
        logger.warning(
            "LangSmith client initialization failed (%s); tracing disabled.",
            type(exc).__name__,
        )
        return None
    logger.info(
        "LangSmith tracing enabled (project=%s, sample_rate=%s).",
        settings.langsmith_project,
        settings.langsmith_sample_rate,
    )
    return LangSmithTracer(client=client, project_name=settings.langsmith_project)


@contextmanager
def request_tracing(
    tracer: LangSmithTracer | None, *, metadata: Mapping[str, Any]
) -> Iterator[None]:
    """Scope tracing to one internal request.

    With a tracer, every traced span and LangChain/LangGraph run inside the block is
    exported through the redacting client and tagged with the request ``metadata``
    (opaque correlation IDs). Without one, tracing is explicitly disabled for the
    block, regardless of environment variables. Business exceptions propagate
    unchanged; a failure to set up tracing only disables it for this request.
    """
    stack = ExitStack()
    try:
        if tracer is None:
            stack.enter_context(tracing_context(enabled=False))
        else:
            stack.enter_context(
                tracing_context(
                    enabled=True,
                    client=tracer.client,
                    project_name=tracer.project_name,
                    metadata=dict(metadata),
                    tags=[TRACE_TAG],
                    replicas=[],
                )
            )
    except Exception as exc:  # noqa: BLE001
        stack.close()
        stack = ExitStack()
        logger.warning("LangSmith request tracing setup failed (%s).", type(exc).__name__)
    with stack:
        yield


def _never_raise(summarize: Callable[[Any], dict[str, Any]]) -> Callable[[Any], dict[str, Any]]:
    def safe_summary(value: Any) -> dict[str, Any]:
        try:
            return summarize(value)
        except Exception:  # noqa: BLE001 - a summary bug must not affect the operation
            return {"summary_failed": True}

    return safe_summary


def traced_operation(
    *,
    name: str,
    run_type: str,
    summarize_inputs: Callable[[dict[str, Any]], dict[str, Any]],
    summarize_outputs: Callable[[Any], dict[str, Any]],
) -> Callable[[F], F]:
    """Trace a function as a LangSmith span that exports only explicit summaries.

    ``summarize_inputs`` receives the bound arguments by name; ``summarize_outputs``
    receives the return value. Both should return identifiers, enums, counts, and
    usage numbers only; the anonymizer still applies afterwards. When tracing is not
    enabled for the current request, the wrapped function runs normally.
    """
    decorator = traceable(
        name=name,
        run_type=run_type,  # type: ignore[arg-type]
        process_inputs=_never_raise(summarize_inputs),
        process_outputs=_never_raise(summarize_outputs),
    )
    return decorator  # type: ignore[return-value]


__all__ = [
    "REDACTED",
    "LangSmithTracer",
    "RedactingLangSmithClient",
    "build_langsmith_tracer",
    "disable_ambient_langsmith_tracing",
    "langsmith_client_options",
    "redact_trace_payload",
    "request_tracing",
    "traced_operation",
]
