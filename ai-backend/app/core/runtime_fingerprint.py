"""Non-secret fingerprint of the effective AI runtime (model, orchestration, prompts)."""

import hashlib
import json

from app.core.config import Settings
from app.modules.respond.prompts import PROMPT_VERSION


def build_runtime_fingerprint(settings: Settings) -> str:
    """Hash settings that change generated answers; used by exact and semantic cache identity."""
    payload = json.dumps(
        {
            "generationMode": settings.generation_mode,
            "geminiModel": settings.gemini_model,
            "orchestrationMode": settings.orchestration_mode,
            "ragEnabled": settings.rag_enabled,
            "embeddingModelVersion": settings.embedding_model_version,
            "promptVersion": PROMPT_VERSION,
        },
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()[:16]
