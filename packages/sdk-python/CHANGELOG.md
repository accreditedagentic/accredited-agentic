# Changelog

All notable changes to the Accredited Agentic Python SDK. Versions follow semantic versioning; while the
version is below 1.0 a minor release may change behaviour, and this file says where.

## Unreleased

In the repository, not in a published package.

- `accredited_agentic.tools`: `lookup_tool_assessments`, `fetch_tool_assessment`, `fetch_tool_registry_keys`,
  `verify_tool_assessment` (offline check of a signed tool assessment, DSSE and in-toto),
  `evaluate_tool_policy` (a capability policy you write, evaluated in your code; nothing is enforced) and
  `risky_tool_combinations`. No key is used. Existing names are unchanged.

## 0.2.0

First distributable beta. Targets server API v1.

### Added

- `init()` works without arguments: `api_key` defaults to the `AA_API_KEY` environment variable and
  `base_url` to `AA_BASE_URL`, then to the hosted service (`DEFAULT_BASE_URL`). An argument that is passed
  still wins.
- `client.wrap(tool, action, fn=None, describe=..., attempts=False)`, usable as a decorator, reports every
  call of a function without further code; `async` functions stay `async`. Monitoring only.
- `AccreditedError.category`, `.retryable` and `.retry_after_ms`, and `ERROR_CATEGORIES`. Categories:
  `configuration`, `authentication`, `authorization`, `invalid_request`, `rate_limit`, `server`,
  `connection`, `timeout`, `invalid_response`, `policy_denial`, `agent_suspension`, `uncertain_outcome`,
  `execution_failed`, `not_executed`, `event_dropped`, `unknown`. Existing `code` and `status` values are
  unchanged except for redirects (below).
- `ActionState.executed`, `.uncertain` and `.require_executed()`, and the functions `is_executed`,
  `is_uncertain` and `require_executed`.
- `Retry-After` on a 429 or 503 is honoured, up to the new `max_retry_after_ms` option (default 10 s).
  Background event flushes pause for the time the server asked (at most a minute).
- `allow_insecure_http` option.
- `trust_env` option (default `False`), for networks that need the proxy named in the environment. See
  "Changed" below.
- `API_VERSION` export. Requests carry `User-Agent: accredited-agentic-sdk-python/<version>` instead of
  urllib's default, which named the Python version.
- `base_url` may end in `/api/v1`, as in the TypeScript SDK.
- `flush()` counts events the server rejected in `dropped`.
- `observe` accepts your own `event_id` (or `eventId` in a wire-form dict). Before, an `eventId` in the
  dict was replaced by a generated one. An id the server would refuse is not queued and is reported to
  `on_error` as `INVALID_EVENT`.
- Observed events are fitted to the server's limits before they are queued (`tool` and `action` 64
  characters, `resourceRef` 128, `summary` 160; a parameter whose name is over 64 characters is left out),
  as in the TypeScript SDK. Before, one over-long field made the server refuse the whole batch.
- **Runs.** `client.run(name, fn=None, *, session_id, max_tool_calls, max_duration_ms)` reports
  `run.started` and then `run.completed` or `run.failed`. It calls `fn` when given one, and without one is
  a context manager (`with` and `async with`) and a decorator; what the code returns or raises is passed
  through unchanged. The run follows the code through `contextvars`. A run inside a run carries
  `parentRunId`. `client.current_run()` returns a `RunInfo`.
- `wrap` events carry `durationMs`, and on failure `errorKind` and `errorType`. Inside a run they also carry
  `runId`, `spanId`, `parentSpanId` and `sessionId`. The number of events per call is unchanged.
- **Model calls.** `client.model_call(model=..., provider=..., input_tokens=..., output_tokens=...,
  cached_input_tokens=..., duration_ms=..., cost_micros=..., name=..., attempt=..., error=...)` records one
  `model.completed` or `model.failed`. `client.wrap_model(fn, model=..., provider=..., usage=...)`, also a
  decorator, does it for every call of a function.
- **Adapters**, without new dependencies: `accredited_agentic.integrations.anthropic.instrument(client, aa)`
  (`messages.create`), `accredited_agentic.integrations.openai.instrument(client, aa)`
  (`chat.completions.create`, `responses.create`), both for sync and async clients, and
  `accredited_agentic.integrations.langchain.callback_handler(aa)`, which imports `langchain_core` only when
  called. A streamed answer is handed on untouched and recorded without token counts.
- `classify_error(error, context=None)` and `ERROR_KINDS`: `resource_limit`, `permission`,
  `infrastructure`, `invalid_response`, `model`, `tool`, `application`. It never reads the message.
- **Run limits**, a local guard: with `max_tool_calls` or `max_duration_ms` on a run, the wrapped tool or
  model call past the limit raises the new `RunLimitExceeded` before the function is called, and the run
  ends as `run.failed` with `errorKind` `resource_limit`. It stops only calls that go through `wrap`,
  `wrap_model` or an adapter inside that run.
- `observe` accepts the new event types and the tracing fields in snake_case (`run_id`, `span_id`,
  `parent_span_id`, `parent_run_id`, `session_id`, `duration_ms`, `input_tokens`, `output_tokens`,
  `cached_input_tokens`, `error_kind`, `error_type`) next to `name`, `model`, `provider` and `attempt`. A
  tracing value the server would refuse is left out or fitted before the event is queued.

### Fixed

- **An action answer without a decision was returned as a state.** A 2xx JSON object with no `decision`
  or `status` (for example `{}`) produced an `ActionState` with `decision == ""`; code that checked
  `decision != "DENY"` would have gone ahead. It now raises `INVALID_RESPONSE`, as the TypeScript SDK
  already did. `decision` must be `ALLOW`, `DENY` or `REQUIRE_APPROVAL` and `status` must not be empty.

### Changed (may affect existing callers)

- **Plain `http://` is refused unless the host is this machine** (`localhost`, `*.localhost`, a loopback
  address). `init` raises `CONFIG`. Pass `allow_insecure_http=True` for a private network you trust.
- A redirect raises code `REDIRECT` with the 3xx status. Before, the code was `HTTP_ERROR`. It was never
  followed and still is not.
- A 2xx answer that is not a JSON object is retried within `max_retries`, with the same idempotency key,
  before `INVALID_RESPONSE` is raised. Before, it was raised on the first one. The two SDKs now agree.
- `base_url` with a user name, password, query or fragment is refused.
- A 2xx answer to an event batch that does not carry a whole-number `accepted` raises `INVALID_RESPONSE`
  and the batch is kept. Before, it was reported as accepted 0 and the batch was discarded.
- Error messages are cut to 500 characters and the API key is removed from them if it ever appears.
- **No proxy is taken from the environment.** Before, urllib used the proxy named in `http_proxy`,
  `https_proxy` or `all_proxy` (or in the system settings on macOS and Windows), and a request to an
  `http://` address carried the key to it. Pass `trust_env=True` to get the old behaviour.
- **`timeout_ms` is a deadline for the whole exchange** once the connection is open: sending the request
  and reading the status line, headers and body. Before, it applied to each socket read, so an answer
  arriving a few bytes at a time could hold a call for as long as the server liked. Such an answer now
  raises `TIMEOUT` at `timeout_ms` (an error status whose body does not arrive in time is raised with its
  status, code `HTTP_ERROR`). Connecting and the TLS handshake are each still limited to `timeout_ms`
  separately, and name resolution is not limited.
- An answer body over 2 MiB is not accepted and at most one byte past the limit is read. A 2xx becomes
  `INVALID_RESPONSE`; an error status keeps its status with code `HTTP_ERROR` and no details. Before, a body
  of any size was read into memory.
- `get_status`, `execute` and `wait_for_outcome` raise the new code `INVALID_ID` (category
  `invalid_request`, status 0) for an `id` that is not a `str`, is empty, or is `.` or `..`, and send
  nothing. Before, `.` and `..` were sent and resolved to another endpoint (`/api/v1/` and its siblings),
  and an id that was not a `str` raised `TypeError`.
- An action answer is also refused with `INVALID_RESPONSE` when its `id` is missing, empty or not text, when
  a documented field that is present has the wrong type (`requestId`, `reasonCode`, `statusReason`,
  `approvalId`, `policyVersion`, `policyVersionId`, `expiresAt`, `replayed`, `execution` and its `outcome`,
  `receiptId`, `result`, `error`), or when a `DENY` comes with a status of `AUTHORIZED`, `QUEUED`,
  `DISPATCHING` or `EXECUTED` or an execution outcome of `in_progress` or `succeeded`. Before, only
  `decision` and `status` were checked. Unknown fields and unknown values of `status`, `reasonCode` and
  `execution.outcome` are still passed through.
- A negative `accepted` in an event batch answer raises `INVALID_RESPONSE` and the batch is kept.

### Fixed in review

- While the server has asked for a pause, `observe` no longer starts a thread for every event.
- A `base_url` with a space, tab, line break or other control character inside it is refused with `CONFIG`.
  It was accepted, and every call then failed as a network error.
- `require_executed` raises `OUTCOME_UNCERTAIN` for a status of `EXECUTED` without a confirmed outcome. It
  said the action had not run.

### Packaging

- Version 0.2.0, Python version classifiers, `license = "LicenseRef-Proprietary"` with a `LICENSE` notice,
  wheel and source archive built with `python -m build`. The build needs setuptools 77 or later.
- The `Private :: Do Not Upload` classifier, kept as a publish gate before release, is removed.

## 0.1.0

Internal alpha. `init`, `authorize`, `get_status`, `execute`, `wait_for_outcome`, `observe`, `flush`,
`close`.
