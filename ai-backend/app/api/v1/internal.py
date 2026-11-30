"""Authenticated internal endpoints called only by the Node.js business service."""

import time
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field

from app.core.async_boundary import run_with_deadline
from app.core.config import Settings
from app.core.runtime_fingerprint import build_runtime_fingerprint
from app.core.internal_auth import (
    InternalServiceContext,
    require_internal_service_auth,
    verify_delegation_binding,
)
from app.integrations.langgraph_checkpointer import (
    LangGraphCheckpointerManager,
    build_thread_id,
)
from app.integrations.langsmith_tracing import LangSmithTracer, request_tracing
from app.modules.respond.schemas import (
    AiRespondRequest,
    AiRespondResponse,
    AiResumeRequest,
    AiScopeContext,
)
from app.modules.respond.service import generate_ai_response, resume_ai_response
from app.modules.retrieval.schemas import AiRetrieveRequest, AiRetrieveResponse
from app.modules.retrieval.service import perform_scoped_retrieval

router = APIRouter(prefix="/internal", tags=["Internal"])


def _tracer(request: Request) -> LangSmithTracer | None:
    return getattr(request.app.state, "langsmith_tracer", None)


def _scope_trace_metadata(
    request_id: str, scope: AiScopeContext, settings: Settings
) -> dict[str, str]:
    """Opaque correlation IDs only; message content stays in PostgreSQL behind tenant auth."""
    return {
        "request_id": request_id,
        "business_id": str(scope.business_id),
        "conversation_id": str(scope.conversation_id),
        "assistant_version_id": str(scope.assistant_version_id),
        "channel": scope.channel,
        "orchestration_mode": settings.orchestration_mode,
    }


class InternalHealthResponse(BaseModel):
    """Confirms both service liveness and authenticated internal service access."""

    status: Literal["ok"] = "ok"
    subject: str
    runtime_fingerprint: str = Field(alias="runtimeFingerprint")


@router.get("/health", response_model=InternalHealthResponse)
async def get_internal_health(
    request: Request,
    response: Response,
    auth: Annotated[
        InternalServiceContext,
        Depends(require_internal_service_auth("ai:health")),
    ],
) -> InternalHealthResponse:
    """Verify internal service authentication without contacting external AI providers."""
    response.headers["Cache-Control"] = "no-store"
    settings: Settings = request.app.state.settings
    return InternalHealthResponse(
        subject=auth.subject,
        runtimeFingerprint=build_runtime_fingerprint(settings),
    )


@router.post("/respond", response_model=AiRespondResponse)
async def post_internal_respond(
    request: Request,
    response: Response,
    payload: AiRespondRequest,
    auth: Annotated[
        InternalServiceContext,
        Depends(require_internal_service_auth("ai:respond")),
    ],
) -> AiRespondResponse:
    """Validate delegation binding, correlation ID, and deadline, then return a mock AI contract."""
    verify_delegation_binding(payload, auth)

    if (
        "x-request-id" in request.headers
        and getattr(request.state, "request_id", None) != payload.request_id
    ):
        raise HTTPException(
            status_code=400,
            detail="Request ID mismatch between header and payload.",
        )

    settings: Settings = request.app.state.settings
    now_ms = int(time.time() * 1000)
    remaining_ms = payload.deadline_at_ms - now_ms

    if remaining_ms <= 0:
        raise HTTPException(status_code=504, detail="AI request deadline exceeded.")

    if remaining_ms > settings.internal_max_deadline_ms:
        raise HTTPException(
            status_code=422, detail="AI request deadline exceeds allowed maximum."
        )

    checkpointer_manager: LangGraphCheckpointerManager | None = getattr(
        request.app.state, "checkpointer_manager", None
    )
    checkpointer = checkpointer_manager.saver if checkpointer_manager is not None else None

    with request_tracing(
        _tracer(request),
        metadata=_scope_trace_metadata(payload.request_id, payload.scope, settings),
    ):
        result = await run_with_deadline(
            generate_ai_response(
                payload,
                settings,
                getattr(request.app.state, "gemini_adapter", None),
                getattr(request.app.state, "embedding_adapter", None),
                checkpointer=checkpointer,
                semantic_cache=getattr(request.app.state, "semantic_cache", None),
            ),
            remaining_ms,
        )
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Request-Id"] = payload.request_id
    return result


@router.post("/respond/resume", response_model=AiRespondResponse)
async def post_internal_respond_resume(
    request: Request,
    response: Response,
    payload: AiResumeRequest,
    auth: Annotated[
        InternalServiceContext,
        Depends(require_internal_service_auth("ai:respond:resume")),
    ],
) -> AiRespondResponse:
    """Resume a suspended LangGraph checkpoint with an authoritative Node.js decision."""
    verify_delegation_binding(payload, auth)

    if (
        "x-request-id" in request.headers
        and getattr(request.state, "request_id", None) != payload.request_id
    ):
        raise HTTPException(
            status_code=400,
            detail="Request ID mismatch between header and payload.",
        )

    settings: Settings = request.app.state.settings
    now_ms = int(time.time() * 1000)
    remaining_ms = payload.deadline_at_ms - now_ms
    if remaining_ms <= 0:
        raise HTTPException(status_code=504, detail="AI request deadline exceeded.")
    if remaining_ms > settings.internal_max_deadline_ms:
        raise HTTPException(
            status_code=422, detail="AI request deadline exceeds allowed maximum."
        )

    checkpointer_manager: LangGraphCheckpointerManager | None = getattr(
        request.app.state, "checkpointer_manager", None
    )
    if checkpointer_manager is None:
        raise HTTPException(
            status_code=503,
            detail="LangGraph checkpointing is not enabled.",
        )

    trace_metadata = {
        **_scope_trace_metadata(payload.request_id, payload.scope, settings),
        "workflow_run_id": payload.workflow_run_id,
        "approval_id": str(payload.approval_id),
        "decision": payload.decision,
    }
    with request_tracing(_tracer(request), metadata=trace_metadata):
        result = await run_with_deadline(
            resume_ai_response(
                payload,
                settings,
                checkpointer=checkpointer_manager.saver,
            ),
            remaining_ms,
        )
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Request-Id"] = payload.request_id
    return result


@router.post("/retrieve", response_model=AiRetrieveResponse)
async def post_internal_retrieve(
    request: Request,
    response: Response,
    payload: AiRetrieveRequest,
    auth: Annotated[
        InternalServiceContext,
        Depends(require_internal_service_auth("ai:retrieve")),
    ],
) -> AiRetrieveResponse:
    """Embed query with RETRIEVAL_QUERY, search Qdrant with tenant/scope filters, and validate via Node.js."""
    if (
        "x-request-id" in request.headers
        and getattr(request.state, "request_id", None) != payload.request_id
    ):
        raise HTTPException(
            status_code=400,
            detail="Request ID mismatch between header and payload.",
        )

    settings: Settings = request.app.state.settings
    now_ms = int(time.time() * 1000)
    remaining_ms = payload.deadline_at_ms - now_ms

    if remaining_ms <= 0:
        raise HTTPException(status_code=504, detail="AI request deadline exceeded.")

    if remaining_ms > settings.internal_max_deadline_ms:
        raise HTTPException(
            status_code=422, detail="AI request deadline exceeds allowed maximum."
        )

    trace_metadata = {
        "request_id": payload.request_id,
        "business_id": str(payload.business_id),
    }
    with request_tracing(_tracer(request), metadata=trace_metadata):
        result = await run_with_deadline(
            perform_scoped_retrieval(
                payload,
                settings,
                embedding_adapter=getattr(request.app.state, "embedding_adapter", None),
            ),
            remaining_ms,
        )
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Request-Id"] = payload.request_id
    return result


class DeleteCheckpointThreadResponse(BaseModel):
    """Result of idempotent tenant/conversation checkpoint cleanup."""

    deleted: Literal[True] = True
    threadId: str


@router.delete(
    "/checkpoints/threads/{business_id}/{conversation_id}",
    response_model=DeleteCheckpointThreadResponse,
)
async def delete_checkpoint_thread(
    request: Request,
    response: Response,
    business_id: UUID,
    conversation_id: UUID,
    _auth: Annotated[
        InternalServiceContext,
        Depends(require_internal_service_auth("ai:checkpoints:delete")),
    ],
) -> DeleteCheckpointThreadResponse:
    """Idempotently delete LangGraph checkpoints for a tenant-owned conversation."""
    checkpointer_manager: LangGraphCheckpointerManager | None = getattr(
        request.app.state, "checkpointer_manager", None
    )
    thread_id = build_thread_id(business_id, conversation_id)
    if checkpointer_manager is not None:
        await checkpointer_manager.delete_thread(business_id, conversation_id)
    response.headers["Cache-Control"] = "no-store"
    return DeleteCheckpointThreadResponse(threadId=thread_id)
