"""LangChain RAG orchestration and read-only knowledge tool primitive."""

import logging
import time
from typing import Literal

import httpx2
from fastapi import HTTPException
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage
from langchain_core.prompts import (
    ChatPromptTemplate,
    HumanMessagePromptTemplate,
    MessagesPlaceholder,
    SystemMessagePromptTemplate,
)
from langchain_core.tools import StructuredTool
from pydantic import BaseModel, ConfigDict, Field

from app.core.config import Settings
from app.integrations.gemini_embeddings import EmbeddingAdapter
from app.integrations.langchain_gemini import LangChainGeminiAdapter
from app.integrations.qdrant_client import QdrantVectorStore
from app.modules.respond.answer_support import enforce_answer_guards, guard_settings
from app.modules.respond.rag import (
    MAX_ANSWER_CHARS,
    RAG_PROMPT_VERSION,
    RagModelOutput,
    _derive_trusted_retrieve_request,
    build_rag_context_and_citations,
    build_rag_system_instruction,
)
from app.modules.respond.schemas import (
    AiCitation,
    AiConversationMessageItem,
    AiRespondRequest,
    AiRespondResponse,
    AiUsageMetadata,
)
from app.modules.retrieval.langchain_retriever import ScopedKnowledgeRetriever
from app.modules.retrieval.schemas import ValidatedRetrievalResult

logger = logging.getLogger(__name__)


class KnowledgeSearchToolInput(BaseModel):
    """Schema-validated input for the read-only knowledge search tool."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    query: str = Field(
        min_length=1,
        max_length=2000,
        description="Natural-language search query for tenant-scoped business knowledge.",
    )


def build_knowledge_search_tool(
    retriever: ScopedKnowledgeRetriever,
) -> StructuredTool:
    """Create a read-only LangChain StructuredTool bound to a tenant-scoped retriever."""

    async def _search_knowledge(query: str) -> str:
        docs = await retriever.ainvoke(query)
        results = [
            doc.metadata["validated_result"]
            for doc in docs
            if isinstance(doc.metadata.get("validated_result"), ValidatedRetrievalResult)
        ]
        if not results:
            return "No relevant verified knowledge found."
        context_block, _ = build_rag_context_and_citations(
            results,
            max_chunks=retriever.settings.rag_max_context_chunks,
            max_chars=retriever.settings.rag_max_context_chars,
        )
        return context_block

    return StructuredTool.from_function(
        coroutine=_search_knowledge,
        name="search_knowledge_base",
        description=(
            "Search verified, tenant-scoped business knowledge chunks. "
            "Read-only; does not modify any business data."
        ),
        args_schema=KnowledgeSearchToolInput,
    )


def build_langchain_history(
    messages: list[AiConversationMessageItem],
    *,
    max_history_messages: int,
) -> list[BaseMessage]:
    """Convert bounded conversation history into LangChain HumanMessage/AIMessage items."""
    bounded = messages[-max_history_messages:] if max_history_messages > 0 else []
    history: list[BaseMessage] = []
    for item in bounded:
        if item.role == "assistant":
            history.append(AIMessage(content=item.content))
        elif item.role == "user":
            history.append(HumanMessage(content=item.content))
        elif item.role == "operator":
            history.append(HumanMessage(content=f"[Operator note]: {item.content}"))
        else:
            history.append(HumanMessage(content=f"[System note]: {item.content}"))
    return history


def build_langchain_rag_prompt() -> ChatPromptTemplate:
    """Build declarative ChatPromptTemplate preserving untrusted-data XML delimiters."""
    return ChatPromptTemplate.from_messages(
        [
            SystemMessagePromptTemplate.from_template("{system_instruction}"),
            MessagesPlaceholder(variable_name="history"),
            HumanMessagePromptTemplate.from_template(
                "{context_block}\n\n<user_query>\n{user_message}\n</user_query>"
            ),
        ]
    )


def validate_rag_parsed_output(
    parsed: RagModelOutput | None,
    citation_map: dict[str, ValidatedRetrievalResult],
    fallback_message: str,
) -> tuple[Literal["completed", "abstained"], bool, str, list[AiCitation]]:
    """Validate structured RagModelOutput against retrieved citations and enforce abstention."""
    if parsed is None or parsed.status == "abstained":
        return "abstained", False, fallback_message[:MAX_ANSWER_CHARS], []

    unique_cited_ids = list(dict.fromkeys(parsed.citedIds))
    if not unique_cited_ids:
        logger.warning(
            "LangChain RAG returned completed status with no citations; abstaining safely."
        )
        return "abstained", False, fallback_message[:MAX_ANSWER_CHARS], []

    invalid_ids = [cid for cid in unique_cited_ids if cid not in citation_map]
    if invalid_ids:
        logger.warning(
            "LangChain RAG returned fabricated citation IDs; abstaining safely."
        )
        return "abstained", False, fallback_message[:MAX_ANSWER_CHARS], []

    citations = [
        AiCitation(
            sourceId=citation_map[cid].document_id,
            chunkId=citation_map[cid].chunk_id,
            title=citation_map[cid].title,
        )
        for cid in unique_cited_ids
    ]
    return "completed", True, parsed.answer[:MAX_ANSWER_CHARS], citations


def _abstained_response(
    request_data: AiRespondRequest,
    *,
    model: str,
    started_ns: int,
    input_tokens: int = 0,
    output_tokens: int = 0,
    total_tokens: int = 0,
) -> AiRespondResponse:
    elapsed_ms = max(0, (time.monotonic_ns() - started_ns) // 1_000_000)
    return AiRespondResponse(
        contract_version="1.0",
        request_id=request_data.request_id,
        mode="gemini",
        model=model,
        prompt_version=RAG_PROMPT_VERSION,
        grounded=False,
        status="abstained",
        answer=request_data.assistant.fallback_message[:MAX_ANSWER_CHARS],
        citations=[],
        tool_proposals=[],
        usage=AiUsageMetadata(
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            total_tokens=total_tokens,
            latency_ms=elapsed_ms,
        ),
    )


async def generate_langchain_rag_response(
    request_data: AiRespondRequest,
    settings: Settings,
    langchain_adapter: LangChainGeminiAdapter,
    embedding_adapter: EmbeddingAdapter,
    *,
    qdrant_store: QdrantVectorStore | None = None,
    backend_transport: httpx2.AsyncBaseTransport | None = None,
) -> AiRespondResponse:
    """Execute scoped retrieval and structured Gemini generation via LangChain primitives."""
    started_ns = time.monotonic_ns()
    retrieve_req = _derive_trusted_retrieve_request(request_data, settings)
    retriever = ScopedKnowledgeRetriever(
        retrieve_request=retrieve_req,
        settings=settings,
        embedding_adapter=embedding_adapter,
        qdrant_store=qdrant_store,
        backend_transport=backend_transport,
    )

    try:
        docs = await retriever.ainvoke(retrieve_req.query)
    except HTTPException as exc:
        logger.warning(
            "LangChain scoped retrieval unavailable (status=%s); abstaining safely.",
            exc.status_code,
        )
        return _abstained_response(
            request_data,
            model=settings.gemini_model,
            started_ns=started_ns,
        )

    validated_results = [
        doc.metadata["validated_result"]
        for doc in docs
        if isinstance(doc.metadata.get("validated_result"), ValidatedRetrievalResult)
    ]
    if not validated_results:
        return _abstained_response(
            request_data,
            model=settings.gemini_model,
            started_ns=started_ns,
        )

    context_block, citation_map = build_rag_context_and_citations(
        validated_results,
        max_chunks=settings.rag_max_context_chunks,
        max_chars=settings.rag_max_context_chars,
    )
    system_instruction = build_rag_system_instruction(
        request_data.assistant,
        request_data.scope.channel,
    )
    prompt = build_langchain_rag_prompt()
    formatted = await prompt.ainvoke(
        {
            "system_instruction": system_instruction,
            "history": build_langchain_history(
                request_data.conversation.messages,
                max_history_messages=settings.rag_max_history_messages,
            ),
            "context_block": context_block,
            "user_message": request_data.conversation.user_message,
        }
    )

    max_output_tokens = min(
        request_data.assistant.model_settings.max_output_tokens,
        settings.rag_max_output_tokens,
    )
    gen_result = await langchain_adapter.generate_structured(
        messages=formatted.to_messages(),
        schema=RagModelOutput,
        temperature=float(request_data.assistant.model_settings.temperature),
        max_output_tokens=max_output_tokens,
    )

    if gen_result.status == "abstained":
        return _abstained_response(
            request_data,
            model=gen_result.model,
            started_ns=started_ns,
            input_tokens=gen_result.input_tokens,
            output_tokens=gen_result.output_tokens,
            total_tokens=gen_result.total_tokens,
        )

    parsed_output = (
        gen_result.parsed if isinstance(gen_result.parsed, RagModelOutput) else None
    )
    status, grounded, answer, citations = validate_rag_parsed_output(
        parsed_output,
        citation_map,
        request_data.assistant.fallback_message,
    )
    guarded = enforce_answer_guards(
        status,
        grounded,
        answer,
        citations,
        citation_map=citation_map,
        system_instruction=system_instruction,
        fallback_message=request_data.assistant.fallback_message[:MAX_ANSWER_CHARS],
        **guard_settings(settings),
    )
    status, grounded, answer, citations = (
        guarded.status, guarded.grounded, guarded.answer, guarded.citations
    )
    elapsed_ms = max(0, (time.monotonic_ns() - started_ns) // 1_000_000)

    return AiRespondResponse(
        contract_version="1.0",
        request_id=request_data.request_id,
        mode="gemini",
        model=gen_result.model,
        prompt_version=RAG_PROMPT_VERSION,
        grounded=grounded,
        status=status,
        answer=answer,
        citations=citations,
        tool_proposals=[],
        usage=AiUsageMetadata(
            input_tokens=gen_result.input_tokens,
            output_tokens=gen_result.output_tokens,
            total_tokens=gen_result.total_tokens,
            latency_ms=elapsed_ms,
        ),
    )

