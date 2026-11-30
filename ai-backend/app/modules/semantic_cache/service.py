"""Semantic cache runtime: guarded lookup (Qdrant candidates + Redis values) and safe population.

Modes:
* ``off``    - not constructed; no embedding, Redis, or Qdrant work.
* ``shadow`` - lookups and writes run, outcomes are logged, nothing is ever served.
* ``active`` - verified hits are served; misses fall through to normal RAG.

A hit is served only when ALL hold: policy-eligible English hotel question from an
opted-in business, Qdrant candidate >= threshold inside the mandatory tenant/scope/
epoch/language/expiry filter, a valid Redis value for the same identity, an exact
guard-signature match, and PostgreSQL (via Node.js) re-authorizing every citation.
Any failure is a miss; the cache never blocks or fails a turn.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import time
import uuid
from dataclasses import dataclass
from typing import Any

import httpx2

from app.core.config import Settings
from app.core.internal_auth import sign_worker_service_token
from app.core.runtime_fingerprint import build_runtime_fingerprint
from app.integrations.qdrant_client import QdrantPoint, QdrantVectorStore
from app.integrations.redis_client import RedisCacheStore
from app.modules.respond.rag import _derive_trusted_retrieve_request
from app.modules.respond.schemas import (
    AiCacheInfo,
    AiCitation,
    AiRespondRequest,
    AiRespondResponse,
    AiUsageMetadata,
)
from app.modules.retrieval.service import validate_candidates_with_backend
from app.modules.semantic_cache.identity import (
    SEMANTIC_CACHE_PAYLOAD_INDEXES,
    SEMANTIC_CACHE_REDIS_NAMESPACE,
    SemanticCacheScope,
    build_entry_id,
    build_point_id,
    build_scope_hash,
    build_semantic_cache_collection_name,
    build_semantic_cache_filter,
)
from app.modules.semantic_cache.policy import (
    HOTEL_DOMAIN_POLICY_V1,
    build_guard_signature,
    evaluate_eligibility,
    normalize_query,
)

logger = logging.getLogger(__name__)

LOCK_NAMESPACE = "semantic_ai_lock"
SWEEP_NAMESPACE = "semantic_ai_sweep"
LOCK_TTL_SECONDS = 10
SWEEP_INTERVAL_SECONDS = 300
VALUE_SCHEMA_VERSION = 1


@dataclass(frozen=True)
class SemanticCachePlan:
    """Per-turn identity for an eligible question."""

    business_id: str
    scope_hash: str
    knowledge_epoch: int
    language: str
    normalized_query: str
    entry_id: str


@dataclass(frozen=True)
class SemanticLookupResult:
    outcome: str  # hit | miss | orphan | rejected_guard | rejected_citations | error
    response: AiRespondResponse | None = None
    similarity: float | None = None


def build_assistant_config_hash(request: AiRespondRequest) -> str:
    assistant = request.assistant
    material = json.dumps(
        {
            "displayName": assistant.display_name,
            "systemInstructions": assistant.system_instructions,
            "fallbackMessage": assistant.fallback_message,
            "language": assistant.language,
            "tone": assistant.tone,
            "allowedTools": sorted(assistant.allowed_tools),
            "modelSettings": assistant.model_settings.model_dump(by_alias=True),
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


def is_cacheable_response(response: AiRespondResponse) -> bool:
    return (
        response.mode == "gemini"
        and response.status == "completed"
        and response.grounded
        and bool(response.citations)
        and not response.tool_proposals
        and response.pending_interrupt is None
        and response.cache is None
        and bool(response.answer.strip())
    )


class SemanticCacheService:
    """Guarded semantic cache backed by a versioned Qdrant collection and Redis values."""

    def __init__(
        self,
        *,
        settings: Settings,
        redis_cache: RedisCacheStore,
        qdrant_store: QdrantVectorStore,
        backend_transport: httpx2.AsyncBaseTransport | None = None,
    ) -> None:
        if settings.semantic_cache_similarity_threshold is None:
            raise ValueError("Semantic cache threshold is required.")
        self._settings = settings
        self._mode = settings.semantic_cache_mode
        self._threshold = float(settings.semantic_cache_similarity_threshold)
        self._redis = redis_cache
        self._qdrant = qdrant_store
        self._backend_transport = backend_transport
        self._policy = HOTEL_DOMAIN_POLICY_V1
        self._runtime_fingerprint = build_runtime_fingerprint(settings)
        self._collection = build_semantic_cache_collection_name(
            settings.semantic_cache_collection_prefix,
            settings.embedding_model_version,
            settings.embedding_dimensions,
        )
        self._collection_ready = False

    @property
    def mode(self) -> str:
        return self._mode

    # ------------------------------------------------------------------ plan

    def plan(self, request: AiRespondRequest) -> SemanticCachePlan | None:
        """Return the cache identity for an eligible turn, or None to bypass."""
        context = request.cache_context
        business_id = str(request.scope.business_id)
        if (
            context is None
            or not context.semantic_cache_allowed
            or business_id not in self._settings.semantic_cache_hotel_business_ids
        ):
            return None
        decision = evaluate_eligibility(
            request.conversation.user_message,
            domain_policy=self._policy,
            prior_messages_count=len(request.conversation.messages),
        )
        if not decision.eligible:
            logger.debug("semantic_cache bypass reason=%s", decision.reason)
            return None

        retrieve = _derive_trusted_retrieve_request(request, self._settings)
        scope = SemanticCacheScope(
            business_id=business_id,
            assistant_id=str(request.scope.assistant_id),
            assistant_version_id=str(request.scope.assistant_version_id),
            assistant_config_hash=build_assistant_config_hash(request),
            channel=request.scope.channel,
            knowledge_scopes=tuple(retrieve.allowed_knowledge_scopes),
            knowledge_location_scope=request.assistant.knowledge_location_scope,
            knowledge_location_ids=tuple(str(x) for x in (retrieve.location_ids or [])),
            runtime_fingerprint=self._runtime_fingerprint,
            domain_id=self._policy.domain_id,
            policy_version=self._policy.policy_version,
        )
        scope_hash = build_scope_hash(scope)
        normalized = normalize_query(request.conversation.user_message)
        return SemanticCachePlan(
            business_id=business_id,
            scope_hash=scope_hash,
            knowledge_epoch=context.knowledge_epoch,
            language=decision.language,
            normalized_query=normalized,
            entry_id=build_entry_id(
                scope_hash=scope_hash,
                knowledge_epoch=context.knowledge_epoch,
                language=decision.language,
                normalized_query=normalized,
            ),
        )

    # ---------------------------------------------------------------- lookup

    async def lookup(
        self, request: AiRespondRequest, plan: SemanticCachePlan, query_vector: list[float]
    ) -> SemanticLookupResult:
        """Bounded, fail-safe lookup. Never raises."""
        started = time.monotonic()
        try:
            result = await asyncio.wait_for(
                self._lookup(request, plan, query_vector),
                timeout=self._settings.semantic_cache_lookup_timeout_ms / 1000.0,
            )
        except Exception as exc:  # noqa: BLE001 - cache must never fail the turn
            logger.warning("semantic_cache lookup failed (%s)", type(exc).__name__)
            result = SemanticLookupResult(outcome="error")
        logger.info(
            "semantic_cache mode=%s outcome=%s similarity=%s lookup_ms=%d",
            self._mode,
            result.outcome,
            f"{result.similarity:.4f}" if result.similarity is not None else "-",
            int((time.monotonic() - started) * 1000),
        )
        return result

    async def _lookup(
        self, request: AiRespondRequest, plan: SemanticCachePlan, query_vector: list[float]
    ) -> SemanticLookupResult:
        hits = await self._qdrant.search_points(
            self._collection,
            query_vector,
            filter_body=build_semantic_cache_filter(
                business_id=plan.business_id,
                scope_hash=plan.scope_hash,
                knowledge_epoch=plan.knowledge_epoch,
                language=plan.language,
                now_epoch_seconds=int(time.time()),
            ),
            limit=self._settings.semantic_cache_max_candidates,
            score_threshold=self._threshold,
        )
        if not hits:
            return SemanticLookupResult(outcome="miss")

        query_signature = build_guard_signature(
            request.conversation.user_message, domain_policy=self._policy, language=plan.language  # type: ignore[arg-type]
        )
        outcome = "miss"
        for hit in hits:
            entry_id = hit.payload.get("entry_id")
            if not isinstance(entry_id, str):
                continue
            value = await self._redis.get_json(
                business_id=plan.business_id,
                namespace=SEMANTIC_CACHE_REDIS_NAMESPACE,
                version=f"e{plan.knowledge_epoch}",
                key=entry_id,
                validator=lambda raw: self._validate_value(raw, plan),
            )
            if value is None:
                outcome = "orphan"
                await self._delete_point(hit.id)
                continue
            seed_signature = build_guard_signature(
                value["question"], domain_policy=self._policy, language=plan.language  # type: ignore[arg-type]
            )
            if not query_signature.matches(seed_signature):
                outcome = "rejected_guard"
                continue
            citations = [AiCitation.model_validate(item) for item in value["citations"]]
            if not await self._citations_authorized(request, citations):
                outcome = "rejected_citations"
                continue
            return SemanticLookupResult(
                outcome="hit",
                similarity=round(hit.score, 4),
                response=AiRespondResponse(
                    contract_version="1.0",
                    request_id=request.request_id,
                    mode=value["mode"],
                    model=value["model"],
                    prompt_version=value["promptVersion"],
                    grounded=True,
                    status="completed",
                    answer=value["answer"],
                    citations=citations,
                    tool_proposals=[],
                    cache=AiCacheInfo(similarity=min(1.0, round(hit.score, 4))),
                    usage=AiUsageMetadata(
                        input_tokens=0, output_tokens=0, total_tokens=0, latency_ms=0
                    ),
                ),
            )
        return SemanticLookupResult(outcome=outcome, similarity=round(hits[0].score, 4))

    @staticmethod
    def _validate_value(raw: Any, plan: SemanticCachePlan) -> dict[str, Any] | None:
        if not isinstance(raw, dict):
            return None
        if (
            raw.get("v") != VALUE_SCHEMA_VERSION
            or raw.get("businessId") != plan.business_id
            or raw.get("scopeHash") != plan.scope_hash
            or raw.get("knowledgeEpoch") != plan.knowledge_epoch
            or raw.get("language") != plan.language
            or raw.get("mode") != "gemini"
            or not isinstance(raw.get("question"), str)
            or not isinstance(raw.get("model"), str)
            or not isinstance(raw.get("promptVersion"), str)
            or not isinstance(raw.get("answer"), str)
            or not raw["answer"].strip()
            or not isinstance(raw.get("citations"), list)
            or not raw["citations"]
        ):
            return None
        return raw

    async def _citations_authorized(
        self, request: AiRespondRequest, citations: list[AiCitation]
    ) -> bool:
        """Re-validate every cited chunk is still active, visible, and in scope in PostgreSQL."""
        retrieve = _derive_trusted_retrieve_request(request, self._settings)
        validated = await validate_candidates_with_backend(
            self._settings,
            retrieve,
            [
                # No version claim: Node.js requires the chunk to belong to the active version.
                {"documentId": c.source_id, "documentVersionId": None, "chunkId": c.chunk_id, "score": 1.0}
                for c in citations
            ],
            backend_transport=self._backend_transport,
        )
        by_chunk = {item.chunk_id: item.document_id for item in validated}
        return all(by_chunk.get(c.chunk_id) == c.source_id for c in citations)

    # ----------------------------------------------------------------- store

    async def store(
        self,
        request: AiRespondRequest,
        plan: SemanticCachePlan,
        query_vector: list[float],
        response: AiRespondResponse,
    ) -> bool:
        """Populate the cache after a fresh grounded answer. Never raises."""
        if not is_cacheable_response(response):
            return False
        try:
            return await self._store(plan, query_vector, response)
        except Exception as exc:  # noqa: BLE001
            logger.warning("semantic_cache store failed (%s)", type(exc).__name__)
            return False

    async def _store(
        self, plan: SemanticCachePlan, query_vector: list[float], response: AiRespondResponse
    ) -> bool:
        token = await self._redis.acquire_lock(
            business_id=plan.business_id,
            namespace=LOCK_NAMESPACE,
            version=f"e{plan.knowledge_epoch}",
            key=plan.entry_id,
            ttl_seconds=LOCK_TTL_SECONDS,
        )
        if token is None:
            return False  # Another writer owns this entry, or Redis is unavailable.
        try:
            # Knowledge may have changed while the answer was generated.
            if await self._fetch_knowledge_epoch(plan.business_id) != plan.knowledge_epoch:
                return False
            ttl = self._settings.semantic_cache_ttl_seconds
            written = await self._redis.set_json(
                business_id=plan.business_id,
                namespace=SEMANTIC_CACHE_REDIS_NAMESPACE,
                version=f"e{plan.knowledge_epoch}",
                key=plan.entry_id,
                value={
                    "v": VALUE_SCHEMA_VERSION,
                    "businessId": plan.business_id,
                    "scopeHash": plan.scope_hash,
                    "knowledgeEpoch": plan.knowledge_epoch,
                    "language": plan.language,
                    "question": plan.normalized_query,
                    "mode": response.mode,
                    "model": response.model,
                    "promptVersion": response.prompt_version,
                    "answer": response.answer,
                    "citations": [c.model_dump(by_alias=True) for c in response.citations],
                },
                ttl_seconds=ttl,
            )
            if not written:
                return False
            # Redis first, then Qdrant: a visible point always has (or had) a value.
            await self._ensure_collection(len(query_vector))
            await self._qdrant.upsert_points(
                self._collection,
                [
                    QdrantPoint(
                        id=build_point_id(plan.entry_id),
                        vector=query_vector,
                        payload={
                            "business_id": plan.business_id,
                            "scope_hash": plan.scope_hash,
                            "knowledge_epoch": plan.knowledge_epoch,
                            "language": plan.language,
                            "expires_at": int(time.time()) + ttl,
                            "entry_id": plan.entry_id,
                        },
                    )
                ],
            )
        finally:
            await self._redis.release_lock(
                business_id=plan.business_id,
                namespace=LOCK_NAMESPACE,
                version=f"e{plan.knowledge_epoch}",
                key=plan.entry_id,
                token=token,
            )
        await self._maybe_sweep(plan.business_id)
        return True

    async def _ensure_collection(self, dimensions: int) -> None:
        if not self._collection_ready:
            await self._qdrant.ensure_collection(
                self._collection, dimensions, payload_indexes=SEMANTIC_CACHE_PAYLOAD_INDEXES
            )
            self._collection_ready = True

    async def _delete_point(self, point_id: str) -> None:
        try:
            await self._qdrant.delete_points_by_filter(
                self._collection, filter_body={"must": [{"has_id": [point_id]}]}
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning("semantic_cache orphan delete failed (%s)", type(exc).__name__)

    async def _maybe_sweep(self, business_id: str) -> None:
        """At most once per interval per tenant: delete expired or stale-epoch points."""
        token = await self._redis.acquire_lock(
            business_id=business_id,
            namespace=SWEEP_NAMESPACE,
            version="v1",
            key="sweep",
            ttl_seconds=SWEEP_INTERVAL_SECONDS,
        )
        if token is None:
            return
        await self.sweep_expired(business_id)

    async def sweep_expired(self, business_id: str) -> None:
        try:
            await self._qdrant.delete_points_by_filter(
                self._collection,
                filter_body={
                    "must": [
                        {"key": "business_id", "match": {"value": business_id}},
                        {"key": "expires_at", "range": {"lte": int(time.time())}},
                    ]
                },
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning("semantic_cache sweep failed (%s)", type(exc).__name__)

    async def _fetch_knowledge_epoch(self, business_id: str) -> int | None:
        token = sign_worker_service_token(self._settings, scope="retrieval:validate")
        url = (
            f"{self._settings.backend_service_url}/api/v1/internal/retrieval/cache-epoch/"
            f"{uuid.UUID(business_id)}"
        )
        async with httpx2.AsyncClient(
            timeout=self._settings.backend_request_timeout_ms / 1000.0,
            transport=self._backend_transport,
            follow_redirects=False,
        ) as client:
            response = await client.get(
                url, headers={"Authorization": f"Bearer {token}", "Accept": "application/json"}
            )
        if response.status_code != 200:
            return None
        epoch = response.json().get("knowledgeEpoch")
        return epoch if isinstance(epoch, int) else None
