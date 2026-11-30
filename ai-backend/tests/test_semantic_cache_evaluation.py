"""Semantic cache evaluation harness tests: dataset rules, metrics, selection, decisions, and integrations."""

import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import httpx2

from app.integrations.gemini_embeddings import GeminiEmbeddingAdapter
from app.integrations.qdrant_client import QdrantVectorStore
from app.modules.semantic_cache.identity import SEMANTIC_CACHE_PAYLOAD_INDEXES
from app.modules.semantic_cache.policy import HOTEL_DOMAIN_POLICY_V1, evaluate_eligibility
from evaluation.semantic_cache.dataset import DatasetError, load_dataset
from evaluation.semantic_cache.metrics import (
    MIN_USEFUL_RECALL,
    Candidate,
    Observation,
    classify,
    decide,
    evaluate,
    isolation_violations,
    predict,
    select_threshold,
)
from evaluation.semantic_cache.run_threshold_eval import DEFAULT_DATASET, RatePacer

SEED = {"type": "seed", "split": "tuning", "cluster": "c1", "family": "f1", "tenant": "T01",
        "lang": "en", "epoch": 1, "scope": "default"}
LOOKUP = {"type": "lookup", "split": "tuning", "cluster": "c1", "family": "f1", "tenant": "T01",
          "lang": "en", "epoch": 1, "scope": "default", "category": "paraphrase",
          "expected_eligible": True}


def write_jsonl(records: list[dict]) -> Path:
    handle = tempfile.NamedTemporaryFile("w", suffix=".jsonl", delete=False, encoding="utf-8")
    with handle:
        for record in records:
            handle.write(json.dumps(record) + "\n")
    return Path(handle.name)


def obs(expected: str | None, candidates: list[tuple[str, float, bool]], *, eligible: bool = True,
        split: str = "tuning", isolation_ok: bool = True, lookup_id: str = "L1") -> Observation:
    return Observation(
        lookup_id=lookup_id,
        split=split,
        category="paraphrase",
        expected_seed=expected,
        eligible=eligible,
        candidates=tuple(Candidate(s, score, guard, isolation_ok) for s, score, guard in candidates),
    )


class RepositoryDatasetTests(unittest.TestCase):
    def test_repository_dataset_is_valid_and_split_by_cluster(self) -> None:
        dataset = load_dataset(DEFAULT_DATASET)
        summary = dataset.summary()
        self.assertGreaterEqual(summary["seeds"], 40)
        self.assertGreaterEqual(summary["lookups"], 200)
        self.assertEqual(set(summary["lookups_by_split"]), {"tuning", "heldout"})
        clusters: dict[str, set[str]] = {}
        for record in (*dataset.seeds, *dataset.lookups):
            clusters.setdefault(record.cluster, set()).add(record.split)
        self.assertTrue(all(len(splits) == 1 for splits in clusters.values()))
        for category in ("cross_tenant", "stale_epoch", "scope_mismatch", "personalized",
                         "tool_or_action", "unsupported_language", "hard_negative"):
            self.assertIn(category, summary["lookups_by_category"])
        self.assertTrue({"ta", "tanglish"}.issubset(summary["lookups_by_language"]))

    def test_policy_labels_match_dataset_eligibility_labels(self) -> None:
        dataset = load_dataset(DEFAULT_DATASET)
        for lookup in dataset.lookups:
            with self.subTest(lookup=lookup.id):
                decision = evaluate_eligibility(lookup.text, domain_policy=HOTEL_DOMAIN_POLICY_V1)
                self.assertEqual(decision.eligible, lookup.expected_eligible)


class DatasetValidationTests(unittest.TestCase):
    def test_rejects_cluster_spanning_splits(self) -> None:
        path = write_jsonl([
            {**SEED, "id": "S1", "text": "Is breakfast included?"},
            {**LOOKUP, "id": "L1", "split": "heldout", "expected_seed": None,
             "category": "hard_negative", "text": "Is lunch included?"},
        ])
        with self.assertRaisesRegex(DatasetError, "spans splits"):
            load_dataset(path)

    def test_rejects_expected_reuse_across_tenants_or_ineligible_categories(self) -> None:
        cross = write_jsonl([
            {**SEED, "id": "S1", "text": "Is breakfast included?"},
            {**LOOKUP, "id": "L1", "tenant": "T02", "category": "cross_tenant",
             "expected_seed": "S1", "text": "Is breakfast included?"},
        ])
        with self.assertRaisesRegex(DatasetError, "cannot expect reuse"):
            load_dataset(cross)
        ineligible = write_jsonl([
            {**SEED, "id": "S1", "text": "Is breakfast included?"},
            {**LOOKUP, "id": "L1", "category": "personalized", "expected_eligible": False,
             "expected_seed": "S1", "text": "Is breakfast included in my stay?"},
        ])
        with self.assertRaisesRegex(DatasetError, "cannot expect reuse"):
            load_dataset(ineligible)

    def test_rejects_unknown_seed_reference(self) -> None:
        path = write_jsonl([
            {**SEED, "id": "S1", "text": "Is breakfast included?"},
            {**LOOKUP, "id": "L1", "expected_seed": "S9", "text": "Is breakfast free?"},
        ])
        with self.assertRaisesRegex(DatasetError, "unknown seed"):
            load_dataset(path)


class MetricsTests(unittest.TestCase):
    def test_predict_skips_guard_failures_and_respects_threshold(self) -> None:
        observation = obs("S2", [("S1", 0.97, False), ("S2", 0.93, True)])
        self.assertEqual(predict(observation, 0.90, use_guard=True), "S2")
        self.assertEqual(predict(observation, 0.90, use_guard=False), "S1")
        self.assertIsNone(predict(observation, 0.95, use_guard=True))
        self.assertIsNone(predict(obs("S1", [("S1", 0.99, True)], eligible=False), 0.5, use_guard=True))

    def test_wrong_seed_reuse_is_a_false_positive(self) -> None:
        self.assertEqual(classify("S1", "S2"), "FP")
        self.assertEqual(classify(None, "S2"), "FP")
        self.assertEqual(classify("S1", "S1"), "TP")
        self.assertEqual(classify("S1", None), "FN")
        self.assertEqual(classify(None, None), "TN")

    def test_evaluate_precision_recall_and_hit_rate(self) -> None:
        rows = [
            obs("S1", [("S1", 0.95, True)], lookup_id="L1"),
            obs(None, [("S1", 0.92, True)], lookup_id="L2"),
            obs("S2", [], lookup_id="L3"),
            obs(None, [], eligible=False, lookup_id="L4"),
        ]
        metrics = evaluate(rows, 0.90, use_guard=True)
        self.assertEqual((metrics["tp"], metrics["fp"], metrics["fn"], metrics["tn"]), (1, 1, 1, 1))
        self.assertEqual(metrics["precision"], 0.5)
        self.assertEqual(metrics["recall"], 0.5)
        self.assertEqual(metrics["hit_rate"], round(2 / 3, 4))
        self.assertEqual(metrics["false_positive_ids"], ["L2"])

    def test_select_threshold_requires_zero_false_positives_and_adds_margin(self) -> None:
        rows = [
            obs("S1", [("S1", 0.95, True)], lookup_id="L1"),
            obs(None, [("S1", 0.88, True)], lookup_id="L2"),
        ]
        selection = select_threshold(rows, use_guard=True)
        self.assertEqual(selection["lowest_zero_fp"], 0.89)
        self.assertEqual(selection["recommended"], 0.9)
        always_wrong = [obs(None, [("S1", 0.999, True)])]
        self.assertIsNone(select_threshold(always_wrong, use_guard=True)["recommended"])

    def test_isolation_violations_are_reported(self) -> None:
        rows = [obs(None, [("S1", 0.75, True)], isolation_ok=False, lookup_id="L9")]
        self.assertEqual(isolation_violations(rows), ["L9"])


def task_result(recommended: float | None, *, fp_heldout: int = 0, recall: float = 0.6) -> dict:
    metrics = {"fp": 0, "recall": recall}
    return {
        "selection": {"recommended": recommended},
        "at_recommended": {"tuning": metrics, "heldout": {**metrics, "fp": fp_heldout}},
    }


class DecisionTests(unittest.TestCase):
    def test_retrieval_query_preferred_when_it_qualifies(self) -> None:
        decision = decide(
            {"RETRIEVAL_QUERY": task_result(0.9), "SEMANTIC_SIMILARITY": task_result(0.93)},
            isolation_violation_count=0,
            eligibility_leak_count=0,
        )
        self.assertEqual(decision["verdict"], "integration_justified")
        self.assertEqual((decision["task_type"], decision["threshold"]), ("RETRIEVAL_QUERY", 0.9))

    def test_second_embedding_verdict_when_only_semantic_similarity_qualifies(self) -> None:
        decision = decide(
            {"RETRIEVAL_QUERY": task_result(0.9, fp_heldout=1), "SEMANTIC_SIMILARITY": task_result(0.93)},
            isolation_violation_count=0,
            eligibility_leak_count=0,
        )
        self.assertEqual(decision["verdict"], "integration_requires_second_embedding_call")

    def test_keep_disabled_on_blockers_heldout_fp_or_low_recall(self) -> None:
        good = {"RETRIEVAL_QUERY": task_result(0.9), "SEMANTIC_SIMILARITY": task_result(0.9)}
        self.assertEqual(
            decide(good, isolation_violation_count=1, eligibility_leak_count=0)["verdict"], "keep_disabled"
        )
        self.assertEqual(
            decide(good, isolation_violation_count=0, eligibility_leak_count=2)["verdict"], "keep_disabled"
        )
        low = MIN_USEFUL_RECALL / 2
        weak = {"RETRIEVAL_QUERY": task_result(0.9, recall=low), "SEMANTIC_SIMILARITY": task_result(None)}
        self.assertEqual(
            decide(weak, isolation_violation_count=0, eligibility_leak_count=0)["verdict"], "keep_disabled"
        )


class FakeEmbedClient:
    def __init__(self, dimensions: int) -> None:
        self.calls: list[tuple[list[str], str]] = []
        dims = dimensions

        async def embed_content(*, model: str, contents: list[str], config: object) -> object:
            self.calls.append((list(contents), config.task_type))  # type: ignore[attr-defined]
            return SimpleNamespace(embeddings=[SimpleNamespace(values=[0.1] * dims) for _ in contents])

        self.aio = SimpleNamespace(models=SimpleNamespace(embed_content=embed_content))


class IntegrationPrimitiveTests(unittest.TestCase):
    def test_embed_questions_allowlists_task_types_batches_and_counts_calls(self) -> None:
        client = FakeEmbedClient(128)
        adapter = GeminiEmbeddingAdapter(api_key="unused", dimensions=128, batch_size=2, client=client)
        vectors = asyncio.run(adapter.embed_questions(["a", "b", "c"], task_type="SEMANTIC_SIMILARITY"))
        self.assertEqual(len(vectors), 3)
        self.assertEqual(adapter.api_call_count, 2)
        self.assertEqual({task for _, task in client.calls}, {"SEMANTIC_SIMILARITY"})
        with self.assertRaises(ValueError):
            asyncio.run(adapter.embed_questions(["a"], task_type="RETRIEVAL_DOCUMENT"))

    def test_qdrant_custom_payload_indexes_and_idempotent_collection_delete(self) -> None:
        requests: list[tuple[str, str, dict | None]] = []

        def handler(request: httpx2.Request) -> httpx2.Response:
            body = json.loads(request.content) if request.content else None
            requests.append((request.method, request.url.path, body))
            if request.method == "GET":
                return httpx2.Response(404, json={"status": "not found"})
            if request.method == "DELETE":
                return httpx2.Response(404, json={"status": "not found"})
            return httpx2.Response(200, json={"result": True})

        store = QdrantVectorStore(base_url="http://qdrant.test", transport=httpx2.MockTransport(handler))
        asyncio.run(store.ensure_collection("cache", 8, payload_indexes=SEMANTIC_CACHE_PAYLOAD_INDEXES))
        indexed = {body["field_name"]: body["field_schema"] for m, p, body in requests if p.endswith("/index")}
        self.assertEqual(indexed["knowledge_epoch"], "integer")
        self.assertEqual(indexed["expires_at"], "integer")
        self.assertNotIn("document_id", indexed)
        asyncio.run(store.delete_collection("cache"))
        self.assertEqual(requests[-1][:2], ("DELETE", "/collections/cache"))

    def test_rate_pacer_admits_within_budget_without_waiting(self) -> None:
        pacer = RatePacer(10)
        asyncio.run(pacer.acquire(4))
        asyncio.run(pacer.acquire(6))
        self.assertEqual(pacer.waited_seconds, 0.0)


if __name__ == "__main__":
    unittest.main()
