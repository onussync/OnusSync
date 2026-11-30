"""Semantic cache runtime tests: modes, bypass, guarded hits, isolation, invalidation, outages, and reuse."""

import asyncio
import math
import time
import unittest
import uuid
from typing import Any
from unittest.mock import AsyncMock, patch

import httpx2

from app.core.config import Settings
from app.integrations.qdrant_client import QdrantSearchHit
from app.modules.respond.schemas import AiRespondRequest, AiRespondResponse
from app.modules.respond.service import generate_ai_response
from app.modules.retrieval.schemas import AiRetrieveRequest
from app.modules.retrieval.service import perform_scoped_retrieval, precomputed_query_vector
from app.modules.semantic_cache.policy import HOTEL_DOMAIN_POLICY_V1, build_guard_signature
from app.modules.semantic_cache.service import SemanticCacheService

BUSINESS = "11111111-1111-4111-8111-111111111111"
OTHER_BUSINESS = "99999999-9999-4999-8999-999999999999"
DOC = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
CHUNK = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"


def make_settings(**overrides: Any) -> Settings:
    base: dict[str, Any] = {
        "internal_auth_secret": "test-internal-auth-secret-at-least-32-characters",
        "generation_mode": "gemini",
        "gemini_api_key": "test-gemini-key-0000",
        "backend_service_url": "http://backend.test",
        "embedding_dimensions": 128,
        "redis_enabled": True,
        "redis_url": "redis://127.0.0.1:6379/0",
        "semantic_cache_mode": "active",
        "semantic_cache_similarity_threshold": 0.88,
        "semantic_cache_business_ids": f"{BUSINESS},{OTHER_BUSINESS}",
    }
    base.update(overrides)
    return Settings(**base)


def make_request(
    message: str,
    *,
    business: str = BUSINESS,
    epoch: int | None = 1,
    allowed: bool = True,
    history: int = 0,
    channel: str = "playground",
    version: str = "33333333-3333-4333-8333-333333333333",
) -> AiRespondRequest:
    payload: dict[str, Any] = {
        "contractVersion": "1.0",
        "requestId": f"req_{uuid.uuid4().hex[:12]}",
        "deadlineAtMs": int(time.time() * 1000) + 30_000,
        "scope": {
            "businessId": business,
            "locationId": None,
            "assistantId": "22222222-2222-4222-8222-222222222222",
            "assistantVersionId": version,
            "conversationId": "44444444-4444-4444-8444-444444444444",
            "channel": channel,
            "actorType": "staff" if channel == "playground" else "visitor",
            "actorId": "55555555-5555-4555-8555-555555555555",
        },
        "assistant": {
            "displayName": "Hotel Helper",
            "systemInstructions": "Answer from hotel knowledge.",
            "fallbackMessage": "Sorry",
            "language": "en",
            "tone": "professional",
            "modelSettings": {"temperature": 0.2, "maxOutputTokens": 512, "maxContextMessages": 10},
            "allowedTools": [],
            "allowedKnowledgeScopes": ["public"],
            "knowledgeLocationScope": "business_wide",
            "knowledgeLocationIds": [],
        },
        "conversation": {
            "messages": [
                {"role": "user" if i % 2 == 0 else "assistant", "content": f"m{i}", "sequenceNumber": i + 1}
                for i in range(history)
            ],
            "userMessage": message,
        },
    }
    if epoch is not None:
        payload["cacheContext"] = {"knowledgeEpoch": epoch, "semanticCacheAllowed": allowed}
    return AiRespondRequest.model_validate(payload)


def grounded(request: AiRespondRequest, answer: str = "Check-in is at 14:00.", **extra: Any) -> AiRespondResponse:
    data: dict[str, Any] = {
        "request_id": request.request_id,
        "mode": "gemini",
        "model": "gemini-test",
        "prompt_version": "rag-v1",
        "grounded": True,
        "status": "completed",
        "answer": answer,
        "citations": [{"sourceId": DOC, "chunkId": CHUNK, "title": "hotel.txt"}],
        "usage": {"inputTokens": 100, "outputTokens": 20, "totalTokens": 120, "latencyMs": 900},
    }
    data.update(extra)
    return AiRespondResponse.model_validate(data)


class FakeRedis:
    def __init__(self) -> None:
        self.values: dict[tuple[str, ...], Any] = {}
        self.locks: dict[tuple[str, ...], str] = {}
        self.down = False

    async def get_json(self, *, business_id, namespace, version, key, validator):  # noqa: ANN001
        if self.down:
            return None
        raw = self.values.get((business_id, namespace, version, key))
        return None if raw is None else validator(raw)

    async def set_json(self, *, business_id, namespace, version, key, value, ttl_seconds):  # noqa: ANN001
        if self.down:
            return False
        self.values[(business_id, namespace, version, key)] = value
        return True

    async def acquire_lock(self, *, business_id, namespace, version, key, ttl_seconds):  # noqa: ANN001
        lock_key = (business_id, namespace, version, key)
        if self.down or lock_key in self.locks:
            return None
        self.locks[lock_key] = "token"
        return "token"

    async def release_lock(self, *, business_id, namespace, version, key, token):  # noqa: ANN001
        if self.locks.get((business_id, namespace, version, key)) == token:
            del self.locks[(business_id, namespace, version, key)]


def _matches(payload: dict[str, Any], filter_body: dict[str, Any]) -> bool:
    for clause in filter_body["must"]:
        if "has_id" in clause:
            continue
        value = payload.get(clause["key"])
        if "match" in clause and value != clause["match"]["value"]:
            return False
        bounds = clause.get("range", {})
        if "gt" in bounds and not value > bounds["gt"]:
            return False
        if "lte" in bounds and not value <= bounds["lte"]:
            return False
    return True


class FakeQdrant:
    def __init__(self) -> None:
        self.points: dict[str, tuple[list[float], dict[str, Any]]] = {}
        self.down = False
        self.searches = 0
        self.deleted_ids: list[str] = []

    async def ensure_collection(self, name, size, *, payload_indexes):  # noqa: ANN001
        return None

    async def upsert_points(self, name, points):  # noqa: ANN001
        for point in points:
            self.points[point.id] = (point.vector, point.payload)

    async def search_points(self, name, vector, *, filter_body, limit, score_threshold):  # noqa: ANN001
        self.searches += 1
        if self.down:
            raise RuntimeError("qdrant down")
        hits = []
        for point_id, (stored, payload) in self.points.items():
            if not _matches(payload, filter_body):
                continue
            score = sum(a * b for a, b in zip(vector, stored)) / (
                math.sqrt(sum(a * a for a in vector)) * math.sqrt(sum(b * b for b in stored))
            )
            if score >= score_threshold:
                hits.append(QdrantSearchHit(id=point_id, score=score, payload=payload))
        return sorted(hits, key=lambda h: h.score, reverse=True)[:limit]

    async def delete_points_by_filter(self, name, *, filter_body):  # noqa: ANN001
        for clause in filter_body["must"]:
            if "has_id" in clause:
                for point_id in clause["has_id"]:
                    self.deleted_ids.append(point_id)
                    self.points.pop(point_id, None)
                return
        for point_id in [p for p, (_, payload) in self.points.items() if _matches(payload, filter_body)]:
            del self.points[point_id]


class FakeBackend:
    """Node.js internal endpoints: candidate validation and knowledge epoch."""

    def __init__(self) -> None:
        self.epoch = 1
        self.authorized_chunks = {CHUNK}
        self.validate_calls = 0

    def handler(self, request: httpx2.Request) -> httpx2.Response:
        if request.url.path.startswith("/api/v1/internal/retrieval/cache-epoch/"):
            return httpx2.Response(200, json={"knowledgeEpoch": self.epoch})
        self.validate_calls += 1
        import json

        body = json.loads(request.content)
        results = [
            {
                "chunkId": c["chunkId"], "documentId": c["documentId"], "documentVersionId": DOC,
                "chunkIndex": 0, "score": 1.0, "chunkText": "Check-in 14:00", "title": "hotel.txt",
                "sourceFilename": "hotel.txt", "sourceType": "txt", "mimeType": "text/plain",
                "versionNumber": 1, "visibility": "public", "locationId": None, "chunkVersion": "chunk-v1",
                "headingPath": [], "charStart": 0, "charEnd": 10,
                "citation": {"documentId": c["documentId"], "documentVersionId": DOC, "chunkId": c["chunkId"],
                             "title": "hotel.txt", "sourceFilename": "hotel.txt", "versionNumber": 1,
                             "headingPath": []},
            }
            for c in body["candidates"]
            if c["chunkId"] in self.authorized_chunks
        ]
        return httpx2.Response(200, json={"results": results})


class FakeEmbedder:
    """Deterministic vectors: paraphrases map to the same base vector, others are orthogonal-ish."""

    model = "gemini-embedding-001"
    model_version = "embed-v1"
    dimensions = 128

    def __init__(self, vectors: dict[str, list[float]]) -> None:
        self.vectors = vectors
        self.calls = 0
        self.fail = False

    async def embed_query(self, query: str) -> list[float]:
        self.calls += 1
        if self.fail:
            raise RuntimeError("embedding unavailable")
        return self.vectors.get(query.strip(), _unit(hash(query) % 127 + 1))


def _unit(index: int, other: int | None = None, weight: float = 0.0) -> list[float]:
    vector = [0.0] * 128
    vector[index] = 1.0
    if other is not None:
        vector[other] = weight
    return vector


CHECKIN = _unit(1)
CHECKIN_PARAPHRASE = _unit(1, 2, 0.2)  # cosine ~0.98
PETS = _unit(5)
PETS_PROHIBITED = _unit(5, 6, 0.1)  # cosine ~0.995 (vector says "same"; guard must say no)


class Harness:
    def __init__(self, **settings_overrides: Any) -> None:
        self.settings = make_settings(**settings_overrides)
        self.redis = FakeRedis()
        self.qdrant = FakeQdrant()
        self.backend = FakeBackend()
        self.embedder = FakeEmbedder(
            {
                "What time is check-in?": CHECKIN,
                "When does check-in begin?": CHECKIN_PARAPHRASE,
                "What time is check-out?": CHECKIN_PARAPHRASE,
                "Are pets allowed?": PETS,
                "Are pets prohibited?": PETS_PROHIBITED,
            }
        )
        self.cache = SemanticCacheService(
            settings=self.settings,
            redis_cache=self.redis,  # type: ignore[arg-type]
            qdrant_store=self.qdrant,  # type: ignore[arg-type]
            backend_transport=httpx2.MockTransport(self.backend.handler),
        )
        self.pipeline = AsyncMock(side_effect=lambda req, *a, **k: grounded(req))

    def run(self, request: AiRespondRequest) -> AiRespondResponse:
        with patch("app.modules.respond.service._generate_ai_response", self.pipeline):
            return asyncio.run(
                generate_ai_response(
                    request, self.settings, None, self.embedder, semantic_cache=self.cache  # type: ignore[arg-type]
                )
            )


class ModeAndBypassTests(unittest.TestCase):
    def test_config_requires_threshold_businesses_and_dependencies(self) -> None:
        self.assertEqual(Settings(internal_auth_secret="x" * 40).semantic_cache_mode, "off")
        with self.assertRaisesRegex(ValueError, "THRESHOLD"):
            make_settings(semantic_cache_similarity_threshold=None)
        with self.assertRaisesRegex(ValueError, "BUSINESS_IDS"):
            make_settings(semantic_cache_business_ids="")
        with self.assertRaisesRegex(ValueError, "UUIDs"):
            make_settings(semantic_cache_business_ids="not-a-uuid")
        with self.assertRaisesRegex(ValueError, "requires AI_REDIS_ENABLED"):
            make_settings(redis_enabled=False)

    def test_ineligible_turns_bypass_without_embedding_or_lookup(self) -> None:
        h = Harness()
        cases = [
            make_request("What time is check-in?", epoch=None),
            make_request("What time is check-in?", allowed=False),
            make_request("What time is check-in?", business="77777777-7777-4777-8777-777777777777"),
            make_request("What time is check-in?", history=2),
            make_request("What time is my check-in?"),
            make_request("Book a Deluxe room"),
            make_request("Check-in time enna?"),
            make_request("Is breakfast served today?"),
        ]
        for request in cases:
            h.run(request)
        self.assertEqual(h.embedder.calls, 0)
        self.assertEqual(h.qdrant.searches, 0)
        self.assertEqual(h.pipeline.await_count, len(cases))
        self.assertEqual(h.redis.values, {})


class ActiveModeTests(unittest.TestCase):
    def test_miss_populates_then_paraphrase_hit_is_served_without_llm(self) -> None:
        h = Harness()
        first = h.run(make_request("What time is check-in?"))
        self.assertIsNone(first.cache)
        self.assertEqual(h.pipeline.await_count, 1)
        self.assertEqual(len(h.qdrant.points), 1)

        hit = h.run(make_request("When does check-in begin?"))
        self.assertEqual(h.pipeline.await_count, 1, "hit must not call the RAG/LLM pipeline")
        self.assertIsNotNone(hit.cache)
        self.assertGreaterEqual(hit.cache.similarity, 0.88)
        self.assertEqual(hit.answer, "Check-in is at 14:00.")
        self.assertEqual(hit.usage.total_tokens, 0)
        self.assertEqual(h.backend.validate_calls, 1, "citations re-authorized on every hit")
        self.assertEqual(h.embedder.calls, 2, "exactly one embedding per eligible turn")
        self.assertNotIn("cache", grounded(make_request("x" * 5)).model_dump(by_alias=True))

    def test_guard_blocks_high_similarity_hard_negatives(self) -> None:
        h = Harness()
        h.run(make_request("Are pets allowed?"))
        h.run(make_request("What time is check-in?"))
        for question in ("Are pets prohibited?", "What time is check-out?"):
            response = h.run(make_request(question))
            self.assertIsNone(response.cache, question)
        self.assertEqual(h.pipeline.await_count, 4)

    def test_isolation_by_tenant_epoch_channel_and_assistant_version(self) -> None:
        h = Harness()
        h.run(make_request("What time is check-in?"))
        variants = [
            make_request("When does check-in begin?", business=OTHER_BUSINESS),
            make_request("When does check-in begin?", epoch=2),
            make_request("When does check-in begin?", channel="visitor"),
            make_request("When does check-in begin?", version="66666666-6666-4666-8666-666666666666"),
        ]
        for request in variants:
            self.assertIsNone(h.run(request).cache)
        self.assertEqual(h.backend.validate_calls, 0)

    def test_unauthorized_citations_are_not_served(self) -> None:
        h = Harness()
        h.run(make_request("What time is check-in?"))
        h.backend.authorized_chunks = set()  # document deleted / visibility changed
        self.assertIsNone(h.run(make_request("When does check-in begin?")).cache)

    def test_orphan_point_without_redis_value_is_deleted(self) -> None:
        h = Harness()
        h.run(make_request("What time is check-in?"))
        h.redis.values.clear()  # TTL expiry / eviction
        self.assertIsNone(h.run(make_request("When does check-in begin?")).cache)
        self.assertEqual(len(h.qdrant.deleted_ids), 1, "orphan point deleted")
        self.assertEqual(len(h.qdrant.points), 1, "miss re-populates a fresh entry")

    def test_epoch_change_during_generation_skips_population(self) -> None:
        h = Harness()
        h.backend.epoch = 2  # knowledge changed while the answer was generated
        h.run(make_request("What time is check-in?"))
        self.assertEqual(h.qdrant.points, {})
        self.assertEqual(h.redis.values, {})

    def test_concurrent_writer_lock_and_non_cacheable_responses(self) -> None:
        h = Harness()
        plan = h.cache.plan(make_request("What time is check-in?"))
        assert plan is not None
        h.redis.locks[(BUSINESS, "semantic_ai_lock", "e1", plan.entry_id)] = "other-writer"
        h.run(make_request("What time is check-in?"))
        self.assertEqual(h.qdrant.points, {})
        h.redis.locks.clear()
        for extra in (
            {"status": "abstained", "grounded": False, "citations": []},
            {"tool_proposals": [{"toolName": "lookup_availability", "argumentsJson": "{}"}]},
        ):
            h.pipeline.side_effect = lambda req, *a, _e=extra, **k: grounded(req, **_e)
            h.run(make_request("What time is check-in?"))
        self.assertEqual(h.qdrant.points, {})

    def test_outages_fall_back_to_normal_rag(self) -> None:
        h = Harness()
        h.run(make_request("What time is check-in?"))
        h.qdrant.down = True
        self.assertIsNone(h.run(make_request("When does check-in begin?")).cache)
        h.qdrant.down = False
        h.redis.down = True
        self.assertIsNone(h.run(make_request("When does check-in begin?")).cache)
        h.redis.down = False
        h.embedder.fail = True
        self.assertIsNone(h.run(make_request("When does check-in begin?")).cache)
        self.assertEqual(h.pipeline.await_count, 4)


class ShadowModeTests(unittest.TestCase):
    def test_shadow_never_serves_and_adds_no_llm_calls(self) -> None:
        h = Harness(semantic_cache_mode="shadow")
        h.run(make_request("What time is check-in?"))
        with self.assertLogs("app.modules.semantic_cache.service", level="INFO") as logs:
            response = h.run(make_request("When does check-in begin?"))
        self.assertIsNone(response.cache)
        self.assertEqual(h.pipeline.await_count, 2, "exactly one pipeline (LLM) run per turn")
        self.assertTrue(any("mode=shadow outcome=hit" in line for line in logs.output))


class QueryVectorReuseTests(unittest.TestCase):
    def test_retrieval_reuses_precomputed_vector_for_same_query_only(self) -> None:
        settings = make_settings(semantic_cache_mode="off")
        embedder = FakeEmbedder({})
        payload = AiRetrieveRequest(
            requestId="req_reuse_000001",
            businessId=BUSINESS,
            allowedKnowledgeScopes=["public"],
            query="What time is check-in?",
            deadlineAtMs=int(time.time() * 1000) + 10_000,
        )
        qdrant = AsyncMock()
        qdrant.search_points.return_value = []

        async def run() -> None:
            with precomputed_query_vector("What time is check-in?", "embed-v1", CHECKIN):
                await perform_scoped_retrieval(payload, settings, embedding_adapter=embedder, qdrant_store=qdrant)  # type: ignore[arg-type]
            self.assertEqual(embedder.calls, 0)
            with precomputed_query_vector("Different question?", "embed-v1", CHECKIN):
                await perform_scoped_retrieval(payload, settings, embedding_adapter=embedder, qdrant_store=qdrant)  # type: ignore[arg-type]
            self.assertEqual(embedder.calls, 1)

        asyncio.run(run())


class EmbeddingFailureTests(unittest.TestCase):
    def test_rate_limited_semantic_embedding_is_not_repeated_by_rag_retrieval(self) -> None:
        from fastapi import HTTPException

        from app.integrations.gemini_embeddings import GeminiEmbeddingError

        h = Harness()
        h.embedder.fail = True
        failures: list[int] = []

        async def failing_embed(query: str) -> list[float]:
            h.embedder.calls += 1
            raise GeminiEmbeddingError("Gemini embedding API failed (status=429).", retryable=True)

        h.embedder.embed_query = failing_embed  # type: ignore[method-assign]
        qdrant = AsyncMock()

        async def pipeline(request: AiRespondRequest, *args: Any, **kwargs: Any) -> AiRespondResponse:
            payload = AiRetrieveRequest(
                requestId=request.request_id,
                businessId=str(request.scope.business_id),
                allowedKnowledgeScopes=["public"],
                query=request.conversation.user_message,
                deadlineAtMs=request.deadline_at_ms,
            )
            try:
                await perform_scoped_retrieval(payload, h.settings, embedding_adapter=h.embedder, qdrant_store=qdrant)  # type: ignore[arg-type]
            except HTTPException as exc:
                failures.append(exc.status_code)
            return grounded(request)

        h.pipeline.side_effect = pipeline
        h.run(make_request("What time is check-in?"))
        self.assertEqual(h.embedder.calls, 1, "one embedding request per turn, even on 429")
        self.assertEqual(failures, [502], "retrieval reports the reused embedding failure")
        qdrant.search_points.assert_not_awaited()


class IndependentHardNegativeTests(unittest.TestCase):
    """Pairs written for 09.02b, not used to build the hotel-v1 lexicon or the 09.02a dataset."""

    SEPARATED = [
        ("Is the gym open on Sundays?", "Is the gym open on Mondays?"),
        ("Is airport pickup free?", "Is airport pickup paid?"),
        ("Is breakfast served before 7 am?", "Is breakfast served before 9 am?"),
        ("Do Executive rooms have a bathtub?", "Do Deluxe rooms have a bathtub?"),
        ("Is the rooftop restaurant open?", "Is the rooftop restaurant closed?"),
        ("Are visitors allowed in guest rooms?", "Are visitors not allowed in guest rooms?"),
        ("Is there a minimum stay of two nights?", "Is there a minimum stay of three nights?"),
        ("Does the Family Suite have a kitchen?", "Does the Family Suite have a balcony?"),
        ("Is a security deposit required at check-in?", "Is a security deposit required at check-out?"),
        ("What is the late checkout charge after 2 pm?", "What is the late checkout charge after 4 pm?"),
        ("Are extra beds allowed for children?", "Are extra beds allowed for adults?"),
        ("Is the hotel wheelchair accessible?", "Is the hotel not wheelchair accessible?"),
        ("Can guests check in after midnight?", "Can guests check in before midnight?"),
        # Found live at RETRIEVAL_QUERY 0.8900 (>= 0.88); fixed by the hotel-v1.1 "visitor" concept.
        ("Is parking free for guests?", "Is parking free for visitors?"),
    ]
    # Known lexicon gaps: protection relies on the similarity threshold alone. Live
    # RETRIEVAL_QUERY scores (09.02b): cat/dog 0.8145, lobby/rooms 0.8410 (both < 0.88).
    KNOWN_GAPS = [
        ("Can I bring a cat?", "Can I bring a dog?"),
        ("Is Wi-Fi free in the lobby?", "Is Wi-Fi free in the rooms?"),
    ]

    def _same(self, a: str, b: str) -> bool:
        return build_guard_signature(a, domain_policy=HOTEL_DOMAIN_POLICY_V1).matches(
            build_guard_signature(b, domain_policy=HOTEL_DOMAIN_POLICY_V1)
        )

    def test_guard_separates_independent_hard_negatives(self) -> None:
        for a, b in self.SEPARATED:
            with self.subTest(a=a, b=b):
                self.assertFalse(self._same(a, b))

    def test_known_gaps_are_pinned(self) -> None:
        for a, b in self.KNOWN_GAPS:
            with self.subTest(a=a, b=b):
                self.assertTrue(self._same(a, b))


if __name__ == "__main__":
    unittest.main()
