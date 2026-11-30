"""Service liveness and readiness endpoints."""

from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel

router = APIRouter()


class HealthResponse(BaseModel):
    """A successful response confirms the HTTP service is running."""

    status: Literal["ok"] = "ok"


class ReadinessResponse(BaseModel):
    """Readiness status for optional Redis connectivity."""

    status: Literal["ok"] = "ok"
    redis: Literal["ready", "disabled"]


@router.get("/health", response_model=HealthResponse, tags=["Health"])
async def get_health() -> HealthResponse:
    """Report liveness without contacting external services."""
    return HealthResponse()


@router.get("/health/ready", response_model=ReadinessResponse, tags=["Health"])
async def get_readiness(request: Request, response: Response) -> ReadinessResponse:
    """Report readiness of configured Redis integration."""
    response.headers["Cache-Control"] = "no-store"
    settings = request.app.state.settings
    if not settings.redis_enabled:
        return ReadinessResponse(redis="disabled")

    redis_manager = getattr(request.app.state, "redis_manager", None)
    try:
        if redis_manager is None or not await redis_manager.ping():
            raise HTTPException(status_code=503, detail="Redis is unavailable.")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Redis is unavailable.") from exc

    return ReadinessResponse(redis="ready")
