"""PostgreSQL checkpointer lifecycle and tenant-scoped thread IDs for LangGraph."""

import logging
from urllib.parse import parse_qsl, quote, urlencode, urlsplit, urlunsplit
from uuid import UUID

from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

logger = logging.getLogger(__name__)


def build_thread_id(business_id: UUID, conversation_id: UUID) -> str:
    """Derive a deterministic, tenant-scoped LangGraph thread ID."""
    return f"tenant:{business_id}:conv:{conversation_id}"


def build_checkpoint_conninfo(database_url: str, schema: str) -> str:
    """Bind PostgreSQL search_path strictly to the dedicated checkpoint schema."""
    parts = urlsplit(database_url)
    query_items = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if k != "options"]
    encoded_pairs = [
        f"{quote(k, safe='')}={quote(v, safe='')}" for k, v in query_items
    ]
    encoded_pairs.append(f"options={quote(f'-c search_path={schema}', safe='')}")
    return urlunsplit(
        (parts.scheme, parts.netloc, parts.path, "&".join(encoded_pairs), parts.fragment)
    )


class LangGraphCheckpointerManager:
    """Owns the bounded AsyncConnectionPool and AsyncPostgresSaver lifecycle."""

    def __init__(
        self,
        *,
        database_url: str,
        schema: str = "langgraph_checkpoints",
        min_size: int = 1,
        max_size: int = 5,
        connect_timeout_ms: int = 5000,
    ) -> None:
        self._conninfo = build_checkpoint_conninfo(database_url, schema)
        self._schema = schema
        self._min_size = min_size
        self._max_size = max_size
        self._connect_timeout_s = max(0.5, connect_timeout_ms / 1000.0)
        self._pool: AsyncConnectionPool | None = None
        self._saver: AsyncPostgresSaver | None = None

    @property
    def saver(self) -> AsyncPostgresSaver:
        if self._saver is None:
            raise RuntimeError("LangGraph checkpointer is not initialized.")
        return self._saver

    async def initialize(self) -> None:
        """Open the bounded pool and ensure LangGraph checkpoint tables exist."""
        pool = AsyncConnectionPool(
            conninfo=self._conninfo,
            min_size=self._min_size,
            max_size=self._max_size,
            timeout=self._connect_timeout_s,
            open=False,
            kwargs={
                "autocommit": True,
                "prepare_threshold": 0,
                "row_factory": dict_row,
            },
        )
        try:
            await pool.open(wait=True, timeout=self._connect_timeout_s)
            saver = AsyncPostgresSaver(pool)
            await saver.setup()
        except Exception:
            await pool.close()
            raise

        self._pool = pool
        self._saver = saver
        logger.info("LangGraph PostgreSQL checkpointer initialized (schema=%s).", self._schema)

    async def close(self) -> None:
        """Close the checkpoint connection pool idempotently."""
        if self._pool is not None:
            await self._pool.close()
            self._pool = None
            self._saver = None
            logger.info("LangGraph PostgreSQL checkpointer pool closed.")

    async def delete_thread(self, business_id: UUID, conversation_id: UUID) -> str:
        """Idempotently delete all checkpoints for a tenant/conversation thread."""
        thread_id = build_thread_id(business_id, conversation_id)
        await self.saver.adelete_thread(thread_id)
        return thread_id

