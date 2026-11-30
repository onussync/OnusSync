"""Unit tests for Step 07.03 Gemini function schemas, availability tool, and bounded tool runner."""

import asyncio
import copy
import json
import time
import unittest
import uuid
from pathlib import Path

import httpx2
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.runnables import RunnableLambda
from pydantic import ValidationError

from app.core.config import Settings
from app.integrations.langchain_gemini import LangChainGeminiAdapter
from app.modules.respond.schemas import AiRespondRequest
from app.modules.respond.tools import (
    TOOL_PROMPT_VERSION,
    LookupAvailabilityArgs,
    RequestAppointmentBookingArgs,
    RequestLeadCaptureArgs,
    build_langchain_tools,
    run_bounded_tool_turn,
)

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
        "orchestration_mode": "langchain",
        "rag_enabled": False,
        "tool_calling_max_iterations": 3,
        "tool_timeout_ms": 2000,
    }
    base.update(overrides)
    return Settings(**base)


def make_tool_request(
    user_message: str = "What slots are available?",
    *,
    allowed_tools: list[str] | None = None,
) -> AiRespondRequest:
    raw = copy.deepcopy(CONTRACT_FIXTURE["request"])
    raw["deadlineAtMs"] = int(time.time() * 1000) + 15_000
    raw["conversation"]["userMessage"] = user_message
    raw["assistant"]["allowedTools"] = (
        allowed_tools if allowed_tools is not None else ["lookup_availability"]
    )
    return AiRespondRequest.model_validate(raw)


class FakeToolChatModel(BaseChatModel):
    """Deterministic BaseChatModel supporting bind_tools()."""

    handler: object

    @property
    def _llm_type(self) -> str:
        return "fake-tool-gemini"

    def _generate(self, messages, stop=None, run_manager=None, **kwargs) -> ChatResult:
        return ChatResult(generations=[ChatGeneration(message=AIMessage(content="ok"))])

    def bind_tools(self, tools, **kwargs):
        async def _invoke(messages):
            return await self.handler(messages)

        return RunnableLambda(_invoke)


class ToolCallingTests(unittest.IsolatedAsyncioTestCase):
    def test_tool_schemas_enforce_consent_and_reject_tenant_overrides(self) -> None:
        with self.assertRaises(ValidationError):
            LookupAvailabilityArgs.model_validate(
                {"businessId": str(uuid.uuid4()), "limit": 5}
            )

        with self.assertRaises(ValidationError):
            RequestLeadCaptureArgs.model_validate(
                {
                    "contact_name": "Alice",
                    "contact_email": "alice@example.com",
                    "consent_granted": False,
                    "consent_text": "Agreed",
                }
            )

        with self.assertRaises(ValidationError):
            RequestAppointmentBookingArgs.model_validate(
                {
                    "slot_id": str(uuid.uuid4()),
                    "customer_name": "Bob",
                    "consent_granted": True,
                }
            )

        bound = build_langchain_tools(["lookup_availability", "request_lead_capture"])
        self.assertEqual([t.name for t in bound], ["lookup_availability", "request_lead_capture"])

    async def test_valid_availability_tool_and_proposal_without_mutations(self) -> None:
        req = make_tool_request(
            "Check availability and propose a booking",
            allowed_tools=["lookup_availability", "request_appointment_booking"],
        )
        slot_id = str(uuid.uuid4())
        captured_bodies: list[dict[str, object]] = []

        def _backend_handler(request: httpx2.Request) -> httpx2.Response:
            captured_bodies.append(json.loads(request.content.decode("utf-8")))
            return httpx2.Response(
                200,
                json={
                    "businessId": str(req.scope.business_id),
                    "slots": [
                        {
                            "slotId": slot_id,
                            "resourceName": "Concierge",
                            "serviceType": "Tour",
                            "startsAt": "2030-01-01T10:00:00Z",
                            "endsAt": "2030-01-01T10:30:00Z",
                            "capacity": 1,
                        }
                    ],
                },
            )

        step = 0

        async def _llm_handler(_messages):
            nonlocal step
            step += 1
            if step == 1:
                return AIMessage(
                    content="",
                    tool_calls=[
                        {"id": "c1", "name": "lookup_availability", "args": {"limit": 3}}
                    ],
                    usage_metadata={"input_tokens": 20, "output_tokens": 10, "total_tokens": 30},
                )
            if step == 2:
                return AIMessage(
                    content="",
                    tool_calls=[
                        {
                            "id": "c2",
                            "name": "request_appointment_booking",
                            "args": {
                                "slot_id": slot_id,
                                "customer_name": "Priya",
                                "customer_email": "priya@example.com",
                                "consent_granted": True,
                            },
                        }
                    ],
                    usage_metadata={"input_tokens": 25, "output_tokens": 15, "total_tokens": 40},
                )
            return AIMessage(
                content="I found a slot at 10:00 UTC and submitted a pending booking request for review.",
                usage_metadata={"input_tokens": 30, "output_tokens": 12, "total_tokens": 42},
            )

        res = await run_bounded_tool_turn(
            req,
            make_settings(),
            LangChainGeminiAdapter(
                api_key=TEST_GEMINI_KEY,
                default_model="gemini-2.5-flash-lite",
                chat_model=FakeToolChatModel(handler=_llm_handler),
            ),
            backend_transport=httpx2.MockTransport(_backend_handler),
        )
        self.assertEqual(res.status, "completed")
        self.assertTrue(res.grounded)
        self.assertEqual(res.prompt_version, TOOL_PROMPT_VERSION)
        self.assertEqual(len(captured_bodies), 1)
        self.assertEqual(captured_bodies[0]["businessId"], str(req.scope.business_id))
        self.assertEqual(captured_bodies[0]["locationId"], str(req.scope.location_id))
        self.assertEqual(len(res.tool_proposals), 1)
        self.assertEqual(res.tool_proposals[0].tool_name, "request_appointment_booking")
        self.assertEqual(res.usage.total_tokens, 112)

    async def test_incomplete_room_request_asks_for_dates_without_calling_availability(self) -> None:
        req = make_tool_request(
            "I need a room for two people.",
            allowed_tools=["lookup_availability", "request_appointment_booking"],
        )
        req.assistant.system_instructions = (
            "For room searches, ask for check-in date, check-out date, number of guests, "
            "and preferred room type. Check availability only after the required dates are known."
        )
        received_messages = []

        async def _ask_for_dates(messages):
            received_messages.extend(messages)
            return AIMessage(
                content=(
                    "Hello! I'd be happy to help you check for available rooms at GrandStay Hotel.\n\n"
                    "To get started, could you please let me know:\n"
                    "1. Your check-in date\n"
                    "2. Your check-out date\n"
                    "3. The number of guests\n"
                    "4. Your preferred room type\n\n"
                    "Once I have this information, I'll be happy to check availability for you!"
                )
            )

        res = await run_bounded_tool_turn(
            req,
            make_settings(),
            LangChainGeminiAdapter(
                api_key=TEST_GEMINI_KEY,
                default_model="gemini-2.5-flash-lite",
                chat_model=FakeToolChatModel(handler=_ask_for_dates),
            ),
        )

        self.assertEqual(res.status, "completed")
        self.assertIn("check-in date", received_messages[0].content)
        self.assertEqual(res.tool_proposals, [])
        self.assertIn("check-in date", res.answer)
        self.assertIn("check-out date", res.answer)

    async def test_room_availability_question_requests_search_details_first(self) -> None:
        req = make_tool_request(
            "What rooms are available?",
            allowed_tools=["lookup_availability"],
        )
        req.assistant.system_instructions = (
            "For room searches, ask for check-in date, check-out date, number of guests, "
            "and preferred room type. Check availability only after the required dates are known."
        )
        async def _ask_for_dates(messages):
            self.assertIn("collect every required search detail", messages[0].content)
            return AIMessage(
                content="What are your check-in and check-out dates, and how many guests will stay?"
            )

        res = await run_bounded_tool_turn(
            req,
            make_settings(),
            LangChainGeminiAdapter(
                api_key=TEST_GEMINI_KEY,
                default_model="gemini-2.5-flash-lite",
                chat_model=FakeToolChatModel(handler=_ask_for_dates),
            ),
            backend_transport=httpx2.MockTransport(
                lambda _request: self.fail("availability must not be queried before required details")
            ),
        )

        self.assertEqual(res.status, "completed")
        self.assertIn("check-in and check-out dates", res.answer)
        self.assertEqual(res.tool_proposals, [])

    async def test_configured_fallback_is_reported_as_abstained(self) -> None:
        req = make_tool_request("What is your cancellation policy?")

        async def _return_fallback(_messages):
            return AIMessage(content=req.assistant.fallback_message)

        res = await run_bounded_tool_turn(
            req,
            make_settings(),
            LangChainGeminiAdapter(
                api_key=TEST_GEMINI_KEY,
                default_model="gemini-2.5-flash-lite",
                chat_model=FakeToolChatModel(handler=_return_fallback),
            ),
        )

        self.assertEqual(res.status, "abstained")
        self.assertFalse(res.grounded)
        self.assertEqual(res.answer, req.assistant.fallback_message)

    async def test_unsupported_business_policy_claim_abstains(self) -> None:
        req = make_tool_request("What is your cancellation policy?")

        async def _invent_policy(_messages):
            return AIMessage(
                content="Our cancellation policy requires guests to cancel at least 48 hours before arrival."
            )

        res = await run_bounded_tool_turn(
            req,
            make_settings(),
            LangChainGeminiAdapter(
                api_key=TEST_GEMINI_KEY,
                default_model="gemini-2.5-flash-lite",
                chat_model=FakeToolChatModel(handler=_invent_policy),
            ),
        )

        self.assertEqual(res.status, "abstained")
        self.assertEqual(res.answer, req.assistant.fallback_message)
        self.assertFalse(res.grounded)

    async def test_business_fact_explicitly_in_assistant_instructions_is_answerable(self) -> None:
        req = make_tool_request("What is your hotel name?")
        req.assistant.system_instructions = "You are GrandStay Hotel."

        async def _answer_hotel_name(_messages):
            return AIMessage(content="Our hotel name is GrandStay Hotel.")

        res = await run_bounded_tool_turn(
            req,
            make_settings(),
            LangChainGeminiAdapter(
                api_key=TEST_GEMINI_KEY,
                default_model="gemini-2.5-flash-lite",
                chat_model=FakeToolChatModel(handler=_answer_hotel_name),
            ),
        )

        self.assertEqual(res.status, "completed")
        self.assertEqual(res.answer, "Our hotel name is GrandStay Hotel.")
        self.assertFalse(res.grounded)

    async def test_unknown_tool_malformed_args_foreign_resource_and_loop_limit(self) -> None:
        req = make_tool_request("Run tools", allowed_tools=["lookup_availability"])
        backend_calls = 0

        def _backend_404(_request: httpx2.Request) -> httpx2.Response:
            nonlocal backend_calls
            backend_calls += 1
            return httpx2.Response(404, json={"error": {"code": "RESOURCE_NOT_FOUND"}})

        step = 0

        async def _bad_calls(_messages):
            nonlocal step
            step += 1
            if step == 1:
                return AIMessage(
                    content="",
                    tool_calls=[
                        {"id": "bad1", "name": "delete_all_data", "args": {}},
                        {"id": "bad2", "name": "lookup_availability", "args": {"limit": 999}},
                        {
                            "id": "foreign",
                            "name": "lookup_availability",
                            "args": {"resource_id": str(uuid.uuid4())},
                        },
                    ],
                )
            # Keep calling tools to trigger loop limit (max_iterations=2)
            return AIMessage(
                content="",
                tool_calls=[{"id": f"loop-{step}", "name": "lookup_availability", "args": {"limit": 1}}],
            )

        res = await run_bounded_tool_turn(
            req,
            make_settings(tool_calling_max_iterations=2),
            LangChainGeminiAdapter(
                api_key=TEST_GEMINI_KEY,
                default_model="gemini-2.5-flash-lite",
                chat_model=FakeToolChatModel(handler=_bad_calls),
            ),
            backend_transport=httpx2.MockTransport(_backend_404),
        )
        # Only the valid-schema foreign call reached backend (and got 404); unknown & malformed were blocked.
        self.assertEqual(backend_calls, 2)
        self.assertEqual(res.status, "abstained")
        self.assertFalse(res.grounded)
        self.assertEqual(res.tool_proposals, [])

    async def test_tool_timeout_handled_safely(self) -> None:
        req = make_tool_request("Check slots", allowed_tools=["lookup_availability"])

        class SlowTransport(httpx2.AsyncBaseTransport):
            async def handle_async_request(self, request):
                await asyncio.sleep(0.5)
                return httpx2.Response(200, json={"slots": []})

        step = 0

        async def _llm_handler(messages):
            nonlocal step
            step += 1
            if step == 1:
                return AIMessage(
                    content="",
                    tool_calls=[{"id": "t1", "name": "lookup_availability", "args": {"limit": 2}}],
                )
            tool_msg = messages[-1].content
            self.assertIn("timed out", tool_msg)
            return AIMessage(content="Availability check timed out; please try again.")

        res = await run_bounded_tool_turn(
            req,
            make_settings(tool_timeout_ms=100),
            LangChainGeminiAdapter(
                api_key=TEST_GEMINI_KEY,
                default_model="gemini-2.5-flash-lite",
                chat_model=FakeToolChatModel(handler=_llm_handler),
            ),
            backend_transport=SlowTransport(),
        )
        self.assertEqual(res.status, "completed")
        self.assertIn("timed out", res.answer)

