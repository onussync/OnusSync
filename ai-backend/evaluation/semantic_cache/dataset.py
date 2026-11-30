"""Load and validate the labelled semantic cache evaluation dataset.

Labelling rule: a lookup's ``expected_seed`` is the cached seed question whose
answer is a correct answer to the lookup for the same tenant, scope, and
knowledge version; otherwise it is ``null``.

Leakage rule: tuning and held-out splits are assigned per *cluster* of
confusable question families, so paraphrases and hard negatives of one family
never appear on both sides of the split.
"""

from __future__ import annotations

import json
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any

SPLITS = frozenset({"tuning", "heldout"})
LANGUAGES = frozenset({"en", "ta", "tanglish", "other"})
SCOPES = frozenset({"default", "visitor_channel", "assistant_v2"})
ISOLATION_CATEGORIES = frozenset({"cross_tenant", "stale_epoch", "scope_mismatch"})
INELIGIBLE_CATEGORIES = frozenset(
    {
        "personalized",
        "tool_or_action",
        "handoff_or_lead",
        "time_sensitive",
        "date_specific",
        "pii",
        "unsupported_language",
    }
)
ELIGIBLE_CATEGORIES = frozenset(
    {"equivalent", "paraphrase", "hard_negative", "unrelated"} | ISOLATION_CATEGORIES
)
CATEGORIES = ELIGIBLE_CATEGORIES | INELIGIBLE_CATEGORIES


class DatasetError(ValueError):
    """Raised when the evaluation dataset violates its schema or leakage rules."""


@dataclass(frozen=True)
class SeedRecord:
    id: str
    split: str
    cluster: str
    family: str
    tenant: str
    lang: str
    epoch: int
    scope: str
    text: str


@dataclass(frozen=True)
class LookupRecord:
    id: str
    split: str
    cluster: str
    family: str
    tenant: str
    lang: str
    epoch: int
    scope: str
    category: str
    expected_eligible: bool
    expected_seed: str | None
    has_shadow: bool
    shadow_expected_seed: str | None
    text: str


@dataclass(frozen=True)
class EvaluationDataset:
    seeds: tuple[SeedRecord, ...]
    lookups: tuple[LookupRecord, ...]

    @property
    def seeds_by_id(self) -> dict[str, SeedRecord]:
        return {seed.id: seed for seed in self.seeds}

    def summary(self) -> dict[str, Any]:
        """Return dataset size and composition counts for reporting."""
        return {
            "records": len(self.seeds) + len(self.lookups),
            "seeds": len(self.seeds),
            "lookups": len(self.lookups),
            "clusters": len({s.cluster for s in self.seeds} | {l.cluster for l in self.lookups}),
            "families": len({s.family for s in self.seeds} | {l.family for l in self.lookups}),
            "tenants": sorted({s.tenant for s in self.seeds} | {l.tenant for l in self.lookups}),
            "seeds_by_split": dict(sorted(Counter(s.split for s in self.seeds).items())),
            "seeds_by_language": dict(sorted(Counter(s.lang for s in self.seeds).items())),
            "lookups_by_split": dict(sorted(Counter(l.split for l in self.lookups).items())),
            "lookups_by_language": dict(sorted(Counter(l.lang for l in self.lookups).items())),
            "lookups_by_category": dict(sorted(Counter(l.category for l in self.lookups).items())),
            "lookups_with_expected_reuse": sum(1 for l in self.lookups if l.expected_seed),
            "lookups_expected_ineligible": sum(1 for l in self.lookups if not l.expected_eligible),
            "shadow_multilingual_lookups": sum(1 for l in self.lookups if l.has_shadow),
        }


def _require(record: dict[str, Any], key: str, kind: type, line_no: int) -> Any:
    value = record.get(key)
    if not isinstance(value, kind) or (isinstance(value, bool) and kind is int):
        raise DatasetError(f"line {line_no}: field '{key}' must be {kind.__name__}.")
    return value


def _parse_line(record: dict[str, Any], line_no: int) -> SeedRecord | LookupRecord:
    record_type = _require(record, "type", str, line_no)
    common = {
        "id": _require(record, "id", str, line_no),
        "split": _require(record, "split", str, line_no),
        "cluster": _require(record, "cluster", str, line_no),
        "family": _require(record, "family", str, line_no),
        "tenant": _require(record, "tenant", str, line_no),
        "lang": _require(record, "lang", str, line_no),
        "epoch": _require(record, "epoch", int, line_no),
        "scope": _require(record, "scope", str, line_no),
        "text": _require(record, "text", str, line_no),
    }
    if common["split"] not in SPLITS:
        raise DatasetError(f"line {line_no}: unknown split '{common['split']}'.")
    if common["lang"] not in LANGUAGES:
        raise DatasetError(f"line {line_no}: unknown lang '{common['lang']}'.")
    if common["scope"] not in SCOPES:
        raise DatasetError(f"line {line_no}: unknown scope '{common['scope']}'.")
    if not common["text"].strip():
        raise DatasetError(f"line {line_no}: text must not be blank.")

    if record_type == "seed":
        if common["epoch"] != 1 or common["scope"] != "default":
            raise DatasetError(f"line {line_no}: seeds must use epoch 1 and default scope.")
        return SeedRecord(**common)
    if record_type != "lookup":
        raise DatasetError(f"line {line_no}: unknown record type '{record_type}'.")

    category = _require(record, "category", str, line_no)
    if category not in CATEGORIES:
        raise DatasetError(f"line {line_no}: unknown category '{category}'.")
    expected_eligible = _require(record, "expected_eligible", bool, line_no)
    expected_seed = record.get("expected_seed")
    if expected_seed is not None and not isinstance(expected_seed, str):
        raise DatasetError(f"line {line_no}: expected_seed must be a string or null.")
    has_shadow = "shadow_expected_seed" in record
    shadow_seed = record.get("shadow_expected_seed")
    if shadow_seed is not None and not isinstance(shadow_seed, str):
        raise DatasetError(f"line {line_no}: shadow_expected_seed must be a string or null.")
    return LookupRecord(
        **common,
        category=category,
        expected_eligible=expected_eligible,
        expected_seed=expected_seed,
        has_shadow=has_shadow,
        shadow_expected_seed=shadow_seed,
    )


def validate_dataset(dataset: EvaluationDataset) -> None:
    """Enforce labelling consistency and split-leakage rules."""
    errors: list[str] = []
    ids = [s.id for s in dataset.seeds] + [l.id for l in dataset.lookups]
    duplicates = [item for item, count in Counter(ids).items() if count > 1]
    if duplicates:
        errors.append(f"duplicate ids: {duplicates}")

    seeds = dataset.seeds_by_id
    cluster_splits: dict[str, set[str]] = {}
    family_splits: dict[str, set[str]] = {}
    for record in (*dataset.seeds, *dataset.lookups):
        cluster_splits.setdefault(record.cluster, set()).add(record.split)
        family_splits.setdefault(record.family, set()).add(record.split)
    for name, splits in cluster_splits.items():
        if len(splits) > 1:
            errors.append(f"cluster '{name}' spans splits {sorted(splits)}")
    for name, splits in family_splits.items():
        if len(splits) > 1:
            errors.append(f"family '{name}' spans splits {sorted(splits)}")

    seen_seed_keys: set[tuple[str, str, str]] = set()
    for seed in dataset.seeds:
        key = (seed.tenant, seed.lang, seed.text.strip().lower())
        if key in seen_seed_keys:
            errors.append(f"seed {seed.id} duplicates another seed for the same tenant")
        seen_seed_keys.add(key)

    for lookup in dataset.lookups:
        expected_ineligible = lookup.category in INELIGIBLE_CATEGORIES
        if lookup.expected_eligible == expected_ineligible:
            errors.append(f"{lookup.id}: expected_eligible inconsistent with category")
        if lookup.lang != "en" and lookup.category != "unsupported_language":
            errors.append(f"{lookup.id}: non-English lookups must be unsupported_language")
        if lookup.expected_seed is not None:
            if expected_ineligible or lookup.category in ISOLATION_CATEGORIES:
                errors.append(f"{lookup.id}: ineligible/isolation lookups cannot expect reuse")
            errors.extend(_check_reference(lookup, lookup.expected_seed, seeds))
        if lookup.has_shadow:
            if lookup.lang not in {"ta", "tanglish"}:
                errors.append(f"{lookup.id}: shadow labels are only for ta/tanglish")
            if lookup.shadow_expected_seed is not None:
                errors.extend(_check_reference(lookup, lookup.shadow_expected_seed, seeds))

    if errors:
        raise DatasetError("; ".join(errors))


def _check_reference(
    lookup: LookupRecord, seed_id: str, seeds: dict[str, SeedRecord]
) -> list[str]:
    seed = seeds.get(seed_id)
    if seed is None:
        return [f"{lookup.id}: unknown seed {seed_id}"]
    problems = []
    if seed.split != lookup.split:
        problems.append(f"{lookup.id}: references seed {seed_id} from another split")
    if seed.tenant != lookup.tenant or lookup.epoch != 1 or lookup.scope != "default":
        problems.append(f"{lookup.id}: expected reuse requires same tenant/epoch/scope")
    if seed.lang != lookup.lang:
        problems.append(f"{lookup.id}: expected reuse requires the same language")
    return problems


def load_dataset(path: Path) -> EvaluationDataset:
    """Parse JSONL records and validate the dataset."""
    seeds: list[SeedRecord] = []
    lookups: list[LookupRecord] = []
    with path.open(encoding="utf-8") as handle:
        for line_no, raw_line in enumerate(handle, start=1):
            if not raw_line.strip():
                continue
            try:
                record = json.loads(raw_line)
            except json.JSONDecodeError as exc:
                raise DatasetError(f"line {line_no}: invalid JSON.") from exc
            if not isinstance(record, dict):
                raise DatasetError(f"line {line_no}: record must be an object.")
            parsed = _parse_line(record, line_no)
            (seeds if isinstance(parsed, SeedRecord) else lookups).append(parsed)
    dataset = EvaluationDataset(seeds=tuple(seeds), lookups=tuple(lookups))
    validate_dataset(dataset)
    return dataset
