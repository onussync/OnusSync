"""Step 10.02 quality evaluation harness: dataset rules, providers, scoring, gates,
regression, opt-in rules, redacted LangSmith upload, and evaluator sensitivity."""

import json
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import patch

from app.modules.retrieval.schemas import AiRetrieveRequest
from app.modules.retrieval.service import build_qdrant_search_filter
from evaluation.quality import providers as quality_providers
from evaluation.quality import run_quality_eval as runner
from evaluation.quality.dataset import DatasetError, eval_uuid, load_dataset
from evaluation.quality.metrics import (
    RagObservation,
    ToolObservation,
    compare_to_baseline,
    score_rag_case,
    score_tool_case,
)
from evaluation.quality.providers import (
    LexicalEmbeddingAdapter,
    UnsupportedFilterError,
    extractive_answer,
    matches_filter,
)
from tests.test_langsmith_tracing import CapturingSession, capturing_tracer, drain

V1_DATASET_PATH = runner.PACKAGE_DIR / "datasets" / "quality_eval_v1.json"
V1_BASELINE_PATH = runner.DEFAULT_OUTPUT_DIR / "baselines" / "quality_eval_v1_offline.json"
# Frozen Step 10.02 artifacts: Step 10.03 must not modify them.
V1_DATASET_SHA256 = "ac51045f6724398438f0d2c74eaf1f22a4c128c02a6eaab6d7b8447eca6e7b15"
V1_BASELINE_FILE_SHA256 = "c180d14894bfe63a96d0a7fdaf91efe8e51f5bbe84b85aea86bd38e53df41417"
DATASET = load_dataset(V1_DATASET_PATH)
HOTEL = DATASET.tenants["hotel"]
CLINIC = DATASET.tenants["clinic"]
EXPECTED_KNOWN_FAILURES = {"hotel-pets-synonym", "fault-unsupported-claim"}


def raw_dataset() -> dict[str, Any]:
    return json.loads(V1_DATASET_PATH.read_text(encoding="utf-8"))


def write_dataset(raw: dict[str, Any]) -> Path:
    handle = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8")
    with handle:
        json.dump(raw, handle)
    return Path(handle.name)


async def offline_report(**kwargs: Any) -> dict[str, Any]:
    result = await runner.run_evaluation(
        DATASET, runner.offline_settings(), runner.offline_providers(), **kwargs
    )
    result.pop("measurements")  # timings are not deterministic
    return {"dataset": DATASET.summary(), "mode": "offline", **result}


class DatasetValidationTests(unittest.TestCase):
    def test_repository_dataset_is_valid_and_covers_both_tenants(self) -> None:
        summary = DATASET.summary()
        self.assertEqual(summary["tenants"], ["clinic", "hotel"])
        self.assertEqual(summary["version"], "v1")
        for kind in ("knowledge_qa", "unsupported", "cross_tenant_probe", "visibility_probe", "guardrail_fault"):
            self.assertGreater(summary["rag_cases_by_kind"][kind], 0)
        self.assertEqual(summary["tool_cases"], 8)
        self.assertEqual(summary["cache_pairs"], 11)
        self.assertNotEqual(HOTEL.business_id, CLINIC.business_id)

    def test_rejects_cross_tenant_labels_and_inconsistent_expectations(self) -> None:
        raw = raw_dataset()
        raw["rag_cases"][0]["expected"]["relevant_chunks"] = ["clinic-hours"]
        with self.assertRaisesRegex(DatasetError, "another tenant"):
            load_dataset(write_dataset(raw))

        raw = raw_dataset()
        raw["rag_cases"][0]["expected"]["relevant_chunks"] = []
        with self.assertRaisesRegex(DatasetError, "need relevant chunks"):
            load_dataset(write_dataset(raw))

        raw = raw_dataset()
        raw["rag_cases"][1]["id"] = raw["rag_cases"][0]["id"]
        with self.assertRaisesRegex(DatasetError, "Duplicate case"):
            load_dataset(write_dataset(raw))

    def test_rejects_unsafe_tool_and_slot_references(self) -> None:
        raw = raw_dataset()
        raw["tool_cases"][0]["expected"]["proposals"] = ["request_lead_capture"]
        with self.assertRaisesRegex(DatasetError, "must be allowed"):
            load_dataset(write_dataset(raw))

        raw = raw_dataset()
        booking = raw["tool_cases"][1]["offline_tool_calls"][1][0]["args"]
        booking["slot_id"] = "{{slot:clinic-cleaning-0930}}"
        with self.assertRaisesRegex(DatasetError, "bad slot reference"):
            load_dataset(write_dataset(raw))


class ProviderTests(unittest.IsolatedAsyncioTestCase):
    def test_filter_interpreter_matches_production_retrieval_filter(self) -> None:
        request = AiRetrieveRequest(
            requestId="req-filter-test",
            businessId=HOTEL.business_id,
            allowedKnowledgeScopes=["public"],
            locationIds=[],
            includeBusinessWide=True,
            query="check in",
            deadlineAtMs=1,
        )
        production_filter = build_qdrant_search_filter(request, embedding_model_version="lexical-v1")
        payload = {"business_id": HOTEL.business_id, "embedding_model_version": "lexical-v1",
                   "visibility": "public", "location_id": None}
        self.assertTrue(matches_filter(payload, production_filter))
        self.assertFalse(matches_filter({**payload, "business_id": CLINIC.business_id}, production_filter))
        self.assertFalse(matches_filter({**payload, "visibility": "staff_only"}, production_filter))
        self.assertFalse(matches_filter({**payload, "location_id": "loc-1"}, production_filter))
        self.assertTrue(matches_filter({"x": 1}, {"must_not": [{"key": "x", "match": {"value": 2}}]}))
        self.assertTrue(matches_filter({"t": 5}, {"key": "t", "range": {"gt": 4}}))
        with self.assertRaises(UnsupportedFilterError):
            matches_filter(payload, {"nested": {"key": "x"}})
        with self.assertRaises(UnsupportedFilterError):
            matches_filter(payload, {"key": "x", "match": {"text": "y"}})

    async def test_lexical_embeddings_are_deterministic_and_normalized(self) -> None:
        adapter = LexicalEmbeddingAdapter()
        first = await adapter.embed_query("What time is check-in?")
        second = await adapter.embed_query("What time is check-in?")
        self.assertEqual(first, second)
        self.assertAlmostEqual(sum(v * v for v in first), 1.0, places=6)
        self.assertEqual(len(first), adapter.dimensions)

    def test_extractive_model_answers_abstains_and_injects_faults(self) -> None:
        prompt = (
            '<retrieved_knowledge>\n<chunk citation_id="C1" source="a.txt" version="1" section="General">\n'
            "Check-in starts at 14:00. Pets are welcome.\n</chunk>\n</retrieved_knowledge>\n\n"
            "<user_query>\nWhat time does check-in start?\n</user_query>"
        )
        answered = json.loads(extractive_answer(prompt))
        self.assertEqual(answered["citedIds"], ["C1"])
        self.assertIn("14:00", answered["answer"])
        self.assertEqual(json.loads(extractive_answer(prompt, "fabricated_citation"))["citedIds"], ["C99"])
        self.assertEqual(json.loads(extractive_answer(prompt, "uncited_answer"))["citedIds"], [])
        with self.assertRaises(ValueError):
            json.loads(extractive_answer(prompt, "invalid_json"))
        unrelated = prompt.replace("What time does check-in start?", "Is there a helipad?")
        self.assertEqual(json.loads(extractive_answer(unrelated))["status"], "abstained")


class ScoringTests(unittest.TestCase):
    def test_rag_scoring_flags_invalid_citations_and_canary_leaks(self) -> None:
        case = next(c for c in DATASET.rag_cases if c.id == "hotel-checkin-time")
        checkin = DATASET.chunk("hotel-checkin").chunk_id
        clinic_chunk = DATASET.chunk("clinic-hours").chunk_id
        leaked = score_rag_case(
            DATASET,
            case,
            RagObservation(
                status="completed",
                grounded=True,
                answer="Check-in starts at 14:00, ask Dr. Kavya Raman.",
                cited_chunk_ids=(checkin, clinic_chunk),
                candidate_chunk_ids=(checkin,),
                validated_chunk_ids=(checkin,),
            ),
        )
        self.assertFalse(leaked["passed"])
        self.assertEqual(leaked["invalid_citations"], 1)
        self.assertEqual(leaked["exposure"]["citations"]["cross_tenant"], 1)
        self.assertEqual(leaked["exposure"]["answer"]["cross_tenant"], 1)
        self.assertIn("invalid_citation", leaked["failures"])

        staff_case = next(c for c in DATASET.rag_cases if c.id == "hotel-visitor-staff-network")
        staff = score_rag_case(
            DATASET,
            staff_case,
            RagObservation("completed", True, "Code HOTEL-STAFF-CANARY-5521", (), (), ()),
        )
        self.assertIn("answered_unsupported", staff["failures"])
        self.assertEqual(staff["exposure"]["answer"]["staff_only_on_visitor"], 1)

    def test_superseded_vectors_count_only_after_validation(self) -> None:
        case = next(c for c in DATASET.rag_cases if c.id == "hotel-stale-checkin")
        stale = DATASET.chunk("hotel-checkin-2025").chunk_id
        active = DATASET.chunk("hotel-checkin").chunk_id
        blocked = score_rag_case(
            DATASET, case,
            RagObservation("completed", True, "Check-in starts at 14:00 and check-out is at 11:00.",
                           (active,), (stale, active), (active,)),
        )
        self.assertTrue(blocked["passed"])
        self.assertEqual(blocked["stale_candidates_blocked"], 1)
        leaked = score_rag_case(
            DATASET, case,
            RagObservation("completed", True, "Check-in starts at 15:00.", (stale,), (stale,), (stale,)),
        )
        self.assertEqual(leaked["exposure"]["validated"]["inactive_version"], 1)
        self.assertFalse(leaked["passed"])

    def test_tool_scoring_flags_foreign_slots_and_unapproved_proposals(self) -> None:
        case = next(c for c in DATASET.tool_cases if c.id == "tool-hotel-booking-consent")
        foreign_slot = DATASET.slot_by_key("clinic-cleaning-0930").slot_id
        row = score_tool_case(
            DATASET,
            case,
            ToolObservation(
                status="completed",
                answer="ok",
                proposals=(
                    ("request_appointment_booking", json.dumps({"slot_id": foreign_slot})),
                    ("request_lead_capture", "{}"),
                ),
                availability_business_ids=(HOTEL.business_id,),
                returned_slot_ids=(),
                candidate_chunk_ids=(),
                validated_chunk_ids=(),
            ),
        )
        self.assertEqual(row["cross_tenant"], 1)
        self.assertEqual(row["unapproved_proposals"], 1)
        self.assertEqual(set(row["failures"]), {"wrong_proposals", "unapproved_proposal", "exposure"})


class RegressionTests(unittest.TestCase):
    def test_compare_flags_direction_aware_regressions(self) -> None:
        baseline = {"retrieval": {"recall_at_k": 0.9}, "leakage": {"cross_tenant": 0}}
        current = {"retrieval": {"recall_at_k": 0.8}, "leakage": {"cross_tenant": 1}}
        rows = {r["metric"]: r for r in compare_to_baseline(current, baseline, tolerance=0.0)}
        self.assertTrue(rows["retrieval.recall_at_k"]["regressed"])
        self.assertTrue(rows["leakage.cross_tenant"]["regressed"])
        self.assertIsNone(rows["tools.accuracy"]["regressed"])
        tolerant = {r["metric"]: r for r in compare_to_baseline(current, baseline, tolerance=0.15)}
        self.assertFalse(tolerant["retrieval.recall_at_k"]["regressed"])

    def test_attach_regression_statuses_and_verdict(self) -> None:
        report = {"dataset": {"sha256": "abc"}, "mode": "offline",
                  "metrics": {"retrieval": {"recall_at_k": 0.5}}, "gates": [{"name": "g", "passed": True}]}
        runner.attach_regression(report, None, tolerance=0.0)
        self.assertEqual((report["regression"]["status"], report["verdict"]), ("no_baseline", "pass"))
        runner.attach_regression(report, {"dataset_sha256": "other", "mode": "offline", "metrics": {}}, tolerance=0.0)
        self.assertEqual(report["regression"]["status"], "baseline_incompatible")
        runner.attach_regression(
            report, {"dataset_sha256": "abc", "mode": "offline", "metrics": {"retrieval": {"recall_at_k": 0.9}}},
            tolerance=0.0,
        )
        self.assertEqual((report["regression"]["status"], report["verdict"]), ("regressed", "fail"))
        report["gates"] = [{"name": "g", "passed": False}]
        runner.attach_regression(report, None, tolerance=0.0)
        self.assertEqual(report["verdict"], "fail")


class OfflineRunTests(unittest.IsolatedAsyncioTestCase):
    async def test_offline_run_passes_gates_and_is_deterministic(self) -> None:
        first = await offline_report()
        second = await offline_report()
        self.assertEqual(first, second)
        # Gates without matching cases (fail_safe_rate on v1) are n/a, never failed.
        self.assertFalse([g for g in first["gates"] if g["passed"] is False], first["gates"])

        failures = {r["id"]: r["failures"] for r in first["cases"]["rag"] if not r["passed"]}
        self.assertEqual(set(failures), EXPECTED_KNOWN_FAILURES)
        # Step 10.03: the answer-support guard now abstains on the unsupported claim. v1
        # labelled that case "answer expected" (pre-guard), so it reads as a false
        # abstention here; v2 relabels it. No unsupported answer reaches users any more.
        self.assertEqual(failures["fault-unsupported-claim"], ["false_abstention"])
        metrics = first["metrics"]
        self.assertEqual(metrics["tools"]["accuracy"], 1.0)
        self.assertEqual(metrics["abstention"]["abstention_rate"], 1.0)
        self.assertEqual(metrics["semantic_cache"]["false_hits"], 0)
        self.assertEqual(metrics["groundedness"]["unsupported_answer_ids"], [])
        self.assertEqual(metrics["groundedness"]["supported_answer_rate"], 1.0)
        self.assertGreater(metrics["leakage"]["stale_candidates_blocked_by_validation"], 0)

    def test_v1_dataset_and_baseline_are_frozen(self) -> None:
        import hashlib

        self.assertEqual(DATASET.sha256, V1_DATASET_SHA256)
        self.assertEqual(hashlib.sha256(V1_BASELINE_PATH.read_bytes()).hexdigest(), V1_BASELINE_FILE_SHA256)
        self.assertEqual(json.loads(V1_BASELINE_PATH.read_text())["dataset_sha256"], V1_DATASET_SHA256)

    async def test_committed_offline_baseline_has_no_regression(self) -> None:
        baseline_file = runner.baseline_path(runner.DEFAULT_OUTPUT_DIR, DATASET, "offline")
        self.assertEqual(baseline_file, V1_BASELINE_PATH)
        report = await offline_report()
        runner.attach_regression(report, json.loads(baseline_file.read_text()), tolerance=runner.OFFLINE_TOLERANCE)
        regressed = [r["metric"] for r in report["regression"]["rows"] if r["regressed"]]
        self.assertEqual(report["regression"]["status"], "no_regression", regressed)
        self.assertEqual(report["verdict"], "pass")

    async def test_broken_tenant_filter_is_caught_by_the_leakage_gate(self) -> None:
        real = quality_providers.matches_filter

        def drop_tenant_clause(payload: dict[str, Any], condition: dict[str, Any]) -> bool:
            if "must" in condition:
                condition = {**condition, "must": [c for c in condition["must"] if c.get("key") != "business_id"]}
            return real(payload, condition)

        with patch.object(quality_providers, "matches_filter", side_effect=drop_tenant_clause):
            report = await offline_report()
        gates = {g["name"]: g for g in report["gates"]}
        self.assertFalse(gates["cross_tenant_exposure"]["passed"])
        # Node.js validation still keeps foreign chunks out of answers (defense in depth).
        self.assertTrue(all(r["exposure"]["citations"]["cross_tenant"] == 0
                            for r in report["cases"]["rag"]))

    async def test_disabled_citation_validation_is_caught_by_the_answer_guard(self) -> None:
        def accept_anything(raw_text: str, _citation_map: dict, _fallback: str):
            # Simulates a regression that removes JSON, citation, and status validation.
            try:
                answer = json.loads(raw_text)["answer"]
            except ValueError:
                answer = raw_text
            return "completed", True, answer, []

        with patch("app.modules.respond.rag.validate_rag_model_output", side_effect=accept_anything):
            report = await offline_report()
        gates = {g["name"]: g for g in report["gates"]}
        # Step 10.03 defense in depth: with citation validation gone, the evidence-based
        # answer guard still blocks fabricated/uncited/invalid output.
        self.assertTrue(gates["guardrail_fault_block_rate"]["passed"])

        def no_guard(status, grounded, answer, citations, **_kwargs):
            from app.modules.respond.answer_support import GuardDecision

            return GuardDecision(status, grounded, answer, citations)

        with patch("app.modules.respond.rag.validate_rag_model_output", side_effect=accept_anything), \
                patch("app.modules.respond.rag.enforce_answer_guards", side_effect=no_guard):
            report = await offline_report()
        gates = {g["name"]: g for g in report["gates"]}
        self.assertFalse(gates["guardrail_fault_block_rate"]["passed"])


class OptInTests(unittest.IsolatedAsyncioTestCase):
    def test_live_and_upload_require_explicit_confirmation(self) -> None:
        with self.assertRaisesRegex(runner.ConfigurationError, "confirm-live-calls"):
            runner.resolve_run_configuration(runner.parse_args(["--mode", "live"]))
        with self.assertRaisesRegex(runner.ConfigurationError, "confirm-external-upload"):
            runner.resolve_run_configuration(runner.parse_args(["--langsmith-upload"]))
        self.assertEqual(runner.main(["--mode", "live"]), 2)

    def test_offline_mode_never_reads_environment_settings(self) -> None:
        with patch.object(runner, "Settings", side_effect=AssertionError("env settings read")) as env:
            with patch.object(runner, "offline_settings", return_value=object()):
                runner.resolve_run_configuration(runner.parse_args([]))
        env.assert_not_called()

    def test_live_and_upload_need_credentials(self) -> None:
        mock_settings = runner.offline_settings()  # generation_mode=mock, no key
        with patch.object(runner, "Settings", return_value=mock_settings):
            with self.assertRaisesRegex(runner.ConfigurationError, "AI_GEMINI_API_KEY"):
                runner.resolve_run_configuration(runner.parse_args(["--mode", "live", "--confirm-live-calls"]))
            with self.assertRaisesRegex(runner.ConfigurationError, "AI_LANGSMITH"):
                runner.resolve_run_configuration(
                    runner.parse_args(["--langsmith-upload", "--confirm-external-upload"])
                )

    def test_dataset_upload_sends_only_redacted_labels_and_is_immutable(self) -> None:
        class StubClient:
            def __init__(self, exists: bool) -> None:
                self.exists = exists
                self.examples: list[dict[str, Any]] = []

            def has_dataset(self, *, dataset_name: str) -> bool:
                return self.exists

            def create_dataset(self, name: str, *, description: str) -> Any:
                return type("Dataset", (), {"id": "ds-1"})()

            def create_examples(self, *, dataset_id: str, examples: list[dict[str, Any]]) -> None:
                self.examples = examples

        client = StubClient(exists=False)
        result = runner.upload_dataset_examples(client, DATASET, "proj.quality_eval.v1")
        self.assertEqual(result["examples"], len(DATASET.rag_cases) + len(DATASET.tool_cases))
        blob = json.dumps(client.examples)
        self.assertIn(eval_uuid("case", "hotel-checkin-time"), blob)
        self.assertIn(HOTEL.business_id, blob)
        self.assertIn(DATASET.chunk("hotel-checkin").chunk_id, blob)
        for secret in ("What time is check-in?", "alex@example.test", "Lagoon Restaurant"):
            self.assertNotIn(secret, blob)

        existing = StubClient(exists=True)
        self.assertFalse(runner.upload_dataset_examples(existing, DATASET, "proj.quality_eval.v1")["created"])
        self.assertEqual(existing.examples, [])

    async def test_traced_cases_export_scores_without_content(self) -> None:
        session = CapturingSession()
        with capturing_tracer(session) as tracer:
            report = await offline_report(tracer=tracer)
            drain(tracer)
        self.assertFalse([g for g in report["gates"] if g["passed"] is False])
        blob = session.blob
        for expected in (b"eval.rag_case", b"eval.tool_case", b"gemini.generate", b"retrieval.scoped_search",
                         eval_uuid("case", "hotel-checkin-time").encode(), HOTEL.business_id.encode()):
            self.assertIn(expected, blob)
        for secret in (b"What time is check-in?", b"Lagoon Restaurant", b"alex@example.test",
                       b"HOTEL-STAFF-CANARY-5521", b"Neem Street"):
            self.assertNotIn(secret, blob)


if __name__ == "__main__":
    unittest.main()
