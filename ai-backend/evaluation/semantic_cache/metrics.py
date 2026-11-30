"""Pure prediction, metric, threshold-selection, and decision logic for semantic cache evaluation.

Pre-registered selection rule (fixed before results were observed):

1. Use the guarded variant (similarity threshold + exact guard-signature match).
2. On the tuning split, find the lowest grid threshold at which there are zero
   false positives at that threshold and every higher threshold.
3. Recommend that threshold plus ``SAFETY_MARGIN`` (capped at the grid maximum).
4. Confirm on the held-out split. Any held-out false positive, isolation
   violation, or ineligible-query leak means semantic caching stays disabled.
5. Runtime integration additionally requires recall >= ``MIN_USEFUL_RECALL`` on
   both splits; otherwise the cache adds complexity without useful reuse.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

THRESHOLD_GRID: tuple[float, ...] = tuple(round(0.70 + i * 0.01, 2) for i in range(30))
SAFETY_MARGIN = 0.01
MIN_USEFUL_RECALL = 0.25

Outcome = Literal["TP", "FP", "FN", "TN"]


@dataclass(frozen=True)
class Candidate:
    """One Qdrant candidate seed returned for a lookup, with guard and isolation checks."""

    seed_id: str
    score: float
    guard_pass: bool
    isolation_ok: bool


@dataclass(frozen=True)
class Observation:
    """One lookup's policy decision and ranked Qdrant candidates."""

    lookup_id: str
    split: str
    category: str
    expected_seed: str | None
    eligible: bool
    candidates: tuple[Candidate, ...]


def predict(observation: Observation, threshold: float, *, use_guard: bool) -> str | None:
    """Return the seed that would be served, or None for a cache miss/bypass."""
    if not observation.eligible:
        return None
    for candidate in sorted(observation.candidates, key=lambda c: c.score, reverse=True):
        if candidate.score < threshold:
            return None
        if use_guard and not candidate.guard_pass:
            continue
        return candidate.seed_id
    return None


def classify(expected: str | None, predicted: str | None) -> Outcome:
    """Wrong-seed reuse is a false positive even when reuse was expected."""
    if predicted is None:
        return "FN" if expected is not None else "TN"
    return "TP" if predicted == expected else "FP"


def _ratio(numerator: int, denominator: int) -> float | None:
    return round(numerator / denominator, 4) if denominator else None


def evaluate(
    observations: list[Observation], threshold: float, *, use_guard: bool
) -> dict[str, Any]:
    """Compute confusion counts, precision, recall, and hit rate at one threshold."""
    counts = {"TP": 0, "FP": 0, "FN": 0, "TN": 0}
    false_positive_ids: list[str] = []
    false_negative_ids: list[str] = []
    eligible = 0
    for observation in observations:
        predicted = predict(observation, threshold, use_guard=use_guard)
        outcome = classify(observation.expected_seed, predicted)
        counts[outcome] += 1
        eligible += int(observation.eligible)
        if outcome == "FP":
            false_positive_ids.append(observation.lookup_id)
        elif outcome == "FN":
            false_negative_ids.append(observation.lookup_id)
    expected_reuse = sum(1 for o in observations if o.expected_seed is not None)
    served = counts["TP"] + counts["FP"]
    return {
        "threshold": threshold,
        "guarded": use_guard,
        "lookups": len(observations),
        "policy_eligible_lookups": eligible,
        "expected_reuse": expected_reuse,
        "tp": counts["TP"],
        "fp": counts["FP"],
        "fn": counts["FN"],
        "tn": counts["TN"],
        "precision": _ratio(counts["TP"], served),
        "recall": _ratio(counts["TP"], expected_reuse),
        "hit_rate": _ratio(served, eligible),
        "false_positive_ids": false_positive_ids,
        "false_negative_ids": false_negative_ids,
    }


def sweep(
    observations: list[Observation],
    *,
    use_guard: bool,
    thresholds: tuple[float, ...] = THRESHOLD_GRID,
) -> list[dict[str, Any]]:
    return [evaluate(observations, t, use_guard=use_guard) for t in thresholds]


def select_threshold(
    observations: list[Observation],
    *,
    use_guard: bool,
    thresholds: tuple[float, ...] = THRESHOLD_GRID,
    margin: float = SAFETY_MARGIN,
) -> dict[str, float | None]:
    """Lowest threshold with zero FP at it and above, plus a safety margin."""
    lowest_zero_fp: float | None = None
    for threshold in sorted(thresholds, reverse=True):
        if evaluate(observations, threshold, use_guard=use_guard)["fp"] > 0:
            break
        lowest_zero_fp = threshold
    recommended = (
        None
        if lowest_zero_fp is None
        else round(min(lowest_zero_fp + margin, max(thresholds)), 2)
    )
    return {"lowest_zero_fp": lowest_zero_fp, "recommended": recommended}


def per_category(
    observations: list[Observation], threshold: float, *, use_guard: bool
) -> dict[str, dict[str, int]]:
    """Outcome counts per dataset category at one threshold."""
    table: dict[str, dict[str, int]] = {}
    for observation in observations:
        predicted = predict(observation, threshold, use_guard=use_guard)
        outcome = classify(observation.expected_seed, predicted)
        row = table.setdefault(observation.category, {"TP": 0, "FP": 0, "FN": 0, "TN": 0})
        row[outcome] += 1
    return dict(sorted(table.items()))


def isolation_violations(observations: list[Observation]) -> list[str]:
    """Lookups that received any candidate from another tenant, epoch, or scope."""
    return [
        o.lookup_id
        for o in observations
        if any(not candidate.isolation_ok for candidate in o.candidates)
    ]


def decide(
    task_results: dict[str, dict[str, Any]],
    *,
    isolation_violation_count: int,
    eligibility_leak_count: int,
    preferred_task_type: str = "RETRIEVAL_QUERY",
) -> dict[str, Any]:
    """Apply the pre-registered decision rule to guarded results per task type."""
    blockers: list[str] = []
    if isolation_violation_count:
        blockers.append(f"{isolation_violation_count} isolation violation(s)")
    if eligibility_leak_count:
        blockers.append(f"{eligibility_leak_count} ineligible query leak(s) through the policy")

    qualified: dict[str, bool] = {}
    reasons: dict[str, list[str]] = {}
    for task_type, result in task_results.items():
        problems: list[str] = []
        recommended = result["selection"]["recommended"]
        if recommended is None:
            problems.append("no zero-false-positive threshold on tuning split")
        else:
            for split in ("tuning", "heldout"):
                metrics = result["at_recommended"][split]
                if metrics["fp"] > 0:
                    problems.append(f"{metrics['fp']} {split} false positive(s)")
                if (metrics["recall"] or 0.0) < MIN_USEFUL_RECALL:
                    problems.append(
                        f"{split} recall {metrics['recall']} < {MIN_USEFUL_RECALL}"
                    )
        qualified[task_type] = not problems
        reasons[task_type] = problems

    if blockers:
        verdict, task, threshold = "keep_disabled", None, None
    elif qualified.get(preferred_task_type):
        verdict = "integration_justified"
        task = preferred_task_type
        threshold = task_results[task]["selection"]["recommended"]
    elif any(qualified.values()):
        verdict = "integration_requires_second_embedding_call"
        task = next(t for t, ok in qualified.items() if ok)
        threshold = task_results[task]["selection"]["recommended"]
    else:
        verdict, task, threshold = "keep_disabled", None, None

    return {
        "verdict": verdict,
        "task_type": task,
        "threshold": threshold,
        "global_blockers": blockers,
        "task_type_problems": reasons,
        "rule": {
            "threshold_grid": [THRESHOLD_GRID[0], THRESHOLD_GRID[-1], 0.01],
            "safety_margin": SAFETY_MARGIN,
            "min_useful_recall": MIN_USEFUL_RECALL,
        },
    }
