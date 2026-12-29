# Changelog

Notable changes to Accredited Agentic: the platform (API, gateway, dashboard, Firebase configuration), the
SDKs, the samples and the documentation. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow semantic versioning; while the
version is below 1.0 a minor release may change behaviour, and the entry says where.

Each SDK keeps its own complete changelog, and those are what the release tooling reads:
[packages/sdk-typescript/CHANGELOG.md](packages/sdk-typescript/CHANGELOG.md) and
[packages/sdk-python/CHANGELOG.md](packages/sdk-python/CHANGELOG.md).

## [0.2.0] - Unreleased

First distributable beta of both SDKs, with the server they target (API v1). Not published to npm or PyPI,
and not tagged. This entry is written from the working tree; nothing here has been independently reviewed.
How to move from 0.1.0: [docs/guides/MIGRATION-0.1-TO-0.2.md](docs/guides/MIGRATION-0.1-TO-0.2.md).

### Added

**Developer infrastructure (28 December 2026; local only, not deployed)**

- **Executions.** `aa.run(...)` groups an agent's steps into one execution with a timeline: tool calls,
  model calls, durations, retries and the kind of failure (model, tool, permission, infrastructure, invalid
  response, resource limit, application). Dashboard pages Executions and Execution detail; routes
  `GET /executions`, `GET /executions/:id`, `GET /agents/:id/health`.
- **Costs.** Token counts per model call; cost as reported by the agent or estimated from a dated price
  table, always labelled. Monthly budget with alerts at 50, 80 and 100 percent, per-run limits with a
  runaway alert, custom prices per model. Dashboard page Costs and a Settings tab; route `GET /costs`.
  Alerts only: nothing is blocked for reported activity.
- **Provider adapters** with no added dependencies: Anthropic and OpenAI clients in both SDKs, and a
  LangChain callback handler for Python. Run limits (`maxToolCalls`, `maxDurationMs`) that stop further
  wrapped calls locally.
- **Command-line tool `aa`** (`packages/cli`): `login`, `init`, `status`, `send-test`, `validate`, `test`,
  `scan`, `mcp check`, `mcp snapshot`, with `--json` and exit codes for CI.
- **Agent tests**: policy tests against the real engine, and behavior tests with simulated tools,
  including instructions injected into tool results.
- **Policy templates** for seven kinds of agent.
- **Tool trust for MCP servers**: register a server, record its tool definitions, read twenty static
  findings, approve, and be alerted when definitions change. Route family `/mcp-servers`; `GET /whoami`.

**SDKs (TypeScript and Python)**

- Error categories on `AccreditedError` (`category`, `retryable`, and `retryAfterMs` / `retry_after_ms`).
- Outcome helpers: `isExecuted`, `isUncertain`, `requireExecuted` (Python: `is_executed`, `is_uncertain`,
  `require_executed`, and `ActionState.executed`, `.uncertain`, `.require_executed()`), and
  `isAccreditedError` in TypeScript.
- `Retry-After` on a 429 or 503 is honoured, up to `maxRetryAfterMs` / `max_retry_after_ms` (default 10 s).
- `allowInsecureHttp` / `allow_insecure_http` option.
- `observe` accepts your own event id.
- `VERSION` and `API_VERSION` exports and an SDK `User-Agent`.
- `init()` works without arguments: the key is read from `AA_API_KEY` and the address from `AA_BASE_URL`,
  then defaults to the hosted service (`DEFAULT_BASE_URL`, `https://accreditedagentic.web.app`). An option
  that is passed still wins.
- `client.wrap(tool, action, fn, { describe, attempts })` reports every call of a function (Python: also
  a decorator; `async` functions stay `async`). One event per call; arguments are never sent unless
  `describe` returns them. Monitoring only.
- TypeScript: a CommonJS build next to the ES module, each with type declarations.
- Python: `base_url` may end in `/api/v1`; observed events are fitted to the server's limits before
  queueing.

**API and gateway**

- Optional expiry for agent and developer keys: `expiresAt` on `POST /credentials` and on
  `POST /credentials/:id/rotate` (`null` removes it). An expired key answers `401 CREDENTIAL_EXPIRED`.
- `401` answers for a key carry `details.reason` (`unknown_key`, `revoked`, `expired`) and a
  `WWW-Authenticate: Bearer` header.
- `429 RATE_LIMITED` carries a `Retry-After` header, from the API and from the MCP gateway.
- `GET /ready`: readiness (can the service reach its datastore), next to `GET /health`.
- `GET /activity` entries carry a derived `provenance` label: `gateway_verified`, `human_decision`,
  `agent_reported` or `system_record`.
- Observe and alert: reports sent with `observe` are checked by deterministic rules after they are stored
  and can open an incident of kind `observed_risk` and notify members. New reason codes
  `OBSERVED_OUTSIDE_POLICY`, `OBSERVED_FAILURE`, `OBSERVED_FLAGGED`. See docs/ALERTS.md.
- Optional AI reviewer for flagged reports. Off unless the operator configures a Claude API key **and** an
  owner or admin turns it on for the organization (`PATCH /org { "aiReview": true }`). Text is filtered
  for secrets and personal data patterns before it is sent; per-organization daily request and token
  limits; each finding records model, prompt version, provider request id and a status that says why when
  no verdict came back. Run only against stubbed provider responses so far.
- Each incident records how its alert was delivered (in-app, email sent, failed, uncertain, suppressed).
  An hourly cap on alert email per organization (`AA_MAIL_ORG_HOURLY_CAP`).
- One structured log line per API request when deployed (`AA_REQUEST_LOG`): route, status, duration and
  ids. No credential, body or query string.
- New reason code `CREDENTIAL_EXPIRED`.

**Samples and documentation**

- Seven sample agents under [samples/](samples/README.md) that use the SDK as an installed package: basic
  TypeScript, basic Python, MCP client, spending restriction, human approval, observe-only, enforced
  gateway; plus policy examples checked with `POST /policies/simulate`.
- `scripts/sdk-dx-check.mjs` times the path from an empty project to the first enforced and monitored
  action using the packed tarball and the built wheel, and runs every sample with pass or fail.
- Developer guides under [docs/guides/](docs/guides/README.md), [docs/TRUST.md](docs/TRUST.md),
  [SECURITY.md](SECURITY.md), [KNOWN-LIMITATIONS.md](KNOWN-LIMITATIONS.md) and this file. The web app
  serves the guides, `docs/TRUST.md`, `docs/API.md`, `KNOWN-LIMITATIONS.md`, this file and the SDK READMEs
  publicly at `/docs`, so what is written in them is published with every deployment of the site.

**Release and operations**

- Release tooling (`npm run release:*`), release and deploy workflows, monitoring definitions under
  `infra/monitoring/`, RELEASE-PROCESS.md and
  OPERATIONS-RUNBOOK.md.

**Public developer alpha**

- A **Get started** page in the dashboard (`/dashboard/get-started`): creates the first agent and its key,
  shows install and run snippets for TypeScript or Python, and shows the first event when it arrives.
- A **Feedback** dialog in the dashboard (bug, integration, feature, docs, security, general).
- Organization deletion by the owner (confirmed by typing the organization's name) and account deletion,
  in **Settings**. Usage is shown in **Settings**.
- Guides: [What is Accredited Agentic](docs/guides/OVERVIEW.md) and
  [Account and data](docs/guides/ACCOUNT-AND-DATA.md); Getting started now leads with a five-minute path
  using `init()` and `wrap`. `/llms.txt` on the site gives integration instructions for AI coding agents.
- Repository files for outside contributors: `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, issue templates and
  a pull request template. Drafts of alpha terms and a privacy notice in `docs/legal/`, not reviewed by a
  lawyer and not in force.

### Changed

**May affect existing SDK callers**

- Plain `http://` is refused unless the host is this machine. `init` throws `CONFIG`.
- Redirects are never followed; a 3xx throws `REDIRECT`. The TypeScript SDK used to follow them, and the
  Python SDK used to report `HTTP_ERROR`.
- `baseUrl` and `apiKey` are validated (no credentials, query or fragment in the URL; no spaces or line
  breaks in the key).
- TypeScript: an action answer with an unknown `decision` or an empty `status` throws `INVALID_RESPONSE`.
- A 2xx event-batch answer without a count throws `INVALID_RESPONSE` and the batch is kept.
- Python: a 2xx answer that is not a JSON object is retried before `INVALID_RESPONSE` is raised.
- `flush()` counts events the server rejected in `dropped`.
- Error messages are cut to 500 characters and the API key is removed from them.

**Server**

- A refusal for the wrong kind of credential on a route is always `401 UNAUTHENTICATED`, is decided before
  the key is looked up, and counts against the caller's address in the rate limiter, as does a failed
  member sign-in.
- Key rotation takes an optional body. The replacement keeps the old key's lifetime unless a new expiry is
  given.
- The key is checked again inside the decision transaction, so a key revoked or expired a moment earlier
  is refused.
- The plan's agent limit is enforced inside the registration transaction against a counter, so concurrent
  registrations cannot both take the last place.
- A tool answer with no content and no structured content is recorded as an unknown outcome, not success.
- The retention job also removes failed review-queue entries, expired counters, old mail records, and the
  AI reviewer's sentence on an incident once the organization's retention period has passed.
- Cloud Functions have instance ceilings and are not retried by the platform; each background job logs one
  structured line when it fails.
- Firestore rules: the review queue, counters, mail records and operational counters have no client access.

**Samples**

- `samples/purchasing-agent/purchasing.mjs` uses the shared `samples/local-admin.mjs`. Copy the whole
  `samples` folder, not one file.
- SDK-QUICKSTART.md is now the short form of
  [docs/guides/GETTING-STARTED.md](docs/guides/GETTING-STARTED.md).

### Fixed

- Python SDK: a 2xx action answer with no `decision` (for example `{}`) was returned as an `ActionState`
  with an empty decision. Code that tested `decision != "DENY"` would have gone ahead. It now raises
  `INVALID_RESPONSE`.
- TypeScript SDK: a redirect could carry the API key to another address.
- TypeScript SDK: a timeout while the answer body was arriving surfaced as `INVALID_RESPONSE`; it is
  `TIMEOUT`.
- Python SDK: an `eventId` in a dict passed to `observe` was replaced by a generated one.

### Security

- Alerts: a rules finding (reported failure, large amount, sensitive action) is emailed even when the AI
  reviewer judges it routine; the reviewer can raise an alert, never quieten one. An open incident alerts
  again when a later report is more severe or ten times larger, and never drops in severity. "Would have
  needed approval" and "would have been refused" are separate incidents.
- Spend caps: an `ALLOW` made in an earlier cap window is re-checked against the current window when it
  runs. `execute` can answer `CANCELLED` with `CAP_EXCEEDED`.
- An unconfirmed request is not tried again after the agent or organization is suspended, the key revoked
  or expired, the connection removed or narrowed, or the policy changed to refuse it.
- Every non-read action carries an idempotency key to the tool.
- Key rotation is atomic: concurrent rotations of one key issue exactly one replacement.
- `resourceId` and `recipient` containing control characters or line breaks are refused
  (`400 VALIDATION_FAILED`); email subjects are stripped of them.
- Email is bounded per organization: 30 alert emails and 60 approval emails an hour, 20 invitations a day
  and 20 pending. Invitation subjects are fixed.
- Lowering `retentionDays` needs an owner who signed in recently, and the audit entry records both values.
- A deployed runtime ignores emulator settings; the deploy scripts and the web build refuse them.
- The request log holds a hash of the caller's address, not the address.
- SDKs: ids that are empty, `.` or `..` raise `INVALID_ID`; answers over 2 MiB are refused. Python: proxy
  environment variables are ignored unless `trust_env=True`, and `timeout_ms` is a total deadline after
  connect.
- See "Changed" for the transport changes (no plain `http://` to other hosts, no redirects) and the
  credential changes (expiry, uniform refusals, rate limiting of failed sign-ins).
- No external security review, penetration test or audit has been performed. See
  [KNOWN-LIMITATIONS.md](KNOWN-LIMITATIONS.md) and docs/THREAT-MODEL.md.

### Not in this release

- Published packages. Install from a tarball or wheel built in this repository.
- Registering an agent from an SDK. A person does it in the dashboard or with the member API.
- An MCP helper inside the SDKs. Use a standard MCP client against the gateway.
- Connectors to real tools. Sandbox tools only.

## [0.1.0]

Internal alpha, used only inside this repository: the platform on local emulators with sandbox tools, the
TypeScript and Python SDKs (`init`, `authorize`, `getStatus`, `execute`, `waitForOutcome`, `observe`,
`flush`, `close`), the model registry, and the SDK validation suite. See PROGRESS.md and
SDK-TEST-REPORT.md.
