"""Semantic cache identity: scope hashing, deterministic IDs, collection naming, and Qdrant filters.

Every field that changes what a correct cached answer looks like is part of the
identity. Tenant, knowledge epoch, language, and expiry are stored as indexed
Qdrant payload fields and enforced as mandatory filters; the remaining
dimensions are folded into ``scope_hash``.
"""

from __future__ import annotations

import hashlib
import json
import uuid
from dataclasses import dataclass
from typing import Any

from app.integrations.qdrant_client import build_versioned_collection_name

SEMANTIC_CACHE_REDIS_NAMESPACE = "semantic_ai"
DEFAULT_SEMANTIC_CACHE_COLLECTION_PREFIX = "onussync_semcache"
_POINT_ID_NAMESPACE = uuid.uuid5(uuid.NAMESPACE_URL, "onussync:semantic-cache:v1")

SEMANTIC_CACHE_PAYLOAD_INDEXES: tuple[tuple[str, dict[str, Any] | str], ...] = (
    ("business_id", {"type": "keyword", "is_tenant": True}),
    ("scope_hash", "keyword"),
    ("knowledge_epoch", "integer"),
    ("language", "keyword"),
    ("expires_at", "integer"),
)


@dataclass(frozen=True)
class SemanticCacheScope:
    """Authoritative request scope that a cached answer is valid for."""

    business_id: str
    assistant_id: str
    assistant_version_id: str
    assistant_config_hash: str
    channel: str
    knowledge_scopes: tuple[str, ...]
    knowledge_location_scope: str
    knowledge_location_ids: tuple[str, ...]
    runtime_fingerprint: str
    domain_id: str
    policy_version: str


def build_scope_hash(scope: SemanticCacheScope) -> str:
    """Hash all non-filter identity dimensions into one stable keyword."""
    canonical = json.dumps(
        {
            "businessId": scope.business_id,
            "assistantId": scope.assistant_id,
            "assistantVersionId": scope.assistant_version_id,
            "assistantConfigHash": scope.assistant_config_hash,
            "channel": scope.channel,
            "knowledgeScopes": sorted(set(scope.knowledge_scopes)),
            "knowledgeLocationScope": scope.knowledge_location_scope,
            "knowledgeLocationIds": sorted(set(scope.knowledge_location_ids)),
            "runtimeFingerprint": scope.runtime_fingerprint,
            "domainId": scope.domain_id,
            "policyVersion": scope.policy_version,
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def build_entry_id(*, scope_hash: str, knowledge_epoch: int, language: str, normalized_query: str) -> str:
    """Deterministic entry ID so concurrent writers of the same question converge."""
    material = f"{scope_hash}|{knowledge_epoch}|{language}|{normalized_query}"
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


def build_point_id(entry_id: str) -> str:
    """Deterministic UUIDv5 Qdrant point ID derived from the entry ID."""
    return str(uuid.uuid5(_POINT_ID_NAMESPACE, entry_id))


def build_semantic_cache_collection_name(
    prefix: str, embedding_model_version: str, dimensions: int
) -> str:
    """Versioned cache-vector collection, separate from knowledge chunk collections."""
    return build_versioned_collection_name(prefix, embedding_model_version, dimensions)


def build_semantic_cache_filter(
    *,
    business_id: str,
    scope_hash: str,
    knowledge_epoch: int,
    language: str,
    now_epoch_seconds: int,
) -> dict[str, Any]:
    """Mandatory tenant, scope, epoch, language, and non-expired filter for cache lookups."""
    return {
        "must": [
            {"key": "business_id", "match": {"value": business_id}},
            {"key": "scope_hash", "match": {"value": scope_hash}},
            {"key": "knowledge_epoch", "match": {"value": knowledge_epoch}},
            {"key": "language", "match": {"value": language}},
            {"key": "expires_at", "range": {"gt": now_epoch_seconds}},
        ]
    }
