"""Tests for the bounded Step 08.01 LangGraph workflow."""

import asyncio
import json
import time
import unittest
from typing import Any
from unittest.mock import AsyncMock, patch
from uuid import UUID

import httpx2
from fastapi import HTTPException
from langchain_core.messages import AIMessage
from langgraph.errors import GraphRecursionError

from app.core.config import Settings
from app.integrations.gemini_embeddings import MockEmbeddingAdapter
from app.integrations.langchain_gemini import (
    LangChainGeminiAdapter,
    LangChainStructuredResult,
)
from app.modules.respond.graph import (
    LANGGRAPH_PROMPT_VERSION,
    build_respond_graph,
    run_langgraph_turn,
)
from app.modules.respond.rag import RagModelOutput
from app.modules.respond.schemas import AiRespondRequest
from app.modules.respond.service import generate_ai_response
from app.modules.retrieval.schemas import AiRetrieveResponse, ValidatedRetrievalResult

BUSINESS_ID = UUID("11111111-1111-1111-1111-111111111111")
LOCATION_ID = UUID("22222222-2222-2222-2222-222222222222")
ASSISTANT_ID = UUID("33333333-3333-3333-3333-333333333333")
VERSION_ID = UUID("44444444-4444-4444-4444-444444444444")
CONVERSATION_ID = UUID("55555555-5555-5555-5555-555555555555")
ACTOR_ID = UUID("66666666-6666-6666-6666-666666666666")
SLOT_ID = UUID("77777777-7777-7777-7777-777777777777")


def _make_settings(**overrides: Any) -> Settings:
    base: dict[str, Any] = {
        "internal_auth_secret": "test-internal-auth-secret-32-chars-minimum",
        "generation_mode": "gemini",
        "gemini_api_key": "test-gemini-api-key-value",
        "orchestration_mode": "langgraph",
        "langsmith_tracing": False,
        "rag_enabled": True,
        "tool_calling_max_iterations": 3,
        "tool_timeout_ms": 2000,
        "graph_max_steps": 12,
        "graph_max_tool_calls": 5,
    }
    base.update(overrides)
    return Settings(**base)


def _make_request(
    *,
    user_message: str = "What are your check-in hours?",
    allowed_tools: list[str] | None = None,
    channel: str = "playground",
    actor_type: str = "staff",
    allowed_knowledge_scopes: list[str] | None = None,
    deadline_offset_ms: int = 10_000,
) -> AiRespondRequest:
    return AiRespondRequest(
        contractVersion="1.0",
        requestId="req-langgraph-001",
        deadlineAtMs=int(time.time() * 1000) + deadline_offset_ms,
        scope={
            "businessId": str(BUSINESS_ID),
            "locationId": str(LOCATION_ID),
            "assistantId": str(ASSISTANT_ID),
            "assistantVersionId": str(VERSION_ID),
            "conversationId": str(CONVERSATION_ID),
            "channel": channel,
            "actorType": actor_type,
            "actorId": str(ACTOR_ID),
        },
        assistant={
            "displayName": "Silver Palm Assistant",
            "systemInstructions": "Help guests accurately.",
            "fallbackMessage": "I cannot verify that right now.",
            "language": "en",
            "tone": "professional",
            "modelSettings": {
                "temperature": 0.2,
                "maxOutputTokens": 512,
                "maxContextMessages": 6,
            },
            "allowedTools": allowed_tools or [],
            "allowedKnowledgeScopes": allowed_knowledge_scopes or ["public"],
            "knowledgeLocationScope": "business_wide",
            "knowledgeLocationIds": [],
        },
        conversation={
            "messages": [],
            "userMessage": user_message,
        },
    )


def _sample_chunk(doc_id: str = "doc-1", chunk_id: str = "chunk-1") -> ValidatedRetrievalResult:
    return ValidatedRetrievalResult(
        documentId=doc_id,
        documentVersionId="ver-1",
        chunkId=chunk_id,
        chunkIndex=0,
        versionNumber=1,
        title="Hotel Policy",
        sourceFilename="hotel.txt",
        sourceType="txt",
        mimeType="text/plain",
        visibility="public",
        locationId=None,
        chunkVersion="chunk-v1",
        headingPath=["Check-in"],
        charStart=0,
        charEnd=47,
        chunkText="Check-in is at 14:00 and check-out is at 11:00.",
        score=0.88,
        citation={
            "documentId": doc_id,
            "documentVersionId": "ver-1",
            "chunkId": chunk_id,
            "title": "Hotel Policy",
            "sourceFilename": "hotel.txt",
            "versionNumber": 1,
            "headingPath": ["Check-in"],
        },
    )


def _retrieve_response(results: list[ValidatedRetrievalResult]) -> AiRetrieveResponse:
    return AiRetrieveResponse(
        requestId="req-langgraph-001",
        embeddingModel="gemini-embedding-001",
        embeddingModelVersion="embed-v1",
        embeddingDimensions=768,
        qdrantCollection="onussync_chunks__embed-v1__d768",
        candidateCount=len(results),
        results=results,
    )


class FakeLangChainAdapter(LangChainGeminiAdapter):
    """Deterministic fake adapter supporting both structured RAG and tool-calling turns."""

    def __init__(
        self,
        *,
        structured_results: list[LangChainStructuredResult] | None = None,
        tool_turns: list[tuple[AIMessage | None, str, str, int, int, int]] | None = None,
        raise_exc: BaseException | None = None,
    ) -> None:
        super().__init__(api_key="test-key", default_model="gemini-2.5-flash-lite")
        self._structured_results = list(structured_results or [])
        self._tool_turns = list(tool_turns or [])
        self._raise_exc = raise_exc
        self.structured_calls = 0
        self.tool_calls = 0

    async def generate_structured(self, **_kwargs: Any) -> LangChainStructuredResult:
        self.structured_calls += 1
        if self._raise_exc is not None:
            raise self._raise_exc
        return self._structured_results.pop(0)

    async def generate_with_tools(
        self, **_kwargs: Any
    ) -> tuple[AIMessage | None, str, str, int, int, int]:
        self.tool_calls += 1
        if self._raise_exc is not None:
            raise self._raise_exc
        return self._tool_turns.pop(0)


class LangGraphConfigTests(unittest.TestCase):
    def test_default_mode_remains_direct_and_langgraph_bounds_validated(self) -> None:
        default_settings = Settings(
            _env_file=None,
            internal_auth_secret="test-internal-auth-secret-32-chars-minimum",
            generation_mode="mock",
        )
        self.assertEqual(default_settings.orchestration_mode, "direct")
        self.assertFalse(default_settings.langsmith_tracing)
        self.assertEqual(default_settings.graph_max_steps, 12)
        self.assertEqual(default_settings.graph_max_tool_calls, 5)

        lg_settings = _make_settings(graph_max_steps=10, graph_max_tool_calls=4)
        self.assertEqual(lg_settings.orchestration_mode, "langgraph")
        self.assertEqual(lg_settings.graph_max_steps, 10)
        self.assertEqual(lg_settings.graph_max_tool_calls, 4)

        with self.assertRaises(ValueError):
            _make_settings(graph_max_steps=1)
        with self.assertRaises(ValueError):
            _make_settings(graph_max_tool_calls=0)


class LangGraphWorkflowTests(unittest.IsolatedAsyncioTestCase):
    async def test_knowledge_qa_branch_grounded_with_valid_citations(self) -> None:
        settings = _make_settings()
        req = _make_request(user_message="What time is check-in?", allowed_tools=[])
        adapter = FakeLangChainAdapter(
            structured_results=[
                LangChainStructuredResult(
                    parsed=RagModelOutput(
                        status="completed",
                        answer="Check-in is at 14:00 [C1].",
                        citedIds=["C1"],
                    ),
                    status="completed",
                    model="gemini-2.5-flash-lite",
                    input_tokens=100,
                    output_tokens=20,
                    total_tokens=120,
                )
            ]
        )

        with patch(
            "app.modules.retrieval.langchain_retriever.perform_scoped_retrieval",
            new=AsyncMock(return_value=_retrieve_response([_sample_chunk()])),
        ):
            res = await run_langgraph_turn(
                req,
                settings,
                adapter,
                embedding_adapter=MockEmbeddingAdapter(dimensions=768),
            )

        self.assertEqual(res.status, "completed")
        self.assertTrue(res.grounded)
        self.assertEqual(res.prompt_version, LANGGRAPH_PROMPT_VERSION)
        self.assertEqual(len(res.citations), 1)
        self.assertEqual(res.citations[0].source_id, "doc-1")
        self.assertEqual(res.usage.total_tokens, 120)
        self.assertEqual(adapter.structured_calls, 1)

    async def test_fabricated_citation_triggers_deterministic_fallback(self) -> None:
        settings = _make_settings()
        req = _make_request(user_message="What time is check-in?", allowed_tools=[])
        adapter = FakeLangChainAdapter(
            structured_results=[
                LangChainStructuredResult(
                    parsed=RagModelOutput(
                        status="completed",
                        answer="Check-in is at 14:00 [C99].",
                        citedIds=["C99"],
                    ),
                    status="completed",
                    model="gemini-2.5-flash-lite",
                    input_tokens=90,
                    output_tokens=15,
                    total_tokens=105,
                )
            ]
        )

        with patch(
            "app.modules.retrieval.langchain_retriever.perform_scoped_retrieval",
            new=AsyncMock(return_value=_retrieve_response([_sample_chunk()])),
        ):
            res = await run_langgraph_turn(
                req,
                settings,
                adapter,
                embedding_adapter=MockEmbeddingAdapter(dimensions=768),
            )

        self.assertEqual(res.status, "abstained")
        self.assertFalse(res.grounded)
        self.assertEqual(res.citations, [])
        self.assertEqual(res.answer, req.assistant.fallback_message)

    async def test_availability_lookup_and_booking_proposal_workflow(self) -> None:
        settings = _make_settings()
        req = _make_request(
            user_message="Please book an appointment slot for me. My email is guest@example.com.",
            allowed_tools=["lookup_availability", "request_appointment_booking"],
        )

        def backend_handler(request: httpx2.Request) -> httpx2.Response:
            payload = json.loads(request.content.decode("utf-8"))
            self.assertEqual(payload["businessId"], str(BUSINESS_ID))
            self.assertEqual(payload["locationId"], str(LOCATION_ID))
            return httpx2.Response(
                200,
                json={
                    "slots": [
                        {
                            "id": str(SLOT_ID),
                            "resourceName": "Consultation Room",
                            "startsAt": "2026-12-01T10:00:00Z",
                        }
                    ]
                },
            )

        adapter = FakeLangChainAdapter(
            tool_turns=[
                (
                    AIMessage(
                        content="",
                        tool_calls=[{"id": "tc-1", "name": "lookup_availability", "args": {"limit": 3}}],
                    ),
                    "completed",
                    "gemini-2.5-flash-lite",
                    80,
                    15,
                    95,
                ),
                (
                    AIMessage(
                        content="",
                        tool_calls=[
                            {
                                "id": "tc-2",
                                "name": "request_appointment_booking",
                                "args": {
                                    "slot_id": str(SLOT_ID),
                                    "customer_name": "Alex",
                                    "customer_email": "alex@example.com",
                                    "consent_granted": True,
                                },
                            }
                        ],
                    ),
                    "completed",
                    "gemini-2.5-flash-lite",
                    110,
                    25,
                    135,
                ),
                (
                    AIMessage(content="I submitted a pending booking request for 10:00 UTC."),
                    "completed",
                    "gemini-2.5-flash-lite",
                    120,
                    20,
                    140,
                ),
            ]
        )

        with patch(
            "app.modules.retrieval.langchain_retriever.perform_scoped_retrieval",
            new=AsyncMock(return_value=_retrieve_response([])),
        ):
            res = await run_langgraph_turn(
                req,
                settings,
                adapter,
                embedding_adapter=MockEmbeddingAdapter(dimensions=768),
                backend_transport=httpx2.MockTransport(backend_handler),
            )

        self.assertEqual(res.status, "completed")
        self.assertTrue(res.grounded)
        self.assertEqual(len(res.tool_proposals), 1)
        self.assertEqual(res.tool_proposals[0].tool_name, "request_appointment_booking")
        self.assertEqual(res.usage.total_tokens, 370)

    async def test_failed_availability_without_citations_is_not_marked_grounded(self) -> None:
        settings = _make_settings()
        req = _make_request(
            user_message="Check available appointment slots.",
            allowed_tools=["lookup_availability"],
        )

        def backend_handler(_request: httpx2.Request) -> httpx2.Response:
            return httpx2.Response(404, json={"error": "Not found"})

        adapter = FakeLangChainAdapter(
            tool_turns=[
                (
                    AIMessage(
                        content="",
                        tool_calls=[{"id": "tc-1", "name": "lookup_availability", "args": {"limit": 2}}],
                    ),
                    "completed",
                    "gemini-2.5-flash-lite",
                    50,
                    10,
                    60,
                ),
                (
                    AIMessage(content="No matching resource was found."),
                    "completed",
                    "gemini-2.5-flash-lite",
                    60,
                    15,
                    75,
                ),
            ]
        )

        with patch(
            "app.modules.retrieval.langchain_retriever.perform_scoped_retrieval",
            new=AsyncMock(return_value=_retrieve_response([])),
        ):
            res = await run_langgraph_turn(
                req,
                settings,
                adapter,
                embedding_adapter=MockEmbeddingAdapter(dimensions=768),
                backend_transport=httpx2.MockTransport(backend_handler),
            )

        self.assertEqual(res.status, "completed")
        self.assertFalse(res.grounded)

    async def test_unknown_tool_and_malformed_args_rejected(self) -> None:
        settings = _make_settings()
        req = _make_request(
            user_message="Please capture my lead.",
            allowed_tools=["request_lead_capture"],
        )
        adapter = FakeLangChainAdapter(
            tool_turns=[
                (
                    AIMessage(
                        content="",
                        tool_calls=[
                            {"id": "tc-bad-1", "name": "confirm_booking_now", "args": {}},
                            {
                                "id": "tc-bad-2",
                                "name": "request_lead_capture",
                                "args": {
                                    "contact_name": "Sam",
                                    "contact_email": "sam@example.com",
                                    "consent_granted": False,
                                    "consent_text": "no",
                                },
                            },
                        ],
                    ),
                    "completed",
                    "gemini-2.5-flash-lite",
                    50,
                    20,
                    70,
                ),
                (
                    AIMessage(content="I need your explicit consent first."),
                    "completed",
                    "gemini-2.5-flash-lite",
                    60,
                    15,
                    75,
                ),
            ]
        )

        with patch(
            "app.modules.retrieval.langchain_retriever.perform_scoped_retrieval",
            new=AsyncMock(return_value=_retrieve_response([])),
        ):
            res = await run_langgraph_turn(
                req,
                settings,
                adapter,
                embedding_adapter=MockEmbeddingAdapter(dimensions=768),
            )

        self.assertEqual(res.status, "completed")
        self.assertEqual(res.tool_proposals, [])

    async def test_human_handoff_skips_retrieval_and_records_non_pii_summary(self) -> None:
        settings = _make_settings()
        secret_pii = "sensitive-user@example.com"
        req = _make_request(
            user_message=f"Please connect me to a human operator, my email is {secret_pii}.",
            allowed_tools=["request_human_handoff"],
        )
        adapter = FakeLangChainAdapter(
            tool_turns=[
                (
                    AIMessage(
                        content="",
                        tool_calls=[
                            {
                                "id": "tc-h1",
                                "name": "request_human_handoff",
                                "args": {"reason": "User requested staff operator"},
                            }
                        ],
                    ),
                    "completed",
                    "gemini-2.5-flash-lite",
                    40,
                    10,
                    50,
                ),
                (
                    AIMessage(content="I have requested a human operator for you."),
                    "completed",
                    "gemini-2.5-flash-lite",
                    50,
                    10,
                    60,
                ),
            ]
        )

        retrieve_mock = AsyncMock(return_value=[])
        with (
            patch(
                "app.modules.retrieval.langchain_retriever.perform_scoped_retrieval",
                new=retrieve_mock,
            ),
            self.assertLogs("app.modules.respond.graph", level="INFO") as logs,
        ):
            res = await run_langgraph_turn(
                req,
                settings,
                adapter,
                embedding_adapter=MockEmbeddingAdapter(dimensions=768),
            )

        retrieve_mock.assert_not_awaited()
        self.assertEqual(res.status, "completed")
        self.assertEqual(len(res.tool_proposals), 1)
        self.assertEqual(res.tool_proposals[0].tool_name, "request_human_handoff")
        joined_logs = "\n".join(logs.output)
        self.assertIn("intent=human_handoff", joined_logs)
        self.assertNotIn(secret_pii, joined_logs)

    async def test_max_iterations_discards_unverified_proposals(self) -> None:
        settings = _make_settings(tool_calling_max_iterations=1, graph_max_steps=10)
        req = _make_request(
            user_message="Book a slot for me.",
            allowed_tools=["request_lead_capture"],
        )
        adapter = FakeLangChainAdapter(
            tool_turns=[
                (
                    AIMessage(
                        content="",
                        tool_calls=[
                            {
                                "id": "tc-1",
                                "name": "request_lead_capture",
                                "args": {
                                    "contact_name": "Alex",
                                    "contact_email": "alex@example.com",
                                    "consent_granted": True,
                                    "consent_text": "Yes",
                                },
                            }
                        ],
                    ),
                    "completed",
                    "gemini-2.5-flash-lite",
                    40,
                    10,
                    50,
                ),
            ]
        )

        with patch(
            "app.modules.retrieval.langchain_retriever.perform_scoped_retrieval",
            new=AsyncMock(return_value=_retrieve_response([])),
        ):
            res = await run_langgraph_turn(
                req,
                settings,
                adapter,
                embedding_adapter=MockEmbeddingAdapter(dimensions=768),
            )

        self.assertEqual(res.status, "abstained")
        self.assertFalse(res.grounded)
        self.assertEqual(res.tool_proposals, [])

    async def test_max_tool_calls_limit_triggers_fallback_and_discards_proposals(self) -> None:
        settings = _make_settings(graph_max_tool_calls=1, tool_calling_max_iterations=3)
        req = _make_request(
            user_message="Book a slot and capture lead.",
            allowed_tools=["request_lead_capture", "request_human_handoff"],
        )
        adapter = FakeLangChainAdapter(
            tool_turns=[
                (
                    AIMessage(
                        content="",
                        tool_calls=[
                            {
                                "id": "tc-1",
                                "name": "request_lead_capture",
                                "args": {
                                    "contact_name": "Alex",
                                    "contact_email": "alex@example.com",
                                    "consent_granted": True,
                                    "consent_text": "Yes",
                                },
                            },
                            {
                                "id": "tc-2",
                                "name": "request_human_handoff",
                                "args": {"reason": "Need help"},
                            },
                        ],
                    ),
                    "completed",
                    "gemini-2.5-flash-lite",
                    40,
                    10,
                    50,
                ),
            ]
        )

        with patch(
            "app.modules.retrieval.langchain_retriever.perform_scoped_retrieval",
            new=AsyncMock(return_value=_retrieve_response([])),
        ):
            res = await run_langgraph_turn(
                req,
                settings,
                adapter,
                embedding_adapter=MockEmbeddingAdapter(dimensions=768),
            )

        self.assertEqual(res.status, "abstained")
        self.assertEqual(res.tool_proposals, [])

    async def test_graph_recursion_error_returns_deterministic_fallback(self) -> None:
        settings = _make_settings(graph_max_steps=4)
        req = _make_request(user_message="Hello", allowed_tools=[])
        adapter = FakeLangChainAdapter()

        fake_graph = AsyncMock()
        fake_graph.ainvoke = AsyncMock(side_effect=GraphRecursionError("recursion limit"))

        with patch(
            "app.modules.respond.graph.build_respond_graph",
            return_value=fake_graph,
        ):
            res = await run_langgraph_turn(req, settings, adapter)

        self.assertEqual(res.status, "abstained")
        self.assertFalse(res.grounded)
        self.assertEqual(res.tool_proposals, [])
        self.assertEqual(res.answer, req.assistant.fallback_message)

    async def test_expired_deadline_triggers_fallback_without_calling_model(self) -> None:
        settings = _make_settings()
        req = _make_request(
            user_message="What are your hours?",
            allowed_tools=[],
            deadline_offset_ms=-1000,
        )
        adapter = FakeLangChainAdapter()

        res = await run_langgraph_turn(
            req,
            settings,
            adapter,
            embedding_adapter=MockEmbeddingAdapter(dimensions=768),
        )

        self.assertEqual(res.status, "abstained")
        self.assertEqual(adapter.structured_calls, 0)

    async def test_provider_http_error_and_cancellation_propagate(self) -> None:
        settings = _make_settings()
        req = _make_request(user_message="What are your hours?", allowed_tools=[])

        adapter_429 = FakeLangChainAdapter(
            raise_exc=HTTPException(status_code=429, detail="AI provider rate limit exceeded.")
        )
        with (
            patch(
                "app.modules.retrieval.langchain_retriever.perform_scoped_retrieval",
                new=AsyncMock(return_value=_retrieve_response([_sample_chunk()])),
            ),
            self.assertRaises(HTTPException) as ctx,
        ):
            await run_langgraph_turn(
                req,
                settings,
                adapter_429,
                embedding_adapter=MockEmbeddingAdapter(dimensions=768),
            )
        self.assertEqual(ctx.exception.status_code, 429)

        adapter_cancel = FakeLangChainAdapter(raise_exc=asyncio.CancelledError())
        with (
            patch(
                "app.modules.retrieval.langchain_retriever.perform_scoped_retrieval",
                new=AsyncMock(return_value=_retrieve_response([_sample_chunk()])),
            ),
            self.assertRaises(asyncio.CancelledError),
        ):
            await run_langgraph_turn(
                req,
                settings,
                adapter_cancel,
                embedding_adapter=MockEmbeddingAdapter(dimensions=768),
            )

    async def test_cross_tenant_visitor_scope_enforced_in_retrieval(self) -> None:
        settings = _make_settings()
        req = _make_request(
            user_message="Show me internal policies.",
            channel="visitor",
            actor_type="visitor",
            allowed_knowledge_scopes=["public"],
        )
        captured_scopes: list[list[str]] = []

        async def fake_retrieve(retrieve_req: Any, *_args: Any, **_kwargs: Any) -> AiRetrieveResponse:
            captured_scopes.append(list(retrieve_req.allowed_knowledge_scopes))
            self.assertEqual(retrieve_req.business_id, BUSINESS_ID)
            return _retrieve_response([])

        adapter = FakeLangChainAdapter()
        with patch(
            "app.modules.retrieval.langchain_retriever.perform_scoped_retrieval",
            new=fake_retrieve,
        ):
            res = await run_langgraph_turn(
                req,
                settings,
                adapter,
                embedding_adapter=MockEmbeddingAdapter(dimensions=768),
            )

        self.assertEqual(captured_scopes, [["public"]])
        self.assertEqual(res.status, "abstained")

    async def test_service_routing_preserves_direct_and_langchain_modes(self) -> None:
        req = _make_request(user_message="What are the check-in times?", allowed_tools=[])
        emb = MockEmbeddingAdapter(dimensions=768)

        direct_settings = _make_settings(orchestration_mode="direct")
        with patch(
            "app.modules.respond.service.generate_rag_response",
            new=AsyncMock(return_value="direct-ok"),
        ) as mock_direct:
            out = await generate_ai_response(req, direct_settings, embedding_adapter=emb)
            self.assertEqual(out, "direct-ok")
            mock_direct.assert_awaited_once()

        lc_settings = _make_settings(orchestration_mode="langchain")
        with patch(
            "app.modules.respond.service.generate_langchain_rag_response",
            new=AsyncMock(return_value="langchain-ok"),
        ) as mock_lc:
            out = await generate_ai_response(req, lc_settings, embedding_adapter=emb)
            self.assertEqual(out, "langchain-ok")
            mock_lc.assert_awaited_once()

        lg_settings = _make_settings(orchestration_mode="langgraph")
        with patch(
            "app.modules.respond.service.run_langgraph_turn",
            new=AsyncMock(return_value="langgraph-ok"),
        ) as mock_lg:
            out = await generate_ai_response(req, lg_settings, embedding_adapter=emb)
            self.assertEqual(out, "langgraph-ok")
            mock_lg.assert_awaited_once()
