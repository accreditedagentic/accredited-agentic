# Tool assessment format and verification

A tool assessment is an [in-toto Statement v1](https://github.com/in-toto/attestation/blob/main/spec/v1/statement.md)
wrapped in a [DSSE envelope](https://github.com/secure-systems-lab/dsse) and signed with Ed25519. Any
in-toto or DSSE tooling can read it; nothing about it is specific to Accredited Agentic except the
predicate.

A valid signature shows that Accredited Agentic issued the record and that it has not been changed. It does
not show that the findings are complete or correct.

## Envelope

```json
{
  "payloadType": "application/vnd.in-toto+json",
  "payload": "<base64 of the statement JSON>",
  "signatures": [{ "keyid": "<key id>", "sig": "<base64 Ed25519 signature>" }]
}
```

What is signed is the DSSE pre-authentication encoding of the payload bytes, exactly as sent:

```
"DSSEv1" SP len(payloadType) SP payloadType SP len(payload) SP payload
```

Because the payload bytes themselves are signed, no canonical JSON form is needed to verify.

## Statement

```json
{
  "_type": "https://in-toto.io/Statement/v1",
  "subject": [{ "name": "pkg:npm/%40scope/name@1.2.3", "digest": { "sha256": "<artifact hash>" } }],
  "predicateType": "https://accreditedagentic.com/attestations/tool-assessment/v1",
  "predicate": { }
}
```

The subject is the package file that was analyzed. The assessment is about those bytes and nothing else: a
different version, or a rebuilt package, has a different hash and is not covered.

## Predicate

| Field | Meaning |
|---|---|
| `id` | `ta_` and 24 hex characters |
| `issuedAt` | When the assessment was made |
| `artifact` | `ecosystem`, `name`, `version`, `url`, `filename`, `sha256`, `size`, `integrity` (`verified` against the registry's digest, or `unverified` when the registry publishes none), `registryDigest` |
| `declared` | What the package registry says: publisher, license, repository, source commit, release date. Not checked |
| `evidenceLevels` | `["L1"]` today |
| `method` | `kind` (`static`), `taxonomyVersion`, `environment` |
| `analysis.engine` | Scanner name, version and rules version |
| `analysis.coverage` | Files in the archive, files and lines analyzed, languages, what was skipped and why, `complete`, `incompleteReasons` |
| `analysis.capabilities[]` | One per capability: `state`, `evidenceLevels`, `conditions`, `scope`, `evidence[]`, `evidenceCount`, `note` |
| `analysis.tools[]` | Each tool read from the source: name, description, schemas, parameters, annotations, `definitionHash`, attributed capabilities, discrepancies |
| `analysis.discrepancies[]` | Where a declared annotation and direct evidence disagree |
| `analysis.findings[]` | Things worth reading: severity, title, detail, rule, file, line |
| `analysis.dependencies[]` | Declared dependencies. Listed, not analyzed |
| `analysis.limitations[]` | The limits of this particular assessment |
| `previous` | `{ id, recordSha256 }` of the assessment before this one for the same server, or `null` |
| `statement` | One sentence, in words, of what this record is |

### Capability states

| State | Meaning |
|---|---|
| `present` | Evidence was found that the code can do this |
| `conditional` | Evidence was found, every instance behind a condition in the code; `conditions` lists them |
| `absent_in_scope` | Not found, every source file was analyzed, and the rules can speak to this capability. `scope` says where was looked |
| `unknown` | Not found, but the analysis was incomplete or the rules cannot rule it out |
| `not_assessed` | No rule exists for this capability |

Never read `unknown` or `not_assessed` as "no". `absent_in_scope` is "no" only inside its stated scope, which
never includes dependencies or run-time behaviour.

### Evidence

```json
{ "id": "e12", "ruleId": "js.child_process", "capability": "EXECUTE_COMMANDS",
  "file": "dist/index.js", "line": 88, "api": "child_process.execFile", "basis": "call",
  "snippet": "const out = await execFile('git', args)", "guard": null, "detail": "git",
  "tools": ["git_status"] }
```

`basis` is `call` (a call to the API), `import` (the package imports a library whose purpose is this) or
`manifest` (declared in the package manifest, such as an install script). `snippet` is `null` for packages
whose license does not clearly allow quoting.

### Evidence levels

| Level | Meaning | Exists today |
|---|---|---|
| `L0` | Declared by the publisher. Not checked | yes |
| `L1` | Supported by static analysis of the published files. Nothing was run | yes |
| `L2` | Observed in an isolated sandbox | no: not built |
| `L3` | Reviewed by a person under a defined procedure | no |

A finding can carry more than one level. A higher level does not replace a lower one.

### Tool definition hash

`definitionHash` is the SHA-256 of the canonical JSON (keys sorted, no whitespace) of
`{name, description, inputSchema, outputSchema, annotations}` as read from the source. It changes when any of
those change. Compare it between two assessments, or against what a running server lists, to see that a
tool's definition moved.

## History, correction and withdrawal

Each assessment of a server names the one before it in `previous`, with the hash of that record. Following
the links back gives a history that cannot be reordered or have an entry removed without the hashes failing.

An assessment is never edited. A wrong one is withdrawn: `status` becomes `revoked` with a reason and a
time, the record stays readable, and a new assessment follows it. An envelope you saved earlier still
verifies after its assessment is withdrawn, because the signature is about the content. To learn that it
was withdrawn, ask: `POST /api/v1/tools/verify`, or `GET /api/v1/tools/assessments/{id}`.

## Keys

`GET /api/v1/tools/keys` lists the public keys: `keyId`, `algorithm` (`ed25519`), `publicKey` (base64 of
the 32-byte key). Keep the key from a source you trust, not from the same response as the assessment.

Key rotation: a new key gets a new `keyId`; envelopes name the key that signed them, and earlier keys stay
listed so earlier assessments keep verifying. A key that must no longer be trusted is removed from the list
and its assessments are withdrawn and reissued.

The signing key is held outside the scanner: the scanner produces a record and never sees a private key.
On the local emulators a fixed development key (`local-development`) is used; its signatures prove nothing
outside a test. **No production key exists yet**, so a deployed registry would publish unsigned assessments
until one is configured.

## Verifying offline

Steps, in any language:

1. Check `payloadType` is `application/vnd.in-toto+json`.
2. Base64-decode `payload`. Build the pre-authentication encoding shown above.
3. Verify `signatures[].sig` over it with the Ed25519 public key for `keyid`.
4. Parse the payload. Check `_type` and `predicateType`.
5. Check `subject[0].digest.sha256` equals the SHA-256 of the file you actually have.

TypeScript:

```ts
import { verifyToolAssessment } from '@accreditedagentic/sdk/tools'

const result = await verifyToolAssessment(envelope, { [keyId]: publicKeyBase64 }, { expectSha256: sha256OfMyFile })
if (!result.valid) throw new Error(result.reason)
// result.record is the assessment; result.subject is the file it is about
```

Python:

```python
from accredited_agentic.tools import verify_tool_assessment

result = verify_tool_assessment(envelope, {key_id: public_key_base64}, expect_sha256=sha256_of_my_file)
if not result.valid:
    raise RuntimeError(result.reason)
```

Command line:

```bash
aa tools verify assessment.json --key <base64 public key> --artifact ./the-package.tgz
```

`reason` is one of `ok`, `malformed`, `wrong_payload_type`, `unknown_key`, `bad_signature`,
`wrong_statement_type`, `digest_mismatch`.

Without `--key` or `--keys` the command line fetches the key from the registry in the same run and says
that this is the weaker check. `--online` also asks the registry whether the assessment was withdrawn.

These helpers are in the repository. They are not in `@accreditedagentic/sdk` 0.2.0 on npm, and the Python
package is not on PyPI.

## Using an assessment in a policy

```ts
import {
  evaluateToolPolicy,
  fetchToolAssessment,
  lookupToolAssessments,
  riskyToolCombinations,
} from '@accreditedagentic/sdk/tools'

const [latest] = await lookupToolAssessments({ package: 'npm:some-mcp-server' })
const assessment = latest ? await fetchToolAssessment(latest.id) : null

const decision = evaluateToolPolicy(assessment, {
  deny: ['EXECUTE_COMMANDS', 'INITIATE_FINANCIAL_TRANSACTION'],
  requireApproval: ['DELETE_DATA', 'SEND_EXTERNAL_COMMUNICATION'],
  maxAgeDays: 90,
})
// decision.outcome: 'allow' | 'approval' | 'deny', with decision.reasons
```

The same in Python is `evaluate_tool_policy(assessment, {"deny": [...], "require_approval": [...]})`; it
accepts the camelCase names too, so one policy file serves both SDKs and `aa tools audit --policy`.

| Setting | Default | Meaning |
|---|---|---|
| `deny` | none | Capabilities you do not accept. Found (present or conditional) → `deny` |
| `requireApproval` | none | Capabilities a person must approve. Found → `approval` |
| `onUnknown` | `approval` | For a listed capability whose result is `unknown` or `not_assessed`: `approval` (a person decides), `present` (treat as found) or `ignore` |
| `onMissing` | `deny` | For no usable assessment: none, withdrawn, too old, another version or file, or failing a requirement below. `deny`, `approval` or `allow` |
| `requireVerified` | off | Require a valid result of the signature check, passed as `verified` |
| `requireCompleteCoverage` | off | Require that every source file was analyzed and tool definitions were found |
| `minEvidenceLevel` | none | `L0` to `L3`. Only L0 and L1 exist today, so `L2` refuses everything |
| `maxAgeDays` | none | An older assessment counts as missing |

Pass `expectVersion` or `expectSha256` to say which version or file you are about to run: an assessment of
another one counts as missing. A capability name that is not in the taxonomy is an error, not a rule that
quietly never matches.

`riskyToolCombinations([a, b, …])` adds up what was found across several tools given to the same agent,
for example one that reads untrusted content and another that runs commands. It informs; it decides
nothing.

What this is and is not:

- The policy is yours and is evaluated where you call it. Nothing is enforced: your code, or your pipeline
  through the exit code of `aa tools audit`, acts on the outcome. The MCP gateway does not read registry
  findings.
- Every rule can only make the outcome stricter. Nothing in a record can turn a `deny` you wrote into an
  `allow`, and no setting lets an assessment grant anything.
- `allow` means the policy found no reason to refuse in a static assessment of one package file. It does
  not mean the tool is safe.
