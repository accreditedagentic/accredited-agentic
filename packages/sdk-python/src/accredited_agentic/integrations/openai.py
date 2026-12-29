"""Adapter for the OpenAI client (the ``openai`` package). That package is not imported here.

import openai
import accredited_agentic as aa_sdk
from accredited_agentic.integrations.openai import instrument

aa = aa_sdk.init()
client = instrument(openai.OpenAI(), aa)      # or openai.AsyncOpenAI()
"""

from __future__ import annotations

from typing import Any, Dict, Optional, TypeVar

from ._patch import count, not_found, patch, read

T = TypeVar("T")


def _first(*values: Optional[int]) -> Optional[int]:
    return next((v for v in values if v is not None), None)


def _usage(usage: Any) -> Dict[str, Any]:
    return {
        "input_tokens": _first(count(read(usage, "prompt_tokens")), count(read(usage, "input_tokens"))),
        "output_tokens": _first(count(read(usage, "completion_tokens")), count(read(usage, "output_tokens"))),
        "cached_input_tokens": _first(
            count(read(read(usage, "prompt_tokens_details"), "cached_tokens")),
            count(read(read(usage, "input_tokens_details"), "cached_tokens")),
        ),
    }


def instrument(client: T, aa: Any, *, provider: str = "openai") -> T:
    """Make ``client.chat.completions.create`` and ``client.responses.create`` record every call.

    Whichever of the two the client has is instrumented. Returns the same client. Works for the sync and
    the async client: an ``async def create`` stays one. Recorded: the model named in the request (the
    ``model=`` keyword), the duration, and on failure the kind and class of the error. Set ``provider`` for
    a compatible service.

    Token counts come from the answer's ``usage``, as OpenAI reports them: ``prompt_tokens``,
    ``completion_tokens`` and ``prompt_tokens_details.cached_tokens`` (chat completions), or
    ``input_tokens``, ``output_tokens`` and ``input_tokens_details.cached_tokens`` (responses). Its input
    count includes cached tokens. With ``stream=True`` the answer is a stream: it is handed on untouched, so
    no token counts are recorded, and the duration is the time until the stream was returned, not until it
    ended.

    Not recorded: embeddings, images, audio, the legacy ``completions`` endpoint, the Assistants and
    Realtime APIs, batches. The prompt, the answer and the error message are never sent.
    """
    chat = patch(getattr(getattr(client, "chat", None), "completions", None), "create", aa, provider, _usage)
    responses = patch(getattr(client, "responses", None), "create", aa, provider, _usage)
    if not chat and not responses:
        raise not_found("an OpenAI", "neither client.chat.completions.create nor client.responses.create is callable")
    return client
