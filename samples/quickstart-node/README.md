# 1. Basic TypeScript agent

One file, two forms: [quickstart.ts](quickstart.ts) (TypeScript, strict) and
[quickstart.mjs](quickstart.mjs) (the same run in plain JavaScript, no build step).

It reports two monitoring events, asks for a $45 refund and lets the gateway run it, asks for a $450
refund that is held for a person, and asks for a customer export that is refused.

```bash
npx tsc -p quickstart-node
AA_API_KEY=aa_sbx_… node quickstart-node/dist/quickstart.js

AA_API_KEY=aa_sbx_… node quickstart-node/quickstart.mjs      # no TypeScript needed
```

```
$45 refund                 ALLOW             EXECUTED          rcpt_…
$450 refund                REQUIRE_APPROVAL  PENDING_APPROVAL  LIMIT_EXCEEDED
customer export            DENY              DENIED            EXPORT_RESTRICTED

2 monitoring events delivered.
```

**Needs:** a sandbox agent key for an agent connected to `sandbox_billing` with the starter policy. Locally
the seeded "Collections" agent; anywhere else, an agent you registered as in
[Getting started](../../docs/guides/GETTING-STARTED.md). Works against any `AA_BASE_URL`.

**TypeScript settings that matter:** `"moduleResolution": "NodeNext"` (or `Node16` / `Bundler`) and
`@types/node`. See [tsconfig.json](tsconfig.json).

**Run it repeatedly** and the $450 line becomes `DENY … CAP_EXCEEDED`: held requests count against the
agent's $2,000 daily cap, and the seed already holds one $450 request. With the seeded Collections agent
that happens on the fourth run of either quickstart, and on the fifth the $45 refund is refused too and
the sample exits 1. Decide the held requests in the dashboard, or `npm run seed:reset`.

Reference: [TypeScript SDK](../../docs/guides/TYPESCRIPT-SDK.md).
