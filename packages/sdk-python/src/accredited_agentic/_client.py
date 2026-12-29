from __future__ import annotations

import contextvars
import functools
import http.client
import inspect
import io
import ipaddress
import json
import math
import os
import random
import re
import socket
import threading
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Any, Callable, Dict, List, Mapping, Optional, Tuple, Union
from urllib.parse import quote, urlsplit

#: The version of this package. Sent as the User-Agent.
VERSION = "0.2.0"
#: The server API this SDK speaks. Every request goes to ``<base_url>/api/v1``.
API_VERSION = "v1"
#: The hosted service. Used when neither ``base_url`` nor the AA_BASE_URL environment variable is set.
DEFAULT_BASE_URL = "https://accreditedagentic.web.app"

ParamValue = Union[str, int, float, bool, None]
Event = Dict[str, Any]

_SENSITIVE = re.compile(
    r"(secret|token|password|passwd|authorization|api[-_]?key|credential|prompt|reasoning|cookie)", re.I
)
_UNSETTLED = ("PENDING_APPROVAL", "QUEUED", "DISPATCHING")
_DECISIONS = ("ALLOW", "DENY", "REQUIRE_APPROVAL")
_SUSPENDED = ("AGENT_SUSPENDED", "ORG_SUSPENDED")
_REFUSED = ("DENIED", "APPROVAL_DENIED", "EXPIRED", "CANCELLED")
# A refusal can only come with a status that says nothing will run. Any other pairing is not an answer.
_GOING_AHEAD = ("AUTHORIZED", "QUEUED", "DISPATCHING", "EXECUTED")
_UNDER_WAY = ("in_progress", "succeeded")
# An answer body is read up to this many bytes and no further. The API's answers are a few kilobytes.
_MAX_BODY_BYTES = 2 * 1024 * 1024
# A background flush that was told to come back later waits at most this long before trying again.
_MAX_PAUSE_MS = 60_000
# Keyword arguments are snake_case; the wire format is camelCase.
_EVENT_KEYS = {
    "resource_ref": "resourceRef",
    "amount_minor": "amountMinor",
    "occurred_at": "occurredAt",
    "cost_micros": "costMicros",
    "event_id": "eventId",
    "run_id": "runId",
    "span_id": "spanId",
    "parent_span_id": "parentSpanId",
    "parent_run_id": "parentRunId",
    "session_id": "sessionId",
    "duration_ms": "durationMs",
    "input_tokens": "inputTokens",
    "output_tokens": "outputTokens",
    "cached_input_tokens": "cachedInputTokens",
    "error_kind": "errorKind",
    "error_type": "errorType",
}
_EVENT_ID = re.compile(r"[A-Za-z0-9._:-]{8,128}")
_TRACE_ID = re.compile(r"[A-Za-z0-9._:-]{8,64}")
_TRACE_FIELDS = ("runId", "spanId", "parentSpanId", "parentRunId", "sessionId")


#: Every value ``AccreditedError.category`` can take. Stable: branch on these instead of on messages.
#:
#: - ``configuration``      init options are unusable (code CONFIG). Nothing was sent.
#: - ``authentication``     the key is missing, unknown, revoked or expired (HTTP 401).
#: - ``authorization``      the key is valid but may not do this (HTTP 403).
#: - ``invalid_request``    the request itself was refused (HTTP 400, 402, 404, 409, 413 ...), or an id given
#:                          to ``get_status``, ``execute`` or ``wait_for_outcome`` is unusable (code
#:                          INVALID_ID; nothing was sent).
#: - ``rate_limit``         too many requests or the quota is used up (HTTP 429).
#: - ``server``             the server failed (HTTP 5xx).
#: - ``connection``         no answer because the connection failed (code NETWORK).
#: - ``timeout``            no answer within ``timeout_ms`` (code TIMEOUT).
#: - ``invalid_response``   an answer that is not this API's (codes INVALID_RESPONSE, REDIRECT).
#: - ``policy_denial``      raised by ``require_executed``: the policy or a reviewer refused the action.
#: - ``agent_suspension``   raised by ``require_executed``: the agent or its organization is suspended.
#: - ``uncertain_outcome``  raised by ``require_executed``: the tool did not confirm. It may have run.
#: - ``execution_failed``   raised by ``require_executed``: the tool refused or failed the action.
#: - ``not_executed``       raised by ``require_executed``: the request has not run (yet).
#: - ``event_dropped``      passed to ``on_error``: an observed event was not kept.
#: - ``unknown``            anything else.
ERROR_CATEGORIES = (
    "configuration",
    "authentication",
    "authorization",
    "invalid_request",
    "rate_limit",
    "server",
    "connection",
    "timeout",
    "invalid_response",
    "policy_denial",
    "agent_suspension",
    "uncertain_outcome",
    "execution_failed",
    "not_executed",
    "event_dropped",
    "unknown",
)

_CODE_CATEGORY = {
    "CONFIG": "configuration",
    "TIMEOUT": "timeout",
    "NETWORK": "connection",
    "INVALID_RESPONSE": "invalid_response",
    "REDIRECT": "invalid_response",
    "QUEUE_FULL": "event_dropped",
    "INVALID_EVENT": "event_dropped",
    "INVALID_ID": "invalid_request",
    "POLICY_DENIED": "policy_denial",
    "AGENT_SUSPENDED": "agent_suspension",
    "OUTCOME_UNCERTAIN": "uncertain_outcome",
    "EXECUTION_FAILED": "execution_failed",
    "NOT_EXECUTED": "not_executed",
    "UNAUTHENTICATED": "authentication",
    "RATE_LIMITED": "rate_limit",
    "QUOTA_EXCEEDED": "rate_limit",
}
_RETRYABLE = ("connection", "timeout", "server", "rate_limit", "invalid_response")


def _category(code: str, status: int) -> str:
    # The status wins for the two that matter most, so a new server code for a 401 is still authentication.
    if status == 401:
        return "authentication"
    if status == 403:
        return "authorization"
    known = _CODE_CATEGORY.get(code)
    if known:
        return known
    if status == 429:
        return "rate_limit"
    if status >= 500:
        return "server"
    if status >= 400:
        return "invalid_request"
    return "unknown"


class AccreditedError(Exception):
    """Raised for a refused or failed call. DENY and REQUIRE_APPROVAL are answers, not errors.

    ``code`` is, for example, VALIDATION_FAILED, IDEMPOTENCY_CONFLICT, UNAUTHENTICATED, QUOTA_EXCEEDED,
    TIMEOUT or NETWORK. ``status`` is the HTTP status, or 0 when the error did not come from an HTTP answer.

    ``category`` is the kind of failure, one of :data:`ERROR_CATEGORIES`. ``retryable`` is True when sending
    the same request again (same ``request_id``) may succeed: a connection failure, a timeout, a 5xx, a rate
    limit that is not an exhausted quota, or an unreadable answer. ``retry_after_ms`` is how long the server
    asked the client to wait (``Retry-After`` on a 429 or 503), or None.
    """

    def __init__(
        self,
        message: str,
        code: str,
        status: int,
        correlation_id: Optional[str] = None,
        details: Any = None,
        retry_after_ms: Optional[int] = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.status = status
        self.correlation_id = correlation_id
        self.details = details
        self.retry_after_ms = retry_after_ms
        self.category = _category(code, status)
        self.retryable = code not in ("QUOTA_EXCEEDED", "REDIRECT") and self.category in _RETRYABLE


#: Every value the ``errorKind`` of an event can take: why a run, a model call or a tool call failed.
#:
#: - ``resource_limit``    HTTP 429, a rate limit or a used-up quota, or a run limit (:class:`RunLimitExceeded`).
#: - ``permission``        HTTP 401 or 403, or an authentication or permission error.
#: - ``infrastructure``    HTTP 5xx, a connection or DNS failure, a timeout.
#: - ``invalid_response``  an answer that could not be parsed or did not pass validation.
#: - ``model``             any other error from a model call.
#: - ``tool``              any other error from a wrapped tool call.
#: - ``application``       anything else.
ERROR_KINDS = ("model", "tool", "permission", "infrastructure", "invalid_response", "resource_limit", "application")


class RunLimitExceeded(Exception):
    """Raised inside a run that has a limit, by the wrapped tool or model call that would pass it.

    ``limit`` is ``"max_tool_calls"`` or ``"max_duration_ms"``, ``value`` is the limit as it was set on the
    run, and ``run_id`` is the run's id. The call was not made.
    """

    def __init__(self, limit: str, value: float, run_id: str) -> None:
        super().__init__(
            f"The run reached its limit of {value} tool calls. The call was not made."
            if limit == "max_tool_calls"
            else f"The run passed its limit of {value} ms. The call was not made."
        )
        self.limit = limit
        self.value = value
        self.run_id = run_id


_RESOURCE_ERROR = re.compile(r"rate.?limit|quota|too.?many|RunLimitExceeded", re.I)
_PERMISSION_ERROR = re.compile(r"permission|unauthori[sz]ed|forbidden|authentication", re.I)
_INFRASTRUCTURE_ERROR = re.compile(
    r"time.?out|timed.?out|connect|network|unreach|socket|(?:^|[^a-z])dns|gaierror|unavailable|overloaded|server.?error",
    re.I,
)
# System error codes, as written: "ENOTFOUND" inside "FileNotFoundError" is not one.
_PERMISSION_CODE = re.compile(r"\b(EACCES|EPERM)\b")
_INFRASTRUCTURE_CODE = re.compile(r"\b(ECONN[A-Z]*|ENOTFOUND|EAI_AGAIN|EPIPE)\b")
_INVALID_RESPONSE_ERROR = re.compile(r"json|parse|syntax|validation|schema|decode|invalid.?response", re.I)
_INFRASTRUCTURE_TYPES = (ConnectionError, TimeoutError, socket.gaierror, socket.timeout, http.client.HTTPException)


def _error_facts(error: Any) -> Tuple[int, str, bool]:
    """The HTTP status, the names an error goes by (its classes, ``code`` and ``type``), and whether it is
    one of the standard library's connection errors. Never its message."""
    if error is None:
        return 0, "", False
    response = getattr(error, "response", None)
    status = 0
    for holder, name in (
        (error, "status_code"),
        (error, "status"),
        (error, "code"),
        (response, "status_code"),
        (response, "status"),
    ):
        value = getattr(holder, name, None)
        if isinstance(value, int) and not isinstance(value, bool) and 100 <= value <= 599:
            status = value
            break
    names = [c.__name__ for c in type(error).__mro__ if c not in (object, BaseException, Exception)]
    names += [v for v in (getattr(error, "code", None), getattr(error, "type", None)) if isinstance(v, str)]
    # urllib's HTTPError is a URLError; it has a status and is not a connection failure.
    network = isinstance(error, _INFRASTRUCTURE_TYPES) or (
        isinstance(error, urllib.error.URLError) and not isinstance(error, urllib.error.HTTPError)
    )
    return status, " ".join(names), network


def classify_error(error: Any, context: Optional[str] = None) -> str:
    """The kind of failure an error is, one of :data:`ERROR_KINDS`, for the ``errorKind`` of an event.

    Reads the error's HTTP status (``status_code``, ``status``, a numeric ``code``, or the same on its
    ``response``), the names of its classes, and a text ``code`` or ``type``; and the same of its
    ``__cause__``. It never reads the message.

    ``context`` says where the error came from and is the answer when nothing more specific is found:
    ``"model"`` for a model call, ``"tool"`` for a tool call. Without it that answer is ``"application"``.
    """
    try:
        status, label, network = _error_facts(error)
        cause_status, cause_label, cause_network = _error_facts(getattr(error, "__cause__", None))
        status = status or cause_status
        label = f"{label} {cause_label}"
        if status == 429 or _RESOURCE_ERROR.search(label):
            return "resource_limit"
        if status in (401, 403) or _PERMISSION_ERROR.search(label) or _PERMISSION_CODE.search(label):
            return "permission"
        if status >= 500 or network or cause_network or _INFRASTRUCTURE_ERROR.search(label):
            return "infrastructure"
        if _INFRASTRUCTURE_CODE.search(label):
            return "infrastructure"
        if _INVALID_RESPONSE_ERROR.search(label):
            return "invalid_response"
    except Exception:
        pass  # an error object that cannot be read says nothing more than where it came from
    return context if context in ("model", "tool") else "application"


def _error_type(error: Any) -> str:
    """What an event calls the error: the name of its class. Never the message."""
    name = type(error).__name__
    return name[:80] if re.fullmatch(r"[A-Za-z_][\w.]*", name) else "Exception"


@dataclass(frozen=True)
class RunInfo:
    """The run the current code is in. ``run_id`` is empty when the run could not be reported."""

    run_id: str
    name: str
    session_id: Optional[str] = None
    parent_run_id: Optional[str] = None


class _RunState:
    def __init__(
        self,
        run_id: str,
        name: str,
        session_id: Optional[str],
        parent: Optional[_RunState],
        max_tool_calls: Optional[int],
        max_duration_ms: Optional[float],
    ) -> None:
        self.run_id = run_id
        self.name = name
        self.session_id = session_id
        self.parent = parent
        self.max_tool_calls = max_tool_calls
        self.max_duration_ms = max_duration_ms
        self.started = time.monotonic()
        self.tool_calls = 0
        # Set by the first call that passed a limit. The run then ends as failed whatever its code does.
        self.limit: Optional[RunLimitExceeded] = None
        # The last failed tool or model call, so the run can say why it failed if that error ends it.
        self.failure: Optional[Tuple[Any, str]] = None

    @property
    def info(self) -> RunInfo:
        return RunInfo(self.run_id, self.name, self.session_id, self.parent.run_id if self.parent else None)


class _Scope:
    """Where the current code is: in which run and under which step."""

    def __init__(self, run: _RunState, span_id: str, outer: Optional[_Scope] = None, owner: Any = None) -> None:
        self.run = run
        self.span_id = span_id
        self.outer = outer
        self.owner = owner
        self.token: Optional[contextvars.Token[Optional[_Scope]]] = None


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex}"


def _elapsed_ms(since: float) -> int:
    return round((time.monotonic() - since) * 1000)


@dataclass(frozen=True)
class Execution:
    outcome: str  # not_started | in_progress | succeeded | failed | unknown
    receipt_id: Optional[str] = None
    result: Optional[Dict[str, Any]] = None
    error: Optional[str] = None


@dataclass(frozen=True)
class ActionState:
    id: str
    request_id: str
    decision: str  # ALLOW | DENY | REQUIRE_APPROVAL: what the policy decided
    reason_code: str
    status: str  # where the request is now; authorization, delivery and execution are separate facts
    status_reason: Optional[str]
    approval_id: Optional[str]
    policy_version: Optional[int]
    policy_version_id: Optional[str]
    expires_at: Optional[str]
    execution: Execution
    replayed: bool
    output: Any = None  # the tool's own response, present only on the execute call that ran it
    raw: Dict[str, Any] = field(default_factory=dict, repr=False, compare=False)

    @property
    def uncertain(self) -> bool:
        """True when the gateway does not know whether the tool ran the action (status UNKNOWN).

        This is not success and not failure. Do not send the action again under a new ``request_id``:
        it may run twice.
        """
        return self.status == "UNKNOWN" or self.execution.outcome == "unknown"

    @property
    def executed(self) -> bool:
        """True only when the gateway confirmed that the tool ran the action."""
        return self.status == "EXECUTED" and self.execution.outcome == "succeeded"

    def require_executed(self) -> ActionState:
        """Return this state when the action is confirmed executed; raise :class:`AccreditedError` otherwise.

        For callers who prefer an exception to checking ``status``. The error's ``category`` says why:
        ``policy_denial``, ``agent_suspension``, ``uncertain_outcome``, ``execution_failed`` or
        ``not_executed``; ``details`` carries the request's id, request_id, decision, status, reason_code
        and status_reason.
        """
        if self.executed:
            return self
        details = {
            "id": self.id,
            "request_id": self.request_id,
            "decision": self.decision,
            "status": self.status,
            "reason_code": self.reason_code,
            "status_reason": self.status_reason,
        }
        # EXECUTED without a confirmed outcome is not "has not run": the gateway says it ran.
        if self.uncertain or self.status == "EXECUTED":
            message, code = (
                "The tool did not confirm the outcome. The action may or may not have run. "
                "Do not send it again under a new request_id.",
                "OUTCOME_UNCERTAIN",
            )
        elif self.reason_code in _SUSPENDED or self.status_reason in _SUSPENDED:
            message, code = "The agent or its organization is suspended. The action did not run.", "AGENT_SUSPENDED"
        elif self.decision == "DENY" or self.status in _REFUSED:
            message, code = (
                f"The action was refused ({self.status}, {self.reason_code}). It did not run.",
                "POLICY_DENIED",
            )
        elif self.status == "FAILED":
            message, code = "The tool refused or failed the action.", "EXECUTION_FAILED"
        else:
            message, code = f"The action has not run. Its status is {self.status}.", "NOT_EXECUTED"
        raise AccreditedError(message, code, 0, None, details)

    @classmethod
    def from_wire(cls, data: Mapping[str, Any]) -> ActionState:
        found = data.get("execution")
        ex: Mapping[str, Any] = found if isinstance(found, Mapping) else {}
        return cls(
            id=data.get("id", ""),
            request_id=data.get("requestId", ""),
            decision=data.get("decision", ""),
            reason_code=data.get("reasonCode", ""),
            status=data.get("status", ""),
            status_reason=data.get("statusReason"),
            approval_id=data.get("approvalId"),
            policy_version=data.get("policyVersion"),
            policy_version_id=data.get("policyVersionId"),
            expires_at=data.get("expiresAt"),
            execution=Execution(
                outcome=ex.get("outcome", "not_started"),
                receipt_id=ex.get("receiptId"),
                result=ex.get("result"),
                error=ex.get("error"),
            ),
            replayed=bool(data.get("replayed", False)),
            output=data.get("output"),
            raw=dict(data),
        )


@dataclass(frozen=True)
class FlushResult:
    accepted: int
    duplicates: int
    dropped: int


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    # urllib would resend the Authorization header to wherever a redirect points. Never follow one.
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


# urllib's timeout applies to each socket operation, so an answer that trickles in could keep a call
# waiting for as long as the server liked. The classes below make it a deadline for the whole exchange:
# it is set when the connection object is made, and every later send and read gets only the time left.


def _time_left(deadline: float) -> float:
    left = deadline - time.monotonic()
    if left <= 0:
        raise socket.timeout("timed out")
    return left


class _DeadlineReader(io.RawIOBase):
    """The socket's reads, each allowed only the time left until the deadline."""

    def __init__(self, sock: socket.socket, raw: io.RawIOBase, deadline: float) -> None:
        super().__init__()
        self._sock = sock
        self._raw = raw
        self._deadline = deadline

    def readable(self) -> bool:
        return True

    def readinto(self, buffer: Any) -> Optional[int]:
        self._sock.settimeout(_time_left(self._deadline))
        return self._raw.readinto(buffer)

    def close(self) -> None:
        try:
            self._raw.close()
        finally:
            super().close()


class _Response(http.client.HTTPResponse):
    def __init__(self, sock: socket.socket, *args: Any, deadline: float, **kwargs: Any) -> None:
        super().__init__(sock, *args, **kwargs)
        self.fp = io.BufferedReader(_DeadlineReader(sock, self.fp.detach(), deadline))


def _arm(connection: http.client.HTTPConnection) -> float:
    # http.client makes one connection object per urllib request, with that request's timeout.
    deadline = time.monotonic() + float(connection.timeout or 0)

    def response(sock: socket.socket, *args: Any, **kwargs: Any) -> _Response:
        return _Response(sock, *args, deadline=deadline, **kwargs)

    connection.response_class = response  # type: ignore[assignment]
    return deadline


def _tighten(connection: http.client.HTTPConnection, deadline: float) -> None:
    if connection.sock is not None:
        connection.sock.settimeout(_time_left(deadline))


class _HTTPConnection(http.client.HTTPConnection):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._aa_deadline = _arm(self)

    def send(self, data: Any) -> None:
        _tighten(self, self._aa_deadline)
        super().send(data)


class _HTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._aa_deadline = _arm(self)

    def send(self, data: Any) -> None:
        _tighten(self, self._aa_deadline)
        super().send(data)


class _HTTPHandler(urllib.request.HTTPHandler):
    def http_open(self, req: urllib.request.Request) -> Any:
        return self.do_open(_HTTPConnection, req)


class _HTTPSHandler(urllib.request.HTTPSHandler):
    def https_open(self, req: urllib.request.Request) -> Any:
        # No context is passed: http.client then makes its default one, which verifies the certificate
        # and the host name, as urllib's own handler does.
        return self.do_open(_HTTPSConnection, req)


class _Flight:
    def __init__(self) -> None:
        self.done = threading.Event()
        self.result: Optional[FlushResult] = None
        self.error: Optional[BaseException] = None


class _InvalidResponse(Exception):
    pass


def is_uncertain(state: ActionState) -> bool:
    """True when the gateway does not know whether the tool ran the action. Same as ``state.uncertain``."""
    return state.uncertain


def is_executed(state: ActionState) -> bool:
    """True only when the gateway confirmed that the tool ran the action. Same as ``state.executed``."""
    return state.executed


def require_executed(state: ActionState) -> ActionState:
    """Return the state when the action is confirmed executed; raise otherwise. See the method."""
    return state.require_executed()


def _config(message: str) -> AccreditedError:
    return AccreditedError(message, "CONFIG", 0)


def _loopback(host: str) -> bool:
    name = host.lower().rstrip(".")
    if name == "localhost" or name.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(name).is_loopback
    except ValueError:
        return False


def _api_base(raw: str, allow_insecure_http: bool) -> str:
    """Check the address and return it with the API path. Fails closed: a doubtful address is refused."""
    text = raw.strip()
    # urlsplit drops a tab or a line break inside the address; the request itself would then fail every time.
    if re.search(r"[\x00-\x20\x7f]", text):
        raise _config("base_url must not contain a space or a control character.")
    try:
        parts = urlsplit(text)
        host = parts.hostname
        parts.port  # noqa: B018  raises ValueError for a port that is not a number
    except ValueError:
        raise _config("base_url is not a usable URL.") from None
    if parts.scheme not in ("http", "https") or not host:
        raise _config("base_url must start with http:// or https:// and name a host.")
    if parts.username is not None or parts.password is not None:
        raise _config("base_url must not contain a user name or password.")
    if parts.query or parts.fragment or "?" in text or "#" in text:
        raise _config("base_url must not contain a query or a fragment.")
    if parts.scheme == "http" and not allow_insecure_http and not _loopback(host):
        raise _config(
            "base_url uses http:// for a host that is not this machine, which would send the key unencrypted. "
            "Use https://, or set allow_insecure_http=True for a private network you trust."
        )
    # Accept the address with or without the API path, so a pasted endpoint does not become /api/v1/api/v1.
    return re.sub(r"/api/v1$", "", text.rstrip("/")) + "/api/v1"


def _retry_after(status: int, headers: Any) -> Optional[int]:
    """``Retry-After`` as milliseconds from now: a number of seconds or an HTTP date."""
    if status not in (429, 503) or headers is None:
        return None
    raw = (headers.get("Retry-After") or "").strip()
    if not raw:
        return None
    if re.fullmatch(r"\d+(\.\d+)?", raw):
        ms = float(raw) * 1000
    else:
        try:
            when = parsedate_to_datetime(raw)
        except (TypeError, ValueError):
            return None
        if when.tzinfo is None:
            when = when.replace(tzinfo=timezone.utc)
        ms = (when - datetime.now(timezone.utc)).total_seconds() * 1000
    return max(0, math.ceil(ms)) if math.isfinite(ms) else None


def _read_body(response: Any) -> Optional[bytes]:
    """The answer body, or None when it is over the limit. At most one byte past the limit is read."""
    declared = response.length
    if declared is None:
        # Chunked, or as long as the connection stays open: the size is known only by reading.
        raw: bytes = response.read(_MAX_BODY_BYTES + 1)
        return raw if len(raw) <= _MAX_BODY_BYTES else None
    if declared > _MAX_BODY_BYTES:
        return None
    # Without an amount, a body that ends before its declared length raises instead of reading as whole.
    whole: bytes = response.read()
    return whole


def _text(value: Any) -> bool:
    return isinstance(value, str)


def _text_or_none(value: Any) -> bool:
    return value is None or isinstance(value, str)


def _number_or_none(value: Any) -> bool:
    # bool is an int in Python, and json accepts NaN and Infinity.
    return value is None or (isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value))


def _well_formed(data: Mapping[str, Any], shape: Mapping[str, Callable[[Any], bool]]) -> bool:
    return all(check(data[name]) for name, check in shape.items() if name in data)


# The fields of an action answer that the SDK hands on as typed data. One that is absent is tolerated; one
# of the wrong type is not. Fields not listed here, and status values not known yet, pass through.
_EXECUTION_SHAPE: Dict[str, Callable[[Any], bool]] = {
    "outcome": _text,
    "receiptId": _text_or_none,
    "result": lambda v: v is None or isinstance(v, dict),
    "error": _text_or_none,
}
_STATE_SHAPE: Dict[str, Callable[[Any], bool]] = {
    "requestId": _text,
    "reasonCode": _text,
    "statusReason": _text_or_none,
    "approvalId": _text_or_none,
    "policyVersion": _number_or_none,
    "policyVersionId": _text_or_none,
    "expiresAt": _text_or_none,
    "replayed": lambda v: isinstance(v, bool),
    "execution": lambda v: isinstance(v, dict) and _well_formed(v, _EXECUTION_SHAPE),
}


def _action_path(id: Any, suffix: str = "") -> str:
    """The path of one request.

    ``.`` and ``..`` pass through ``quote`` unchanged and URL handling then resolves them, so
    ``/actions/..`` would be another endpoint. Such an id is refused before anything is sent.
    """
    segment = ""
    if isinstance(id, str) and id not in (".", ".."):
        try:
            segment = quote(id, safe="")
        except UnicodeError:
            pass  # text that cannot be encoded (half of a surrogate pair) is not an id
    if not segment:
        raise AccreditedError("The id is not usable. Pass the id that authorize returned.", "INVALID_ID", 0)
    return f"/actions/{segment}{suffix}"


def _count(value: Any) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else 0


def _whole(name: str, value: Any, least: int) -> int:
    # bool is an int in Python; True as a retry count is a mistake, not a 1.
    if isinstance(value, bool) or not isinstance(value, int) or value < least:
        raise AccreditedError(f"{name} must be a whole number of at least {least}.", "CONFIG", 0)
    return value


# The server's limits. A value over a limit would get the whole batch rejected, so it is cut here.
_TEXT_LIMITS = {
    "tool": 64,
    "action": 64,
    "resourceRef": 128,
    "summary": 160,
    "name": 80,
    "model": 80,
    "provider": 40,
    "errorType": 80,
}
# Whole numbers from the least to the most the server takes. A value outside is brought inside; one that
# is not a number is left out.
_NUMBER_LIMITS = {
    "durationMs": (0, 604_800_000),
    "inputTokens": (0, 1_000_000_000),
    "outputTokens": (0, 1_000_000_000),
    "cachedInputTokens": (0, 1_000_000_000),
    "attempt": (1, 1000),
}


def _scrub(event: Event) -> Event:
    out = dict(event)
    for name, limit in _TEXT_LIMITS.items():
        value = out.get(name)
        if isinstance(value, str) and len(value) > limit:
            out[name] = value[:limit]
    for name in _TRACE_FIELDS:
        if name in out and not (isinstance(out[name], str) and _TRACE_ID.fullmatch(out[name])):
            del out[name]
    for name, (least, most) in _NUMBER_LIMITS.items():
        if name not in out:
            continue
        value = out[name]
        if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
            out[name] = min(most, max(least, round(value)))
        else:
            del out[name]
    if "errorKind" in out and out["errorKind"] not in ERROR_KINDS:
        del out["errorKind"]
    params = out.get("params")
    if params is None:
        return out
    if not isinstance(params, Mapping):
        raise TypeError("params must be a mapping")
    out["params"] = {
        k: (v[:500] if isinstance(v, str) else v)
        for k, v in params.items()
        if not _SENSITIVE.search(str(k)) and len(str(k)) <= 64
    }
    return out


class _Run:
    """What :meth:`Client.run` returns without a function: a context manager, sync or async, and a decorator."""

    def __init__(self, client: Client, name: str, options: Dict[str, Any]) -> None:
        self._client = client
        self._name = name
        self._options = options

    def __enter__(self) -> RunInfo:
        scope = self._client._begin_run(self._name, self._options, self)
        return scope.run.info if scope else RunInfo("", self._name if isinstance(self._name, str) else "")

    def __exit__(self, exc_type: Any, exc: Optional[BaseException], traceback: Any) -> None:
        # Never suppresses: what the block raised goes on to the caller.
        self._client._end_run(self, exc)

    async def __aenter__(self) -> RunInfo:
        return self.__enter__()

    async def __aexit__(self, exc_type: Any, exc: Optional[BaseException], traceback: Any) -> None:
        self.__exit__(exc_type, exc, traceback)

    def __call__(self, fn: Callable[..., Any]) -> Any:
        if inspect.iscoroutinefunction(fn):

            @functools.wraps(fn)
            async def run_async(*args: Any, **kwargs: Any) -> Any:
                with _Run(self._client, self._name, self._options):
                    return await fn(*args, **kwargs)

            return run_async

        @functools.wraps(fn)
        def run(*args: Any, **kwargs: Any) -> Any:
            with _Run(self._client, self._name, self._options):
                return fn(*args, **kwargs)

        return run


class Client:
    """Create with :func:`init`. Safe to share between threads."""

    def __init__(
        self,
        *,
        base_url: Optional[str] = None,
        api_key: Optional[str] = None,
        timeout_ms: int = 10_000,
        max_retries: int = 3,
        redact: Optional[Callable[[Event], Optional[Event]]] = None,
        batch_max_size: int = 25,
        batch_max_queue: int = 1000,
        flush_interval_ms: int = 2000,
        on_error: Optional[Callable[[Exception], None]] = None,
        allow_insecure_http: bool = False,
        max_retry_after_ms: int = 10_000,
        trust_env: bool = False,
    ) -> None:
        # An argument that is given wins, even when it is empty: an empty value is a mistake, not a request
        # for the default.
        if base_url is None:
            base_url = os.environ.get("AA_BASE_URL") or DEFAULT_BASE_URL
        if api_key is None:
            api_key = os.environ.get("AA_API_KEY") or None
        if not base_url or not api_key:
            raise AccreditedError(
                "init needs base_url and api_key. Pass api_key, or set the AA_API_KEY environment variable "
                "to the key issued for this agent on the Developers page.",
                "CONFIG",
                0,
            )
        if not isinstance(base_url, str) or not isinstance(api_key, str):
            raise AccreditedError("base_url and api_key must be text.", "CONFIG", 0)
        if not isinstance(allow_insecure_http, bool):
            raise AccreditedError("allow_insecure_http must be True or False.", "CONFIG", 0)
        if not isinstance(trust_env, bool):
            raise AccreditedError("trust_env must be True or False.", "CONFIG", 0)
        base = _api_base(base_url, allow_insecure_http)
        # A key is sent as a header. Whitespace or a control character in it could add a second header.
        if not re.fullmatch(r"[\x21-\x7e]+", api_key):
            raise AccreditedError("api_key contains a space or a control character.", "CONFIG", 0)
        _whole("timeout_ms", timeout_ms, 1)
        _whole("max_retries", max_retries, 0)
        _whole("batch_max_size", batch_max_size, 1)
        _whole("batch_max_queue", batch_max_queue, 1)
        _whole("flush_interval_ms", flush_interval_ms, 0)
        _whole("max_retry_after_ms", max_retry_after_ms, 0)
        self._base = base
        self._max_retry_after_ms = max_retry_after_ms
        self._paused_until = 0.0  # monotonic; set when the server asked background flushes to wait
        self.__key = api_key
        self._timeout = timeout_ms / 1000
        self._timeout_ms = timeout_ms
        self._max_retries = max_retries
        self._redact = redact
        self._max_size = min(100, batch_max_size)
        self._max_queue = batch_max_queue
        self._interval = flush_interval_ms / 1000
        self._on_error = on_error
        handlers: List[urllib.request.BaseHandler] = [_NoRedirect(), _HTTPHandler(), _HTTPSHandler()]
        if not trust_env:
            # urllib would otherwise use a proxy named in http_proxy, https_proxy or all_proxy (or in the
            # system settings on macOS and Windows), and an http:// request would carry the key to it.
            handlers.append(urllib.request.ProxyHandler({}))
        self._opener = urllib.request.build_opener(*handlers)
        self._queue: List[Event] = []
        self._dropped = 0
        self._lock = threading.Lock()
        self._flight: Optional[_Flight] = None
        self._kicked = False  # a size-triggered background flush is starting or running
        self._timer: Optional[threading.Thread] = None
        self._stop = threading.Event()
        # The run the current code is in. One variable per client, so two clients do not share runs.
        self._scope: contextvars.ContextVar[Optional[_Scope]] = contextvars.ContextVar("aa_run", default=None)
        self._run_lock = threading.Lock()

    def __repr__(self) -> str:  # never shows the key
        return f"<accredited_agentic.Client {self._base}>"

    def __enter__(self) -> Client:
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    # ---- transport -------------------------------------------------------------------------------

    def _report(self, error: Exception) -> None:
        try:
            if self._on_error:
                self._on_error(error)
        except Exception:
            pass  # a failing error handler must not break the agent

    def _clean(self, text: Any) -> str:
        # Whatever text ends up in an error, the key is not in it.
        return str(text).replace(self.__key, "[key]")[:500]

    def _attempt(self, method: str, path: str, data: Optional[bytes]) -> Dict[str, Any]:
        """One attempt. Returns the API's JSON object or raises an AccreditedError."""
        request = urllib.request.Request(
            self._base + path,
            data=data,
            method=method,
            headers={
                "Authorization": f"Bearer {self.__key}",
                "Content-Type": "application/json",
                "User-Agent": f"accredited-agentic-sdk-python/{VERSION}",
            },
        )
        try:
            with self._opener.open(request, timeout=self._timeout) as response:
                status = response.status
                raw = _read_body(response)
        except urllib.error.HTTPError as e:
            if 300 <= e.code < 400:
                # The opener refuses to follow it: a redirect would carry the key to wherever it points.
                raise AccreditedError(
                    "The server answered with a redirect, which is not followed. Check base_url.",
                    "REDIRECT",
                    e.code,
                ) from None
            try:
                payload = self._json(_read_body(e.fp) or b"")
            except (OSError, http.client.HTTPException):
                payload = {}  # the status line arrived; a cut-off error body changes nothing
            found = payload.get("error")
            err: Dict[str, Any] = found if isinstance(found, dict) else {}
            message, code, correlation = err.get("message"), err.get("code"), err.get("correlationId")
            raise AccreditedError(
                self._clean(message) if isinstance(message, str) and message else f"HTTP {e.code}",
                code if isinstance(code, str) and code else "HTTP_ERROR",
                e.code,
                correlation if isinstance(correlation, str) else None,
                err.get("details"),
                _retry_after(e.code, e.headers),
            ) from None
        except (OSError, http.client.HTTPException) as e:
            reason = getattr(e, "reason", e)
            if isinstance(e, (socket.timeout, TimeoutError)) or isinstance(reason, (socket.timeout, TimeoutError)):
                raise AccreditedError(f"No answer within {self._timeout_ms} ms.", "TIMEOUT", 0) from None
            raise AccreditedError(self._clean(reason) or type(e).__name__, "NETWORK", 0) from None
        if raw is None:
            # Not an answer of this API. Nothing of it is parsed.
            raise AccreditedError(
                f"The server answered {status} with a body over {_MAX_BODY_BYTES} bytes, which is not read.",
                "INVALID_RESPONSE",
                status,
            )
        try:
            return self._json(raw, strict=True)
        except _InvalidResponse:
            # A success that is not the API's JSON (a proxy page, a cut-off body) is not an answer.
            raise AccreditedError(
                f"The server answered {status} without a readable JSON body.", "INVALID_RESPONSE", status
            ) from None

    def _call(self, method: str, path: str, body: Any = None) -> Dict[str, Any]:
        # Bounded: at most max_retries + 1 attempts, each with the same body, so the same idempotency key.
        # Only a connection failure, a timeout, a rate limit, a server-side failure or an unreadable answer
        # is repeated. Any other answer will not change.
        data = None if body is None else json.dumps(body).encode("utf-8")
        asked = 0
        attempt = 0
        while True:
            if attempt > 0:
                backoff = min(4000, 200 * 2 ** (attempt - 1)) + random.randrange(100)
                time.sleep(max(backoff, asked) / 1000)
            try:
                return self._attempt(method, path, data)
            except AccreditedError as err:
                if not err.retryable or attempt >= self._max_retries:
                    raise
                # The server said when to come back. Longer than the caller is willing to wait: say so now.
                if err.retry_after_ms is not None and err.retry_after_ms > self._max_retry_after_ms:
                    raise
                asked = err.retry_after_ms or 0
            attempt += 1

    def _action(self, method: str, path: str, body: Any = None) -> ActionState:
        # Fail closed: an answer with no decision in it must never reach code that branches on
        # ``decision != "DENY"``.
        data = self._call(method, path, body)
        status = data.get("status")
        decision = data.get("decision")
        if not isinstance(decision, str) or decision not in _DECISIONS or not isinstance(status, str) or not status:
            raise AccreditedError("The server answer carries no decision.", "INVALID_RESPONSE", 200)
        # The rest of what the caller acts on: the id that execute and get_status are called with, the
        # types of the documented fields, and a refusal that does not also say the action is going ahead.
        id = data.get("id")
        execution = data.get("execution")
        outcome = execution.get("outcome") if isinstance(execution, dict) else None
        contradicts = decision == "DENY" and (status in _GOING_AHEAD or outcome in _UNDER_WAY)
        if not isinstance(id, str) or not id or not _well_formed(data, _STATE_SHAPE) or contradicts:
            raise AccreditedError("The server answer is not a well-formed request state.", "INVALID_RESPONSE", 200)
        return ActionState.from_wire(data)

    @staticmethod
    def _json(raw: bytes, strict: bool = False) -> Dict[str, Any]:
        try:
            value = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            value = None
        if isinstance(value, dict):
            return value
        if strict:
            raise _InvalidResponse()
        return {}

    # ---- enforced path ---------------------------------------------------------------------------

    def authorize(
        self,
        *,
        tool: str,
        action: str,
        request_id: Optional[str] = None,
        resource_id: Optional[str] = None,
        recipient: Optional[str] = None,
        amount_minor: Optional[int] = None,
        currency: Optional[str] = None,
        reason: Optional[str] = None,
        params: Optional[Mapping[str, ParamValue]] = None,
    ) -> ActionState:
        """Ask whether an action may run. Never raises for DENY or REQUIRE_APPROVAL: those are answers.

        ``request_id`` is your idempotency key. One is generated if omitted; pass your own to make a retry
        after a crash safe. ``amount_minor`` is whole minor units (cents) and goes with ``currency``.
        """
        # The key is fixed before the first attempt so that every retry is the same request.
        body: Dict[str, Any] = {
            "tool": tool,
            "action": action,
            "requestId": request_id or f"sdk-{uuid.uuid4()}",
        }
        optional = {
            "resourceId": resource_id,
            "recipient": recipient,
            "amountMinor": amount_minor,
            "currency": currency,
            "reason": reason,
            "params": dict(params) if params is not None else None,
        }
        body.update({k: v for k, v in optional.items() if v is not None})
        return self._action("POST", "/actions/authorize", body)

    def get_status(self, id: str) -> ActionState:
        """The current state of a request, by the ``id`` that authorize returned."""
        return self._action("GET", _action_path(id))

    def execute(self, id: str) -> ActionState:
        """Run an authorized action through the gateway. Safe to call again: it cannot run it twice."""
        return self._action("POST", _action_path(id, "/execute"), {})

    def wait_for_outcome(self, id: str, *, timeout_ms: int = 60_000, poll_ms: int = 1000) -> ActionState:
        """Poll until the request leaves PENDING_APPROVAL, QUEUED and DISPATCHING, or the timeout passes.

        At the timeout the unsettled state is returned as it is; no outcome is invented.
        """
        deadline = time.monotonic() + timeout_ms / 1000
        while True:
            state = self.get_status(id)
            if state.status not in _UNSETTLED or time.monotonic() >= deadline:
                return state
            time.sleep(poll_ms / 1000)

    # ---- monitoring ------------------------------------------------------------------------------

    def observe(self, event: Optional[Mapping[str, Any]] = None, **fields: Any) -> bool:
        """Queue an observed event (monitoring only). Returns False if it was dropped. Never raises.

        Pass a dict in wire form (``{"type": "action.attempted", "resourceRef": ...}``) or keyword
        arguments (``type="action.attempted", resource_ref=...``). ``event_id`` is your own id for the
        event (8 to 128 letters, digits, ``.``, ``_``, ``:`` or ``-``); one is generated if omitted. The
        server counts a second event with the same id as a duplicate, so reporting it again after a crash
        is safe.
        """
        e: Optional[Event]
        try:
            e = {**(event or {}), **{_EVENT_KEYS.get(k, k): v for k, v in fields.items()}}
            e = {k: v for k, v in e.items() if v is not None}
        except Exception:
            self._report(AccreditedError("observe needs a mapping or keyword arguments.", "INVALID_EVENT", 0))
            return False
        try:
            if self._redact:
                e = self._redact(e)
        except Exception as err:
            # A broken redaction hook must not leak the unredacted event.
            self._report(err)
            return False
        if not e:
            return False
        try:
            queued = _scrub(e)
            queued.setdefault(
                "occurredAt", datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            )
            given = queued.get("eventId")
            if given is None:
                queued["eventId"] = f"sdk-{uuid.uuid4()}"
            elif not isinstance(given, str) or not _EVENT_ID.fullmatch(given):
                # An id the server would refuse would get the whole batch refused with it.
                raise ValueError("eventId")
            # One event that cannot be sent would otherwise fail every batch it is in.
            json.dumps(queued)
        except Exception:
            self._report(
                AccreditedError(
                    "The event was not queued: it is not a mapping of JSON values, or its event id is not "
                    '8 to 128 letters, digits, ".", "_", ":" or "-".',
                    "INVALID_EVENT",
                    0,
                )
            )
            return False
        full = False
        with self._lock:
            if len(self._queue) >= self._max_queue:
                self._queue.pop(0)
                self._dropped += 1
                full = True
            self._queue.append(queued)
            # At most one size-triggered flush at a time; a flush in flight drains the queue itself.
            # None while the server has asked for a pause: the timer or an explicit flush sends them later.
            ready = (
                len(self._queue) >= self._max_size
                and self._flight is None
                and not self._kicked
                and time.monotonic() >= self._paused_until
            )
            if ready:
                self._kicked = True
            start_timer = self._timer is None and self._interval > 0
            if start_timer:
                self._stop.clear()
                self._timer = threading.Thread(target=self._tick, name="aa-sdk-flush", daemon=True)
        if full:
            self._report(AccreditedError("Event queue is full. The oldest event was dropped.", "QUEUE_FULL", 0))
        if start_timer and self._timer:
            self._timer.start()
        if ready:
            threading.Thread(target=self._kick, name="aa-sdk-flush-now", daemon=True).start()
        return True

    def wrap(
        self,
        tool: str,
        action: str,
        fn: Optional[Callable[..., Any]] = None,
        *,
        describe: Optional[Callable[..., Optional[Mapping[str, Any]]]] = None,
        attempts: bool = False,
    ) -> Any:
        """Wrap a function the agent calls as a tool, so every call is reported without further code.

        One ``action.completed`` event when it returns and one ``action.failed`` when it raises. The wrapped
        function takes the same arguments, returns the same value and raises the same error; ``async``
        functions stay ``async``. Monitoring only: it reports the call and cannot stop it. Use it directly
        (``refund = aa.wrap("billing", "invoice.refund", refund)``) or as a decorator
        (``@aa.wrap("billing", "invoice.refund")``).

        ``describe`` receives the call's arguments and returns what the event should say, with the keys of
        :meth:`observe` (``amount_minor``, ``currency``, ``resource_ref``, ``summary``, ``params``). Without
        it only the tool and action names are reported; arguments are never sent on their own. If it
        raises, the call still runs and is reported without details. ``attempts=True`` also reports
        ``action.attempted`` before the call.

        Every outcome carries ``durationMs``, and a failure ``errorKind`` and ``errorType`` (the name of the
        error's class, never its message). Inside :meth:`run` the events also carry the run's ids, and a
        run that has passed a limit raises :class:`RunLimitExceeded` here instead of calling the function.
        """
        if fn is None:
            return lambda f: self.wrap(tool, action, f, describe=describe, attempts=attempts)

        def details(args: Any, kwargs: Any) -> Dict[str, Any]:
            if describe is None:
                return {}
            try:
                found = dict(describe(*args, **kwargs) or {})
            except Exception as err:
                self._report(err)
                return {}
            return {_EVENT_KEYS.get(k, k): v for k, v in found.items() if k not in ("type", "tool", "action")}

        def begin(args: Any, kwargs: Any) -> Tuple[Optional[_Scope], Dict[str, Any], Dict[str, Any], float]:
            outer = self._scope.get()
            # The one thing here that is meant to stop the call: a limit of the run it is in.
            limit = self._passed(outer, "tool")
            if limit is not None:
                raise limit
            extra = details(args, kwargs)
            trace: Dict[str, Any] = self._safely(lambda: self._trace(outer), {})
            if attempts:
                tell("action.attempted", extra, trace)
            return outer, extra, trace, time.monotonic()

        def tell(kind: str, extra: Dict[str, Any], more: Dict[str, Any]) -> None:
            self._safely(lambda: self.observe({**extra, **more, "type": kind, "tool": tool, "action": action}), None)

        def enter(outer: Optional[_Scope], trace: Dict[str, Any]) -> Optional[contextvars.Token[Optional[_Scope]]]:
            # Calls made by the function are steps under this one.
            if outer is None or "spanId" not in trace:
                return None
            return self._scope.set(_Scope(outer.run, trace["spanId"], outer))

        def failed(
            outer: Optional[_Scope], extra: Dict[str, Any], trace: Dict[str, Any], since: float, err: Any
        ) -> None:
            def report() -> None:
                kind = classify_error(err, "tool")
                self._note(outer, err, kind)
                outcome = {"durationMs": _elapsed_ms(since), "errorKind": kind, "errorType": _error_type(err)}
                tell("action.failed", extra, {**trace, **outcome})

            self._safely(report, None)

        if inspect.iscoroutinefunction(fn):

            @functools.wraps(fn)
            async def reported_async(*args: Any, **kwargs: Any) -> Any:
                outer, extra, trace, since = begin(args, kwargs)
                token = enter(outer, trace)
                try:
                    result = await fn(*args, **kwargs)
                except BaseException as err:
                    failed(outer, extra, trace, since, err)
                    raise
                finally:
                    self._leave(token, outer)
                tell("action.completed", extra, {**trace, "durationMs": _elapsed_ms(since)})
                return result

            return reported_async

        @functools.wraps(fn)
        def reported(*args: Any, **kwargs: Any) -> Any:
            outer, extra, trace, since = begin(args, kwargs)
            token = enter(outer, trace)
            try:
                result = fn(*args, **kwargs)
            except BaseException as err:
                failed(outer, extra, trace, since, err)
                raise
            finally:
                self._leave(token, outer)
            tell("action.completed", extra, {**trace, "durationMs": _elapsed_ms(since)})
            return result

        return reported

    # ---- runs and model calls --------------------------------------------------------------------

    def _safely(self, fn: Callable[[], Any], fallback: Any) -> Any:
        # Nothing in the reporting may reach the agent: a failure goes to on_error and the call goes on.
        try:
            return fn()
        except Exception as err:
            self._report(err)
            return fallback

    def _trace(self, scope: Optional[_Scope]) -> Dict[str, Any]:
        """The ids an event of a new step under ``scope`` carries. Nothing outside a run."""
        if scope is None:
            return {}
        return {
            "runId": scope.run.run_id,
            "spanId": _new_id("spn"),
            "parentSpanId": scope.span_id,
            "sessionId": scope.run.session_id,
        }

    def _leave(self, token: Optional[contextvars.Token[Optional[_Scope]]], outer: Optional[_Scope]) -> None:
        if token is None:
            return
        try:
            self._scope.reset(token)
        except ValueError:
            # Left in another context than it was entered in (a generator finished elsewhere).
            self._scope.set(outer)

    def _note(self, scope: Optional[_Scope], error: Any, kind: str) -> None:
        """Remember the failure on every run it happened in."""
        run = scope.run if scope else None
        while run is not None:
            run.failure = (error, kind)
            run = run.parent

    def _passed(self, scope: Optional[_Scope], kind: str) -> Optional[RunLimitExceeded]:
        """The limit a run the call is in has passed, if any. Otherwise counts the call."""
        if scope is None:
            return None
        with self._run_lock:
            run: Optional[_RunState] = scope.run
            while run is not None:
                if run.limit is None:
                    if (
                        run.max_duration_ms is not None
                        and (time.monotonic() - run.started) * 1000 > run.max_duration_ms
                    ):
                        run.limit = RunLimitExceeded("max_duration_ms", run.max_duration_ms, run.run_id)
                    elif kind == "tool" and run.max_tool_calls is not None and run.tool_calls >= run.max_tool_calls:
                        run.limit = RunLimitExceeded("max_tool_calls", run.max_tool_calls, run.run_id)
                if run.limit is not None:
                    return run.limit
                run = run.parent
            if kind == "tool":
                run = scope.run
                while run is not None:
                    run.tool_calls += 1
                    run = run.parent
        return None

    def _limit(self, name: str, value: Any, whole: bool) -> Any:
        """A limit that is usable, or None. A bad one is reported and not applied: ``run`` does not raise for it."""
        if value is None:
            return None
        usable = isinstance(value, int) if whole else isinstance(value, (int, float)) and math.isfinite(value)
        if usable and not isinstance(value, bool) and value >= 0:
            return value
        kind = "whole number" if whole else "number"
        self._report(_config(f"{name} must be a {kind} that is not negative. The limit is not applied."))
        return None

    def _run_fields(self, scope: _Scope) -> Dict[str, Any]:
        return {
            "runId": scope.run.run_id,
            "name": scope.run.name or None,
            "spanId": scope.span_id,
            "parentSpanId": scope.outer.span_id if scope.outer else None,
            "parentRunId": scope.outer.run.run_id if scope.outer else None,
            "sessionId": scope.run.session_id,
        }

    def _begin_run(self, name: Any, options: Mapping[str, Any], owner: Any) -> Optional[_Scope]:
        def begin() -> _Scope:
            outer = self._scope.get()
            session_id = outer.run.session_id if outer else None
            given = options.get("session_id")
            if given is not None:
                if isinstance(given, str) and _TRACE_ID.fullmatch(given):
                    session_id = given
                else:
                    self._report(
                        _config('session_id must be 8 to 64 letters, digits, ".", "_", ":" or "-". It is not sent.')
                    )
            run = _RunState(
                _new_id("run"),
                name[: _TEXT_LIMITS["name"]] if isinstance(name, str) else "",
                session_id,
                outer.run if outer else None,
                self._limit("max_tool_calls", options.get("max_tool_calls"), True),
                self._limit("max_duration_ms", options.get("max_duration_ms"), False),
            )
            scope = _Scope(run, _new_id("spn"), outer, owner)
            self.observe({"type": "run.started", **self._run_fields(scope)})
            scope.token = self._scope.set(scope)
            return scope

        found: Optional[_Scope] = self._safely(begin, None)
        return found

    def _end_run(self, owner: Any, error: Optional[BaseException]) -> None:
        scope = self._scope.get()
        # The run could not be started, so there is none to end.
        if scope is None or scope.owner is not owner:
            return
        self._leave(scope.token, scope.outer)

        def end() -> None:
            run = scope.run
            fields = {**self._run_fields(scope), "durationMs": _elapsed_ms(run.started)}
            if error is None and run.limit is None:
                self.observe({"type": "run.completed", **fields})
                return
            # A run that passed a limit failed for that reason, even when its code caught the error.
            cause: Any = run.limit if run.limit is not None else error
            kind = run.failure[1] if run.failure and run.failure[0] is cause else classify_error(cause)
            self._note(scope.outer, cause, kind)
            self.observe({"type": "run.failed", **fields, "errorKind": kind, "errorType": _error_type(cause)})

        self._safely(end, None)

    def run(
        self,
        name: str,
        fn: Optional[Callable[[], Any]] = None,
        *,
        session_id: Optional[str] = None,
        max_tool_calls: Optional[int] = None,
        max_duration_ms: Optional[float] = None,
    ) -> Any:
        """Report one execution ("run") of the agent: ``run.started``, then ``run.completed`` or ``run.failed``.

        Three ways to use it, all the same run:

        - ``aa.run("nightly-report", job)`` calls ``job()`` and returns what it returns (for an ``async``
          function, the coroutine to await).
        - ``with aa.run("nightly-report"):`` or ``async with aa.run("nightly-report"):`` around the code.
          ``as run`` gives a :class:`RunInfo`.
        - ``@aa.run("nightly-report")`` above a function: every call of it is a run.

        What the code returns or raises is passed through unchanged. Wrapped tool calls and model calls made
        inside carry the run's id (``contextvars``: it follows ``await`` and ``asyncio`` tasks, and
        ``asyncio.to_thread``; a thread you start yourself does not inherit it). A run started inside a run
        carries ``parentRunId``. ``session_id`` groups several runs: 8 to 64 letters, digits, ``.``, ``_``,
        ``:`` or ``-``.

        ``max_tool_calls`` and ``max_duration_ms`` are a local guard, not enforcement: they stop only calls
        that go through ``wrap``, ``wrap_model`` or an adapter of this client inside this run, by raising
        :class:`RunLimitExceeded` before the call. The time limit is checked when such a call starts;
        nothing is interrupted. A run that passed a limit ends as ``run.failed`` with ``errorKind``
        ``resource_limit`` even if the code caught that error.
        """
        options = {"session_id": session_id, "max_tool_calls": max_tool_calls, "max_duration_ms": max_duration_ms}
        scope = _Run(self, name, options)
        if fn is None:
            return scope
        return scope(fn)()

    def current_run(self) -> Optional[RunInfo]:
        """The run the calling code is in, if any."""
        scope = self._scope.get()
        return scope.run.info if scope else None

    def _record_model(self, call: Mapping[str, Any], scope: Optional[_Scope]) -> bool:
        error = call.get("error")
        event: Dict[str, Any] = {
            "type": "model.completed" if error is None else "model.failed",
            **self._trace(scope),
            **{_EVENT_KEYS.get(k, k): v for k, v in call.items() if k != "error"},
        }
        if error is not None:
            event["errorKind"] = classify_error(error, "model")
            event["errorType"] = _error_type(error)
            self._note(scope, error, event["errorKind"])
        return self.observe(event)

    def model_call(
        self,
        *,
        model: Optional[str] = None,
        provider: Optional[str] = None,
        input_tokens: Optional[int] = None,
        output_tokens: Optional[int] = None,
        cached_input_tokens: Optional[int] = None,
        duration_ms: Optional[float] = None,
        cost_micros: Optional[int] = None,
        name: Optional[str] = None,
        attempt: Optional[int] = None,
        error: Optional[BaseException] = None,
    ) -> bool:
        """Record one model call you made yourself: ``model.completed``, or ``model.failed`` when ``error`` is given.

        Only these arguments are sent: no prompt, no output, and of the error only its kind and the name of
        its class. Returns False if the event was dropped. Never raises.
        """
        call = {
            "model": model,
            "provider": provider,
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "cached_input_tokens": cached_input_tokens,
            "duration_ms": duration_ms,
            "cost_micros": cost_micros,
            "name": name,
            "attempt": attempt,
            "error": error,
        }
        queued: bool = self._safely(lambda: self._record_model(call, self._scope.get()), False)
        return queued

    def wrap_model(
        self,
        fn: Optional[Callable[..., Any]] = None,
        *,
        model: Union[str, Callable[..., Optional[str]], None] = None,
        provider: Optional[str] = None,
        usage: Optional[Callable[[Any], Optional[Mapping[str, Any]]]] = None,
    ) -> Any:
        """Wrap a function that calls a model, so every call is recorded with its duration.

        ``model.completed`` when it returns, ``model.failed`` when it raises. The wrapped function takes the
        same arguments, returns the same value and raises the same error; ``async`` functions stay
        ``async``. Use it directly (``complete = aa.wrap_model(complete, model="...")``) or as a decorator
        (``@aa.wrap_model(model="...")``).

        ``model`` is the model id, or a function that reads it from the call's arguments. ``usage`` receives
        what the call returned and returns the counts to report, any of ``input_tokens``, ``output_tokens``,
        ``cached_input_tokens``, ``cost_micros`` and ``model``. Without it no counts are reported; the
        result is never sent on its own. If it raises, the call is reported without counts.
        """
        if fn is None:
            return lambda f: self.wrap_model(f, model=model, provider=provider, usage=usage)

        def begin() -> Tuple[Optional[_Scope], float]:
            scope = self._scope.get()
            limit = self._passed(scope, "model")
            if limit is not None:
                raise limit
            return scope, time.monotonic()

        def record(scope: Optional[_Scope], since: float, args: Any, kwargs: Any, more: Mapping[str, Any]) -> None:
            def send() -> None:
                duration = _elapsed_ms(since)
                named = self._safely(lambda: model(*args, **kwargs) if callable(model) else model, None)
                call = {**more, "provider": provider, "duration_ms": duration}
                if named is not None:
                    call["model"] = named
                self._record_model(call, scope)

            self._safely(send, None)

        def completed(scope: Optional[_Scope], since: float, args: Any, kwargs: Any, result: Any) -> None:
            found = self._safely(lambda: dict(usage(result) or {}) if usage else {}, {})
            known = ("input_tokens", "output_tokens", "cached_input_tokens", "cost_micros", "model")
            wire = {v: k for k, v in _EVENT_KEYS.items()}
            counts = {wire.get(k, k): v for k, v in found.items()}
            record(scope, since, args, kwargs, {k: v for k, v in counts.items() if k in known})

        if inspect.iscoroutinefunction(fn):

            @functools.wraps(fn)
            async def recorded_async(*args: Any, **kwargs: Any) -> Any:
                scope, since = begin()
                try:
                    result = await fn(*args, **kwargs)
                except BaseException as err:
                    record(scope, since, args, kwargs, {"error": err})
                    raise
                completed(scope, since, args, kwargs, result)
                return result

            return recorded_async

        @functools.wraps(fn)
        def recorded(*args: Any, **kwargs: Any) -> Any:
            scope, since = begin()
            try:
                result = fn(*args, **kwargs)
            except BaseException as err:
                record(scope, since, args, kwargs, {"error": err})
                raise
            completed(scope, since, args, kwargs, result)
            return result

        return recorded

    def _kick(self) -> None:
        try:
            if time.monotonic() >= self._paused_until:
                self._background_flush()
        finally:
            with self._lock:
                self._kicked = False

    def _tick(self) -> None:
        while not self._stop.wait(self._interval):
            # Background flushes wait out a pause the server asked for; an explicit flush() does not.
            if time.monotonic() >= self._paused_until:
                self._background_flush()

    def _background_flush(self) -> bool:
        try:
            self.flush()
            return True
        except Exception as err:
            self._report(err)
            return False

    def _flush_now(self) -> FlushResult:
        accepted = duplicates = 0
        while True:
            with self._lock:
                batch = self._queue[: self._max_size]
                del self._queue[: self._max_size]
            if not batch:
                break
            try:
                r = self._call("POST", "/events/batch", {"events": batch})
                took = r.get("accepted")
                # An answer that does not say how many events were taken is not a confirmation of delivery.
                if isinstance(took, bool) or not isinstance(took, int) or took < 0:
                    raise AccreditedError(
                        "The server answer does not say how many events it accepted.", "INVALID_RESPONSE", 200
                    )
            except AccreditedError as err:
                lost = 0
                with self._lock:
                    if err.retry_after_ms is not None:
                        self._paused_until = time.monotonic() + min(err.retry_after_ms, _MAX_PAUSE_MS) / 1000
                    # Keep the batch for the next flush unless the server said it will never accept it.
                    # Sending it again is safe: the server recognises the event ids.
                    if err.retryable:
                        kept = batch[: max(0, self._max_queue - len(self._queue))]
                        self._queue[:0] = kept
                        lost = len(batch) - len(kept)
                        self._dropped += lost
                    else:
                        self._dropped += len(batch)
                if lost:
                    self._report(
                        AccreditedError(f"Event queue is full. {lost} unsent event(s) were dropped.", "QUEUE_FULL", 0)
                    )
                raise
            accepted += took
            duplicates += _count(r.get("duplicates"))
            # Events the server refused are gone; they are reported, not counted as delivered.
            rejected = _count(r.get("rejected"))
            if rejected:
                with self._lock:
                    self._dropped += rejected
        with self._lock:
            result = FlushResult(accepted, duplicates, self._dropped)
            self._dropped = 0
        return result

    def flush(self) -> FlushResult:
        """Send queued events now. Returns what the server accepted. A flush already running is joined."""
        with self._lock:
            flight = self._flight
            mine = flight is None
            if mine:
                flight = self._flight = _Flight()
        assert flight is not None
        if mine:
            try:
                flight.result = self._flush_now()
            except BaseException as err:
                flight.error = err
            finally:
                with self._lock:
                    self._flight = None
                flight.done.set()
        else:
            flight.done.wait()
        if flight.error is not None:
            raise flight.error
        assert flight.result is not None
        return flight.result

    def close(self) -> None:
        """Flush and stop the background timer. Never raises; a failed flush goes to ``on_error``."""
        self._stop.set()
        with self._lock:
            self._timer = None
        # An event observed during the final flush may have missed it; one more pass picks it up.
        if self._background_flush() and self.queued:
            self._background_flush()

    @property
    def queued(self) -> int:
        with self._lock:
            return len(self._queue)


def init(
    *,
    base_url: Optional[str] = None,
    api_key: Optional[str] = None,
    timeout_ms: int = 10_000,
    max_retries: int = 3,
    redact: Optional[Callable[[Event], Optional[Event]]] = None,
    batch_max_size: int = 25,
    batch_max_queue: int = 1000,
    flush_interval_ms: int = 2000,
    on_error: Optional[Callable[[Exception], None]] = None,
    allow_insecure_http: bool = False,
    max_retry_after_ms: int = 10_000,
    trust_env: bool = False,
) -> Client:
    """Return a client. With no arguments it reads the key from AA_API_KEY and uses the hosted service.

    ``api_key`` defaults to the AA_API_KEY environment variable. ``base_url`` defaults to AA_BASE_URL and,
    failing that, to the hosted service (:data:`DEFAULT_BASE_URL`).
    ``base_url`` for the local stack is ``http://127.0.0.1:8791``. It must be ``https://`` unless the host is
    this machine (localhost, 127.x.x.x, ::1) or ``allow_insecure_http=True``, which sends the key
    unencrypted and is only for a private network you trust. ``timeout_ms`` is per attempt: once the
    connection is open it covers sending the request and reading the whole answer, not each read.
    ``trust_env=True`` lets urllib use a proxy named in the environment (``http_proxy``, ``https_proxy``,
    ``all_proxy``, or the system settings on macOS and Windows); by default no proxy is used, because an
    ``http://`` request through one would hand it the key.
    ``max_retries`` applies after a network error, 429 or 5xx; every retry sends the same idempotency key.
    ``max_retry_after_ms`` is the longest ``Retry-After`` (on a 429 or 503) the client waits out before the
    next attempt; if the server asks for longer the call fails at once with ``retry_after_ms`` on the error.
    ``redact`` may change or drop (return None) an event before it is queued; it runs before the built-in
    redaction. ``on_error`` is called when events are dropped or a background flush fails.
    """
    return Client(
        base_url=base_url,
        api_key=api_key,
        timeout_ms=timeout_ms,
        max_retries=max_retries,
        redact=redact,
        batch_max_size=batch_max_size,
        batch_max_queue=batch_max_queue,
        flush_interval_ms=flush_interval_ms,
        on_error=on_error,
        allow_insecure_http=allow_insecure_http,
        max_retry_after_ms=max_retry_after_ms,
        trust_env=trust_env,
    )
