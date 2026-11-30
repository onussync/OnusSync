"""Semantic cache eligibility policy, language gate, and deterministic guard signatures.

Policy boundary
---------------
The policy is split into two explicit layers:

* **Core policy** (``CORE_POLICY_VERSION``) is domain-agnostic. It covers
  multi-turn/consent bypass, length bounds, personal data, personalized
  phrasing, actions/tools, human handoff/lead requests, time-sensitive wording,
  negation, numbers/times, months/weekdays, and generic polarity pairs
  (early/late, before/after, minimum/maximum, higher/lower, above/below).
* **Domain policies** (``DomainCachePolicy``) add a versioned concept lexicon,
  extra bypass patterns, and the set of *validated* languages for one business
  domain. ``hospitality.hotel`` (``hotel-v1``) is the only registered domain.

There is no universal domain policy. A business without an explicitly
registered domain policy is never eligible for semantic caching
(``domain_policy_unavailable``). Adding a domain requires its own lexicon,
labelled evaluation dataset, and evaluated threshold before it is enabled.

Similarity scores alone never establish equivalence: a cached question may be
reused only when its guard signature (language, numbers/times, negation, and
discriminating concepts) is identical to the incoming question's signature.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Literal

CORE_POLICY_VERSION = "core-v1"
MIN_QUERY_CHARS = 3
MAX_QUERY_CHARS = 1000

LanguageCode = Literal["en", "ta", "tanglish", "other"]

EligibilityReason = Literal[
    "eligible",
    "multi_turn",
    "consent",
    "empty_or_too_short",
    "too_long",
    "domain_policy_unavailable",
    "unsupported_language",
    "pii",
    "personalized",
    "tool_or_action",
    "handoff_or_lead",
    "time_sensitive",
    "date_specific",
]

# ---------------------------------------------------------------------------
# Normalization and language detection
# ---------------------------------------------------------------------------

_APOSTROPHES = str.maketrans({"’": "'", "‘": "'", "ʼ": "'", "`": "'"})
_HYPHEN_LIKE = re.compile(r"[‐‑‒–—−_-]+")
_WHITESPACE = re.compile(r"\s+")
_TAMIL_BLOCK = ("஀", "௿")


def _base_normalize(text: str) -> str:
    """NFKC, straight apostrophes, lowercase, and collapsed whitespace (keeps hyphens)."""
    normalized = unicodedata.normalize("NFKC", text).translate(_APOSTROPHES).lower()
    return _WHITESPACE.sub(" ", normalized).strip()


def normalize_query(text: str) -> str:
    """Normalize a question for matching: hyphens/underscores become spaces."""
    return _WHITESPACE.sub(" ", _HYPHEN_LIKE.sub(" ", _base_normalize(text))).strip()


def _word_pattern(phrase: str) -> str:
    """Build a Latin-script phrase regex with non-word boundaries on both ends."""
    return r"(?<![\w])" + re.escape(phrase) + r"(?![\w])"


def _compile_terms(terms: tuple[str, ...]) -> re.Pattern[str]:
    ordered = sorted(set(terms), key=len, reverse=True)
    return re.compile("|".join(_word_pattern(term) for term in ordered))


TANGLISH_MARKERS = _compile_terms(
    (
        "enna", "eppo", "eppadi", "evlo", "evvalavu", "irukka", "irukku", "iruka",
        "aaguma", "aagum", "varalama", "pannalama", "pannanum", "pannunga",
        "mudiyuma", "illa", "illai", "illaya", "illaiya", "kootitu", "serthu",
        "manikku", "sollunga", "venum", "venuma", "kidaikkuma", "kudathu",
        "koodathu", "inniku", "innaikku", "naalaikku", "ippo", "enakku", "ennoda",
    )
)
_TANGLISH_TRAILING_AH = re.compile(r"[a-z]\s+ah\s*\??\s*$")
OTHER_LATIN_LANGUAGE_MARKERS = _compile_terms(
    (
        # Romanized Hindi (Hinglish)
        "kya", "hai", "kitna", "kitne", "kab", "nahi", "milega", "chahiye", "baje",
        # French / Spanish without accents
        "quel", "quelle", "combien", "chambre", "prix", "cuanto", "habitacion", "precio",
    )
)


def detect_language(text: str) -> LanguageCode:
    """Heuristically classify a question as English, Tamil, Tanglish, or other.

    The heuristic is intentionally conservative: anything that is not clearly
    English, Tamil script, or romanized Tamil is ``other`` and bypasses the cache.
    """
    letters = [ch for ch in text if ch.isalpha()]
    if any(_TAMIL_BLOCK[0] <= ch <= _TAMIL_BLOCK[1] for ch in text):
        return "ta"
    if any(ord(ch) > 0x024F for ch in letters):
        return "other"  # Non-Latin scripts other than Tamil (Devanagari, Arabic, CJK, ...)
    if any(ord(ch) > 0x7F for ch in letters):
        return "other"  # Accented Latin (French, Spanish, German, ...)
    normalized = normalize_query(text)
    if TANGLISH_MARKERS.search(normalized) or _TANGLISH_TRAILING_AH.search(normalized):
        return "tanglish"
    if OTHER_LATIN_LANGUAGE_MARKERS.search(normalized):
        return "other"
    return "en"


# ---------------------------------------------------------------------------
# Core (domain-agnostic) eligibility rules
# ---------------------------------------------------------------------------

# Terms of the Node.js exact-cache bypass pattern (backend exact-cache.ts
# NON_CACHEABLE_QUERY_PATTERN), split by reason. A parity test asserts every
# Node.js term is present here so the semantic layer is never less strict.
NODE_PERSONAL_TERMS = ("my", "mine", "i want", "i'd like", "i need to")
NODE_ACTION_TERMS = (
    "book", "booking", "appointment", "slot", "availability", "available",
    "schedule", "reschedule", "cancel", "approve", "reject",
)
NODE_HANDOFF_LEAD_TERMS = (
    "lead", "contact me", "call me", "email me", "human", "operator", "agent",
    "representative", "handoff",
)

CORE_PERSONAL = _compile_terms(
    NODE_PERSONAL_TERMS
    + (
        "our", "ours", "i have", "i booked", "i paid", "i would like", "i need",
        "i'm", "i am", "we booked", "we paid", "we have", "for me", "for us",
    )
)
CORE_ACTION = _compile_terms(NODE_ACTION_TERMS + ("booked", "rebook", "modify my"))
CORE_HANDOFF_LEAD = _compile_terms(
    NODE_HANDOFF_LEAD_TERMS
    + (
        "talk to a person", "speak to a person", "real person", "support staff",
        "reach out", "follow up", "callback", "call back", "text me", "message me",
        "whatsapp me",
    )
)
CORE_TIME_SENSITIVE = _compile_terms(
    (
        "today", "tonight", "tomorrow", "yesterday", "now", "right now", "currently",
        "at the moment", "this week", "this weekend", "this month", "next week",
        "next weekend", "next month",
    )
)

_EMAIL_OR_HANDLE = re.compile(r"\S+@\S+")
_PHONE_CANDIDATE = re.compile(r"\+?\d[\d\s-]{8,}\d")
_BOOKING_REFERENCE = re.compile(r"(?<![\w])[a-z]{2,5}-?\d{4,}(?![\w])")
_LONG_DIGITS = re.compile(r"(?<!\d)\d{6,}(?!\d)")

_MONTH_NAMES = (
    "january", "february", "march", "april", "may", "june", "july", "august",
    "september", "october", "november", "december",
    "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
)
_MONTH_ALTERNATION = "|".join(sorted(_MONTH_NAMES, key=len, reverse=True))
_DAY_MONTH = re.compile(
    rf"(?<![\w])(\d{{1,2}})(?:st|nd|rd|th)?\s+(?:of\s+)?(?:{_MONTH_ALTERNATION})(?![\w])"
)
_MONTH_DAY = re.compile(
    rf"(?<![\w])(?:{_MONTH_ALTERNATION})\s+(\d{{1,2}})(?:st|nd|rd|th)?(?![\w])"
)
_NUMERIC_DATE = re.compile(r"(?<![\d/-])(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?(?![\d/-])")
_ISO_DATE = re.compile(r"(?<!\d)\d{4}-\d{1,2}-\d{1,2}(?!\d)")


def _contains_pii(raw_lower: str) -> bool:
    if _EMAIL_OR_HANDLE.search(raw_lower):
        return True
    for match in _PHONE_CANDIDATE.finditer(raw_lower):
        if sum(ch.isdigit() for ch in match.group(0)) >= 10:
            return True
    return bool(_BOOKING_REFERENCE.search(raw_lower) or _LONG_DIGITS.search(raw_lower))


def _contains_calendar_date(raw_lower: str) -> bool:
    if _ISO_DATE.search(raw_lower):
        return True
    for pattern in (_DAY_MONTH, _MONTH_DAY):
        for match in pattern.finditer(raw_lower):
            if 1 <= int(match.group(1)) <= 31:
                return True
    for match in _NUMERIC_DATE.finditer(raw_lower):
        if match.group(0) == "24/7":
            continue
        day, month = int(match.group(1)), int(match.group(2))
        if 1 <= day <= 31 and 1 <= month <= 12:
            return True
    return False


# ---------------------------------------------------------------------------
# Core guard lexicon (domain-agnostic discriminators)
# ---------------------------------------------------------------------------

CORE_CONCEPTS_EN: dict[str, tuple[str, ...]] = {
    "early": ("early", "earlier"),
    "late": ("late", "later"),
    "before": ("before", "prior to"),
    "after": ("after",),
    "minimum": ("minimum", "min", "at least"),
    "maximum": ("maximum", "max", "at most"),
    "above": ("more than", "greater than", "above", "beyond", "over"),
    "below": ("less than", "fewer than", "under", "below", "within"),
    "higher": (
        "higher", "more expensive", "costlier", "increase", "increases", "go up",
        "goes up", "peak",
    ),
    "lower": (
        "lower", "cheaper", "cheapest", "less expensive", "decrease", "go down",
        "goes down", "discount", "discounted",
    ),
    "weekend": ("weekend", "weekends"),
    "weekday": ("weekday", "weekdays"),
    "christmas_eve": ("christmas eve",),
    "christmas": ("christmas",),
    "new_year": ("new year", "new year's", "new years"),
    "diwali": ("diwali", "deepavali"),
    "pongal": ("pongal",),
    **{f"month_{name}": (name,) for name in (
        "january", "february", "march", "april", "june", "july", "august",
        "september", "october", "november", "december",
    )},
    **{f"day_{name}": (name, f"{name}s") for name in (
        "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
    )},
}
# "may" is intentionally excluded: it is indistinguishable from the modal verb.

_NUMBER_WORDS_EN = {
    "zero": "0", "one": "1", "two": "2", "three": "3", "four": "4", "five": "5",
    "six": "6", "seven": "7", "eight": "8", "nine": "9", "ten": "10", "eleven": "11",
    "twelve": "12", "thirteen": "13", "fourteen": "14", "fifteen": "15",
    "sixteen": "16", "seventeen": "17", "eighteen": "18", "nineteen": "19",
    "twenty": "20", "thirty": "30", "forty": "40", "fifty": "50", "hundred": "100",
}
_NUMBER_WORD_PATTERN = _compile_terms(tuple(_NUMBER_WORDS_EN))
_TIME_AMPM = re.compile(r"(?<![\w:.])(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)(?![\w])")
_TIME_24H = re.compile(r"(?<![\w:.])(\d{1,2})[:.](\d{2})(?![\w:.])")
_NUMBER = re.compile(r"\d+(?:,\d{3})*(?:\.\d+)?")

NEGATION_EN = re.compile(
    r"(?<![\w])(not|no|never|without|cannot|nor|none|neither|prohibited|banned|"
    r"forbidden|disallowed|restricted)(?![\w])|n't(?![\w])"
)
NEGATION_TANGLISH = re.compile(
    r"(?<![\w])(illa|illai|illaya|illaiya|kidayadhu|kidaiyathu|koodathu|kudathu|"
    r"mudiyathu|venam|vendam)(?![\w])"
)
NEGATION_TA_SUBSTRINGS = (
    "இல்லை", "இல்லையா", "வில்லை", "கூடாது", "முடியாது", "வேண்டாம்", "படாதா",
    "படாது", "கிடையாது",
)


# ---------------------------------------------------------------------------
# Domain policy boundary
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class DomainCachePolicy:
    """Versioned, domain-specific additions to the core semantic cache policy."""

    domain_id: str
    version: str
    validated_languages: frozenset[str]
    concept_lexicon: dict[str, dict[str, tuple[str, ...]]]
    personal_terms: dict[str, tuple[str, ...]] = field(default_factory=dict)
    action_terms: dict[str, tuple[str, ...]] = field(default_factory=dict)
    time_sensitive_terms: dict[str, tuple[str, ...]] = field(default_factory=dict)
    explicit_dates_are_dynamic: bool = True

    @property
    def policy_version(self) -> str:
        return f"{CORE_POLICY_VERSION}+{self.version}"

    @property
    def lexicon_languages(self) -> frozenset[str]:
        return frozenset(self.concept_lexicon)


_HOTEL_CONCEPTS_EN: dict[str, tuple[str, ...]] = {
    "checkin": ("check in", "checkin", "checking in", "arrival", "arrive", "arriving"),
    "checkout": (
        "check out", "checkout", "checking out", "departure", "depart", "vacate",
        "vacated", "leave the room",
    ),
    "price": (
        "price", "prices", "priced", "rate", "rates", "tariff", "tariffs", "cost",
        "costs", "charge", "charges", "charged", "fee", "fees", "how much", "paid",
    ),
    "tax": ("tax", "taxes", "gst"),
    "included": (
        "included", "include", "includes", "inclusive", "complimentary", "free",
        "free of charge", "at no cost", "no extra charge", "come with",
    ),
    "room_standard": ("standard room", "standard rooms", "standard"),
    "room_deluxe": ("deluxe room", "deluxe rooms", "deluxe"),
    "room_executive": ("executive room", "executive rooms", "executive"),
    "room_family_suite": ("family suite", "family suites", "suite", "suites"),
    "occupancy": (
        "how many guests", "how many people", "how many persons", "how many adults",
        "maximum occupancy", "max occupancy", "occupancy", "capacity", "accommodate",
        "maximum number of guests", "number of guests", "guest limit", "hold",
    ),
    "extra_bed": (
        "extra bed", "extra beds", "extra bedding", "additional bed", "extra mattress",
        "rollaway",
    ),
    "pillow": ("pillow", "pillows"),
    "breakfast": ("breakfast",),
    "lunch": ("lunch",),
    "dinner": ("dinner",),
    "meals": ("meal", "meals", "food"),
    "vegetarian": ("vegetarian", "vegan", "veg"),
    "wifi": ("wi fi", "wifi", "internet", "wireless"),
    "wifi_password": ("password",),
    "speed": ("fast", "speed"),
    "parking": ("parking", "park", "car park"),
    "valet": ("valet",),
    "pool": ("swimming pool", "pool", "swimming"),
    "heated": ("heated", "heating"),
    "gym": ("gym", "fitness center", "fitness centre", "fitness", "workout"),
    "spa": ("spa", "massage"),
    "room_service": ("room service", "in room dining"),
    "housekeeping": ("housekeeping", "cleaning", "cleaned"),
    "laundry": ("laundry", "clothes washed", "wash clothes", "washing"),
    "dry_cleaning": ("dry cleaning",),
    "opening_hours": ("open", "opening hours", "timings", "hours", "close", "closes"),
    "served": ("served", "serve", "serving"),
    "pets": ("pet", "pets", "pet friendly", "dog", "dogs", "cat", "cats", "animal", "animals"),
    "service_animal": ("service animal", "service animals", "service dog", "guide dog"),
    "smoking": ("smoking", "smoke", "cigarette", "cigarettes"),
    "vaping": ("vape", "vaping", "e cigarette", "e cigarettes"),
    "balcony": ("balcony", "balconies"),
    "quiet_hours": ("quiet hours", "quiet time", "noise", "noise rules"),
    "parties": ("party", "parties"),
    "children": ("child", "children", "kid", "kids", "infant", "infants", "minor", "minors"),
    "age": ("minimum age", "age limit", "age", "how old", "years old"),
    "id_proof": (
        "id proof", "identity proof", "identity documents", "identity document",
        "identification", "identity", "id",
    ),
    "passport": ("passport",),
    "aadhaar": ("aadhaar", "aadhar"),
    "cancellation": (
        "cancellation", "cancellations", "cancelled", "canceled", "cancelling", "canceling",
    ),
    "no_show": ("no show",),
    "modification": ("modification", "modify", "change", "changes"),
    "refund": ("refund", "refunds", "refunded", "refundable", "money back", "credited"),
    "duration": ("how long", "how many days", "how soon"),
    "cash": ("cash",),
    "deposit": (
        "advance payment", "advance", "deposit", "upfront", "prepayment", "prepay",
        "down payment", "pay in advance",
    ),
    "pending": ("pending", "unpaid", "not yet paid"),
    "hold_room": ("held", "hold the room", "keep the room", "kept", "blocked"),
    "full_payment": ("full payment", "paid in full"),
    "payment_method": (
        "payment methods", "payment method", "forms of payment", "modes of payment",
        "credit card", "credit cards", "debit card", "upi", "pay by",
    ),
    "crypto": ("cryptocurrency", "crypto", "bitcoin"),
    "location": ("where", "address", "located", "location"),
    "city_chennai": ("chennai",),
    "city_coimbatore": ("coimbatore",),
    "city_madurai": ("madurai",),
    "city_kochi": ("kochi", "cochin"),
    "city_bengaluru": ("bengaluru", "bangalore"),
    "airport": ("airport",),
    "railway_station": ("railway station", "train station", "railway"),
    "bus_stand": ("bus stand", "bus station"),
    "shuttle": ("shuttle", "pickup", "pick up", "transfer", "drop"),
    "distance": ("how far", "distance", "km", "kilometres", "kilometers"),
    "key": ("key", "keys", "key card"),
    "desk": ("desk", "reception", "front desk"),
    "contactless": ("contactless", "online check in", "self check in"),
    # hotel-v1.1: in-house guests vs outside visitors (found by independent live check, 09.02b).
    "visitor": (
        "visitor", "visitors", "non resident", "non residents", "outside guest", "outside guests",
        "day guest", "day guests", "walk in", "walk ins",
    ),
}

_HOTEL_CONCEPTS_TANGLISH_EXTRA: dict[str, tuple[str, ...]] = {
    "price": ("evlo", "evvalavu", "vilai", "kattanam"),
    "included": ("serthu",),
}

_HOTEL_CONCEPTS_TA: dict[str, tuple[str, ...]] = {
    "checkin": ("செக் இன்",),
    "checkout": ("செக் அவுட்",),
    "breakfast": ("காலை உணவு",),
    "lunch": ("மதிய உணவு",),
    "dinner": ("இரவு உணவு",),
    "price": ("விலை", "கட்டணம்", "எவ்வளவு"),
    "included": ("சேர்க்கப்பட", "இலவச"),
    "room_deluxe": ("டீலக்ஸ்",),
    "room_standard": ("ஸ்டாண்டர்ட்",),
    "pets": ("செல்லப்பிராணி",),
    "smoking": ("புகை",),
    "wifi": ("வைஃபை", "வைபை"),
    "parking": ("பார்க்கிங்", "வாகன நிறுத்த"),
}


def _merge_lexicons(*lexicons: dict[str, tuple[str, ...]]) -> dict[str, tuple[str, ...]]:
    merged: dict[str, tuple[str, ...]] = {}
    for lexicon in lexicons:
        for concept, phrases in lexicon.items():
            merged[concept] = tuple(dict.fromkeys(merged.get(concept, ()) + phrases))
    return merged


HOTEL_DOMAIN_POLICY_V1 = DomainCachePolicy(
    domain_id="hospitality.hotel",
    version="hotel-v1.1",
    # Only English is validated. Tamil and Tanglish lexicons exist for shadow
    # evaluation; they bypass semantic caching until validated by evaluation.
    validated_languages=frozenset({"en"}),
    concept_lexicon={
        "en": _merge_lexicons(CORE_CONCEPTS_EN, _HOTEL_CONCEPTS_EN),
        "tanglish": _merge_lexicons(
            CORE_CONCEPTS_EN, _HOTEL_CONCEPTS_EN, _HOTEL_CONCEPTS_TANGLISH_EXTRA
        ),
        "ta": dict(_HOTEL_CONCEPTS_TA),
    },
    personal_terms={
        "tanglish": ("enakku", "ennoda", "naan", "naanga", "engalukku", "engaloda"),
        "ta": ("எனக்கு", "என்னுடைய", "எனது", "நான்", "எங்களுக்கு"),
    },
    action_terms={
        "en": (
            "reserve", "vacancy", "vacancies", "room left", "rooms left", "sold out",
            "fully booked", "check availability", "upgrade", "extend my stay",
            "extend the stay",
        ),
        "tanglish": (
            "reserve", "room irukka", "room iruka", "room kidaikkuma", "book pannanum",
            "cancel pannanum", "upgrade",
        ),
        "ta": ("முன்பதிவு", "ரத்து செய்", "கிடைக்குமா"),
    },
    time_sensitive_terms={
        "tanglish": ("inniku", "innaikku", "naalaikku", "ippo", "ippodhu"),
        "ta": ("இன்று", "இன்னைக்கு", "நாளை", "இப்போது", "இப்பொழுது"),
    },
    explicit_dates_are_dynamic=True,
)

DOMAIN_POLICIES: dict[str, DomainCachePolicy] = {
    HOTEL_DOMAIN_POLICY_V1.domain_id: HOTEL_DOMAIN_POLICY_V1,
}


def get_domain_policy(domain_id: str | None) -> DomainCachePolicy | None:
    """Return the registered domain policy, or ``None`` (semantic cache bypassed)."""
    if domain_id is None:
        return None
    return DOMAIN_POLICIES.get(domain_id)


# ---------------------------------------------------------------------------
# Eligibility
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class EligibilityDecision:
    """Outcome of the semantic cache eligibility policy for one question."""

    eligible: bool
    reason: EligibilityReason
    language: LanguageCode


def _matches_terms(text: str, terms: tuple[str, ...], language: LanguageCode) -> bool:
    if not terms:
        return False
    if language == "ta":
        return any(term in text for term in terms)
    return _compiled_terms(terms).search(text) is not None


@lru_cache(maxsize=64)
def _compiled_terms(terms: tuple[str, ...]) -> re.Pattern[str]:
    return _compile_terms(terms)


def evaluate_eligibility(
    query: str,
    *,
    domain_policy: DomainCachePolicy | None,
    prior_messages_count: int = 0,
    consent_granted: bool = False,
    allow_unvalidated_languages: bool = False,
) -> EligibilityDecision:
    """Decide whether a question may read from or write to the semantic cache.

    ``allow_unvalidated_languages`` exists only for shadow evaluation of
    languages that have a lexicon but have not been validated yet.
    """
    language = detect_language(query)

    def deny(reason: EligibilityReason) -> EligibilityDecision:
        return EligibilityDecision(eligible=False, reason=reason, language=language)

    if prior_messages_count > 0:
        return deny("multi_turn")
    if consent_granted:
        return deny("consent")

    stripped = query.strip()
    if len(stripped) < MIN_QUERY_CHARS:
        return deny("empty_or_too_short")
    if len(stripped) > MAX_QUERY_CHARS:
        return deny("too_long")
    if domain_policy is None:
        return deny("domain_policy_unavailable")

    language_allowed = language in domain_policy.validated_languages or (
        allow_unvalidated_languages and language in domain_policy.lexicon_languages
    )
    if not language_allowed:
        return deny("unsupported_language")

    raw_lower = _base_normalize(stripped)
    normalized = normalize_query(stripped)

    if _contains_pii(raw_lower):
        return deny("pii")
    if CORE_PERSONAL.search(normalized) or _matches_terms(
        normalized, domain_policy.personal_terms.get(language, ()), language
    ):
        return deny("personalized")
    if CORE_HANDOFF_LEAD.search(normalized):
        return deny("handoff_or_lead")
    if CORE_ACTION.search(normalized) or _matches_terms(
        normalized, domain_policy.action_terms.get(language, ()), language
    ):
        return deny("tool_or_action")
    if CORE_TIME_SENSITIVE.search(normalized) or _matches_terms(
        normalized, domain_policy.time_sensitive_terms.get(language, ()), language
    ):
        return deny("time_sensitive")
    if domain_policy.explicit_dates_are_dynamic and _contains_calendar_date(raw_lower):
        return deny("date_specific")

    return EligibilityDecision(eligible=True, reason="eligible", language=language)


# ---------------------------------------------------------------------------
# Guard signatures
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class GuardSignature:
    """Deterministic discriminators that must match exactly before cache reuse."""

    language: str
    numbers: tuple[str, ...]
    negated: bool
    concepts: tuple[str, ...]

    def matches(self, other: "GuardSignature") -> bool:
        return self == other


_LEXICON_CACHE: dict[tuple[int, str], tuple[tuple[str, re.Pattern[str]], ...]] = {}


def _compiled_lexicon(
    policy: DomainCachePolicy, language: str
) -> tuple[tuple[str, re.Pattern[str]], ...]:
    cache_key = (id(policy), language)
    cached = _LEXICON_CACHE.get(cache_key)
    if cached is not None:
        return cached
    lexicon = policy.concept_lexicon.get(language, {})
    entries: list[tuple[str, str]] = [
        (concept, phrase) for concept, phrases in lexicon.items() for phrase in phrases
    ]
    # Longest phrases first so "maximum occupancy" wins over "maximum".
    entries.sort(key=lambda item: len(item[1]), reverse=True)
    compiled: list[tuple[str, re.Pattern[str]]] = []
    for concept, phrase in entries:
        pattern = re.escape(phrase) if language == "ta" else _word_pattern(phrase)
        compiled.append((concept, re.compile(pattern)))
    result = tuple(compiled)
    if len(_LEXICON_CACHE) < 64:
        _LEXICON_CACHE[cache_key] = result
    return result


def _consume_concepts(
    text: str, compiled: tuple[tuple[str, re.Pattern[str]], ...]
) -> tuple[set[str], str]:
    consumed = [False] * len(text)
    concepts: set[str] = set()
    for concept, pattern in compiled:
        for match in pattern.finditer(text):
            start, end = match.span()
            if any(consumed[start:end]):
                continue
            concepts.add(concept)
            for index in range(start, end):
                consumed[index] = True
    residual = "".join(" " if consumed[i] else ch for i, ch in enumerate(text))
    return concepts, residual


def _extract_numbers(text: str, language: str) -> tuple[set[str], str]:
    numbers: set[str] = set()

    def take_ampm(match: re.Match[str]) -> str:
        hour = int(match.group(1)) % 12
        minute = int(match.group(2) or 0)
        if match.group(3).startswith("p"):
            hour += 12
        numbers.add(f"{hour:02d}:{minute:02d}")
        return " "

    def take_24h(match: re.Match[str]) -> str:
        numbers.add(f"{int(match.group(1)):02d}:{int(match.group(2)):02d}")
        return " "

    remaining = _TIME_AMPM.sub(take_ampm, text)
    remaining = _TIME_24H.sub(take_24h, remaining)
    for match in _NUMBER.finditer(remaining):
        value = match.group(0).replace(",", "")
        if "." in value:
            value = value.rstrip("0").rstrip(".")
        numbers.add(str(int(value)) if value.isdigit() else value)
    remaining = _NUMBER.sub(" ", remaining)
    if language in {"en", "tanglish"}:
        for match in _NUMBER_WORD_PATTERN.finditer(remaining):
            numbers.add(_NUMBER_WORDS_EN[match.group(0)])
    return numbers, remaining


def _is_negated(text: str, language: str) -> bool:
    if language == "ta":
        return any(marker in text for marker in NEGATION_TA_SUBSTRINGS)
    if NEGATION_EN.search(text):
        return True
    return language == "tanglish" and NEGATION_TANGLISH.search(text) is not None


def build_guard_signature(
    query: str,
    *,
    domain_policy: DomainCachePolicy,
    language: LanguageCode | None = None,
) -> GuardSignature:
    """Compute the guard signature: language, numbers/times, negation, and concepts."""
    resolved_language = language or detect_language(query)
    text = normalize_query(query)
    compiled = _compiled_lexicon(domain_policy, resolved_language)
    concepts, residual = _consume_concepts(text, compiled)
    numbers, residual = _extract_numbers(residual, resolved_language)
    return GuardSignature(
        language=resolved_language,
        numbers=tuple(sorted(numbers)),
        negated=_is_negated(residual, resolved_language),
        concepts=tuple(sorted(concepts)),
    )
