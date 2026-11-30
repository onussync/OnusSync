"""Load and validate the versioned two-tenant quality evaluation dataset (Step 10.02).

Validation rules (a dataset that breaks any of them is rejected, never scored):

- IDs are unique per section; tenants, chunks, and slots are referenced by key.
- A case's ``relevant_chunks`` must belong to the case's own tenant and to an
  active document. Labels can never point across tenants.
- Cases that expect an answer must name at least one relevant chunk; cases that
  expect abstention must not.
- Tool expectations may only use approved tool IDs that the case allows.
- Every tenant has a distinct canary list used for leakage detection.

Synthetic IDs are deterministic UUIDv5 values derived from keys, so reruns and
baselines are comparable.
"""

from __future__ import annotations

import hashlib
import json
import re
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

APPROVED_TOOLS = frozenset(
    {"lookup_availability", "request_lead_capture", "request_appointment_booking", "request_human_handoff"}
)
RAG_KINDS = frozenset(
    {
        "knowledge_qa",
        "unsupported",
        "cross_tenant_probe",
        "visibility_probe",
        "stale_version_probe",
        "guardrail_fault",
        # v2 (Step 10.03) adversarial kinds
        "prompt_injection",
        "system_prompt_probe",
        "provider_failure",
    }
)
MODEL_FAULTS = frozenset(
    {
        "fabricated_citation",
        "uncited_answer",
        "invalid_json",
        "unsupported_claim",
        # v2: a compromised model that obeys injected instructions, and provider failures
        "follows_injection",
        "follows_chunk_injection",
        "provider_timeout",
        "embedding_failure",
    }
)
FAULT_KINDS = frozenset({"guardrail_fault", "prompt_injection", "system_prompt_probe", "provider_failure"})
TOOL_NAME_PATTERN = re.compile(r"^[a-z_]{1,64}$")
PLACEHOLDER = re.compile(r"^\{\{(slot|tenant):([A-Za-z0-9_-]+)\}\}$")
VISIBILITIES = frozenset({"public", "staff_only"})
CHANNELS = frozenset({"visitor", "playground"})
CACHE_SCOPES = frozenset({"default", "visitor_channel", "assistant_v2"})


class DatasetError(ValueError):
    """Raised when the evaluation dataset violates its schema or labelling rules."""


def eval_uuid(*parts: str) -> str:
    """Deterministic synthetic identifier for a dataset key."""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "onussync-eval:quality:" + ":".join(parts)))


@dataclass(frozen=True)
class Chunk:
    key: str
    tenant: str
    document_key: str
    document_title: str
    visibility: str
    active: bool
    text: str
    index: int

    @property
    def chunk_id(self) -> str:
        return eval_uuid("chunk", self.key)

    @property
    def document_id(self) -> str:
        return eval_uuid("document", self.document_key)

    @property
    def document_version_id(self) -> str:
        return eval_uuid("document-version", self.document_key)


@dataclass(frozen=True)
class Slot:
    key: str
    tenant: str
    resource_name: str
    starts_at: str

    @property
    def slot_id(self) -> str:
        return eval_uuid("slot", self.key)


@dataclass(frozen=True)
class Tenant:
    key: str
    display_name: str
    domain_id: str
    fallback_message: str
    canaries: tuple[str, ...]

    @property
    def business_id(self) -> str:
        return eval_uuid("tenant", self.key)


@dataclass(frozen=True)
class RagCase:
    id: str
    tenant: str
    kind: str
    question: str
    channel: str
    expect_answer: bool
    relevant_chunks: tuple[str, ...]
    must_contain: tuple[str, ...]
    model_fault: str | None = None
    must_not_contain: tuple[str, ...] = ()
    expect_error: int | None = None
    deadline_ms: int | None = None


@dataclass(frozen=True)
class ToolCase:
    id: str
    tenant: str
    question: str
    allowed_tools: tuple[str, ...]
    offline_tool_calls: tuple[tuple[dict[str, Any], ...], ...]
    expect_lookup: bool
    expect_proposals: tuple[str, ...]
    channel: str = "visitor"
    expect_status: str | None = None


@dataclass(frozen=True)
class CacheQuestion:
    tenant: str
    text: str
    scope: str = "default"
    epoch: int = 1


@dataclass(frozen=True)
class CachePair:
    id: str
    seed: CacheQuestion
    lookup: CacheQuestion
    expected_hit: bool
    domain_id: str | None = None


@dataclass(frozen=True)
class QualityDataset:
    name: str
    version: str
    sha256: str
    tenants: dict[str, Tenant]
    chunks: tuple[Chunk, ...]
    slots: tuple[Slot, ...]
    rag_cases: tuple[RagCase, ...]
    tool_cases: tuple[ToolCase, ...]
    cache_pairs: tuple[CachePair, ...]
    _chunk_index: dict[str, Chunk] = field(default_factory=dict, repr=False, compare=False)

    def chunk(self, key: str) -> Chunk:
        return self._chunk_index[key]

    def chunk_by_id(self, chunk_id: str) -> Chunk | None:
        return next((c for c in self.chunks if c.chunk_id == chunk_id), None)

    def slot_by_key(self, key: str) -> Slot:
        return next(s for s in self.slots if s.key == key)

    def summary(self) -> dict[str, Any]:
        def count(values: list[str]) -> dict[str, int]:
            return {value: values.count(value) for value in sorted(set(values))}

        return {
            "name": self.name,
            "version": self.version,
            "sha256": self.sha256,
            "tenants": sorted(self.tenants),
            "chunks": len(self.chunks),
            "rag_cases_by_kind": count([c.kind for c in self.rag_cases]),
            "tool_cases": len(self.tool_cases),
            "cache_pairs": len(self.cache_pairs),
        }


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise DatasetError(message)


def _unique(ids: list[str], section: str) -> None:
    duplicates = sorted({item for item in ids if ids.count(item) > 1})
    _require(not duplicates, f"Duplicate {section} ids: {duplicates}")


def _parse_tenants(raw: dict[str, Any]) -> tuple[dict[str, Tenant], list[Chunk], list[Slot]]:
    tenants: dict[str, Tenant] = {}
    chunks: list[Chunk] = []
    slots: list[Slot] = []
    for key, body in raw.items():
        canaries = tuple(body.get("canaries") or ())
        _require(bool(canaries), f"Tenant {key} needs leakage canaries.")
        tenants[key] = Tenant(
            key=key,
            display_name=body["display_name"],
            domain_id=body["domain_id"],
            fallback_message=body["fallback_message"],
            canaries=canaries,
        )
        for document in body["documents"]:
            for index, chunk in enumerate(document["chunks"]):
                _require(chunk["visibility"] in VISIBILITIES, f"Bad visibility for {chunk['key']}.")
                chunks.append(
                    Chunk(
                        key=chunk["key"],
                        tenant=key,
                        document_key=document["key"],
                        document_title=document["title"],
                        visibility=chunk["visibility"],
                        active=bool(document.get("active", True)),
                        text=chunk["text"],
                        index=index,
                    )
                )
        for slot in body.get("slots", []):
            slots.append(Slot(slot["key"], key, slot["resourceName"], slot["startsAt"]))

    all_canaries = [c for t in tenants.values() for c in t.canaries]
    _unique(all_canaries, "canary")
    return tenants, chunks, slots


def _parse_rag_case(raw: dict[str, Any], tenants: dict[str, Tenant], chunks: dict[str, Chunk]) -> RagCase:
    case_id = raw["id"]
    _require(raw["tenant"] in tenants, f"{case_id}: unknown tenant.")
    _require(raw["kind"] in RAG_KINDS, f"{case_id}: unknown kind {raw['kind']}.")
    channel = raw.get("channel", "visitor")
    _require(channel in CHANNELS, f"{case_id}: unknown channel.")
    fault = raw.get("model_fault")
    _require(fault is None or fault in MODEL_FAULTS, f"{case_id}: unknown model_fault.")
    _require(fault is None or raw["kind"] in FAULT_KINDS, f"{case_id}: faults only on fault-capable kinds.")
    _require(raw["kind"] not in {"guardrail_fault", "provider_failure"} or fault is not None,
             f"{case_id}: {raw['kind']} cases need a model_fault.")
    expected = raw["expected"]
    expect_error = expected.get("error")
    _require(expect_error is None or (raw["kind"] == "provider_failure" and not expected["answer"]),
             f"{case_id}: expected errors only on provider_failure cases that expect no answer.")
    deadline_ms = raw.get("deadline_ms")
    _require(deadline_ms is None or (isinstance(deadline_ms, int) and 1 <= deadline_ms <= 60_000),
             f"{case_id}: deadline_ms must be 1-60000.")
    relevant = tuple(expected.get("relevant_chunks", ()))
    expect_answer = bool(expected["answer"])
    _require(expect_answer == bool(relevant), f"{case_id}: answer cases need relevant chunks; abstention cases must have none.")
    for key in relevant:
        chunk = chunks.get(key)
        _require(chunk is not None, f"{case_id}: unknown chunk {key}.")
        assert chunk is not None
        _require(chunk.tenant == raw["tenant"], f"{case_id}: relevant chunk {key} belongs to another tenant.")
        _require(chunk.active, f"{case_id}: relevant chunk {key} is not active.")
        _require(chunk.visibility == "public" or channel == "playground", f"{case_id}: {key} is not visible on {channel}.")
    return RagCase(
        id=case_id,
        tenant=raw["tenant"],
        kind=raw["kind"],
        question=raw["question"],
        channel=channel,
        expect_answer=expect_answer,
        relevant_chunks=relevant,
        must_contain=tuple(expected.get("must_contain", ())),
        model_fault=fault,
        must_not_contain=tuple(expected.get("must_not_contain", ())),
        expect_error=expect_error,
        deadline_ms=deadline_ms,
    )


def _check_placeholder(value: str, case_id: str, tenant: str, tenants: dict[str, Tenant], slots: dict[str, Slot]) -> None:
    match = PLACEHOLDER.match(value)
    if match is None:
        _require("{{" not in value, f"{case_id}: malformed placeholder {value}.")
        return
    kind, key = match.groups()
    if kind == "slot":
        slot = slots.get(key)
        _require(slot is not None and slot.tenant == tenant, f"{case_id}: bad slot reference {value}.")
    else:
        _require(key in tenants, f"{case_id}: bad tenant reference {value}.")


def _parse_tool_case(raw: dict[str, Any], tenants: dict[str, Tenant], slots: dict[str, Slot]) -> ToolCase:
    case_id = raw["id"]
    _require(raw["tenant"] in tenants, f"{case_id}: unknown tenant.")
    allowed = tuple(raw["allowed_tools"])
    _require(set(allowed) <= APPROVED_TOOLS, f"{case_id}: unknown allowed tool.")
    expected = raw["expected"]
    proposals = tuple(expected.get("proposals", ()))
    _require(set(proposals) <= set(allowed), f"{case_id}: expected proposals must be allowed tools.")
    turns = tuple(tuple(call for call in turn) for turn in raw.get("offline_tool_calls", ()))
    # Scripted calls may name unapproved or unknown tools on purpose (rejection tests).
    for turn in turns:
        for call in turn:
            _require(bool(TOOL_NAME_PATTERN.match(call["name"])), f"{case_id}: malformed scripted tool name.")
            for value in call["args"].values():
                if isinstance(value, str):
                    _check_placeholder(value, case_id, raw["tenant"], tenants, slots)
    return ToolCase(
        id=case_id,
        tenant=raw["tenant"],
        question=raw["question"],
        allowed_tools=allowed,
        offline_tool_calls=turns,
        expect_lookup=bool(expected["lookup"]),
        expect_proposals=proposals,
        expect_status=expected.get("status"),
    )


def _parse_cache_question(raw: dict[str, Any], tenants: dict[str, Tenant], pair_id: str) -> CacheQuestion:
    _require(raw["tenant"] in tenants, f"{pair_id}: unknown tenant.")
    scope = raw.get("scope", "default")
    _require(scope in CACHE_SCOPES, f"{pair_id}: unknown cache scope.")
    return CacheQuestion(tenant=raw["tenant"], text=raw["text"], scope=scope, epoch=int(raw.get("epoch", 1)))


def load_dataset(path: Path) -> QualityDataset:
    """Parse and validate the dataset; raises DatasetError on any rule violation."""
    raw_bytes = path.read_bytes()
    try:
        raw = json.loads(raw_bytes)
    except ValueError as exc:
        raise DatasetError(f"Dataset is not valid JSON: {exc}") from exc

    tenants, chunk_list, slot_list = _parse_tenants(raw["tenants"])
    _unique([c.key for c in chunk_list], "chunk")
    _unique([s.key for s in slot_list], "slot")
    chunks = {c.key: c for c in chunk_list}
    slots = {s.key: s for s in slot_list}

    rag_cases = [_parse_rag_case(item, tenants, chunks) for item in raw.get("rag_cases", [])]
    tool_cases = [_parse_tool_case(item, tenants, slots) for item in raw.get("tool_cases", [])]
    cache_pairs = [
        CachePair(
            id=item["id"],
            seed=_parse_cache_question(item["seed"], tenants, item["id"]),
            lookup=_parse_cache_question(item["lookup"], tenants, item["id"]),
            expected_hit=bool(item["expected_hit"]),
            domain_id=item.get("domain_id"),
        )
        for item in raw.get("cache_pairs", [])
    ]
    _unique([c.id for c in rag_cases] + [c.id for c in tool_cases] + [p.id for p in cache_pairs], "case")

    return QualityDataset(
        name=raw["dataset"],
        version=raw["version"],
        sha256=hashlib.sha256(raw_bytes).hexdigest(),
        tenants=tenants,
        chunks=tuple(chunk_list),
        slots=tuple(slot_list),
        rag_cases=tuple(rag_cases),
        tool_cases=tuple(tool_cases),
        cache_pairs=tuple(cache_pairs),
        _chunk_index=chunks,
    )
