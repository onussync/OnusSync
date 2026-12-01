"""Process pending document ingestion jobs once, then exit (Step 12.03).

The ingestion worker is a bounded single-step function (`process_next_ingestion_job`) and is not
yet a background daemon. This runner drains the queue for local setup and demos:

    .venv/bin/python -m app.modules.ingestion.run_once --max-jobs 20

It uses the same settings (ai-backend/.env), Node.js internal API, embedding adapter, and Qdrant
store as the worker itself. Output contains job IDs, outcomes, and counts only (no document text).
"""

from __future__ import annotations

import argparse
import asyncio
import sys
import uuid

from app.core.config import Settings
from app.modules.ingestion.client import BackendIngestionClient
from app.modules.ingestion.worker import process_next_ingestion_job


async def drain(settings: Settings, max_jobs: int) -> tuple[int, int]:
    """Process up to `max_jobs` jobs; return (completed, failed)."""
    client = BackendIngestionClient(settings)
    worker_id = f"run-once-{uuid.uuid4().hex[:12]}"
    completed = failed = 0

    for _ in range(max_jobs):
        result = await process_next_ingestion_job(client, worker_id=worker_id)
        if result is None:
            break
        if result.outcome == "completed":
            completed += 1
        else:
            failed += 1
        print(
            f"job={result.jobId} outcome={result.outcome} status={result.jobStatus} "
            f"chunks={result.chunkCount} indexed={getattr(result, 'indexedChunkCount', 0)}"
        )

    return completed, failed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Drain pending ingestion jobs once.")
    parser.add_argument("--max-jobs", type=int, default=20, help="Upper bound on jobs processed (1-500).")
    args = parser.parse_args(argv)

    if not 1 <= args.max_jobs <= 500:
        parser.error("--max-jobs must be between 1 and 500.")

    completed, failed = asyncio.run(drain(Settings(), args.max_jobs))
    print(f"ingestion run finished: completed={completed} failed={failed}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
