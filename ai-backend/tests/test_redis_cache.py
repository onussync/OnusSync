"""Unit and opt-in live Redis tests for AI service Redis integration."""

import os
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.integrations.redis_client import (
    MAX_CACHE_PAYLOAD_BYTES,
    RedisCacheStore,
    RedisClientManager,
    build_ai_cache_key,
)
from app.main import create_app


class RedisCacheUnitTests(unittest.IsolatedAsyncioTestCase):
    def test_build_ai_cache_key_enforces_tenant_and_rejects_injection(self) -> None:
        key = build_ai_cache_key(
            prefix="onussync",
            business_id="biz-123",
            namespace="semcache",
            version="e1",
            key="q1",
        )
        self.assertEqual(key, "onussync:ai:v1:t:biz-123:semcache:e1:q1")

        for bad in ("", "biz:other", "biz*", "biz space", "a/b"):
            with self.assertRaises(ValueError):
                build_ai_cache_key(
                    prefix="onussync",
                    business_id=bad,
                    namespace="semcache",
                    version="e1",
                    key="q1",
                )

    async def test_cache_store_operations_bounds_and_degradation(self) -> None:
        backing: dict[str, str] = {}
        fake_client = MagicMock()

        async def fake_get(k: str) -> str | None:
            return backing.get(k)

        async def fake_set(k: str, v: str, ex: int) -> bool:
            backing[k] = v
            return True

        async def fake_delete(k: str) -> int:
            return 1 if backing.pop(k, None) is not None else 0

        async def fake_scan_iter(match: str, count: int = 100):
            prefix = match.rstrip("*")
            for k in list(backing.keys()):
                if k.startswith(prefix):
                    yield k

        async def fake_unlink(*keys: str) -> int:
            removed = 0
            for k in keys:
                if backing.pop(k, None) is not None:
                    removed += 1
            return removed

        fake_client.get = fake_get
        fake_client.set = fake_set
        fake_client.delete = fake_delete
        fake_client.scan_iter = fake_scan_iter
        fake_client.unlink = fake_unlink

        store = RedisCacheStore(client_provider=lambda: fake_client, key_prefix="onussync")
        self.assertFalse(
            await store.set_json(
                business_id="biz-1",
                namespace="exact",
                version="e1",
                key="k1",
                value={"ok": True},
                ttl_seconds=0,
            )
        )
        self.assertFalse(
            await store.set_json(
                business_id="biz-1",
                namespace="exact",
                version="e1",
                key="k1",
                value={"text": "x" * (MAX_CACHE_PAYLOAD_BYTES + 10)},
                ttl_seconds=60,
            )
        )
        self.assertTrue(
            await store.set_json(
                business_id="biz-1",
                namespace="exact",
                version="e1",
                key="k1",
                value={"ok": True},
                ttl_seconds=60,
            )
        )
        self.assertEqual(
            await store.get_json(
                business_id="biz-1",
                namespace="exact",
                version="e1",
                key="k1",
                validator=lambda raw: raw if isinstance(raw, dict) and raw.get("ok") else None,
            ),
            {"ok": True},
        )
        self.assertEqual(
            await store.invalidate_prefix(business_id="biz-1", namespace="exact", version="e1"),
            1,
        )

        # Outage degrades gracefully
        broken_client = MagicMock()
        broken_client.get = AsyncMock(side_effect=TimeoutError("timed out"))
        broken_client.set = AsyncMock(side_effect=OSError("down"))
        broken_store = RedisCacheStore(client_provider=lambda: broken_client, key_prefix="onussync")
        self.assertIsNone(
            await broken_store.get_json(
                business_id="biz-1",
                namespace="exact",
                version="e1",
                key="k1",
                validator=lambda raw: raw,
            )
        )
        self.assertFalse(
            await broken_store.set_json(
                business_id="biz-1",
                namespace="exact",
                version="e1",
                key="k1",
                value={"ok": True},
                ttl_seconds=60,
            )
        )

    def test_health_ready_disabled_and_unavailable(self) -> None:
        settings_disabled = Settings(
            _env_file=None,
            internal_auth_secret="test-internal-auth-secret-32-chars!!",
            generation_mode="mock",
            redis_enabled=False,
        )
        app_disabled = create_app(settings_disabled)
        with TestClient(app_disabled) as client:
            res = client.get("/api/v1/health/ready")
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json(), {"status": "ok", "redis": "disabled"})

        settings_enabled = Settings(
            _env_file=None,
            internal_auth_secret="test-internal-auth-secret-32-chars!!",
            generation_mode="mock",
            redis_enabled=True,
            redis_url="redis://127.0.0.1:6399/0",
            redis_connect_timeout_ms=200,
        )
        app_enabled = create_app(settings_enabled)
        with patch.object(
            RedisClientManager, "initialize", AsyncMock(side_effect=OSError("refused"))
        ), patch.object(RedisClientManager, "ping", AsyncMock(return_value=False)):
            with TestClient(app_enabled) as client:
                self.assertEqual(client.get("/api/v1/health").status_code, 200)
                self.assertEqual(client.get("/api/v1/health/ready").status_code, 503)


class RedisLiveIntegrationTests(unittest.IsolatedAsyncioTestCase):
    @unittest.skipUnless(
        os.environ.get("AI_TEST_REDIS_URL"),
        "AI_TEST_REDIS_URL not set; skipping live Redis test.",
    )
    async def test_live_redis_lifecycle_and_cache(self) -> None:
        redis_url = os.environ["AI_TEST_REDIS_URL"]
        manager = RedisClientManager(redis_url=redis_url)
        await manager.initialize()
        try:
            self.assertTrue(await manager.ping())
            store = RedisCacheStore(
                client_provider=lambda: manager.client,
                key_prefix="onussync_py_test",
            )
            self.assertTrue(
                await store.set_json(
                    business_id="tenant-1",
                    namespace="exact",
                    version="e1",
                    key="k1",
                    value={"answer": "ok"},
                    ttl_seconds=10,
                )
            )
            self.assertEqual(
                await store.get_json(
                    business_id="tenant-1",
                    namespace="exact",
                    version="e1",
                    key="k1",
                    validator=lambda raw: raw if isinstance(raw, dict) else None,
                ),
                {"answer": "ok"},
            )
            self.assertEqual(
                await store.invalidate_prefix(
                    business_id="tenant-1",
                    namespace="exact",
                    version="e1",
                ),
                1,
            )
        finally:
            await manager.aclose()

