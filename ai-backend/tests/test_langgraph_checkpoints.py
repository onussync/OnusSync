"""Unit and live PostgreSQL integration tests for Step 08.02 checkpointing, memory, and grounding."""

import json
import os
import time
import unittest
from typing import Any
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import psycopg
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage

from app.core.config import Settings
from app.core.internal_auth import sign_worker_service_token
from app.integrations.gemini_embeddings import MockEmbeddingAdapter
from app.integrations.langchain_gemini import LangChainGeminiAdapter
from app.integrations.langgraph_checkpointer import (
    LangGraphCheckpointerManager,
    build_checkpoint_conninfo,
    build_thread_id,
)
from app.main import create_app
from app.modules.respond.graph import (
    build_bounded_deduped_history,
    run_langgraph_turn,
)
from app.modules.respond.schemas import (
    AiConversationMessageItem,
    AiRespondRequest,
)
from app.modules.retrieval.schemas import AiRetrieveResponse, ValidatedRetrievalResult

BUSINESS_A = UUID("11111111-1111-1111-1111-111111111111")
BUSINESS_B = UUID("99999999-9999-9999-9999-999999999999")
LOCATION_ID = UUID("22222222-2222-2222-2222-222222222222")
ASSISTANT_ID = UUID("33333333-3333-3333-3333-333333333333")
VERSION_ID = UUID("44444444-4444-4444-4444-444444444444")
ACTOR_ID = UUID("66666666-6666-6666-6666-666666666666")


def _get_live_pg_url() -> str | None:
    url = os.environ.get("TEST_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if url:
        return url
    env_path = os.path.join(os.path.dirname(__file__), "../../backend/.env")
    if os.path.exists(env_path):
        for line in open(env_path, encoding="utf-8"):
            line = line.strip()
            if line.startswith("DATABASE_URL="):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    return None


def _make_settings(**overrides: Any) -> Settings:
    base: dict[str, Any] = {
        "internal_auth_secret": "test-internal-auth-secret-32-chars-minimum",
        "generation_mode": "gemini",
        "gemini_api_key": "test-gemini-api-key-value",
        "orchestration_mode": "langgraph",
        "langsmith_tracing": False,
        "rag_enabled": True,
        "graph_max_steps": 12,
        "graph_max_tool_calls": 5,
        "memory_max_history_chars": 8000,
        "memory_max_history_tokens": 2000,
    }
    base.update(overrides)
    return Settings(**base)


def _make_request(
    *,
    business_id: UUID = BUSINESS_A,
    conversation_id: UUID | None = None,
    user_message: str = "What are check-in hours?",
    history: list[dict[str, Any]] | None = None,
    allowed_tools: list[str] | None = None,
    system_instructions: str = "SECRET_SYSTEM_PROMPT_DO_NOT_CHECKPOINT",
) -> AiRespondRequest:
    return AiRespondRequest(
        contractVersion="1.0",
        requestId=f"req-{uuid4().hex[:12]}",
        deadlineAtMs=int(time.time() * 1000) + 15_000,
        scope={
            "businessId": str(business_id),
            "locationId": str(LOCATION_ID),
            "assistantId": str(ASSISTANT_ID),
            "assistantVersionId": str(VERSION_ID),
            "conversationId": str(conversation_id or uuid4()),
            "channel": "playground",
            "actorType": "staff",
            "actorId": str(ACTOR_ID),
        },
        assistant={
            "displayName": "Silver Palm Assistant",
            "systemInstructions": system_instructions,
            "fallbackMessage": "I cannot verify that right now.",
            "language": "en",
            "tone": "professional",
            "modelSettings": {
                "temperature": 0.2,
                "maxOutputTokens": 512,
                "maxContextMessages": 6,
            },
            "allowedTools": allowed_tools or [],
            "allowedKnowledgeScopes": ["public"],
            "knowledgeLocationScope": "business_wide",
            "knowledgeLocationIds": [],
        },
        conversation={
            "messages": history or [],
            "userMessage": user_message,
        },
    )


def _sample_chunk() -> ValidatedRetrievalResult:
    return ValidatedRetrievalResult(
        documentId="doc-1",
        documentVersionId="ver-1",
        chunkId="chunk-1",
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
        chunkText="RAW_RETRIEVED_CHUNK_TEXT_DO_NOT_CHECKPOINT Check-in is at 14:00.",
        score=0.91,
        citation={
            "documentId": "doc-1",
            "documentVersionId": "ver-1",
            "chunkId": "chunk-1",
            "title": "Hotel Policy",
            "sourceFilename": "hotel.txt",
            "versionNumber": 1,
            "headingPath": ["Check-in"],
        },
    )


class FakeToolAdapter(LangChainGeminiAdapter):
    def __init__(self, turns: list[tuple[AIMessage | None, str, str, int, int, int]]) -> None:
        super().__init__(api_key="test-key", default_model="gemini-2.5-flash-lite")
        self._turns = list(turns)

    async def generate_with_tools(self, **_kwargs: Any) -> tuple[AIMessage | None, str, str, int, int, int]:
        return self._turns.pop(0)


class CheckpointUnitTests(unittest.TestCase):
    def test_checkpoint_config_validation_and_opt_in_default(self) -> None:
        s = _make_settings()
        self.assertFalse(s.checkpoint_enabled)
        self.assertEqual(s.checkpoint_schema, "langgraph_checkpoints")

        with self.assertRaises(ValueError):
            _make_settings(checkpoint_enabled=True, checkpoint_database_url=None)
        with self.assertRaises(ValueError):
            _make_settings(checkpoint_database_url="http://not-postgres")
        with self.assertRaises(ValueError):
            _make_settings(checkpoint_schema="bad-schema;drop")
        with self.assertRaises(ValueError):
            _make_settings(checkpoint_pool_min_size=5, checkpoint_pool_max_size=2)

    def test_thread_id_and_conninfo_isolation(self) -> None:
        c1 = uuid4()
        t_a = build_thread_id(BUSINESS_A, c1)
        t_b = build_thread_id(BUSINESS_B, c1)
        self.assertNotEqual(t_a, t_b)
        self.assertEqual(t_a, f"tenant:{BUSINESS_A}:conv:{c1}")

        conninfo = build_checkpoint_conninfo(
            "postgresql://user:pass@127.0.0.1:5433/onussync",
            "langgraph_checkpoints",
        )
        self.assertIn("search_path%3Dlanggraph_checkpoints", conninfo)

    def test_bounded_deduped_history_respects_sequence_chars_and_tokens(self) -> None:
        prior = [
            {"role": "user", "content": "old-1", "sequence_number": 1},
            {"role": "assistant", "content": "old-2", "sequence_number": 2},
        ]
        incoming = [
            AiConversationMessageItem(role="assistant", content="authoritative-2", sequenceNumber=2),
            AiConversationMessageItem(role="user", content="recent-3-aaaa", sequenceNumber=3),
            AiConversationMessageItem(role="assistant", content="recent-4-bbbb", sequenceNumber=4),
        ]
        selected, last_seq = build_bounded_deduped_history(
            prior,
            incoming,
            max_messages=3,
            max_chars=30,
            max_tokens=20,
        )
        self.assertEqual(last_seq, 4)
        self.assertEqual([m["sequence_number"] for m in selected], [3, 4])
        self.assertEqual(selected[0]["content"], "recent-3-aaaa")

        # Authoritative overwrite check when budget fits
        selected_all, _ = build_bounded_deduped_history(
            prior,
            incoming,
            max_messages=10,
            max_chars=1000,
            max_tokens=500,
        )
        self.assertEqual(len(selected_all), 4)
        self.assertEqual(selected_all[1]["content"], "authoritative-2")

    def test_enabled_checkpointer_startup_failure_does_not_downgrade(self) -> None:
        bad_settings = _make_settings(
            generation_mode="mock",
            checkpoint_enabled=True,
            checkpoint_database_url="postgresql://invalid:invalid@127.0.0.1:1/nonexistent",
            checkpoint_connect_timeout_ms=500,
        )
        app = create_app(bad_settings)
        with self.assertRaises(Exception):
            with TestClient(app):
                pass


class GroundingRegressionTests(unittest.IsolatedAsyncioTestCase):
    async def test_uncited_knowledge_answer_in_tool_mode_abstains(self) -> None:
        settings = _make_settings()
        req = _make_request(
            user_message="What is the check-in policy?",
            allowed_tools=["lookup_availability"],
        )
        adapter = FakeToolAdapter(
            [
                (
                    AIMessage(content="The moon is made of cheese."),
                    "completed",
                    "gemini-2.5-flash-lite",
                    50,
                    10,
                    60,
                )
            ]
        )
        with patch(
            "app.modules.retrieval.langchain_retriever.perform_scoped_retrieval",
            new=AsyncMock(
                return_value=AiRetrieveResponse(
                    requestId=req.request_id,
                    embeddingModel="gemini-embedding-001",
                    embeddingModelVersion="embed-v1",
                    embeddingDimensions=768,
                    qdrantCollection="onussync_chunks__embed-v1__d768",
                    candidateCount=1,
                    results=[_sample_chunk()],
                )
            ),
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

    async def test_fabricated_citation_in_tool_mode_abstains(self) -> None:
        settings = _make_settings()
        req = _make_request(
            user_message="What is the check-in policy?",
            allowed_tools=["lookup_availability"],
        )
        adapter = FakeToolAdapter(
            [
                (
                    AIMessage(content="Check-in is at 14:00 [C99]."),
                    "completed",
                    "gemini-2.5-flash-lite",
                    50,
                    10,
                    60,
                )
            ]
        )
        with patch(
            "app.modules.retrieval.langchain_retriever.perform_scoped_retrieval",
            new=AsyncMock(
                return_value=AiRetrieveResponse(
                    requestId=req.request_id,
                    embeddingModel="gemini-embedding-001",
                    embeddingModelVersion="embed-v1",
                    embeddingDimensions=768,
                    qdrantCollection="onussync_chunks__embed-v1__d768",
                    candidateCount=1,
                    results=[_sample_chunk()],
                )
            ),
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

    async def test_valid_citation_in_tool_mode_succeeds_and_filters_citations(self) -> None:
        settings = _make_settings()
        req = _make_request(
            user_message="What is the check-in policy?",
            allowed_tools=["lookup_availability"],
        )
        adapter = FakeToolAdapter(
            [
                (
                    AIMessage(content="Check-in is at 14:00 [C1]."),
                    "completed",
                    "gemini-2.5-flash-lite",
                    50,
                    10,
                    60,
                )
            ]
        )
        with patch(
            "app.modules.retrieval.langchain_retriever.perform_scoped_retrieval",
            new=AsyncMock(
                return_value=AiRetrieveResponse(
                    requestId=req.request_id,
                    embeddingModel="gemini-embedding-001",
                    embeddingModelVersion="embed-v1",
                    embeddingDimensions=768,
                    qdrantCollection="onussync_chunks__embed-v1__d768",
                    candidateCount=1,
                    results=[_sample_chunk()],
                )
            ),
        ):
            res = await run_langgraph_turn(
                req,
                settings,
                adapter,
                embedding_adapter=MockEmbeddingAdapter(dimensions=768),
            )

        self.assertEqual(res.status, "completed")
        self.assertTrue(res.grounded)
        self.assertEqual(len(res.citations), 1)
        self.assertEqual(res.citations[0].chunk_id, "chunk-1")

    async def test_availability_success_does_not_ground_uncited_knowledge_qa(self) -> None:
        settings = _make_settings()
        req = _make_request(
            user_message="What is the check-in policy?",
            allowed_tools=["lookup_availability"],
        )
        adapter = FakeToolAdapter(
            [
                (
                    AIMessage(
                        content="",
                        tool_calls=[{"id": "tc-1", "name": "lookup_availability", "args": {"limit": 1}}],
                    ),
                    "completed",
                    "gemini-2.5-flash-lite",
                    40,
                    10,
                    50,
                ),
                (
                    AIMessage(content="Free breakfast is included for everyone."),
                    "completed",
                    "gemini-2.5-flash-lite",
                    50,
                    10,
                    60,
                ),
            ]
        )

        def backend_handler(_request: Any) -> Any:
            import httpx2

            return httpx2.Response(200, json={"slots": [{"id": str(uuid4())}]})

        import httpx2

        with patch(
            "app.modules.retrieval.langchain_retriever.perform_scoped_retrieval",
            new=AsyncMock(
                return_value=AiRetrieveResponse(
                    requestId=req.request_id,
                    embeddingModel="gemini-embedding-001",
                    embeddingModelVersion="embed-v1",
                    embeddingDimensions=768,
                    qdrantCollection="onussync_chunks__embed-v1__d768",
                    candidateCount=1,
                    results=[_sample_chunk()],
                )
            ),
        ):
            res = await run_langgraph_turn(
                req,
                settings,
                adapter,
                embedding_adapter=MockEmbeddingAdapter(dimensions=768),
                backend_transport=httpx2.MockTransport(backend_handler),
            )

        self.assertEqual(res.status, "abstained")
        self.assertFalse(res.grounded)
        self.assertEqual(res.citations, [])


class LivePostgresCheckpointTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.db_url = _get_live_pg_url()
        if not self.db_url:
            self.skipTest("No DATABASE_URL / TEST_DATABASE_URL configured for live checkpoint test.")
        self.settings = _make_settings(
            checkpoint_enabled=True,
            checkpoint_database_url=self.db_url,
            rag_enabled=False,
        )
        self.created_threads: list[tuple[UUID, UUID]] = []

    async def asyncTearDown(self) -> None:
        if not self.db_url or not self.created_threads:
            return
        mgr = LangGraphCheckpointerManager(database_url=self.db_url)
        await mgr.initialize()
        try:
            for bid, cid in self.created_threads:
                await mgr.delete_thread(bid, cid)
        finally:
            await mgr.close()

    async def test_persistence_restart_recovery_stale_proposal_reset_and_privacy(self) -> None:
        conv_id = uuid4()
        self.created_threads.append((BUSINESS_A, conv_id))
        thread_id = build_thread_id(BUSINESS_A, conv_id)

        # Turn 1: emits a lead proposal
        mgr1 = LangGraphCheckpointerManager(database_url=self.db_url)  # type: ignore[arg-type]
        await mgr1.initialize()
        try:
            req1 = _make_request(
                business_id=BUSINESS_A,
                conversation_id=conv_id,
                user_message="Please capture my lead.",
                history=[
                    {"role": "user", "content": "Hi", "sequenceNumber": 1},
                    {"role": "assistant", "content": "Hello!", "sequenceNumber": 2},
                ],
                allowed_tools=["request_lead_capture"],
            )
            adapter1 = FakeToolAdapter(
                [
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
                    (
                        AIMessage(content="Lead proposal recorded."),
                        "completed",
                        "gemini-2.5-flash-lite",
                        45,
                        10,
                        55,
                    ),
                ]
            )
            res1 = await run_langgraph_turn(
                req1, self.settings, adapter1, checkpointer=mgr1.saver
            )
            self.assertEqual(res1.status, "completed")
            self.assertEqual(len(res1.tool_proposals), 1)
        finally:
            await mgr1.close()

        # Simulate application restart with a fresh manager
        mgr2 = LangGraphCheckpointerManager(database_url=self.db_url)  # type: ignore[arg-type]
        await mgr2.initialize()
        try:
            req2 = _make_request(
                business_id=BUSINESS_A,
                conversation_id=conv_id,
                user_message="Thanks!",
                history=[
                    {"role": "user", "content": "Hi", "sequenceNumber": 1},
                    {"role": "assistant", "content": "Hello!", "sequenceNumber": 2},
                    {"role": "user", "content": "Please capture my lead.", "sequenceNumber": 3},
                ],
                allowed_tools=["request_lead_capture"],
            )
            adapter2 = FakeToolAdapter(
                [
                    (
                        AIMessage(content="You are welcome!"),
                        "completed",
                        "gemini-2.5-flash-lite",
                        30,
                        10,
                        40,
                    )
                ]
            )
            res2 = await run_langgraph_turn(
                req2, self.settings, adapter2, checkpointer=mgr2.saver
            )
            self.assertEqual(res2.status, "completed")
            # Stale proposal from Turn 1 must NOT be re-emitted in Turn 2
            self.assertEqual(res2.tool_proposals, [])

            # Inspect persisted checkpoint state, blobs, and writes
            cp = await mgr2.saver.aget_tuple(
                {"configurable": {"thread_id": thread_id}}
            )
            self.assertIsNotNone(cp)
            assert cp is not None
            channel_vals = cp.checkpoint["channel_values"]
            self.assertEqual(channel_vals["last_processed_sequence"], 3)
            self.assertEqual(len(channel_vals["memory_turns"]), 3)
            self.assertNotIn("assistant", channel_vals)
            self.assertNotIn("scope", channel_vals)
            self.assertEqual(channel_vals["messages"], [])
            self.assertNotIn("context_block", channel_vals)
            serialized_cp = json.dumps(cp.checkpoint, default=str)
            self.assertNotIn("SECRET_SYSTEM_PROMPT_DO_NOT_CHECKPOINT", serialized_cp)
            self.assertNotIn("RAW_RETRIEVED_CHUNK_TEXT_DO_NOT_CHECKPOINT", serialized_cp)

            # Inspect raw PostgreSQL checkpoint_blobs and checkpoint_writes for this thread
            async with await psycopg.AsyncConnection.connect(self.db_url) as raw_conn:
                async with raw_conn.cursor() as raw_cur:
                    await raw_cur.execute(
                        "SELECT blob FROM langgraph_checkpoints.checkpoint_blobs WHERE thread_id = %s",
                        (thread_id,),
                    )
                    blobs = await raw_cur.fetchall()
                    for (blob_bytes,) in blobs:
                        if blob_bytes:
                            decoded = bytes(blob_bytes).decode("utf-8", errors="ignore")
                            self.assertNotIn("SECRET_SYSTEM_PROMPT_DO_NOT_CHECKPOINT", decoded)
                            self.assertNotIn("RAW_RETRIEVED_CHUNK_TEXT_DO_NOT_CHECKPOINT", decoded)

                    await raw_cur.execute(
                        "SELECT blob FROM langgraph_checkpoints.checkpoint_writes WHERE thread_id = %s",
                        (thread_id,),
                    )
                    writes = await raw_cur.fetchall()
                    for (write_bytes,) in writes:
                        if write_bytes:
                            decoded = bytes(write_bytes).decode("utf-8", errors="ignore")
                            self.assertNotIn("SECRET_SYSTEM_PROMPT_DO_NOT_CHECKPOINT", decoded)
                            self.assertNotIn("RAW_RETRIEVED_CHUNK_TEXT_DO_NOT_CHECKPOINT", decoded)

            # Tenant isolation: BUSINESS_B with same conv_id sees nothing
            other_cp = await mgr2.saver.aget_tuple(
                {
                    "configurable": {
                        "thread_id": build_thread_id(BUSINESS_B, conv_id),
                    }
                }
            )
            self.assertIsNone(other_cp)
        finally:
            await mgr2.close()

        # Verify least-privilege role can read checkpoint schema but cannot access public business tables
        async with await psycopg.AsyncConnection.connect(self.db_url) as conn:
            async with conn.cursor() as cur:
                await cur.execute("BEGIN")
                await cur.execute("SET LOCAL ROLE onussync_ai_checkpoint")
                await cur.execute(
                    "SELECT count(*) FROM langgraph_checkpoints.checkpoints WHERE thread_id = %s",
                    (thread_id,),
                )
                row = await cur.fetchone()
                self.assertGreaterEqual(row[0], 1)
                with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                    await cur.execute("SELECT id FROM public.businesses LIMIT 1")
                await cur.execute("ROLLBACK")
                await cur.execute("BEGIN")
                await cur.execute("SET LOCAL ROLE onussync_ai_checkpoint")
                with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                    await cur.execute("SELECT id FROM public.conversations LIMIT 1")
                await cur.execute("ROLLBACK")

    async def test_internal_delete_endpoint_requires_scope_and_is_idempotent(self) -> None:
        conv_id = uuid4()
        self.created_threads.append((BUSINESS_A, conv_id))
        mgr = LangGraphCheckpointerManager(database_url=self.db_url)  # type: ignore[arg-type]
        await mgr.initialize()
        await mgr.close()

        def _mint_backend_to_ai_token(settings: Settings, scope: str) -> str:
            import base64
            import hashlib
            import hmac

            now = int(time.time())
            header = base64.urlsafe_b64encode(b'{"alg":"HS256","typ":"JWT"}').rstrip(b"=").decode()
            payload_bytes = json.dumps(
                {
                    "iss": settings.internal_auth_issuer,
                    "aud": settings.internal_auth_audience,
                    "sub": "service:backend",
                    "iat": now,
                    "exp": now + 60,
                    "jti": uuid4().hex,
                    "scope": scope,
                }
            ).encode()
            payload = base64.urlsafe_b64encode(payload_bytes).rstrip(b"=").decode()
            signing = f"{header}.{payload}".encode("ascii")
            sig = base64.urlsafe_b64encode(
                hmac.new(
                    settings.internal_auth_secret.get_secret_value().encode("utf-8"),
                    signing,
                    hashlib.sha256,
                ).digest()
            ).rstrip(b"=").decode()
            return f"{header}.{payload}.{sig}"


        app = create_app(self.settings)
        with TestClient(app) as client:
            bad_tok = _mint_backend_to_ai_token(self.settings, "ai:respond")
            r_forbidden = client.delete(
                f"/api/v1/internal/checkpoints/threads/{BUSINESS_A}/{conv_id}",
                headers={"Authorization": f"Bearer {bad_tok}"},
            )
            self.assertEqual(r_forbidden.status_code, 403)

            good_tok = _mint_backend_to_ai_token(self.settings, "ai:checkpoints:delete")
            r1 = client.delete(
                f"/api/v1/internal/checkpoints/threads/{BUSINESS_A}/{conv_id}",
                headers={"Authorization": f"Bearer {good_tok}"},
            )
            self.assertEqual(r1.status_code, 200)
            self.assertTrue(r1.json()["deleted"])

            # Idempotent second call
            r2 = client.delete(
                f"/api/v1/internal/checkpoints/threads/{BUSINESS_A}/{conv_id}",
                headers={"Authorization": f"Bearer {good_tok}"},
            )
            self.assertEqual(r2.status_code, 200)

