# Trust

What Accredited Agentic protects, what it does not, and what evidence it produces. Written for someone
deciding whether to rely on it.

**Status.** Pre-release beta (0.2.0, unreleased). **Not SOC 2 certified. No external audit, penetration
test or compliance assessment has been carried out.** Everything below is the project's own description
of the code and its own tests. See [KNOWN-LIMITATIONS.md](../KNOWN-LIMITATIONS.md) for the full list of
gaps and THREAT-MODEL.md for threats and controls.

## What it protects

For actions that go **through the gateway**:

1. An action the published policy does not allow is not forwarded to the tool.
2. An action that needs approval runs at most once, only as approved, and only while the things it
   depended on (key, agent, organization, connection, policy version, expiry) are still true.
3. One organization cannot read or change another's data through the API or through Firestore.
4. Recorded events cannot be edited, or deleted one by one, through the API or by a browser. They are
   removed only by the retention schedule or when an owner deletes the whole organization.
5. Agent keys and tool credentials are not returned to browsers and are not written to events or logs.

Each of these has tests on the local emulators. None has been verified by an outside party, and the
transaction-dependent ones have not been exercised under production Firestore contention.

**Review status.** One security review exists: an internal one, carried out on 27 December 2026 by an AI
agent that had not written the code, by reading the source and running tests on the local emulators. Its
findings, and which are fixed, are in `SECURITY-REVIEW.md` at the root of the repository. It is not an
independent assessment. No external penetration test or audit has been done; one is outstanding.

## What it does not protect

- **Anything an agent does outside the gateway.** An agent with its own tool credential is not
  constrained. This is the most important limit of the product.
- **The truth of agent-reported events.** `observe` and `wrap` record what the agent chose to say.
- **Prompt injection, model behaviour, or the content of prompts and outputs.**
- **A compromised approver or owner account.** There is no multi-factor sign-in.
- **A compromised or dishonest tool.**
- **An insider with direct database access.** The event log is append-only through the product, not
  tamper-evident.
- **Abuse by volume, beyond a basic limit.** Request limits are counted per running instance unless the
  operator sets `AA_RATE_SHARED=true`, so the effective limit grows with the number of instances (up to
  10 per function), and the shared counter lets requests through if the database is unreachable. Limits
  keyed on the caller's address assume the address the server sees is the caller's; behind the Hosting
  front end that has not been verified, and if it is an edge node's address many callers share one
  allowance. There is no edge protection in front of the service.
- **Isolation inside the sandbox tool server.** The bundled sandbox tools keep one ledger of fictional
  invoices and receipts for all organizations. One organization's sandbox refunds are visible in
  another's sandbox results. No real data is involved, and it says nothing either way about a real
  connector, of which there is none.

## Agent identity

- An agent is a record a person creates in an organization. It gets a readable reference (`AA-10481`).
- Registration is **self-registration**. Nothing about the agent is checked, its `verification` field is
  `self_registered`, and no seal or badge is issued. The seal artwork in the web app is example artwork.
- An agent proves who it is with an API key bound to that one agent, one organization and one environment
  (sandbox or live). Whoever holds the key is the agent as far as the platform can tell.
- A public verification record is off by default, needs the owner's explicit consent, publishes only a
  sanitized subset (name, organization, reference, scope, expiry), and expires.

## Gateway enforcement

- The policy is evaluated on the server by a deterministic function: same policy and request, same
  answer. No model is involved in a decision. Anything the policy does not clearly cover is refused.
- The decision, the dispatch and the tool's answer are recorded as separate facts.
- Before dispatch the gateway re-checks the key, agent, organization, connection, policy version and
  expiry, and a binding hash over the approved request.
- Execution is **at most once**. If the tool does not confirm, the state is `UNKNOWN`, never success.
- The gateway only talks to tools from a fixed catalog. Today that catalog holds sandbox tools only.

Details: [guides/SECURITY-ARCHITECTURE.md](guides/SECURITY-ARCHITECTURE.md), ARCHITECTURE.md.

## Credential management

| Credential | Storage | Lifecycle |
|---|---|---|
| Agent and developer API keys | Shown once at issue. Only a SHA-256 hash is stored, in a collection no client can read | Issued, rotated and revoked by a person with the right role. See [guides/AUTHENTICATION.md](guides/AUTHENTICATION.md) |
| Tool credentials | In the gateway service's environment (Secret Manager when deployed). Never in Firestore, never in an API response | Set by the operator at deployment |
| Member sign-in | Firebase Authentication | Email and password. No multi-factor sign-in |
| Stripe, mail, link-signing and Claude API secrets | Secret Manager when deployed | Set by the operator. See DEPLOYMENT.md |

Each function is given only the secrets it needs in its environment. On the hosted project all functions
still run as one Google service account, so that separation is by configuration and not by identity: code
running in one function could ask Secret Manager for a secret meant for another. Separate runtime accounts
per function group are described in the release process document and have not been set up.

## Data handling

What is stored, per organization, in Cloud Firestore (Google Cloud; the hosted database is in the `nam5`
multi-region, United States; the API and jobs run in `us-central1`):

- Members: email, display name, role.
- Agents: name, stated purpose, provider, model version, status.
- Policies and every published version.
- Gateway requests: tool, action, resource reference, recipient, amount, currency, reason, the
  allowlisted parameters for that action, the decision, the approval and the tool's receipt.
- Agent-reported events: type, tool, action, resource reference, a summary of at most 160 characters,
  amount, and flat parameters after redaction.
- Incidents, notifications, reports (files in Cloud Storage), usage counters.
- Feedback sent from the dashboard: its kind, the message, the page it was sent from, and the sender's
  email address only if they agreed to be contacted.

What is not stored: API keys (hash only), tool credentials, prompts or model outputs (unless an agent puts
them in a `summary` or a parameter value itself), and the tool's full response (only allowlisted result
fields are kept).

Redaction is by parameter **key name** in the SDK and by an allowlist of fields per action on the server.
It does not scan free text. Do not put secrets or personal data in `summary` or `reason`.

Service providers that process data when the corresponding feature is configured: Google Cloud and
Firebase (hosting, database, authentication, storage), Stripe (billing), Resend (notification email), and
Anthropic (the AI reviewer, below).

## Third-party AI model usage (the AI reviewer)

- **Opt-in at two levels.** It runs only when the operator configures a Claude API key
  (`AA_ANTHROPIC_API_KEY`) **and** an owner or admin turns it on for their organization (recorded with who
  and when). Without both, only deterministic rules run and nothing is sent to a model provider. No key is
  set on the hosted project at the time of writing.
- **What is sent.** Only reports that a rule has already flagged, batched per agent: the agent's name and
  stated purpose, and for each flagged report its type, tool, action, amount and currency, summary and
  the rule flags. Parameters, resource references, member data, keys and policy documents are never sent.
- **Redaction.** Before sending, the text fields pass through a pattern-based filter that replaces email
  addresses, card-like and identity-like numbers, keys, tokens, passwords, long opaque strings and URL
  query strings. It is a reduction, not a guarantee. Free text that matches no pattern reaches the model:
  the filter recognizes shapes, not meaning, so a person's name, a phone number, a postal address or
  business detail written in ordinary words in a summary is sent as written.
- **What the model can do.** Return a verdict (`none`, `medium`, `high`) and one sentence, validated
  against a schema. It has no tools, cannot act, cannot change a policy decision, and cannot dismiss a
  hard policy finding.
- **Limits.** Per-organization daily limits on requests and tokens. A timeout, error, refusal, invalid or
  missing verdict is recorded with its reason, never as a clean result.
- **Attribution and retention.** A finding records the model, the prompt version, the provider's request
  id and the time. The model's sentence is removed once the organization's retention period has passed.
- **Partly verified.** The request has run against the real Claude API on the hosted project for one test
  organization and returned a verdict. The quality of its judgments has not been evaluated.

Details: ALERTS.md, [guides/AI-REVIEWER.md](guides/AI-REVIEWER.md).

## Retention

- Agent-reported events are kept for the plan's history window (7, 90 or 365 days).
- Gateway records are kept for the organization's retention setting (30 to 2,555 days), never shorter
  than the plan window.
- Deletion by age is done by a scheduled job on the server, once a day. Nothing in the dashboard deletes a
  single event.
- An owner can delete a whole organization, and a person their own account, in **Settings**. See
  [guides/ACCOUNT-AND-DATA.md](guides/ACCOUNT-AND-DATA.md) for what that does and does not remove.
- Backups: see DEPLOYMENT.md for what is configured.

## Audit event provenance

Every event carries two fields that say where it came from:

| `evidence` | Meaning |
|---|---|
| `gateway_confirmed` | The gateway performed or decided it. For an execution, the tool's receipt is attached |
| `agent_reported` | The agent said so through `observe`. Not verified by anyone |
| `system` | The platform recorded an action by a person or by itself (registration, policy publish, key issue, suspension, approval) |

| `source` | Meaning |
|---|---|
| `gateway`, `sdk`, `dashboard`, `system`, `billing` | Which path wrote it |

The activity API also returns a derived `provenance` label, computed on the server from fields no caller
can set: `gateway_verified` (the gateway decided or did it), `human_decision` (a signed-in member approved
or denied a held request), `agent_reported`, or `system_record` (configuration and administration).

AI findings are stored on the incident with the model name, and "not run" when no verdict came back.
Human approvals record who decided, when, and the reason they gave. Corrections are new events that point
at the one they correct. See [guides/ACTIVITY-AND-LOGGING.md](guides/ACTIVITY-AND-LOGGING.md).

## Evidence useful for a future SOC 2 effort

**Accredited Agentic is not SOC 2 certified and has had no external audit.** Nothing here is a control
attestation. The platform does produce records that an organization could use as inputs if it pursued
one:

- Access changes: member invitations, role changes and removals, with the actor and time.
- Credential lifecycle: key issued and revoked (a rotation records both), with the actor.
- Change management for policies: every published version, who published it, and rollbacks.
- Authorization decisions: every gateway request with the policy version that decided it.
- Approvals: who approved or denied, when, and why; one-time use.
- Incident handling: incidents with acknowledgement, assignment, notes and resolution.
- Evidence reports: exports of a period as JSON, CSV and PDF, labelled with their coverage (which
  connections were enforced and which only observed).

Gaps an auditor would raise today: no tamper-evident log, no multi-factor sign-in, no independent
penetration test (the only review so far is the internal AI-agent review described at the top), no
documented backup restore test, and vendor and personnel controls that are outside this codebase.

## Vulnerability reporting

See [SECURITY.md](../SECURITY.md).
