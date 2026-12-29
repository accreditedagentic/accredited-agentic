# Authentication

Two kinds of caller, two kinds of credential. They do not overlap: a person's token cannot call the
machine routes, and an API key cannot call the member routes.

| Caller | Credential | Sent as | Can |
|---|---|---|---|
| A person (member of an organization) | Firebase ID token from signing in to the dashboard | `Authorization: Bearer <ID token>` and `X-AA-Org: <organization id>` | What their role allows: register agents, publish policies, issue keys, approve, suspend, read activity |
| An agent | Agent key, `aa_sbx_…` or `aa_live_…` | `Authorization: Bearer <key>` | Act as that one agent: `authorize`, `execute`, read its own requests, send events, use the MCP gateway, simulate a policy |
| A developer tool | Developer key (same prefixes) | `Authorization: Bearer <key>` | Read request status and simulate a policy. It cannot authorize or execute |

The SDKs use an **agent key** only.

## Member tokens

- Sign in at `/sign-in` (email and password). The email must be verified before any change is accepted
  (`403 EMAIL_NOT_VERIFIED` otherwise).
- Membership and role are read from the database on every call. A removed member's token stops working at
  once, and nothing the browser says about its role is believed.
- Issuing or rotating a **live** key needs a sign-in within the last 15 minutes
  (`403 RECENT_LOGIN_REQUIRED`).
- There is no multi-factor sign-in.

Calling the member API from a script is possible with an ID token, but there is no service-account
credential for it. On the local stack, samples/local-admin.mjs signs in
as the seeded owner through the Auth emulator; that works only locally.

## Agent keys

A key looks like `aa_sbx_` or `aa_live_` followed by 43 random URL-safe characters. It is bound to:

- one organization;
- one agent (agent keys) or none (developer keys);
- one environment. A sandbox key works only for a sandbox agent, a live key only for a live agent.

There are no finer scopes. What the agent may do is decided by its policy and connections, not by the key.

**Storage.** The key is returned once, in the response that creates it. The server keeps only its SHA-256,
in a collection no client can read. Nobody, including the owner, can display a key again.

### Lifecycle

| Step | Dashboard | Member API | Result |
|---|---|---|---|
| Issue | Agent page → **Credentials**, or **Developers** | `POST /credentials` `{ label, kind: "agent", agentId, environment?, expiresAt? }` | `{ id, key, prefix, shownOnce: true, expiresAt }` |
| Rotate | **Rotate** | `POST /credentials/:id/rotate` `{ expiresAt? }` | A new key in the response. The old key is revoked in the same call |
| Revoke | **Revoke** | `POST /credentials/:id/revoke` | The key stops working on the next request |
| Expire | Set at issue or rotation | `expiresAt` (ISO 8601) | After that time the key answers `401 CREDENTIAL_EXPIRED` |

Who may do it: owner and admin for any key; developer for sandbox keys only.

**Expiry is optional.** Omit `expiresAt` and the key works until revoked. If given, it must be between one
minute and five years from now. A rotation keeps the old key's lifetime (the same length, counted from
now) unless you pass a new `expiresAt`; `"expiresAt": null` makes the replacement non-expiring.

**Rotation is immediate, with no overlap.** The old key is revoked as the new one is issued. Deploy the new
key to the agent straight away; requests made with the old key after that are refused, and work it had
queued is not dispatched.

Every issue and revocation writes an event (`credential.issued`, `credential.revoked`) with the member who
did it.

### What the agent sees when a key stops working

| Situation | HTTP | `code` | `details.reason` | SDK `category` |
|---|---|---|---|---|
| Mistyped, truncated or unknown key | 401 | `UNAUTHENTICATED` | `unknown_key` | `authentication` |
| Revoked or rotated away | 401 | `UNAUTHENTICATED` | `revoked` | `authentication` |
| Past its expiry | 401 | `CREDENTIAL_EXPIRED` | `expired` | `authentication` |
| A developer key on `authorize`, `execute` or `events/batch` | 403 | `SCOPE_VIOLATION` ("This route needs an agent key.") | | `authorization` |
| A person's token on a machine route, or a key on a member route | 401 | `UNAUTHENTICATED` | | `authentication` |

None of these is retried by the SDKs: the same key will get the same answer. The answer never names the
organization, agent or credential.

A key's state is checked when the request arrives and again inside the authorize, execute and dispatch
transactions, so a request that was authorized or approved before a revocation is not dispatched after it.

## Handling a key

- Keep it in a secret manager or the process environment (`AA_API_KEY`). Not in source, not in a
  `VITE_` or other client-side variable, not in a prompt.
- One key per agent per deployment, so that revoking one does not stop the others.
- Use `https://`. The SDKs refuse plain `http://` except to your own machine, never follow redirects, and
  keep the key out of error messages.
- If a key may have leaked: **Rotate** (or **Revoke**), then look at **Activity** filtered to the agent for
  requests you do not recognize. To stop the agent whatever key it holds, **Suspend agent**.

## Suspension is not revocation

| | Revoke a key | Suspend an agent |
|---|---|---|
| Effect | That key gets `401` | Every request from the agent gets `DENY / AGENT_SUSPENDED`, with any key |
| Pending work | Not dispatched | Cancelled |
| Undo | Issue a new key | **Resume agent** |

## Rate limits

Per minute, per instance: 1,200 per API key, 240 per signed-in person, 120 per address before
authentication (all configurable; see [Environment configuration](ENVIRONMENT.md)). Over the limit the
answer is `429 RATE_LIMITED` with a `Retry-After` header, which the SDKs honour.

See also: [API.md](../API.md#callers), [Security architecture](SECURITY-ARCHITECTURE.md),
[Error reference](ERROR-REFERENCE.md).
