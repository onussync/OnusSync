"""Reproducible semantic cache threshold evaluation with real Gemini embeddings and Qdrant.

Usage (from ``ai-backend/``)::

    .venv/bin/python -m evaluation.semantic_cache.run_threshold_eval

What it does:

1. Loads and validates the labelled dataset (split leakage rules enforced).
2. Applies the production eligibility policy (``hospitality.hotel`` / ``hotel-v1``).
3. Embeds seeds and policy-eligible lookups with ``RETRIEVAL_QUERY`` and
   ``SEMANTIC_SIMILARITY`` via the existing Gemini adapter (vectors are cached
   in a gitignored ``.cache/`` file so reruns do not repeat API calls).
4. Upserts seeds into temporary, versioned Qdrant collections (one per task type
   and split) with production identity payloads, then searches every lookup
   through the production tenant/scope/epoch/language/expiry filter.
5. Sweeps thresholds with and without guard signatures, applies the
   pre-registered selection rule, and writes JSON + Markdown summaries.

Temporary collections are deleted at the end unless ``--keep-collections``.
No raw vectors, credentials, or prompts are written to the results directory.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import math
import secrets
import sys
import time
import uuid
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.core.config import Settings
from app.integrations.gemini_embeddings import GeminiEmbeddingAdapter, GeminiEmbeddingError
from app.integrations.qdrant_client import QdrantPoint, QdrantVectorStore
from app.modules.semantic_cache.identity import (
    SEMANTIC_CACHE_PAYLOAD_INDEXES,
    SemanticCacheScope,
    build_entry_id,
    build_point_id,
    build_scope_hash,
    build_semantic_cache_collection_name,
    build_semantic_cache_filter,
)
from app.modules.semantic_cache.policy import (
    HOTEL_DOMAIN_POLICY_V1,
    DomainCachePolicy,
    EligibilityDecision,
    GuardSignature,
    build_guard_signature,
    detect_language,
    evaluate_eligibility,
    normalize_query,
)
from evaluation.semantic_cache.dataset import (
    EvaluationDataset,
    LookupRecord,
    SeedRecord,
    load_dataset,
)
from evaluation.semantic_cache.metrics import (
    THRESHOLD_GRID,
    Candidate,
    Observation,
    decide,
    predict,
    evaluate,
    isolation_violations,
    per_category,
    select_threshold,
    sweep,
)

EVAL_DIR = Path(__file__).resolve().parent
DEFAULT_DATASET = EVAL_DIR / "datasets" / "hotel_semantic_cache_v1.jsonl"
DEFAULT_OUTPUT_DIR = EVAL_DIR / "results"
DEFAULT_VECTOR_CACHE = EVAL_DIR / ".cache" / "embeddings_v1.json"
TASK_TYPES = ("RETRIEVAL_QUERY", "SEMANTIC_SIMILARITY")
SEARCH_LIMIT = 5
BATCH_CHECK_SAMPLE = 3
RESULT_BASENAME = "threshold_eval_v1"


# ---------------------------------------------------------------------------
# Synthetic identity fixtures
# ---------------------------------------------------------------------------


def _eval_uuid(label: str) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"onussync-eval:semantic-cache:{label}"))


def build_eval_scope(tenant: str, scope: str, policy: DomainCachePolicy) -> SemanticCacheScope:
    """Deterministic synthetic scope; variants change exactly one identity dimension."""
    channel = "visitor" if scope == "visitor_channel" else "playground"
    knowledge_scopes = ("public",) if scope == "visitor_channel" else ("public", "staff_only")
    version_label = "v2" if scope == "assistant_v2" else "v1"
    return SemanticCacheScope(
        business_id=_eval_uuid(f"tenant:{tenant}"),
        assistant_id=_eval_uuid(f"assistant:{tenant}"),
        assistant_version_id=_eval_uuid(f"assistant:{tenant}:{version_label}"),
        assistant_config_hash=hashlib.sha256(f"config:{tenant}".encode()).hexdigest(),
        channel=channel,
        knowledge_scopes=knowledge_scopes,
        knowledge_location_scope="business_wide",
        knowledge_location_ids=(),
        runtime_fingerprint="eval-runtime-fingerprint",
        domain_id=policy.domain_id,
        policy_version=policy.policy_version,
    )


# ---------------------------------------------------------------------------
# Embedding cache (gitignored; never written to the results directory)
# ---------------------------------------------------------------------------


class VectorCache:
    """JSON-file cache of question vectors keyed by model, dimensions, task, and text."""

    def __init__(self, path: Path, *, model: str, dimensions: int) -> None:
        self._path = path
        self._model = model
        self._dimensions = dimensions
        self._vectors: dict[str, list[float]] = {}
        self.cumulative_api_calls = 0
        if path.exists():
            data = json.loads(path.read_text(encoding="utf-8"))
            if data.get("model") == model and data.get("dimensions") == dimensions:
                self._vectors = data.get("vectors", {})
                self.cumulative_api_calls = int(data.get("api_calls_total", 0))

    def key(self, task_type: str, text: str) -> str:
        material = f"{self._model}|{self._dimensions}|{task_type}|{text.strip()}"
        return hashlib.sha256(material.encode("utf-8")).hexdigest()

    def get(self, task_type: str, text: str) -> list[float] | None:
        return self._vectors.get(self.key(task_type, text))

    def put(self, task_type: str, text: str, vector: list[float]) -> None:
        self._vectors[self.key(task_type, text)] = vector

    def save(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "model": self._model,
            "dimensions": self._dimensions,
            "api_calls_total": self.cumulative_api_calls,
            "vectors": self._vectors,
        }
        self._path.write_text(json.dumps(payload), encoding="utf-8")


def cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b, strict=True))
    norm = math.sqrt(sum(x * x for x in a)) * math.sqrt(sum(y * y for y in b))
    return dot / norm if norm else 0.0


# ---------------------------------------------------------------------------
# Evaluation steps
# ---------------------------------------------------------------------------


def evaluate_policy(
    dataset: EvaluationDataset, policy: DomainCachePolicy
) -> tuple[dict[str, EligibilityDecision], dict[str, EligibilityDecision], dict[str, Any]]:
    """Run the production eligibility policy (and shadow language mode) over the dataset."""
    main: dict[str, EligibilityDecision] = {}
    shadow: dict[str, EligibilityDecision] = {}
    confusion = Counter()
    mismatches: list[dict[str, Any]] = []
    leaks: list[dict[str, Any]] = []
    language_errors: list[dict[str, str]] = []

    for lookup in dataset.lookups:
        decision = evaluate_eligibility(lookup.text, domain_policy=policy)
        main[lookup.id] = decision
        if lookup.has_shadow:
            shadow[lookup.id] = evaluate_eligibility(
                lookup.text, domain_policy=policy, allow_unvalidated_languages=True
            )
        expected = lookup.expected_eligible
        confusion[(expected, decision.eligible)] += 1
        if expected != decision.eligible:
            row = {
                "id": lookup.id,
                "text": lookup.text,
                "category": lookup.category,
                "expected_eligible": expected,
                "predicted_reason": decision.reason,
            }
            mismatches.append(row)
            if not expected and decision.eligible:
                leaks.append(row)
        detected = detect_language(lookup.text)
        if detected != lookup.lang:
            language_errors.append({"id": lookup.id, "labelled": lookup.lang, "detected": detected})

    seed_problems: list[dict[str, str]] = []
    for seed in dataset.seeds:
        detected = detect_language(seed.text)
        if detected != seed.lang:
            language_errors.append({"id": seed.id, "labelled": seed.lang, "detected": detected})
        decision = evaluate_eligibility(
            seed.text, domain_policy=policy, allow_unvalidated_languages=True
        )
        if not decision.eligible:
            seed_problems.append({"id": seed.id, "text": seed.text, "reason": decision.reason})

    total = len(dataset.lookups)
    correct = confusion[(True, True)] + confusion[(False, False)]
    report = {
        "lookups": total,
        "accuracy": round(correct / total, 4) if total else None,
        "expected_eligible_predicted_eligible": confusion[(True, True)],
        "expected_eligible_predicted_bypass": confusion[(True, False)],
        "expected_bypass_predicted_bypass": confusion[(False, False)],
        "expected_bypass_predicted_eligible_leaks": confusion[(False, True)],
        "reasons": dict(sorted(Counter(d.reason for d in main.values()).items())),
        "mismatches": mismatches,
        "leaks": leaks,
        "seed_policy_problems": seed_problems,
        "language_detection_errors": language_errors,
    }
    return main, shadow, report


class RatePacer:
    """Keeps embedded texts under a per-minute budget (Gemini counts each batched text)."""

    def __init__(self, texts_per_minute: int) -> None:
        self._limit = texts_per_minute
        self._window: list[tuple[float, int]] = []
        self.waited_seconds = 0.0

    async def acquire(self, count: int) -> None:
        while True:
            now = time.monotonic()
            self._window = [(ts, n) for ts, n in self._window if now - ts < 60.0]
            if sum(n for _, n in self._window) + count <= self._limit:
                self._window.append((now, count))
                return
            wait = 60.0 - (now - self._window[0][0]) + 0.5
            self.waited_seconds += wait
            await asyncio.sleep(wait)


async def _paced_embed(
    adapter: GeminiEmbeddingAdapter,
    cache: VectorCache,
    pacer: RatePacer,
    texts: list[str],
    *,
    task_type: str,
    single_query: bool = False,
) -> list[list[float]]:
    """Embed with pacing, persisting call counts after every request; cool down on HTTP 429."""
    for attempt in range(4):
        await pacer.acquire(len(texts))
        calls_before = adapter.api_call_count
        try:
            if single_query:
                return [await adapter.embed_query(texts[0])]
            return await adapter.embed_questions(texts, task_type=task_type)
        except GeminiEmbeddingError as exc:
            if not exc.retryable or attempt == 3:
                raise
            print(f"Embedding request failed ({exc}); cooling down for 65s.", file=sys.stderr)
            await asyncio.sleep(65)
        finally:
            cache.cumulative_api_calls += adapter.api_call_count - calls_before
            cache.save()
    raise RuntimeError("unreachable")


async def embed_texts(
    adapter: GeminiEmbeddingAdapter,
    cache: VectorCache,
    pacer: RatePacer,
    texts: list[str],
    batch_size: int,
) -> dict[str, Any]:
    """Embed missing texts per task type in paced batches; returns API call and cache statistics."""
    stats: dict[str, Any] = {}
    unique = list(dict.fromkeys(texts))
    for task_type in TASK_TYPES:
        missing = [t for t in unique if cache.get(task_type, t) is None]
        calls_before = adapter.api_call_count
        for start in range(0, len(missing), batch_size):
            batch = missing[start : start + batch_size]
            vectors = await _paced_embed(adapter, cache, pacer, batch, task_type=task_type)
            for text, vector in zip(batch, vectors, strict=True):
                cache.put(task_type, text, vector)
            cache.save()
        stats[task_type] = {
            "unique_texts": len(unique),
            "texts_embedded_this_run": len(missing),
            "texts_from_vector_cache": len(unique) - len(missing),
            "api_calls_this_run": adapter.api_call_count - calls_before,
        }
    return stats


async def batch_consistency_check(
    adapter: GeminiEmbeddingAdapter, cache: VectorCache, pacer: RatePacer, sample: list[str]
) -> dict[str, Any]:
    """Compare batched vectors with single-request vectors (production embeds one query per call)."""
    calls_before = adapter.api_call_count
    results: dict[str, Any] = {}
    for task_type in TASK_TYPES:
        similarities = []
        for text in sample:
            single = (
                await _paced_embed(
                    adapter,
                    cache,
                    pacer,
                    [text],
                    task_type=task_type,
                    single_query=task_type == "RETRIEVAL_QUERY",
                )
            )[0]
            batched = cache.get(task_type, text)
            assert batched is not None
            similarities.append(round(cosine(single, batched), 6))
        results[task_type] = {"min_cosine_single_vs_batch": min(similarities)}
    results["api_calls"] = adapter.api_call_count - calls_before
    results["sample_size"] = len(sample)
    return results


def _signature_of(text: str, policy: DomainCachePolicy) -> GuardSignature | None:
    language = detect_language(text)
    if language == "other":
        return None
    return build_guard_signature(text, domain_policy=policy, language=language)


async def run_qdrant_searches(
    *,
    store: QdrantVectorStore,
    dataset: EvaluationDataset,
    cache: VectorCache,
    policy: DomainCachePolicy,
    searched_lookups: list[LookupRecord],
    dimensions: int,
    model_version: str,
    run_tag: str,
    keep_collections: bool,
) -> tuple[dict[str, dict[str, list[dict[str, Any]]]], dict[str, Any]]:
    """Upsert seeds per (task, split) collection and search each lookup with production filters."""
    now = int(time.time())
    expires_at = now + 3600
    seeds_by_split: dict[str, list[SeedRecord]] = {}
    for seed in dataset.seeds:
        seeds_by_split.setdefault(seed.split, []).append(seed)

    raw_hits: dict[str, dict[str, list[dict[str, Any]]]] = {t: {} for t in TASK_TYPES}
    created: list[str] = []
    search_calls = 0
    try:
        for task_type in TASK_TYPES:
            for split, seeds in sorted(seeds_by_split.items()):
                prefix = f"onussync_eval_{run_tag}_{task_type.lower()}_{split}"
                collection = build_semantic_cache_collection_name(
                    prefix, model_version, dimensions
                )
                await store.ensure_collection(
                    collection, dimensions, payload_indexes=SEMANTIC_CACHE_PAYLOAD_INDEXES
                )
                created.append(collection)
                points = []
                for seed in seeds:
                    scope = build_eval_scope(seed.tenant, seed.scope, policy)
                    scope_hash = build_scope_hash(scope)
                    language = detect_language(seed.text)
                    entry_id = build_entry_id(
                        scope_hash=scope_hash,
                        knowledge_epoch=seed.epoch,
                        language=language,
                        normalized_query=normalize_query(seed.text),
                    )
                    vector = cache.get(task_type, seed.text)
                    assert vector is not None
                    points.append(
                        QdrantPoint(
                            id=build_point_id(entry_id),
                            vector=vector,
                            payload={
                                "business_id": scope.business_id,
                                "scope_hash": scope_hash,
                                "knowledge_epoch": seed.epoch,
                                "language": language,
                                "expires_at": expires_at,
                                "eval_seed_id": seed.id,
                            },
                        )
                    )
                await store.upsert_points(collection, points)

                for lookup in searched_lookups:
                    if lookup.split != split:
                        continue
                    scope = build_eval_scope(lookup.tenant, lookup.scope, policy)
                    vector = cache.get(task_type, lookup.text)
                    assert vector is not None
                    hits = await store.search_points(
                        collection,
                        vector,
                        filter_body=build_semantic_cache_filter(
                            business_id=scope.business_id,
                            scope_hash=build_scope_hash(scope),
                            knowledge_epoch=lookup.epoch,
                            language=detect_language(lookup.text),
                            now_epoch_seconds=now,
                        ),
                        limit=SEARCH_LIMIT,
                        score_threshold=THRESHOLD_GRID[0],
                    )
                    search_calls += 1
                    raw_hits[task_type][lookup.id] = [
                        {"seed_id": str(hit.payload.get("eval_seed_id")), "score": hit.score}
                        for hit in hits
                    ]
    finally:
        if not keep_collections:
            for collection in created:
                await store.delete_collection(collection)
    return raw_hits, {
        "collections_created": len(created),
        "collections_deleted": 0 if keep_collections else len(created),
        "search_requests": search_calls,
        "search_limit": SEARCH_LIMIT,
        "score_floor": THRESHOLD_GRID[0],
    }


def build_observations(
    *,
    lookups: list[LookupRecord],
    decisions: dict[str, EligibilityDecision],
    raw_hits: dict[str, list[dict[str, Any]]],
    seeds: dict[str, SeedRecord],
    policy: DomainCachePolicy,
    shadow: bool,
) -> list[Observation]:
    observations: list[Observation] = []
    for lookup in lookups:
        decision = decisions[lookup.id]
        lookup_signature = _signature_of(lookup.text, policy) if decision.eligible else None
        candidates = []
        for hit in raw_hits.get(lookup.id, []) if decision.eligible else []:
            seed = seeds[hit["seed_id"]]
            seed_signature = _signature_of(seed.text, policy)
            candidates.append(
                Candidate(
                    seed_id=seed.id,
                    score=round(float(hit["score"]), 6),
                    guard_pass=lookup_signature is not None
                    and seed_signature is not None
                    and lookup_signature.matches(seed_signature),
                    isolation_ok=(
                        seed.tenant == lookup.tenant
                        and seed.epoch == lookup.epoch
                        and seed.scope == lookup.scope
                        and seed.lang == lookup.lang
                    ),
                )
            )
        observations.append(
            Observation(
                lookup_id=lookup.id,
                split=lookup.split,
                category=lookup.category,
                expected_seed=lookup.shadow_expected_seed if shadow else lookup.expected_seed,
                eligible=decision.eligible,
                candidates=tuple(candidates),
            )
        )
    return observations


def _example_rows(
    ids: list[str],
    observations: dict[str, Observation],
    lookups: dict[str, LookupRecord],
    seeds: dict[str, SeedRecord],
    threshold: float,
    use_guard: bool,
    policy: DomainCachePolicy,
) -> list[dict[str, Any]]:
    rows = []
    for lookup_id in ids:
        observation = observations[lookup_id]
        predicted = predict(observation, threshold, use_guard=use_guard)
        candidate = next((c for c in observation.candidates if c.seed_id == predicted), None)
        lookup = lookups[lookup_id]
        rows.append(
            {
                "lookup_id": lookup_id,
                "split": lookup.split,
                "category": lookup.category,
                "lookup": lookup.text,
                "served_seed": predicted,
                "served_seed_text": seeds[predicted].text if predicted else None,
                "expected_seed": observation.expected_seed,
                "score": candidate.score if candidate else None,
            }
        )
    return rows


def near_misses(
    observations: list[Observation],
    lookups: dict[str, LookupRecord],
    seeds: dict[str, SeedRecord],
    limit: int = 12,
) -> list[dict[str, Any]]:
    """Highest-scoring wrong candidates (the most dangerous hard negatives)."""
    rows = []
    for observation in observations:
        for candidate in observation.candidates:
            if candidate.seed_id != observation.expected_seed:
                rows.append(
                    {
                        "lookup_id": observation.lookup_id,
                        "category": observation.category,
                        "lookup": lookups[observation.lookup_id].text,
                        "wrong_seed": candidate.seed_id,
                        "wrong_seed_text": seeds[candidate.seed_id].text,
                        "score": candidate.score,
                        "blocked_by_guard": not candidate.guard_pass,
                    }
                )
    rows.sort(key=lambda row: row["score"], reverse=True)
    return rows[:limit]


def analyse_task_type(
    observations: list[Observation],
    lookups: dict[str, LookupRecord],
    seeds: dict[str, SeedRecord],
    policy: DomainCachePolicy,
) -> dict[str, Any]:
    by_split = {
        split: [o for o in observations if o.split == split] for split in ("tuning", "heldout")
    }
    obs_index = {o.lookup_id: o for o in observations}
    result: dict[str, Any] = {}
    for variant, use_guard in (("guarded", True), ("similarity_only", False)):
        selection = select_threshold(by_split["tuning"], use_guard=use_guard)
        recommended = selection["recommended"]
        at_recommended = (
            {
                split: evaluate(rows, recommended, use_guard=use_guard)
                for split, rows in by_split.items()
            }
            if recommended is not None
            else None
        )
        result[variant] = {
            "selection": selection,
            "at_recommended": at_recommended,
            "heldout_lowest_zero_fp": select_threshold(
                by_split["heldout"], use_guard=use_guard
            )["lowest_zero_fp"],
            "sweep": {
                split: [
                    {k: row[k] for k in ("threshold", "tp", "fp", "fn", "tn", "precision", "recall", "hit_rate")}
                    for row in sweep(rows, use_guard=use_guard)
                ]
                for split, rows in by_split.items()
            },
        }
        if recommended is not None:
            result[variant]["per_category"] = {
                split: per_category(rows, recommended, use_guard=use_guard)
                for split, rows in by_split.items()
            }
            fp_ids = [
                lookup_id
                for split in ("tuning", "heldout")
                for lookup_id in at_recommended[split]["false_positive_ids"]
            ]
            fn_ids = [
                lookup_id
                for split in ("tuning", "heldout")
                for lookup_id in at_recommended[split]["false_negative_ids"]
            ]
            result[variant]["false_positive_examples"] = _example_rows(
                fp_ids, obs_index, lookups, seeds, recommended, use_guard, policy
            )
            result[variant]["false_negative_examples"] = _example_rows(
                fn_ids, obs_index, lookups, seeds, recommended, use_guard, policy
            )
    # Similarity-only at the guarded recommendation shows what the guard prevents.
    guarded_threshold = result["guarded"]["selection"]["recommended"]
    if guarded_threshold is not None:
        result["similarity_only_at_guarded_threshold"] = {
            split: {
                k: v
                for k, v in evaluate(rows, guarded_threshold, use_guard=False).items()
                if k not in {"false_negative_ids"}
            }
            for split, rows in by_split.items()
        }
    result["near_misses"] = near_misses(observations, lookups, seeds)
    result["isolation_violations"] = isolation_violations(observations)
    return result


def analyse_shadow(
    observations: list[Observation],
    lookups: dict[str, LookupRecord],
    seeds: dict[str, SeedRecord],
    policy: DomainCachePolicy,
    threshold: float | None,
) -> dict[str, Any]:
    """Multilingual (ta/tanglish) shadow results; these languages stay bypassed in hotel-v1."""
    result: dict[str, Any] = {
        "lookups": len(observations),
        "expected_reuse": sum(1 for o in observations if o.expected_seed),
        "isolation_violations": isolation_violations(observations),
        "near_misses": near_misses(observations, lookups, seeds, limit=6),
    }
    for variant, use_guard in (("guarded", True), ("similarity_only", False)):
        selection = select_threshold(observations, use_guard=use_guard)
        entry: dict[str, Any] = {"lowest_zero_fp_all_shadow": selection["lowest_zero_fp"]}
        if threshold is not None:
            metrics = evaluate(observations, threshold, use_guard=use_guard)
            entry["at_english_threshold"] = metrics
            entry["false_positive_examples"] = _example_rows(
                metrics["false_positive_ids"],
                {o.lookup_id: o for o in observations},
                lookups,
                seeds,
                threshold,
                use_guard,
                policy,
            )
        result[variant] = entry
    return result


# ---------------------------------------------------------------------------
# Reporting
# ---------------------------------------------------------------------------


def _fmt(value: Any) -> str:
    if value is None:
        return "–"
    if isinstance(value, float):
        return f"{value:.2f}" if value > 1 else f"{value:.4f}".rstrip("0").rstrip(".") or "0"
    return str(value)


def write_markdown(report: dict[str, Any], path: Path) -> None:
    lines: list[str] = []
    add = lines.append
    meta = report["meta"]
    add("# Semantic cache threshold evaluation (Step 09.02a)")
    add("")
    add(f"Generated: {meta['generated_at']} · Domain policy: `{meta['policy_version']}` "
        f"(`{meta['domain_id']}`) · Embedding model: `{meta['embedding_model']}` "
        f"({meta['embedding_dimensions']} dims) · Qdrant cosine search")
    add("")
    decision = report["decision"]
    add("## Decision")
    add("")
    add(f"- **Verdict:** `{decision['verdict']}`")
    add(f"- **Task type:** `{decision['task_type']}` · **Threshold:** `{decision['threshold']}`")
    if decision["global_blockers"]:
        add(f"- **Global blockers:** {'; '.join(decision['global_blockers'])}")
    for task_type, problems in decision["task_type_problems"].items():
        add(f"- `{task_type}`: {'; '.join(problems) if problems else 'meets all criteria'}")
    rule = decision["rule"]
    add(f"- Rule: lowest tuning threshold with zero FP + {rule['safety_margin']} margin; held-out must "
        f"have zero FP; recall ≥ {rule['min_useful_recall']} on both splits; zero isolation violations "
        "and zero ineligible-query leaks.")
    add("")
    ds = report["dataset"]
    add("## Dataset")
    add("")
    add(f"- {ds['records']} records: {ds['seeds']} cached seed questions, {ds['lookups']} lookups, "
        f"{ds['families']} question families in {ds['clusters']} clusters, tenants {', '.join(ds['tenants'])}.")
    add(f"- Seeds by split {ds['seeds_by_split']}, by language {ds['seeds_by_language']}.")
    add(f"- Lookups by split {ds['lookups_by_split']}, by language {ds['lookups_by_language']}.")
    add(f"- Lookups by category: {ds['lookups_by_category']}.")
    add(f"- {ds['lookups_with_expected_reuse']} lookups expect reuse; "
        f"{ds['lookups_expected_ineligible']} must bypass; {ds['shadow_multilingual_lookups']} "
        "Tamil/Tanglish lookups carry shadow labels.")
    add("")
    emb = report["embedding"]
    add("## Gemini embedding API usage")
    add("")
    add("| Task type | Unique texts | Embedded this run | From vector cache | API calls this run |")
    add("| --- | --- | --- | --- | --- |")
    for task_type in TASK_TYPES:
        row = emb["per_task_type"][task_type]
        add(f"| `{task_type}` | {row['unique_texts']} | {row['texts_embedded_this_run']} | "
            f"{row['texts_from_vector_cache']} | {row['api_calls_this_run']} |")
    check = emb["batch_consistency_check"]
    add("")
    add(f"- Batch size {emb['batch_size']}; batch-vs-single consistency check: {check.get('api_calls', 0)} calls, "
        + ", ".join(f"`{t}` min cosine {check[t]['min_cosine_single_vs_batch']}"
                    for t in TASK_TYPES if t in check) + ".")
    add(f"- **API calls this run: {emb['api_calls_this_run']}**; cumulative API calls used to build the "
        f"cached vectors: {emb['api_calls_cumulative']}.")
    add("")
    pol = report["eligibility"]
    add("## Eligibility policy")
    add("")
    add(f"- Accuracy {pol['accuracy']} over {pol['lookups']} lookups; "
        f"**ineligible leaks: {pol['expected_bypass_predicted_eligible_leaks']}**; "
        f"over-blocked eligible lookups: {pol['expected_eligible_predicted_bypass']}.")
    add(f"- Reasons: {pol['reasons']}")
    add(f"- Seeds rejected by policy: {len(pol['seed_policy_problems'])}; "
        f"language detection errors: {len(pol['language_detection_errors'])}.")
    for row in pol["mismatches"]:
        add(f"  - `{row['id']}` ({row['category']}) “{row['text']}” → `{row['predicted_reason']}`")
    add("")
    add("## Results by embedding task type")
    for task_type in TASK_TYPES:
        res = report["results"][task_type]
        add("")
        add(f"### `{task_type}`")
        add("")
        add("| Variant | Lowest zero-FP (tuning) | Recommended | Split | TP | FP | FN | TN | Precision | Recall | Hit rate |")
        add("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |")
        for variant in ("guarded", "similarity_only"):
            entry = res[variant]
            sel = entry["selection"]
            if entry["at_recommended"] is None:
                add(f"| {variant} | – | – | – | – | – | – | – | – | – | – |")
                continue
            for split in ("tuning", "heldout"):
                m = entry["at_recommended"][split]
                add(f"| {variant} | {_fmt(sel['lowest_zero_fp'])} | {_fmt(sel['recommended'])} | {split} | "
                    f"{m['tp']} | {m['fp']} | {m['fn']} | {m['tn']} | {_fmt(m['precision'])} | "
                    f"{_fmt(m['recall'])} | {_fmt(m['hit_rate'])} |")
        if "similarity_only_at_guarded_threshold" in res:
            add("")
            add("Similarity-only at the guarded threshold (what the guard prevents): "
                + "; ".join(
                    f"{split}: FP {m['fp']}, precision {_fmt(m['precision'])}, recall {_fmt(m['recall'])}"
                    for split, m in res["similarity_only_at_guarded_threshold"].items()
                ))
        add("")
        add(f"Isolation violations (cross-tenant, stale epoch, scope): **{len(res['isolation_violations'])}**.")
        guarded = res["guarded"]
        if guarded.get("false_positive_examples"):
            add("")
            add("Guarded false positives at the recommended threshold:")
            for row in guarded["false_positive_examples"]:
                add(f"- `{row['lookup_id']}` [{row['split']}/{row['category']}] “{row['lookup']}” → "
                    f"served `{row['served_seed']}` “{row['served_seed_text']}” ({_fmt(row['score'])})")
        add("")
        add("Most dangerous wrong candidates (highest-scoring seeds that must not be served):")
        add("")
        add("| Score | Lookup | Wrong seed | Blocked by guard |")
        add("| --- | --- | --- | --- |")
        for row in res["near_misses"][:10]:
            add(f"| {_fmt(row['score'])} | {row['lookup']} | {row['wrong_seed_text']} | "
                f"{'yes' if row['blocked_by_guard'] else '**no**'} |")
        if guarded.get("false_negative_examples"):
            add("")
            add(f"Guarded false negatives at the recommended threshold: {len(guarded['false_negative_examples'])} "
                "(missed reuse; correctness is preserved because these fall back to normal RAG).")
    add("")
    add("## Tamil / Tanglish shadow evaluation (bypassed in `hotel-v1`)")
    add("")
    for task_type in TASK_TYPES:
        sh = report["shadow_multilingual"][task_type]
        guarded = sh["guarded"]
        metrics = guarded.get("at_english_threshold")
        summary = (
            f"at the English threshold: TP {metrics['tp']}, FP {metrics['fp']}, FN {metrics['fn']}, "
            f"recall {_fmt(metrics['recall'])}"
            if metrics else "no English threshold"
        )
        add(f"- `{task_type}` guarded: {sh['lookups']} lookups, {sh['expected_reuse']} expected reuse; {summary}; "
            f"isolation violations {len(sh['isolation_violations'])}.")
        for row in guarded.get("false_positive_examples", []):
            add(f"  - FP `{row['lookup_id']}` “{row['lookup']}” → “{row['served_seed_text']}” ({_fmt(row['score'])})")
    add("")
    add("## Limitations")
    add("")
    for item in report["limitations"]:
        add(f"- {item}")
    add("")
    path.write_text("\n".join(lines), encoding="utf-8")


LIMITATIONS = [
    "Optimistic bias: the guard lexicon and the dataset were written together, including terms for the "
    "held-out hard negatives (e.g. 'minimum occupancy', 'vaping', 'pillow', 'service animal'). The held-out "
    "split is blind for the similarity threshold but not for the guard lexicon; zero false positives here does "
    "not prove zero false positives on unseen phrasing.",
    "Precision depends on the guard: similarity alone reaches zero false positives only at 0.99 for "
    "RETRIEVAL_QUERY (recall ~1-3%) and never on the SEMANTIC_SIMILARITY tuning grid.",
    "Synthetic single-domain (hotel) dataset written for this evaluation; real visitor phrasing, typos, and "
    "longer questions are under-represented. Thresholds must be re-evaluated per domain and on real traffic.",
    "Guard signatures use a versioned hotel lexicon (`hotel-v1`); they are not a universal policy. Unmapped "
    "discriminating words (e.g. 'heated', 'balcony' outside the lexicon) rely on similarity alone.",
    "The held-out split is smaller than the tuning split and has fewer distractor seeds per index, so "
    "held-out zero-FP is necessary but not sufficient evidence.",
    "Tamil/Tanglish detection and lexicons are heuristic and evaluated only as a shadow; they stay bypassed.",
    "Evaluation embeds questions in batches; production embeds one query per request. The batch-vs-single "
    "check compares a small sample only.",
    "Answer correctness of reuse is judged by question-equivalence labels, not by comparing generated answers; "
    "live answer comparison is part of the Step 09.02b benchmark.",
]


def render_only(args: argparse.Namespace) -> int:
    """Re-render the Markdown summary from saved JSON (no API calls) with current limitations."""
    json_path = args.output_dir / f"{RESULT_BASENAME}.json"
    report = json.loads(json_path.read_text(encoding="utf-8"))
    report["limitations"] = LIMITATIONS
    json_path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    write_markdown(report, args.output_dir / f"{RESULT_BASENAME}.md")
    print(f"Re-rendered {json_path.with_suffix('.md')}")
    return 0


async def main_async(args: argparse.Namespace) -> int:
    if args.render_only:
        return render_only(args)
    settings = Settings()
    if settings.gemini_api_key is None:
        print("AI_GEMINI_API_KEY is required for the live evaluation.", file=sys.stderr)
        return 2

    policy = HOTEL_DOMAIN_POLICY_V1
    dataset = load_dataset(args.dataset)
    seeds = dataset.seeds_by_id
    lookups = {lookup.id: lookup for lookup in dataset.lookups}

    main_decisions, shadow_decisions, eligibility_report = evaluate_policy(dataset, policy)
    searched = [
        lookup
        for lookup in dataset.lookups
        if main_decisions[lookup.id].eligible
        or (lookup.id in shadow_decisions and shadow_decisions[lookup.id].eligible)
    ]
    texts = [seed.text for seed in dataset.seeds] + [lookup.text for lookup in searched]

    adapter = GeminiEmbeddingAdapter(
        api_key=settings.gemini_api_key.get_secret_value(),
        model=settings.embedding_model,
        model_version=settings.embedding_model_version,
        dimensions=settings.embedding_dimensions,
        batch_size=settings.embedding_batch_size,
        max_retries=settings.embedding_max_retries,
        retry_base_delay_ms=settings.embedding_retry_base_delay_ms,
    )
    cache = VectorCache(
        args.vector_cache, model=settings.embedding_model, dimensions=settings.embedding_dimensions
    )
    store = QdrantVectorStore(
        base_url=settings.qdrant_url,
        api_key=settings.qdrant_api_key.get_secret_value() if settings.qdrant_api_key else None,
        timeout_ms=30_000,
    )
    pacer = RatePacer(args.texts_per_minute)
    try:
        embedding_stats = await embed_texts(
            adapter, cache, pacer, texts, settings.embedding_batch_size
        )
        batch_check = (
            {}
            if args.skip_batch_check
            else await batch_consistency_check(
                adapter, cache, pacer, [seed.text for seed in dataset.seeds[:BATCH_CHECK_SAMPLE]]
            )
        )
        raw_hits, qdrant_stats = await run_qdrant_searches(
            store=store,
            dataset=dataset,
            cache=cache,
            policy=policy,
            searched_lookups=searched,
            dimensions=settings.embedding_dimensions,
            model_version=settings.embedding_model_version,
            run_tag=secrets.token_hex(3),
            keep_collections=args.keep_collections,
        )
    finally:
        await adapter.aclose()

    results: dict[str, Any] = {}
    shadow_results: dict[str, Any] = {}
    shadow_lookups = [lookup for lookup in dataset.lookups if lookup.has_shadow]
    for task_type in TASK_TYPES:
        observations = build_observations(
            lookups=list(dataset.lookups),
            decisions=main_decisions,
            raw_hits=raw_hits[task_type],
            seeds=seeds,
            policy=policy,
            shadow=False,
        )
        results[task_type] = analyse_task_type(observations, lookups, seeds, policy)
        shadow_observations = build_observations(
            lookups=shadow_lookups,
            decisions=shadow_decisions,
            raw_hits=raw_hits[task_type],
            seeds=seeds,
            policy=policy,
            shadow=True,
        )
        shadow_results[task_type] = analyse_shadow(
            shadow_observations,
            lookups,
            seeds,
            policy,
            results[task_type]["guarded"]["selection"]["recommended"],
        )

    isolation_total = sum(len(results[t]["isolation_violations"]) for t in TASK_TYPES)
    decision = decide(
        {task_type: results[task_type]["guarded"] for task_type in TASK_TYPES},
        isolation_violation_count=isolation_total,
        eligibility_leak_count=eligibility_report["expected_bypass_predicted_eligible_leaks"],
    )

    api_calls_this_run = sum(s["api_calls_this_run"] for s in embedding_stats.values()) + int(
        batch_check.get("api_calls", 0)
    )
    report = {
        "meta": {
            "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "dataset": args.dataset.resolve().name,
            "domain_id": policy.domain_id,
            "policy_version": policy.policy_version,
            "embedding_model": settings.embedding_model,
            "embedding_model_version": settings.embedding_model_version,
            "embedding_dimensions": settings.embedding_dimensions,
            "qdrant": qdrant_stats,
        },
        "dataset": dataset.summary(),
        "embedding": {
            "batch_size": settings.embedding_batch_size,
            "texts_per_minute_limit": args.texts_per_minute,
            "rate_pacing_wait_seconds": round(pacer.waited_seconds, 1),
            "per_task_type": embedding_stats,
            "batch_consistency_check": batch_check,
            "api_calls_this_run": api_calls_this_run,
            "api_calls_cumulative": cache.cumulative_api_calls,
        },
        "eligibility": eligibility_report,
        "results": results,
        "shadow_multilingual": shadow_results,
        "decision": decision,
        "limitations": LIMITATIONS,
    }

    args.output_dir.mkdir(parents=True, exist_ok=True)
    json_path = args.output_dir / f"{RESULT_BASENAME}.json"
    md_path = args.output_dir / f"{RESULT_BASENAME}.md"
    json_path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    write_markdown(report, md_path)
    print(json.dumps({"decision": decision, "api_calls_this_run": api_calls_this_run}, indent=2))
    print(f"Wrote {json_path} and {md_path}")
    return 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--dataset", type=Path, default=DEFAULT_DATASET)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--vector-cache", type=Path, default=DEFAULT_VECTOR_CACHE)
    parser.add_argument("--keep-collections", action="store_true")
    parser.add_argument("--skip-batch-check", action="store_true")
    parser.add_argument(
        "--render-only",
        action="store_true",
        help="Re-render Markdown from the saved JSON results without embedding or Qdrant calls.",
    )
    parser.add_argument(
        "--texts-per-minute",
        type=int,
        default=90,
        help="Embedding texts per minute (Gemini free tier counts each batched text; limit 100).",
    )
    return parser.parse_args(argv)


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main_async(parse_args())))
