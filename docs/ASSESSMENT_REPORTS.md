# Assessment reports

An assessment report is a signed statement about one exact model revision: what was assessed, when, how,
and what was found. Anyone holding the registry's public key can check, offline, that a report was issued
by the registry and has not been changed.

## What a valid signature proves

**It proves** that the holder of the named signing key issued this report, and that not one byte of the
report body has changed since.

**It does not prove** that the model is safe. It does not prove the findings are complete or correct, that
the files you hold are the files assessed (compare their SHA-256 with the report), or that the report is
still current (ask the registry for its status). A report with `assessmentState: "passed"` says no blocking
findings were identified within the stated scope on the assessment date. Every report carries its
limitations, and a report without any is refused at issue.

## Format

`GET /api/v1/registry/reports/:reportId` returns:

```json
{
  "report": { "schema": "accredited-agentic/assessment-report/v1", "reportId": "ar_…", "…": "…" },
  "signature": { "alg": "Ed25519", "keyId": "…", "value": "<base64, 64 bytes>" },
  "status": { "state": "current", "supersededBy": null, "revokedAt": null, "revocationReason": null,
              "advisoryId": null, "checkedAt": "…" }
}
```

`report` and `signature` are the **envelope**: they never change after issue. `status` is outside the
signed body and is computed each time it is asked for.

### The signed body (`report`)

| Field | Content |
|---|---|
| `schema` | `accredited-agentic/assessment-report/v1`. A change to the format is a new schema id |
| `reportId` | Unique id, `ar_` followed by 24 lower-case hex characters |
| `subject` | `kind` (`model_version`; `agent_project` is reserved for later), `identifier` (`provider:publisher/model`), `provider`, `publisher`, `name`, and `revision`: the exact 40-character commit id assessed |
| `artifacts` | `files`: every file's `path`, `size` and `sha256` (when there are at most 200; otherwise `null`), `fileCount`, `totalBytes`, and `manifest`: the id, SHA-256 and key id of the signed review manifest that lists every file |
| `assessedAt`, `issuedAt` | When the review was completed, and when this report was issued (ISO 8601, UTC) |
| `scope` | The scope text of the review: what was covered and what was not |
| `methodology` | `reference` and `evaluationReference` (paths of the methodology documents in the public repository), `reviewPolicyVersion`, `workerVersion`, and each scanner's `name`, `version`, `rulesetVersion`, `signatureDate` and `status` |
| `security` | `reviewId`, `outcome`, `automatedOutcome`, `manualReview` (a status only), each check's `id`, `label`, `mandatory` and `status`, `findingCounts` by severity, `publicFindings` (`id`, `category`, `severity`, `confidence`, `path`, `title`), `remoteCodeRequired`, `reviewExpiresAt` |
| `performance` | `state` and `label` (Not evaluated, Inconclusive or Evaluated) and `results`: only **published** evaluation results, each with its provenance `tier`, and for a run the tool version, hardware, runtime, quantization and per-suite counts with suite content hashes. See [MODEL_EVALUATION.md](MODEL_EVALUATION.md) |
| `limitations` | Always present, never empty |
| `assessmentState` | `passed`, `review_required` or `blocked` |
| `supersedes` | The id of the report this one replaces for the same subject, or `null` |
| `issuer` | Name and URL |
| `keyId` | The id of the key that signed it. It is inside the signed body, so a signature cannot be re-attributed to another key |

Only public information goes into a report. Private findings, finding evidence, reviewer names, reviewer
notes, storage locations and the reasons staff gave for decisions are never read when a report is built.

Every number in a report is a whole number. Measured values with fractions (latency, tokens per second)
are not in the signed body; they are served by `GET /registry/evaluations/:publisher/:model`.

## Canonicalization

The signature covers the UTF-8 bytes of the **canonical JSON** of `report`:

1. Object keys are sorted by UTF-16 code unit (JavaScript's default string order). For the ASCII keys a
   report uses, that is plain byte order.
2. No whitespace anywhere outside strings. `,` between members, `:` between key and value.
3. Strings are written as JavaScript's `JSON.stringify` writes them: `"`, `\` and the control characters
   below U+0020 are escaped (`\b`, `\f`, `\n`, `\r`, `\t`, otherwise `\u00xx` in lower-case hex); every
   other character, including non-ASCII, is written as itself in UTF-8. `/` is not escaped.
4. Numbers are written as ECMAScript's `Number::toString` writes them. Reports contain integers only, which
   are written as plain decimal digits.
5. `true`, `false` and `null` as literals. Arrays keep their order.

This is the same function that canonicalizes review manifests (`packages/registry/src/canonical.ts`). The
envelope is transport; pretty-printing it, reordering its keys or re-serializing it does not affect
verification, because the verifier canonicalizes `report` again.

There are three implementations: the server, the TypeScript SDK and the Python SDK. One file of test
vectors, generated by the server code (`tests/assessment/vectors/assessment-vectors.json`: canonical cases
including escapes, astral characters and 400 doubles, 67 Ed25519 verdicts including the RFC 8032 vectors,
and two signed reports), is read by all three test suites, which holds them to identical bytes and
identical verdicts.

## Verifying

Three things are worth checking, and they are separate:

1. **Signature**: the report is genuine and unchanged. Offline, with a key you already hold.
2. **Status**: the report is still current, not superseded or revoked. Needs the registry.
3. **Artifacts**: the files you have are the files assessed. Hash them and compare with `artifacts.files`.

### Getting the key

`GET /api/v1/registry/keys` returns every key reports and manifests have been signed with:

```json
{ "algorithm": "ed25519", "keyId": "…", "publicKey": "…",
  "keys": [ { "keyId": "…", "algorithm": "Ed25519", "publicKey": "<base64, 32 bytes>",
              "status": "active", "firstSeenAt": "…", "retiredAt": null } ] }
```

Fetch the key list once and keep it. Verifying a report against keys fetched at the same moment from the
same server only shows that the server agrees with itself. A key obtained earlier, or through another
channel, is what makes the check independent of the endpoint that serves reports.

### TypeScript SDK (offline)

```ts
import { verifyAssessmentReport, verifyArtifactHash, fetchAssessmentReport } from '@accreditedagentic/sdk/reports'

const result = await verifyAssessmentReport(envelope, { publicKeys: { 'key-id': 'base64-public-key' } })
// { valid, reason, reportId, keyId, keyStatus, meaning }
await verifyArtifactHash('/models/model.gguf', envelope.report.artifacts.files[0].sha256)
const { status } = await fetchAssessmentReport(envelope.report.reportId) // current | superseded | revoked
```

`verifyAssessmentReport` uses only the platform's own cryptography: WebCrypto Ed25519 where the runtime has
it, otherwise Node's `crypto`. It makes no network request. If the runtime has neither, it throws
`ReportError` with code `UNSUPPORTED` rather than answering. `reason` is one of `ok`, `malformed`,
`unsupported_algorithm`, `key_mismatch`, `unknown_key`, `bad_signature`.

### Python SDK (offline)

```python
from accredited_agentic import verify_assessment_report, verify_artifact_hash, fetch_assessment_report

result = verify_assessment_report(envelope, {"key-id": "base64-public-key"})
# ReportVerification(valid, reason, report_id, key_id, key_status, meaning)
verify_artifact_hash("/models/model.gguf", envelope["report"]["artifacts"]["files"][0]["sha256"])
status = fetch_assessment_report(envelope["report"]["reportId"])["status"]
```

Python's standard library has no Ed25519, and the SDK has no dependencies. `verify_assessment_report`
therefore uses a small **verify-only** implementation of RFC 8032 inside the SDK
(`accredited_agentic/_reports.py`). It works offline and needs no extra package, including `cryptography`.
What that implementation is and is not:

- It verifies; it cannot sign and holds no secret. Verification handles only public data (a public key, a
  message, a signature), so it has nothing to leak through timing and does not need to be constant-time.
- It refuses a signature whose scalar `S` is not below the group order, a public key that does not decode
  to a canonical curve point, and inputs of the wrong length. It compares the encoded point with `R` byte
  for byte, as OpenSSL does.
- It is tested against RFC 8032 section 7.1 tests 1 to 3 and against 67 verdicts produced by OpenSSL
  through Node (valid signatures, flipped bits in `R` and `S`, a wrong key, a changed message, `S + L`,
  truncated and all-zero signatures). It has not been audited by a third party, and it is slower than a
  native library (a few milliseconds per signature).

`verify_assessment_report_online(envelope)` asks the registry instead (`POST /registry/reports/verify`).
That trusts the server's answer, and is the way to learn the report's current status.

### By hand

With `jq` and OpenSSL 3 (the `-rawin` option; LibreSSL's `openssl` does not have it):

```sh
# The envelope as returned by GET /api/v1/registry/reports/<id>, saved as envelope.json.
# 1. The canonical bytes of the report: sorted keys, compact, no trailing newline.
jq -cjS .report envelope.json > report.canonical
# 2. The raw signature.
jq -r .signature.value envelope.json | base64 -d > report.sig
# 3. The public key as PEM: a fixed 12-byte Ed25519 prefix, then the 32 raw key bytes.
KEY='<publicKey for the signature keyId, from /registry/keys>'
{ echo '-----BEGIN PUBLIC KEY-----'
  { printf '\x30\x2a\x30\x05\x06\x03\x2b\x65\x70\x03\x21\x00'; echo "$KEY" | base64 -d; } | base64
  echo '-----END PUBLIC KEY-----'; } > key.pem
# 4. Verify.
openssl pkeyutl -verify -pubin -inkey key.pem -rawin -in report.canonical -sigfile report.sig
```

`jq -cjS` matches the canonical form for reports as they are issued today (ASCII keys, integers, no control
characters in strings). It is a convenience, not the definition: `jq` sorts keys by code point and escapes
U+007F, which the canonical form does not. If a check fails, canonicalize with one of the SDKs before
concluding the report was altered.

Also check that `report.keyId` equals `signature.keyId`. The SDKs do.

In a few lines of Python with the `cryptography` package (which the SDK does not need):

```python
import base64, json
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

envelope = json.load(open("envelope.json"))
canonical = json.dumps(envelope["report"], sort_keys=True, separators=(",", ":"), ensure_ascii=False)
key = Ed25519PublicKey.from_public_bytes(base64.b64decode(PUBLIC_KEY))
key.verify(base64.b64decode(envelope["signature"]["value"]), canonical.encode())  # raises if invalid
```

The same caveat applies to `json.dumps` as to `jq`: it matches for the integers and strings a report
contains, and the SDK's `canonical_json` is the exact rule.

### Asking the registry

`POST /api/v1/registry/reports/verify` with `{ "envelope": { "report": …, "signature": … } }` answers:

| Field | Meaning |
|---|---|
| `signatureValid` | The signature matches the report under a published key that the report itself names |
| `keyKnown`, `keyStatus` | The key id is in the published list; `active` or `retired` |
| `reportKnown` | A report with this id was issued here |
| `matchesIssued` | The submitted report is byte for byte the one issued under that id |
| `status` | Its status now |
| `valid` | All of the above hold **and** the status is `current` |
| `meaning` | The sentence about what a signature does and does not show |

## Status: current, superseded, revoked

Reports are immutable. Nothing is ever edited in place.

- A new assessment of the same version issues a **new report id**, whose `supersedes` names the earlier
  report. The earlier report stays readable, unchanged, with `status.state: "superseded"` and
  `supersededBy`.
- When staff revoke the approval of a version (`POST /registry/admin/versions/:versionId/revoke`), every
  report for that version shows `status.state: "revoked"` with `revokedAt`, `revocationReason` and the
  advisory id. The status is read from the version record each time, so a revocation shows on the next
  request (responses may be cached for 60 seconds).
- The signature of a superseded or revoked report still verifies: it was genuinely issued. That is why the
  status must be checked as well. Offline verification alone cannot know about a revocation.

## Issuing

`POST /api/v1/registry/admin/versions/:versionId/report` with `{ "reason": "…" }` (staff, recent sign-in).
A report is refused, with the reason, when:

- the version has no completed review, the review is still running, or it is `incomplete`;
- a mandatory check did not run to completion, or a mandatory malware scanner did not complete;
- the review is out of date, expired or superseded;
- the approval was revoked;
- any file has no independently computed SHA-256;
- the review passed but the version is not published.

An unfinished check is never signed as a result. A report can be issued for a `blocked` or
`review_required` version: it states what was found.

Where no signing key is configured (`AA_REGISTRY_SIGNER=none`, the default outside the emulators), reports
cannot be issued and the API answers `NOT_CONFIGURED`. On the emulators a fixed development key signs
(`keyId: local-development`); its private half is in the source code and its signatures mean nothing
outside a test. In production the key is an Ed25519 key in Cloud KMS and never leaves it. Before storing a
report the server verifies the signature it received from the signing service.

## Key rotation

- Each report names its key (`report.keyId`, `signature.keyId`). Verifiers pick the key by that id.
- To rotate, point `AA_REGISTRY_KMS_KEY` at a new key version. The key id changes with it. The next report
  issued records the new key as `active` and marks the earlier one `retired`.
- A **retired** key signs nothing new and still verifies everything it signed. Earlier reports remain
  verifiable; they are not re-signed.
- `GET /registry/keys` lists active and retired keys. A key is recorded in that list when it first signs a
  report; the key currently configured is always listed.
- If a signing key were ever compromised, retiring it would not be enough, because a retired key still
  verifies. The reports it signed would have to be treated as unauthenticated and reissued under a new key.
  There is no "compromised" key status yet.
