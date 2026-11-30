"""Semantic cache eligibility policy, language gate, domain boundary, and guard signature tests."""

import re
import unittest
from pathlib import Path

from app.modules.semantic_cache.policy import (
    CORE_POLICY_VERSION,
    HOTEL_DOMAIN_POLICY_V1,
    NODE_ACTION_TERMS,
    NODE_HANDOFF_LEAD_TERMS,
    NODE_PERSONAL_TERMS,
    build_guard_signature,
    detect_language,
    evaluate_eligibility,
    get_domain_policy,
    normalize_query,
)

POLICY = HOTEL_DOMAIN_POLICY_V1
NODE_EXACT_CACHE = (
    Path(__file__).resolve().parents[2]
    / "backend"
    / "src"
    / "modules"
    / "conversations"
    / "exact-cache.ts"
)


def eligible(query: str, **kwargs: object) -> bool:
    return evaluate_eligibility(query, domain_policy=POLICY, **kwargs).eligible  # type: ignore[arg-type]


def reason(query: str, **kwargs: object) -> str:
    return evaluate_eligibility(query, domain_policy=POLICY, **kwargs).reason  # type: ignore[arg-type]


def same_guard(a: str, b: str) -> bool:
    return build_guard_signature(a, domain_policy=POLICY).matches(
        build_guard_signature(b, domain_policy=POLICY)
    )


class NodeParityTests(unittest.TestCase):
    def test_every_node_exact_cache_bypass_term_is_covered(self) -> None:
        source = NODE_EXACT_CACHE.read_text(encoding="utf-8")
        match = re.search(r"NON_CACHEABLE_QUERY_PATTERN\s*=\s*/\\b\((.+?)\)\\b/i", source, re.S)
        self.assertIsNotNone(match, "Node.js exact-cache bypass pattern not found")
        node_terms = {term.strip() for term in match.group(1).split("|")}  # type: ignore[union-attr]
        python_terms = set(NODE_PERSONAL_TERMS + NODE_ACTION_TERMS + NODE_HANDOFF_LEAD_TERMS)
        self.assertEqual(node_terms - python_terms, set())
        for term in node_terms:
            with self.subTest(term=term):
                self.assertFalse(eligible(f"Question about {term} here"))


class LanguageTests(unittest.TestCase):
    def test_detects_supported_and_unsupported_languages(self) -> None:
        cases = {
            "What time is check-in?": "en",
            "செக்-இன் நேரம் என்ன?": "ta",
            "Check-in time enna?": "tanglish",
            "Breakfast free ah?": "tanglish",
            "चेक-इन का समय क्या है?": "other",
            "Check-in kitne baje hai?": "other",
            "¿Cuál es el precio?": "other",
            "Quel est le prix d'une chambre ?": "other",
        }
        for text, expected in cases.items():
            with self.subTest(text=text):
                self.assertEqual(detect_language(text), expected)

    def test_unvalidated_languages_bypass_until_shadow_mode(self) -> None:
        self.assertEqual(reason("Check-in time enna?"), "unsupported_language")
        self.assertEqual(reason("செக்-இன் நேரம் என்ன?"), "unsupported_language")
        self.assertTrue(eligible("Check-in time enna?", allow_unvalidated_languages=True))
        self.assertTrue(eligible("செக்-இன் நேரம் என்ன?", allow_unvalidated_languages=True))
        # Languages without a lexicon never become eligible, even in shadow mode.
        self.assertFalse(eligible("चेक-इन का समय क्या है?", allow_unvalidated_languages=True))

    def test_tamil_and_tanglish_personal_and_action_terms_bypass_in_shadow_mode(self) -> None:
        self.assertEqual(
            reason("Enakku check-in time enna?", allow_unvalidated_languages=True), "personalized"
        )
        self.assertEqual(
            reason("எனக்கு செக்-இன் நேரம் என்ன?", allow_unvalidated_languages=True), "personalized"
        )
        self.assertEqual(
            reason("அறை முன்பதிவு செய்யலாமா?", allow_unvalidated_languages=True), "tool_or_action"
        )
        self.assertEqual(
            reason("Inniku breakfast free ah?", allow_unvalidated_languages=True), "time_sensitive"
        )


class DomainBoundaryTests(unittest.TestCase):
    def test_unregistered_domain_is_never_eligible(self) -> None:
        self.assertIsNone(get_domain_policy(None))
        self.assertIsNone(get_domain_policy("healthcare.clinic"))
        decision = evaluate_eligibility("What time is check-in?", domain_policy=None)
        self.assertFalse(decision.eligible)
        self.assertEqual(decision.reason, "domain_policy_unavailable")

    def test_policy_version_combines_core_and_domain_versions(self) -> None:
        self.assertIs(get_domain_policy("hospitality.hotel"), POLICY)
        self.assertEqual(POLICY.policy_version, f"{CORE_POLICY_VERSION}+hotel-v1.1")
        self.assertEqual(POLICY.validated_languages, frozenset({"en"}))


class EligibilityTests(unittest.TestCase):
    def test_standalone_informational_questions_are_eligible(self) -> None:
        for text in (
            "What time is check-in?",
            "Is breakfast included?",
            "What refund applies to cancellations made 24 to 48 hours before check-in?",
            "Is the front desk open 24/7?",
            "Are room rates higher in December?",
        ):
            with self.subTest(text=text):
                self.assertTrue(eligible(text))

    def test_conversation_state_and_consent_bypass(self) -> None:
        self.assertEqual(reason("Is breakfast included?", prior_messages_count=1), "multi_turn")
        self.assertEqual(reason("Is breakfast included?", consent_granted=True), "consent")

    def test_length_bounds(self) -> None:
        self.assertEqual(reason("hi"), "empty_or_too_short")
        self.assertEqual(reason("x" * 1001), "too_long")

    def test_bypass_categories(self) -> None:
        cases = {
            "Send the invoice to guest@example.com": "pii",
            "Is +91 98765 43210 the right number?": "pii",
            "Refund status for reference BK-48213?": "pii",
            "What time is my check-in?": "personalized",
            "We booked a Deluxe room, is breakfast included?": "personalized",
            "Book a Deluxe room": "tool_or_action",
            "Is the hotel fully booked?": "tool_or_action",
            "Are there any vacancies?": "tool_or_action",
            "Please connect me to a human": "handoff_or_lead",
            "Can someone call me back?": "handoff_or_lead",
            "Is breakfast served today?": "time_sensitive",
            "Is the pool open right now?": "time_sensitive",
            "What is the Deluxe rate on 25 December?": "date_specific",
            "What is the Deluxe rate on 24/12/2026?": "date_specific",
            "Is the hotel full on 2026-12-31?": "date_specific",
        }
        for text, expected in cases.items():
            with self.subTest(text=text):
                self.assertEqual(reason(text), expected)

    def test_hours_ranges_are_not_dates_or_phone_numbers(self) -> None:
        self.assertTrue(eligible("Refund for cancelling 24-48 hours before arrival?"))


class GuardSignatureTests(unittest.TestCase):
    def test_paraphrases_share_a_signature(self) -> None:
        pairs = [
            ("What time is check-in?", "When does check-in begin?"),
            ("What time is check-in?", "WHAT TIME IS CHECK-IN??"),
            ("Is breakfast free of charge?", "Is breakfast complimentary?"),
            ("What is the maximum occupancy of the Family Suite?", "How many guests can the Family Suite hold?"),
            ("Is a room held while payment is pending?", "Does an unpaid reservation hold the room?"),
            ("Is check-in at 2 pm?", "Is check-in at 14:00?"),
            ("Do the room prices include GST?", "Is tax included in the room rate?"),
        ]
        for a, b in pairs:
            with self.subTest(a=a, b=b):
                self.assertTrue(same_guard(a, b))

    def test_hard_negatives_have_different_signatures(self) -> None:
        pairs = [
            ("What time is check-in?", "What time is check-out?"),
            ("Are pets allowed?", "Are pets not allowed?"),
            ("Are pets allowed?", "Are pets prohibited?"),
            ("Is breakfast included?", "Is breakfast not included?"),
            ("Is breakfast included?", "Is lunch included?"),
            ("Can 2 guests stay in a Deluxe room?", "Can 4 guests stay in a Deluxe room?"),
            ("How much is a Deluxe room?", "How much is a Standard room?"),
            ("Is the hotel in Chennai?", "Is the hotel in Coimbatore?"),
            ("Are room rates higher in December?", "Are room rates higher in January?"),
            ("Are room rates higher in December?", "Are room rates lower in December?"),
            ("Do you offer early check-in?", "Do you offer late check-in?"),
            ("Can guests check in at 10 am?", "Can guests check in at 2 pm?"),
            ("What refund applies to cancellations 24 to 48 hours before check-in?",
             "What refund applies to cancellations 24 to 48 hours after check-in?"),
            ("Is parking provided?", "Is parking paid?"),
            ("Is smoking allowed in rooms?", "Is vaping allowed in rooms?"),
            ("Check-in time enna?", "What time is check-in?"),
            ("Pets allowed ah?", "Pets allowed illaya?"),
            ("காலை உணவு சேர்க்கப்பட்டுள்ளதா?", "காலை உணவு சேர்க்கப்படவில்லையா?"),
        ]
        for a, b in pairs:
            with self.subTest(a=a, b=b):
                self.assertFalse(same_guard(a, b))

    def test_phrases_that_contain_negation_words_are_not_negations(self) -> None:
        signature = build_guard_signature("Is Wi-Fi provided at no extra charge?", domain_policy=POLICY)
        self.assertFalse(signature.negated)
        self.assertIn("included", signature.concepts)

    def test_normalization_unifies_hyphens_and_case(self) -> None:
        self.assertEqual(normalize_query("  Check-In   TIME?"), "check in time?")


if __name__ == "__main__":
    unittest.main()
