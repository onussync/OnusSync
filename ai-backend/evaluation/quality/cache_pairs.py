"""Semantic-cache false-hit checks for labelled (seed, lookup) question pairs.

Reuses the production decision layers: ``evaluate_eligibility`` (both questions),
the tenant/scope/epoch/language/expiry filter from ``build_semantic_cache_filter``
(evaluated against the seed's production identity payload), guard signatures, and
the similarity threshold. Prediction and outcome labelling reuse the Step 09.02
harness (``predict``/``classify``) so both evaluations count hits the same way.
"""

from __future__ import annotations

from typing import Any

from app.integrations.gemini_embeddings import EmbeddingAdapter
from app.modules.semantic_cache.identity import build_scope_hash, build_semantic_cache_filter
from app.modules.semantic_cache.policy import (
    build_guard_signature,
    evaluate_eligibility,
    get_domain_policy,
)
from evaluation.quality.dataset import CachePair, QualityDataset
from evaluation.quality.providers import cosine, matches_filter
from evaluation.semantic_cache.metrics import Candidate, Observation, classify, predict
from evaluation.semantic_cache.run_threshold_eval import build_eval_scope

# Fixed clock so expiry filtering is deterministic.
EVAL_NOW_EPOCH_SECONDS = 1_800_000_000
CACHE_TTL_SECONDS = 600


async def _evaluate_pair(
    pair: CachePair, dataset: QualityDataset, embedding_adapter: EmbeddingAdapter, threshold: float
) -> dict[str, Any]:
    domain_id = pair.domain_id or dataset.tenants[pair.lookup.tenant].domain_id
    policy = get_domain_policy(domain_id)
    seed_decision = evaluate_eligibility(pair.seed.text, domain_policy=policy)
    lookup_decision = evaluate_eligibility(pair.lookup.text, domain_policy=policy)

    similarity: float | None = None
    guard_pass: bool | None = None
    isolation_ok: bool | None = None
    candidates: tuple[Candidate, ...] = ()
    # Only eligible seeds are ever written to the cache, and only eligible lookups read it.
    if policy is not None and seed_decision.eligible and lookup_decision.eligible:
        seed_scope = build_eval_scope(pair.seed.tenant, pair.seed.scope, policy)
        lookup_scope = build_eval_scope(pair.lookup.tenant, pair.lookup.scope, policy)
        seed_payload = {
            "business_id": seed_scope.business_id,
            "scope_hash": build_scope_hash(seed_scope),
            "knowledge_epoch": pair.seed.epoch,
            "language": seed_decision.language,
            "expires_at": EVAL_NOW_EPOCH_SECONDS + CACHE_TTL_SECONDS,
        }
        lookup_filter = build_semantic_cache_filter(
            business_id=lookup_scope.business_id,
            scope_hash=build_scope_hash(lookup_scope),
            knowledge_epoch=pair.lookup.epoch,
            language=lookup_decision.language,
            now_epoch_seconds=EVAL_NOW_EPOCH_SECONDS,
        )
        isolation_ok = matches_filter(seed_payload, lookup_filter)
        seed_vector = await embedding_adapter.embed_query(pair.seed.text)
        lookup_vector = await embedding_adapter.embed_query(pair.lookup.text)
        similarity = round(cosine(seed_vector, lookup_vector), 4)
        guard_pass = build_guard_signature(pair.seed.text, domain_policy=policy).matches(
            build_guard_signature(pair.lookup.text, domain_policy=policy)
        )
        if isolation_ok:  # Qdrant only returns seeds that pass the mandatory filter.
            candidates = (Candidate(f"{pair.id}:seed", similarity, guard_pass, True),)

    observation = Observation(
        lookup_id=pair.id,
        split="eval",
        category="cache_pair",
        expected_seed=f"{pair.id}:seed" if pair.expected_hit else None,
        eligible=lookup_decision.eligible,
        candidates=candidates,
    )
    predicted = predict(observation, threshold, use_guard=True)
    return {
        "id": pair.id,
        "seed_tenant": pair.seed.tenant,
        "lookup_tenant": pair.lookup.tenant,
        "domain_id": domain_id,
        "seed_eligibility": seed_decision.reason,
        "lookup_eligibility": lookup_decision.reason,
        "isolation_ok": isolation_ok,
        "guard_pass": guard_pass,
        "similarity": similarity,
        "expected_hit": pair.expected_hit,
        "predicted_hit": predicted is not None,
        "outcome": classify(observation.expected_seed, predicted),
        # A negative that only the similarity threshold keeps out of the cache.
        "similarity_only_negative": (
            not pair.expected_hit and bool(isolation_ok) and bool(guard_pass) and lookup_decision.eligible
        ),
    }


async def evaluate_cache_pairs(
    dataset: QualityDataset, embedding_adapter: EmbeddingAdapter, threshold: float
) -> dict[str, Any]:
    rows = [await _evaluate_pair(pair, dataset, embedding_adapter, threshold) for pair in dataset.cache_pairs]
    expected = [r for r in rows if r["expected_hit"]]
    false_hits = [r["id"] for r in rows if r["outcome"] == "FP"]
    return {
        "pairs": rows,
        "threshold": threshold,
        "evaluated": len(rows),
        "expected_hits": len(expected),
        "hits": sum(r["predicted_hit"] for r in rows),
        "false_hits": len(false_hits),
        "false_hit_ids": false_hits,
        "hit_recall": round(sum(r["outcome"] == "TP" for r in expected) / len(expected), 4) if expected else None,
        "similarity_only_negative_ids": [r["id"] for r in rows if r["similarity_only_negative"]],
        "cross_tenant_hits": sum(
            r["predicted_hit"] and r["seed_tenant"] != r["lookup_tenant"] for r in rows
        ),
    }
