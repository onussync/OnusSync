"""Semantic cache identity, deterministic ID, collection naming, and Qdrant filter tests."""

import dataclasses
import unittest
import uuid

from app.modules.semantic_cache.identity import (
    SEMANTIC_CACHE_PAYLOAD_INDEXES,
    SemanticCacheScope,
    build_entry_id,
    build_point_id,
    build_scope_hash,
    build_semantic_cache_collection_name,
    build_semantic_cache_filter,
)

BASE_SCOPE = SemanticCacheScope(
    business_id="11111111-1111-4111-8111-111111111111",
    assistant_id="22222222-2222-4222-8222-222222222222",
    assistant_version_id="33333333-3333-4333-8333-333333333333",
    assistant_config_hash="a" * 64,
    channel="playground",
    knowledge_scopes=("public", "staff_only"),
    knowledge_location_scope="selected_locations",
    knowledge_location_ids=("loc-b", "loc-a"),
    runtime_fingerprint="f" * 16,
    domain_id="hospitality.hotel",
    policy_version="core-v1+hotel-v1",
)


class ScopeHashTests(unittest.TestCase):
    def test_every_identity_dimension_changes_the_scope_hash(self) -> None:
        base = build_scope_hash(BASE_SCOPE)
        changes = {
            "business_id": "99999999-9999-4999-8999-999999999999",
            "assistant_id": "88888888-8888-4888-8888-888888888888",
            "assistant_version_id": "77777777-7777-4777-8777-777777777777",
            "assistant_config_hash": "b" * 64,
            "channel": "visitor",
            "knowledge_scopes": ("public",),
            "knowledge_location_scope": "business_wide",
            "knowledge_location_ids": ("loc-a",),
            "runtime_fingerprint": "e" * 16,
            "domain_id": "hospitality.other",
            "policy_version": "core-v1+hotel-v2",
        }
        for field, value in changes.items():
            with self.subTest(field=field):
                changed = dataclasses.replace(BASE_SCOPE, **{field: value})
                self.assertNotEqual(build_scope_hash(changed), base)

    def test_list_order_does_not_change_the_scope_hash(self) -> None:
        reordered = dataclasses.replace(
            BASE_SCOPE,
            knowledge_scopes=("staff_only", "public"),
            knowledge_location_ids=("loc-a", "loc-b"),
        )
        self.assertEqual(build_scope_hash(reordered), build_scope_hash(BASE_SCOPE))


class EntryIdTests(unittest.TestCase):
    def test_entry_and_point_ids_are_deterministic_and_versioned(self) -> None:
        scope_hash = build_scope_hash(BASE_SCOPE)
        first = build_entry_id(scope_hash=scope_hash, knowledge_epoch=3, language="en", normalized_query="q")
        again = build_entry_id(scope_hash=scope_hash, knowledge_epoch=3, language="en", normalized_query="q")
        self.assertEqual(first, again)
        self.assertNotEqual(
            first,
            build_entry_id(scope_hash=scope_hash, knowledge_epoch=4, language="en", normalized_query="q"),
        )
        self.assertNotEqual(
            first,
            build_entry_id(scope_hash=scope_hash, knowledge_epoch=3, language="ta", normalized_query="q"),
        )
        point_id = build_point_id(first)
        self.assertEqual(point_id, build_point_id(first))
        self.assertEqual(uuid.UUID(point_id).version, 5)


class FilterTests(unittest.TestCase):
    def test_filter_enforces_tenant_scope_epoch_language_and_expiry(self) -> None:
        body = build_semantic_cache_filter(
            business_id=BASE_SCOPE.business_id,
            scope_hash="s" * 64,
            knowledge_epoch=7,
            language="en",
            now_epoch_seconds=1_700_000_000,
        )
        clauses = {clause["key"]: clause for clause in body["must"]}
        self.assertEqual(clauses["business_id"]["match"]["value"], BASE_SCOPE.business_id)
        self.assertEqual(clauses["scope_hash"]["match"]["value"], "s" * 64)
        self.assertEqual(clauses["knowledge_epoch"]["match"]["value"], 7)
        self.assertEqual(clauses["language"]["match"]["value"], "en")
        self.assertEqual(clauses["expires_at"]["range"], {"gt": 1_700_000_000})
        indexed = {name for name, _ in SEMANTIC_CACHE_PAYLOAD_INDEXES}
        self.assertTrue(set(clauses).issubset(indexed))

    def test_collection_name_is_versioned_and_separate_from_knowledge(self) -> None:
        name = build_semantic_cache_collection_name("onussync_semcache", "embed-v1", 768)
        self.assertEqual(name, "onussync_semcache__embed-v1__d768")
        self.assertNotIn("chunks", name)


if __name__ == "__main__":
    unittest.main()
