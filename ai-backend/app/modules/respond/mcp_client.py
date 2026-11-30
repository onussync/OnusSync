"""MCP client adapter for the read-only ``lookup_availability`` business tool (Step 09.03).

Node.js hosts the MCP server; this adapter is the only MCP client. It returns the same
``{"ok": ..., ...}`` shape as the direct REST path so runners are transport-agnostic.
Tool output is untrusted: it is schema-validated and tenant-checked before the model sees it.
"""

import asyncio
import logging
import time
from typing import TYPE_CHECKING, Any
from uuid import UUID

import httpx2
from mcp.client.session import ClientSession
from mcp.client.streamable_http import streamable_http_client
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, ValidationError

from app.core.config import Settings
from app.core.internal_auth import sign_worker_service_token
from app.modules.respond.schemas import AiRespondRequest

if TYPE_CHECKING:
    from app.modules.respond.tools import LookupAvailabilityArgs

logger = logging.getLogger(__name__)

MCP_ENDPOINT_PATH = "/api/v1/internal/mcp"
MCP_TOOLS_SCOPE = "mcp:tools"
MCP_TOOL_NAME = "lookup_availability"

# Server tool errors forwarded to the model verbatim; anything else becomes generic.
_KNOWN_TOOL_ERRORS = frozenset(
    {
        "Tool is not permitted for this assistant.",
        "Requested resource or location was not found for this business.",
        "Invalid availability query.",
        "Availability lookup failed.",
    }
)

UNAVAILABLE = {"ok": False, "error": "Availability service is unavailable."}
INVALID_PAYLOAD = {"ok": False, "error": "Availability service returned an invalid payload."}


class McpAvailabilitySlot(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=False)

    slotId: UUID
    businessId: UUID
    locationId: UUID | None
    resourceId: UUID
    resourceName: str = Field(min_length=1, max_length=200)
    serviceType: str = Field(min_length=1, max_length=80)
    startsAt: AwareDatetime
    endsAt: AwareDatetime
    capacity: int = Field(ge=1, le=10_000)


class McpAvailabilityPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    businessId: UUID
    slots: list[McpAvailabilitySlot] = Field(max_length=20)


def build_mcp_delegation(request_data: AiRespondRequest) -> dict[str, Any]:
    """Tenant delegation for the MCP token, taken from the Node-signed request scope.

    ``/internal/respond`` already bound these fields to Node's signed delegation
    (``verify_delegation_binding``), so they are trusted here.
    """
    scope = request_data.scope
    return {
        "businessId": str(scope.business_id),
        "locationId": str(scope.location_id) if scope.location_id is not None else None,
        "assistantId": str(scope.assistant_id),
        "assistantVersionId": str(scope.assistant_version_id),
        "conversationId": str(scope.conversation_id),
        "allowedTools": list(request_data.assistant.allowed_tools),
    }


def _mcp_arguments(args: "LookupAvailabilityArgs") -> dict[str, Any]:
    arguments: dict[str, Any] = {"limit": args.limit}
    if args.resource_id is not None:
        arguments["resourceId"] = str(args.resource_id)
    if args.service_type is not None:
        arguments["serviceType"] = args.service_type
    if args.from_iso is not None:
        arguments["from"] = args.from_iso
    if args.to_iso is not None:
        arguments["to"] = args.to_iso
    return arguments


def validate_mcp_availability_result(
    result: Any, request_data: AiRespondRequest, limit: int
) -> dict[str, Any]:
    """Validate an MCP CallToolResult and enforce tenant/location consistency."""
    if getattr(result, "is_error", False):
        text = ""
        content = getattr(result, "content", None) or []
        if content and getattr(content[0], "type", None) == "text":
            text = str(getattr(content[0], "text", ""))
        if text in _KNOWN_TOOL_ERRORS:
            return {"ok": False, "error": text}
        return {"ok": False, "error": "Availability lookup failed."}

    structured = getattr(result, "structured_content", None)
    if not isinstance(structured, dict):
        logger.warning("MCP availability result missing structured content.")
        return INVALID_PAYLOAD

    try:
        payload = McpAvailabilityPayload.model_validate(structured)
    except ValidationError:
        logger.warning("MCP availability result failed schema validation.")
        return INVALID_PAYLOAD

    scope = request_data.scope
    if payload.businessId != scope.business_id or len(payload.slots) > limit:
        logger.warning("MCP availability result violated tenant or limit constraints.")
        return INVALID_PAYLOAD
    for slot in payload.slots:
        if (
            slot.businessId != scope.business_id
            or (scope.location_id is not None and slot.locationId != scope.location_id)
            or slot.endsAt <= slot.startsAt
        ):
            logger.warning("MCP availability slot violated tenant or time constraints.")
            return INVALID_PAYLOAD

    # Return the validated server dicts (same camelCase/ISO shape as the direct path).
    return {"ok": True, "slots": [dict(item) for item in structured["slots"]]}


def _root_cause_name(exc: BaseException) -> str:
    """Unwrap anyio task-group ExceptionGroups so logs name the real failure (no messages)."""
    while isinstance(exc, BaseExceptionGroup) and exc.exceptions:
        exc = exc.exceptions[0]
    return type(exc).__name__


async def call_lookup_availability_via_mcp(
    args: "LookupAvailabilityArgs",
    request_data: AiRespondRequest,
    settings: Settings,
    *,
    http_transport: httpx2.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    """Call ``lookup_availability`` on the Node.js MCP server with a tenant-delegated token."""
    if MCP_TOOL_NAME not in request_data.assistant.allowed_tools:
        # Parity with the direct path: runners never reach here for unallowed tools.
        return {"ok": False, "error": "Tool is not permitted for this assistant."}

    now_ms = int(time.time() * 1000)
    remaining_ms = max(100, request_data.deadline_at_ms - now_ms)
    timeout_s = min(settings.tool_timeout_ms, remaining_ms) / 1000.0

    token = sign_worker_service_token(
        settings, scope=MCP_TOOLS_SCOPE, delegation=build_mcp_delegation(request_data)
    )
    headers = {"Authorization": f"Bearer {token}", "X-Request-Id": request_data.request_id}
    url = f"{settings.backend_service_url}{MCP_ENDPOINT_PATH}"

    started = time.monotonic()
    try:
        async with asyncio.timeout(timeout_s):
            async with httpx2.AsyncClient(
                headers=headers,
                timeout=timeout_s,
                transport=http_transport,
                follow_redirects=False,
            ) as http_client:
                async with streamable_http_client(
                    url, http_client=http_client, terminate_on_close=False
                ) as (read_stream, write_stream):
                    async with ClientSession(
                        read_stream, write_stream, read_timeout_seconds=timeout_s
                    ) as session:
                        await session.initialize()
                        # Listing confirms the server exposes the tool to this delegation
                        # and caches its outputSchema for SDK-side result validation.
                        listed = await session.list_tools()
                        if MCP_TOOL_NAME not in {tool.name for tool in listed.tools}:
                            logger.warning("MCP server did not expose %s.", MCP_TOOL_NAME)
                            return {
                                "ok": False,
                                "error": "Tool is not permitted for this assistant.",
                            }
                        try:
                            result = await session.call_tool(
                                MCP_TOOL_NAME, _mcp_arguments(args)
                            )
                        except (RuntimeError, ValidationError):
                            # SDK outputSchema / result-shape validation failure (malformed output).
                            logger.warning("MCP availability result failed outputSchema validation.")
                            return INVALID_PAYLOAD
    except TimeoutError:
        logger.warning("MCP availability call timed out.")
        return {"ok": False, "error": "Availability lookup timed out."}
    except Exception as exc:  # transport, protocol, auth, and outage failures
        logger.error("MCP availability call failed: %s", _root_cause_name(exc))
        return UNAVAILABLE

    outcome = validate_mcp_availability_result(result, request_data, args.limit)
    logger.info(
        "MCP availability call ok=%s in %d ms.",
        outcome["ok"],
        int((time.monotonic() - started) * 1000),
    )
    return outcome


__all__ = [
    "MCP_ENDPOINT_PATH",
    "MCP_TOOLS_SCOPE",
    "build_mcp_delegation",
    "call_lookup_availability_via_mcp",
    "validate_mcp_availability_result",
]
