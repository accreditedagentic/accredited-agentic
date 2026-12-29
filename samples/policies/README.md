# Policy examples

Four policy documents, each with example requests and the answer the policy engine gives.
[check.mjs](check.mjs) sends them to `POST /policies/simulate` and compares. Simulation stores nothing and
executes nothing.

```bash
AA_API_KEY=aa_sbx_… node policies/check.mjs
```

| File | Shape |
|---|---|
| [refund-limits.json](refund-limits.json) | Automatic limit, approval band, hard maximum, daily cap, a denied export |
| [hard-limit.json](hard-limit.json) | A hard spending limit with no approval step |
| [always-approve.json](always-approve.json) | Every request needs a person; recipients from an allowlist |
| [wildcards.json](wildcards.json) | `*` and `family.*` matching; a deny always wins; a wildcard allow does not cover money |

In each file, `doc` is the policy document exactly as it is published, and `examples[].expect` is
`[decision, reasonCode]`. `expect` is this folder's own convention: `check.mjs` removes it before sending.

Reference: [Policy configuration](../../docs/guides/POLICIES.md).
