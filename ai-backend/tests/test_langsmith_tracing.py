"""Step 10.01: redacted, correlated, nonblocking LangSmith tracing.

Export tests run the production client configuration (auto-batching, anonymizer,
envelope scrubbing) with an in-memory HTTP session instead of the network. Each
privacy test asserts that safe correlation values ARE present in the captured bytes
before asserting that sensitive values are absent, so a compressed or empty upload
cannot make a leak check pass vacuously.
"""

import json
import os
import time
import unittest
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from unittest.mock import AsyncMock, patch

import httpx
import httpx2
import requests
from langchain_core.language_models.fake_chat_models import FakeListChatModel
from langchain_core.messages import AIMessage
from langchain_core.tracers.langchain import wait_for_all_tracers
from pydantic import ValidationError

from app.core.config import Settings
from app.integrations import langsmith_tracing
from app.integrations.gemini_client import GeminiAdapter
from app.integrations.gemini_embeddings import GeminiEmbeddingAdapter, MockEmbeddingAdapter
from app.integrations.qdrant_client import QdrantVectorStore
from app.integrations.langsmith_tracing import (
    REDACTED,
    LangSmithTracer,
    RedactingLangSmithClient,
    _scrub_run_envelope,
    build_langsmith_tracer,
    redact_trace_payload,
    request_tracing,
    traced_operation,
)
from app.modules.respond.graph import run_langgraph_turn
from app.modules.respond.schemas import AiRespondRequest
from app.modules.respond.service import generate_ai_response
from app.modules.retrieval.schemas import AiRetrieveRequest
from app.modules.retrieval.service import perform_scoped_retrieval
from tests.test_application import (
    TEST_INTERNAL_SECRET,
    build_delegation_from_fixture,
    build_live_respond_payload,
    create_app,
    sign_test_token,
)
from tests.test_gemini_adapter import FakeGenAiClient, build_request
from tests.test_retrieval import FakeEmbedResponse, FakeGenaiClient
from tests.test_retrieval import make_settings as make_retrieval_settings
from tests.test_langgraph_workflow import (
    BUSINESS_ID,
    SLOT_ID,
    FakeLangChainAdapter,
    _make_request,
    _make_settings,
    _retrieve_response,
    _sample_chunk,
)

TEST_LANGSMITH_KEY = "lsv2-test-key-do-not-export-123456"
GUEST_EMAIL = "guest.leak-marker@example.com"
GUEST_PHONE = "5559876543"
CHUNK_MARKER = "Confidential pool code 4471 marker"
ANSWER_MARKER = "Answer-text-marker: check-in is at 14:00"
SYSTEM_MARKER = "System-instruction-marker"
UUID_RE_SAMPLE = "11111111-1111-1111-1111-111111111111"


class CapturingSession(requests.Session):
    """In-memory LangSmith transport that records request bodies or fails on demand."""

    def __init__(self, *, fail: bool = False) -> None:
        super().__init__()
        self.fail = fail
        self.bodies: list[bytes] = []

    def request(self, method: str, url: str, **kwargs: Any) -> requests.Response:  # type: ignore[override]
        if self.fail:
            raise requests.ConnectionError(
                f"collector unreachable while sending {GUEST_EMAIL}"
            )
        data = kwargs.get("data")
        if hasattr(data, "to_string"):
            data = data.to_string()
        if isinstance(data, str):
            data = data.encode("utf-8")
        if isinstance(data, bytes):
            self.bodies.append(data)
        response = requests.Response()
        response.status_code = 200
        response._content = b"{}"
        response.url = url
        response.headers["content-type"] = "application/json"
        return response

    @property
    def blob(self) -> bytes:
        return b"\n".join(self.bodies)


def tracing_settings(**overrides: Any) -> Settings:
    base: dict[str, Any] = {
        "_env_file": None,
        "internal_auth_secret": TEST_INTERNAL_SECRET,
        "generation_mode": "mock",
        "langsmith_tracing": True,
        "langsmith_api_key": TEST_LANGSMITH_KEY,
        "langsmith_project": "onussync-ai-test",
        "langsmith_endpoint": "http://127.0.0.1:9",
    }
    base.update(overrides)
    return Settings(**base)


@contextmanager
def capturing_tracer(session: CapturingSession) -> Iterator[LangSmithTracer]:
    """Build the production tracer but route its HTTP calls into ``session``."""
    real_client = RedactingLangSmithClient

    def factory(**kwargs: Any) -> RedactingLangSmithClient:
        return real_client(session=session, info={}, **kwargs)

    with patch.object(langsmith_tracing, "RedactingLangSmithClient", side_effect=factory):
        tracer = build_langsmith_tracer(tracing_settings())
    assert tracer is not None
    yield tracer
    tracer.client.flush()


def drain(tracer: LangSmithTracer) -> None:
    wait_for_all_tracers()
    tracer.client.flush()


class RedactionPolicyTests(unittest.TestCase):
    def test_free_text_is_redacted_and_identifiers_survive(self) -> None:
        payload = {
            "request_id": "req-langsmith-001",
            "business_id": UUID_RE_SAMPLE,
            "status": "completed",
            "decision_summary": ["intent=knowledge_qa", "retrieve=1_chunks"],
            "user_message": f"My email is {GUEST_EMAIL}",
            "answer": ANSWER_MARKER,
            "notes": "call me",
        }
        redacted = redact_trace_payload(payload)
        self.assertEqual(redacted["request_id"], "req-langsmith-001")
        self.assertEqual(redacted["business_id"], UUID_RE_SAMPLE)
        self.assertEqual(redacted["status"], "completed")
        self.assertEqual(redacted["decision_summary"], ["intent=knowledge_qa", "retrieve=1_chunks"])
        self.assertEqual(redacted["user_message"], REDACTED)
        self.assertEqual(redacted["answer"], REDACTED)
        self.assertEqual(redacted["notes"], REDACTED)

    def test_allowlisted_keys_still_reject_free_text_and_non_uuid_ids(self) -> None:
        redacted = redact_trace_payload(
            {
                "status": "Alex Smith called",
                "chunk_id": GUEST_EMAIL,
                "document_id": "not-a-uuid",
                "actor_id": UUID_RE_SAMPLE,
                "actorId": UUID_RE_SAMPLE,
            }
        )
        self.assertEqual(redacted["status"], REDACTED)
        self.assertEqual(redacted["chunk_id"], REDACTED)
        self.assertEqual(redacted["document_id"], REDACTED)
        # Pseudonymous end-user identifiers are denied even when well-formed.
        self.assertEqual(redacted["actor_id"], REDACTED)
        self.assertEqual(redacted["actorId"], REDACTED)

    def test_numbers_vectors_keys_and_errors(self) -> None:
        redacted = redact_trace_payload(
            {
                "input_tokens": 120,
                "score": 0.88,
                "grounded": True,
                "contact_phone": int(GUEST_PHONE),
                "embedding": [0.01] * 768,
                GUEST_EMAIL: "value",
                "error": f"ValueError('boom for {GUEST_EMAIL}')\n\nTraceback ...",
                "nested": {"error": "Availability lookup timed out."},
                "unknown_object": object(),
            }
        )
        self.assertEqual(redacted["input_tokens"], 120)
        self.assertEqual(redacted["score"], 0.88)
        self.assertIs(redacted["grounded"], True)
        self.assertEqual(redacted["contact_phone"], "[REDACTED_NUMBER]")
        self.assertEqual(redacted["embedding"], "[REDACTED_VECTOR:768]")
        self.assertNotIn(GUEST_EMAIL, redacted)
        self.assertEqual(redacted["error"], "ValueError")
        self.assertEqual(redacted["nested"]["error"], REDACTED)
        self.assertEqual(redacted["unknown_object"], "[REDACTED:object]")
        self.assertNotIn(GUEST_EMAIL, json.dumps(redacted))

    def test_langchain_serialized_messages_keep_structure_not_content(self) -> None:
        dumped = {
            "messages": [
                [
                    {
                        "lc": 1,
                        "type": "constructor",
                        "id": ["langchain", "schema", "messages", "HumanMessage"],
                        "kwargs": {"content": f"I am {GUEST_EMAIL}", "type": "human"},
                    }
                ]
            ]
        }
        redacted = redact_trace_payload(dumped)
        message = redacted["messages"][0][0]
        self.assertEqual(message["kwargs"]["type"], "human")
        self.assertEqual(message["kwargs"]["content"], REDACTED)

    def test_depth_and_list_limits_and_never_raises(self) -> None:
        deep: dict[str, Any] = {}
        cursor = deep
        for _ in range(30):
            cursor["child"] = {}
            cursor = cursor["child"]
        self.assertIn("[TRUNCATED]", json.dumps(redact_trace_payload(deep)))

        long_list = redact_trace_payload({"status": ["completed"] * 80})
        self.assertEqual(len(long_list["status"]), 51)
        self.assertEqual(long_list["status"][-1], "[TRUNCATED:30]")

        with patch.object(langsmith_tracing, "_redact", side_effect=RuntimeError("bug")):
            self.assertEqual(redact_trace_payload({"a": 1}), {"redaction_failed": True})

    def test_envelope_scrub_drops_runtime_and_redacts_invocation_params(self) -> None:
        scrubbed = _scrub_run_envelope(
            {
                "name": "ChatGoogleGenerativeAI",
                "serialized": {"kwargs": {"prompt": SYSTEM_MARKER}},
                "events": [{"name": "new_token", "kwargs": {"token": GUEST_EMAIL}}],
                "attachments": {"file": ("text/plain", GUEST_EMAIL.encode())},
                "tags": ["ai-backend", "seq:step:1", f"user {GUEST_EMAIL}"],
                "extra": {
                    "runtime": {"platform": "Linux-host-details"},
                    "invocation_params": {
                        "model": "gemini-2.5-flash-lite",
                        "temperature": 0.2,
                        "responses": [ANSWER_MARKER],
                    },
                    "metadata": {"request_id": "req-langsmith-001", "user": GUEST_EMAIL},
                },
            }
        )
        self.assertNotIn("serialized", scrubbed)
        self.assertNotIn("events", scrubbed)
        self.assertNotIn("attachments", scrubbed)
        self.assertNotIn("runtime", scrubbed["extra"])
        self.assertEqual(scrubbed["tags"], ["ai-backend", "seq:step:1"])
        params = scrubbed["extra"]["invocation_params"]
        self.assertEqual(params["model"], "gemini-2.5-flash-lite")
        self.assertEqual(params["temperature"], 0.2)
        self.assertEqual(params["responses"], [REDACTED])
        self.assertEqual(scrubbed["extra"]["metadata"]["request_id"], "req-langsmith-001")
        self.assertEqual(scrubbed["extra"]["metadata"]["user"], REDACTED)


class TracingConfigurationTests(unittest.TestCase):
    def test_disabled_by_default_and_key_required_when_enabled(self) -> None:
        defaults = Settings(
            _env_file=None, internal_auth_secret=TEST_INTERNAL_SECRET, generation_mode="mock"
        )
        self.assertFalse(defaults.langsmith_tracing)
        self.assertIsNone(defaults.langsmith_api_key)
        self.assertEqual(defaults.langsmith_endpoint, "https://api.smith.langchain.com")
        self.assertIsNone(build_langsmith_tracer(defaults))

        with self.assertRaises(ValidationError):
            tracing_settings(langsmith_api_key=None)
        # Empty env values are treated as unset rather than as a key.
        self.assertIsNone(
            Settings(
                _env_file=None,
                internal_auth_secret=TEST_INTERNAL_SECRET,
                generation_mode="mock",
                langsmith_api_key="",
            ).langsmith_api_key
        )

    def test_endpoint_project_and_sample_rate_validation(self) -> None:
        with self.assertRaises(ValidationError):
            tracing_settings(langsmith_endpoint="http://traces.example.com")
        with self.assertRaises(ValidationError):
            tracing_settings(langsmith_endpoint="https://user:pw@api.smith.langchain.com")
        with self.assertRaises(ValidationError):
            tracing_settings(langsmith_project="bad project/name")
        with self.assertRaises(ValidationError):
            tracing_settings(langsmith_sample_rate=1.5)
        self.assertEqual(
            tracing_settings(langsmith_endpoint="https://eu.api.smith.langchain.com/").langsmith_endpoint,
            "https://eu.api.smith.langchain.com",
        )
        self.assertEqual(tracing_settings().langsmith_endpoint, "http://127.0.0.1:9")

    def test_secret_is_not_exposed_in_settings_repr(self) -> None:
        self.assertNotIn(TEST_LANGSMITH_KEY, repr(tracing_settings()))

    def test_builder_uses_redacting_client_and_production_options(self) -> None:
        captured: dict[str, Any] = {}

        def factory(**kwargs: Any) -> Any:
            captured.update(kwargs)
            return object()

        with patch.object(langsmith_tracing, "RedactingLangSmithClient", side_effect=factory):
            tracer = build_langsmith_tracer(tracing_settings(langsmith_sample_rate=0.25))
        self.assertIsNotNone(tracer)
        assert tracer is not None
        self.assertEqual(tracer.project_name, "onussync-ai-test")
        self.assertIs(captured["anonymizer"], redact_trace_payload)
        self.assertTrue(captured["omit_traced_runtime_info"])
        self.assertEqual(captured["tracing_mode"], "langsmith")
        self.assertEqual(captured["tracing_sampling_rate"], 0.25)
        self.assertEqual(captured["api_key"], TEST_LANGSMITH_KEY)

    def test_builder_refuses_replica_endpoints_and_survives_client_failure(self) -> None:
        with patch.dict(os.environ, {"LANGSMITH_RUNS_ENDPOINTS": '{"https://x.example": "k"}'}):
            with self.assertLogs("app.integrations.langsmith_tracing", level="WARNING"):
                self.assertIsNone(build_langsmith_tracer(tracing_settings()))

        with patch.object(
            langsmith_tracing,
            "RedactingLangSmithClient",
            side_effect=RuntimeError(f"bad config {TEST_LANGSMITH_KEY}"),
        ):
            with self.assertLogs("app.integrations.langsmith_tracing", level="WARNING") as logs:
                self.assertIsNone(build_langsmith_tracer(tracing_settings()))
        self.assertNotIn(TEST_LANGSMITH_KEY, "\n".join(logs.output))

    def test_create_app_forces_ambient_env_tracing_off(self) -> None:
        real_client = RedactingLangSmithClient
        session = CapturingSession()
        with patch.dict(os.environ, {"LANGSMITH_TRACING": "true", "LANGCHAIN_TRACING_V2": "true"}):
            with patch.object(
                langsmith_tracing,
                "RedactingLangSmithClient",
                side_effect=lambda **kwargs: real_client(session=session, info={}, **kwargs),
            ):
                application = create_app(tracing_settings())
            self.assertEqual(os.environ["LANGSMITH_TRACING"], "false")
            self.assertEqual(os.environ["LANGCHAIN_TRACING_V2"], "false")
        self.assertIsInstance(application.state.langsmith_tracer, LangSmithTracer)

        disabled_app = create_app(
            Settings(_env_file=None, internal_auth_secret=TEST_INTERNAL_SECRET, generation_mode="mock")
        )
        self.assertIsNone(disabled_app.state.langsmith_tracer)


class RedactedExportTests(unittest.IsolatedAsyncioTestCase):
    async def test_internal_respond_exports_correlated_root_span_without_content(self) -> None:
        session = CapturingSession()
        with capturing_tracer(session) as tracer:
            application = create_app(tracing_settings(langsmith_tracing=False))
            application.state.langsmith_tracer = tracer
            payload = build_live_respond_payload()
            payload["conversation"]["userMessage"] = f"Please email me at {GUEST_EMAIL}"
            token = sign_test_token(scope="ai:respond", delegation=build_delegation_from_fixture())
            transport = httpx.ASGITransport(app=application)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                response = await client.post(
                    "/api/v1/internal/respond",
                    json=payload,
                    headers={"Authorization": f"Bearer {token}", "X-Request-Id": payload["requestId"]},
                )
            drain(tracer)

        self.assertEqual(response.status_code, 200)
        blob = session.blob
        self.assertIn(b'"ai.respond"', blob)
        self.assertIn(payload["requestId"].encode(), blob)
        self.assertIn(payload["scope"]["businessId"].encode(), blob)
        self.assertIn(payload["scope"]["conversationId"].encode(), blob)
        self.assertIn(b'"history_message_count"', blob)
        self.assertNotIn(GUEST_EMAIL.encode(), blob)
        self.assertNotIn(b"Mock AI response", blob)
        self.assertNotIn(payload["scope"]["actorId"].encode(), blob)
        self.assertNotIn(TEST_LANGSMITH_KEY.encode(), blob)
        self.assertNotIn(TEST_INTERNAL_SECRET.encode(), blob)

    async def test_langgraph_tool_turn_traces_graph_retrieval_and_tool_without_pii(self) -> None:
        settings = _make_settings()
        request = _make_request(
            user_message=f"Book me a slot. My email is {GUEST_EMAIL}, phone {GUEST_PHONE}.",
            allowed_tools=["lookup_availability", "request_appointment_booking"],
        )
        chunk = _sample_chunk().model_copy(update={"chunk_text": CHUNK_MARKER})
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
                                    "customer_name": "Alex Leakmarker",
                                    "customer_email": GUEST_EMAIL,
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
                    AIMessage(content=ANSWER_MARKER),
                    "completed",
                    "gemini-2.5-flash-lite",
                    120,
                    20,
                    140,
                ),
            ]
        )

        def backend_handler(_request: httpx2.Request) -> httpx2.Response:
            return httpx2.Response(
                200,
                json={"slots": [{"id": str(SLOT_ID), "resourceName": "Room", "startsAt": "2026-12-01T10:00:00Z"}]},
            )

        session = CapturingSession()
        with capturing_tracer(session) as tracer:
            with patch(
                "app.modules.retrieval.langchain_retriever.perform_scoped_retrieval",
                new=AsyncMock(return_value=_retrieve_response([chunk])),
            ):
                with request_tracing(
                    tracer,
                    metadata={"request_id": request.request_id, "business_id": str(BUSINESS_ID)},
                ):
                    result = await run_langgraph_turn(
                        request,
                        settings,
                        adapter,
                        embedding_adapter=MockEmbeddingAdapter(dimensions=768),
                        backend_transport=httpx2.MockTransport(backend_handler),
                    )
            drain(tracer)

        # Tracing must not change the business result.
        self.assertEqual(result.status, "completed")
        self.assertEqual(result.tool_proposals[0].tool_name, "request_appointment_booking")
        self.assertIn(GUEST_EMAIL, result.tool_proposals[0].arguments_json)

        blob = session.blob
        for expected in (
            b"LangGraph",
            b"tool.lookup_availability",
            b'"slot_count"',
            b"intent=",
            request.request_id.encode(),
            str(BUSINESS_ID).encode(),
        ):
            self.assertIn(expected, blob)
        for leaked in (
            GUEST_EMAIL,
            GUEST_PHONE,
            "Alex Leakmarker",
            CHUNK_MARKER,
            ANSWER_MARKER,
            "Help guests accurately.",
            "Silver Palm Assistant",
        ):
            self.assertNotIn(leaked.encode(), blob)

    async def test_direct_gemini_span_exports_usage_not_prompt(self) -> None:
        async def succeed(**_kwargs: Any) -> Any:
            from types import SimpleNamespace

            from google.genai import types

            return SimpleNamespace(
                text=ANSWER_MARKER,
                prompt_feedback=None,
                candidates=[
                    SimpleNamespace(
                        finish_reason=types.FinishReason.STOP,
                        content=SimpleNamespace(parts=[SimpleNamespace(text=ANSWER_MARKER)]),
                    )
                ],
                usage_metadata=SimpleNamespace(
                    prompt_token_count=42, candidates_token_count=11, total_token_count=53
                ),
            )

        adapter = GeminiAdapter(
            api_key="AIzaSy-test-secret-do-not-leak-123456",
            default_model="gemini-2.5-flash-lite",
            client=FakeGenAiClient(succeed),
        )
        request: AiRespondRequest = build_request()
        settings = Settings(
            _env_file=None,
            internal_auth_secret=TEST_INTERNAL_SECRET,
            generation_mode="gemini",
            gemini_api_key="AIzaSy-test-secret-do-not-leak-123456",
        )
        session = CapturingSession()
        with capturing_tracer(session) as tracer:
            with request_tracing(tracer, metadata={"request_id": request.request_id}):
                response = await generate_ai_response(request, settings, adapter)
            drain(tracer)

        self.assertEqual(response.answer, ANSWER_MARKER)
        blob = session.blob
        self.assertIn(b"gemini.generate", blob)
        self.assertIn(b'"input_tokens":42', blob)
        self.assertIn(request.request_id.encode(), blob)
        self.assertNotIn(ANSWER_MARKER.encode(), blob)
        self.assertNotIn(request.assistant.system_instructions.encode(), blob)
        self.assertNotIn(request.conversation.user_message.encode(), blob)
        self.assertNotIn(b"AIzaSy-test-secret", blob)

    async def test_retrieval_and_embedding_spans_export_counts_not_query_text_or_vectors(
        self,
    ) -> None:
        business_id = uuid.uuid4()
        chunk_id = uuid.uuid4()
        document_id = uuid.uuid4()
        version_id = uuid.uuid4()
        settings = make_retrieval_settings()
        request = AiRetrieveRequest(
            requestId="req-retrieve-trace",
            businessId=business_id,
            allowedKnowledgeScopes=["public"],
            query=f"check in time for {GUEST_EMAIL}",
            topK=5,
            scoreThreshold=0.1,
            deadlineAtMs=int(time.time() * 1000) + 5000,
        )

        async def embed(**_kwargs: Any) -> FakeEmbedResponse:
            return FakeEmbedResponse([[0.123456] * 128])

        def qdrant_handler(request_: httpx2.Request) -> httpx2.Response:
            if request_.method == "GET":
                return httpx2.Response(
                    200,
                    json={"result": {"config": {"params": {"vectors": {"size": 128, "distance": "Cosine"}}}}},
                )
            return httpx2.Response(
                200,
                json={
                    "result": [
                        {
                            "id": "pt-1",
                            "score": 0.91,
                            "payload": {
                                "business_id": str(business_id),
                                "document_id": str(document_id),
                                "document_version_id": str(version_id),
                                "chunk_id": str(chunk_id),
                            },
                        }
                    ]
                },
            )

        def backend_handler(_request: httpx2.Request) -> httpx2.Response:
            citation = {
                "documentId": str(document_id),
                "documentVersionId": str(version_id),
                "chunkId": str(chunk_id),
                "title": "hotel",
                "sourceFilename": "hotel.txt",
                "versionNumber": 1,
                "headingPath": [],
            }
            return httpx2.Response(
                200,
                json={
                    "results": [
                        {
                            **citation,
                            "chunkIndex": 0,
                            "score": 0.91,
                            "chunkText": CHUNK_MARKER,
                            "sourceType": "txt",
                            "mimeType": "text/plain",
                            "visibility": "public",
                            "locationId": None,
                            "chunkVersion": "chunk-v1",
                            "charStart": 0,
                            "charEnd": 30,
                            "citation": citation,
                        }
                    ]
                },
            )

        embedding_adapter = GeminiEmbeddingAdapter(
            api_key="AIzaSy-test-embedding-key-123456",
            dimensions=128,
            client=FakeGenaiClient(embed),
        )
        session = CapturingSession()
        with capturing_tracer(session) as tracer:
            with request_tracing(tracer, metadata={"request_id": request.request_id}):
                result = await perform_scoped_retrieval(
                    request,
                    settings,
                    embedding_adapter=embedding_adapter,
                    qdrant_store=QdrantVectorStore(
                        base_url=settings.qdrant_url,
                        transport=httpx2.MockTransport(qdrant_handler),
                    ),
                    backend_transport=httpx2.MockTransport(backend_handler),
                )
            drain(tracer)

        self.assertEqual(result.results[0].chunk_text, CHUNK_MARKER)
        blob = session.blob
        for expected in (
            b"retrieval.scoped_search",
            b"gemini.embed_query",
            b'"dimensions":128',
            b'"validated_count":1',
            str(chunk_id).encode(),
            str(business_id).encode(),
        ):
            self.assertIn(expected, blob)
        self.assertNotIn(GUEST_EMAIL.encode(), blob)
        self.assertNotIn(CHUNK_MARKER.encode(), blob)
        self.assertNotIn(b"0.123456", blob)

    async def test_langchain_invocation_params_and_errors_are_redacted(self) -> None:
        @traced_operation(
            name="test.failing_turn",
            run_type="chain",
            summarize_inputs=lambda _inputs: {"request_id": "req-langsmith-err"},
            summarize_outputs=lambda _output: {},
        )
        async def failing_turn() -> None:
            # FakeListChatModel puts its responses into invocation_params, the field
            # the SDK anonymizer does not cover.
            await FakeListChatModel(responses=[ANSWER_MARKER]).ainvoke(f"hi {GUEST_EMAIL}")
            raise ValueError(f"failure mentioning {GUEST_EMAIL}")

        session = CapturingSession()
        with capturing_tracer(session) as tracer:
            with request_tracing(tracer, metadata={"request_id": "req-langsmith-err"}):
                with self.assertRaises(ValueError):
                    await failing_turn()
            drain(tracer)

        blob = session.blob
        self.assertIn(b"req-langsmith-err", blob)
        # Multipart uploads send the error as its own JSON part: only the class name.
        self.assertIn(b'.error"\r\nContent-Type: application/json\r\nContent-Length: 12\r\n\r\n"ValueError"', blob)
        self.assertNotIn(GUEST_EMAIL.encode(), blob)
        self.assertNotIn(ANSWER_MARKER.encode(), blob)
        self.assertNotIn(b"platform", blob)


class NonBlockingTelemetryTests(unittest.IsolatedAsyncioTestCase):
    async def test_export_outage_does_not_change_response_and_logs_type_only(self) -> None:
        request = build_request()
        settings = Settings(
            _env_file=None, internal_auth_secret=TEST_INTERNAL_SECRET, generation_mode="mock"
        )
        baseline = await generate_ai_response(request, settings)

        session = CapturingSession(fail=True)
        with self.assertLogs("app.integrations.langsmith_tracing", level="WARNING") as logs:
            with capturing_tracer(session) as tracer:
                with request_tracing(tracer, metadata={"request_id": request.request_id}):
                    started = time.monotonic()
                    traced = await generate_ai_response(request, settings)
                    elapsed_s = time.monotonic() - started
                drain(tracer)

        self.assertEqual(traced.answer, baseline.answer)
        self.assertEqual(traced.status, baseline.status)
        # Export runs on the background queue, so an outage adds no request latency.
        self.assertLess(elapsed_s, 1.0)
        joined = "\n".join(logs.output)
        self.assertIn("LangSmith trace export failed", joined)
        self.assertNotIn(GUEST_EMAIL, joined)

    async def test_scrub_failure_drops_run_instead_of_sending_it(self) -> None:
        request = build_request()
        settings = Settings(
            _env_file=None, internal_auth_secret=TEST_INTERNAL_SECRET, generation_mode="mock"
        )
        session = CapturingSession()
        with capturing_tracer(session) as tracer:
            with patch.object(langsmith_tracing, "_scrub_run_envelope", side_effect=RuntimeError("bug")):
                with self.assertLogs("app.integrations.langsmith_tracing", level="WARNING"):
                    with request_tracing(tracer, metadata={"request_id": request.request_id}):
                        response = await generate_ai_response(request, settings)
                    drain(tracer)

        self.assertEqual(response.status, "completed")
        self.assertEqual(session.bodies, [])

    async def test_disabled_tracer_ignores_ambient_env_and_skips_summaries(self) -> None:
        calls = {"count": 0}

        def count_inputs(_inputs: dict[str, Any]) -> dict[str, Any]:
            calls["count"] += 1
            return {}

        @traced_operation(
            name="test.disabled",
            run_type="chain",
            summarize_inputs=count_inputs,
            summarize_outputs=lambda _output: {},
        )
        async def operation() -> str:
            return "ok"

        with patch.dict(os.environ, {"LANGSMITH_TRACING": "true", "LANGCHAIN_TRACING_V2": "true"}):
            langsmith_tracing.langsmith_utils.get_env_var.cache_clear()
            try:
                with request_tracing(None, metadata={}):
                    self.assertEqual(await operation(), "ok")
            finally:
                langsmith_tracing.langsmith_utils.get_env_var.cache_clear()
        self.assertEqual(calls["count"], 0)


if __name__ == "__main__":
    unittest.main()
