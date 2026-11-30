"""AI response orchestration supporting explicit mock mode and direct Gemini generation."""

import logging
import time
from typing import Any

from app.core.async_boundary import run_cpu_bound
from app.core.config import Settings
from app.integrations.gemini_client import GeminiAdapter
from app.integrations.gemini_embeddings import EmbeddingAdapter, GeminiEmbeddingError
from app.integrations.langchain_gemini import LangChainGeminiAdapter
from app.integrations.langsmith_tracing import traced_operation
from app.modules.respond.graph import resume_langgraph_turn, run_langgraph_turn
from app.modules.respond.langchain_rag import generate_langchain_rag_response
from app.modules.respond.prompts import (
    GREETING_PROMPT_VERSION,
    PROMPT_VERSION,
    build_greeting_system_instruction,
    build_gemini_contents,
    build_system_instruction,
    is_simple_greeting,
)
from app.modules.respond.rag import generate_rag_response
from app.modules.respond.tools import run_bounded_tool_turn
from app.modules.retrieval.service import precomputed_query_vector
from app.modules.semantic_cache.service import SemanticCacheService
from app.modules.respond.schemas import (
    AiRespondRequest,
    AiRespondResponse,
    AiResumeRequest,
    AiUsageMetadata,
)

logger = logging.getLogger(__name__)


def _format_mock_answer(display_name: str, user_message: str) -> str:
    normalized = " ".join(user_message.split())
    preview = normalized[:120]
    return (
        f"[Mock AI response — Gemini and RAG not enabled] "
        f"Assistant {display_name} received: {preview}"
    )


def _summarize_respond_inputs(inputs: dict[str, Any]) -> dict[str, Any]:
    """Trace the request's shape, never its messages or assistant instructions."""
    request: AiRespondRequest = inputs["request_data"]
    return {
        "request_id": request.request_id,
        "channel": request.scope.channel,
        "history_message_count": len(request.conversation.messages),
        "allowed_tools": list(request.assistant.allowed_tools),
        "knowledge_scopes": list(request.assistant.allowed_knowledge_scopes),
    }


def _summarize_resume_inputs(inputs: dict[str, Any]) -> dict[str, Any]:
    """Trace the approval decision without the staff-entered reason text."""
    resume: AiResumeRequest = inputs["resume_request"]
    return {
        "request_id": resume.request_id,
        "workflow_run_id": resume.workflow_run_id,
        "approval_id": str(resume.approval_id),
        "booking_id": str(resume.booking_id),
        "decision": resume.decision,
        "booking_status": resume.booking_status,
    }


def _summarize_respond_output(response: AiRespondResponse) -> dict[str, Any]:
    """Trace outcome, citation/tool counts, and usage; the answer text is not exported."""
    return {
        "status": response.status,
        "grounded": response.grounded,
        "mode": response.mode,
        "model": response.model,
        "prompt_version": response.prompt_version,
        "citation_count": len(response.citations),
        "chunk_ids": [citation.chunk_id for citation in response.citations],
        "proposed_tools": [proposal.tool_name for proposal in response.tool_proposals],
        "awaiting_approval": response.pending_interrupt is not None,
        "semantic_cache_hit": response.cache is not None,
        "usage_metadata": {
            "input_tokens": response.usage.input_tokens,
            "output_tokens": response.usage.output_tokens,
            "total_tokens": response.usage.total_tokens,
        },
        "latency_ms": response.usage.latency_ms,
    }


async def _generate_greeting_response(
    request_data: AiRespondRequest,
    settings: Settings,
    gemini_adapter: GeminiAdapter | None,
) -> AiRespondResponse:
    """Generate salutations with Gemini without invoking retrieval, cache, or tools."""
    started_ns = time.monotonic_ns()
    if gemini_adapter is None:
        if settings.gemini_api_key is None:
            raise ValueError("AI_GEMINI_API_KEY is required in gemini mode.")
        gemini_adapter = GeminiAdapter(
            api_key=settings.gemini_api_key.get_secret_value(),
            default_model=settings.gemini_model,
        )

    result = await gemini_adapter.generate(
        system_instruction=build_greeting_system_instruction(
            request_data.assistant, request_data.scope.channel
        ),
        contents=build_gemini_contents(
            request_data.conversation.messages,
            request_data.conversation.user_message,
        ),
        temperature=float(request_data.assistant.model_settings.temperature),
        max_output_tokens=request_data.assistant.model_settings.max_output_tokens,
        fallback_message=request_data.assistant.fallback_message,
    )
    elapsed_ms = max(0, (time.monotonic_ns() - started_ns) // 1_000_000)
    return AiRespondResponse(
        contract_version="1.0",
        request_id=request_data.request_id,
        mode="gemini",
        model=result.model,
        prompt_version=GREETING_PROMPT_VERSION,
        grounded=False,
        status=result.status,
        answer=result.text,
        citations=[],
        tool_proposals=[],
        usage=AiUsageMetadata(
            input_tokens=result.input_tokens,
            output_tokens=result.output_tokens,
            total_tokens=result.total_tokens,
            latency_ms=elapsed_ms,
        ),
    )


@traced_operation(
    name="ai.respond",
    run_type="chain",
    summarize_inputs=_summarize_respond_inputs,
    summarize_outputs=_summarize_respond_output,
)
async def generate_ai_response(
    request_data: AiRespondRequest,
    settings: Settings,
    gemini_adapter: GeminiAdapter | None = None,
    embedding_adapter: EmbeddingAdapter | None = None,
    checkpointer: Any = None,
    semantic_cache: SemanticCacheService | None = None,
) -> AiRespondResponse:
    """Run the semantic cache (when enabled) around RAG/direct generation."""
    if (
        settings.generation_mode == "gemini"
        and is_simple_greeting(request_data.conversation.user_message)
    ):
        return await _generate_greeting_response(
            request_data, settings, gemini_adapter
        )

    plan = (
        semantic_cache.plan(request_data)
        if semantic_cache is not None
        and settings.generation_mode == "gemini"
        and settings.rag_enabled
        and embedding_adapter is not None
        else None
    )
    if plan is None or semantic_cache is None or embedding_adapter is None:
        return await _generate_ai_response(
            request_data, settings, gemini_adapter, embedding_adapter, checkpointer
        )

    query = request_data.conversation.user_message
    try:
        query_vector = await embedding_adapter.embed_query(query)
    except Exception as exc:  # noqa: BLE001 - embedding failure must not block the turn
        logger.warning("semantic_cache query embedding failed (%s)", type(exc).__name__)
        error = (
            exc
            if isinstance(exc, GeminiEmbeddingError)
            else GeminiEmbeddingError("Query embedding failed.", retryable=True)
        )
        # Normal RAG handles the failure exactly as without the cache (safe abstention),
        # reusing this error instead of sending a second embedding request.
        with precomputed_query_vector(query, embedding_adapter.model_version, error):
            return await _generate_ai_response(
                request_data, settings, gemini_adapter, embedding_adapter, checkpointer
            )

    lookup = await semantic_cache.lookup(request_data, plan, query_vector)
    if lookup.response is not None and semantic_cache.mode == "active":
        return lookup.response

    # Miss (or shadow mode): reuse the same vector for retrieval, then populate the cache.
    with precomputed_query_vector(query, embedding_adapter.model_version, query_vector):
        response = await _generate_ai_response(
            request_data, settings, gemini_adapter, embedding_adapter, checkpointer
        )
    if lookup.response is None:
        await semantic_cache.store(request_data, plan, query_vector, response)
    return response


async def _generate_ai_response(
    request_data: AiRespondRequest,
    settings: Settings,
    gemini_adapter: GeminiAdapter | None = None,
    embedding_adapter: EmbeddingAdapter | None = None,
    checkpointer: Any = None,
) -> AiRespondResponse:
    """Route generation to explicit mock mode, scoped RAG, or direct Gemini generation."""
    started_ns = time.monotonic_ns()

    if settings.generation_mode == "mock":
        answer = await run_cpu_bound(
            _format_mock_answer,
            request_data.assistant.display_name,
            request_data.conversation.user_message,
        )
        elapsed_ms = max(0, (time.monotonic_ns() - started_ns) // 1_000_000)

        return AiRespondResponse(
            contract_version="1.0",
            request_id=request_data.request_id,
            mode="mock",
            model="mock",
            prompt_version=PROMPT_VERSION,
            grounded=False,
            status="completed",
            answer=answer,
            citations=[],
            tool_proposals=[],
            usage=AiUsageMetadata(
                input_tokens=0,
                output_tokens=0,
                total_tokens=0,
                latency_ms=elapsed_ms,
            ),
        )

    if gemini_adapter is None:
        if settings.gemini_api_key is None:
            raise ValueError("AI_GEMINI_API_KEY is required in gemini mode.")
        gemini_adapter = GeminiAdapter(
            api_key=settings.gemini_api_key.get_secret_value(),
            default_model=settings.gemini_model,
        )

    if settings.orchestration_mode == "langgraph":
        if settings.gemini_api_key is None:
            raise ValueError("AI_GEMINI_API_KEY is required in gemini mode.")
        langchain_adapter = LangChainGeminiAdapter(
            api_key=settings.gemini_api_key.get_secret_value(),
            default_model=settings.gemini_model,
        )
        return await run_langgraph_turn(
            request_data,
            settings,
            langchain_adapter,
            embedding_adapter=embedding_adapter,
            checkpointer=checkpointer,
        )

    if settings.rag_enabled and embedding_adapter is not None:
        if settings.orchestration_mode == "langchain":
            if settings.gemini_api_key is None:
                raise ValueError("AI_GEMINI_API_KEY is required in gemini mode.")
            langchain_adapter = LangChainGeminiAdapter(
                api_key=settings.gemini_api_key.get_secret_value(),
                default_model=settings.gemini_model,
            )
            if request_data.assistant.allowed_tools:
                return await run_bounded_tool_turn(
                    request_data,
                    settings,
                    langchain_adapter,
                    embedding_adapter=embedding_adapter,
                )
            return await generate_langchain_rag_response(
                request_data,
                settings,
                langchain_adapter,
                embedding_adapter,
            )
        return await generate_rag_response(
            request_data,
            settings,
            gemini_adapter,
            embedding_adapter,
        )

    system_instruction = build_system_instruction(
        request_data.assistant, request_data.scope.channel
    )
    contents = build_gemini_contents(
        request_data.conversation.messages, request_data.conversation.user_message
    )

    result = await gemini_adapter.generate(
        system_instruction=system_instruction,
        contents=contents,
        temperature=float(request_data.assistant.model_settings.temperature),
        max_output_tokens=request_data.assistant.model_settings.max_output_tokens,
        fallback_message=request_data.assistant.fallback_message,
    )
    elapsed_ms = max(0, (time.monotonic_ns() - started_ns) // 1_000_000)

    return AiRespondResponse(
        contract_version="1.0",
        request_id=request_data.request_id,
        mode="gemini",
        model=result.model,
        prompt_version=PROMPT_VERSION,
        grounded=False,
        status=result.status,
        answer=result.text,
        citations=[],
        tool_proposals=[],
        usage=AiUsageMetadata(
            input_tokens=result.input_tokens,
            output_tokens=result.output_tokens,
            total_tokens=result.total_tokens,
            latency_ms=elapsed_ms,
        ),
    )


@traced_operation(
    name="ai.respond.resume",
    run_type="chain",
    summarize_inputs=_summarize_resume_inputs,
    summarize_outputs=_summarize_respond_output,
)
async def resume_ai_response(
    resume_request: AiResumeRequest,
    settings: Settings,
    checkpointer: Any,
) -> AiRespondResponse:
    """Resume an interrupted LangGraph workflow with an authoritative approval decision."""
    api_key = (
        settings.gemini_api_key.get_secret_value()
        if settings.gemini_api_key is not None
        else "resume-no-llm-key"
    )
    langchain_adapter = LangChainGeminiAdapter(
        api_key=api_key,
        default_model=settings.gemini_model,
    )
    return await resume_langgraph_turn(
        resume_request,
        settings,
        langchain_adapter,
        checkpointer=checkpointer,
    )
