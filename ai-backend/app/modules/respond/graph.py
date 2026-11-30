"""Bounded LangGraph workflow for intent routing, scoped retrieval, and tool proposals."""

import asyncio
import json
import logging
import re
import time
from typing import Any, Literal, TypedDict
from uuid import uuid4

import httpx2
from fastapi import HTTPException
from langchain_core.messages import BaseMessage, HumanMessage, SystemMessage, ToolMessage
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.errors import GraphRecursionError, NodeCancelledError
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt
from pydantic import ValidationError

from app.core.config import Settings
from app.integrations.gemini_embeddings import EmbeddingAdapter
from app.integrations.langchain_gemini import MAX_ANSWER_LENGTH, LangChainGeminiAdapter
from app.modules.respond.answer_support import enforce_answer_guards, guard_settings
from app.integrations.langgraph_checkpointer import build_thread_id
from app.integrations.qdrant_client import QdrantVectorStore
from app.modules.respond.langchain_rag import (
    build_langchain_history,
    build_langchain_rag_prompt,
    validate_rag_parsed_output,
)
from app.modules.respond.rag import (
    RagModelOutput,
    _derive_trusted_retrieve_request,
    build_rag_context_and_citations,
    build_rag_system_instruction,
)
from app.modules.respond.schemas import (
    AiCitation,
    AiConversationMessageItem,
    AiPendingInterrupt,
    AiRespondRequest,
    AiRespondResponse,
    AiResumeRequest,
    AiToolProposal,
    AiUsageMetadata,
)
from app.modules.respond.tools import (
    MAX_TOOL_MESSAGE_CHARS,
    MAX_TOOL_PROPOSALS,
    TOOL_SCHEMAS,
    _build_tool_system_instruction,
    _extract_message_text,
    build_langchain_tools,
    execute_lookup_availability,
)
from app.modules.retrieval.langchain_retriever import ScopedKnowledgeRetriever
from app.modules.retrieval.schemas import ValidatedRetrievalResult

logger = logging.getLogger(__name__)

LANGGRAPH_PROMPT_VERSION = "langgraph-v1"
MAX_DECISION_SUMMARY_ITEMS = 16

IntentCategory = Literal[
    "knowledge_qa",
    "availability_or_booking",
    "lead_capture",
    "human_handoff",
    "general_or_unclear",
]


class RespondGraphState(TypedDict):
    """Explicit bounded, checkpoint-safe state for one LangGraph turn."""

    request_id: str
    deadline_at_ms: int
    user_message: str
    memory_turns: list[dict[str, Any]]
    last_processed_sequence: int

    intent: IntentCategory
    route_reason: str

    retrieval_attempted: bool
    retrieval_failed: bool
    citations: list[dict[str, str]]

    messages: list[BaseMessage]
    pending_tool_calls: list[dict[str, Any]]
    tool_proposals: list[dict[str, str]]
    used_availability_success: bool
    iteration_count: int
    tool_call_count: int
    step_count: int

    model_used: str
    input_tokens: int
    output_tokens: int
    total_tokens: int

    status: Literal["completed", "abstained"]
    grounded: bool
    answer: str
    fallback_reason: str | None
    decision_summary: list[str]
    workflow_run_id: str
    awaiting_approval: bool
    interrupt_id: str | None


def _estimate_tokens(text: str) -> int:
    return max(1, (len(text) + 3) // 4)


def build_bounded_deduped_history(
    prior_memory: list[dict[str, Any]],
    incoming_messages: list[AiConversationMessageItem],
    *,
    max_messages: int,
    max_chars: int,
    max_tokens: int,
) -> tuple[list[dict[str, Any]], int]:
    """Merge checkpointed short-term memory with authoritative PostgreSQL history, deduplicate by sequenceNumber, and enforce count/char/token budgets."""
    by_seq: dict[int, dict[str, Any]] = {}
    for item in prior_memory:
        seq = item.get("sequence_number")
        role = item.get("role")
        content = item.get("content")
        if isinstance(seq, int) and isinstance(role, str) and isinstance(content, str):
            by_seq[seq] = {"role": role, "content": content, "sequence_number": seq}

    for msg in incoming_messages:
        by_seq[msg.sequence_number] = {
            "role": msg.role,
            "content": msg.content,
            "sequence_number": msg.sequence_number,
        }

    ordered = [by_seq[seq] for seq in sorted(by_seq)]
    last_seq = ordered[-1]["sequence_number"] if ordered else 0

    if max_messages <= 0:
        return [], last_seq

    selected: list[dict[str, Any]] = []
    used_chars = 0
    used_tokens = 0
    for item in reversed(ordered):
        if len(selected) >= max_messages:
            break
        c_len = len(item["content"])
        t_est = _estimate_tokens(item["content"])
        if used_chars + c_len > max_chars or used_tokens + t_est > max_tokens:
            break
        selected.append(item)
        used_chars += c_len
        used_tokens += t_est

    selected.reverse()
    return selected, last_seq


def _append_decision(summary: list[str], entry: str) -> list[str]:
    """Append a bounded, non-PII decision tag without mutating prior state."""
    if len(summary) >= MAX_DECISION_SUMMARY_ITEMS:
        return summary
    return [*summary, entry[:80]]


def _remaining_ms(deadline_at_ms: int) -> int:
    return deadline_at_ms - int(time.time() * 1000)


def _classify_intent(
    user_message: str,
    allowed_tools: list[str],
) -> tuple[IntentCategory, str]:
    """Deterministic, zero-LLM intent classification for observable routing."""
    lowered = user_message.lower()
    allowed_set = set(allowed_tools)

    handoff_terms = ("human", "agent", "representative", "operator", "person", "support staff")
    if "request_human_handoff" in allowed_set and any(t in lowered for t in handoff_terms):
        return "human_handoff", "handoff_requested_and_allowed"

    booking_terms = ("book", "appointment", "schedule", "slot", "available", "availability", "reserve")
    if (
        "lookup_availability" in allowed_set or "request_appointment_booking" in allowed_set
    ) and any(t in lowered for t in booking_terms):
        return "availability_or_booking", "booking_or_availability_intent"

    lead_terms = ("contact me", "call me", "email me", "reach out", "follow up", "lead", "callback")
    if "request_lead_capture" in allowed_set and any(t in lowered for t in lead_terms):
        return "lead_capture", "lead_capture_intent"

    if len(lowered.strip()) >= 3:
        return "knowledge_qa", "default_knowledge_qa"

    return "general_or_unclear", "short_or_unclear_query"


def build_respond_graph(
    request_data: AiRespondRequest,
    settings: Settings,
    langchain_adapter: LangChainGeminiAdapter,
    *,
    embedding_adapter: EmbeddingAdapter | None = None,
    qdrant_store: QdrantVectorStore | None = None,
    backend_transport: httpx2.AsyncBaseTransport | None = None,
    checkpointer: BaseCheckpointSaver | None = None,
):
    """Build and compile the bounded single-turn LangGraph workflow."""
    # Ephemeral per-turn storage for retrieved text and system prompts so they are
    # never serialized into intermediate or final PostgreSQL checkpoint blobs/writes.
    ephemeral_rag: dict[str, Any] = {
        "context_block": "",
        "citation_map": {},
    }

    async def classify_intent_node(state: RespondGraphState) -> dict[str, Any]:
        memory_turns, last_seq = build_bounded_deduped_history(
            state.get("memory_turns", []),
            list(request_data.conversation.messages),
            max_messages=settings.rag_max_history_messages,
            max_chars=settings.memory_max_history_chars,
            max_tokens=settings.memory_max_history_tokens,
        )
        intent, reason = _classify_intent(
            state["user_message"],
            list(request_data.assistant.allowed_tools),
        )
        return {
            "intent": intent,
            "route_reason": reason,
            "memory_turns": memory_turns,
            "last_processed_sequence": last_seq,
            "step_count": state["step_count"] + 1,
            "decision_summary": _append_decision(
                state["decision_summary"], f"intent={intent}"
            ),
        }

    async def retrieve_knowledge_node(state: RespondGraphState) -> dict[str, Any]:
        if _remaining_ms(state["deadline_at_ms"]) <= 0:
            return {
                "step_count": state["step_count"] + 1,
                "fallback_reason": "deadline_exhausted",
                "decision_summary": _append_decision(
                    state["decision_summary"], "retrieve=skipped_deadline"
                ),
            }

        if embedding_adapter is None or not settings.rag_enabled:
            return {
                "retrieval_attempted": False,
                "step_count": state["step_count"] + 1,
                "decision_summary": _append_decision(
                    state["decision_summary"], "retrieve=disabled"
                ),
            }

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
                "LangGraph scoped retrieval unavailable (status=%s).",
                exc.status_code,
            )
            return {
                "retrieval_attempted": True,
                "retrieval_failed": True,
                "step_count": state["step_count"] + 1,
                "decision_summary": _append_decision(
                    state["decision_summary"], f"retrieve=unavailable:{exc.status_code}"
                ),
            }

        results = [
            doc.metadata["validated_result"]
            for doc in docs
            if isinstance(doc.metadata.get("validated_result"), ValidatedRetrievalResult)
        ]
        if not results:
            ephemeral_rag["context_block"] = ""
            ephemeral_rag["citation_map"] = {}
            return {
                "retrieval_attempted": True,
                "retrieval_failed": False,
                "citations": [],
                "step_count": state["step_count"] + 1,
                "decision_summary": _append_decision(
                    state["decision_summary"], "retrieve=0_chunks"
                ),
            }

        context_block, citation_map = build_rag_context_and_citations(
            results,
            max_chunks=settings.rag_max_context_chunks,
            max_chars=settings.rag_max_context_chars,
        )
        ephemeral_rag["context_block"] = context_block
        ephemeral_rag["citation_map"] = citation_map
        citations = [
            {
                "sourceId": item.document_id,
                "chunkId": item.chunk_id,
                "title": item.title,
            }
            for item in citation_map.values()
        ]
        return {
            "retrieval_attempted": True,
            "retrieval_failed": False,
            "citations": citations,
            "step_count": state["step_count"] + 1,
            "decision_summary": _append_decision(
                state["decision_summary"], f"retrieve={len(citation_map)}_chunks"
            ),
        }

    async def agent_decide_node(state: RespondGraphState) -> dict[str, Any]:
        if state["fallback_reason"] is not None:
            return {"step_count": state["step_count"] + 1}

        if _remaining_ms(state["deadline_at_ms"]) <= 0:
            return {
                "step_count": state["step_count"] + 1,
                "fallback_reason": "deadline_exhausted",
                "decision_summary": _append_decision(
                    state["decision_summary"], "agent=deadline_exhausted"
                ),
            }

        if state["step_count"] >= settings.graph_max_steps:
            return {
                "step_count": state["step_count"] + 1,
                "fallback_reason": "max_graph_steps",
                "decision_summary": _append_decision(
                    state["decision_summary"], "agent=max_graph_steps"
                ),
            }

        if state["iteration_count"] >= settings.tool_calling_max_iterations:
            return {
                "step_count": state["step_count"] + 1,
                "fallback_reason": "max_iterations",
                "decision_summary": _append_decision(
                    state["decision_summary"], "agent=max_iterations"
                ),
            }

        next_iteration = state["iteration_count"] + 1
        max_output_tokens = min(
            request_data.assistant.model_settings.max_output_tokens,
            settings.rag_max_output_tokens,
        )
        allowed_tools = list(request_data.assistant.allowed_tools)
        memory_items = [
            AiConversationMessageItem(
                role=m["role"],
                content=m["content"],
                sequenceNumber=m["sequence_number"],
            )
            for m in state.get("memory_turns", [])
        ]

        citation_map: dict[str, ValidatedRetrievalResult] = ephemeral_rag["citation_map"]
        context_block: str = ephemeral_rag["context_block"]

        # RAG-only path when no tools are allowed on the assistant version.
        if not allowed_tools:
            if not citation_map:
                reason = (
                    "retrieval_unavailable"
                    if state["retrieval_failed"]
                    else "no_retrieved_evidence"
                )
                return {
                    "iteration_count": next_iteration,
                    "step_count": state["step_count"] + 1,
                    "fallback_reason": reason,
                    "decision_summary": _append_decision(
                        state["decision_summary"], f"agent=abstain:{reason}"
                    ),
                }

            system_instruction = build_rag_system_instruction(
                request_data.assistant,
                request_data.scope.channel,
            )
            prompt = build_langchain_rag_prompt()
            formatted = await prompt.ainvoke(
                {
                    "system_instruction": system_instruction,
                    "history": build_langchain_history(
                        memory_items,
                        max_history_messages=settings.rag_max_history_messages,
                    ),
                    "context_block": context_block,
                    "user_message": state["user_message"],
                }
            )
            structured_result = await langchain_adapter.generate_structured(
                messages=formatted.to_messages(),
                schema=RagModelOutput,
                temperature=float(request_data.assistant.model_settings.temperature),
                max_output_tokens=max_output_tokens,
            )
            in_t = state["input_tokens"] + structured_result.input_tokens
            out_t = state["output_tokens"] + structured_result.output_tokens
            tot_t = state["total_tokens"] + structured_result.total_tokens

            if structured_result.status == "abstained":
                return {
                    "iteration_count": next_iteration,
                    "step_count": state["step_count"] + 1,
                    "model_used": structured_result.model,
                    "input_tokens": in_t,
                    "output_tokens": out_t,
                    "total_tokens": tot_t,
                    "fallback_reason": "model_abstained",
                    "decision_summary": _append_decision(
                        state["decision_summary"], "agent=rag_abstained"
                    ),
                }

            status, grounded, answer, validated_citations = validate_rag_parsed_output(
                structured_result.parsed,  # type: ignore[arg-type]
                citation_map,
                request_data.assistant.fallback_message,
            )
            if status == "abstained":
                return {
                    "iteration_count": next_iteration,
                    "step_count": state["step_count"] + 1,
                    "model_used": structured_result.model,
                    "input_tokens": in_t,
                    "output_tokens": out_t,
                    "total_tokens": tot_t,
                    "fallback_reason": "invalid_or_missing_citations",
                    "decision_summary": _append_decision(
                        state["decision_summary"], "agent=invalid_citations"
                    ),
                }

            guarded = enforce_answer_guards(
                status,
                grounded,
                answer,
                validated_citations,
                citation_map=citation_map,
                system_instruction=system_instruction,
                fallback_message=request_data.assistant.fallback_message[:MAX_ANSWER_LENGTH],
                **guard_settings(settings),
            )
            if guarded.status == "abstained":
                return {
                    "iteration_count": next_iteration,
                    "step_count": state["step_count"] + 1,
                    "model_used": structured_result.model,
                    "input_tokens": in_t,
                    "output_tokens": out_t,
                    "total_tokens": tot_t,
                    "fallback_reason": guarded.reason or "unsupported_answer",
                    "decision_summary": _append_decision(
                        state["decision_summary"], f"agent=answer_guard:{guarded.reason}"
                    ),
                }
            answer, validated_citations = guarded.answer, guarded.citations

            return {
                "iteration_count": next_iteration,
                "step_count": state["step_count"] + 1,
                "model_used": structured_result.model,
                "input_tokens": in_t,
                "output_tokens": out_t,
                "total_tokens": tot_t,
                "status": "completed",
                "grounded": grounded,
                "answer": answer,
                "citations": [
                    {"sourceId": c.source_id, "chunkId": c.chunk_id, "title": c.title}
                    for c in validated_citations
                ],
                "pending_tool_calls": [],
                "decision_summary": _append_decision(
                    state["decision_summary"],
                    f"agent=rag_completed:cites={len(validated_citations)}",
                ),
            }

        # Tool-enabled path: construct system prompt + history + retrieved context ephemerally
        # so raw instructions and retrieved chunks are never written to checkpoint blobs.
        tool_loop_messages = list(state["messages"])
        user_turn = (
            f"{context_block}\n\n<user_query>\n{state['user_message']}\n</user_query>"
            if context_block
            else f"<user_query>\n{state['user_message']}\n</user_query>"
        )
        llm_messages: list[BaseMessage] = [
            SystemMessage(content=_build_tool_system_instruction(request_data)),
            *build_langchain_history(
                memory_items,
                max_history_messages=settings.rag_max_history_messages,
            ),
            HumanMessage(content=user_turn),
            *tool_loop_messages,
        ]

        tools = build_langchain_tools(allowed_tools)
        ai_msg, gen_status, model_used, in_t, out_t, tot_t = (
            await langchain_adapter.generate_with_tools(
                messages=llm_messages,
                tools=tools,
                temperature=float(request_data.assistant.model_settings.temperature),
                max_output_tokens=max_output_tokens,
            )
        )
        total_in = state["input_tokens"] + in_t
        total_out = state["output_tokens"] + out_t
        total_tok = state["total_tokens"] + tot_t

        if gen_status == "abstained" or ai_msg is None:
            return {
                "iteration_count": next_iteration,
                "step_count": state["step_count"] + 1,
                "model_used": model_used,
                "input_tokens": total_in,
                "output_tokens": total_out,
                "total_tokens": total_tok,
                "fallback_reason": "model_abstained",
                "decision_summary": _append_decision(
                    state["decision_summary"], "agent=tool_turn_abstained"
                ),
            }

        tool_calls = list(getattr(ai_msg, "tool_calls", None) or [])
        if not tool_calls:
            text = _extract_message_text(ai_msg.content)
            if not text:
                return {
                    "iteration_count": next_iteration,
                    "step_count": state["step_count"] + 1,
                    "model_used": model_used,
                    "input_tokens": total_in,
                    "output_tokens": total_out,
                    "total_tokens": total_tok,
                    "fallback_reason": "empty_model_answer",
                    "decision_summary": _append_decision(
                        state["decision_summary"], "agent=empty_answer"
                    ),
                }
            cited_ids = list(dict.fromkeys(re.findall(r"\[(C\d+)\]", text)))
            valid_cited_ids = [cid for cid in cited_ids if cid in citation_map]
            fabricated_ids = [cid for cid in cited_ids if cid not in citation_map]
            if fabricated_ids:
                return {
                    "iteration_count": next_iteration,
                    "step_count": state["step_count"] + 1,
                    "model_used": model_used,
                    "input_tokens": total_in,
                    "output_tokens": total_out,
                    "total_tokens": total_tok,
                    "fallback_reason": "fabricated_citations",
                    "decision_summary": _append_decision(
                        state["decision_summary"], "agent=fabricated_citations"
                    ),
                }
            validated_citations = [
                {
                    "sourceId": citation_map[cid].document_id,
                    "chunkId": citation_map[cid].chunk_id,
                    "title": citation_map[cid].title,
                }
                for cid in valid_cited_ids
            ]
            availability_grounded = (
                state["used_availability_success"]
                and state["intent"] == "availability_or_booking"
            )
            if citation_map and not valid_cited_ids and not availability_grounded:
                return {
                    "iteration_count": next_iteration,
                    "step_count": state["step_count"] + 1,
                    "model_used": model_used,
                    "input_tokens": total_in,
                    "output_tokens": total_out,
                    "total_tokens": total_tok,
                    "fallback_reason": "missing_citations_for_knowledge_answer",
                    "decision_summary": _append_decision(
                        state["decision_summary"], "agent=uncited_knowledge_abstain"
                    ),
                }
            is_grounded = bool(valid_cited_ids or availability_grounded)
            return {
                "iteration_count": next_iteration,
                "step_count": state["step_count"] + 1,
                "model_used": model_used,
                "input_tokens": total_in,
                "output_tokens": total_out,
                "total_tokens": total_tok,
                "status": "completed",
                "grounded": is_grounded,
                "answer": text[:MAX_ANSWER_LENGTH],
                "citations": validated_citations,
                "pending_tool_calls": [],
                "decision_summary": _append_decision(
                    state["decision_summary"],
                    f"agent=iter{next_iteration}:answer_ready",
                ),
            }

        tool_loop_messages.append(ai_msg)
        return {
            "iteration_count": next_iteration,
            "step_count": state["step_count"] + 1,
            "model_used": model_used,
            "input_tokens": total_in,
            "output_tokens": total_out,
            "total_tokens": total_tok,
            "messages": tool_loop_messages,
            "pending_tool_calls": tool_calls,
            "decision_summary": _append_decision(
                state["decision_summary"],
                f"agent=iter{next_iteration}:tools={len(tool_calls)}",
            ),
        }

    async def execute_or_propose_tools_node(state: RespondGraphState) -> dict[str, Any]:
        if _remaining_ms(state["deadline_at_ms"]) <= 0:
            return {
                "step_count": state["step_count"] + 1,
                "pending_tool_calls": [],
                "fallback_reason": "deadline_exhausted",
                "decision_summary": _append_decision(
                    state["decision_summary"], "tools=deadline_exhausted"
                ),
            }

        allowed_set = set(request_data.assistant.allowed_tools)
        working_messages = list(state["messages"])
        proposals = list(state["tool_proposals"])
        used_availability_success = state["used_availability_success"]
        tool_call_count = state["tool_call_count"]
        summary = list(state["decision_summary"])

        for call in state["pending_tool_calls"]:
            if tool_call_count >= settings.graph_max_tool_calls:
                summary = _append_decision(summary, "tools=max_tool_calls")
                return {
                    "step_count": state["step_count"] + 1,
                    "messages": working_messages,
                    "pending_tool_calls": [],
                    "tool_proposals": proposals,
                    "used_availability_success": used_availability_success,
                    "tool_call_count": tool_call_count,
                    "fallback_reason": "max_tool_calls",
                    "decision_summary": summary,
                }

            tool_call_count += 1
            call_id = str(call.get("id") or "tool-call")
            tool_name = call.get("name")
            raw_args = call.get("args")

            if (
                not isinstance(tool_name, str)
                or tool_name not in allowed_set
                or tool_name not in TOOL_SCHEMAS
            ):
                logger.warning("LangGraph rejected unknown or unapproved tool: %s", tool_name)
                summary = _append_decision(summary, "tool=rejected_unapproved")
                working_messages.append(
                    ToolMessage(
                        tool_call_id=call_id,
                        content=json.dumps({"ok": False, "error": "Tool is unknown or not permitted."}),
                    )
                )
                continue

            schema = TOOL_SCHEMAS[tool_name]  # type: ignore[index]
            try:
                if not isinstance(raw_args, dict):
                    raise ValueError("Tool arguments must be a JSON object.")
                validated_args = schema.model_validate(raw_args)
            except (ValidationError, ValueError) as exc:
                logger.warning(
                    "LangGraph rejected malformed arguments for %s: %s",
                    tool_name,
                    type(exc).__name__,
                )
                summary = _append_decision(summary, f"tool={tool_name}:invalid_args")
                working_messages.append(
                    ToolMessage(
                        tool_call_id=call_id,
                        content=json.dumps({"ok": False, "error": "Invalid tool arguments."}),
                    )
                )
                continue

            if tool_name == "lookup_availability":
                result = await execute_lookup_availability(
                    validated_args,  # type: ignore[arg-type]
                    request_data,
                    settings,
                    backend_transport=backend_transport,
                )
                if result.get("ok") is True:
                    used_availability_success = True
                    summary = _append_decision(summary, "tool=lookup_availability:ok")
                else:
                    summary = _append_decision(summary, "tool=lookup_availability:err")
                serialized = json.dumps(result)[:MAX_TOOL_MESSAGE_CHARS]
                working_messages.append(ToolMessage(tool_call_id=call_id, content=serialized))
            else:
                has_booking_proposal = any(
                    p.get("toolName") == "request_appointment_booking" for p in proposals
                )
                if tool_name == "request_appointment_booking" and has_booking_proposal:
                    summary = _append_decision(summary, "propose_rejected=duplicate_booking")
                    working_messages.append(
                        ToolMessage(
                            tool_call_id=call_id,
                            content=json.dumps(
                                {
                                    "ok": False,
                                    "error": "Only one appointment booking proposal can be submitted per turn.",
                                }
                            ),
                        )
                    )
                    continue
                if len(proposals) < MAX_TOOL_PROPOSALS:
                    proposals.append(
                        {
                            "toolName": tool_name,
                            "argumentsJson": validated_args.model_dump_json(),
                        }
                    )
                    summary = _append_decision(summary, f"propose={tool_name}")
                else:
                    summary = _append_decision(summary, f"propose_capped={tool_name}")

                working_messages.append(
                    ToolMessage(
                        tool_call_id=call_id,
                        content=json.dumps(
                            {
                                "ok": True,
                                "proposed": True,
                                "status": "pending_verification",
                                "note": "Proposal recorded; not executed or confirmed.",
                            }
                        ),
                    )
                )

        return {
            "step_count": state["step_count"] + 1,
            "messages": working_messages,
            "pending_tool_calls": [],
            "tool_proposals": proposals,
            "used_availability_success": used_availability_success,
            "tool_call_count": tool_call_count,
            "decision_summary": summary,
        }

    async def await_approval_node(state: RespondGraphState) -> dict[str, Any]:
        # Pure interrupt node: performs no non-idempotent business writes because
        # LangGraph re-executes this node from the start when Command(resume=...) runs.
        booking_count = sum(
            1
            for p in state["tool_proposals"]
            if p.get("toolName") == "request_appointment_booking"
        )
        resume_data = interrupt(
            {
                "kind": "booking_approval",
                "workflowRunId": state["workflow_run_id"],
                "actionVersion": 1,
                "proposalCount": booking_count,
            }
        )
        if not isinstance(resume_data, dict):
            raise HTTPException(status_code=400, detail="Invalid resume payload.")
        if resume_data.get("workflowRunId") != state["workflow_run_id"]:
            raise HTTPException(
                status_code=409,
                detail="Resume workflowRunId does not match suspended workflow.",
            )
        if resume_data.get("actionVersion") != 1:
            raise HTTPException(
                status_code=409,
                detail="Resume actionVersion does not match suspended workflow.",
            )

        decision = resume_data.get("decision")
        booking_id = str(resume_data.get("bookingId") or "")
        booking_status = str(resume_data.get("bookingStatus") or "")
        reason = resume_data.get("reason")

        if decision == "approved" and booking_status == "confirmed":
            answer = f"Your appointment booking (ID: {booking_id}) has been approved and confirmed."
            is_grounded = True
        elif booking_status == "cancelled":
            answer = f"Your appointment booking request (ID: {booking_id}) was cancelled."
            is_grounded = False
        elif booking_status == "expired":
            answer = f"Your appointment booking request (ID: {booking_id}) expired before staff approval."
            is_grounded = False
        else:
            suffix = f" Reason: {reason}" if isinstance(reason, str) and reason.strip() else ""
            answer = f"Your appointment booking request (ID: {booking_id}) was not approved.{suffix}"
            is_grounded = False

        return {
            "step_count": state["step_count"] + 1,
            "status": "completed",
            "grounded": is_grounded,
            "answer": answer[:MAX_ANSWER_LENGTH],
            "awaiting_approval": False,
            "messages": [],
            "pending_tool_calls": [],
            "decision_summary": _append_decision(
                state["decision_summary"],
                f"resume={decision}:{booking_status}",
            ),
        }

    async def finalize_response_node(state: RespondGraphState) -> dict[str, Any]:
        return {
            "step_count": state["step_count"] + 1,
            "messages": [],
            "pending_tool_calls": [],
            "decision_summary": _append_decision(
                state["decision_summary"],
                f"terminate={state['status']}:grounded={state['grounded']}",
            ),
        }

    async def deterministic_fallback_node(state: RespondGraphState) -> dict[str, Any]:
        reason = state["fallback_reason"] or "deterministic_fallback"
        return {
            "step_count": state["step_count"] + 1,
            "status": "abstained",
            "grounded": False,
            "answer": request_data.assistant.fallback_message[:MAX_ANSWER_LENGTH],
            "citations": [],
            "tool_proposals": [],
            "messages": [],
            "pending_tool_calls": [],
            "decision_summary": _append_decision(
                state["decision_summary"], f"terminate=abstained:{reason}"
            ),
        }

    def route_after_intent(state: RespondGraphState) -> str:
        if (
            settings.rag_enabled
            and embedding_adapter is not None
            and state["intent"] != "human_handoff"
        ):
            return "retrieve_knowledge"
        return "agent_decide"

    def route_after_agent(state: RespondGraphState) -> str:
        if state["fallback_reason"] is not None:
            return "deterministic_fallback"
        if state["pending_tool_calls"]:
            return "execute_or_propose_tools"
        if state["status"] == "completed" and state["answer"]:
            has_booking_proposal = any(
                p.get("toolName") == "request_appointment_booking"
                for p in state["tool_proposals"]
            )
            if checkpointer is not None and has_booking_proposal:
                return "await_approval"
            return "finalize_response"
        return "deterministic_fallback"

    def route_after_tools(state: RespondGraphState) -> str:
        if state["fallback_reason"] is not None:
            return "deterministic_fallback"
        return "agent_decide"

    graph = StateGraph(RespondGraphState)
    graph.add_node("classify_intent", classify_intent_node)
    graph.add_node("retrieve_knowledge", retrieve_knowledge_node)
    graph.add_node("agent_decide", agent_decide_node)
    graph.add_node("execute_or_propose_tools", execute_or_propose_tools_node)
    graph.add_node("await_approval", await_approval_node)
    graph.add_node("finalize_response", finalize_response_node)
    graph.add_node("deterministic_fallback", deterministic_fallback_node)

    graph.add_edge(START, "classify_intent")
    graph.add_conditional_edges(
        "classify_intent",
        route_after_intent,
        {
            "retrieve_knowledge": "retrieve_knowledge",
            "agent_decide": "agent_decide",
        },
    )
    graph.add_edge("retrieve_knowledge", "agent_decide")
    graph.add_conditional_edges(
        "agent_decide",
        route_after_agent,
        {
            "execute_or_propose_tools": "execute_or_propose_tools",
            "await_approval": "await_approval",
            "finalize_response": "finalize_response",
            "deterministic_fallback": "deterministic_fallback",
        },
    )
    graph.add_conditional_edges(
        "execute_or_propose_tools",
        route_after_tools,
        {
            "agent_decide": "agent_decide",
            "deterministic_fallback": "deterministic_fallback",
        },
    )
    graph.add_edge("await_approval", "finalize_response")
    graph.add_edge("finalize_response", END)
    graph.add_edge("deterministic_fallback", END)

    return graph.compile(checkpointer=checkpointer)


def _initial_state(
    request_data: AiRespondRequest,
    settings: Settings,
) -> dict[str, Any]:
    return {
        "request_id": request_data.request_id,
        "deadline_at_ms": request_data.deadline_at_ms,
        "user_message": request_data.conversation.user_message,
        "intent": "knowledge_qa",
        "route_reason": "",
        "retrieval_attempted": False,
        "retrieval_failed": False,
        "citations": [],
        "messages": [],
        "pending_tool_calls": [],
        "tool_proposals": [],
        "used_availability_success": False,
        "iteration_count": 0,
        "tool_call_count": 0,
        "step_count": 0,
        "model_used": settings.gemini_model,
        "input_tokens": 0,
        "output_tokens": 0,
        "total_tokens": 0,
        "status": "abstained",
        "grounded": False,
        "answer": request_data.assistant.fallback_message[:MAX_ANSWER_LENGTH],
        "fallback_reason": None,
        "decision_summary": [],
        "workflow_run_id": f"wf-{uuid4().hex}",
        "awaiting_approval": False,
        "interrupt_id": None,
    }


async def run_langgraph_turn(
    request_data: AiRespondRequest,
    settings: Settings,
    langchain_adapter: LangChainGeminiAdapter,
    *,
    embedding_adapter: EmbeddingAdapter | None = None,
    qdrant_store: QdrantVectorStore | None = None,
    backend_transport: httpx2.AsyncBaseTransport | None = None,
    checkpointer: BaseCheckpointSaver | None = None,
) -> AiRespondResponse:
    """Execute the bounded LangGraph workflow and return the standard AiRespondResponse."""
    started_ns = time.monotonic_ns()
    compiled = build_respond_graph(
        request_data,
        settings,
        langchain_adapter,
        embedding_adapter=embedding_adapter,
        qdrant_store=qdrant_store,
        backend_transport=backend_transport,
        checkpointer=checkpointer,
    )
    initial = _initial_state(request_data, settings)
    invoke_config: dict[str, Any] = {"recursion_limit": settings.graph_max_steps}
    thread_id: str | None = None
    if checkpointer is not None:
        thread_id = build_thread_id(
            request_data.scope.business_id,
            request_data.scope.conversation_id,
        )
        invoke_config["configurable"] = {"thread_id": thread_id}
        existing_snapshot = await compiled.aget_state(invoke_config)
        if existing_snapshot and existing_snapshot.interrupts:
            raise HTTPException(
                status_code=409,
                detail="Conversation workflow is awaiting staff approval.",
            )

    try:
        final_state: dict[str, Any] = await compiled.ainvoke(
            initial,
            config=invoke_config,
        )
    except GraphRecursionError:
        logger.warning(
            "LangGraph reached recursion_limit (%s) for request_id=%s; returning deterministic fallback.",
            settings.graph_max_steps,
            request_data.request_id,
        )
        elapsed_ms = max(0, (time.monotonic_ns() - started_ns) // 1_000_000)
        return AiRespondResponse(
            contract_version="1.0",
            request_id=request_data.request_id,
            mode="gemini",
            model=settings.gemini_model,
            prompt_version=LANGGRAPH_PROMPT_VERSION,
            grounded=False,
            status="abstained",
            answer=request_data.assistant.fallback_message[:MAX_ANSWER_LENGTH],
            citations=[],
            tool_proposals=[],
            usage=AiUsageMetadata(
                input_tokens=0,
                output_tokens=0,
                total_tokens=0,
                latency_ms=elapsed_ms,
            ),
        )
    except NodeCancelledError as exc:
        raise asyncio.CancelledError() from exc
    except (TimeoutError, asyncio.CancelledError, HTTPException):
        raise

    pending_interrupt: AiPendingInterrupt | None = None
    raw_interrupts = final_state.get("__interrupt__")
    if isinstance(raw_interrupts, (list, tuple)) and len(raw_interrupts) > 0 and thread_id is not None:
        first_interrupt = raw_interrupts[0]
        interrupt_val = getattr(first_interrupt, "value", first_interrupt)
        raw_int_id = getattr(first_interrupt, "id", None)
        interrupt_id = (
            str(raw_int_id)[:128]
            if raw_int_id
            else f"{final_state['workflow_run_id']}:approval:v1"
        )
        proposal_count = (
            int(interrupt_val.get("proposalCount", 1))
            if isinstance(interrupt_val, dict)
            else 1
        )
        pending_interrupt = AiPendingInterrupt(
            interruptId=interrupt_id,
            threadId=thread_id,
            workflowRunId=str(final_state["workflow_run_id"]),
            actionVersion=1,
            kind="booking_approval",
            proposalCount=max(1, proposal_count),
        )

    logger.info(
        "LangGraph turn completed request_id=%s status=%s grounded=%s interrupted=%s steps=%s summary=%s",
        request_data.request_id,
        final_state["status"],
        final_state["grounded"],
        pending_interrupt is not None,
        final_state["step_count"],
        ",".join(final_state["decision_summary"]),
    )

    elapsed_ms = max(0, (time.monotonic_ns() - started_ns) // 1_000_000)
    return AiRespondResponse(
        contract_version="1.0",
        request_id=request_data.request_id,
        mode="gemini",
        model=final_state["model_used"],
        prompt_version=LANGGRAPH_PROMPT_VERSION,
        grounded=final_state["grounded"],
        status=final_state["status"],
        answer=final_state["answer"][:MAX_ANSWER_LENGTH],
        citations=[AiCitation(**c) for c in final_state["citations"]],
        tool_proposals=[
            AiToolProposal(**p)
            for p in final_state["tool_proposals"][:MAX_TOOL_PROPOSALS]
        ],
        pendingInterrupt=pending_interrupt,
        usage=AiUsageMetadata(
            input_tokens=final_state["input_tokens"],
            output_tokens=final_state["output_tokens"],
            total_tokens=final_state["total_tokens"],
            latency_ms=elapsed_ms,
        ),
    )


async def resume_langgraph_turn(
    resume_request: AiResumeRequest,
    settings: Settings,
    langchain_adapter: LangChainGeminiAdapter,
    *,
    checkpointer: BaseCheckpointSaver,
) -> AiRespondResponse:
    """Resume a suspended LangGraph workflow with an authoritative staff approval outcome."""
    started_ns = time.monotonic_ns()
    synthetic_respond_req = AiRespondRequest(
        contractVersion="1.0",
        requestId=resume_request.request_id,
        deadlineAtMs=resume_request.deadline_at_ms,
        scope=resume_request.scope,
        assistant=resume_request.assistant,
        conversation={"messages": [], "userMessage": "resume"},
    )
    compiled = build_respond_graph(
        synthetic_respond_req,
        settings,
        langchain_adapter,
        checkpointer=checkpointer,
    )
    invoke_config: dict[str, Any] = {
        "recursion_limit": settings.graph_max_steps,
        "configurable": {"thread_id": resume_request.thread_id},
    }

    snapshot = await compiled.aget_state(invoke_config)
    if not snapshot or not snapshot.interrupts:
        raise HTTPException(
            status_code=409,
            detail="No suspended LangGraph interrupt found for this thread.",
        )

    saved_run_id = snapshot.values.get("workflow_run_id")
    if saved_run_id != resume_request.workflow_run_id:
        raise HTTPException(
            status_code=409,
            detail="Suspended workflowRunId does not match approval record.",
        )

    resume_payload = {
        "workflowRunId": resume_request.workflow_run_id,
        "actionVersion": resume_request.action_version,
        "decision": resume_request.decision,
        "approvalId": str(resume_request.approval_id),
        "bookingId": str(resume_request.booking_id),
        "bookingStatus": resume_request.booking_status,
        "reason": resume_request.reason,
    }

    try:
        final_state: dict[str, Any] = await compiled.ainvoke(
            Command(resume=resume_payload),
            config=invoke_config,
        )
    except NodeCancelledError as exc:
        raise asyncio.CancelledError() from exc
    except (TimeoutError, asyncio.CancelledError, HTTPException):
        raise

    elapsed_ms = max(0, (time.monotonic_ns() - started_ns) // 1_000_000)
    return AiRespondResponse(
        contract_version="1.0",
        request_id=resume_request.request_id,
        mode="gemini",
        model=final_state.get("model_used") or settings.gemini_model,
        prompt_version=LANGGRAPH_PROMPT_VERSION,
        grounded=bool(final_state.get("grounded", False)),
        status=final_state.get("status", "completed"),
        answer=str(final_state.get("answer") or resume_request.assistant.fallback_message)[:MAX_ANSWER_LENGTH],
        citations=[],
        tool_proposals=[],
        pendingInterrupt=None,
        usage=AiUsageMetadata(
            input_tokens=0,
            output_tokens=0,
            total_tokens=0,
            latency_ms=elapsed_ms,
        ),
    )
