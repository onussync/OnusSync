"""Application composition and ASGI entry point."""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError

from app.api.v1.router import api_router
from app.core.config import Settings
from app.core.exceptions import (
    unhandled_exception_handler,
    validation_exception_handler,
)
from app.core.logging import configure_logging
from app.integrations.gemini_client import GeminiAdapter
from app.integrations.gemini_embeddings import EmbeddingAdapter
from app.integrations.langgraph_checkpointer import LangGraphCheckpointerManager
from app.integrations.langsmith_tracing import (
    LangSmithTracer,
    build_langsmith_tracer,
    disable_ambient_langsmith_tracing,
)
from app.integrations.redis_client import RedisCacheStore, RedisClientManager
from app.middleware.body_limit import MaxBodySizeMiddleware
from app.middleware.request_id import RequestIdMiddleware
from app.modules.ingestion.indexer import build_embedding_adapter, build_qdrant_store
from app.modules.semantic_cache.service import SemanticCacheService

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncIterator[None]:
    """Manage startup and shutdown; initialize checkpointer and close clients cleanly."""
    app_settings: Settings = application.state.settings
    configure_logging(app_settings.log_level)
    logger.info("Starting %s", application.title)
    checkpointer_manager: LangGraphCheckpointerManager | None = None
    if app_settings.checkpoint_enabled:
        if app_settings.checkpoint_database_url is None:
            raise ValueError(
                "AI_CHECKPOINT_DATABASE_URL is required when AI_CHECKPOINT_ENABLED is true."
            )
        checkpointer_manager = LangGraphCheckpointerManager(
            database_url=app_settings.checkpoint_database_url.get_secret_value(),
            schema=app_settings.checkpoint_schema,
            min_size=app_settings.checkpoint_pool_min_size,
            max_size=app_settings.checkpoint_pool_max_size,
            connect_timeout_ms=app_settings.checkpoint_connect_timeout_ms,
        )
        await checkpointer_manager.initialize()
        application.state.checkpointer_manager = checkpointer_manager
    redis_manager: RedisClientManager | None = None
    if app_settings.redis_enabled and app_settings.redis_url is not None:
        redis_manager = RedisClientManager(
            redis_url=app_settings.redis_url.get_secret_value(),
            connect_timeout_ms=app_settings.redis_connect_timeout_ms,
            socket_timeout_ms=app_settings.redis_socket_timeout_ms,
        )
        try:
            await redis_manager.initialize()
            application.state.redis_manager = redis_manager
        except Exception as exc:
            logger.warning(
                "Redis initialization failed (%s); cache will degrade gracefully.",
                type(exc).__name__,
            )
            application.state.redis_manager = redis_manager
    try:
        yield
    finally:
        if redis_manager is not None:
            try:
                await redis_manager.aclose()
            except Exception as exc:
                logger.warning("Failed to close Redis client: %s", type(exc).__name__)
        application.state.redis_manager = None
        if checkpointer_manager is not None:
            try:
                await checkpointer_manager.close()
            except Exception as exc:
                logger.warning(
                    "Failed to close LangGraph checkpointer pool: %s", type(exc).__name__
                )
        application.state.checkpointer_manager = None
        adapter: GeminiAdapter | None = getattr(
            application.state, "gemini_adapter", None
        )
        if adapter is not None:
            try:
                await adapter.aclose()
            except Exception as exc:
                logger.warning("Failed to close Gemini client: %s", type(exc).__name__)
        embedding_adapter: EmbeddingAdapter | None = getattr(
            application.state, "embedding_adapter", None
        )
        if embedding_adapter is not None:
            try:
                await embedding_adapter.aclose()
            except Exception as exc:
                logger.warning(
                    "Failed to close Gemini embedding client: %s", type(exc).__name__
                )
        tracer: LangSmithTracer | None = getattr(
            application.state, "langsmith_tracer", None
        )
        if tracer is not None:
            await tracer.aclose()
        logger.info("Stopped %s", application.title)


def create_app(settings: Settings | None = None) -> FastAPI:
    """Assemble an application with validated settings, middleware, and centralized routes."""
    application_settings = settings if settings is not None else Settings()
    # Export is enabled per request through request_tracing() only, never by env vars.
    disable_ambient_langsmith_tracing()
    application = FastAPI(title=application_settings.app_name, lifespan=lifespan)
    application.state.settings = application_settings
    application.state.langsmith_tracer = build_langsmith_tracer(application_settings)
    application.state.gemini_adapter = (
        GeminiAdapter(
            api_key=application_settings.gemini_api_key.get_secret_value(),
            default_model=application_settings.gemini_model,
        )
        if application_settings.generation_mode == "gemini"
        and application_settings.gemini_api_key is not None
        else None
    )
    application.state.embedding_adapter = build_embedding_adapter(application_settings)
    application.state.checkpointer_manager = None
    application.state.redis_manager = None
    application.state.redis_cache = RedisCacheStore(
        client_provider=lambda: (
            application.state.redis_manager.client
            if application.state.redis_manager is not None
            else None
        ),
        key_prefix=application_settings.redis_key_prefix,
    )
    application.state.semantic_cache = (
        SemanticCacheService(
            settings=application_settings,
            redis_cache=application.state.redis_cache,
            qdrant_store=build_qdrant_store(application_settings),
        )
        if application_settings.semantic_cache_mode != "off"
        else None
    )
    application.add_exception_handler(
        RequestValidationError, validation_exception_handler
    )
    application.add_exception_handler(Exception, unhandled_exception_handler)
    application.include_router(api_router)
    # Added in inner-to-outer order so RequestIdMiddleware wraps body-limit and error responses.
    application.add_middleware(
        MaxBodySizeMiddleware,
        max_bytes=application_settings.internal_max_request_bytes,
    )
    application.add_middleware(RequestIdMiddleware)
    return application


app = create_app()
