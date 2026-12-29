# Migrating from 0.1.0 to 0.2.0

0.1.0 was an internal alpha used only inside this repository. 0.2.0 is the first distributable beta of
both SDKs and the server they target (API v1). The method names and the wire format are unchanged: code
that called `init`, `authorize`, `execute`, `getStatus`, `waitForOutcome`, `observe`, `flush` and `close`
still does. What changed is how strict the SDKs are, and a handful of server answers.

The complete lists are the package changelogs:
[TypeScript](../../packages/sdk-typescript/CHANGELOG.md), [Python](../../packages/sdk-python/CHANGELOG.md),
and the root [CHANGELOG.md](../../CHANGELOG.md) for the platform.

## Check these first

| # | Change | Who is affected | What to do |
|---|---|---|---|
| 1 | Plain `http://` is refused unless the host is this machine. `init` throws `CONFIG` | Anyone pointing an SDK at `http://` on another host (a container name, a LAN address) | Use `https://`. For a private network you trust: `allowInsecureHttp: true` / `allow_insecure_http=True` |
| 2 | Redirects are not followed. A 3xx throws `REDIRECT` | A `baseUrl` that redirects (http to https, a trailing-slash or host redirect) | Use the final address |
| 3 | `baseUrl` and `apiKey` are validated | A URL with a user name, password, query or fragment; a key with a space or line break | Clean them up. A pasted trailing newline is the usual cause |
| 4 | An expired key answers `401 CREDENTIAL_EXPIRED` | Code that matches on `code === 'UNAUTHENTICATED'` for every 401 | Branch on `status === 401` or `category === 'authentication'` |
| 5 | `Retry-After` is honoured on 429 and 503 | Callers with their own retry loop around the SDK | A call can now take up to `maxRetryAfterMs` (10 s) longer per retry. Remove your own loop, or set `maxRetries: 0` |

## TypeScript SDK

### Install

The tarball is now `accreditedagentic-sdk-0.2.0.tgz` and contains a CommonJS build as well as the ES module:

```bash
npm run sdk:pack
npm install /path/to/accreditedagentic-sdk-0.2.0.tgz
```

`require('@accreditedagentic/sdk')` now works on every supported Node version. If one program loads both builds, use
`isAccreditedError(e)` instead of `instanceof AccreditedError`: each build has its own class.

### Behaviour changes

| Before (0.1.0) | Now (0.2.0) |
|---|---|
| `http://` to any host was accepted | Refused except to `localhost`, `*.localhost`, `127.x.x.x`, `[::1]`, unless `allowInsecureHttp` |
| `fetch` followed redirects, and could send the key to another address | A 3xx throws `REDIRECT` and is not retried |
| Any string was accepted as `decision` | A `decision` other than `ALLOW`, `DENY`, `REQUIRE_APPROVAL`, or an empty `status`, throws `INVALID_RESPONSE` |
| A 2xx event-batch answer without a count was reported as `{ accepted: 0 }` and the batch discarded | Throws `INVALID_RESPONSE`; the batch is kept for the next flush |
| A timeout while the body was arriving surfaced as `INVALID_RESPONSE` | `TIMEOUT` |
| `flush().dropped` counted queue overflow and refused batches | Also counts events the server rejected |
| Error messages could be long and could quote a header | Cut to 500 characters; the key is removed if it appears |
| `observe` always generated the event id | Your own `eventId` is kept. One the server would refuse is not queued and goes to `onError` as `INVALID_EVENT` |

### Additions you can adopt

```ts
import { init, isExecuted, isUncertain, requireExecuted, isAccreditedError, VERSION, API_VERSION } from '@accreditedagentic/sdk'

try {
  const state = await aa.authorize(request)
  const done = requireExecuted(state.status === 'AUTHORIZED' ? await aa.execute(state.id) : state)
} catch (e) {
  if (isAccreditedError(e)) console.error(e.category, e.code, e.retryable, e.retryAfterMs)
}
```

- `AccreditedError` gains `category`, `retryable` and `retryAfterMs`. Existing `code` and `status` values
  are unchanged. Prefer `category` for branching.
- `isExecuted`, `isUncertain`, `requireExecuted`, `isAccreditedError`.
- Options `allowInsecureHttp` and `maxRetryAfterMs`.

## Python SDK

### Install

```bash
python3 -m pip install build && python3 -m build packages/sdk-python
pip install packages/sdk-python/dist/accredited_agentic-0.2.0-py3-none-any.whl
```

Building needs setuptools 77 or later.

### Behaviour changes

| Before (0.1.0) | Now (0.2.0) |
|---|---|
| A 2xx answer with no `decision` (for example `{}`) became an `ActionState` with `decision == ""` | Raises `INVALID_RESPONSE`. **Fixed defect:** code that tested `decision != "DENY"` would have gone ahead |
| `http://` to any host was accepted | Refused except to this machine, unless `allow_insecure_http=True` |
| A redirect raised code `HTTP_ERROR` | Raises code `REDIRECT` (still never followed). Update any match on `HTTP_ERROR` for 3xx |
| A 2xx answer that was not a JSON object raised `INVALID_RESPONSE` at once | Retried within `max_retries` with the same idempotency key first, as in TypeScript |
| `base_url` had to be the origin | May also end in `/api/v1` |
| An `eventId` in a wire-form dict passed to `observe` was replaced | Your `event_id` / `eventId` is kept. One the server would refuse is not queued and goes to `on_error` as `INVALID_EVENT` |
| One over-long field made the server refuse the whole batch | Fields are fitted to the server's limits before queueing |
| `User-Agent` was urllib's default, naming the Python version | `accredited-agentic-sdk-python/<version>` |

### Additions you can adopt

```python
from accredited_agentic import AccreditedError, init, ERROR_CATEGORIES, API_VERSION

state = aa.authorize(**request)
if state.status == "AUTHORIZED":
    state = aa.execute(state.id)
if state.executed: ...
elif state.uncertain: ...        # may have run: never resend under a new request_id
done = state.require_executed()  # or raise AccreditedError with a category
```

- `AccreditedError.category`, `.retryable`, `.retry_after_ms`.
- `ActionState.executed`, `.uncertain`, `.require_executed()`; module functions `is_executed`,
  `is_uncertain`, `require_executed`.
- Options `allow_insecure_http` and `max_retry_after_ms`.

## Server and API

No route was removed or renamed and no response field was removed. Additions that a client may notice:

| Change | Effect on a 0.1.0 client |
|---|---|
| Keys can carry an optional expiry (`expiresAt` on issue and rotate) | None unless a person sets one. Then the key later answers `401 CREDENTIAL_EXPIRED` |
| `401` answers for keys carry `details.reason` (`unknown_key`, `revoked`, `expired`) | Extra field |
| `429 RATE_LIMITED` carries a `Retry-After` header | A 0.1.0 SDK ignores it and uses its own backoff |
| New reason codes: `CREDENTIAL_EXPIRED`, `OBSERVED_OUTSIDE_POLICY`, `OBSERVED_FAILURE`, `OBSERVED_FLAGGED` | Code that enumerates reason codes should accept unknown ones |
| Reported activity (`observe`) is now reviewed by rules, and optionally by an AI check, and can open incidents | No client change. See docs/ALERTS.md |

A 0.1.0 SDK continues to work against a 0.2.0 server. A 0.2.0 SDK against a 0.1.0 server works for the
calls both know; it has not been tested that way.

## Samples and scripts

- `samples/purchasing-agent/purchasing.mjs` now imports `../local-admin.mjs`. Copy the whole `samples`
  folder, not one file.
- `scripts/sdk-dx-check.mjs` can start its own stack under `scripts/with-emulators.mjs`, and also runs
  every sample.
- New samples: `mcp-agent`, `approval-agent`, `observe-only`, `enforced-gateway`, `policies`, and a
  TypeScript form of the quickstart.
