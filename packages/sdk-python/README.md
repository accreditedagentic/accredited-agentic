# Accredited Agentic Python SDK

`accredited-agentic` 0.2.0 (beta), imported as `accredited_agentic`. Reports what an AI agent does to
Accredited Agentic and, on the enforced path, asks the gateway before an action runs and lets the gateway
run it.

- Standard library only. No dependencies.
- Python 3.9 or later. Typed (`py.typed`).
- Synchronous and thread-safe.
- Targets server API **v1** (`<base_url>/api/v1`). `API_VERSION` and `__version__` are exported.
- Mirrors the TypeScript SDK in `packages/sdk-typescript`.

The package is **not published to PyPI yet** (see [Publishing](#publishing)). Install it from the site.

## Install

```bash
python -m pip install accredited-agentic
```

The same version is also served by the site, with its checksum in
`https://accreditedagentic.com/sdk/SHA256SUMS.txt`:
`python -m pip install https://accreditedagentic.com/sdk/accredited_agentic-0.2.0-py3-none-any.whl`.
From a checkout of the repository,
`python -m build packages/sdk-python` builds the same wheel into `packages/sdk-python/dist`.

For work on the SDK itself: `pip install -e "packages/sdk-python[dev]"`.

## Shortest path

Set the agent's key in the environment, then wrap the functions the agent calls as tools:

```python
from accredited_agentic import init

aa = init()  # key from AA_API_KEY; the hosted service unless AA_BASE_URL says otherwise


@aa.wrap(
    "billing",
    "invoice.refund",
    describe=lambda invoice_id, cents: {"resource_ref": invoice_id, "amount_minor": cents, "currency": "USD"},
)
def refund_invoice(invoice_id, cents): ...


refund_invoice("inv_3001", 10_000)  # runs as before, and reports the call
aa.close()  # before the process exits
```

`wrap` reports one event per call (`action.completed`, or `action.failed` when the function raises) and
never changes what the function returns or raises; `async` functions stay `async`. It is monitoring only:
it reports the call and cannot stop it. Without `describe`, only the tool and action names are sent;
arguments are never sent on their own.

## For AI coding agents

If you are an AI agent asked to add Accredited Agentic to a codebase, do exactly this:

1. Install this package and `from accredited_agentic import init`.
2. Call `aa = init()` once at startup. Do not hard-code a key: it is read from `AA_API_KEY`. If the
   variable is missing, `init` raises `AccreditedError` with code `CONFIG`; tell the person to issue a key
   on the Developers page.
3. For each function the agent uses to act on the outside world (payments, email, database writes, API
   calls), decorate it with `@aa.wrap("<tool>", "<verb.noun>", describe=...)`. Use short, stable names
   such as `"billing"` and `"invoice.refund"`. In `describe`, return `amount_minor` (whole cents) with
   `currency` when money moves, and `resource_ref` for the record touched. Never return secrets, prompts
   or personal data.
4. Put each execution of the agent (one job, one request, one conversation turn) inside
   `with aa.run("<short-name>"):` (`async with` in async code, or `@aa.run("<short-name>")` above the
   function), so its tool and model calls are reported as one run.
5. If the agent calls a model, record it: `instrument(client, aa)` from
   `accredited_agentic.integrations.anthropic` or `.openai` for those clients,
   `callback_handler(aa)` from `accredited_agentic.integrations.langchain` for LangChain, or
   `@aa.wrap_model(model=..., provider=..., usage=...)` for any other. Never put a prompt or an answer
   into an event.
6. Call `aa.close()` on shutdown (or use `with init() as aa:`) so queued events are sent.
7. Do not claim the action was blocked or approved: `wrap`, `run` and `observe` only report. Enforcement is
   `authorize()` then `execute()`, and works only for tools connected to the gateway. `max_tool_calls` and
   `max_duration_ms` on a run stop only calls made through `wrap`, `wrap_model` or an adapter.
8. Check it worked: `aa.flush()` returns `FlushResult(accepted, duplicates, dropped)`; `accepted` should be
   at least 1, and the event appears under Activity in the dashboard.

The same guide, for both languages, is served at `/llms.txt` on the site.

## Two modes, and they are not equivalent

| | Observe only | Enforced (gateway) |
|---|---|---|
| Calls | `wrap()`, `run()`, `model_call()`, `wrap_model()`, `observe()`, `flush()`, `close()` | `authorize()`, `execute()`, `get_status()`, `wait_for_outcome()` |
| What it does | Reports what the agent says it did | Asks the gateway first; the gateway runs the tool |
| Can it stop an action? | **No.** The agent still holds its own tool credentials and can act without reporting | **Yes**, for actions that go through the gateway: the tool credential stays behind it |
| When the server cannot be reached | Events wait in memory and are sent later; the agent is not held up | The call raises. Nothing runs |
| Use it for | Monitoring, alerts, an activity record | Limits, approvals and suspension that the agent cannot skip |

An agent that only calls `observe()` is monitored, not controlled. Enforcement applies only to actions the
agent has no other way to perform than through `execute()`.

## Runs, model calls and adapters

A **run** is one execution of the agent: one job, one request, one conversation turn. Put the agent's code
inside `aa.run` and every wrapped tool call and model call made in it is reported as part of that run.

```python
from accredited_agentic import init

aa = init()


@aa.wrap("search", "query")
def search(q):
    return [f"result for {q}"]


@aa.wrap_model(
    model="my-model-1",
    provider="my-provider",
    usage=lambda result: {"input_tokens": result["usage"]["in"], "output_tokens": result["usage"]["out"]},
)
def complete(prompt):
    return {"text": f"answer to {prompt}", "usage": {"in": 12, "out": 5}}


with aa.run("answer-question", session_id="conversation-42", max_tool_calls=20, max_duration_ms=120_000):
    hits = search("refund policy")
    answer = complete("\n".join(hits))["text"]
aa.close()
```

That sends four events: `run.started`, `action.completed`, `model.completed`, `run.completed`.

### `run(name, fn=None, *, session_id=None, max_tool_calls=None, max_duration_ms=None)`

Three forms of the same thing:

```python
with aa.run("nightly-report") as run:  # or: async with aa.run("nightly-report") as run:
    print(run.run_id)

result = aa.run("nightly-report", job)  # calls job(); for an async function: await aa.run("name", job)


@aa.run("nightly-report")  # every call of the function is a run; async functions stay async
def job(): ...
```

What the code returns or raises is passed through unchanged; the context manager never suppresses an
exception. Reports `run.started`, then `run.completed` or `run.failed` with `durationMs` and, on failure,
`errorKind` and `errorType`. A run started inside a run carries `parentRunId`, and inherits `session_id`
unless it is given its own. `aa.current_run()` returns a `RunInfo(run_id, name, session_id, parent_run_id)`
for the code that calls it, or `None` outside a run.

The run follows the code through `contextvars`: across `await`, into `asyncio` tasks created inside it, and
into `asyncio.to_thread`. A `threading.Thread` or an executor job you start yourself does **not** inherit
it; calls made there are reported without the run's ids. Each client has its own runs.

**Run limits are a local guard, not enforcement.** With `max_tool_calls` set, the wrapped tool call after
that many raises `RunLimitExceeded` before the tool function is called. With `max_duration_ms` set, the
first wrapped tool call or model call that *starts* after the time is up raises it; nothing already running
is interrupted. Once a run has passed a limit, every further wrapped tool or model call in it raises, and
the run ends as `run.failed` with `errorKind` `resource_limit` even if the agent caught the error. Calls in
a run started inside count against the outer run as well. This stops **only** calls that go through `wrap`,
`wrap_model` or an adapter of the same client, inside that run. A tool the agent calls directly is not
stopped, and nothing is checked on the server. `RunLimitExceeded` has `limit` (`"max_tool_calls"` or
`"max_duration_ms"`), `value` and `run_id`. A limit or `session_id` that is not usable is reported to
`on_error` and not applied; `run` does not raise for it.

### `wrap` inside and outside a run

Every `action.completed` and `action.failed` from `wrap` carries `durationMs`, and a failure carries
`errorKind` and `errorType`. Inside a run the events also carry `runId`, a new `spanId`, `parentSpanId`
(the run, or the wrapped call that made this one) and the run's `sessionId`. The number of events per call
is as before.

### `model_call(*, model=None, provider=None, input_tokens=None, output_tokens=None, cached_input_tokens=None, duration_ms=None, cost_micros=None, name=None, attempt=None, error=None) -> bool`

Records one model call you made yourself: `model.completed`, or `model.failed` when `error` is given.
Returns `False` if the event was dropped; never raises.

```python
import time

started = time.monotonic()
try:
    res = call_my_model(prompt)
except Exception as error:
    aa.model_call(model="my-model-1", provider="my-provider", duration_ms=(time.monotonic() - started) * 1000, error=error)
    raise
aa.model_call(model="my-model-1", provider="my-provider", input_tokens=res.tokens_in, output_tokens=res.tokens_out,
              duration_ms=(time.monotonic() - started) * 1000)
```

### `wrap_model(fn=None, *, model=None, provider=None, usage=None)`

The same without the bookkeeping: returns a function with the arguments, return value and errors of `fn`
that records each call with its duration; an `async def` stays `async`. Without `fn` it is a decorator.
`model` is the model id or a function of the call's arguments. `usage` receives the result and returns a
dict with any of `input_tokens`, `output_tokens`, `cached_input_tokens`, `cost_micros`, `model`. Without
`usage` no counts are sent. If `usage` or `model` raises, the call is still recorded without that value and
the error goes to `on_error`.

### Provider adapters

Optional modules patch a provider client you already have. They add no dependency: neither imports the
provider's library, and they work by the shape of the object you pass in, for the sync and the async client.

```python
import anthropic
from accredited_agentic import init
from accredited_agentic.integrations.anthropic import instrument

aa = init()
client = instrument(anthropic.Anthropic(), aa)  # the same client, with messages.create recorded
```

```python
import openai
from accredited_agentic.integrations.openai import instrument

client = instrument(openai.AsyncOpenAI(), aa)  # chat.completions.create and responses.create
```

| | `integrations.anthropic` | `integrations.openai` |
|---|---|---|
| Patched | `client.messages.create` | `client.chat.completions.create` and `client.responses.create`, whichever exist |
| `model` | The `model=` keyword of the request | The `model=` keyword of the request |
| `inputTokens` | `usage.input_tokens` (Anthropic does not count cached tokens in it) | `usage.prompt_tokens` or `usage.input_tokens` (OpenAI counts cached tokens in it) |
| `outputTokens` | `usage.output_tokens` | `usage.completion_tokens` or `usage.output_tokens` |
| `cachedInputTokens` | `usage.cache_read_input_tokens` | `usage.prompt_tokens_details.cached_tokens` or `usage.input_tokens_details.cached_tokens` |
| `provider` | `"anthropic"`, or `instrument(client, aa, provider=...)` | `"openai"`, or `provider=...` |

What the adapters do **not** capture:

- **Streaming.** With `stream=True` the call returns a stream, which is handed on untouched and never read
  by the SDK. The event has the model and the duration, but **no token counts**, and the duration is the
  time until the stream was returned, not until it ended. Record the totals yourself with `model_call` when
  the stream is done if you need them.
- Anything but the methods in the table: `client.messages.stream()`, `client.beta`, batches, embeddings,
  images, audio, the Assistants and Realtime APIs. `with_raw_response` and `with_streaming_response` have
  not been checked.
- The cost. `cost_micros` is not derived from token counts.

`instrument` raises `TypeError` if the object has none of the methods. Instrumenting a client twice has no
further effect.

**What was tested:** the adapters run in this package's tests against fake clients with the shape of the
real ones (a resource object with a keyword-only `create`, sync and `async`, answers with attributes or
dicts). They have **not** been run against the `anthropic` or `openai` packages.

### LangChain

```python
from accredited_agentic.integrations.langchain import callback_handler

handler = callback_handler(aa)  # imports langchain_core here; ImportError with instructions if it is missing
chain.invoke(question, config={"callbacks": [handler]})
```

| LangChain callback | Event |
|---|---|
| `on_chain_start` / `on_chain_end` / `on_chain_error` of the top-level chain | `run.started` / `run.completed` / `run.failed`, named after the chain |
| the same for a chain inside it | none; its model and tool calls belong to the run |
| `on_llm_start` or `on_chat_model_start`, then `on_llm_end` / `on_llm_error` | `model.completed` / `model.failed` with `model` and `provider` (`ls_model_name`, `ls_provider`, or the `model` of the invocation parameters) and token counts from `usage_metadata` or `llm_output["token_usage"]` |
| `on_tool_start`, then `on_tool_end` / `on_tool_error` | `action.completed` / `action.failed` with `tool` set to the tool's name and `action` to `"invoke"` |

A top-level chain started inside `aa.run(...)` carries that run as `parentRunId` when the callback runs in
the caller's context. Not reported: retrievers, agent actions, streamed tokens. Never sent: prompts,
messages, chain inputs and outputs, tool inputs and outputs. **Run limits do not apply** to calls LangChain
makes: a callback cannot stop a call. A failure inside the handler goes to `on_error`, never to LangChain.

**What was tested:** the handler runs in this package's tests against a stand-in for
`langchain_core.callbacks` (an empty `BaseCallbackHandler`), driven with the callback arguments LangChain
documents. It has **not** been run against LangChain itself.

### `classify_error(error, context=None)`

Returns the `errorKind` the SDK would report for an exception, one of `ERROR_KINDS`. It reads the HTTP
status (`status_code`, `status`, a numeric `code`, or the same on `response`), the names of the exception's
classes, a text `code` or `type`, and the same of its `__cause__`. **It never reads the message.**

| `errorKind` | When |
|---|---|
| `resource_limit` | HTTP 429; a class or code that says rate limit or quota; `RunLimitExceeded` |
| `permission` | HTTP 401 or 403; an authentication or permission error, `PermissionError` |
| `infrastructure` | HTTP 5xx; `ConnectionError`, `TimeoutError`, `socket.gaierror`, `urllib.error.URLError`, `http.client.HTTPException`; a class that says connection or timeout |
| `invalid_response` | `json.JSONDecodeError`; a parse, schema or validation error |
| `model` | Anything else, when `context` is `"model"` (`model_call`, `wrap_model`, the adapters) |
| `tool` | Anything else, when `context` is `"tool"` (`wrap`) |
| `application` | Anything else |

The first row that applies wins, so a tool that fails with a 429 is `resource_limit`, not `tool`. A run
that ends with the error of one of its tool or model calls reports that call's kind. `errorType` is the
name of the exception's class.

### What is sent

Tracing never adds content. These are **all** the fields the SDK sets on its own:

| Event | Fields |
|---|---|
| every event | `eventId`, `type`, `occurredAt` |
| `run.started` | `runId`, `spanId`, `name` (the name you gave), and when they apply `parentRunId`, `parentSpanId`, `sessionId` |
| `run.completed`, `run.failed` | the same, plus `durationMs`; on failure `errorKind`, `errorType` |
| `action.attempted`, `action.completed`, `action.failed` (`wrap`, LangChain tools) | `tool`, `action`; `durationMs` on the outcome; on failure `errorKind`, `errorType`; in a run `runId`, `spanId`, `parentSpanId`, `sessionId`; and what **your** `describe` returns |
| `model.completed`, `model.failed` | `model`, `provider`, `durationMs`, and when known `inputTokens`, `outputTokens`, `cachedInputTokens`, `costMicros`, `name`, `attempt`; on failure `errorKind`, `errorType`; in a run `runId`, `spanId`, `parentSpanId`, `sessionId` |

Never sent, by any of the above: function arguments, return values, prompts, messages, model output, tool
input or output, exception messages, tracebacks. `errorType` is a class name. Arguments reach an event only
through a `describe` you write. Ids (`runId`, `spanId`) are random.

The same fields can be set on `observe` by hand, in snake_case (`run_id`, `duration_ms`, `input_tokens`,
`error_kind`, ...) or wire form. An id that is not 8 to 64 letters, digits, `.`, `_`, `:` or `-` is left
out; `name`, `model` and `errorType` are cut to 80 characters and `provider` to 40; `durationMs` and the
token counts are rounded and kept inside what the server takes.

### Telemetry never breaks the agent

A failure inside the reporting (a `describe`, `usage` or `redact` that raises, a full queue, the server
being away) goes to `on_error`. The wrapped function's own result or exception is passed through unchanged,
and nothing here waits for the network: events are queued and sent by a background thread, as for
`observe`. The one deliberate exception is `RunLimitExceeded`.

## Quick start

```python
import os
from accredited_agentic import init

aa = init(base_url="http://127.0.0.1:8791", api_key=os.environ["AA_API_KEY"])

# Enforced path: ask first, let the gateway run the tool.
state = aa.authorize(
    request_id="demo-refund-2084-1",  # your idempotency key
    tool="sandbox_billing",
    action="invoice.refund",
    resource_id="inv_2084",
    amount_minor=45000,
    currency="USD",
    reason="Duplicate invoice payment",
)
if state.status == "PENDING_APPROVAL":
    state = aa.wait_for_outcome(state.id)
if state.status == "AUTHORIZED":
    state = aa.execute(state.id)

if state.executed:
    print("done", state.execution.receipt_id)
elif state.uncertain:
    print("not confirmed: do not send it again under a new request_id")
else:
    print("did not run:", state.status, state.reason_code)

# Observe only: report what happened. This cannot prevent anything.
aa.observe(type="action.attempted", tool="crm", action="contact.read", resource_ref="c_19")
aa.close()
```

## Configuration

`init(...)` returns a `Client` (also usable as `with init(...) as aa:`). It raises `AccreditedError` with
code `CONFIG` if an option is unusable; nothing is sent in that case. All options are keyword arguments
and all are optional, so `init()` works when `AA_API_KEY` is set. An argument that is passed wins over the
environment, even when it is an empty string (which is an error, not a request for the default).

| Option | Default | Meaning |
|---|---|---|
| `base_url` | `AA_BASE_URL`, else `https://accreditedagentic.web.app` | The API address, with or without `/api/v1`. Left out, it is read from the `AA_BASE_URL` environment variable and, failing that, is the hosted service (exported as `DEFAULT_BASE_URL`). Local stack: `http://127.0.0.1:8791`. Must be `https://`. `http://` is accepted only for this machine (`localhost`, `*.localhost`, a loopback address). No user name, password, query or fragment |
| `api_key` | `AA_API_KEY` | The agent's API key. Left out, it is read from the `AA_API_KEY` environment variable; with no key from either place `init` raises `CONFIG`. Printable characters only, no spaces |
| `allow_insecure_http` | `False` | Accept `http://` to another host. The key then travels unencrypted. Only for a private network you trust, such as a container network in CI |
| `timeout_ms` | `10000` | Per attempt. From the moment the connection is open it is a deadline for sending the request and reading the whole answer, not a limit on each read. Connecting, and the TLS handshake, are each limited to the same value. Whole number, at least 1 |
| `max_retries` | `3` | Retries after a connection failure, timeout, 429, 5xx or unreadable answer. `0` turns retries off |
| `max_retry_after_ms` | `10000` | The longest `Retry-After` the SDK waits out. If the server asks for longer, the call fails at once |
| `trust_env` | `False` | Use the proxy that urllib finds in `http_proxy`, `https_proxy`, `all_proxy` and `no_proxy` (or in the system settings on macOS and Windows). By default no proxy is used. A request to an `http://` address that goes through a proxy is readable by it, key included |
| `redact` | none | `(event) -> event or None`. Change or drop an observed event before it is queued. Receives and returns the wire-form dict (`resourceRef`, `amountMinor`, ...). Runs before the built-in redaction |
| `batch_max_size` | `25` | Events per request, at most 100. Reaching it starts a flush |
| `batch_max_queue` | `1000` | Events held in memory. When full, the oldest is dropped and reported |
| `flush_interval_ms` | `2000` | Background flush interval. `0` turns the timer off |
| `on_error` | none | `(error) -> None`. Called when events are dropped or a background flush fails. It may raise; the SDK ignores that |

## API reference

### `authorize(*, tool, action, request_id=None, resource_id=None, recipient=None, amount_minor=None, currency=None, reason=None, params=None) -> ActionState`

Asks whether an action may run. `DENY` and `REQUIRE_APPROVAL` are answers, not errors: it does not raise
for them. `request_id` is your idempotency key; one is generated if left out. Pass your own so that a retry
after a crash is the same request. `amount_minor` is whole minor units (cents) and goes with `currency`
(ISO 4217 capitals).

### `get_status(id) -> ActionState`

The current state of a request, by the `id` that `authorize` returned. An `id` that is not a `str`, is
empty, or is `.` or `..` is refused with `INVALID_ID` before anything is sent; the same goes for `execute`
and `wait_for_outcome`. Any other id is sent as one encoded path segment.

### `execute(id) -> ActionState`

Runs an authorized action through the gateway. Calling it again cannot run the action twice; a repeat
returns the recorded state. `output` holds the tool's own answer on the call that ran it. **Check the
returned `status`**: `execute` returns for `EXECUTED`, `FAILED`, `UNKNOWN` and for a request that was
refused in the meantime.

### `wait_for_outcome(id, *, timeout_ms=60000, poll_ms=1000) -> ActionState`

Polls `get_status` until the request leaves `PENDING_APPROVAL`, `QUEUED` and `DISPATCHING`, or the time is
up. At the timeout it returns the unsettled state as it is; no outcome is invented.

### `ActionState`

A frozen dataclass. The server's answer is kept unchanged in `.raw`.

| Field | |
|---|---|
| `id`, `request_id` | The server's id and your idempotency key |
| `decision` | `ALLOW`, `DENY` or `REQUIRE_APPROVAL`: what the policy decided |
| `reason_code` | Why, for example `WITHIN_POLICY`, `LIMIT_EXCEEDED`, `HARD_LIMIT_EXCEEDED`, `AGENT_SUSPENDED` |
| `status` | Where the request is now: `DENIED`, `PENDING_APPROVAL`, `AUTHORIZED`, `QUEUED`, `DISPATCHING`, `EXECUTED`, `FAILED`, `UNKNOWN`, `CANCELLED`, `EXPIRED`, `APPROVAL_DENIED` |
| `status_reason` | Why it is in that status, or `None` |
| `execution.outcome` | `not_started`, `in_progress`, `succeeded`, `failed` or `unknown` |
| `execution.receipt_id`, `.result`, `.error` | What the tool reported |
| `approval_id`, `policy_version`, `policy_version_id`, `expires_at`, `replayed`, `output` | |
| `executed` | `True` only when the gateway confirmed the tool ran the action (`EXECUTED` and `succeeded`) |
| `uncertain` | `True` when the gateway does not know whether the tool ran it (`UNKNOWN`) |
| `require_executed()` | Returns the state when it is confirmed executed, otherwise raises an `AccreditedError` whose `category` says why |

A decision is not an execution. `decision == "ALLOW"` with `status == "AUTHORIZED"` means nothing has run
yet. `is_executed(state)`, `is_uncertain(state)` and `require_executed(state)` are the same checks as
functions.

**An uncertain outcome is not success and not failure.** The tool was called and did not confirm. Do not
send the action again under a new `request_id`: it may then run twice. Keep the `id`, check
`get_status(id)` later, or have a person look at it.

### `observe(event=None, **fields) -> bool`

Queues an event and returns at once. Pass keyword arguments in snake_case
(`type="action.attempted", resource_ref=...`) or a dict in wire form (`{"type": ..., "resourceRef": ...}`).
Returns `False` if the event was dropped by the `redact` hook or cannot be sent as JSON. It never raises
and never waits for the network. `True` means queued, **not delivered**: only `flush()` reports delivery.

Event fields: `type` (`action.attempted`, `action.completed`, `action.failed`, `run.started`,
`run.completed`, `run.failed`, `model.completed`, `model.failed` or `custom`), and optionally `tool`,
`action`, `resource_ref`, `summary`, `amount_minor`, `currency`, `params`, `occurred_at`, `cost_micros`, and
the tracing fields `run_id`, `span_id`, `parent_span_id`, `parent_run_id`, `session_id`, `name`,
`duration_ms`, `model`, `provider`, `input_tokens`, `output_tokens`, `cached_input_tokens`, `error_kind`,
`error_type`, `attempt`. `run`, `wrap`, `model_call` and `wrap_model` set the tracing fields for you: see
[Runs, model calls and adapters](#runs-model-calls-and-adapters).

`event_id` is optional: your own id for the event, 8 to 128 letters, digits, `.`, `_`, `:` or `-`. One is
generated if you leave it out. The server counts a second event with the same id as a duplicate, so an agent
that reports the same event again after a crash does not record it twice. An id outside that form is not
queued (`INVALID_EVENT`).

### `wrap(tool, action, fn=None, *, describe=None, attempts=False)`

Returns a function with the same arguments, return value and errors as `fn` that reports each call with
`observe`: `action.completed` when `fn` returns, `action.failed` when it raises. An `async def` function
stays `async` and is reported when it finishes. Monitoring only: it cannot stop the call. Without `fn` it
returns a decorator: `@aa.wrap("billing", "invoice.refund")`. Each outcome carries `durationMs`, and a
failure `errorKind` and `errorType` (never the exception's message). Inside `run` the events carry the run's
ids, and a run that has passed a limit makes the wrapped function raise `RunLimitExceeded` instead of
calling `fn`.

| Option | Default | |
|---|---|---|
| `describe` | none | Receives the call's arguments and returns a dict with any of `resource_ref`, `summary`, `amount_minor`, `currency`, `params`. Without it only `tool` and `action` are reported; arguments are never sent on their own. If it raises, the call still runs, is reported without details, and the error goes to `on_error` |
| `attempts` | `False` | Also report `action.attempted` before the call |

Events from `wrap` go through the same `redact` hook, built-in redaction, queue and `flush` as `observe`.

### `flush() -> FlushResult`

Sends what is queued and returns what the server confirmed: `accepted` new events, `duplicates` it already
had, and `dropped` events lost since the last successful flush (queue overflow, a batch the server refused
for good, or events the server rejected). It raises `AccreditedError` if a batch could not be delivered; see
[Retries and buffering](#retries-and-buffering) for what happens to that batch. A flush already running in
another thread is joined, not doubled.

### `close() -> None`

Flushes and stops the timer. It does not raise; a failed flush goes to `on_error`. `queued` is the number of
events still waiting.

## Errors

Every failure is an `AccreditedError`:

| Attribute | |
|---|---|
| `category` | The kind of failure (table below), one of `ERROR_CATEGORIES`. Stable; branch on this |
| `code` | The server's error code, or one of the SDK's own codes |
| `status` | The HTTP status, or `0` when the error did not come from an HTTP answer |
| `retryable` | `True` when sending the same request again, with the same `request_id`, may succeed |
| `retry_after_ms` | How long the server asked the client to wait, when it said so |
| `correlation_id` | The server's id for the request. Quote it when reporting a problem |
| `details` | Extra data from the server, or the request's state for `require_executed` |
| `message` | For people. Never contains the API key. Do not parse it |

| `category` | When | Codes | Retried by the SDK |
|---|---|---|---|
| `configuration` | An `init` option is unusable. Nothing was sent | `CONFIG` | no |
| `authentication` | Any HTTP 401: the key is missing, unknown, revoked or expired | `UNAUTHENTICATED` and any other 401 | no |
| `authorization` | Any HTTP 403: the key is valid but may not do this | `FORBIDDEN`, `SCOPE_VIOLATION`, ... | no |
| `invalid_request` | Other 4xx: the request was refused as sent. Also an unusable `id` given to `get_status`, `execute` or `wait_for_outcome`, which is not sent (`status` 0) | `VALIDATION_FAILED`, `NOT_FOUND`, `IDEMPOTENCY_CONFLICT`, `INVALID_STATE`, `PLAN_LIMIT`, `PAYLOAD_TOO_LARGE`, ..., `INVALID_ID` | no |
| `rate_limit` | HTTP 429 | `RATE_LIMITED` (retried), `QUOTA_EXCEEDED` (not retried) | see codes |
| `server` | HTTP 5xx | `INTERNAL`, `UPSTREAM_UNAVAILABLE`, `NOT_CONFIGURED` | yes |
| `connection` | The connection failed before an answer | `NETWORK` | yes |
| `timeout` | No complete answer within `timeout_ms` | `TIMEOUT` | yes |
| `invalid_response` | The answer is not this API's: an unreadable or oversized 2xx, no decision in it, a malformed request state, or a redirect | `INVALID_RESPONSE` (retried), `REDIRECT` (not retried) | see codes |
| `policy_denial` | `require_executed`: the policy or a reviewer refused the action | `POLICY_DENIED` | no |
| `agent_suspension` | `require_executed`: the agent or its organization is suspended | `AGENT_SUSPENDED` | no |
| `uncertain_outcome` | `require_executed`: the tool did not confirm | `OUTCOME_UNCERTAIN` | no |
| `execution_failed` | `require_executed`: the tool refused or failed the action | `EXECUTION_FAILED` | no |
| `not_executed` | `require_executed`: the request has not run (pending approval, authorized, in progress) | `NOT_EXECUTED` | no |
| `event_dropped` | Passed to `on_error`: an observed event was not kept | `QUEUE_FULL`, `INVALID_EVENT` | no |
| `unknown` | Anything else | | no |

Policy denial and suspension are **answers**, not transport errors: `authorize` returns
`decision == "DENY"` and a `reason_code` such as `HARD_LIMIT_EXCEEDED` or `AGENT_SUSPENDED`. They become
exceptions only if you call `require_executed`. A revoked key is different: it is a 401, `authentication`.

```python
from accredited_agentic import AccreditedError

try:
    state = aa.authorize(**request)
    if state.status == "AUTHORIZED":
        state = aa.execute(state.id)
    done = state.require_executed()
    print(done.execution.receipt_id)
except AccreditedError as e:
    if e.category in ("policy_denial", "agent_suspension"):
        ...  # refused; e.details["reason_code"] says why. Do not try another way.
    elif e.category == "uncertain_outcome":
        ...  # may have run. Keep e.details["id"] and check later; never resend under a new request_id.
    elif e.category == "authentication":
        ...  # fix the key
    elif e.retryable:
        ...  # the same request_id can be sent again later
    else:
        raise
```

## Retries and buffering

- **Bounded.** At most `max_retries + 1` attempts per call. The wait before retry *n* is
  `min(4 s, 200 ms × 2^(n-1))` plus up to 100 ms of jitter.
- **Same request every time.** The body is built once, so every attempt carries the same `requestId`
  (authorize) or the same `eventId`s (observe). The server treats a repeat as the same request.
- **What is retried:** connection failures, timeouts, 5xx, 429 `RATE_LIMITED`, and a 2xx whose body is not
  a JSON object. **What is not:** any other 4xx, `QUOTA_EXCEEDED`, a redirect, a configuration error.
- **`Retry-After`** on a 429 or 503 (seconds or an HTTP date) is honoured: the SDK waits at least that long,
  never less than its own backoff. If the server asks for more than `max_retry_after_ms`, the call fails at
  once and the error carries `retry_after_ms`.
- **Enforced calls fail closed.** If `authorize`, `execute` or `get_status` cannot get a readable answer
  with a valid `decision` and `status`, they raise. They never return a guessed or empty state. Treat any
  exception from them as "not allowed".
- **What is checked in an action answer.** `decision` is `ALLOW`, `DENY` or `REQUIRE_APPROVAL`; `status` and
  `id` are non-empty text; each other documented field, when present, has its documented type (`execution`
  an object, `policyVersion` a number or null, `replayed` a boolean, and so on); and a `DENY` does not come
  with a status of `AUTHORIZED`, `QUEUED`, `DISPATCHING` or `EXECUTED` or an execution outcome of
  `in_progress` or `succeeded`. Anything else raises `INVALID_RESPONSE`. Fields the SDK does not know stay
  in `ActionState.raw`, and values of `status`, `reason_code` and `execution.outcome` it does not know are
  passed through unchanged.
- **Observed events wait in memory.** A batch that fails for a retryable reason goes back to the front of
  the queue and is sent again by the next flush. A batch the server refuses for good (4xx, exhausted quota)
  is dropped and counted in `dropped`. An answer that does not say how many events were accepted (a whole
  number, not negative) is not taken as delivery: the batch is kept.
- **After a `Retry-After`, background flushes pause** for that long (at most one minute). An explicit
  `flush()` or `close()` is always sent.
- **Nothing is written to disk and there is no exit hook.** Events still queued when the process ends are
  lost. Call `close()` first, or use `with init(...) as aa:`.

## Security behaviour

- The key is sent only as the `Authorization` header to `base_url`. It is not put in errors, `repr()` or
  logs.
- Redirects are never followed (`REDIRECT`); a redirect would carry the key to another address.
- Plain `http://` is refused except to this machine, unless `allow_insecure_http=True`.
- No proxy is taken from the environment. urllib would otherwise send an `http://` request, key included,
  through whatever `http_proxy` or `all_proxy` names. Set `trust_env=True` if your network needs the proxy;
  an `https://` request is then tunnelled through it and stays encrypted, an `http://` one does not.
- An `id` of `.` or `..` (or empty, or not a `str`) is refused before a request is made (`INVALID_ID`). URL
  handling would resolve it to another endpoint.
- `timeout_ms` is a deadline for the whole exchange once the connection is open, so an answer that arrives
  a few bytes at a time ends in `TIMEOUT` (or, when the status line of an error already arrived, in that
  error without its body). Name resolution is not covered: the standard library gives no way to limit it.
  Against a host that stalls at every stage an attempt can take up to `timeout_ms` to connect (per address
  the name resolves to), `timeout_ms` again for the TLS handshake, and then fails.
- An answer body over 2 MiB (2 097 152 bytes) is not accepted, with or without a declared length, and at
  most one byte more than that is read: a 2xx becomes `INVALID_RESPONSE`, an error status keeps its status
  with code `HTTP_ERROR`.
- Requests carry `User-Agent: accredited-agentic-sdk-python/<version>`. Nothing about the machine, user or
  program is included.
- Built-in redaction removes top-level `params` whose **name** looks sensitive (`secret`, `token`,
  `password`, `authorization`, `api_key`, `credential`, `prompt`, `reasoning`, `cookie`). It does not
  inspect values: a secret written inside `summary` or inside a parameter value is sent as written. Use
  `redact` for that.
- Events are fitted to the server's limits: `tool` and `action` are cut to 64 characters, `resourceRef` to
  128, `summary` to 160, string parameters to 500; a parameter whose name is over 64 characters is left out.
- Runs, model calls, the provider adapters and the LangChain handler send names, ids, durations, token
  counts and the class of an exception, and nothing else: no arguments, prompts, outputs or exception
  messages. The full list is under [What is sent](#what-is-sent).

## Differences from the TypeScript SDK

- Calls are synchronous. Background flushes run on daemon threads; the client is thread-safe.
- The answer body is limited to 2 MiB however it is framed. The TypeScript SDK refuses a declared
  `Content-Length` over 2 MiB and limits other answers by time only.
- `trust_env` exists only here. The TypeScript SDK uses whatever `fetch` it is given; Node's own `fetch`
  uses no proxy unless the process is configured to.
- `observe` takes keyword arguments in snake_case or a dict in wire form; an event that is not a mapping of
  JSON values is refused with `INVALID_EVENT` sent to `on_error`.
- `run` is also a context manager and a decorator, and follows the code through `contextvars`; the
  TypeScript SDK takes a function and uses `AsyncLocalStorage`. A blocked call always raises here; there, a
  function not declared `async` throws synchronously.
- `usage` of `wrap_model` receives the result only; in TypeScript it also receives the call's arguments.
- `errorType` is the exception's class name; the TypeScript SDK prefers the error's `name`, then its `code`.
- The LangChain callback handler exists only here.
- The outcome helpers are also properties and a method on `ActionState`; `require_executed` puts snake_case
  keys in `details`.

## Compatibility

| SDK | Server API | Python |
|---|---|---|
| 0.2.x | v1 | 3.9 or later. The unit suite was run on 3.9, 3.11 and 3.14 for this release |

## Verify a model assessment report

The registry signs a report about one exact model revision. Check one offline, with a public key you
obtained earlier from `GET /api/v1/registry/keys`:

```python
from accredited_agentic import verify_assessment_report, verify_artifact_hash

result = verify_assessment_report(envelope, {"key-id": "base64-public-key"})
# ReportVerification(valid, reason, report_id, key_id, key_status, meaning)
verify_artifact_hash("/models/model.gguf", envelope["report"]["artifacts"]["files"][0]["sha256"])
```

A valid signature shows the registry issued the report and it is unchanged. It does not show that the
model is safe, and a report can be superseded or revoked after issue: check its current status with
`fetch_assessment_report(report_id)`.

## Check an MCP server's package before you connect it

The Tool Registry publishes static assessments of MCP server packages: what their published code is able
to do, with the file and line behind each finding. Look one up, check its signature offline, and apply a
policy you write:

```python
from accredited_agentic.tools import (
    evaluate_tool_policy,
    fetch_tool_assessment,
    lookup_tool_assessments,
    verify_tool_assessment,
)

found = lookup_tool_assessments(package="pypi:some-mcp-server")
assessment = fetch_tool_assessment(found[0]["id"]) if found else None
verified = (
    verify_tool_assessment(assessment["envelope"], {"key-id": "base64-public-key-you-stored"})
    if assessment and assessment.get("envelope")
    else None
)

decision = evaluate_tool_policy(
    assessment,
    {"deny": ["EXECUTE_COMMANDS"], "require_approval": ["DELETE_DATA"], "require_verified": True},
    verified=verified,
)
# decision.outcome: "allow" | "approval" | "deny", with decision.reasons
```

No key is needed and none is sent. The policy runs in your code and nothing is enforced for you: the
gateway does not read registry findings. A package with no assessment is refused by default, an `unknown`
result is never read as "no", and `allow` means the policy found no reason to refuse in a static assessment
of one file. It does not mean the tool is safe. See `docs/TOOL_ASSESSMENT_FORMAT.md`. This module ships in
the repository; the package is not on PyPI.

## Development

```bash
npm run test:sdk:py                                  # tests + coverage (creates packages/sdk-python/.venv)
npm run test:sdk:py -- --lint                        # also ruff and mypy --strict
npm run test:sdk:py -- --python /usr/bin/python3     # another interpreter, in its own venv
npm run test:sdk:py -- --dist                        # also build, check and install the wheel elsewhere
```

The tests run against a stub HTTP server on a loopback port. Nothing else needs to be running. Reports are
written to `reports/sdk/python/` (`junit.xml`, `coverage.xml`, `coverage.json`). pytest, ruff, mypy, build
and twine are development tools only; the SDK itself imports nothing outside the standard library.

## Publishing

The package is published as `accredited-agentic`. A release is `python -m build`, `twine check dist/*`, then
`twine upload dist/*`.
