"""Live semantic cache benchmark through the real Node.js API (Step 09.02b).

Prerequisites: Node.js and FastAPI running against PostgreSQL, Qdrant, Redis, and
Gemini; a staff owner of a business with an indexed hotel document. FastAPI must log
``BENCH_CALL embed|llm`` lines (benchmark launcher) to ``--server-log`` so that real
Gemini API calls are counted per turn. Run once per FastAPI mode::

    .venv/bin/python -m evaluation.semantic_cache.benchmark_live --phase active ...

Each turn uses a fresh single-turn conversation unless stated. No secrets are printed.
"""

from __future__ import annotations

import argparse
import json
import os
import statistics
import time
import uuid
from pathlib import Path
from typing import Any

import httpx2

SEEDS = [
    "What time is check-in?",
    "Is breakfast included?",
    "What is the cancellation policy?",
    "How much is a Deluxe room per night?",
]
PARAPHRASES = [
    ("When does check-in begin?", 0),
    ("Is breakfast complimentary?", 1),
    ("Can you explain the cancellation policy?", 2),
    ("What is the nightly rate for a Deluxe room?", 3),
]
HARD_NEGATIVES = [
    "What time is check-out?",
    "Is lunch included?",
    "How much is a Standard room per night?",
    "Is breakfast not included?",
]
BASELINE = [
    "Is Wi-Fi free for guests?",
    "Is parking provided?",
    "How long do refunds take to process?",
    "What is the charge for early check-in?",
]


class Bench:
    def __init__(self, args: argparse.Namespace) -> None:
        self.args = args
        self.client = httpx2.Client(base_url=args.node_url, timeout=60.0)
        self.business = args.business_id
        self.csrf = ""
        self.log_offset = self._log_size()

    def _log_size(self) -> int:
        path = Path(self.args.server_log)
        return path.stat().st_size if path.exists() else 0

    def _calls_since_last(self) -> dict[str, Any]:
        with open(self.args.server_log, encoding="utf-8", errors="replace") as handle:
            handle.seek(self.log_offset)
            lines = handle.read().splitlines()
        self.log_offset = self._log_size()
        outcome = next((l.split("outcome=")[1].split()[0] for l in lines if "semantic_cache mode=" in l), None)
        return {
            "embed_calls": sum("BENCH_CALL embed" in l for l in lines),
            "llm_calls": sum("BENCH_CALL llm" in l for l in lines),
            "semantic_outcome": outcome,
        }

    def login(self) -> None:
        response = self.client.post(
            "/api/v1/auth/login",
            json={"email": self.args.email, "password": os.environ["BENCH_STAFF_PASSWORD"]},
        )
        response.raise_for_status()
        self.csrf = response.json()["session"]["csrfToken"]

    def _post(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        response = self.client.post(path, json=body, headers={"x-csrf-token": self.csrf})
        if response.status_code >= 400:
            raise RuntimeError(f"{path} -> {response.status_code} {response.text[:300]}")
        return response.json()

    def ensure_assistant(self) -> str:
        if self.args.assistant_id:
            return self.args.assistant_id
        body = self._post(
            f"/api/v1/businesses/{self.business}/assistants",
            {
                "displayName": "Semantic Cache Bench",
                "description": "Synthetic semantic cache benchmark assistant.",
                "welcomeMessage": "Hello! Ask me about the hotel.",
                "systemInstructions": "Answer hotel questions using the knowledge base only.",
                "language": "en",
                "tone": "professional",
                "fallbackMessage": "Sorry, I do not have that information.",
                "modelSettings": {"temperature": 0.2, "maxOutputTokens": 512, "maxContextMessages": 10},
                "allowedTools": [],
                "allowedKnowledgeScopes": ["public", "staff_only"],
                "knowledgeLocationScope": "business_wide",
                "knowledgeLocationIds": [],
            },
        )
        assistant_id = body["assistant"]["id"]
        self._post(
            f"/api/v1/businesses/{self.business}/assistants/{assistant_id}/versions/{body['version']['id']}/publish",
            {},
        )
        print(f"assistant_id={assistant_id}")
        return str(assistant_id)

    def new_conversation(self, assistant_id: str) -> str:
        body = self._post(
            f"/api/v1/businesses/{self.business}/conversations",
            {"assistantId": assistant_id, "channel": "playground"},
        )
        return body["conversation"]["id"]

    def turn(self, conversation_id: str, content: str, label: str) -> dict[str, Any]:
        self._calls_since_last()
        started = time.perf_counter()
        body = self._post(
            f"/api/v1/businesses/{self.business}/conversations/{conversation_id}/turns",
            {"content": content, "idempotencyKey": uuid.uuid4().hex},
        )
        elapsed_ms = round((time.perf_counter() - started) * 1000)
        time.sleep(0.3)  # let the server flush its log lines
        meta = body["assistantMessage"].get("metadata", {})
        row = {
            "label": label,
            "question": content,
            "e2e_ms": elapsed_ms,
            "cache_layer": meta.get("cacheLayer"),
            "similarity": meta.get("semanticSimilarity"),
            "total_tokens": meta.get("totalTokens"),
            "grounded": meta.get("grounded"),
            "citations": len(json.loads(meta["citationsJson"])) if meta.get("citationsJson") else 0,
            "answer": body["assistantMessage"]["content"][:160],
            **self._calls_since_last(),
        }
        print(json.dumps({k: row[k] for k in row if k != "answer"}))
        return row

    def bump_epoch(self) -> None:
        """Toggle document visibility twice; each change bumps knowledge_epoch in PostgreSQL."""
        documents = self.client.get(f"/api/v1/businesses/{self.business}/documents").json()
        document = next(d for d in documents["documents"] if d["status"] == "ready")
        original = document["visibility"]
        flipped = "staff_only" if original == "public" else "public"
        path = f"/api/v1/businesses/{self.business}/documents/{document['id']}"
        for visibility in (flipped, original):
            response = self.client.patch(path, json={"visibility": visibility}, headers={"x-csrf-token": self.csrf})
            response.raise_for_status()

    def ask_fresh(self, assistant_id: str, content: str, label: str) -> dict[str, Any]:
        """Fresh single-turn conversation; retries transient provider 5xx (e.g. Gemini 503)."""
        for attempt in range(3):
            try:
                row = self.turn(self.new_conversation(assistant_id), content, label)
                row["provider_retries"] = attempt
                return row
            except RuntimeError as exc:
                if attempt == 2 or " -> 50" not in str(exc):
                    raise
                print(f"transient AI failure ({str(exc).split(' -> ')[1][:3]}); retrying")
                time.sleep(8)
        raise RuntimeError("unreachable")


def summarize(rows: list[dict[str, Any]]) -> dict[str, Any]:
    by_label: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        by_label.setdefault(row["label"], []).append(row)
    summary = {}
    for label, items in by_label.items():
        latencies = sorted(r["e2e_ms"] for r in items)
        summary[label] = {
            "turns": len(items),
            "median_ms": statistics.median(latencies),
            "max_ms": latencies[-1],
            "embed_calls": sum(r["embed_calls"] for r in items),
            "llm_calls": sum(r["llm_calls"] for r in items),
            "tokens": sum(r["total_tokens"] or 0 for r in items),
            "cache_layers": sorted({str(r["cache_layer"]) for r in items}),
            "semantic_outcomes": sorted({str(r["semantic_outcome"]) for r in items}),
            "provider_retries": sum(r.get("provider_retries", 0) for r in items),
        }
    return summary


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--phase", choices=["off", "active", "shadow", "followup", "stale", "bump"], required=True)
    parser.add_argument("--node-url", default="http://127.0.0.1:3099")
    parser.add_argument("--email", required=True)
    parser.add_argument("--business-id", required=True)
    parser.add_argument("--assistant-id")
    parser.add_argument("--server-log", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()

    bench = Bench(args)
    bench.login()
    assistant_id = bench.ensure_assistant()
    rows: list[dict[str, Any]] = []

    if args.phase == "off":
        for question in BASELINE:
            rows.append(bench.ask_fresh(assistant_id, question, "normal_rag"))
        for question in BASELINE:
            rows.append(bench.ask_fresh(assistant_id, question, "exact_hit"))
    elif args.phase == "active":
        for question in SEEDS:
            rows.append(bench.ask_fresh(assistant_id, question, "semantic_miss"))
        for question, _ in PARAPHRASES:
            rows.append(bench.ask_fresh(assistant_id, question, "semantic_hit"))
        for question in HARD_NEGATIVES:
            rows.append(bench.ask_fresh(assistant_id, question, "hard_negative"))
        for question in SEEDS:
            rows.append(bench.ask_fresh(assistant_id, question, "exact_hit_after_semantic"))
    elif args.phase == "shadow":
        for question, _ in PARAPHRASES:
            rows.append(bench.ask_fresh(assistant_id, f"{question.rstrip('?')} please?", "shadow_paraphrase"))
    elif args.phase == "followup":
        conversation = bench.new_conversation(assistant_id)
        rows.append(bench.turn(conversation, "What's the nightly rate for a Deluxe room?", "followup_turn1"))
        rows.append(bench.turn(conversation, "And what time is check-out?", "followup_turn2"))
    elif args.phase == "stale":
        rows.append(bench.ask_fresh(assistant_id, "At what time does check-in start?", "before_epoch_bump"))
        bench.bump_epoch()
        rows.append(bench.ask_fresh(assistant_id, "At what time does check-in start?", "after_epoch_bump"))
    elif args.phase == "bump":
        bench.bump_epoch()

    result = {"phase": args.phase, "assistant_id": assistant_id, "summary": summarize(rows), "turns": rows}
    Path(args.output).write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(result["summary"], indent=2))


if __name__ == "__main__":
    main()
