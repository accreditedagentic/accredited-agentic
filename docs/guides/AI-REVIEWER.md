# AI reviewer

An optional second opinion on **agent-reported** activity that a rule has already flagged. It decides
whether a person should be interrupted. The authoritative description, including the decision table and
the safety properties with their tests, is docs/ALERTS.md.

## Summary

- **Off twice over.** It runs only when (1) the operator has set `AA_ANTHROPIC_API_KEY` on the deployment
  **and** (2) an owner or admin of the organization has turned it on for that organization. Without both,
  the deterministic rules still run and nothing is sent to a model provider.
- **It never decides a gateway request.** Policy decisions are deterministic. The reviewer only looks at
  `observe` reports, after they are stored.
- **It cannot act.** It has no tools. Its only output is a schema-validated verdict per report:
  `none`, `medium` or `high`, and one sentence. Findings are advice to a person.
- **It cannot dismiss a policy finding.** A report the policy would have refused or held alerts whatever
  the model says.
- **A failure is never a clean result.** The incident records why no verdict came back (below).

## Turning it on for an organization

Consent is per organization and is recorded with who gave it and when.

```http
PATCH /api/v1/org
Authorization: Bearer <Firebase ID token>
X-AA-Org: <organization id>

{ "aiReview": true }
```

Needs the `org.update` permission (owner or admin). `{ "aiReview": false }` turns it off again; reports
flagged after that are decided by rules alone.

## What is sent to the model

Only reports a rule has already flagged, at most `AA_AI_MAX_CANDIDATES` (10) distinct ones per request:

- the agent's name and stated purpose;
- per report: its type (attempted, completed, failed, custom), tool, action, amount and currency, the
  summary (up to 160 characters) and the rule flags.

Never sent: parameters, resource references, member names or emails, keys, policy documents, or anything
from gateway requests.

**Redaction before sending.** The name, purpose, tool, action and summary pass through a pattern-based
filter that replaces email addresses, card-like and identity-like numbers, keys, tokens, passwords, long
opaque strings and URL query strings with placeholders. It is a reduction, not a guarantee: free text that
does not match a pattern is sent as written. Keep secrets and personal data out of `summary`.

The text is treated as untrusted: it is passed as data in a delimited block, and the instructions tell the
model that a report trying to steer its own review deserves attention.

## Configuration

| Setting | Default | Meaning |
|---|---|---|
| `AA_ANTHROPIC_API_KEY` | unset | Claude API key. Deployed, a secret bound only to the two review functions. Never written to the database or a log |
| `AA_AI_MODEL` | `claude-opus-5-5` | Model used |
| `AA_AI_DAILY_REVIEWS` | `200` | Requests per organization per UTC day. Past it, rules still alert |
| `AA_AI_DAILY_TOKENS` | `500000` | Input plus output tokens per organization per UTC day |
| `AA_AI_MAX_CANDIDATES` | `10` | Distinct flagged reports in one request. The rest are decided by rules alone |
| `AA_AI_MAX_INPUT_CHARS` | `12000` | Report data in one request |
| `AA_AI_TIMEOUT_MS`, `AA_AI_MAX_RETRIES` | `20000`, `2` | Per request |

See [Environment configuration](ENVIRONMENT.md) and "Email and the AI check" in
DEPLOYMENT.md.

## Why a check did not run

Each incident from reported activity records one status:

| Status | Meaning |
|---|---|
| `reviewed` | A verdict came back. The only status with an AI finding |
| `not_configured` | The deployment has no Claude API key |
| `not_enabled` | The organization has not turned the reviewer on |
| `budget_exhausted` | The organization's daily request or token limit is used |
| `provider_failed` | A timeout or an error from the provider, after retries |
| `invalid_output` | The answer did not match the expected schema |
| `refused` | The model declined |
| `no_verdict` | The answer had no verdict for this report |

## Where the result appears

On the incident: the model's sentence (labelled as the model's), the model name, the prompt version, the
provider's request id, when it answered, and the status above. The model's sentence is removed by the
retention job once the organization's retention period has passed; the incident and its rule findings
stay. See [Activity and logging](ACTIVITY-AND-LOGGING.md).

## Not verified

The request has run only against stubbed HTTP responses. The live Claude API has not been called with it,
and the quality of the model's judgments is untested. Treat its verdicts as a triage aid.
