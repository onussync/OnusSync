"""Async Redis client lifecycle and tenant-scoped cache store for the AI service."""

import json
import logging
import re
import secrets
from collections.abc import Callable
from typing import Any, TypeVar

from redis.asyncio import Redis
from redis.exceptions import RedisError

logger = logging.getLogger(__name__)

T = TypeVar("T")

_RELEASE_LOCK_SCRIPT = """
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
"""

MAX_CACHE_PAYLOAD_BYTES = 65_536
MAX_CACHE_TTL_SECONDS = 86_400
SAFE_SEGMENT_PATTERN = re.compile(r"^[A-Za-z0-9._-]{1,128}$")


def _assert_safe_segment(value: str, label: str) -> str:
    if not SAFE_SEGMENT_PATTERN.match(value):
        raise ValueError(f"Invalid Redis cache {label} segment.")
    return value


def build_ai_cache_key(
    *,
    prefix: str,
    business_id: str,
    namespace: str,
    version: str,
    key: str,
) -> str:
    """Build a tenant-scoped Redis key under the isolated ai:v1 namespace."""
    safe_prefix = _assert_safe_segment(prefix, "prefix")
    safe_business_id = _assert_safe_segment(business_id, "business_id")
    safe_namespace = _assert_safe_segment(namespace, "namespace")
    safe_version = _assert_safe_segment(version, "version")
    safe_key = _assert_safe_segment(key, "key")
    return f"{safe_prefix}:ai:v1:t:{safe_business_id}:{safe_namespace}:{safe_version}:{safe_key}"


def build_ai_cache_prefix(
    *,
    prefix: str,
    business_id: str,
    namespace: str,
    version: str,
) -> str:
    """Build a tenant-scoped Redis key prefix for non-blocking SCAN invalidation."""
    safe_prefix = _assert_safe_segment(prefix, "prefix")
    safe_business_id = _assert_safe_segment(business_id, "business_id")
    safe_namespace = _assert_safe_segment(namespace, "namespace")
    safe_version = _assert_safe_segment(version, "version")
    return f"{safe_prefix}:ai:v1:t:{safe_business_id}:{safe_namespace}:{safe_version}:"


class RedisClientManager:
    """Manages an async Redis connection pool with timeouts and clean shutdown."""

    def __init__(
        self,
        *,
        redis_url: str,
        connect_timeout_ms: int = 5000,
        socket_timeout_ms: int = 2000,
        max_connections: int = 20,
    ) -> None:
        self._redis_url = redis_url
        self._connect_timeout_s = connect_timeout_ms / 1000.0
        self._socket_timeout_s = socket_timeout_ms / 1000.0
        self._max_connections = max_connections
        self._client: Redis | None = None

    @property
    def client(self) -> Redis | None:
        """Return the initialized async Redis client, if available."""
        return self._client

    async def initialize(self) -> None:
        """Create the pooled async Redis client and verify connectivity with PING."""
        if self._client is None:
            self._client = Redis.from_url(
                self._redis_url,
                decode_responses=True,
                socket_connect_timeout=self._connect_timeout_s,
                socket_timeout=self._socket_timeout_s,
                max_connections=self._max_connections,
            )
        pong = await self._client.ping()
        if not pong:
            raise RuntimeError("Unexpected Redis PING response.")

    async def ping(self) -> bool:
        """Probe Redis responsiveness without exposing connection details."""
        if self._client is None:
            return False
        result = await self._client.ping()
        return bool(result)

    async def aclose(self) -> None:
        """Close the Redis connection pool idempotently."""
        client = self._client
        self._client = None
        if client is not None:
            await client.aclose()


class RedisCacheStore:
    """Reusable tenant-scoped JSON cache operations with graceful degradation."""

    def __init__(
        self,
        *,
        client_provider: Callable[[], Redis | None],
        key_prefix: str = "onussync",
    ) -> None:
        self._client_provider = client_provider
        self._key_prefix = _assert_safe_segment(key_prefix, "prefix")

    async def get_json(
        self,
        *,
        business_id: str,
        namespace: str,
        version: str,
        key: str,
        validator: Callable[[Any], T | None],
    ) -> T | None:
        """Read and validate a tenant-scoped JSON cache entry, returning None on miss or error."""
        full_key = build_ai_cache_key(
            prefix=self._key_prefix,
            business_id=business_id,
            namespace=namespace,
            version=version,
            key=key,
        )
        client = self._client_provider()
        if client is None:
            return None
        try:
            raw = await client.get(full_key)
            if raw is None or len(raw.encode("utf-8")) > MAX_CACHE_PAYLOAD_BYTES:
                return None
            parsed = json.loads(raw)
            return validator(parsed)
        except (RedisError, TimeoutError, OSError, json.JSONDecodeError, ValueError) as exc:
            logger.warning("Redis cache read failed (%s)", type(exc).__name__)
            return None

    async def set_json(
        self,
        *,
        business_id: str,
        namespace: str,
        version: str,
        key: str,
        value: Any,
        ttl_seconds: int,
    ) -> bool:
        """Serialize and store a bounded JSON cache entry with a positive integer TTL."""
        if ttl_seconds < 1 or ttl_seconds > MAX_CACHE_TTL_SECONDS:
            return False
        full_key = build_ai_cache_key(
            prefix=self._key_prefix,
            business_id=business_id,
            namespace=namespace,
            version=version,
            key=key,
        )
        try:
            serialized = json.dumps(value, separators=(",", ":"))
        except (TypeError, ValueError):
            return False
        if len(serialized.encode("utf-8")) > MAX_CACHE_PAYLOAD_BYTES:
            return False
        client = self._client_provider()
        if client is None:
            return False
        try:
            result = await client.set(full_key, serialized, ex=ttl_seconds)
            return bool(result)
        except (RedisError, TimeoutError, OSError) as exc:
            logger.warning("Redis cache write failed (%s)", type(exc).__name__)
            return False

    async def delete_key(
        self,
        *,
        business_id: str,
        namespace: str,
        version: str,
        key: str,
    ) -> bool:
        """Delete a single tenant-scoped cache entry."""
        full_key = build_ai_cache_key(
            prefix=self._key_prefix,
            business_id=business_id,
            namespace=namespace,
            version=version,
            key=key,
        )
        client = self._client_provider()
        if client is None:
            return False
        try:
            await client.delete(full_key)
            return True
        except (RedisError, TimeoutError, OSError) as exc:
            logger.warning("Redis cache delete failed (%s)", type(exc).__name__)
            return False

    async def invalidate_prefix(
        self,
        *,
        business_id: str,
        namespace: str,
        version: str,
        max_keys: int = 500,
    ) -> int:
        """Non-blocking prefix invalidation using SCAN + UNLINK (never KEYS/FLUSHDB/FLUSHALL)."""
        pattern = (
            build_ai_cache_prefix(
                prefix=self._key_prefix,
                business_id=business_id,
                namespace=namespace,
                version=version,
            )
            + "*"
        )
        client = self._client_provider()
        if client is None:
            return 0
        try:
            batch: list[str] = []
            deleted = 0
            async for key in client.scan_iter(match=pattern, count=100):
                batch.append(str(key))
                if len(batch) >= 100:
                    deleted += int(await client.unlink(*batch))
                    batch.clear()
                if deleted >= max_keys:
                    break
            if batch:
                deleted += int(await client.unlink(*batch))
            return deleted
        except (RedisError, TimeoutError, OSError) as exc:
            logger.warning("Redis cache invalidation failed (%s)", type(exc).__name__)
            return 0


    async def acquire_lock(
        self,
        *,
        business_id: str,
        namespace: str,
        version: str,
        key: str,
        ttl_seconds: int,
    ) -> str | None:
        """Acquire a UUID-owned SET NX lock; returns the owner token or None (busy/unavailable)."""
        full_key = build_ai_cache_key(
            prefix=self._key_prefix,
            business_id=business_id,
            namespace=namespace,
            version=version,
            key=key,
        )
        client = self._client_provider()
        if client is None:
            return None
        token = secrets.token_hex(16)
        try:
            acquired = await client.set(full_key, token, nx=True, ex=max(1, ttl_seconds))
        except (RedisError, TimeoutError, OSError) as exc:
            logger.warning("Redis lock acquire failed (%s)", type(exc).__name__)
            return None
        return token if acquired else None

    async def release_lock(
        self,
        *,
        business_id: str,
        namespace: str,
        version: str,
        key: str,
        token: str,
    ) -> None:
        """Release a lock only if this caller still owns it (Lua compare-and-delete)."""
        full_key = build_ai_cache_key(
            prefix=self._key_prefix,
            business_id=business_id,
            namespace=namespace,
            version=version,
            key=key,
        )
        client = self._client_provider()
        if client is None:
            return
        try:
            await client.eval(_RELEASE_LOCK_SCRIPT, 1, full_key, token)
        except (RedisError, TimeoutError, OSError) as exc:
            logger.warning("Redis lock release failed (%s)", type(exc).__name__)
