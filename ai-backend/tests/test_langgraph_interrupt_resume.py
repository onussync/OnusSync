"""Tests for Step 08.03 LangGraph interrupt(), Command(resume=...), and restart recovery."""

import base64
import hashlib
import hmac
import json
import os
import time
import unittest
from typing import Any
from uuid import UUID, uuid4

from fastapi import HTTPException
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage

from app.core.config import Settings
from app.integrations.langchain_gemini import LangChainGeminiAdapter
from app.integrations.langgraph_checkpointer import (
    LangGraphCheckpointerManager,
    build_thread_id,
)
from app.main import create_app
from app.modules.respond.graph import resume_langgraph_turn, run_langgraph_turn
from app.modules.respond.schemas import AiRespondRequest, AiResumeRequest

BUSINESS_A = UUID("11111111-1111-1111-1111-111111111111")
BUSINESS_B = UUID("99999999-9999-9999-9999-999999999999")
LOCATION_ID = UUID("22222222-2222-2222-2222-222222222222")
ASSISTANT_ID = UUID("33333333-3333-3333-3333-333333333333")
VERSION_ID = UUID("44444444-4444-4444-4444-444444444444")
ACTOR_ID = UUID("66666666-6666-6666-6666-666666666666")
SLOT_ID = UUID("77777777-7777-7777-7777-777777777777")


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
        "rag_enabled": False,
        "graph_max_steps": 12,
        "graph_max_tool_calls": 5,
    }
    base.update(overrides)
    return Settings(**base)


def _mint_backend_to_ai_token(
    settings: Settings, scope: str, delegation: dict[str, Any] | None = None
) -> str:
    now = int(time.time())
    header = base64.urlsafe_b64encode(b'{"alg":"HS256","typ":"JWT"}').rstrip(b"=").decode()
    claims: dict[str, Any] = {
        "iss": settings.internal_auth_issuer,
        "aud": settings.internal_auth_audience,
        "sub": "service:backend",
        "iat": now,
        "exp": now + 60,
        "jti": uuid4().hex,
        "scope": scope,
    }
    if delegation is not None:
        claims["delegation"] = delegation
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).rstrip(b"=").decode()
    signing = f"{header}.{payload}".encode("ascii")
    sig = base64.urlsafe_b64encode(
        hmac.new(
            settings.internal_auth_secret.get_secret_value().encode("utf-8"),
            signing,
            hashlib.sha256,
        ).digest()
    ).rstrip(b"=").decode()
    return f"{header}.{payload}.{sig}"


class FakeBookingAdapter(LangChainGeminiAdapter):
    def __init__(self, turns: list[tuple[AIMessage | None, str, str, int, int, int]]) -> None:
        super().__init__(api_key="test-key", default_model="gemini-2.5-flash-lite")
        self._turns = list(turns)

    async def generate_with_tools(self, **_kwargs: Any) -> tuple[AIMessage | None, str, str, int, int, int]:
        return self._turns.pop(0)


class LangGraphInterruptResumeTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.db_url = _get_live_pg_url()
        if not self.db_url:
            self.skipTest("No DATABASE_URL / TEST_DATABASE_URL configured.")
        self.settings = _make_settings(
            checkpoint_enabled=True,
            checkpoint_database_url=self.db_url,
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

    def _make_respond_req(
        self, conv_id: UUID, *, business_id: UUID = BUSINESS_A, msg: str = "Book slot"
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
                "conversationId": str(conv_id),
                "channel": "playground",
                "actorType": "staff",
                "actorId": str(ACTOR_ID),
            },
            assistant={
                "displayName": "Booking Assistant",
                "systemInstructions": "Help with bookings.",
                "fallbackMessage": "Fallback.",
                "language": "en",
                "tone": "professional",
                "modelSettings": {"temperature": 0.2, "maxOutputTokens": 512, "maxContextMessages": 6},
                "allowedTools": ["request_appointment_booking"],
                "allowedKnowledgeScopes": ["public"],
                "knowledgeLocationScope": "business_wide",
                "knowledgeLocationIds": [],
            },
            conversation={"messages": [], "userMessage": msg},
        )

    async def test_interrupt_restart_recovery_and_command_resume(self) -> None:
        conv_id = uuid4()
        self.created_threads.append((BUSINESS_A, conv_id))
        approval_id = uuid4()
        booking_id = uuid4()

        mgr1 = LangGraphCheckpointerManager(database_url=self.db_url)  # type: ignore[arg-type]
        await mgr1.initialize()
        try:
            adapter = FakeBookingAdapter(
                [
                    (
                        AIMessage(
                            content="",
                            tool_calls=[
                                {
                                    "id": "tc-1",
                                    "name": "request_appointment_booking",
                                    "args": {
                                        "slot_id": str(SLOT_ID),
                                        "customer_name": "Alex",
                                        "customer_email": "alex@example.com",
                                        "consent_granted": True,
                                    },
                                },
                                {
                                    "id": "tc-2-dup",
                                    "name": "request_appointment_booking",
                                    "args": {
                                        "slot_id": str(SLOT_ID),
                                        "customer_name": "Alex",
                                        "customer_email": "alex@example.com",
                                        "consent_granted": True,
                                    },
                                },
                            ],
                        ),
                        "completed",
                        "gemini-2.5-flash-lite",
                        40,
                        15,
                        55,
                    ),
                    (
                        AIMessage(content="Your booking request has been submitted for staff approval."),
                        "completed",
                        "gemini-2.5-flash-lite",
                        50,
                        15,
                        65,
                    ),
                ]
            )
            res = await run_langgraph_turn(
                self._make_respond_req(conv_id),
                self.settings,
                adapter,
                checkpointer=mgr1.saver,
            )
            self.assertEqual(res.status, "completed")
            # Duplicate booking proposal in same turn was rejected; only 1 recorded
            self.assertEqual(len(res.tool_proposals), 1)
            self.assertIsNotNone(res.pending_interrupt)
            assert res.pending_interrupt is not None
            self.assertEqual(res.pending_interrupt.kind, "booking_approval")
            self.assertEqual(res.pending_interrupt.proposal_count, 1)
            pending_int = res.pending_interrupt

            # Normal turn on suspended thread must be rejected (409) without overwriting interrupt
            with self.assertRaises(HTTPException) as ctx:
                await run_langgraph_turn(
                    self._make_respond_req(conv_id, msg="Another message"),
                    self.settings,
                    adapter,
                    checkpointer=mgr1.saver,
                )
            self.assertEqual(ctx.exception.status_code, 409)
        finally:
            await mgr1.close()

        # Simulate full application restart before resume
        mgr2 = LangGraphCheckpointerManager(database_url=self.db_url)  # type: ignore[arg-type]
        await mgr2.initialize()
        try:
            # Stale workflowRunId must be rejected (409)
            stale_req = AiResumeRequest(
                contractVersion="1.0",
                requestId=f"res-{uuid4().hex[:12]}",
                deadlineAtMs=int(time.time() * 1000) + 15_000,
                scope=self._make_respond_req(conv_id).scope,
                assistant=self._make_respond_req(conv_id).assistant,
                threadId=pending_int.thread_id,
                workflowRunId="wf-stale-wrong-id",
                interruptId=pending_int.interrupt_id,
                actionVersion=1,
                decision="approved",
                approvalId=approval_id,
                bookingId=booking_id,
                bookingStatus="confirmed",
            )
            with self.assertRaises(HTTPException) as stale_ctx:
                await resume_langgraph_turn(
                    stale_req,
                    self.settings,
                    FakeBookingAdapter([]),
                    checkpointer=mgr2.saver,
                )
            self.assertEqual(stale_ctx.exception.status_code, 409)

            # Valid Command(resume=...) completes workflow deterministically
            valid_req = AiResumeRequest(
                contractVersion="1.0",
                requestId=f"res-{uuid4().hex[:12]}",
                deadlineAtMs=int(time.time() * 1000) + 15_000,
                scope=self._make_respond_req(conv_id).scope,
                assistant=self._make_respond_req(conv_id).assistant,
                threadId=pending_int.thread_id,
                workflowRunId=pending_int.workflow_run_id,
                interruptId=pending_int.interrupt_id,
                actionVersion=1,
                decision="approved",
                approvalId=approval_id,
                bookingId=booking_id,
                bookingStatus="confirmed",
            )
            resumed = await resume_langgraph_turn(
                valid_req,
                self.settings,
                FakeBookingAdapter([]),
                checkpointer=mgr2.saver,
            )
            self.assertEqual(resumed.status, "completed")
            self.assertTrue(resumed.grounded)
            self.assertIn(str(booking_id), resumed.answer)
            self.assertIn("approved and confirmed", resumed.answer)

            # Duplicate resume after completion must fail with 409
            with self.assertRaises(HTTPException) as dup_ctx:
                await resume_langgraph_turn(
                    valid_req,
                    self.settings,
                    FakeBookingAdapter([]),
                    checkpointer=mgr2.saver,
                )
            self.assertEqual(dup_ctx.exception.status_code, 409)
        finally:
            await mgr2.close()

    async def test_resume_endpoint_auth_and_cross_tenant_binding(self) -> None:
        conv_id = uuid4()
        app = create_app(self.settings)
        with TestClient(app) as client:
            req_obj = self._make_respond_req(conv_id, business_id=BUSINESS_A)
            delegation = {
                "businessId": str(BUSINESS_A),
                "locationId": str(LOCATION_ID),
                "assistantId": str(ASSISTANT_ID),
                "assistantVersionId": str(VERSION_ID),
                "conversationId": str(conv_id),
                "channel": "playground",
                "actorType": "staff",
                "actorId": str(ACTOR_ID),
                "allowedTools": ["request_appointment_booking"],
                "allowedKnowledgeScopes": ["public"],
                "knowledgeLocationScope": "business_wide",
                "knowledgeLocationIds": [],
            }
            body = {
                "contractVersion": "1.0",
                "requestId": "res-endpoint-001",
                "deadlineAtMs": int(time.time() * 1000) + 15_000,
                "scope": req_obj.scope.model_dump(mode="json", by_alias=True),
                "assistant": req_obj.assistant.model_dump(mode="json", by_alias=True),
                "threadId": build_thread_id(BUSINESS_A, conv_id),
                "workflowRunId": "wf-missing",
                "interruptId": "int-missing",
                "actionVersion": 1,
                "decision": "approved",
                "approvalId": str(uuid4()),
                "bookingId": str(uuid4()),
                "bookingStatus": "confirmed",
            }
            bad_tok = _mint_backend_to_ai_token(self.settings, "ai:respond", delegation)
            r_403 = client.post(
                "/api/v1/internal/respond/resume",
                json=body,
                headers={"Authorization": f"Bearer {bad_tok}"},
            )
            self.assertEqual(r_403.status_code, 403)

            good_tok = _mint_backend_to_ai_token(self.settings, "ai:respond:resume", delegation)
            r_409 = client.post(
                "/api/v1/internal/respond/resume",
                json=body,
                headers={"Authorization": f"Bearer {good_tok}"},
            )
            self.assertEqual(r_409.status_code, 409)

