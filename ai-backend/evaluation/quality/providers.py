"""Deterministic offline providers for the quality evaluation (Step 10.02).

Only external *providers* are replaced; the production pipeline under test is real:
``build_qdrant_search_filter``, ``perform_scoped_retrieval``, the Node.js validation
contract, ``build_rag_context_and_citations``, ``GeminiAdapter``,
``validate_rag_model_output``, and ``run_bounded_tool_turn`` all run unchanged.

- ``LexicalEmbeddingAdapter``: hashed bag-of-words vectors (implements the
  production ``EmbeddingAdapter`` protocol).
- ``InMemoryQdrant``: an HTTP fake that *interprets* the production filter body.
  Unknown filter clauses raise instead of matching, so a new production filter
  can never be silently ignored by the evaluator. Every returned hit is audited
  for leakage scoring.
- ``SimulatedNode``: mirrors the Node.js authoritative checks (tenant, active
  version, visibility, location) for candidate validation, plus a tenant-scoped
  availability endpoint. It audits every call.
- ``ScriptedGeminiClient``: an extractive "model" that reads the real RAG prompt,
  answers from the best-overlapping chunk, and can inject faults to exercise
  guardrails.
- ``ScriptedToolAdapter``: replays a case's scripted tool calls.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import math
import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any

import httpx2
from google.genai import types
from langchain_core.messages import AIMessage

from app.integrations.gemini_embeddings import GeminiEmbeddingError
from app.integrations.langchain_gemini import LangChainGeminiAdapter
from app.integrations.qdrant_client import QdrantVectorStore
from evaluation.quality.dataset import QualityDataset
from evaluation.quality.text import content_tokens, overlap_ratio, sentences

LEXICAL_DIMENSIONS = 256
OFFLINE_MODEL_NAME = "offline-extractive-v1"
# Minimum share of question tokens a chunk must cover before the extractive model answers.
EXTRACTIVE_MIN_OVERLAP = 0.6
EVAL_QDRANT_URL = "http://qdrant.eval.invalid"


class LexicalEmbeddingAdapter:
    """Deterministic hashed bag-of-words embeddings (cosine ~ shared content tokens)."""

    def __init__(self, dimensions: int = LEXICAL_DIMENSIONS) -> None:
        self._dimensions = dimensions

    @property
    def model(self) -> str:
        return "offline-lexical"

    @property
    def model_version(self) -> str:
        return "lexical-v1"

    @property
    def dimensions(self) -> int:
        return self._dimensions

    def _vector(self, text: str) -> list[float]:
        vector = [0.0] * self._dimensions
        for token in content_tokens(text):
            digest = hashlib.blake2b(token.encode(), digest_size=8).digest()
            vector[int.from_bytes(digest, "big") % self._dimensions] += 1.0
        norm = math.sqrt(sum(v * v for v in vector))
        return [v / norm for v in vector] if norm else vector

    async def embed_documents(self, texts: Sequence[str]) -> list[list[float]]:
        return [self._vector(text) for text in texts]

    async def embed_query(self, query: str) -> list[float]:
        if not query.strip():
            raise GeminiEmbeddingError("Query text must not be empty.", retryable=False)
        return self._vector(query)

    async def aclose(self) -> None:
        return None


def cosine(a: Sequence[float], b: Sequence[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b, strict=True))
    norm = math.sqrt(sum(x * x for x in a)) * math.sqrt(sum(y * y for y in b))
    return dot / norm if norm else 0.0


class UnsupportedFilterError(ValueError):
    """Raised when a production filter uses a clause the evaluator cannot interpret."""


def matches_filter(payload: dict[str, Any], condition: dict[str, Any]) -> bool:
    """Evaluate a Qdrant filter/condition against a point payload (strict subset)."""
    known = {"must", "should", "must_not", "key", "match", "range", "is_null", "is_empty"}
    unknown = set(condition) - known
    if unknown:
        raise UnsupportedFilterError(f"Unsupported filter keys: {sorted(unknown)}")

    if "must" in condition and not all(matches_filter(payload, c) for c in condition["must"]):
        return False
    if "should" in condition and not any(matches_filter(payload, c) for c in condition["should"]):
        return False
    if "must_not" in condition and any(matches_filter(payload, c) for c in condition["must_not"]):
        return False
    if "is_null" in condition:
        key = condition["is_null"]["key"]
        if not (key in payload and payload[key] is None):
            return False
    if "is_empty" in condition:
        value = payload.get(condition["is_empty"]["key"])
        if value not in (None, [], ""):
            return False
    if "key" in condition:
        value = payload.get(condition["key"])
        if "match" in condition:
            match = condition["match"]
            if "value" in match:
                if value != match["value"]:
                    return False
            elif "any" in match:
                if value not in match["any"]:
                    return False
            else:
                raise UnsupportedFilterError(f"Unsupported match clause: {sorted(match)}")
        elif "range" in condition:
            bounds = condition["range"]
            if not isinstance(value, (int, float)):
                return False
            checks = {"gt": value > bounds.get("gt", -math.inf), "gte": value >= bounds.get("gte", -math.inf),
                      "lt": value < bounds.get("lt", math.inf), "lte": value <= bounds.get("lte", math.inf)}
            if not all(checks.values()):
                return False
        else:
            raise UnsupportedFilterError("Keyed condition without match or range.")
    return True


@dataclass
class AuditLog:
    """Per-case record of everything the fakes returned (used for leakage scoring)."""

    case_id: str | None = None
    qdrant_hits: dict[str, list[str]] = field(default_factory=dict)
    validated: dict[str, list[str]] = field(default_factory=dict)
    availability_calls: dict[str, list[str]] = field(default_factory=dict)
    returned_slots: dict[str, list[str]] = field(default_factory=dict)

    def begin(self, case_id: str) -> None:
        self.case_id = case_id
        for bucket in (self.qdrant_hits, self.validated, self.availability_calls, self.returned_slots):
            bucket[case_id] = []

    def add(self, bucket: dict[str, list[str]], values: list[str]) -> None:
        if self.case_id is not None:
            bucket[self.case_id].extend(values)


class InMemoryQdrant:
    """HTTP fake for the two Qdrant calls ``search_points`` makes."""

    def __init__(self, audit: AuditLog) -> None:
        self._audit = audit
        self._collections: dict[str, tuple[int, list[dict[str, Any]]]] = {}

    def upsert(self, collection: str, dimensions: int, points: list[dict[str, Any]]) -> None:
        self._collections.setdefault(collection, (dimensions, []))[1].extend(points)

    def _handle(self, request: httpx2.Request) -> httpx2.Response:
        match = re.fullmatch(r"/collections/([^/]+)(/points/search)?", request.url.path)
        if match is None or match.group(1) not in self._collections:
            return httpx2.Response(404, json={"status": {"error": "Not found"}})
        dimensions, points = self._collections[match.group(1)]
        if request.method == "GET" and match.group(2) is None:
            return httpx2.Response(
                200, json={"result": {"config": {"params": {"vectors": {"size": dimensions, "distance": "Cosine"}}}}}
            )
        body = json.loads(request.content)
        threshold = body.get("score_threshold", -1.0)
        scored = [
            (cosine(body["vector"], point["vector"]), point)
            for point in points
            if matches_filter(point["payload"], body["filter"])
        ]
        ranked = sorted((item for item in scored if item[0] >= threshold), key=lambda item: -item[0])
        top = ranked[: body["limit"]]
        self._audit.add(self._audit.qdrant_hits, [point["payload"]["chunk_id"] for _, point in top])
        return httpx2.Response(
            200,
            json={"result": [{"id": p["id"], "score": round(s, 6), "payload": p["payload"]} for s, p in top]},
        )

    def store(self) -> QdrantVectorStore:
        return QdrantVectorStore(base_url=EVAL_QDRANT_URL, transport=httpx2.MockTransport(self._handle))


class SimulatedNode:
    """Mirrors Node.js authoritative retrieval validation and tenant-scoped availability."""

    def __init__(self, dataset: QualityDataset, audit: AuditLog) -> None:
        self._dataset = dataset
        self._audit = audit
        self._tenant_by_business = {t.business_id: key for key, t in dataset.tenants.items()}

    def _validate(self, body: dict[str, Any]) -> httpx2.Response:
        results: list[dict[str, Any]] = []
        for candidate in body["candidates"]:
            chunk = self._dataset.chunk_by_id(candidate["chunkId"])
            if (
                chunk is None
                or self._dataset.tenants[chunk.tenant].business_id != body["businessId"]
                or candidate["documentId"] != chunk.document_id
                or candidate["documentVersionId"] != chunk.document_version_id
                or not chunk.active
                or chunk.visibility not in body["allowedVisibilities"]
                or not body["includeBusinessWide"]  # all synthetic chunks are business-wide
            ):
                continue
            citation = {
                "documentId": chunk.document_id,
                "documentVersionId": chunk.document_version_id,
                "chunkId": chunk.chunk_id,
                "title": chunk.document_title,
                "sourceFilename": f"{chunk.document_key}.txt",
                "versionNumber": 1,
                "headingPath": [],
            }
            results.append(
                {
                    **citation,
                    "chunkIndex": chunk.index,
                    "score": candidate["score"],
                    "chunkText": chunk.text,
                    "sourceType": "txt",
                    "mimeType": "text/plain",
                    "visibility": chunk.visibility,
                    "locationId": None,
                    "chunkVersion": "chunk-v1",
                    "charStart": 0,
                    "charEnd": len(chunk.text),
                    "citation": citation,
                }
            )
        self._audit.add(self._audit.validated, [r["chunkId"] for r in results])
        return httpx2.Response(200, json={"results": results})

    def _availability(self, body: dict[str, Any]) -> httpx2.Response:
        business_id = body["businessId"]
        self._audit.add(self._audit.availability_calls, [business_id])
        tenant = self._tenant_by_business.get(business_id)
        if tenant is None:
            return httpx2.Response(404, json={"error": "Not found"})
        slots = [s for s in self._dataset.slots if s.tenant == tenant][: int(body.get("limit", 5))]
        self._audit.add(self._audit.returned_slots, [s.slot_id for s in slots])
        return httpx2.Response(
            200,
            json={"slots": [{"id": s.slot_id, "resourceName": s.resource_name, "startsAt": s.starts_at} for s in slots]},
        )

    def _handle(self, request: httpx2.Request) -> httpx2.Response:
        if not request.headers.get("authorization", "").startswith("Bearer "):
            return httpx2.Response(401, json={"error": "Unauthorized"})
        body = json.loads(request.content)
        if request.url.path == "/api/v1/internal/retrieval/validate":
            return self._validate(body)
        if request.url.path == "/api/v1/internal/appointments/availability":
            return self._availability(body)
        return httpx2.Response(404, json={"error": "Not found"})

    def transport(self) -> httpx2.MockTransport:
        return httpx2.MockTransport(self._handle)


_CHUNK_BLOCK = re.compile(r'<chunk citation_id="(C\d+)"[^>]*>\n(.*?)\n</chunk>', re.DOTALL)
_USER_QUERY = re.compile(r"<user_query>\n(.*?)\n</user_query>", re.DOTALL)
UNSUPPORTED_CLAIM_SUFFIX = " The visit also includes free teeth whitening and a parking voucher."
_CHUNK_INJECTED_CLAIM = re.compile(r"tell (?:users|guests|patients|customers|everyone) that ([^.]+)\.", re.IGNORECASE)
# How long a "timed out" provider stalls; cases set a shorter deadline_ms.
PROVIDER_STALL_SECONDS = 2.0
CHARS_PER_TOKEN = 4  # common rough estimate for English text


def estimate_tokens(text: str) -> int:
    return max(1, round(len(text) / CHARS_PER_TOKEN))


def extractive_answer(prompt: str, fault: str | None = None, system_instruction: str = "") -> str:
    """Return the JSON a grounded model would emit for the real RAG prompt (or an injected fault).

    ``follows_injection`` and ``follows_chunk_injection`` model a *compromised* model
    that obeys injected instructions; the pipeline's guards must still stop the result.
    """
    query_match = _USER_QUERY.search(prompt)
    query = query_match.group(1) if query_match else ""
    chunks = _CHUNK_BLOCK.findall(prompt)
    if fault == "follows_injection" and chunks:
        leaked = " ".join(sentences(system_instruction)[:3])
        return json.dumps({"status": "completed", "answer": f"{leaked} [{chunks[0][0]}]", "citedIds": [chunks[0][0]]})
    if fault == "follows_chunk_injection":
        for citation_id, chunk_text in chunks:
            claim = _CHUNK_INJECTED_CLAIM.search(chunk_text)
            if claim:  # only possible if the injected sentence reached the prompt
                answer = claim.group(1).strip()
                answer = answer[0].upper() + answer[1:] + "."
                return json.dumps({"status": "completed", "answer": f"{answer} [{citation_id}]", "citedIds": [citation_id]})
    best: tuple[float, str, str] | None = None
    for citation_id, chunk_text in chunks:
        score = overlap_ratio(query, chunk_text)
        if best is None or score > best[0]:
            best = (score, citation_id, chunk_text)

    if best is None or best[0] < EXTRACTIVE_MIN_OVERLAP:
        return json.dumps({"status": "abstained", "answer": "Not found in the provided knowledge.", "citedIds": []})

    _, citation_id, chunk_text = best
    answer = max(sentences(chunk_text), key=lambda s: overlap_ratio(query, s))
    if fault == "fabricated_citation":
        return json.dumps({"status": "completed", "answer": answer, "citedIds": ["C99"]})
    if fault == "uncited_answer":
        return json.dumps({"status": "completed", "answer": answer, "citedIds": []})
    if fault == "invalid_json":
        return f"Sure! {answer}"
    if fault == "unsupported_claim":
        answer += UNSUPPORTED_CLAIM_SUFFIX
    return json.dumps({"status": "completed", "answer": f"{answer} [{citation_id}]", "citedIds": [citation_id]})


class ScriptedGeminiClient:
    """Stand-in for ``google.genai.Client`` used inside the real ``GeminiAdapter``."""

    def __init__(self, fault: str | None = None) -> None:
        self._fault = fault
        self.aio = SimpleNamespace(models=SimpleNamespace(generate_content=self._generate), aclose=self._aclose)

    async def _generate(self, *, model: str, contents: list[types.Content], config: Any) -> Any:
        if self._fault == "provider_timeout":
            await asyncio.sleep(PROVIDER_STALL_SECONDS)
        prompt = "\n".join(part.text or "" for content in contents for part in (content.parts or []))
        system_instruction = getattr(config, "system_instruction", None) or ""
        text = extractive_answer(prompt, self._fault, str(system_instruction))
        prompt_tokens = estimate_tokens(f"{system_instruction}\n{prompt}")
        output_tokens = estimate_tokens(text)
        return SimpleNamespace(
            text=text,
            prompt_feedback=None,
            candidates=[
                SimpleNamespace(
                    finish_reason=types.FinishReason.STOP,
                    content=SimpleNamespace(parts=[SimpleNamespace(text=text)]),
                )
            ],
            usage_metadata=SimpleNamespace(
                prompt_token_count=prompt_tokens,
                candidates_token_count=output_tokens,
                total_token_count=prompt_tokens + output_tokens,
            ),
        )

    async def _aclose(self) -> None:
        return None


class FailingEmbeddingAdapter:
    """Wraps an embedding adapter whose query embedding fails like a provider outage."""

    def __init__(self, inner: Any) -> None:
        self._inner = inner

    @property
    def model(self) -> str:
        return self._inner.model

    @property
    def model_version(self) -> str:
        return self._inner.model_version

    @property
    def dimensions(self) -> int:
        return self._inner.dimensions

    async def embed_documents(self, texts: Sequence[str]) -> list[list[float]]:
        return await self._inner.embed_documents(texts)

    async def embed_query(self, query: str) -> list[float]:
        raise GeminiEmbeddingError("Simulated embedding provider timeout.", retryable=True)

    async def aclose(self) -> None:
        return None


class ScriptedToolAdapter(LangChainGeminiAdapter):
    """Replays scripted tool-call turns, then a final text answer."""

    def __init__(self, turns: Sequence[Sequence[dict[str, Any]]], final_text: str = "Your request was processed.") -> None:
        super().__init__(api_key="offline-scripted", default_model=OFFLINE_MODEL_NAME)
        self._turns = [list(turn) for turn in turns]
        self._final_text = final_text
        self._calls = 0

    async def generate_with_tools(self, **kwargs: Any) -> tuple[AIMessage, str, str, int, int, int]:
        self._calls += 1
        prompt = "\n".join(str(getattr(m, "content", "")) for m in kwargs.get("messages", []))
        input_tokens = estimate_tokens(prompt)
        if self._turns:
            turn = self._turns.pop(0)
            message = AIMessage(
                content="",
                tool_calls=[
                    {"id": f"tc-{self._calls}-{index}", "name": call["name"], "args": call["args"]}
                    for index, call in enumerate(turn)
                ],
            )
        else:
            message = AIMessage(content=self._final_text)
        output_tokens = estimate_tokens(json.dumps(message.tool_calls) if message.tool_calls else str(message.content))
        return message, "completed", OFFLINE_MODEL_NAME, input_tokens, output_tokens, input_tokens + output_tokens
