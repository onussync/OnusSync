"""Unit tests for Step 07.01 LangChain model, retriever, RAG, and read-only tool primitives."""

import copy
import json
import os
import time
import unittest
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx2
from fastapi import HTTPException
from google.genai import errors as genai_errors
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.runnables import RunnableLambda
from pydantic import ValidationError

from app.core.config import Settings
from app.integrations.gemini_embeddings import MockEmbeddingAdapter
from app.integrations.langchain_gemini import (
    LangChainGeminiAdapter,
    extract_langchain_usage,
)
from app.integrations.qdrant_client import QdrantVectorStore
from app.main import create_app
from app.modules.respond.langchain_rag import (
    build_knowledge_search_tool,
    build_langchain_history,
    build_langchain_rag_prompt,
    generate_langchain_rag_response,
    validate_rag_parsed_output,
)
from app.modules.respond.rag import RAG_PROMPT_VERSION, RagModelOutput
from app.modules.respond.schemas import AiRespondRequest
from app.modules.respond.service import generate_ai_response
from app.modules.retrieval.langchain_retriever import ScopedKnowledgeRetriever
from app.modules.retrieval.schemas import AiRetrieveRequest

TEST_INTERNAL_SECRET = "test-internal-auth-secret-at-least-32-characters"
TEST_GEMINI_KEY = "AIzaSy-test-secret-do-not-leak-123456"
FIXTURE_PATH = (
    Path(__file__).resolve().parents[2]
    / "packages"
    / "ai-contract"
    / "respond-v1.fixture.json"
)
CONTRACT_FIXTURE = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))


def make_settings(**overrides: object) -> Settings:
    base: dict[str, object] = {
        "_env_file": None,
        "internal_auth_secret": TEST_INTERNAL_SECRET,
        "generation_mode": "gemini",
        "gemini_api_key": TEST_GEMINI_KEY,
        "gemini_model": "gemini-2.5-flash-lite",
        "backend_service_url": "http://127.0.0.1:3000",
        "qdrant_url": "http://127.0.0.1:6333",
        "qdrant_collection_prefix": "onussync_lc_test",
        "embedding_dimensions": 128,
        "rag_max_context_chunks": 2,
        "rag_max_context_chars": 500,
        "rag_max_history_messages": 2,
        "rag_max_output_tokens": 256,
        "orchestration_mode": "langchain",
        "langsmith_tracing": False,
    }
    base.update(overrides)
    return Settings(**base)


def make_respond_request(user_message: str = "What are check-in hours?") -> AiRespondRequest:
    raw = copy.deepcopy(CONTRACT_FIXTURE["request"])
    raw["deadlineAtMs"] = int(time.time() * 1000) + 15_000
    raw["conversation"]["userMessage"] = user_message
    return AiRespondRequest.model_validate(raw)


class FakeStructuredChatModel(BaseChatModel):
    """Minimal deterministic BaseChatModel supporting with_structured_output."""

    handler: object

    @property
    def _llm_type(self) -> str:
        return "fake-gemini"

    def _generate(self, messages, stop=None, run_manager=None, **kwargs) -> ChatResult:
        return ChatResult(generations=[ChatGeneration(message=AIMessage(content="{}"))])

    def with_structured_output(self, schema, method=None, *, include_raw=False, **kwargs):
        async def _invoke(messages):
            return await self.handler(messages)

        return RunnableLambda(_invoke)


def make_qdrant_and_backend_mocks(
    *,
    doc_id: str,
    ver_id: str,
    chunk_id: str,
    chunk_text: str = "Check-in is at 14:00 and check-out is at 11:00.",
    qdrant_status: int = 200,
):
    qdrant_transport = httpx2.MockTransport(
        lambda request: (
            httpx2.Response(
                qdrant_status,
                json={"error": "unavailable"},
            )
            if qdrant_status != 200
            else (
                httpx2.Response(
                    200,
                    json={
                        "result": {
                            "config": {
                                "params": {
                                    "vectors": {"size": 128, "distance": "Cosine"}
                                }
                            }
                        }
                    },
                )
                if request.method == "GET"
                else httpx2.Response(
                    200,
                    json={
                        "result": [
                            {
                                "id": chunk_id,
                                "score": 0.91,
                                "payload": {
                                    "document_id": doc_id,
                                    "document_version_id": ver_id,
                                    "chunk_id": chunk_id,
                                },
                            }
                        ]
                    },
                )
            )
        )
    )
    backend_transport = httpx2.MockTransport(
        lambda request: httpx2.Response(
            200,
            json={
                "results": [
                    {
                        "documentId": doc_id,
                        "documentVersionId": ver_id,
                        "chunkId": chunk_id,
                        "title": "Hotel Policy",
                        "sourceFilename": "hotel.txt",
                        "versionNumber": 1,
                        "chunkIndex": 0,
                        "sourceType": "txt",
                        "mimeType": "text/plain",
                        "chunkVersion": "chunk-v1",
                        "charStart": 0,
                        "charEnd": len(chunk_text),
                        "visibility": "public",
                        "locationId": None,
                        "headingPath": ["Check-In"],
                        "chunkText": chunk_text,
                        "score": 0.91,
                        "citation": {
                            "documentId": doc_id,
                            "documentVersionId": ver_id,
                            "chunkId": chunk_id,
                            "title": "Hotel Policy",
                            "sourceFilename": "hotel.txt",
                            "versionNumber": 1,
                            "headingPath": ["Check-In"],
                        },
                    }
                ]
            },
        )
    )
    return qdrant_transport, backend_transport


class LangChainRagTests(unittest.IsolatedAsyncioTestCase):
    def test_settings_defaults_direct_and_disables_langsmith(self) -> None:
        default_settings = Settings(
            _env_file=None,
            internal_auth_secret=TEST_INTERNAL_SECRET,
            generation_mode="mock",
        )
        self.assertEqual(default_settings.orchestration_mode, "direct")
        self.assertFalse(default_settings.langsmith_tracing)

        os.environ["LANGSMITH_TRACING"] = "true"
        os.environ["LANGCHAIN_TRACING_V2"] = "true"
        create_app(default_settings)
        self.assertEqual(os.environ.get("LANGSMITH_TRACING"), "false")
        self.assertEqual(os.environ.get("LANGCHAIN_TRACING_V2"), "false")

    def test_extract_langchain_usage_and_prompt_history(self) -> None:
        msg_primary = AIMessage(
            content="ok",
            usage_metadata={"input_tokens": 12, "output_tokens": 8, "total_tokens": 20},
        )
        self.assertEqual(extract_langchain_usage(msg_primary), (12, 8, 20))

        msg_fallback = AIMessage(
            content="ok",
            response_metadata={
                "usage_metadata": {
                    "prompt_token_count": 7,
                    "candidates_token_count": 3,
                    "total_token_count": 10,
                }
            },
        )
        self.assertEqual(extract_langchain_usage(msg_fallback), (7, 3, 10))

        req = make_respond_request("Where is breakfast?")
        history = build_langchain_history(
            req.conversation.messages,
            max_history_messages=2,
        )
        self.assertLessEqual(len(history), 2)

        prompt = build_langchain_rag_prompt()
        rendered = prompt.format_messages(
            system_instruction="sys",
            history=history,
            context_block="<retrieved_knowledge/>",
            user_message="Where is breakfast?",
        )
        self.assertIn("<user_query>\nWhere is breakfast?\n</user_query>", rendered[-1].content)

    async def test_scoped_knowledge_retriever_and_read_only_tool(self) -> None:
        settings = make_settings()
        doc_id = str(uuid.uuid4())
        ver_id = str(uuid.uuid4())
        chunk_id = str(uuid.uuid4())
        qdrant_transport, backend_transport = make_qdrant_and_backend_mocks(
            doc_id=doc_id,
            ver_id=ver_id,
            chunk_id=chunk_id,
        )
        retriever = ScopedKnowledgeRetriever(
            retrieve_request=AiRetrieveRequest(
                requestId="req-12345678",
                businessId=uuid.UUID(CONTRACT_FIXTURE["request"]["scope"]["businessId"]),
                allowedKnowledgeScopes=["public"],
                query="check-in",
                deadlineAtMs=int(time.time() * 1000) + 10_000,
            ),
            settings=settings,
            embedding_adapter=MockEmbeddingAdapter(dimensions=128),
            qdrant_store=QdrantVectorStore(
                base_url="http://127.0.0.1:6333",
                transport=qdrant_transport,
            ),
            backend_transport=backend_transport,
        )

        with self.assertRaises(NotImplementedError):
            retriever.invoke("check-in")

        docs = await retriever.ainvoke("check-in")
        self.assertEqual(len(docs), 1)
        self.assertEqual(docs[0].metadata["document_id"], doc_id)
        self.assertEqual(docs[0].metadata["chunk_id"], chunk_id)

        tool = build_knowledge_search_tool(retriever)
        self.assertEqual(tool.name, "search_knowledge_base")
        tool_out = await tool.ainvoke({"query": "check-in"})
        self.assertIn('citation_id="C1"', tool_out)
        self.assertIn("14:00", tool_out)

        with self.assertRaises(ValidationError):
            tool.args_schema.model_validate({"query": "", "extraField": "bad"})

    async def test_langchain_adapter_error_mapping_and_safety_abstention(self) -> None:
        async def _raise_429(_messages):
            raise genai_errors.APIError(429, {"error": {"message": "rate limit"}}, None)

        adapter_429 = LangChainGeminiAdapter(
            api_key=TEST_GEMINI_KEY,
            default_model="gemini-2.5-flash-lite",
            chat_model=FakeStructuredChatModel(handler=_raise_429),
        )
        with self.assertRaises(HTTPException) as ctx_429:
            await adapter_429.generate_structured(
                messages=[],
                schema=RagModelOutput,
                temperature=0.2,
                max_output_tokens=128,
            )
        self.assertEqual(ctx_429.exception.status_code, 429)

        async def _raise_504(_messages):
            raise genai_errors.APIError(504, {"error": {"message": "timeout"}}, None)

        adapter_504 = LangChainGeminiAdapter(
            api_key=TEST_GEMINI_KEY,
            default_model="gemini-2.5-flash-lite",
            chat_model=FakeStructuredChatModel(handler=_raise_504),
        )
        with self.assertRaises(HTTPException) as ctx_504:
            await adapter_504.generate_structured(
                messages=[],
                schema=RagModelOutput,
                temperature=0.2,
                max_output_tokens=128,
            )
        self.assertEqual(ctx_504.exception.status_code, 504)

        async def _safety_blocked(_messages):
            return {
                "raw": AIMessage(
                    content="",
                    response_metadata={"finish_reason": "SAFETY"},
                    usage_metadata={"input_tokens": 10, "output_tokens": 0, "total_tokens": 10},
                ),
                "parsed": None,
                "parsing_error": ValueError("blocked"),
            }

        adapter_safety = LangChainGeminiAdapter(
            api_key=TEST_GEMINI_KEY,
            default_model="gemini-2.5-flash-lite",
            chat_model=FakeStructuredChatModel(handler=_safety_blocked),
        )
        res_safety = await adapter_safety.generate_structured(
            messages=[],
            schema=RagModelOutput,
            temperature=0.2,
            max_output_tokens=128,
        )
        self.assertEqual(res_safety.status, "abstained")
        self.assertEqual(res_safety.total_tokens, 10)

    async def test_langchain_rag_grounded_fabricated_and_outage_cases(self) -> None:
        settings = make_settings()
        req = make_respond_request("What are the check-in and check-out times?")
        doc_id = str(uuid.uuid4())
        ver_id = str(uuid.uuid4())
        chunk_id = str(uuid.uuid4())
        qdrant_transport, backend_transport = make_qdrant_and_backend_mocks(
            doc_id=doc_id,
            ver_id=ver_id,
            chunk_id=chunk_id,
        )

        async def _valid_rag(_messages):
            return {
                "raw": AIMessage(
                    content="{}",
                    usage_metadata={"input_tokens": 40, "output_tokens": 15, "total_tokens": 55},
                ),
                "parsed": RagModelOutput(
                    status="completed",
                    answer="Check-in is at 14:00 and check-out is at 11:00.",
                    citedIds=["C1"],
                ),
                "parsing_error": None,
            }

        resp = await generate_langchain_rag_response(
            req,
            settings,
            LangChainGeminiAdapter(
                api_key=TEST_GEMINI_KEY,
                default_model="gemini-2.5-flash-lite",
                chat_model=FakeStructuredChatModel(handler=_valid_rag),
            ),
            MockEmbeddingAdapter(dimensions=128),
            qdrant_store=QdrantVectorStore(
                base_url="http://127.0.0.1:6333",
                transport=qdrant_transport,
            ),
            backend_transport=backend_transport,
        )
        self.assertEqual(resp.status, "completed")
        self.assertTrue(resp.grounded)
        self.assertEqual(resp.prompt_version, RAG_PROMPT_VERSION)
        self.assertEqual(len(resp.citations), 1)
        self.assertEqual(str(resp.citations[0].source_id), doc_id)
        self.assertEqual(resp.usage.total_tokens, 55)

        async def _fabricated(_messages):
            return {
                "raw": AIMessage(content="{}"),
                "parsed": RagModelOutput(
                    status="completed",
                    answer="Invented answer",
                    citedIds=["C99"],
                ),
                "parsing_error": None,
            }

        resp_fab = await generate_langchain_rag_response(
            req,
            settings,
            LangChainGeminiAdapter(
                api_key=TEST_GEMINI_KEY,
                default_model="gemini-2.5-flash-lite",
                chat_model=FakeStructuredChatModel(handler=_fabricated),
            ),
            MockEmbeddingAdapter(dimensions=128),
            qdrant_store=QdrantVectorStore(
                base_url="http://127.0.0.1:6333",
                transport=qdrant_transport,
            ),
            backend_transport=backend_transport,
        )
        self.assertEqual(resp_fab.status, "abstained")
        self.assertFalse(resp_fab.grounded)
        self.assertEqual(resp_fab.citations, [])

        qdrant_503, _ = make_qdrant_and_backend_mocks(
            doc_id=doc_id,
            ver_id=ver_id,
            chunk_id=chunk_id,
            qdrant_status=503,
        )
        llm_called = False

        async def _should_not_run(_messages):
            nonlocal llm_called
            llm_called = True
            return {}

        resp_outage = await generate_langchain_rag_response(
            req,
            settings,
            LangChainGeminiAdapter(
                api_key=TEST_GEMINI_KEY,
                default_model="gemini-2.5-flash-lite",
                chat_model=FakeStructuredChatModel(handler=_should_not_run),
            ),
            MockEmbeddingAdapter(dimensions=128),
            qdrant_store=QdrantVectorStore(
                base_url="http://127.0.0.1:6333",
                transport=qdrant_503,
            ),
            backend_transport=backend_transport,
        )
        self.assertFalse(llm_called)
        self.assertEqual(resp_outage.status, "abstained")
        self.assertFalse(resp_outage.grounded)

    async def test_service_routing_direct_vs_langchain(self) -> None:
        req = make_respond_request("Check-in time?")
        req.assistant.allowed_tools = []
        fake_response = SimpleNamespace(status="completed")

        with (
            patch(
                "app.modules.respond.service.generate_rag_response",
                new=AsyncMock(return_value=fake_response),
            ) as mock_direct,
            patch(
                "app.modules.respond.service.generate_langchain_rag_response",
                new=AsyncMock(return_value=fake_response),
            ) as mock_lc,
        ):
            await generate_ai_response(
                req,
                make_settings(orchestration_mode="direct"),
                gemini_adapter=SimpleNamespace(),  # type: ignore[arg-type]
                embedding_adapter=MockEmbeddingAdapter(dimensions=128),
            )
            mock_direct.assert_awaited_once()
            mock_lc.assert_not_awaited()

            mock_direct.reset_mock()
            await generate_ai_response(
                req,
                make_settings(orchestration_mode="langchain"),
                gemini_adapter=SimpleNamespace(),  # type: ignore[arg-type]
                embedding_adapter=MockEmbeddingAdapter(dimensions=128),
            )
            mock_lc.assert_awaited_once()
            mock_direct.assert_not_awaited()

        status, grounded, _, citations = validate_rag_parsed_output(
            RagModelOutput(status="completed", answer="No cites", citedIds=[]),
            {},
            "Fallback",
        )
        self.assertEqual(status, "abstained")
        self.assertFalse(grounded)
        self.assertEqual(citations, [])
