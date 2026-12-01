"""Tests for the one-shot ingestion runner (Step 12.03)."""

import contextlib
import io
import unittest
from unittest import mock

from app.core.config import Settings
from app.modules.ingestion import run_once
from app.modules.ingestion.client import BackendIngestionClient
from app.modules.ingestion.schemas import IngestionWorkerResult

TEST_SECRET = "test-internal-auth-secret-at-least-32-characters"


def make_settings() -> Settings:
    return Settings(
        AI_INTERNAL_AUTH_SECRET=TEST_SECRET,
        AI_GENERATION_MODE="mock",
        AI_BACKEND_SERVICE_URL="http://127.0.0.1:3000",
    )


def result(outcome: str, index: int) -> IngestionWorkerResult:
    return IngestionWorkerResult(
        jobId=f"job-{index}",
        businessId="22222222-2222-4222-8222-222222222222",
        documentVersionId=f"version-{index}",
        outcome=outcome,
        jobStatus="completed" if outcome == "completed" else "failed",
        attemptCount=1,
        chunkCount=3 if outcome == "completed" else 0,
    )


class RunOnceTests(unittest.IsolatedAsyncioTestCase):
    async def test_drains_until_queue_is_empty_with_one_worker_id(self) -> None:
        calls: list[dict] = []
        queue = [result("completed", 1), result("failed", 2), result("completed", 3), None]

        async def fake_process(client, *, worker_id):
            calls.append({"client": client, "worker_id": worker_id})
            return queue.pop(0)

        output = io.StringIO()
        with mock.patch.object(run_once, "process_next_ingestion_job", fake_process), contextlib.redirect_stdout(output):
            completed, failed = await run_once.drain(make_settings(), max_jobs=10)

        self.assertEqual((completed, failed), (2, 1))
        self.assertEqual(len(calls), 4, "stops after the queue reports no job")
        self.assertTrue(all(isinstance(call["client"], BackendIngestionClient) for call in calls))
        self.assertEqual(len({call["worker_id"] for call in calls}), 1)
        self.assertTrue(calls[0]["worker_id"].startswith("run-once-"))
        lines = output.getvalue().splitlines()
        self.assertEqual(len(lines), 3)
        self.assertIn("job=job-1 outcome=completed", lines[0])

    async def test_respects_max_jobs(self) -> None:
        processed = 0

        async def endless(client, *, worker_id):
            nonlocal processed
            processed += 1
            return result("completed", processed)

        with mock.patch.object(run_once, "process_next_ingestion_job", endless), contextlib.redirect_stdout(io.StringIO()):
            completed, failed = await run_once.drain(make_settings(), max_jobs=2)

        self.assertEqual((completed, failed, processed), (2, 0, 2))


class MainTests(unittest.TestCase):
    def test_exit_code_reflects_failures_and_bounds_are_validated(self) -> None:
        async def drained(_settings, _max_jobs):
            return (1, 0)

        async def with_failure(_settings, _max_jobs):
            return (1, 1)

        with mock.patch.object(run_once, "Settings", make_settings), contextlib.redirect_stdout(io.StringIO()):
            with mock.patch.object(run_once, "drain", drained):
                self.assertEqual(run_once.main(["--max-jobs", "5"]), 0)
            with mock.patch.object(run_once, "drain", with_failure):
                self.assertEqual(run_once.main([]), 1)

        for bad in (["--max-jobs", "0"], ["--max-jobs", "501"]):
            with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
                run_once.main(bad)


if __name__ == "__main__":
    unittest.main()
