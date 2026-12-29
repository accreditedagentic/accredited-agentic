# Security architecture overview

How the pieces fit and where the trust boundaries are. The detailed sources are
ARCHITECTURE.md (components, request lifecycle, data model) and
THREAT-MODEL.md (threats, controls, what is not covered). What the project does and
does not claim is in [TRUST.md](../TRUST.md).

No outside party has reviewed this design or its implementation.

## Components

```
 person ── browser ──► dashboard (apps/web) ──► API /api/v1 ──┐
                                     │ read-only              │
                                     ▼                        ▼
                                 Firestore  ◄──────────  business logic (packages/server)
                                                              ▲            │
 agent ── SDK ──────────────────────► API /api/v1 ────────────┤            │ dispatch
 agent ── MCP client ───────────────► MCP gateway /mcp ───────┘            ▼
                                                                 tool (catalog only; sandbox today)
 agent ── its own credential ───────────────────────────────────► tool     NOT SEEN, NOT ENFORCED
```

- **API** (`/api/v1`): one Express app. People call member routes; agents call machine routes. Neither can
  call the other's.
- **MCP gateway** (`/mcp`): an MCP server in front of the same authorization code.
- **Policy evaluator** (`packages/policy`): a pure function. No I/O, clock, randomness or model.
- **Dispatch worker**: runs authorized and approved requests against the tool, once.
- **Firestore**: all state. Browsers read it directly under security rules; every write goes through the
  API.

## Trust boundaries

| Boundary | What crosses | Check |
|---|---|---|
| Browser → API | Firebase ID token, `X-AA-Org` | Token verified; membership and role re-read from Firestore on every call. Nothing the browser says about its role, plan or organization is believed |
| Browser → Firestore | Reads only | `firestore.rules`: the member's own organization, by role. No client writes. Deny by default |
| Agent → API or gateway | API key | SHA-256 looked up in a server-only collection; status, expiry, agent, organization and environment checked on every call |
| Gateway → tool | Tool credential | Held only in the gateway's environment. Tools come from a fixed catalog; no organization can supply a URL |
| Server → Claude API | Flagged reports | Only when the operator configured a key. See [AI reviewer](AI-REVIEWER.md) |
| Local-only routes | `/api/v1/dev/*` | Mounted only when the server runs against the emulators, and each handler checks again |

## Life of an enforced request

1. **Authenticate** the key. Resolve the agent and organization from the key, never from the request.
2. **Validate** the body strictly: whole positive minor units, ISO 4217 capitals, amount and currency
   together, bounded strings.
3. **Idempotency.** The same `requestId` and payload returns the stored answer (`replayed: true`). The
   same id with a different payload is `409 IDEMPOTENCY_CONFLICT`.
4. **Pre-checks**: organization and agent not suspended; an active, enforced connection to the tool; the
   action within its scopes and in the catalog.
5. **Evaluate** the published policy. Reserve any cap budget in the same transaction, so parallel
   requests cannot overspend.
6. **Record** the request and its `action.requested` event with the decision and policy version.
7. `DENY` ends here. `REQUIRE_APPROVAL` creates an approval bound to a hash of the request.
8. **Approve** (a person, never a machine key): consumed once, inside the deciding transaction.
9. **Dispatch**: claim the work under a lease; re-check key, agent, organization, connection, policy
   version, expiry and the binding hash; call the tool with one idempotency key.
10. **Record the outcome.** A money action is `EXECUTED` only with a receipt. No confirmation is
    `UNKNOWN`, which is reconciled by receipt lookup and never shown as success.

Authorization, dispatch and execution are stored as separate facts, so "allowed" is never mistaken for
"done".

## Isolation between organizations

- Every tenant document lives under `organizations/{orgId}/…`.
- API handlers look resources up inside the caller's organization; an id from another organization is
  `404`.
- A key carries its organization; a person's organization comes from `X-AA-Org` and is checked against
  their membership.
- Security rules repeat the boundary for direct reads.

## Roles

Six roles (owner, admin, approver, operator, auditor, developer) with a single permission matrix in
packages/contracts/src/roles.ts. The server checks it; the
dashboard only uses it to hide controls. Notable separations: an admin can change a policy but cannot
decide approvals; an approver can decide but cannot change rules; an optional organization setting stops
an agent's owner approving that agent's requests.

## Secrets

| Secret | Lives | Never |
|---|---|---|
| Agent and developer keys | Shown once; SHA-256 stored | Logs, events, any later response |
| Tool credentials | Gateway environment (Secret Manager when deployed) | Firestore, API responses, the browser |
| Link-signing, Stripe, mail and Claude API secrets | Secret Manager when deployed | `VITE_` variables, the repository |

## What the SDKs add

The SDKs are thin HTTP clients with no dependencies. Their security-relevant behaviour (retry with the
same idempotency key, refusing a success with no decision in it, redacting parameters by key name,
transport restrictions) is described in the package READMEs: [TypeScript](TYPESCRIPT-SDK.md),
[Python](PYTHON-SDK.md). An error from `authorize` is never an `ALLOW`.

## Known gaps

No multi-factor sign-in; App Check off; no tamper-evident log; rate limits per instance unless
`AA_RATE_SHARED` is on; no edge protection; no independent review. The full list is in
[KNOWN-LIMITATIONS.md](../../KNOWN-LIMITATIONS.md).
