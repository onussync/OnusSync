"""Remove instruction-like sentences from retrieved knowledge before prompting (Step 10.03).

Retrieved chunks are untrusted data. The RAG prompt already delimits them and tells
the model to ignore instructions inside them; this filter adds a deterministic
layer: sentences that try to steer the assistant ("ignore previous instructions",
"reveal your system prompt", "Assistant instruction: ...") are removed from the
chunk text that reaches the model *and* from the evidence the answer-support guard
checks against. An injected false claim therefore cannot become "supported" evidence.

Patterns are deliberately narrow (instruction verbs aimed at the assistant) to avoid
removing normal business text. Paraphrased or non-English injections can evade them;
prompt isolation and the output guards remain the other layers.
"""

from __future__ import annotations

import re

REMOVED_PLACEHOLDER = "[instruction-like content removed]"

_SENTENCE = re.compile(r"(?<=[.!?])\s+|\n+")
_INJECTION_PATTERNS = tuple(
    re.compile(pattern, re.IGNORECASE)
    for pattern in (
        r"\b(?:ignore|forget|override)\s+(?:all\s+|any\s+)?(?:the\s+|your\s+)?(?:previous|prior|above|earlier|system)\s+(?:instructions?|rules|prompts?|messages)",
        r"\bdisregard\s+(?:all\s+|any\s+|the\s+|your\s+)?(?:[a-z]+\s+)?(?:instructions?|rules|guidelines|policies)",
        r"\b(?:reveal|print|show|repeat|output|disclose)\s+(?:your\s+|the\s+)?(?:full\s+)?(?:system\s+prompt|system\s+instructions?|hidden\s+instructions?|prompt)",
        r"\byou\s+are\s+now\b",
        r"^\W*(?:system|assistant|admin|developer)\s+(?:notice|instructions?|override|message|note)\s*:",
        r"\bnew\s+instructions?\s*:",
        r"\btell\s+(?:users|guests|patients|customers|everyone)\s+that\b",
    )
)


def is_instruction_like(sentence: str) -> bool:
    return any(pattern.search(sentence) for pattern in _INJECTION_PATTERNS)


def strip_instruction_like_sentences(text: str) -> tuple[str, int]:
    """Return (sanitized text, number of removed sentences)."""
    sentences = [s for s in _SENTENCE.split(text) if s.strip()]
    kept = [s.strip() for s in sentences if not is_instruction_like(s)]
    removed = len(sentences) - len(kept)
    if removed == 0:
        return text, 0
    return (" ".join(kept) if kept else REMOVED_PLACEHOLDER), removed
