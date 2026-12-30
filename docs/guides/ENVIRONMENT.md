# Environment configuration

Three different things are configured with environment variables. Do not mix them up.

1. [Your agent](#1-your-agent): two values the SDK needs.
2. [The samples and local tools](#2-samples-and-local-scripts) in this repository.
3. [The server](#3-the-server): for whoever runs the platform. Local development needs none of it.

## 1. Your agent

The SDKs read two environment variables, and only when the matching `init` option is left out:

| Variable | Value |
|---|---|
| `AA_API_KEY` | An agent key: `aa_sbx_…` (sandbox) or `aa_live_…` (live). Shown once when issued. Read when `apiKey` / `api_key` is not passed |
| `AA_BASE_URL` | The API address, with or without a trailing `/api/v1`. Read when `baseUrl` / `base_url` is not passed. Unset, the SDK uses the hosted service at `https://accreditedagentic.web.app`, which is the same service as `https://accreditedagentic.com`. Local stack: `http://127.0.0.1:8791` |

```js
const aa = init() // AA_API_KEY, and AA_BASE_URL or the hosted service
const explicit = init({ baseUrl: process.env.AA_BASE_URL, apiKey: process.env.AA_API_KEY })
```

An option that is passed wins over the environment, even when it is empty: an empty value is a `CONFIG`
error, not a request for the default. With no key from either place, `init` throws `CONFIG` and sends
nothing.

The SDKs read nothing else from the environment. `AA_GATEWAY_URL` is a convention of the samples and this
documentation for MCP clients, which do not use the SDK: local stack `http://127.0.0.1:8792/mcp`, hosted
`https://accreditedagentic.com/mcp`. The Python SDK ignores proxy variables unless `trust_env=True`.

Keep the key in a secret manager or the process environment, never in source control. The SDKs refuse a
plain `http://` address for anything but your own machine; see the package READMEs
([TypeScript](../../packages/sdk-typescript/README.md), [Python](../../packages/sdk-python/README.md)).

Other `init` options (timeouts, retries, batching, redaction) are code, not environment: see the same
READMEs.

## 2. Samples and local scripts

| Variable | Used by | Default |
|---|---|---|
| `AA_BASE_URL`, `AA_API_KEY`, `AA_GATEWAY_URL` | Every sample | Local stack addresses; no default key |
| `AA_APP_URL` | Samples, to print dashboard links | `http://127.0.0.1:5183` |
| `AA_AUTH_EMULATOR` | `samples/local-admin.mjs` | `http://127.0.0.1:9129` |
| `AA_OWNER_EMAIL`, `AA_OWNER_PASSWORD` | `samples/local-admin.mjs` | The seeded sandbox owner |
| `AA_AUTH_PROJECT` | `samples/local-admin.mjs` | Unset. Set by the repository's own check, which uses a separate emulator project |
| `AA_API_PORT`, `AA_GATEWAY_PORT`, `AA_SANDBOX_PORT` | `npm run stack`, `npm run sandbox` | 8791, 8792, 8793 |

Local ports, from `firebase.json` and `scripts/dev.mjs`:

| Port | What |
|---|---|
| 5183 | Dashboard and public site |
| 8791 | API (`/api/v1`) |
| 8792 | MCP gateway (`/mcp`) |
| 8793 | Sandbox tool server |
| 9129 / 8280 / 9229 | Auth, Firestore and Storage emulators |
| 4020 | Emulator UI |

## 3. The server

For operators. The source of truth is packages/server/src/env.ts and
the commented template .env.example. How values and secrets are set for a
deployment is in DEPLOYMENT.md.

On the emulators (`FIRESTORE_EMULATOR_HOST` set) every value has a working default and no secret is
needed. The local-only routes, the seed and the Stripe stand-in exist only then.

### Core

| Variable | Default | Meaning |
|---|---|---|
| `AA_ENV` | `production` when not on the emulators | `development`, `staging` or `production` |
| `AA_APP_URL` | `http://127.0.0.1:5183` | The dashboard's address, used in emails and links |
| `AA_CORS_ORIGINS` | Local dashboard origins | Comma-separated browser origins allowed to call the API |
| `AA_STORAGE_BUCKET` | `<project>.appspot.com` | Where report files are stored |
| `AA_LINK_SECRET` | A fixed development value on the emulators; none otherwise | **Secret.** Signs five-minute report links |

### Sign-in and abuse controls

| Variable | Default | Meaning |
|---|---|---|
| `AA_REQUIRE_VERIFIED_EMAIL` | `true` | `false` lets unverified members act. Leave on |
| `AA_APP_CHECK_ENFORCE` | `false` | Requires a Firebase App Check token from browsers. Needs a reCAPTCHA Enterprise key; not enabled |
| `AA_RECENT_AUTH_SECONDS` | `900` | How recent a sign-in must be for sensitive operations (live keys) |
| `AA_RATE_USER` | `240` | Requests per minute per signed-in person |
| `AA_RATE_MACHINE` | `1200` | Requests per minute per API key |
| `AA_RATE_IP` | `120` | Requests per minute per address, before authentication |
| `AA_RATE_SHARED` | `false` | Also count in Firestore so limits hold across instances. One write and one read per request; fails open if Firestore is unreachable |

### Gateway and dispatch

| Variable | Default | Meaning |
|---|---|---|
| `AA_SANDBOX_MCP_URL` | `http://127.0.0.1:8793/mcp` | Where the sandbox tool server is |
| `AA_SANDBOX_MCP_TOKEN` | A development value on the emulators | **Secret.** The tool credential. Only the gateway reads it |
| `AA_TOOL_TIMEOUT_MS` | `8000` | How long the gateway waits for a tool |
| `AA_DISPATCH_LEASE_MS` | `30000` | How long a dispatch claim is held |
| `AA_DISPATCH_MAX_ATTEMPTS` | `3` | Attempts before a request is marked failed or unknown |

### Email

| Variable | Default | Meaning |
|---|---|---|
| `AA_MAIL_PROVIDER` | `local` | `local` stores without sending; `resend`; or `http` |
| `AA_MAIL_FROM` | `Accredited Agentic <no-reply@accreditedagentic.com>` | Sender. The domain must be verified with the provider |
| `AA_MAIL_API_KEY` | unset | **Secret.** For `resend` |
| `AA_MAIL_ENDPOINT` | unset | For `http` |
| `AA_MAIL_TIMEOUT_MS` | `10000` | One request to the mail provider |
| `AA_MAIL_MAX_RETRIES` | `2` | Further tries after a timeout, 429 or 5xx, with the same idempotency key |
| `AA_MAIL_ORG_HOURLY_CAP` | `30` | Alert emails per organization per hour. Past it they are recorded as suppressed, not sent |

### Review of reported activity and the AI reviewer

| Variable | Default | Meaning |
|---|---|---|
| `AA_REVIEW_ENABLED` | `true` | `false` turns the review off |
| `AA_EXECUTION_QUIET_MINUTES` | `30` | After this long without an event, a reported run with no end is shown as "no end reported". Nothing is written |
| `AA_REVIEW_LARGE_AMOUNT_MINOR` | `100000` | "Large amount" threshold |
| `AA_REVIEW_INLINE` | `true` on the emulators | Review in the API process after ingestion. Deployed, a Firestore trigger does it |
| `AA_REVIEW_LEASE_MS` | `150000` | How long one worker may hold a queued review |
| `AA_REVIEW_MAX_ATTEMPTS` | `5` | Claims of one queued review before it is set aside as failed |
| `AA_ANTHROPIC_API_KEY` | unset | **Secret.** Makes the AI check available. Each organization must also turn it on. See [AI reviewer](AI-REVIEWER.md) |
| `AA_AI_MODEL` | `claude-opus-5-5` | Model |
| `AA_AI_DAILY_REVIEWS` | `200` | Requests per organization per UTC day |
| `AA_AI_DAILY_TOKENS` | `500000` | Input plus output tokens per organization per UTC day |
| `AA_AI_MAX_CANDIDATES` | `10` | Distinct flagged reports in one request |
| `AA_AI_MAX_INPUT_CHARS` | `12000` | Report data in one request |
| `AA_AI_MAX_OUTPUT_TOKENS` | `4000` | Output limit for one request |
| `AA_AI_TIMEOUT_MS` | `20000` | Per request |
| `AA_AI_MAX_RETRIES` | `2` | Further tries after 429, 5xx or a connection error |

### Billing

| Variable | Meaning |
|---|---|
| `AA_STRIPE_SECRET_KEY`, `AA_STRIPE_WEBHOOK_SECRET` | **Secrets.** Test-mode keys only: a live key is refused unless `AA_STRIPE_ALLOW_LIVE=true`, which nothing here has been tested with |
| `AA_STRIPE_PRICES` | JSON allowlist mapping plan and interval to a Stripe price id |

See STRIPE.md. Billing has only run against the local stand-in.

### Deployment switches

Set in `functions/.env.<alias>`, not secrets. Each one tells the Functions entry point to bind the
matching secret, so a function is never deployed asking for a secret that does not exist yet.

| Variable | Binds |
|---|---|
| `AA_STRIPE_CONFIGURED=true` | The Stripe secrets to the API |
| `AA_MAIL_CONFIGURED=true` | `AA_MAIL_API_KEY` |
| `AA_AI_CONFIGURED=true` | `AA_ANTHROPIC_API_KEY`, to the two review functions only |

`AA_REQUEST_LOG` (`true` or `false`) overrides whether the API writes one structured log line per
request. The default is on when deployed and off on the emulators.

### Firebase and Google Cloud

`GCLOUD_PROJECT` / `GOOGLE_CLOUD_PROJECT`, `FIRESTORE_EMULATOR_HOST`, `FIREBASE_AUTH_EMULATOR_HOST`,
`FIREBASE_STORAGE_EMULATOR_HOST` are set by Firebase tooling or by `scripts/with-emulators.mjs`.

Variables for the Model Registry (`AA_REGISTRY_*` and related) are documented in
REGISTRY_DEPLOYMENT.md.

### The web app

The dashboard is configured at build time with `VITE_` variables (Firebase web configuration and the API
address); the template is apps/web/.env.example. Everything in a `VITE_`
variable is public: never put a secret there.

## Rules for secrets

- `.env`, `.env.*` and `.runtime/` are ignored by Git. Never commit a filled-in copy.
- Deployed, secrets come from Secret Manager and are bound only to the functions that need them (the
  tool credential to the gateway; the Claude key to the two review functions).
- `npm run scan:secrets` checks the working tree.
