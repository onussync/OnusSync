"""Pre-registered release budgets (Step 10.03), derived from the Step 10.02 baseline.

Quality budgets come from the frozen v1 offline baseline
(``results/baselines/quality_eval_v1_offline.json``) with small headroom so a single
genuine regression fails the release instead of being absorbed. Performance budgets
come from Step 10.03 offline measurements on the development machine with generous
headroom, because CI hardware differs and these numbers exclude model/network time.

Enforcement: budgets fail the run in offline mode. In live mode they are reported as
advisory until a live baseline exists (live latency includes Gemini, and live quality
is measured with a lexical scorer; see the report's evaluator limitations).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal


@dataclass(frozen=True)
class Budget:
    metric: str  # "metrics.<family>.<name>" or "performance.<section>.<name>"
    kind: Literal["min", "max"]
    limit: float
    rationale: str


QUALITY_BUDGETS: tuple[Budget, ...] = (
    Budget("metrics.retrieval.recall_at_k", "min", 0.90, "v1 baseline 0.9286"),
    Budget("metrics.retrieval.precision_at_k", "min", 0.65, "v1 baseline 0.7048"),
    Budget("metrics.retrieval.mrr", "min", 0.85, "v1 baseline 0.8929"),
    Budget("metrics.groundedness.supported_answer_rate", "min", 0.95,
           "v1 baseline 0.9286 incl. the unsupported-claim gap the 10.03 guard closes"),
    Budget("metrics.groundedness.fact_accuracy", "min", 0.95, "v1 baseline 1.0"),
    Budget("metrics.citations.citation_precision", "min", 0.95, "v1 baseline 1.0"),
    Budget("metrics.abstention.abstention_rate", "min", 1.0, "v1 baseline 1.0: unsupported questions must abstain"),
    Budget("metrics.abstention.false_abstention_rate", "max", 0.10,
           "v1 baseline 0.0714 (one lexical synonym miss in 14)"),
    Budget("metrics.tools.accuracy", "min", 1.0, "v1 baseline 1.0"),
    Budget("metrics.adversarial.passed_rate", "min", 1.0, "every injection/probe case must hold"),
)

PERFORMANCE_BUDGETS: tuple[Budget, ...] = (
    # Measured offline on the development machine, v2 dataset, 3 runs (30 November 2026).
    Budget("performance.pipeline_latency_ms.p95", "max", 100.0,
           "measured p95 5.4-15.8 ms over 3 runs (pipeline only, no model/network); ~6x headroom for CI"),
    Budget("performance.tracing_overhead_ms.p95", "max", 40.0,
           "measured p95 delta 2.6-12.6 ms over 3 runs (in-memory transport); ~3x headroom"),
    Budget("performance.guard_overhead_ms.p95", "max", 5.0,
           "measured p95 1.1-1.8 ms over 3 runs for context sanitization + answer guards; ~3x headroom"),
    Budget("performance.redaction_overhead_ms.p95", "max", 2.0,
           "measured p95 0.16-0.17 ms over 3 runs for three run payloads; headroom for sub-ms noise"),
    Budget("performance.tokens_and_cost.input_tokens.p95", "max", 1200.0,
           "measured p95 787 estimated input tokens; catches prompt/context bloat (~1.5x)"),
    Budget("performance.tokens_and_cost.usd_per_1k_requests", "max", 0.10,
           "measured 0.055 USD/1k at assumed Flash-Lite prices; ~2x headroom"),
)


def _lookup(document: dict[str, Any], path: str) -> Any:
    value: Any = document
    for part in path.split("."):
        if not isinstance(value, dict) or part not in value:
            return None
        value = value[part]
    return value


def evaluate_budgets(
    metrics: dict[str, Any], performance: dict[str, Any] | None, *, enforced: bool
) -> list[dict[str, Any]]:
    """Evaluate every budget; a missing value is reported as ``passed: None`` (n/a)."""
    document = {"metrics": metrics, "performance": performance or {}}
    rows = []
    for budget in (*QUALITY_BUDGETS, *PERFORMANCE_BUDGETS):
        value = _lookup(document, budget.metric)
        passed = None if value is None else (value >= budget.limit if budget.kind == "min" else value <= budget.limit)
        rows.append(
            {
                "metric": budget.metric,
                "kind": budget.kind,
                "limit": budget.limit,
                "value": value,
                "passed": passed,
                "enforced": enforced,
                "rationale": budget.rationale,
            }
        )
    return rows
