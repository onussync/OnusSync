"""LangChain ChatGoogleGenerativeAI adapter with safe error mapping and usage extraction."""

import asyncio
import logging
from dataclasses import dataclass
from typing import Any, Literal

from fastapi import HTTPException
from google.genai import errors as genai_errors
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage
from langchain_core.tools import BaseTool
from langchain_google_genai import ChatGoogleGenerativeAI
from pydantic import BaseModel

from app.integrations.gemini_client import BLOCKED_FINISH_REASONS, MAX_ANSWER_LENGTH

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class LangChainStructuredResult:
    """Validated structured output, completion status, and token usage from LangChain."""

    parsed: BaseModel | None
    status: Literal["completed", "abstained"]
    model: str
    input_tokens: int
    output_tokens: int
    total_tokens: int


def extract_langchain_usage(message: Any) -> tuple[int, int, int]:
    """Extract normalized token counts from a LangChain AIMessage."""
    if message is None:
        return 0, 0, 0

    usage = getattr(message, "usage_metadata", None)
    if isinstance(usage, dict):
        raw_in = usage.get("input_tokens")
        raw_out = usage.get("output_tokens")
        raw_total = usage.get("total_tokens")
        input_tokens = raw_in if isinstance(raw_in, int) and raw_in >= 0 else 0
        output_tokens = raw_out if isinstance(raw_out, int) and raw_out >= 0 else 0
        total_tokens = (
            raw_total
            if isinstance(raw_total, int) and raw_total >= 0
            else input_tokens + output_tokens
        )
        return input_tokens, output_tokens, total_tokens

    response_meta = getattr(message, "response_metadata", None)
    if isinstance(response_meta, dict):
        meta_usage = response_meta.get("usage_metadata")
        if isinstance(meta_usage, dict):
            raw_in = meta_usage.get("prompt_token_count")
            raw_out = meta_usage.get("candidates_token_count")
            raw_total = meta_usage.get("total_token_count")
            input_tokens = raw_in if isinstance(raw_in, int) and raw_in >= 0 else 0
            output_tokens = raw_out if isinstance(raw_out, int) and raw_out >= 0 else 0
            total_tokens = (
                raw_total
                if isinstance(raw_total, int) and raw_total >= 0
                else input_tokens + output_tokens
            )
            return input_tokens, output_tokens, total_tokens

    return 0, 0, 0


def _extract_finish_reason(message: Any) -> str | None:
    response_meta = getattr(message, "response_metadata", None)
    if not isinstance(response_meta, dict):
        return None
    reason = response_meta.get("finish_reason")
    if isinstance(reason, str):
        return reason.upper()
    return None


def _extract_api_error_code(exc: BaseException) -> int | None:
    for candidate in (exc, getattr(exc, "__cause__", None), getattr(exc, "__context__", None)):
        if isinstance(candidate, genai_errors.APIError):
            code = getattr(candidate, "code", None)
            if isinstance(code, int):
                return code
        code = getattr(candidate, "status_code", None)
        if isinstance(code, int):
            return code
    return None


def _map_provider_exception(exc: BaseException) -> HTTPException:
    status_code = _extract_api_error_code(exc)
    if status_code == 429:
        logger.warning("LangChain Gemini rate limit reached.")
        return HTTPException(status_code=429, detail="AI provider rate limit exceeded.")
    if status_code in (408, 504):
        logger.warning("LangChain Gemini request timed out (status=%s).", status_code)
        return HTTPException(status_code=504, detail="AI provider request timed out.")
    if status_code in (401, 403):
        logger.error(
            "LangChain Gemini rejected credentials or permissions (status=%s).",
            status_code,
        )
        return HTTPException(status_code=502, detail="AI provider request failed.")
    if status_code is not None:
        logger.error("LangChain Gemini API error (status=%s).", status_code)
        return HTTPException(status_code=502, detail="AI provider request failed.")

    # Never log exception messages; they can carry request context or URLs.
    logger.error("Unexpected LangChain Gemini failure: %s", type(exc).__name__)
    return HTTPException(status_code=502, detail="AI provider request failed.")


class LangChainGeminiAdapter:
    """Thin async adapter over ChatGoogleGenerativeAI preserving OnusSync error/usage contracts."""

    def __init__(
        self,
        *,
        api_key: str,
        default_model: str,
        chat_model: BaseChatModel | None = None,
    ) -> None:
        self._api_key = api_key
        self._default_model = default_model
        self._injected_model = chat_model

    def build_chat_model(
        self,
        *,
        temperature: float,
        max_output_tokens: int,
        model: str | None = None,
    ) -> BaseChatModel:
        """Build a configured ChatGoogleGenerativeAI instance (or return injected test model)."""
        if self._injected_model is not None:
            return self._injected_model

        target_model = model or self._default_model
        return ChatGoogleGenerativeAI(
            model=target_model,
            google_api_key=self._api_key,
            temperature=temperature,
            max_output_tokens=max_output_tokens,
            max_retries=0,
        )

    async def generate_structured(
        self,
        *,
        messages: list[BaseMessage],
        schema: type[BaseModel],
        temperature: float,
        max_output_tokens: int,
        model: str | None = None,
    ) -> LangChainStructuredResult:
        """Invoke ChatGoogleGenerativeAI with structured output and safe error/usage handling."""
        target_model = model or self._default_model
        llm = self.build_chat_model(
            temperature=temperature,
            max_output_tokens=max_output_tokens,
            model=target_model,
        )
        structured_llm = llm.with_structured_output(
            schema,
            method="json_schema",
            include_raw=True,
        )

        try:
            raw_result = await structured_llm.ainvoke(messages)
        except (TimeoutError, asyncio.CancelledError):
            raise
        except HTTPException:
            raise
        except Exception as exc:
            raise _map_provider_exception(exc) from exc

        if not isinstance(raw_result, dict):
            logger.warning("LangChain structured output returned unexpected envelope.")
            return LangChainStructuredResult(
                parsed=None,
                status="abstained",
                model=target_model,
                input_tokens=0,
                output_tokens=0,
                total_tokens=0,
            )

        raw_msg = raw_result.get("raw")
        parsed = raw_result.get("parsed")
        parsing_error = raw_result.get("parsing_error")
        input_tokens, output_tokens, total_tokens = extract_langchain_usage(raw_msg)

        finish_reason = _extract_finish_reason(raw_msg)
        if finish_reason in BLOCKED_FINISH_REASONS:
            logger.warning("LangChain Gemini candidate blocked (reason=%s).", finish_reason)
            return LangChainStructuredResult(
                parsed=None,
                status="abstained",
                model=target_model,
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                total_tokens=total_tokens,
            )

        if parsing_error is not None or not isinstance(parsed, schema):
            logger.warning(
                "LangChain structured output parsing failed: %s",
                type(parsing_error).__name__ if parsing_error is not None else "MissingParsed",
            )
            return LangChainStructuredResult(
                parsed=None,
                status="abstained",
                model=target_model,
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                total_tokens=total_tokens,
            )

        return LangChainStructuredResult(
            parsed=parsed,
            status="completed",
            model=target_model,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            total_tokens=total_tokens,
        )

    async def generate_with_tools(
        self,
        *,
        messages: list[BaseMessage],
        tools: list[BaseTool],
        temperature: float,
        max_output_tokens: int,
        model: str | None = None,
    ) -> tuple[AIMessage | None, Literal["completed", "abstained"], str, int, int, int]:
        """Invoke ChatGoogleGenerativeAI with bound function schemas and safe error mapping."""
        target_model = model or self._default_model
        llm = self.build_chat_model(
            temperature=temperature,
            max_output_tokens=max_output_tokens,
            model=target_model,
        )
        runnable = llm.bind_tools(tools) if tools else llm

        try:
            raw_msg = await runnable.ainvoke(messages)
        except (TimeoutError, asyncio.CancelledError):
            raise
        except HTTPException:
            raise
        except Exception as exc:
            raise _map_provider_exception(exc) from exc

        input_tokens, output_tokens, total_tokens = extract_langchain_usage(raw_msg)
        finish_reason = _extract_finish_reason(raw_msg)
        if finish_reason in BLOCKED_FINISH_REASONS:
            logger.warning("LangChain Gemini tool-turn blocked (reason=%s).", finish_reason)
            return None, "abstained", target_model, input_tokens, output_tokens, total_tokens

        if not isinstance(raw_msg, AIMessage):
            return None, "abstained", target_model, input_tokens, output_tokens, total_tokens

        return raw_msg, "completed", target_model, input_tokens, output_tokens, total_tokens


__all__ = [
    "LangChainGeminiAdapter",
    "LangChainStructuredResult",
    "MAX_ANSWER_LENGTH",
    "extract_langchain_usage",
]

