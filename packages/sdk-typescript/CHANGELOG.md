# Changelog

All notable changes to the Accredited Agentic TypeScript SDK. Versions follow semantic versioning; while
the version is below 1.0 a minor release may change behaviour, and this file says where.

## Unreleased

In the repository, not in a published package.

- `@accreditedagentic/sdk/tools`: `lookupToolAssessments`, `fetchToolAssessment`, `fetchToolRegistryKeys`,
  `verifyToolAssessment` (offline check of a signed tool assessment, DSSE and in-toto), `evaluateToolPolicy`
  (a capability policy you write, evaluated in your code; nothing is enforced) and `riskyToolCombinations`.
  No key is used. Existing entry points are unchanged.

## 0.2.0

First distributable beta. Targets server API v1.

The package is named `@accreditedagentic/sdk`. Before publication it was built as `@aa/sdk`; an install
from an earlier tarball needs its import paths changed to the new name.

### Added

- `init()` works without arguments: `apiKey` defaults to the `AA_API_KEY` environment variable and `baseUrl`
  to `AA_BASE_URL`, then to the hosted service (`DEFAULT_BASE_URL`). An option that is passed still wins.
- `client.wrap(tool, action, fn, { describe, attempts })` reports every call of a function without further
  code. Monitoring only.
- `AccreditedError.category`, `.retryable` and `.retryAfterMs`. Categories: `configuration`,
  `authentication`, `authorization`, `invalid_request`, `rate_limit`, `server`, `connection`, `timeout`,
  `invalid_response`, `policy_denial`, `agent_suspension`, `uncertain_outcome`, `execution_failed`,
  `not_executed`, `event_dropped`, `unknown`. Existing `code` and `status` values are unchanged.
- `isExecuted(state)`, `isUncertain(state)`, `requireExecuted(state)` and `isAccreditedError(error)`.
- `Retry-After` on a 429 or 503 is honoured, up to the new `maxRetryAfterMs` option (default 10 s).
  Background event flushes pause for the time the server asked (at most a minute).
- `allowInsecureHttp` option.
- `VERSION` and `API_VERSION` exports. Outside browsers, requests carry
  `User-Agent: accredited-agentic-sdk-typescript/<version>`.
- A CommonJS build (`require('@accreditedagentic/sdk')`) next to the ES module, each with type declarations.
- `flush()` counts events the server rejected in `dropped`.
- `FetchLike`, `FetchRequest` and `FetchResponse` types. `InitOptions.fetch` is typed as `FetchLike`
  instead of `typeof fetch`, so the declarations no longer need the `DOM` lib or `@types/node`. The global
  `fetch` and functions typed as `typeof fetch` are still accepted.
- `observe` accepts your own `eventId`. An id the server would refuse is not queued and is reported to
  `onError` as `INVALID_EVENT`.
- **Runs.** `client.run(name, fn, { sessionId, maxToolCalls, maxDurationMs })` reports `run.started` and
  then `run.completed` or `run.failed`, and passes the function's result or error through unchanged. The
  run follows the code it calls across `await` (`AsyncLocalStorage`, obtained through
  `process.getBuiltinModule`; without it only the synchronous part is covered). A run inside a run carries
  `parentRunId`. `client.currentRun()` returns the run of the calling code.
- `wrap` events carry `durationMs`, and on failure `errorKind` and `errorType`. Inside a run they also carry
  `runId`, `spanId`, `parentSpanId` and `sessionId`. The number of events per call is unchanged.
- **Model calls.** `client.modelCall({ model, provider, inputTokens, outputTokens, cachedInputTokens,
  durationMs, costMicros, name, attempt, error })` records one `model.completed` or `model.failed`.
  `client.wrapModel(fn, { model, provider, usage })` does it for every call of a function.
- **Provider adapters**, as subpath exports without new dependencies: `instrument(client, aa)` from
  `@accreditedagentic/sdk/anthropic` (`messages.create`) and from `@accreditedagentic/sdk/openai` (`chat.completions.create`,
  `responses.create`). A streamed answer is handed on untouched and recorded without token counts.
- `classifyError(error, context?)` and the `ErrorKind` type: `resource_limit`, `permission`,
  `infrastructure`, `invalid_response`, `model`, `tool`, `application`. It never reads the error's message.
- **Run limits**, a local guard: with `maxToolCalls` or `maxDurationMs` on a run, the wrapped tool or model
  call past the limit throws the new `RunLimitExceeded` before the function is called, and the run ends as
  `run.failed` with `errorKind: 'resource_limit'`. It stops only calls that go through `wrap`, `wrapModel`
  or an adapter inside that run. `isRunLimitExceeded(error)`.
- `ObservedEvent` accepts the new event types and the tracing fields (`runId`, `spanId`, `parentSpanId`,
  `parentRunId`, `sessionId`, `name`, `durationMs`, `model`, `provider`, `inputTokens`, `outputTokens`,
  `cachedInputTokens`, `errorKind`, `errorType`, `attempt`). A tracing value the server would refuse is
  left out or fitted before the event is queued.
- A failure while reporting a wrapped call (for example in generating an event id) goes to `onError`
  instead of reaching the caller.

### Changed (may affect existing callers)

- **Plain `http://` is refused unless the host is this machine** (`localhost`, `*.localhost`, `127.x.x.x`,
  `[::1]`). `init` throws `CONFIG`. Set `allowInsecureHttp: true` for a private network you trust.
- **Redirects are no longer followed.** A 3xx answer throws `REDIRECT` and is not retried. Before, `fetch`
  followed the redirect and could send the key to another address.
- `baseUrl` must be an absolute `http(s)` URL without a user name, password, query or fragment, and `apiKey`
  must be printable characters without spaces. Both were unchecked before; a key with a line break reached
  `fetch`, whose own error message quotes the header.
- An action answer whose `decision` is not `ALLOW`, `DENY` or `REQUIRE_APPROVAL`, or whose `status` is
  empty, throws `INVALID_RESPONSE`. Before, any string was accepted.
- An action answer is also refused with `INVALID_RESPONSE` when its `id` is missing, empty or not text, when
  a documented field that is present has the wrong type (`requestId`, `reasonCode`, `statusReason`,
  `approvalId`, `policyVersion`, `policyVersionId`, `expiresAt`, `replayed`, `execution` and its `outcome`,
  `receiptId`, `result`, `error`), or when a `DENY` comes with a status of `AUTHORIZED`, `QUEUED`,
  `DISPATCHING` or `EXECUTED` or an execution outcome of `in_progress` or `succeeded`. Before, only
  `decision` and `status` were checked. Unknown fields and unknown values of `status`, `reasonCode` and
  `execution.outcome` are still passed through.
- `getStatus`, `execute` and `waitForOutcome` reject with the new code `INVALID_ID` (category
  `invalid_request`, status 0) for an `id` that is not text, is empty, or is `.` or `..`, and send nothing.
  Before, `.` and `..` were sent and resolved to another endpoint (`/api/v1/` and its siblings), and an id
  that could not be encoded threw a `URIError` synchronously.
- An answer whose `Content-Length` is over 2 MiB is not read. A 2xx becomes `INVALID_RESPONSE`; an error
  status keeps its status with code `HTTP_ERROR` and no details. Before, any size was read.
- In an event batch answer, `accepted` must be a whole number that is not negative, otherwise
  `INVALID_RESPONSE` and the batch is kept; `duplicates` and `rejected` are counted only when they are
  whole numbers that are not negative. Before, any finite number was taken for `accepted`, and negative or
  fractional numbers and numeric text were added for the other two.
- A 2xx answer to an event batch that does not carry a numeric `accepted` throws `INVALID_RESPONSE` and the
  batch is kept. Before, it was reported as `{ accepted: 0 }` and the batch was discarded.
- A timeout while the answer body is still arriving is `TIMEOUT`. Before, it surfaced as `INVALID_RESPONSE`.
- Error messages are cut to 500 characters and the API key is removed from them if it ever appears.

### Fixed in review

- A `baseUrl` that ends in `?` or `#` is refused with `CONFIG`. It was accepted, and every request then went
  to the site root.
- `timeoutMs` ends a call even when the supplied `fetch` ignores the abort signal or the body never finishes.
- `requireExecuted` throws `OUTCOME_UNCERTAIN` for a status of `EXECUTED` without a confirmed outcome. It
  said the action had not run.

### Packaging

- Version 0.2.0, `engines.node >= 20`, `sideEffects: false`, conditional `exports` with types,
  `license: UNLICENSED`. The tarball contains `dist/`, `README.md`, `CHANGELOG.md`, `LICENSE` and
  `package.json` only.
- `exports` also names `./anthropic` and `./openai`, each with an ES module, a CommonJS module and
  declarations (`dist/anthropic.*`, `dist/openai.*`). Each stands alone and loads nothing from the core.

## 0.1.0

Internal alpha. `init`, `authorize`, `getStatus`, `execute`, `waitForOutcome`, `observe`, `flush`, `close`.
