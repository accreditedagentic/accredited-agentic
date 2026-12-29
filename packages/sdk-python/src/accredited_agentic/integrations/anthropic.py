"""Adapter for the Anthropic client (the ``anthropic`` package). That package is not imported here.

import anthropic
import accredited_agentic as aa_sdk
from accredited_agentic.integrations.anthropic import instrument

aa = aa_sdk.init()
client = instrument(anthropic.Anthropic(), aa)      # or anthropic.AsyncAnthropic()
"""

from __future__ import annotations

from typing import Any, Dict, TypeVar

from ._patch import count, not_found, patch, read

T = TypeVar("T")


def _usage(usage: Any) -> Dict[str, Any]:
    return {
        "input_tokens": count(read(usage, "input_tokens")),
        "output_tokens": count(read(usage, "output_tokens")),
        "cached_input_tokens": count(read(usage, "cache_read_input_tokens")),
    }


def instrument(client: T, aa: Any, *, provider: str = "anthropic") -> T:
    """Make ``client.messages.create`` record every call as a model call. Returns the same client.

    Works for the sync and the async client: an ``async def create`` stays one. Recorded: the model named
    in the request (the ``model=`` keyword), the duration, and on failure the kind and class of the error.

    Token counts come from ``usage.input_tokens``, ``usage.output_tokens`` and
    ``usage.cache_read_input_tokens`` of the answer, as Anthropic reports them (its ``input_tokens`` does
    not include cached tokens). With ``stream=True`` the answer is a stream: it is handed on untouched, so
    no token counts are recorded, and the duration is the time until the stream was returned, not until it
    ended.

    Not recorded: ``client.messages.stream()``, ``client.beta``, batches, token counting. The prompt, the
    answer and the error message are never sent.
    """
    if not patch(getattr(client, "messages", None), "create", aa, provider, _usage):
        raise not_found("an Anthropic", "client.messages.create is not callable")
    return client
