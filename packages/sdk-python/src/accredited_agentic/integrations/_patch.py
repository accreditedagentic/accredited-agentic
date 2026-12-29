"""Shared by the provider adapters. Not part of the public API."""

from __future__ import annotations

from typing import Any, Callable, Dict, Optional


def read(source: Any, name: str) -> Any:
    """A field of a provider object, which is a model with attributes in the libraries and a dict in JSON."""
    if isinstance(source, dict):
        return source.get(name)
    return getattr(source, name, None)


def count(value: Any) -> Optional[int]:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _model(*args: Any, **kwargs: Any) -> Optional[str]:
    # The model as the caller named it in the request. The libraries take it as a keyword argument.
    named = kwargs.get("model")
    return named if isinstance(named, str) else None


def patch(owner: Any, method: str, aa: Any, provider: str, usage: Callable[[Any], Dict[str, Any]]) -> bool:
    """Replace ``owner.method`` with a version that records each call.

    Returns False when there is no such method. A method that is already instrumented is left as it is.
    """
    original = getattr(owner, method, None) if owner is not None else None
    if not callable(original):
        return False
    if getattr(original, "_aa_instrumented", False):
        return True

    def counts(result: Any) -> Dict[str, Any]:
        # A streamed answer has no ``usage`` on the object that is returned, and the stream is not read here.
        found = read(result, "usage")
        return usage(found) if found is not None else {}

    wrapped = aa.wrap_model(original, provider=provider, model=_model, usage=counts)
    wrapped._aa_instrumented = True
    setattr(owner, method, wrapped)
    return True


def not_found(what: str, missing: str) -> TypeError:
    return TypeError(f"instrument: this does not look like {what} client: {missing}.")
