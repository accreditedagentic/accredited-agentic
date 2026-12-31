# Known limitations

What Accredited Agentic 0.2.0 (free developer alpha) does not do, has not been shown to do, or does only in a
narrow form. Consolidated from SDK-TEST-REPORT.md ("Not implemented", "Not run",
"Remaining risks"), PROGRESS.md ("Known limitations", "Not verified") and
docs/THREAT-MODEL.md ("Not covered"). Where those documents and this one disagree,
check the code; then fix whichever is wrong.

## 1. The enforcement boundary

- **Only actions routed through the gateway are enforced.** `authorize` then `execute`, and MCP tool calls
  to the gateway, are checked against the policy and run with a tool credential the gateway holds. An
  agent that holds its own credential for a tool can call the tool directly; the gateway neither sees nor
  stops that.
- **`observe` and `wrap` prevent nothing.** `wrap` calls `observe` for each call of a function. Either
  way it is the agent's own report. An agent can leave an action out or
  misreport it. Reported events are labelled `agent_reported` and are never shown as confirmed.
- **`authorize` alone changes nothing at the tool.** If your code calls the tool itself after an `ALLOW`,
  the policy was consulted but not enforced.
- **Suspension takes effect on the next request.** It cancels pending approvals and queued work. It does
  not stop the agent's own process and cannot recall work a tool has already started.
- **The gateway trusts the tool's answer.** A money action counts as done only with a receipt; without one
  the state is `UNKNOWN`. For other actions a non-error answer is taken at the tool's word. A tool that
  lies about a receipt defeats reconciliation.
- **Splitting.** Each request is judged on its own amount. Only a `cap` on a rule limits the total over a
  day, week or month.
- **Prompt injection and model behaviour are not inspected.** The platform limits what an agent can do
  through the gateway whatever the agent was told. It does not read prompts or outputs.

## 2. Not implemented

- **Executions, costs and tool trust are reports, not controls.** Runs, tokens, costs and failure kinds are
  what the agent says about itself. Budgets, runaway limits and tool-definition changes raise alerts; the
  server blocks nothing. The SDK's run limits stop only calls that go through `wrap`, `wrapModel` or an
  adapter inside that run.
- **Cost estimates cover Anthropic models only**, from a table dated 3 November 2026, and are never billing
  data. Other models show tokens and no cost unless the organization sets a price. Cached input tokens are
  priced only with an organization price. OpenAI counts cached tokens inside input tokens and Anthropic
  does not; both are passed through as reported.
- **Provider adapters are tested against stand-in clients.** Only the Anthropic TypeScript adapter was run
  against the real package, once, by hand. Streaming calls report duration and model but no tokens.
- **Tool-trust findings are English pattern checks.** They are easy to evade and produce false positives.
  A snapshot is whatever the submitting machine says the server returned; it is not verified.
- **The command-line tool has no member sign-in.** Listing agents, reading the activity log, publishing
  policies, suspending and reports are done in the dashboard; those commands say so and exit.
- **No shared threat intelligence.** There is no advisory feed, no community submissions and no network of
  participants. None is claimed.
- **No replay of recorded executions, no anomaly detection on spend, no signed agent identity.**
- **Real tool connectors.** Only sandbox tools exist (`sandbox_billing`, `sandbox_email`, `sandbox_crm`,
  `sandbox_purchasing`), served by a bundled tool server with fictional data. No connector to a real
  product is built, and an organization cannot point the gateway at its own URL.
- **Published packages.** The TypeScript SDK is on npm as `@accreditedagentic/sdk`. The Python SDK is not on
  PyPI yet: it is installed from the wheel the site serves under `/sdk/`.
- **Agent registration from the SDK.** A person registers an agent, publishes its policy and issues its
  key, in the dashboard or through the member API.
- **An MCP helper in the SDK.** Agents use a standard MCP client against the gateway.
- **Event types beyond four.** `action.attempted`, `action.completed`, `action.failed`, `custom`. There
  are no dedicated types for model requests, model responses or tool-call phases.
- **Durable telemetry.** Queued `observe` events live in memory and are lost if the process is killed or
  exits without `close()`.
- **Key scopes.** A key is bound to one organization, one agent and one environment (sandbox or live).
  There are no finer scopes. Check [docs/guides/AUTHENTICATION.md](docs/guides/AUTHENTICATION.md) for the
  state of key expiry.
- **Multi-factor sign-in.** Needs Identity Platform, which is not enabled.
- **App Check.** The code path exists and is off.
- **Tamper-evident audit log.** Events are append-only through the API and the security rules. Someone with
  direct database access as project owner can change them. No hash chain or external anchoring is built.
- **A list-incidents or list-agents route in the member API.** The dashboard reads those through
  Firestore with security rules. The member API has activity, approvals and the write operations.
- **Selective deletion.** An owner can delete a whole organization, and a person their own account, in
  **Settings** (new in the alpha; see [docs/guides/ACCOUNT-AND-DATA.md](docs/guides/ACCOUNT-AND-DATA.md)).
  There is no way to delete one event, one request or one agent: retention deletes by age on a schedule.
  Deleting does not recall email already delivered or text already sent to the AI provider.
- **A service-level commitment.** The hosted alpha is for monitoring with test data and for trying
  enforcement against the sandbox tools. It has no uptime or support commitment and no configured
  backups, and it may change or end.

## 3. Not verified

- **Independent review.** No penetration test, code audit or compliance assessment. No certification is
  held or implied by the product name or the seal artwork. The one security review on record
  (SECURITY-REVIEW.md, 27 December 2026) was carried out inside the project by an AI
  agent that had not written the code. It read source and ran tests on the local emulators; it did not
  test the deployed service, and it is not a substitute for an assessment by an outside party, which is
  still outstanding. Its findings and their status are in that file.
- **Real Firestore concurrency.** The transaction-dependent guarantees (one-time approval use, budget
  reservation, single dispatch) are tested on the Firestore emulator, whose behaviour under contention
  differs from production.
- **The AI reviewer.** It has run against the real Claude API on the hosted project for one test
  organization (28 December 2026) and returned a verdict. The quality of its judgments has not been
  evaluated on real workloads. See docs/ALERTS.md.
- **Email through Resend.** The key is bound on the hosted project, but no message to a real inbox has been
  confirmed: the only recipients so far were test accounts on a reserved domain.
- **Stripe.** Billing has run only against a local stand-in, not Stripe test mode.
- **Platforms.** Development and tests ran on macOS with Node 20 and Python 3.11 (unit tests also on
  3.9 and 3.14). Nothing has been run on Linux or Windows. The record of what was run is
  `docs/COMPATIBILITY.md` in the repository.
- **Load.** Only local benchmarks against emulators. No sustained or production-shaped load test.
- **Outside developers.** Nobody outside the project has followed the onboarding. The measured
  onboarding time is machine time only.
- **CI.** Check RELEASE-PROCESS.md for whether the workflow has run on a remote.

## 4. Operational limits

- **Rate limits** are counted per instance in memory, so with up to 10 instances of a function the
  effective limit can be up to ten times the configured one. Shared counters (`AA_RATE_SHARED=true`) are
  fixed one-minute windows in Firestore and fail open if Firestore is unreachable. There is no edge
  protection.
- **Per-address limits rest on an unverified assumption.** Limits for unauthenticated and failed-sign-in
  requests are keyed on the caller's address, which the server takes from one proxy hop
  (`trust proxy` = 1). That is right when a function is called directly. Behind the Firebase Hosting
  rewrite the address seen may be one of a few edge nodes; if so, all such traffic through Hosting shares
  a few buckets and one abusive caller can use up the allowance for everyone. Which of the two holds on
  the hosted site has not been checked.
- **One runtime identity.** When deployed, every function runs as the project's default service account.
  The public API function is not given the tool credential or the Claude API key in its environment, but
  nothing at the identity level stops code in it from reading them from Secret Manager. Dedicated accounts
  per function group are documented in RELEASE-PROCESS.md and not set up.
- **Dispatch delay when deployed.** Dispatch runs from a Firestore trigger and a one-minute sweep, so a
  retry can be up to a minute late.
- **The sandbox tool ledger is in memory** and is lost on a restart or cold start. It is also **one
  ledger for every organization**: the fictional invoices and receipts are shared, so a sandbox refund by
  one organization reduces what another can refund on the same invoice and shows in its `invoice.read`
  result. Only fictional data is involved; do not read anything about tenant isolation of a real connector
  from it.
- **Backups and monitoring.** See OPERATIONS-RUNBOOK.md and
  docs/DEPLOYMENT.md for what is configured. Historically: none.
- **Spend caps count held requests.** A request waiting for approval reserves budget, so repeated runs of
  a sample can turn a later `REQUIRE_APPROVAL` or `ALLOW` into `DENY / CAP_EXCEEDED` until a person
  decides them or the window rolls over.
- **An unused `ALLOW` does not expire.** Its budget hold stays counted in the window it was made in. When
  it runs in a later window it is re-checked against that window and cancelled if it no longer fits. A
  limit lowered inside the same window is not re-checked against holds already made.
- **No periodic reminder for an incident left open.** An open incident alerts again only when a later
  report is more severe or ten times larger.
- **No cap on how many approvals one agent can have pending.** Approval email is capped per organization
  per hour; the requests themselves are not.
- **A shortened retention period takes effect at the next nightly run**, with no waiting period.
- **If the hourly mail counter cannot be reached, the email is sent anyway** and a warning is logged.
- **Execution is at most once, not exactly once.** A request is dispatched under a lease with one
  idempotency key and a receipt lookup before any retry. When a tool does not confirm, the state is
  `UNKNOWN` until reconciled; it is never reported as success.

## 5. Redaction limits

- SDK redaction removes `params` entries **by key name** (`secret`, `token`, `password`, `authorization`,
  `apiKey`, `credential`, `prompt`, `reasoning`, `cookie`). A secret inside `summary`, or inside a value
  under an ordinary key, is sent as written. Use the `redact` hook for anything stricter.
- The server keeps only the allowlisted evidence fields for a catalogued action. For uncatalogued
  (free-form) reports it keeps a generic set.
- When the AI reviewer is configured and an organization has turned it on, the tool, action, amount,
  summary and rule flags of **flagged** reports are sent to the Claude API after a pattern-based filter
  (emails, card-like numbers, keys, tokens, long opaque strings). The filter is a reduction, not a
  guarantee: it recognizes shapes, not meaning. A person's name, a phone number, a postal address or
  business detail written as ordinary words in a summary (up to 160 characters of it) matches no pattern
  and reaches the provider. See [docs/TRUST.md](docs/TRUST.md).
- **Alert email carries the agent's own text.** An alert email contains the alert's title and summary,
  which include what the agent reported and, when the AI reviewer is on, the reviewer's note. That content
  goes to the mail provider (Resend) and stays in recipients' mailboxes.

## 6. Product and legal

- The privacy and terms pages in the web app are drafts and have not had legal review.
- Plan prices and limits are launch assumptions.
- The public "verification record" for an agent states only that it was self-registered. Registration
  proves nothing about the agent and no seal is issued.
- The hosted alpha is at `https://accreditedagentic.com`. The 0.2.0 SDKs default to
  `https://accreditedagentic.web.app`, the Firebase Hosting address of the same service, when `AA_BASE_URL`
  is not set.
- The SDKs, the command-line tool, the samples and the guides are licensed under Apache-2.0 and published at
  `https://github.com/accreditedagentic/accredited-agentic`. The platform itself (API, gateway, dashboard,
  rules) is not open source.
- The alpha terms and privacy notice in `docs/legal/` are drafts, not reviewed by a lawyer and not in
  force.
- **The guides are public.** The web app bundles the Markdown files under `docs/guides/`, `docs/TRUST.md`,
  `docs/API.md`, this file, `CHANGELOG.md` and the two SDK READMEs and serves them at `/docs` to anyone,
  signed in or not, on every deployment of the site. Treat everything written in those files as published:
  no internal addresses, account names, credentials or customer detail.
- **Model Registry wording.** The registry pages describe models as "independently reviewed" and downloads
  as "verified". The review is this service's own automated pipeline, the registry has only run locally
  with synthetic models, and none of it is deployed. The home page says so while no version has been
  reviewed; the rest of that wording is awaiting the owner's decision.

## Agent Directory, model catalog and evaluations

- **Off by default.** The directory, the catalog and scheduled discovery do nothing until an administrator enables them. Nothing has been ingested into the hosted project.
- **A directory listing is a software project found in public sources.** It is not an agent that Accredited Agentic has registered, monitored or evaluated unless the listing says so. Discovery reads GitHub, npm and PyPI only.
- **The directory misses projects and cannot always say what kind a project is.** In the measured run about 41% of listings had no kind, and some well-known agent projects fell below the relevance gate.
- **A catalog entry is the provider's metadata.** No file of a catalog-only model has been downloaded, hashed or scanned. A licence class describes the declared licence; the licence text has not been read.
- **No behavioural evaluation has been run.** The framework and its suites exist; no model has been evaluated with them. The suites are small and self-written, and no evaluation can show the absence of hidden behaviours.
- **A valid report signature shows who issued a report and that it is unchanged.** It does not show the model is safe. Reports have only been signed with a local development key.

## Tool Registry

Built and tested on local emulators. Not deployed and not switched on.

- **An assessment is static analysis of one package file.** Nothing is run. It cannot see what a server does
  at run time, what its dependencies do, or what a remote service does with a request. A finding says the
  code is able to do something, not that it does so or that doing so is harmful.
- **"Not found" is limited to the analyzed files**, and is only stated for capabilities reached through a
  small set of well-known APIs. For the rest, no evidence is reported as unknown. Unknown and not assessed
  never mean "no".
- **The rules are wrong sometimes.** On six hand-written packages they give no false result, but those were
  written by the authors of the rules. The first run on 42 real packages produced wrong findings that were
  then corrected. Error rates on real packages have not been measured against independent ground truth.
- **No sandbox testing and no human review.** Evidence levels L2 and L3 are defined and nothing reaches them.
- **Python analysis is lexical**, not a full parse. JavaScript and TypeScript are parsed with the TypeScript
  compiler. Minified or bundled code, very large single files and code loaded by a computed name reduce
  coverage, and the assessment says so when that happens.
- **Tool definitions are read from source.** They may differ from what the running server lists.
- **Publisher, name, description and license are as the package registry gives them.** None is verified.
- **Most listed servers cannot be assessed.** Of 112,496 MCP Registry entries read on 30 December 2026,
  80,982 are remote-only or use a package type the scanner does not read.
- **Signatures prove origin and integrity, not correctness.** No production signing key exists yet; the
  local development key's signatures prove nothing.
- **Nothing is enforced.** The policy helpers and `aa tools audit` evaluate a policy you write and return an
  outcome. The MCP gateway does not read registry findings.
- **No popularity data.** The registry collects no download or usage counts.

