# API

Base path: `/api/v1`. Locally: `http://127.0.0.1:8791/api/v1`. The machine-readable contract is
[openapi.json](openapi.json), generated from the same route table the server runs (`npm run openapi`).

## Callers

| Caller | Sends | Notes |
|---|---|---|
| Person | `Authorization: Bearer <Firebase ID token>` and `X-AA-Org: <organization id>` | Membership and role are read on every call |
| Agent or developer | `Authorization: Bearer aa_sbx_…` (sandbox) or `aa_live_…` | A key belongs to one organization. An agent key belongs to one agent |
| Stripe | `Stripe-Signature` | Checked against the raw body |

People cannot call machine routes and keys cannot call people's routes.

### Credentials and routes

Each route takes one kind of credential (the "Caller" column in the tables below). The answers for the
wrong one are the same on every route, and none of them changes anything:

| Request | Answer |
|---|---|
| A machine key (any bearer starting `aa_`) on a member or signed-in route | `401 UNAUTHENTICATED`, "API keys cannot call this route." The key is not looked up, so a real key, a revoked key and a made-up one get the identical answer |
| A person's ID token, or any bearer that is not a machine key, on a machine route | `401 UNAUTHENTICATED`, "This route needs an API key." |
| A developer key on an agent-only route | `403 SCOPE_VIOLATION` |
| No `Authorization` header on any route that needs one | `401 UNAUTHENTICATED` |
| A member of another organization, or an organization that does not exist, in `X-AA-Org` | `403 FORBIDDEN` (the same answer for both) |
| No `X-AA-Org` on a member route | `400 VALIDATION_FAILED` |
| A role without the route's permission | `403 FORBIDDEN` |
| Another organization's id in a path, used inside your own organization | `404 NOT_FOUND`, the same answer as for an id that does not exist anywhere |
| An agent key reading an agent other than its own (`GET /agents/{id}`) | `403 FORBIDDEN`, whether or not that agent exists |
| A path and method that are not in the route table | `404 NOT_FOUND`, "No such route.", for every caller, before any credential is read |

There is no `GET /agents` list route: the dashboard lists agents from Firestore under the security rules.
A `404` from `GET /api/v1/agents` therefore means "no such route", not "refused". A `401` carries
`WWW-Authenticate: Bearer`. Every refusal above counts against the caller's address in the rate limiter.
`tests/integration/routes.test.ts` checks these answers against every route in the table.

### Machine keys

`POST /credentials` returns the key once (`key`), with its `id`, `prefix` and `expiresAt`. Only the key's
SHA-256 and its first 12 characters are stored.

- **Expiry is optional.** Send `expiresAt` (ISO 8601, between one minute and five years from now) to issue
  a key that stops working at that moment. Leave it out for a key that works until it is revoked.
- **Rotation** (`POST /credentials/{id}/rotate`) issues a replacement and revokes the old key at once. The
  replacement keeps the old key's lifetime, counted from now. Send `{ "expiresAt": "…" }` to choose a new
  expiry, or `{ "expiresAt": null }` for none. Both happen in one transaction: of several rotations of the
  same key sent at once, one returns a replacement and the others get `409 INVALID_STATE` ("That key is
  already revoked.") and no key. Rotate the replacement, not the old key, to rotate again.
- **Revocation** (`POST /credentials/{id}/revoke`) takes effect on the key's next request. A request the
  key already queued is cancelled before dispatch with `CREDENTIAL_REVOKED` (or `CREDENTIAL_EXPIRED`).
- `lastUsedAt` on the credential record is written at most about once a minute per key and per server
  instance, outside the request path. Treat it as approximate.
- Issue, rotation and revocation are activity entries (`credential.issued`, `credential.revoked`) that
  name the credential id, who did it, and for a rotation the key it replaced. They never hold the key.

A refused key is told which of three things happened. The lookup is by the hash of the whole key, so only
someone holding the complete key can get the second or third answer, and no answer names an organization,
an agent or a credential id:

| Key | HTTP | `code` | `details.reason` |
|---|---|---|---|
| Malformed, unknown, or altered | 401 | `UNAUTHENTICATED` | `unknown_key` |
| Revoked (including by rotation) | 401 | `UNAUTHENTICATED` | `revoked` |
| Past its `expiresAt` | 401 | `CREDENTIAL_EXPIRED` | `expired` |

The MCP gateway answers every refused key with HTTP 401 and JSON-RPC error `-32001`; `error.data.code` is
`CREDENTIAL_EXPIRED` for an expired key and `UNAUTHENTICATED` otherwise.

## The enforced path

```http
POST /api/v1/actions/authorize
Authorization: Bearer aa_sbx_…

{ "requestId": "demo-refund-2084-1", "tool": "sandbox_billing", "action": "invoice.refund",
  "resourceId": "inv_2084", "amountMinor": 45000, "currency": "USD", "reason": "Duplicate invoice payment" }
```

```json
{ "id": "req_…", "requestId": "demo-refund-2084-1",
  "decision": "REQUIRE_APPROVAL", "reasonCode": "LIMIT_EXCEEDED",
  "status": "PENDING_APPROVAL", "statusReason": null,
  "approvalId": "apr_…", "policyVersion": 1, "policyVersionId": "…", "expiresAt": "…",
  "execution": { "outcome": "not_started", "receiptId": null, "result": null, "error": null },
  "replayed": false }
```

- `decision` is the policy's answer: `ALLOW`, `DENY` or `REQUIRE_APPROVAL`. A denial is a `200` with
  `decision: "DENY"`, not an error.
- `status` is where the request is now. `execution.outcome` is what the tool did:
  `not_started`, `in_progress`, `succeeded`, `failed` or `unknown`.
- `requestId` is the idempotency key. The same id and payload returns the stored answer with
  `replayed: true`. The same id with a different payload is `409 IDEMPOTENCY_CONFLICT`. Through the MCP
  gateway a tool call that repeats a `requestId` behaves the same way: the structured answer carries
  `replayed: true`, the text says it was a repeat, and the tool is not called a second time (if the earlier
  request was authorized but never run, the repeat runs it, once).
- Amounts are whole minor units (cents) with an ISO 4217 currency in capitals. Send both or neither.
- `resourceId` and `recipient` are one printable line each: a control character, a line break, a line
  separator or an invisible formatting character (a bidirectional mark or override, a zero-width
  character, the soft hyphen) in either is `400 VALIDATION_FAILED`. They appear in approval requests
  people read.
- A spend cap is checked twice: when the request is authorized, and when it is dispatched. An `ALLOW` (or
  an approval) that is executed in a later cap window than the one it was authorized in is counted in the
  window it runs in. If it no longer fits there, `execute` answers with `status: "CANCELLED"` and
  `statusReason: "CAP_EXCEEDED"`, nothing is sent to the tool, and the agent has to ask again.
- `POST /actions/{id}/execute` runs an `AUTHORIZED` request through the gateway and waits briefly for the
  result. It is safe to repeat. `GET /actions/{id}` returns the current state.
- An approved request is dispatched by the gateway; the agent does not call `execute` for it.

## MCP

The gateway is an MCP server over Streamable HTTP at `/mcp` (locally `http://127.0.0.1:8792/mcp`), with the
same API key as a Bearer token. `tools/list` returns the tools the agent's active connections allow, plus
`aa.request_status`. A tool call goes through the same authorization as the HTTP route. A denied or held
call returns `isError: true` with the decision in `structuredContent`. Pass `requestId` in the arguments to
make a call idempotent.

## Errors

```json
{ "error": { "code": "VALIDATION_FAILED", "message": "…", "correlationId": "…", "details": [] } }
```

| Code | HTTP |
|---|---|
| `VALIDATION_FAILED` | 400 |
| `UNAUTHENTICATED`, `CREDENTIAL_EXPIRED` | 401 |
| `PLAN_LIMIT` | 402 |
| `FORBIDDEN`, `EMAIL_NOT_VERIFIED`, `SCOPE_VIOLATION`, `RECENT_LOGIN_REQUIRED`, `APP_CHECK_FAILED` | 403 |
| `NOT_FOUND` | 404 |
| `IDEMPOTENCY_CONFLICT`, `ALREADY_DECIDED`, `APPROVAL_EXPIRED`, `INVALID_STATE`, `LAST_OWNER` | 409 |
| `PAYLOAD_TOO_LARGE` | 413 |
| `QUOTA_EXCEEDED`, `RATE_LIMITED` | 429 |
| `INTERNAL` | 500 |
| `UPSTREAM_UNAVAILABLE`, `NOT_CONFIGURED` | 503 |

`503 UPSTREAM_UNAVAILABLE` (a dependency failed just now) carries `Retry-After: 5`, and so does a `503`
from `GET /ready`. `503 NOT_CONFIGURED` carries none: waiting does not change it.

Every response carries `x-correlation-id`, from the API and from the MCP gateway, and an error body repeats
it as `error.correlationId`. Send your own `X-Correlation-Id` (8 to 64 letters, digits, `.`, `_` or `-`) and
it is used instead. Quote it when reporting a problem: server logs are keyed by it.

### Rate limits

| Caller | Default per minute | Setting |
|---|---|---|
| One machine key (API and MCP gateway together) | 1,200 | `AA_RATE_MACHINE` |
| One signed-in person | 240 | `AA_RATE_USER` |
| One address, for public routes and for every refused sign-in | 120 | `AA_RATE_IP` |

Past the limit the answer is `429 RATE_LIMITED` with a `Retry-After` header in seconds (1 to 60, the time
left in the caller's window) and the same number in `error.details.retryAfterSeconds`. The MCP gateway
answers HTTP 429 with `Retry-After` and JSON-RPC error `-32002`. A refused request decides and records
nothing. `429 QUOTA_EXCEEDED` is different: it is the plan's monthly event limit, has no `Retry-After`, and
does not clear until the month ends or the plan changes.

Invitations have their own limits per organization: 20 a day (`AA_MAIL_ORG_DAILY_INVITES`; then `429
RATE_LIMITED` with `Retry-After` until the next UTC day) and 20 waiting for an answer
(`AA_INVITES_MAX_PENDING`; then `409 INVALID_STATE` until one is accepted, revoked or expires).

Windows are fixed minutes. Without `AA_RATE_SHARED=true` each server instance counts on its own, so the
effective limit is the number above times the number of instances; set it in any deployment with more
than one instance. With it, one Firestore write and read is added per request, and if that counter cannot
be reached the per-instance limit still applies and requests are not refused.

## Activity and where each entry came from

`GET /activity` returns entries newest first. Filter with `agentId`, `tool`, `action`, `decision`,
`requestId`, `from` and `to`; page with `limit` (1 to 100) and the `nextCursor` of the previous page.
Filters can be combined. (Each combination needs Firestore indexes; `node scripts/check-indexes.mjs`
derives and checks them. Combined filters have not yet been exercised against a deployed database.)
Every entry carries two labels that only the server writes:

| `evidence` | `provenance` | What it is |
|---|---|---|
| `gateway_confirmed` | `gateway_verified` | Something the gateway decided or did: `action.requested` with its `decision` (`ALLOW`, `DENY`, `REQUIRE_APPROVAL`), `action.dispatched`, `action.executed`, `action.failed`, `action.unknown`, `action.reconciled`, `action.expired`, `action.cancelled`. Written in the transaction that changed the request |
| `gateway_confirmed` | `human_decision` | A member approved (`action.approved`) or denied (`action.denied_by_reviewer`) a held request. `principal` names the member |
| `agent_reported` | `agent_reported` | What an agent said about itself through `POST /events/batch` (`action.reported`, `action.observed`). Nothing verified it. It may be incomplete or untrue |
| `system` | `system_record` | Administration: registration, policy publication, keys, suspension, membership, corrections, reports |

An agent cannot choose these labels. Fields such as `evidence`, `source`, `decision`, `requestDocId` or
`downstream` sent with a reported event are dropped; a reported event's type is limited to
`action.attempted`, `action.completed`, `action.failed`, `custom`, and the tracing types `run.started`,
`run.completed`, `run.failed`, `model.completed` and `model.failed` (stored under those names, always as
`agent_reported`); and its document id is a hash of the
agent id and the event id under an `obs_` prefix, so it cannot land on a gateway entry. Findings of the AI
reviewer are not activity entries: they are on incidents, under `assessment`, with `aiChecked`, the model
and the model's note labelled as the model's.

Filters that combine more than one field with a time order need a composite Firestore index. The indexes
in `firestore.indexes.json` cover each single filter; a combination without an index fails with
`500 INTERNAL` on a deployed database (the emulator does not enforce indexes).

## Executions and costs

A reported event may carry tracing fields (`runId`, `spanId`, `parentSpanId`, `parentRunId`, `sessionId`,
`name`, `durationMs`, `model`, `provider`, `inputTokens`, `outputTokens`, `cachedInputTokens`, `errorKind`,
`errorType`, `attempt`). An event without any of them is stored exactly as before. From events that name a
run the server keeps one execution per run, written once per batch, and from model calls and reported
costs a daily rollup per agent. The full description, with request and response shapes, is in
[Executions and costs](guides/EXECUTIONS-AND-COSTS.md).

| Route | Query | Answer |
|---|---|---|
| `GET /executions` | `agentId`, `status` (`running`, `succeeded`, `failed`), `errorKind`, `sessionId`, `from`, `to` (ISO 8601, on the start time), `limit` (1 to 100), `cursor`, `quietMinutes` | `{ items, nextCursor, historyDays, quietAfterMs, evidence }`, newest first |
| `GET /executions/:id` | `quietMinutes` | `{ execution, timeline, children, parent, truncated: { timeline, children }, limits, quietAfterMs, evidence }`. Another organization's id is `404` |
| `GET /costs` | `from`, `to` (days, `yyyy-mm-dd`, in the organization's time zone, at most 92), `groupBy` (`day`, `agent`, `model`), `agentId` | `{ from, to, timezone, groupBy, groups, totals, basis, prices, budget, historyDays, truncated, evidence }` |
| `GET /agents/:id/health` | `windowDays` (1 to 30, default 7), `quietMinutes` | Last seen, runs by outcome, `failureRate`, `failuresByKind`, `durationMs: { median, p95, samples }`, counts, tokens and cost |

Three things hold everywhere on these routes:

- **It is the agent's own account.** Every answer carries `evidence: "agent_reported"`. A run is `running`
  until the agent reports its end; the server never ends one, and a run that has gone quiet is shown with
  `state: "no_end_reported"` without anything being written.
- **A cost is either reported or estimated, never mixed up.** `reportedCostMicros` is what the agent sent
  as `costMicros`. `estimatedCostMicros` is reported tokens multiplied by a list price: the organization's
  own (`settings.modelPrices`), or the dated public table in `packages/contracts/src/pricing.ts`
  (Anthropic first-party prices as of 3 November 2026, `prices.asOf` in every `/costs` answer). A model
  with no known price has tokens and no cost. An estimate is not billing data.
- **Budgets and limits are alerts.** `settings.costBudget` opens one `cost_budget` incident at 50, 80 and
  100 percent of a month's budget; `settings.executionLimits` flags a run `runaway` and opens one
  `runaway_execution` incident. Neither refuses a report or stops an agent.

## Operations

| Route | Answer |
|---|---|
| `GET /health` | `200 { "ok": true }` whenever the process is serving. It touches nothing |
| `GET /ready` | `200 { "ok": true, "checks": { "datastore": "ok" } }` when the datastore answers within 2.5 seconds; otherwise `503 { "ok": false, "checks": { "datastore": "unavailable" } }` with `Retry-After: 5`. The result is kept for 5 seconds. No host, project or error text is returned |
| `GET /healthz` on the gateway | `200 { "ok": true }` |

The API writes one JSON line per request to stdout when deployed (`AA_REQUEST_LOG=true` or `false`
overrides the default, which is off on the emulators): `severity`, `message: "request"`, `correlationId`,
`method`, `route` (as declared, for example `/agents/:id`, never the path or query as sent), `status`,
`durationMs`, `principal` (`user`, `machine` or `none`), `orgId`, `agentId`, `credentialId`, `uid` and
`errorCode`. It never contains a key, a token, a header, a body or a query string. Unexpected errors are
logged as `message: "unhandled"` with the same correlation id; the caller receives only
`500 INTERNAL`.

`PATCH /org` with a `retentionDays` lower than the current value needs the owner role and a recent
sign-in (`403 FORBIDDEN` for an admin, `403 RECENT_LOGIN_REQUIRED` otherwise); raising it does not. The
activity entry records the old and new value.

`POST /webhooks/stripe` answers a refused webhook with `400 VALIDATION_FAILED` and one fixed message; the
reason is in the server log only.

Incidents of kind `observed_risk` carry `alerted` (the most serious level people were told about:
`severity`, `amountMinor`, `at`) and, in `assessment`, `sampleAmountMinor` and `sampleCurrency` beside
`sampleEventId`. See ALERTS.md for when an open incident alerts again.

Reason codes for decisions (`LIMIT_EXCEEDED`, `CAP_EXCEEDED`,
`EXPORT_RESTRICTED`, `AGENT_SUSPENDED` and the rest) are listed in `packages/contracts/src/errors.ts`.

## Routes

### Public

| Method | Path | Caller | Permission | Purpose |
|---|---|---|---|---|
| GET | `/health` | none |  | Liveness check. |
| GET | `/ready` | none |  | Readiness check: 200 when the service can reach its datastore, 503 when it cannot. |
| GET | `/plans` | none |  | Plans and limits. |
| GET | `/public/agents/:ref` | none |  | Sanitized public verification record, if the owner published one. |

### Reports

| Method | Path | Caller | Permission | Purpose |
|---|---|---|---|---|
| GET | `/report-links/:orgId/:reportId/:format` | none |  | Download a report file with a five-minute signed link. |
| POST | `/reports` | member | `reports.export` | Generate an evidence report as JSON, CSV and PDF. |
| GET | `/reports/:id/files/:format` | member | `reports.export` | Download a report file. |
| POST | `/reports/:id/links/:format` | member | `reports.export` | Create a five-minute download link for a report file. |

### Account

| Method | Path | Caller | Permission | Purpose |
|---|---|---|---|---|
| GET | `/me` | signed in |  | The caller, their profile and their organizations. |
| POST | `/signup` | signed in |  | Create the first organization and its owner membership. |
| POST | `/invites/accept` | signed in |  | Accept an invitation sent to the caller’s verified email. |
| PATCH | `/me/preferences` | signed in |  | Notification preferences. |
| POST | `/me/delete` | signed in |  | Delete the caller’s account: memberships, profile and sign-in. Body `{ "confirm": "DELETE" }`. Needs a recent sign-in. `409 LAST_OWNER` while they are the only owner of an organization that still exists. |

### Organization

| Method | Path | Caller | Permission | Purpose |
|---|---|---|---|---|
| GET | `/onboarding` | member | `org.read` | Onboarding progress, read from what the server recorded: first agent, first key, first event from an agent key, first policy decision. |
| POST | `/feedback` | member | `org.read` | Send feedback about the product. Answers `201` with `{ id }`. Ten a day per person, then `429 RATE_LIMITED`. |
| POST | `/org/delete` | member | `org.suspend` | Delete the organization. Owner only, recent sign-in; body `{ "confirm": "<exact organization name>" }`. Keys stop working and members lose access at once; stored data is then removed in batches. |
| GET | `/overview` | member | `org.read` | Overview metrics for today in the workspace time zone. |
| GET | `/usage` | member | `org.read` | Plan, usage and limits. |
| PATCH | `/org` | member | `org.update` | Update organization settings, including the monthly cost budget (`costBudget`), per-run limits (`executionLimits`) and the organization’s own model prices (`modelPrices`). Budgets and limits alert people; they stop nothing. |
| POST | `/org/suspend` | member | `org.suspend` | Emergency suspension of every agent in the organization. |
| POST | `/org/resume` | member | `org.suspend` | Lift an organization suspension. Cancelled work is not replayed. |
| POST | `/invites` | member | `members.manage` | Invite a person by email. |
| DELETE | `/invites/:id` | member | `members.manage` | Revoke a pending invitation. |
| PATCH | `/members/:uid` | member | `members.manage` | Change a member’s role. |
| DELETE | `/members/:uid` | member | `members.manage` | Remove a member. |
| POST | `/notifications/read` | member | `org.read` | Mark notifications read. |

### Agents

| Method | Path | Caller | Permission | Purpose |
|---|---|---|---|---|
| POST | `/agents` | member | `agents.manage` | Register an agent. |
| GET | `/agents/:id` | member or key | `agents.read` | Read an agent. |
| GET | `/agents/:id/health` | member | `agents.read` | An agent’s health from the runs it reported: last seen, runs, failure rate, failures by kind, median and p95 duration over the last `windowDays` (at most 1,000 runs). |
| PATCH | `/agents/:id` | member | `agents.manage` | Update an agent or assign its policy. |
| POST | `/agents/:id/suspend` | member | `agents.suspend` | Suspend an agent. Pending approvals and queued work are cancelled. |
| POST | `/agents/:id/resume` | member | `agents.manage` | Resume an agent. Nothing cancelled is replayed. |
| DELETE | `/agents/:id` | member | `agents.suspend` | Delete an agent: its keys are revoked at once and it is marked `deleted`. Its audit history is kept. Repeating it changes nothing. |
| POST | `/agents/:id/public-profile` | member | `agents.manage` | Publish a sanitized public verification record, with consent. |
| DELETE | `/agents/:id/public-profile` | member | `agents.manage` | Revoke the public verification record. |

### Connections

| Method | Path | Caller | Permission | Purpose |
|---|---|---|---|---|
| GET | `/connectors` | member | `org.read` | The connector catalog: sandbox, supported and unavailable. |
| POST | `/connections` | member | `connections.manage` | Connect an agent to a catalog tool. |
| POST | `/connections/check` | member | `connections.manage` | Check that the gateway can reach each tool. |
| POST | `/connections/:id/disconnect` | member | `connections.disconnect` | Disconnect a tool. Pending work for it is cancelled. |

### Credentials

Issuing, rotating and revoking also need `credentials.manage.sandbox` or `credentials.manage.live` for the
key's environment, checked in the handler; live keys need a recent sign-in.

| Method | Path | Caller | Permission | Purpose |
|---|---|---|---|---|
| POST | `/credentials` | member | `credentials.read` | Issue a machine key. The key is in this response and nowhere else. |
| POST | `/credentials/:id/rotate` | member | `credentials.read` | Issue a replacement key and revoke this one. Optional body `{ expiresAt }`. |
| POST | `/credentials/:id/revoke` | member | `credentials.read` | Revoke a key. |

### Policies

| Method | Path | Caller | Permission | Purpose |
|---|---|---|---|---|
| POST | `/policies` | member | `policies.manage` | Create a draft policy. |
| POST | `/policies/simulate` | member or key | `policies.read` | Evaluate a policy document against example requests. Nothing is stored. |
| PUT | `/policies/:id/draft` | member | `policies.manage` | Save a draft. |
| POST | `/policies/:id/publish` | member | `policies.manage` | Publish the draft as a new version. |
| POST | `/policies/:id/rollback` | member | `policies.manage` | Publish an earlier version again as a new version. |

### Machine

| Method | Path | Caller | Permission | Purpose |
|---|---|---|---|---|
| POST | `/events/batch` | agent key |  | Report observed activity (monitoring only). |
| POST | `/actions/authorize` | agent key |  | Ask whether an action may run. Returns ALLOW, DENY or REQUIRE_APPROVAL. |
| GET | `/actions/:id` | API key |  | The current state of an action request. |
| GET | `/whoami` | API key |  | What the key is: its kind, environment and expiry, its agent and the organization’s status. Stores nothing. |
| POST | `/actions/:id/execute` | agent key |  | Execute an authorized action through the gateway. |

### Tool trust

Findings, not scores: see [tool trust](guides/TOOL-TRUST.md). The service never contacts an MCP server;
definitions are submitted to it and treated as untrusted text.

| Method | Path | Caller | Permission | Purpose |
|---|---|---|---|---|
| POST | `/mcp-servers` | member | `connections.manage` | Register an MCP server. Counted against the plan. |
| GET | `/mcp-servers` | member | `agents.read` | Registered MCP servers, newest first, paged. |
| GET | `/mcp-servers/:id` | member | `agents.read` | One server, its latest and approved snapshots, the diff between them and the findings. |
| PATCH | `/mcp-servers/:id` | member | `connections.manage` | Change the name or purpose. |
| POST | `/mcp-servers/:id/approve` | member | `connections.manage` | Approve the latest snapshot, with a reason. |
| POST | `/mcp-servers/:id/revoke` | member | `connections.disconnect` | Withdraw the approval, with a reason. |
| DELETE | `/mcp-servers/:id` | member | `connections.manage` | Delete the server and its snapshots. |
| POST | `/mcp-servers/:id/snapshots` | member or API key | `agents.read` | Submit the server’s tool definitions. Identical to the latest: nothing new is stored. Different from the approved ones: status `changed` and one incident. Body up to 512 kB. |
| GET | `/mcp-servers/:id/snapshots` | member | `agents.read` | Snapshot summaries, newest first, paged. |
| GET | `/mcp-servers/:id/snapshots/:snapshotId` | member | `agents.read` | One snapshot with its tool definitions, hashes and findings. |
| GET | `/mcp-servers/:id/diff` | member | `agents.read` | Compare two snapshots (`from`, `to`); by default the approved one with the latest. |

### Approvals

| Method | Path | Caller | Permission | Purpose |
|---|---|---|---|---|
| GET | `/approvals` | member | `approvals.read` | List approvals by status. |
| POST | `/approvals/:id/approve` | member | `approvals.decide` | Approve one held request, once, with a reason. |
| POST | `/approvals/:id/deny` | member | `approvals.decide` | Deny one held request, with a reason. |

### Activity

| Method | Path | Caller | Permission | Purpose |
|---|---|---|---|---|
| GET | `/activity` | member | `activity.read` | Events, newest first, filtered and paged. Each carries `evidence` and a derived `provenance` label. |
| POST | `/events/corrections` | member | `incidents.manage` | Append a correction entry that points at an event. |

### Executions

| Method | Path | Caller | Permission | Purpose |
|---|---|---|---|---|
| GET | `/executions` | member | `activity.read` | Runs agents reported, newest first, filtered and paged. Agent-reported: a run is the agent’s own account and nothing in it is enforced. |
| GET | `/executions/:id` | member | `activity.read` | One run: its totals, its events in time order as a timeline (at most 500), and the runs it started (at most 50), each with a `truncated` flag. |

### Costs

| Method | Path | Caller | Permission | Purpose |
|---|---|---|---|---|
| GET | `/costs` | member | `org.read` | Tokens and cost from the daily rollups, grouped by day, agent or model, split into reported and estimated, with the price table’s date and the month’s budget status. Estimates are not billing data. |

### Incidents

| Method | Path | Caller | Permission | Purpose |
|---|---|---|---|---|
| PATCH | `/incidents/:id` | member | `incidents.manage` | Acknowledge, assign, annotate, resolve or reopen an incident. |

### Developers

| Method | Path | Caller | Permission | Purpose |
|---|---|---|---|---|
| POST | `/console/authorize` | member | `console.test` | Send a test request as a sandbox agent, through the real authorization path. |
| POST | `/console/execute` | member | `console.test` | Execute an authorized test request through the sandbox gateway. |

### Billing

| Method | Path | Caller | Permission | Purpose |
|---|---|---|---|---|
| POST | `/billing/checkout` | member | `billing.manage` | Start hosted Checkout for a plan. Owner only. |
| POST | `/billing/portal` | member | `billing.manage` | Open the Customer Portal for this organization. Owner only. |
| POST | `/webhooks/stripe` | Stripe signature |  | Stripe webhook. The signature is verified on the raw request bytes. |

## Local-only routes

Under `/api/v1/dev`, and only when the server is using the emulators: `GET /inbox`, `POST /seed`,
`POST /reset`, `POST /clock`, and the stand-in checkout and billing portal pages. They do not exist in a
deployed environment.
