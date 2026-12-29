"""Accredited Agentic Python SDK.

Two ways to use it, and they are not equivalent:

- ``observe()`` reports what the agent did. Monitoring only: it cannot stop the agent from acting through
  another path. Connections fed this way are labelled Observe.
- ``authorize()`` then ``execute()`` asks the gateway first and lets the gateway run the tool. This is the
  enforced path: the tool credential stays behind the gateway.

No dependencies: standard library only.
"""

from ._client import (
    API_VERSION,
    DEFAULT_BASE_URL,
    ERROR_CATEGORIES,
    ERROR_KINDS,
    AccreditedError,
    ActionState,
    Client,
    Execution,
    FlushResult,
    RunInfo,
    RunLimitExceeded,
    classify_error,
    init,
    is_executed,
    is_uncertain,
    require_executed,
)
from ._client import VERSION as __version__

__all__ = [
    "API_VERSION",
    "DEFAULT_BASE_URL",
    "ERROR_CATEGORIES",
    "ERROR_KINDS",
    "AccreditedError",
    "ActionState",
    "Client",
    "Execution",
    "FlushResult",
    "RunInfo",
    "RunLimitExceeded",
    "__version__",
    "classify_error",
    "init",
    "is_executed",
    "is_uncertain",
    "require_executed",
]
