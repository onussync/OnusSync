"""Deterministic, evidence-based answer guards applied after citation validation (Step 10.03).

Citation validation (Step 06.03) proves that cited IDs exist; it does not prove the
answer text is supported by them. Step 10.02's evaluation showed a model answer with
a valid citation ID plus an invented fact being returned as grounded. These guards
close that gap without another model call:

1. Answer support: every sentence is checked against the text of the chunks the
   answer cites. Numbers/times must appear in that evidence exactly (12-hour times
   are normalized to 24-hour). Other content words must reach a minimum overlap
   ratio, and a sentence may introduce at most ``MAX_NOVEL_WORDS`` content words
   absent from the evidence (so an invented clause cannot ride along inside a
   mostly supported sentence). Sentences are split finely (no abbreviation
   merging) because every fragment is checked on its own. Content-free and
   courtesy-only sentences ("Yes.", "Let me know if you have other questions.")
   are neutral; an answer with nothing verifiable abstains.
   ``abstain`` (default) returns the safe fallback if any sentence is unsupported;
   ``strip`` removes unsupported sentences and abstains if nothing supported is
   left; ``off`` disables the check.
2. System prompt leak: the answer must not reproduce any 6-word run of the system
   instruction (tenant instructions included) unless that run also appears in the
   cited evidence. A leak always abstains, independent of the support mode.

Limits: lexical, not entailment. Paraphrases and number words ("forty") are
under-credited; an answer that recombines evidence words into a false claim can
still pass. Guard decisions are logged by reason and counts only, never content.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Iterable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Literal

from app.modules.respond.schemas import AiCitation
from app.modules.retrieval.schemas import ValidatedRetrievalResult

if TYPE_CHECKING:
    from app.core.config import Settings

logger = logging.getLogger(__name__)

SupportMode = Literal["off", "strip", "abstain"]
GuardReason = Literal["unsupported_answer", "system_prompt_leak"]

LEAK_SHINGLE_WORDS = 6
# More than this many content words absent from the cited evidence fails a sentence.
MAX_NOVEL_WORDS = 3

_CITATION_MARKER = re.compile(r"\s*\[(C\d+)\]")
_TIME_12H = re.compile(r"\b(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)(?![a-z])", re.IGNORECASE)
_TIME_24H = re.compile(r"\b(\d{1,2}):(\d{2})\b")
_TOKEN = re.compile(r"\d{2}:\d{2}|\d+(?:\.\d+)?|[a-z]+")
_WORD = re.compile(r"[a-z0-9]+")
_SENTENCE_BREAK = re.compile(r"(?<=[.!?;])\s+|\n+")
_STOPWORDS = frozenset(
    "a an the is are was were be been do does did of to in on at for with and or by from your you we our "
    "my me i it its this that these those what when where which who how can could will would should there "
    "any per about into as than then so if not no yes also our us they them their has have had between".split()
)
# Courtesy words: closers such as "Let me know if you have other questions." carry no
# factual claim and must not turn a grounded answer into an abstention. Written as plain
# words and stemmed below with ``_stem`` so they always match the tokenizer's output.
_COURTESY_WORDS = (
    "let know question help happy glad welcome look forward hope assist feel ask thank please contact "
    "more information anything else great enjoy need other"
)


@dataclass(frozen=True)
class GuardDecision:
    status: Literal["completed", "abstained"]
    grounded: bool
    answer: str
    citations: list[AiCitation]
    reason: GuardReason | None = None
    checked_sentences: int = 0
    unsupported_sentences: int = 0


def _normalize_times(text: str) -> str:
    def to_24h(match: re.Match[str]) -> str:
        hour = int(match.group(1)) % 12
        if match.group(3).lower().startswith("p"):
            hour += 12
        return f"{hour:02d}:{match.group(2) or '00'}"

    text = _TIME_12H.sub(to_24h, text)
    return _TIME_24H.sub(lambda m: f"{int(m.group(1)):02d}:{m.group(2)}", text)


def _stem(word: str) -> str:
    if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
        word = word[:-1]
    for suffix in ("ing", "ed"):
        if len(word) > len(suffix) + 3 and word.endswith(suffix):
            return word[: -len(suffix)]
    return word[:-1] if len(word) > 3 and word.endswith("e") else word


_COURTESY = frozenset(_stem(word) for word in _COURTESY_WORDS.split())


def _tokens(text: str) -> tuple[set[str], set[str]]:
    """Return (numbers/times, stemmed content words) for a text."""
    numbers: set[str] = set()
    words: set[str] = set()
    for token in _TOKEN.findall(_normalize_times(text.lower())):
        if token[0].isdigit():
            numbers.add(token)
        elif len(token) > 1 and token not in _STOPWORDS:
            words.add(_stem(token))
    return numbers, words


def split_sentences(text: str) -> list[str]:
    """Split on sentence/clause punctuation. Deliberately no abbreviation merging:
    "Dr. X" becomes two fragments, each checked separately (stricter, never looser)."""
    return [piece.strip() for piece in _SENTENCE_BREAK.split(text) if piece.strip()]


def sentence_supported(sentence: str, evidence: str, min_token_ratio: float) -> bool | None:
    """True/False for checked sentences; None for content-free ones ("Yes.", "Sure!")."""
    numbers, words = _tokens(_CITATION_MARKER.sub("", sentence))
    evidence_numbers, evidence_words = _tokens(evidence)
    words -= _COURTESY - evidence_words
    if not numbers and not words:
        return None
    if not numbers <= evidence_numbers:
        return False
    if not words:
        return True
    novel = words - evidence_words
    return len(novel) <= MAX_NOVEL_WORDS and 1 - len(novel) / len(words) >= min_token_ratio


def _shingles(text: str, size: int) -> set[tuple[str, ...]]:
    words = _WORD.findall(text.lower())
    return {tuple(words[i : i + size]) for i in range(len(words) - size + 1)}


def leaks_system_prompt(answer: str, system_instruction: str, evidence: str = "") -> bool:
    """True if the answer reproduces a run of the system instruction not found in evidence."""
    secret = _shingles(system_instruction, LEAK_SHINGLE_WORDS) - _shingles(evidence, LEAK_SHINGLE_WORDS)
    return bool(secret & _shingles(answer, LEAK_SHINGLE_WORDS))


def _cited_evidence(
    citations: Iterable[AiCitation], citation_map: dict[str, ValidatedRetrievalResult]
) -> str:
    cited = {c.chunk_id for c in citations}
    return "\n".join(item.chunk_text for item in citation_map.values() if item.chunk_id in cited)


def guard_settings(settings: "Settings") -> dict[str, Any]:
    """Keyword arguments for ``enforce_answer_guards`` from validated settings."""
    return {
        "mode": settings.answer_support_mode,
        "min_token_ratio": settings.answer_support_min_token_ratio,
        "leak_guard": settings.system_prompt_leak_guard,
    }


def enforce_answer_guards(
    status: Literal["completed", "abstained"],
    grounded: bool,
    answer: str,
    citations: list[AiCitation],
    *,
    citation_map: dict[str, ValidatedRetrievalResult],
    system_instruction: str,
    fallback_message: str,
    mode: SupportMode,
    min_token_ratio: float,
    leak_guard: bool,
) -> GuardDecision:
    """Apply the leak and support guards to an already citation-validated answer."""
    if status != "completed":
        return GuardDecision(status, grounded, answer, citations)

    def abstain(reason: GuardReason, checked: int = 0, unsupported: int = 0) -> GuardDecision:
        logger.warning(
            "Answer guard abstained (reason=%s, checked=%s, unsupported=%s).", reason, checked, unsupported
        )
        return GuardDecision("abstained", False, fallback_message, [], reason, checked, unsupported)

    evidence = _cited_evidence(citations, citation_map)
    if leak_guard and leaks_system_prompt(answer, system_instruction, evidence):
        return abstain("system_prompt_leak")
    if mode == "off":
        return GuardDecision(status, grounded, answer, citations)

    verdicts = [(s, sentence_supported(s, evidence, min_token_ratio)) for s in split_sentences(answer)]
    checked = sum(v is not None for _, v in verdicts)
    unsupported = sum(v is False for _, v in verdicts)
    if checked == 0:
        return abstain("unsupported_answer")  # nothing verifiable against the cited evidence
    if unsupported == 0:
        return GuardDecision(status, grounded, answer, citations, None, checked, 0)
    if mode == "abstain" or checked == unsupported:
        return abstain("unsupported_answer", checked, unsupported)

    kept = " ".join(s for s, verdict in verdicts if verdict is not False)
    kept_markers = set(_CITATION_MARKER.findall(kept))
    if kept_markers:
        kept_chunks = {citation_map[m].chunk_id for m in kept_markers if m in citation_map}
        citations = [c for c in citations if c.chunk_id in kept_chunks] or citations
    logger.info("Answer guard stripped unsupported sentences (checked=%s, removed=%s).", checked, unsupported)
    return GuardDecision("completed", grounded, kept, citations, None, checked, unsupported)
