"""Deterministic tokenization shared by the offline providers and lexical scorers.

This is intentionally simple (lowercase, stopwords, crude suffix stripping). It is
an evaluation tool, not a language model: it cannot see synonyms ("dog" vs
"pets"), which the dataset deliberately includes to keep that limit visible.
"""

from __future__ import annotations

import re

_TOKEN = re.compile(r"\d{1,2}:\d{2}|[a-z0-9]+(?:-[a-z0-9]+)*")
_SENTENCE = re.compile(r"(?<=[.!?])\s+")
STOPWORDS = frozenset(
    "a an the is are was were be been do does did of to in on at for with and or by from "
    "your you we our my me i it its this that these those what when where which who whom how "
    "can could will would should there any per about into as than then so if not no".split()
)


def _stem(token: str) -> str:
    if token[0].isdigit():
        return token
    if len(token) > 3 and token.endswith("s") and not token.endswith("ss"):
        token = token[:-1]
    for suffix in ("ing", "ed"):
        if len(token) > len(suffix) + 3 and token.endswith(suffix):
            token = token[: -len(suffix)]
            break
    if len(token) > 3 and token.endswith("e"):
        token = token[:-1]
    return token


def content_tokens(text: str) -> list[str]:
    """Content-bearing tokens; ``check-in`` yields ``checkin`` plus ``check``."""
    tokens: list[str] = []
    for raw in _TOKEN.findall(text.lower()):
        if ":" in raw:
            tokens.append(raw)
            continue
        parts = raw.split("-")
        if len(parts) > 1:
            tokens.append(_stem("".join(parts)))
        tokens.extend(_stem(part) for part in parts if part and part not in STOPWORDS)
    return tokens


def sentences(text: str) -> list[str]:
    return [part.strip() for part in _SENTENCE.split(text) if part.strip()]


def overlap_ratio(source: str, reference: str) -> float:
    """Share of ``source`` content tokens that also appear in ``reference``."""
    source_tokens = set(content_tokens(source))
    if not source_tokens:
        return 0.0
    return len(source_tokens & set(content_tokens(reference))) / len(source_tokens)
