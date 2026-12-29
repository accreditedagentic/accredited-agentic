# Error reference

Three different things can tell you "no". Keep them apart.

1. **An API error**: an HTTP status of 400 or above with `{ "error": { "code", "message",
   "correlationId", "details" } }`. The SDKs throw `AccreditedError`.
2. **A decision**: HTTP 200 with `decision: "DENY"` or `"REQUIRE_APPROVAL"` and a `reasonCode`. Not an
   error. The SDKs return it.
3. **An SDK error** with no HTTP answer behind it (`status` 0), or raised by `requireExecuted`.

Every API response carries an `x-correlation-id` header, and every API error carries the same value as
`correlationId`. Quote it when reporting a problem.

Sources: packages/contracts/src/errors.ts (API codes and reason
codes) and the two SDK sources. This page was checked against them for 0.2.0.

## API error codes

| Code | HTTP | Meaning | What to do |
|---|---|---|---|
| `VALIDATION_FAILED` | 400 | A field is missing or the wrong shape. `details` names it | Fix the request. Amounts are whole minor units; currency is ISO 4217 capitals; send both or neither; `requestId` is 1 to 128 letters, digits, `. _ : -` |
| `UNAUTHENTICATED` | 401 | No credential, an unknown key, a revoked key (`details.reason`), or an invalid token | Check the key was copied whole and is for this environment. If revoked, a person issues a new one |
| `CREDENTIAL_EXPIRED` | 401 | The key was valid and has passed its expiry (`details.reason: "expired"`) | A person rotates or issues a key. See [Authentication](AUTHENTICATION.md) |
| `PLAN_LIMIT` | 402 | The plan's limit on agents, policies or a feature is reached. `details.limit` says which | Remove something, or change plan |
| `FORBIDDEN` | 403 | The caller is known but may not do this, usually a member whose role lacks the permission | Ask an owner for the role |
| `EMAIL_NOT_VERIFIED` | 403 | The member has not confirmed their email | Confirm it (locally: **Verify now (emulator)**) |
| `SCOPE_VIOLATION` | 403 | A credential used where it does not apply: a developer key on a route that needs an agent key (`authorize`, `execute`, `events/batch`), or the test console used for a non-sandbox agent | Use an agent key |
| `RECENT_LOGIN_REQUIRED` | 403 | A sensitive member action (live keys) needs a sign-in within 15 minutes | Sign in again |
| `APP_CHECK_FAILED` | 403 | App Check is enforced and the browser sent no valid token | Operator: check the App Check configuration. Off by default |
| `NOT_FOUND` | 404 | No such route, or no such resource in the caller's organization | Check the id. An id from another organization is also 404 |
| `IDEMPOTENCY_CONFLICT` | 409 | A `requestId` was reused with different content | Use a new `requestId` for a different action; reuse one only to retry the same action |
| `ALREADY_DECIDED` | 409 | The approval was already approved or denied | Nothing. Read the request's state |
| `APPROVAL_EXPIRED` | 409 | The approval's deadline passed before the decision | The agent sends a new request |
| `INVALID_STATE` | 409 | The operation does not apply now: resuming an agent that is not suspended, rotating a key that is already revoked, connecting a tool that is already connected | Read the current state and act on that |
| `LAST_OWNER` | 409 | Removing or demoting the only owner | Make someone else an owner first |
| `PAYLOAD_TOO_LARGE` | 413 | The body is over the size limit | Send fewer events per batch (at most 100) or shorter fields |
| `QUOTA_EXCEEDED` | 429 | The plan's monthly events are used | Telemetry pauses until the month rolls over or the plan changes. Enforcement continues. Not retried by the SDKs |
| `RATE_LIMITED` | 429 | Too many requests this minute. Carries `Retry-After` | Slow down. The SDKs wait and retry |
| `INTERNAL` | 500 | A server fault | Retry with the same `requestId`. Report the `correlationId` if it persists |
| `UPSTREAM_UNAVAILABLE` | 503 | Something the server depends on did not answer | Retry later with the same `requestId` |
| `NOT_CONFIGURED` | 503 | The feature needs configuration the deployment does not have (for example billing without Stripe keys) | Operator: see [Environment configuration](ENVIRONMENT.md) |

## SDK error codes

`code` on an `AccreditedError` is one of the API codes above or one of these. Branch on `category`, which
is stable; the categories and which errors are retried are in the package READMEs
([TypeScript](../../packages/sdk-typescript/README.md#errors),
[Python](../../packages/sdk-python/README.md#errors)).

| Code | `category` | Meaning | What to do |
|---|---|---|---|
| `CONFIG` | `configuration` | An `init` option is unusable: missing `baseUrl` or `apiKey`, plain `http://` to another host, a URL with credentials or a query, a key with spaces, a bad number. Nothing was sent | The message names the option |
| `NETWORK` | `connection` | No connection to `baseUrl` | Check the address and that the stack is running. Retried automatically |
| `TIMEOUT` | `timeout` | No complete answer within `timeoutMs` | Retried automatically. For `execute`, read the state before doing anything else |
| `INVALID_RESPONSE` | `invalid_response` | A 2xx answer that is not this API's: not JSON, no valid `decision` or `status`, or no event count | Check `baseUrl` and anything between you and the API (a proxy or login page) |
| `REDIRECT` | `invalid_response` | The server answered 3xx. Redirects are never followed, because they would carry the key elsewhere | Use the final address as `baseUrl` |
| `HTTP_ERROR` | by status | An error status with no API error body | As for `INVALID_RESPONSE` |
| `QUEUE_FULL` | `event_dropped` | The in-memory event queue was full; the oldest event was dropped. Sent to `onError` | Flush more often, raise `batch.maxQueue`, or report less |
| `INVALID_EVENT` | `event_dropped` | An observed event could not be queued (not a plain object of JSON values, or an event id the server would refuse). Sent to `onError` | Fix the event |
| `POLICY_DENIED` | `policy_denial` | `requireExecuted`: the policy or a reviewer refused. `details` holds the state | Do not try another way |
| `AGENT_SUSPENDED` | `agent_suspension` | `requireExecuted`: the agent or organization is suspended | A person resumes it |
| `OUTCOME_UNCERTAIN` | `uncertain_outcome` | `requireExecuted`: the tool did not confirm | Keep the `id`; check `getStatus` later. **Never resend under a new `requestId`** |
| `EXECUTION_FAILED` | `execution_failed` | `requireExecuted`: the tool refused or failed | Read `execution.error` |
| `NOT_EXECUTED` | `not_executed` | `requireExecuted`: not run yet (pending approval, authorized, in progress) | Wait, or call `execute` |

### Category of an error that came from the API

Both SDKs derive `category` the same way, in this order:

| Condition | `category` | Retried by the SDK |
|---|---|---|
| Status 401 (any code, including `CREDENTIAL_EXPIRED`) | `authentication` | No |
| Status 403 (any code) | `authorization` | No |
| `RATE_LIMITED`, or any other 429 | `rate_limit` | Yes, after `Retry-After` when the server sends one |
| `QUOTA_EXCEEDED` | `rate_limit` | No. `retryable` is false: the plan's allowance is used |
| Any other 5xx | `server` | Yes |
| Any other 4xx (400, 402, 404, 409, 413) | `invalid_request` | No |
| Anything else | `unknown` | No |

Any exception from `authorize`, `execute` or `getStatus` means "not allowed". The SDKs never invent an
`ALLOW`.

`execute` on a request that is not `AUTHORIZED` (denied, waiting for approval, already run) is not an
error: it returns the request's current state and runs nothing. Always check the returned `status`.

## Reason codes

`reasonCode` says why the policy decided as it did. `statusReason` says why a request is in its current
status when that changed later.

### Allowed or held

| Code | Decision | Meaning |
|---|---|---|
| `WITHIN_POLICY` | `ALLOW` | Within the published policy |
| `LIMIT_EXCEEDED` | `REQUIRE_APPROVAL` | Over the automatic limit. A person has to approve it |
| `APPROVAL_REQUIRED` | `REQUIRE_APPROVAL` | The rule requires approval for this action |

### Refused by the policy

| Code | Meaning | Fix (a person, in the policy) |
|---|---|---|
| `NO_POLICY` | No published policy covers this agent | Assign and publish one |
| `NO_MATCHING_RULE` | No rule covers this tool and action | Add a rule |
| `PROHIBITED_ACTION` | A `deny` rule matches | Intended, or remove the rule |
| `EXPORT_RESTRICTED` | A `deny` rule matches a data export | Same |
| `HARD_LIMIT_EXCEEDED` | Over `hardMaxMinor` | Raise it, or send less |
| `CAP_EXCEEDED` | Would pass the cumulative cap for the window. Held requests count | Decide held requests, wait for the window, or raise the cap |
| `CURRENCY_NOT_ALLOWED` | The rule is for another currency | Send the rule's currency |
| `AMOUNT_REQUIRED` | A money action with no amount and currency | Send both |
| `MONEY_RULE_MISSING` | An amount under a rule with no `money` | Add `money` to the rule |
| `RECIPIENT_REQUIRED`, `RECIPIENT_NOT_ALLOWED` | The rule has an allowlist | Send a listed `recipient` |

### Refused before the policy

| Code | Meaning | Fix |
|---|---|---|
| `AGENT_SUSPENDED`, `ORG_SUSPENDED` | A person suspended the agent or the organization | Resume it |
| `CONNECTION_INACTIVE` | The agent has no active connection to this tool | Connect the tool |
| `SCOPE_VIOLATION` | The action is outside the connection's scopes | Add the scope |
| `UNKNOWN_ACTION` | The tool does not offer this action | Check the name against the catalog |
| `OBSERVE_ONLY` | The connection only observes; the gateway will not execute for it | Use an enforced connection |

### After the decision (`statusReason`)

A request that was allowed or approved is checked again before the gateway calls the tool. If something
it depended on has changed, it is stopped and not run.

| Code | Meaning |
|---|---|
| `APPROVAL_DENIED` | A reviewer denied it (status `APPROVAL_DENIED`) |
| `APPROVAL_EXPIRED` | Nobody decided before the deadline (status `EXPIRED`) |
| `AGENT_SUSPENDED`, `ORG_SUSPENDED`, `CONNECTION_INACTIVE` | Suspended or disconnected while it waited (status `CANCELLED`) |
| `CREDENTIAL_REVOKED`, `CREDENTIAL_EXPIRED` | The key that made the request was revoked, or expired, before dispatch |
| `POLICY_CHANGED` | The policy changed after the request was decided |
| `POLICY_UNAVAILABLE` | The policy could not be checked, so the action was not released |
| `BINDING_MISMATCH` | The stored request no longer matches what was decided or approved |
| `ALREADY_CONSUMED` | The approval has already been used once |
| `BUDGET_NOT_RESERVED` | The cap reservation for the request is missing |
| `DOWNSTREAM_FAILED` | The tool refused or failed the action (status `FAILED`) |
| `DOWNSTREAM_UNCERTAIN` | The tool did not confirm (status `UNKNOWN`). Not success, not failure |

### On incidents from reported activity

| Code | Meaning |
|---|---|
| `OBSERVED_OUTSIDE_POLICY` | The agent reported an action its policy would not have allowed on its own |
| `OBSERVED_FAILURE` | The agent reported that an action failed |
| `OBSERVED_FLAGGED` | Reported activity was flagged for a person to look at |

## Request statuses

| Status | Meaning | Final |
|---|---|---|
| `DENIED` | The policy or a pre-check refused it | Yes |
| `PENDING_APPROVAL` | Waiting for a person | No |
| `AUTHORIZED` | Allowed; not yet run. Call `execute` | No |
| `QUEUED`, `DISPATCHING` | The gateway is about to call, or is calling, the tool | No |
| `EXECUTED` | The tool confirmed. Money actions carry a receipt | Yes |
| `FAILED` | The tool refused or failed | Yes |
| `UNKNOWN` | The tool did not confirm. The gateway reconciles by receipt lookup | Until reconciled |
| `CANCELLED` | Cancelled before it ran (suspension, disconnection, revoked key, changed policy) | Yes |
| `EXPIRED` | The approval deadline passed | Yes |
| `APPROVAL_DENIED` | A person denied it | Yes |
