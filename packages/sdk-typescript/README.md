# Accredited Agentic TypeScript SDK

`@accreditedagentic/sdk` 0.2.0 (beta). Reports what an AI agent does to Accredited Agentic and, on the enforced path,
asks the gateway before an action runs and lets the gateway run it.

- No runtime dependencies. Uses the global `fetch`, `AbortController` and `crypto`.
- Node 20 or later. ES module and CommonJS builds, with type declarations for both.
- Targets server API **v1** (`<baseUrl>/api/v1`). `API_VERSION` and `VERSION` are exported.
- A Python SDK with the same behaviour is in `packages/sdk-python`.

The package is **not published to npm yet** (see [Publishing](#publishing)). Install it from the site.

## Install

```bash
npm install @accreditedagentic/sdk
```

The same version is also served by the site, with its checksum in
`https://accreditedagentic.com/sdk/SHA256SUMS.txt`:
`npm install https://accreditedagentic.com/sdk/accreditedagentic-sdk-0.2.0.tgz`. From a checkout of the repository,
`npm run sdk:pack` builds the same tarball into `.runtime/sdk-pack/`.

```ts
import { init } from '@accreditedagentic/sdk' // ES modules, TypeScript
const { init } = require('@accreditedagentic/sdk') // CommonJS
```

TypeScript needs `"moduleResolution": "NodeNext"`, `"Node16"` or `"Bundler"`. The declarations are
self-contained: they compile without the `DOM` lib and without `@types/node`. The `fetch` option is typed
as `FetchLike`, which the global `fetch` and any function of its shape satisfy.

## Shortest path

Set the agent's key in the environment, then wrap the functions the agent calls as tools:

```ts
import { init } from '@accreditedagentic/sdk'

const aa = init() // key from AA_API_KEY; the hosted service unless AA_BASE_URL says otherwise

const refund = aa.wrap('billing', 'invoice.refund', refundInvoice, {
  describe: (invoiceId, cents) => ({ resourceRef: invoiceId, amountMinor: cents, currency: 'USD' }),
})

await refund('inv_3001', 10_000) // runs refundInvoice as before, and reports the call
await aa.close() // before the process exits
```

`wrap` reports one event per call (`action.completed`, or `action.failed` when the function throws or its
promise rejects) and never changes what the function returns or throws. It is monitoring only: it reports
the call and cannot stop it. Without `describe`, only the tool and action names are sent; arguments are
never sent on their own.

## For AI coding agents

If you are an AI agent asked to add Accredited Agentic to a codebase, do exactly this:

1. Install this package and import `init` from `@accreditedagentic/sdk`.
2. Call `const aa = init()` once at startup. Do not hard-code a key: it is read from `AA_API_KEY`. If the
   variable is missing, `init` throws `CONFIG`; tell the person to issue a key on the Developers page.
3. For each function the agent uses to act on the outside world (payments, email, database writes, API
   calls), replace it with `aa.wrap('<tool>', '<verb.noun>', fn, { describe })`. Use short, stable names
   such as `'billing'` and `'invoice.refund'`. In `describe`, return `amountMinor` (whole cents) with
   `currency` when money moves, and `resourceRef` for the record touched. Never return secrets, prompts or
   personal data.
4. Put each execution of the agent (one job, one request, one conversation turn) inside
   `await aa.run('<short-name>', async () => { ... })`, so its tool and model calls are reported as one run.
   Return the agent's result from the function; `run` passes it through.
5. If the agent calls a model, record it: `instrument(client, aa)` from `@accreditedagentic/sdk/anthropic` or
   `@accreditedagentic/sdk/openai` for those clients, or `aa.wrapModel(fn, { model, provider, usage })` for any other.
   Never put a prompt or an answer into an event.
6. Call `await aa.close()` on shutdown so queued events are sent.
7. Do not claim the action was blocked or approved: `wrap`, `run` and `observe` only report. Enforcement is
   `authorize()` then `execute()`, and works only for tools connected to the gateway. `maxToolCalls` and
   `maxDurationMs` on a run stop only calls made through `wrap`, `wrapModel` or an adapter.
8. Check it worked: `await aa.flush()` resolves with `{ accepted, duplicates, dropped }`; `accepted` should
   be at least 1, and the event appears under Activity in the dashboard.

The same guide, for both languages, is served at `/llms.txt` on the site.

## Two modes, and they are not equivalent

| | Observe only | Enforced (gateway) |
|---|---|---|
| Calls | `wrap()`, `run()`, `modelCall()`, `wrapModel()`, `observe()`, `flush()`, `close()` | `authorize()`, `execute()`, `getStatus()`, `waitForOutcome()` |
| What it does | Reports what the agent says it did | Asks the gateway first; the gateway runs the tool |
| Can it stop an action? | **No.** The agent still holds its own tool credentials and can act without reporting | **Yes**, for actions that go through the gateway: the tool credential stays behind it |
| When the server cannot be reached | Events wait in memory and are sent later; the agent is not held up | The call throws. Nothing runs |
| Use it for | Monitoring, alerts, an activity record | Limits, approvals and suspension that the agent cannot skip |

An agent that only calls `observe()` is monitored, not controlled. Enforcement applies only to actions the
agent has no other way to perform than through `execute()`.

## Runs, model calls and adapters

A **run** is one execution of the agent: one job, one request, one conversation turn. Put the agent's code
inside `aa.run` and every wrapped tool call and model call made in it is reported as part of that run.

```ts
import { init } from '@accreditedagentic/sdk'

const aa = init()

const search = aa.wrap('search', 'query', async (q: string) => [`result for ${q}`])
const complete = aa.wrapModel(
  async (prompt: string) => ({ text: `answer to ${prompt}`, usage: { in: 12, out: 5 } }),
  {
    model: 'my-model-1',
    provider: 'my-provider',
    usage: (result) => ({ inputTokens: result.usage.in, outputTokens: result.usage.out }),
  },
)

const answer = await aa.run(
  'answer-question',
  async () => {
    const hits = await search('refund policy')
    return (await complete(hits.join('\n'))).text
  },
  { sessionId: 'conversation-42', maxToolCalls: 20, maxDurationMs: 120_000 },
)
await aa.close()
```

That sends four events: `run.started`, `action.completed`, `model.completed`, `run.completed`.

### `run(name, fn, { sessionId, maxToolCalls, maxDurationMs }?)`

Calls `fn` and returns what it returns (for an `async` function, its own promise); what it throws is
thrown on unchanged. Reports `run.started`, then `run.completed` or `run.failed` with `durationMs` and, on
failure, `errorKind` and `errorType`. A run started inside a run carries `parentRunId`, and inherits
`sessionId` unless it is given its own. `currentRun()` returns `{ runId, name, sessionId, parentRunId }`
for the code that calls it, or `undefined` outside a run.

The run follows the code `fn` calls, across `await`, through Node's `AsyncLocalStorage`. That needs
`process.getBuiltinModule` (Node 20.16 or later, 22.3 or later). On an older Node 20 and in a browser the
run covers only the synchronous part of `fn`: calls made after its first `await` are reported without the
run's ids.

**Run limits are a local guard, not enforcement.** With `maxToolCalls` set, the wrapped tool call after
that many throws `RunLimitExceeded` before the tool function is called. With `maxDurationMs` set, the first
wrapped tool call or model call that *starts* after the time is up throws it; nothing already running is
interrupted. Once a run has passed a limit, every further wrapped tool or model call in it throws, and the
run ends as `run.failed` with `errorKind: 'resource_limit'` even if the agent caught the error. Calls in a
run started inside count against the outer run as well. This stops **only** calls that go through `wrap`,
`wrapModel` or an adapter of the same client, inside that run. A tool the agent calls directly is not
stopped, and nothing is checked on the server. A function declared `async` rejects with the error; any
other wrapped function, and a client patched by an adapter, throws it synchronously.
`isRunLimitExceeded(error)` recognises it. A limit or `sessionId` that is not usable is reported to
`onError` and not applied; `run` does not throw for it.

### `wrap` inside and outside a run

Every `action.completed` and `action.failed` from `wrap` carries `durationMs`, and a failure carries
`errorKind` and `errorType`. Inside a run the events also carry `runId`, a new `spanId`, `parentSpanId`
(the run, or the wrapped call that made this one) and the run's `sessionId`. The number of events per call
is as before.

### `modelCall({ model, provider, inputTokens, outputTokens, cachedInputTokens, durationMs, costMicros, name, attempt, error })`

Records one model call you made yourself: `model.completed`, or `model.failed` when `error` is given. Every
field is optional. Returns `false` if the event was dropped; never throws.

```ts
const started = Date.now()
try {
  const res = await callMyModel(prompt)
  aa.modelCall({ model: 'my-model-1', provider: 'my-provider', inputTokens: res.tokensIn, outputTokens: res.tokensOut, durationMs: Date.now() - started })
} catch (error) {
  aa.modelCall({ model: 'my-model-1', provider: 'my-provider', durationMs: Date.now() - started, error })
  throw error
}
```

### `wrapModel(fn, { model, provider, usage }?)`

The same without the bookkeeping: returns a function with the arguments, return value and errors of `fn`
that records each call with its duration. `model` is the model id or `(...args) => string`. `usage`
receives the result (and the arguments) and returns any of `inputTokens`, `outputTokens`,
`cachedInputTokens`, `costMicros`, `model`. Without `usage` no counts are sent. If `usage` or `model`
throws, the call is still recorded without that value and the error goes to `onError`.

### Provider adapters

Two optional entry points patch a provider client you already have. They add no dependency: neither
imports the provider's library, and they work by the shape of the object you pass in.

```ts
import Anthropic from '@anthropic-ai/sdk'
import { init } from '@accreditedagentic/sdk'
import { instrument } from '@accreditedagentic/sdk/anthropic'

const aa = init()
const anthropic = instrument(new Anthropic(), aa) // the same client, with messages.create recorded
```

```ts
import OpenAI from 'openai'
import { instrument } from '@accreditedagentic/sdk/openai'

const openai = instrument(new OpenAI(), aa) // chat.completions.create and responses.create
```

| | `@accreditedagentic/sdk/anthropic` | `@accreditedagentic/sdk/openai` |
|---|---|---|
| Patched | `client.messages.create` | `client.chat.completions.create` and `client.responses.create`, whichever exist |
| `model` | The `model` of the request | The `model` of the request |
| `inputTokens` | `usage.input_tokens` (Anthropic does not count cached tokens in it) | `usage.prompt_tokens` or `usage.input_tokens` (OpenAI counts cached tokens in it) |
| `outputTokens` | `usage.output_tokens` | `usage.completion_tokens` or `usage.output_tokens` |
| `cachedInputTokens` | `usage.cache_read_input_tokens` | `usage.prompt_tokens_details.cached_tokens` or `usage.input_tokens_details.cached_tokens` |
| `provider` | `'anthropic'`, or `instrument(client, aa, { provider })` | `'openai'`, or the `provider` option |

What the adapters do **not** capture:

- **Streaming.** With `stream: true` the call returns a stream, which is handed on untouched and never read
  by the SDK. The event has the model and the duration, but **no token counts**, and the duration is the
  time until the stream was returned, not until it ended. Record the totals yourself with `modelCall` when
  the stream is done if you need them.
- Anything but the methods in the table: `client.messages.stream()`, `client.beta.*`, batches, embeddings,
  images, audio, the Assistants and Realtime APIs.
- The cost. `costMicros` is not derived from token counts.
- The promise the client returns is handed back as it is (the provider's own promise class, with its extra
  methods). The adapter attaches a handler to it, which makes the client parse the answer as it would for
  your own `await`; `.withResponse()` works, a caller who wants only the unparsed response (`.asResponse()`)
  should not instrument that client.

`instrument` throws a `TypeError` if the object has none of the methods. Instrumenting a client twice has
no further effect.

The adapters are covered by tests against fake clients with the shape of the real ones. The Anthropic
adapter was also run once by hand against `@anthropic-ai/sdk` 1.25.0 with a stubbed `fetch` (plain call,
`.withResponse()`, a stream read by the caller, a 429). The OpenAI adapter has not been run against the
`openai` package.

### `classifyError(error, context?)`

Returns the `errorKind` the SDK would report for an error. It reads the error's HTTP status (`status`,
`statusCode`, `status_code`, `response.status`), its class name, `name`, `code` and `type`, and the same of
its `cause`. **It never reads the message.**

| `errorKind` | When |
|---|---|
| `resource_limit` | HTTP 429; a name or code that says rate limit or quota; `RunLimitExceeded` |
| `permission` | HTTP 401 or 403; an authentication or permission error; `EACCES`, `EPERM` |
| `infrastructure` | HTTP 5xx; a connection, DNS or socket failure (`ECONNRESET`, `ENOTFOUND`, ...); a timeout |
| `invalid_response` | A `SyntaxError` from `JSON.parse`; a parse, schema or validation error |
| `model` | Anything else, when `context` is `'model'` (`modelCall`, `wrapModel`, the adapters) |
| `tool` | Anything else, when `context` is `'tool'` (`wrap`) |
| `application` | Anything else |

The first row that applies wins, so a tool that fails with a 429 is `resource_limit`, not `tool`. A run
that ends with the error of one of its tool or model calls reports that call's kind. `errorType` is the
error's `name` (when it is not just `Error`), else its `code`, else its class name; a thrown value that is
not an object is reported by its type (`string`), never by its content.

### What is sent

Tracing never adds content. These are **all** the fields the SDK sets on its own:

| Event | Fields |
|---|---|
| every event | `eventId`, `type`, `occurredAt` |
| `run.started` | `runId`, `spanId`, `name` (the name you gave), and when they apply `parentRunId`, `parentSpanId`, `sessionId` |
| `run.completed`, `run.failed` | the same, plus `durationMs`; on failure `errorKind`, `errorType` |
| `action.attempted`, `action.completed`, `action.failed` (`wrap`) | `tool`, `action`; `durationMs` on the outcome; on failure `errorKind`, `errorType`; in a run `runId`, `spanId`, `parentSpanId`, `sessionId`; and what **your** `describe` returns |
| `model.completed`, `model.failed` | `model`, `provider`, `durationMs`, and when known `inputTokens`, `outputTokens`, `cachedInputTokens`, `costMicros`, `name`, `attempt`; on failure `errorKind`, `errorType`; in a run `runId`, `spanId`, `parentSpanId`, `sessionId` |

Never sent, by any of the above: function arguments, return values, prompts, messages, model output, tool
input or output, error messages, stack traces. `errorType` is a class name or error code. Arguments reach
an event only through a `describe` you write. Ids (`runId`, `spanId`) are random.

The same fields can be set on `observe` by hand. An id that is not 8 to 64 letters, digits, `.`, `_`, `:`
or `-` is left out; `name`, `model` and `errorType` are cut to 80 characters and `provider` to 40;
`durationMs` and the token counts are rounded and kept inside what the server takes.

### Telemetry never breaks the agent

A failure inside the reporting (a `describe`, `usage` or `redact` that throws, a full queue, the server
being away) goes to `onError`. The wrapped function's own result or error is passed through unchanged, and
nothing here waits for the network: events are queued and sent in the background, as for `observe`. The
one deliberate exception is `RunLimitExceeded`.

## Quick start

```ts
import { init, isUncertain } from '@accreditedagentic/sdk'

const aa = init({ baseUrl: 'http://127.0.0.1:8791', apiKey: process.env.AA_API_KEY! })

// Enforced path: ask first, let the gateway run the tool.
let state = await aa.authorize({
  requestId: 'demo-refund-2084-1', // your idempotency key
  tool: 'sandbox_billing',
  action: 'invoice.refund',
  resourceId: 'inv_2084',
  amountMinor: 45000,
  currency: 'USD',
  reason: 'Duplicate invoice payment',
})
if (state.status === 'PENDING_APPROVAL') state = await aa.waitForOutcome(state.id)
if (state.status === 'AUTHORIZED') state = await aa.execute(state.id)

if (state.status === 'EXECUTED') console.log('done', state.execution.receiptId)
else if (isUncertain(state)) console.log('not confirmed: do not send it again under a new requestId')
else console.log('did not run:', state.status, state.reasonCode)

// Observe only: report what happened. This cannot prevent anything.
aa.observe({ type: 'action.attempted', tool: 'crm', action: 'contact.read', resourceRef: 'c_19' })
await aa.close()
```

## Configuration

`init(options)` returns a client; every option is optional, so `init()` works when `AA_API_KEY` is set. It
throws `AccreditedError` with code `CONFIG` if an option is unusable; nothing is sent in that case. An
option that is passed wins over the environment, even when it is an empty string (which is an error, not a
request for the default).

| Option | Default | Meaning |
|---|---|---|
| `baseUrl` | `AA_BASE_URL`, else `https://accreditedagentic.web.app` | The API address, with or without `/api/v1`. Left out, it is read from the `AA_BASE_URL` environment variable and, failing that, is the hosted service (exported as `DEFAULT_BASE_URL`). Local stack: `http://127.0.0.1:8791`. Must be `https://`. `http://` is accepted only for this machine (`localhost`, `*.localhost`, `127.x.x.x`, `[::1]`). No user name, password, query or fragment |
| `apiKey` | `AA_API_KEY` | The agent's API key. Left out, it is read from the `AA_API_KEY` environment variable; with no key from either place `init` throws `CONFIG`. Printable characters only, no spaces |
| `allowInsecureHttp` | `false` | Accept `http://` to another host. The key then travels unencrypted. Only for a private network you trust, such as a container network in CI |
| `timeoutMs` | `10000` | Per attempt, including reading the answer. Whole number, at least 1 |
| `maxRetries` | `3` | Retries after a connection failure, timeout, 429, 5xx or unreadable answer. `0` turns retries off |
| `maxRetryAfterMs` | `10000` | The longest `Retry-After` the SDK waits out. If the server asks for longer, the call fails at once |
| `fetch` | global `fetch` | A replacement, for tests or a proxy |
| `redact` | none | `(event) => event \| null`. Change or drop an observed event before it is queued. Runs before the built-in redaction |
| `batch.maxSize` | `25` | Events per request, at most 100. Reaching it starts a flush |
| `batch.maxQueue` | `1000` | Events held in memory. When full, the oldest is dropped and reported |
| `batch.flushIntervalMs` | `2000` | Background flush interval. `0` turns the timer off |
| `onError` | none | `(error) => void`. Called when events are dropped or a background flush fails. It may throw; the SDK ignores that |

## API reference

### `authorize(request): Promise<ActionState>`

Asks whether an action may run. `DENY` and `REQUIRE_APPROVAL` are answers, not errors: it does not throw
for them.

| Field | Type | |
|---|---|---|
| `tool`, `action` | `string` | Required. For example `sandbox_billing`, `invoice.refund` |
| `requestId` | `string` | Your idempotency key. Generated if left out. Pass your own so that a retry after a crash is the same request |
| `resourceId`, `recipient`, `reason` | `string` | Optional |
| `amountMinor`, `currency` | `number`, `string` | Whole minor units (cents) and ISO 4217 capitals. Send both or neither |
| `params` | `Record<string, string \| number \| boolean \| null>` | Optional |

### `getStatus(id): Promise<ActionState>`

The current state of a request, by the `id` that `authorize` returned. An `id` that is not text, is empty,
or is `.` or `..` is refused with `INVALID_ID` before anything is sent; the same goes for `execute` and
`waitForOutcome`. Any other id is sent as one encoded path segment.

### `execute(id): Promise<ActionState>`

Runs an authorized action through the gateway. Calling it again cannot run the action twice; a repeat
returns the recorded state. `output` holds the tool's own answer on the call that
ran it. **Check the returned `status`**: `execute` resolves for `EXECUTED`, `FAILED`, `UNKNOWN` and for a
request that was refused in the meantime.

### `waitForOutcome(id, { timeoutMs = 60000, pollMs = 1000 }): Promise<ActionState>`

Polls `getStatus` until the request leaves `PENDING_APPROVAL`, `QUEUED` and `DISPATCHING`, or the time is
up. At the timeout it returns the unsettled state as it is; no outcome is invented.

### `ActionState`

| Field | |
|---|---|
| `id`, `requestId` | The server's id and your idempotency key |
| `decision` | `ALLOW`, `DENY` or `REQUIRE_APPROVAL`: what the policy decided |
| `reasonCode` | Why, for example `WITHIN_POLICY`, `LIMIT_EXCEEDED`, `HARD_LIMIT_EXCEEDED`, `AGENT_SUSPENDED` |
| `status` | Where the request is now: `DENIED`, `PENDING_APPROVAL`, `AUTHORIZED`, `QUEUED`, `DISPATCHING`, `EXECUTED`, `FAILED`, `UNKNOWN`, `CANCELLED`, `EXPIRED`, `APPROVAL_DENIED` |
| `statusReason` | Why it is in that status, or `null` |
| `execution.outcome` | `not_started`, `in_progress`, `succeeded`, `failed` or `unknown` |
| `execution.receiptId`, `.result`, `.error` | What the tool reported |
| `approvalId`, `policyVersion`, `policyVersionId`, `expiresAt`, `replayed`, `output` | |

A decision is not an execution. `decision: 'ALLOW'` with `status: 'AUTHORIZED'` means nothing has run yet.

### Outcome helpers

| Function | |
|---|---|
| `isExecuted(state)` | `true` only when the gateway confirmed the tool ran the action (`EXECUTED` and `succeeded`) |
| `isUncertain(state)` | `true` when the gateway does not know whether the tool ran it (`UNKNOWN`) |
| `requireExecuted(state)` | Returns the state when it is confirmed executed, otherwise throws an `AccreditedError` whose `category` says why |

**An uncertain outcome is not success and not failure.** The tool was called and did not confirm. Do not
send the action again under a new `requestId`: it may then run twice. Keep the `id`, check `getStatus(id)`
later, or have a person look at it.

### `observe(event): boolean`

Queues an event and returns at once. Returns `false` if the event was dropped by the `redact` hook or has
an unusable `eventId`. It never throws and never waits for the network. `true` means queued, **not delivered**: only `flush()` reports
delivery.

Event fields: `type` (`action.attempted`, `action.completed`, `action.failed`, `run.started`,
`run.completed`, `run.failed`, `model.completed`, `model.failed` or `custom`), and optionally `tool`,
`action`, `resourceRef`, `summary`, `amountMinor`, `currency`, `params`, `occurredAt`, `costMicros`, and the
tracing fields `runId`, `spanId`, `parentSpanId`, `parentRunId`, `sessionId`, `name`, `durationMs`, `model`,
`provider`, `inputTokens`, `outputTokens`, `cachedInputTokens`, `errorKind`, `errorType`, `attempt`. `run`,
`wrap`, `modelCall` and `wrapModel` set the tracing fields for you: see
[Runs, model calls and adapters](#runs-model-calls-and-adapters).

`eventId` is optional: your own id for the event, 8 to 128 letters, digits, `.`, `_`, `:` or `-`. One is
generated if you leave it out. The server counts a second event with the same id as a duplicate, so an agent
that reports the same event again after a crash does not record it twice.

### `wrap(tool, action, fn, { describe, attempts }?)`

Returns a function with the same arguments, return value and errors as `fn` that reports each call with
`observe`: `action.completed` when `fn` returns or its promise resolves, `action.failed` when it throws or
rejects. Monitoring only: it cannot stop the call. `this` is passed through. Each outcome carries
`durationMs`, and a failure `errorKind` and `errorType` (never the error's message). Inside `run` the events
carry the run's ids, and a run that has passed a limit makes the wrapped function throw `RunLimitExceeded`
instead of calling `fn`.

| Option | Default | |
|---|---|---|
| `describe` | none | `(...args) => ({ resourceRef, summary, amountMinor, currency, params })`, any subset. Receives the call's arguments and returns what the event should say. Without it only `tool` and `action` are reported; arguments are never sent on their own. If it throws, the call still runs, is reported without details, and the error goes to `onError` |
| `attempts` | `false` | Also report `action.attempted` before the call |

Events from `wrap` go through the same `redact` hook, built-in redaction, queue and `flush` as `observe`.

### `flush(): Promise<{ accepted, duplicates, dropped }>`

Sends what is queued and resolves with what the server confirmed: `accepted` new events, `duplicates` it
already had, and `dropped` events lost since the last successful flush (queue overflow, a batch the server
refused for good, or events the server rejected). It rejects with an `AccreditedError` if a batch could not
be delivered; see [Retries and buffering](#retries-and-buffering) for what happens to that batch.

### `close(): Promise<void>`

Flushes once and stops the timer. It does not throw; a failed flush goes to `onError`. `queued` is the
number of events still waiting.

## Errors

Every failure is an `AccreditedError`:

| Property | |
|---|---|
| `category` | The kind of failure (table below). Stable; branch on this |
| `code` | The server's error code, or one of the SDK's own codes |
| `status` | The HTTP status, or `0` when the error did not come from an HTTP answer |
| `retryable` | `true` when sending the same request again, with the same `requestId`, may succeed |
| `retryAfterMs` | How long the server asked the client to wait, when it said so |
| `correlationId` | The server's id for the request. Quote it when reporting a problem |
| `details` | Extra data from the server, or the request's state for `requireExecuted` |
| `message` | For people. Never contains the API key. Do not parse it |

| `category` | When | Codes | Retried by the SDK |
|---|---|---|---|
| `configuration` | An `init` option is unusable. Nothing was sent | `CONFIG` | no |
| `authentication` | Any HTTP 401: the key is missing, unknown, revoked or expired | `UNAUTHENTICATED` and any other 401 | no |
| `authorization` | Any HTTP 403: the key is valid but may not do this | `FORBIDDEN`, `SCOPE_VIOLATION`, ... | no |
| `invalid_request` | Other 4xx: the request was refused as sent. Also an unusable `id` given to `getStatus`, `execute` or `waitForOutcome`, which is not sent (`status` 0) | `VALIDATION_FAILED`, `NOT_FOUND`, `IDEMPOTENCY_CONFLICT`, `INVALID_STATE`, `PLAN_LIMIT`, `PAYLOAD_TOO_LARGE`, ..., `INVALID_ID` | no |
| `rate_limit` | HTTP 429 | `RATE_LIMITED` (retried), `QUOTA_EXCEEDED` (not retried) | see codes |
| `server` | HTTP 5xx | `INTERNAL`, `UPSTREAM_UNAVAILABLE`, `NOT_CONFIGURED` | yes |
| `connection` | The connection failed before an answer | `NETWORK` | yes |
| `timeout` | No answer within `timeoutMs` | `TIMEOUT` | yes |
| `invalid_response` | The answer is not this API's: an unreadable or oversized 2xx, no decision in it, a malformed request state, or a redirect | `INVALID_RESPONSE` (retried), `REDIRECT` (not retried) | see codes |
| `policy_denial` | `requireExecuted`: the policy or a reviewer refused the action | `POLICY_DENIED` | no |
| `agent_suspension` | `requireExecuted`: the agent or its organization is suspended | `AGENT_SUSPENDED` | no |
| `uncertain_outcome` | `requireExecuted`: the tool did not confirm | `OUTCOME_UNCERTAIN` | no |
| `execution_failed` | `requireExecuted`: the tool refused or failed the action | `EXECUTION_FAILED` | no |
| `not_executed` | `requireExecuted`: the request has not run (pending approval, authorized, in progress) | `NOT_EXECUTED` | no |
| `event_dropped` | Passed to `onError`: an observed event was not kept | `QUEUE_FULL`, `INVALID_EVENT` | no |
| `unknown` | Anything else | | no |

Policy denial and suspension are **answers**, not transport errors: `authorize` resolves with
`decision: 'DENY'` and a `reasonCode` such as `HARD_LIMIT_EXCEEDED` or `AGENT_SUSPENDED`. They become
exceptions only if you call `requireExecuted`. A revoked key is different: it is a 401, `authentication`.

```ts
import { isAccreditedError, requireExecuted } from '@accreditedagentic/sdk'

try {
  const state = await aa.authorize(request)
  const done = requireExecuted(state.status === 'AUTHORIZED' ? await aa.execute(state.id) : state)
  console.log(done.execution.receiptId)
} catch (e) {
  if (!isAccreditedError(e)) throw e
  switch (e.category) {
    case 'policy_denial':
    case 'agent_suspension':
      break // refused; e.details.reasonCode says why. Do not try another way.
    case 'uncertain_outcome':
      break // may have run. Keep e.details.id and check later; never resend under a new requestId.
    case 'authentication':
      break // fix the key
    default:
      if (e.retryable) break // the same requestId can be sent again later
  }
}
```

Use `isAccreditedError(e)` rather than `instanceof` if your program might load both the ES module and the
CommonJS build: each has its own class.

## Retries and buffering

- **Bounded.** At most `maxRetries + 1` attempts per call. The wait before retry *n* is
  `min(4 s, 200 ms × 2^(n-1))` plus up to 100 ms of jitter.
- **Same request every time.** The body is built once, so every attempt carries the same `requestId`
  (authorize) or the same `eventId`s (observe). The server treats a repeat as the same request.
- **What is retried:** connection failures, timeouts, 5xx, 429 `RATE_LIMITED`, and a 2xx whose body is not
  readable JSON. **What is not:** any other 4xx, `QUOTA_EXCEEDED`, a redirect, a configuration error.
- **`Retry-After`** on a 429 or 503 (seconds or an HTTP date) is honoured: the SDK waits at least that long,
  never less than its own backoff. If the server asks for more than `maxRetryAfterMs`, the call fails at
  once and the error carries `retryAfterMs`.
- **Enforced calls fail closed.** If `authorize`, `execute` or `getStatus` cannot get a readable answer with
  a valid `decision` and `status`, they throw. They never return a guessed or empty state. Treat any
  exception from them as "not allowed".
- **What is checked in an action answer.** `decision` is `ALLOW`, `DENY` or `REQUIRE_APPROVAL`; `status` and
  `id` are non-empty text; each other documented field, when present, has its documented type (`execution`
  an object, `policyVersion` a number or null, `replayed` a boolean, and so on); and a `DENY` does not come
  with a status of `AUTHORIZED`, `QUEUED`, `DISPATCHING` or `EXECUTED` or an execution outcome of
  `in_progress` or `succeeded`. Anything else throws `INVALID_RESPONSE`. Fields the SDK does not know, and
  values of `status`, `reasonCode` and `execution.outcome` it does not know, are passed through unchanged.
- **Observed events wait in memory.** A batch that fails for a retryable reason goes back to the front of
  the queue and is sent again by the next flush. A batch the server refuses for good (4xx, exhausted quota)
  is dropped and counted in `dropped`. An answer that does not say how many events were accepted (a whole
  number, not negative) is not taken as delivery: the batch is kept.
- **After a `Retry-After`, background flushes pause** for that long (at most one minute). An explicit
  `flush()` or `close()` is always sent.
- **Nothing is written to disk.** Events still queued when the process ends are lost. Call `close()` first.

## Security behaviour

- The key is sent only as the `Authorization` header to `baseUrl`. It is not put in errors or logs.
- Redirects are never followed (`REDIRECT`); a redirect would carry the key to another address.
- Plain `http://` is refused except to this machine, unless `allowInsecureHttp` is set.
- An `id` of `.` or `..` (or empty, or not text) is refused before a request is made (`INVALID_ID`). A URL
  parser would resolve it to another endpoint.
- An answer whose `Content-Length` is over 2 MiB (2 097 152 bytes) is not read: a 2xx becomes
  `INVALID_RESPONSE`, an error status keeps its status with code `HTTP_ERROR`. An answer without a
  `Content-Length` is not limited in size by the SDK, only in time by `timeoutMs`, which covers the whole
  attempt including the body.
- Proxies: the SDK calls the global `fetch` and adds no proxy handling. Node's `fetch` uses no proxy unless
  the process opts in (`NODE_USE_ENV_PROXY=1` on the Node versions that have it, or a global dispatcher),
  or you pass a proxy-aware `fetch`. In those cases a request to an `http://` address, key included, is
  readable by the proxy; an `https://` request is tunnelled.
- Outside browsers the SDK sends `User-Agent: accredited-agentic-sdk-typescript/<version>`. Nothing about
  the machine, user or program is included.
- Built-in redaction removes `params` whose **name** looks sensitive (`secret`, `token`, `password`,
  `authorization`, `api_key`, `credential`, `prompt`, `reasoning`, `cookie`). It does not inspect values:
  a secret written inside `summary` or inside a parameter value is sent as written. Use `redact` for that.
- Events are fitted to the server's limits: `tool` and `action` are cut to 64 characters, `resourceRef` to
  128, `summary` to 160, string parameters to 500; a parameter whose name is over 64 characters is left out.
- Runs, model calls and the provider adapters send names, ids, durations, token counts and the class of an
  error, and nothing else: no arguments, prompts, outputs or error messages. The full list is under
  [What is sent](#what-is-sent).

## Compatibility

| SDK | Server API | Node | Modules |
|---|---|---|---|
| 0.2.x | v1 | 20, 22 (tested); later versions expected to work | ESM and CommonJS |

`run` carries its context across `await` on Node 20.16 or later and 22.3 or later (see
[Runs, model calls and adapters](#runs-model-calls-and-adapters)). Entry points: `@accreditedagentic/sdk`, `@accreditedagentic/sdk/anthropic`,
`@accreditedagentic/sdk/openai`.

Browsers: the code runs where `fetch` and `crypto.randomUUID` exist, but an API key in a web page is
readable by anyone who opens it, and the gateway must allow the page's origin. Server-side use is intended.

## Verify a model assessment report

The registry signs a report about one exact model revision. Check one offline, with a public key you
obtained earlier from `GET /api/v1/registry/keys`:

```ts
import { verifyAssessmentReport, verifyArtifactHash } from '@accreditedagentic/sdk/reports'

const result = await verifyAssessmentReport(envelope, { publicKeys: { 'key-id': 'base64-public-key' } })
// { valid, reason, reportId, keyId, keyStatus, meaning }
await verifyArtifactHash('/models/model.gguf', envelope.report.artifacts.files[0].sha256)
```

A valid signature shows the registry issued the report and it is unchanged. It does not show that the
model is safe, and a report can be superseded or revoked after issue: check its current status with
`fetchAssessmentReport(reportId)`. This helper ships in the repository and is not in 0.2.0 on npm.

## Check an MCP server's package before you connect it

The Tool Registry publishes static assessments of MCP server packages: what their published code is able
to do, with the file and line behind each finding. Look one up, check its signature offline, and apply a
policy you write:

```ts
import {
  evaluateToolPolicy,
  fetchToolAssessment,
  lookupToolAssessments,
  verifyToolAssessment,
} from '@accreditedagentic/sdk/tools'

const [latest] = await lookupToolAssessments({ package: 'npm:some-mcp-server' })
const assessment = latest ? await fetchToolAssessment(latest.id) : null
const verified = assessment?.envelope
  ? await verifyToolAssessment(assessment.envelope, { 'key-id': 'base64-public-key-you-stored' })
  : null

const decision = evaluateToolPolicy(
  assessment,
  { deny: ['EXECUTE_COMMANDS'], requireApproval: ['DELETE_DATA'], requireVerified: true },
  { verified },
)
// decision.outcome: 'allow' | 'approval' | 'deny', with decision.reasons
```

No key is needed and none is sent. The policy runs in your code and nothing is enforced for you: the
gateway does not read registry findings. A package with no assessment is refused by default, an `unknown`
result is never read as "no", and `allow` means the policy found no reason to refuse in a static assessment
of one file. It does not mean the tool is safe. See `docs/TOOL_ASSESSMENT_FORMAT.md`. This helper ships in
the repository and is not in 0.2.0 on npm.

## Development

```bash
npm run test:sdk       # unit tests with coverage; reports in reports/sdk/ts
npm run sdk:pack       # build and pack a tarball into .runtime/sdk-pack; checks its contents
npm run sdk:consumer   # pack, install into an empty project outside the repository, run and type-check it
```

Use `npm run sdk:pack`, not `npm pack`: inside the workspace the manifest points at `./src/index.ts`, which
the tarball does not contain. The pack script stages a manifest that points at `./dist`.

## Publishing

The package is published as `@accreditedagentic/sdk`. The workspace manifest is `"private": true`, so
`npm publish` in this folder refuses. A release is the tarball from `npm run sdk:pack -- --publishable`,
given to `npm publish <tarball> --access public`.
