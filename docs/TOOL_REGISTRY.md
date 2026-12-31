# Tool Registry

An open index of MCP servers and the tools they define, with evidence of what their published code is able
to do. It sits beside the Agent Directory (software projects) and the Model Registry (model files): this one
is about tools.

Status: built and tested on the local emulators, and run there against the real official MCP Registry, npm
and PyPI. **It is not deployed and not switched on.** Nothing here has had an independent security review.

## What it is, and what it is not

- A **server** is one MCP server: an entry in the official MCP Registry, or an npm or PyPI package.
- A **tool** is one tool a server defines. Tools are only known for servers that have been assessed,
  because they are read from the server's code.
- An **assessment** is a record of what static analysis of one published package version found, with the
  file, line and rule behind every statement, and the limits of the analysis.

It is not a rating. There is no score, no ranking and no badge. A server with no findings has not been shown
to be safe; a server with findings has not been shown to be harmful. A finding says the code is able to do
something.

## Where records come from

| Source | How | What is taken |
|---|---|---|
| Official MCP Registry | `GET https://registry.modelcontextprotocol.io/v0.1/servers`, by cursor, then `updated_since` | name, title, description, version, repository, packages, remote endpoints, status |
| npm | `registry.npmjs.org/<name>` | versions, license, repository, tarball address and digest |
| PyPI | `pypi.org/pypi/<name>/json` | versions, license, project links, wheel or sdist address and digest |

Only those hosts (and `files.pythonhosted.org`) can be contacted: the fetcher has an allowlist, follows
redirects by hand and re-checks every hop. Nothing is scraped. Discovery from GitHub and from other
registries is not built.

All of this metadata is the publisher's. It is stored as plain text and never treated as fact: the
"publisher" is the name in the entry, not a verified identity.

A server found both in the MCP Registry and by package name is kept as two records that point at each other
("same package, other records"); they share one assessment history through the package.

## The pipeline

```
Discover → Retrieve → Verify artifact → Analyze → Record evidence → Sign → Publish → Monitor
```

1. **Discover.** The sync reads the MCP Registry page by page, saves its cursor after every page, and after
   a complete pass asks only for what changed. A version it has not seen is added to the server's history;
   earlier versions and assessments are kept.
2. **Retrieve.** For a queued server the latest package version is resolved and downloaded (npm tarball;
   PyPI wheel, else sdist), up to a size limit.
3. **Verify artifact.** The bytes are checked against the digest the package registry publishes. A mismatch
   stops the job and marks the server "set aside for review".
4. **Analyze.** `@aa/toolscan` unpacks the archive in memory (path and size limits) and parses the
   JavaScript, TypeScript and Python files. Nothing is installed, imported or run.
5. **Record evidence.** Each finding keeps its rule, file, line and API. A source line is quoted only when
   the package license is a recognized open-source one.
6. **Sign.** The record becomes an in-toto statement in a DSSE envelope (see
   [the assessment format](TOOL_ASSESSMENT_FORMAT.md)). Without a configured key it is published unsigned
   and says so.
7. **Publish.** The server record, its tool list and the search index are updated.
8. **Monitor.** When a later sync sees a new version of a server that was assessed, it is queued again and
   shown as "assessed, older version" until the new assessment exists.

There is no review step by a person in this pipeline and no sandbox step: evidence levels L2 and L3 are
defined but nothing reaches them.

Jobs are idempotent (one job document per server), retried three times with 10, 20 and 40 minute waits, and
then parked as failed with the reason. Unsupported archives, missing packages and integrity failures are not
retried. A daily limit and an emergency stop apply before any work starts.

## The analysis, briefly

Rules match calls to known APIs by following each file's own imports: `fs.readFile` counts when `fs` was
imported from `node:fs` in that file, not because something is called `readFile`. Tool definitions are read
from `server.tool(...)`, `registerTool(...)`, tool arrays and Python `@mcp.tool()` decorators; each finding
is then traced to the tools whose handlers reach it through same-file and relative-module calls.

Twenty capabilities are defined ([taxonomy](https://accreditedagentic.com/api/v1/tools/taxonomy)). Each gets
one of five results: present, conditional (every instance sits behind a condition in the code), absent
within the analyzed scope, unknown, or not assessed. "Absent" is only stated for a capability the rules can
speak to, when every source file was analyzed and tool definitions were found; otherwise the result is
unknown.

Things deliberately not inferred:

- A POST request is not a write. Search and query APIs use POST. Only PUT, PATCH and DELETE requests, and
  known write APIs, count as writing external data.
- Running a command does not contradict a "read-only" annotation. Writing, deleting, sending and paying do.
- `openWorldHint: false` is not contradicted by network access to the publisher's own service.
- A module loaded by a computed name is recorded as a gap in coverage, not as code execution.
- A package in which no tool definition is found is marked incompletely covered: its logic is probably in a
  dependency, and dependencies are not analyzed.

## Measured so far

Local emulators, 30 December 2026, real upstream services:

| | |
|---|---|
| Servers read from the official MCP Registry | 112,496 (13 entries unusable and skipped) |
| …with an npm or PyPI package the scanner can read | 31,514 |
| …remote only, or another package type | 80,982 |
| Time for the full first sync | 206 seconds, 1,126 pages |
| Curated packages resolved against npm and PyPI | 42 of 42 |
| Assessed (static, L1) | 42 |
| Tools read from their code | 489, in 29 of the 42 |
| Assessments marked incompletely covered | 15 |
| Assessments with at least one finding | 6 |
| Time to resolve, download, verify, analyze and sign all 42 | 15 seconds |
| Sandbox-tested | 0 (not built) |
| Reviewed by a person under a defined procedure | 0 |

On six hand-written packages with known behaviour the rules give no false positive and no false negative.
That set was written by the authors of the rules. The first run on the 42 real packages produced findings
that were wrong (a POST read as a write, `kubectl get` flagged against "read-only", `__import__('pkgutil')`
read as code execution); the rules were corrected and tests added. Error rates on real packages have not
been measured against independent ground truth, and should be assumed to be non-zero.

## Switches and settings

| | Default | Meaning |
|---|---|---|
| `AA_TOOLS_ENABLED` (environment) | off when deployed, on with emulators | Every Tool Registry route answers "not configured" while off |
| `syncEnabled` | off | The hourly job reads the MCP Registry |
| `scanEnabled` | off | The hourly job works through the assessment queue |
| `emergencyStop` | off | Stops both, at once |
| `autoAssess` | `none` | `curated` also queues the curated list after a sync |
| `syncPagesPerRun` | 20 | 100 servers a page |
| `scansPerRun` / `scansPerDay` | 5 / 60 | Hard limits on assessments |
| `maxArtifactMb` | 30 | Larger packages are not downloaded |
| `freshnessDays` | 90 | When an assessment is due again |

The stored settings are changed by staff under Registry Management, with a reason, and each change is in
the audit log. An operator can also give them initial values in the deploy configuration:
`AA_TOOLS_OPERATOR_SETTINGS='{"syncEnabled":true,"scanEnabled":true}'`. The values go through the same
limits as staff input, a setting staff have stored always wins, and the emergency stop cannot be set this
way. When scheduled scanning is on, the hourly job puts the curated list in the queue once. The Agent
Directory and the model catalog take `AA_DIRECTORY_OPERATOR_SETTINGS` and `AA_CATALOG_OPERATOR_SETTINGS`
the same way, for their `enabled` switch only. Values set this way are not in the audit log: they are in
the deploy configuration.

Settings are changed by platform staff under Registry Management → Tool Registry, with a written reason and
a recent sign-in, and every change is in the audit trail.

## Storage

Firestore collections, all closed to clients by the rules (the API is the only reader and writer):
`toolServers`, `toolAssessments`, `toolIndex`, `toolJobs`, `toolReports`, `toolAuditEvents`, `toolSettings`,
`toolState`, `toolDatasetReleases`.

Search does not scan collections. `toolIndex` holds every public server as compact rows in 512 compressed
buckets chosen by a hash of the server id; the API loads them into memory once per index version and
answers every search and filter from there. A change to a server rewrites one bucket.

No package artifact and no third-party source file is stored. An assessment keeps short quoted lines as
evidence, only for packages under a recognized open-source license.

## Expected running cost

Estimates from Firebase list prices and the measured counts above, not from a bill.

| Activity | Firestore operations | About |
|---|---|---|
| First full sync (112k servers) | ~112k writes, ~112k reads, 512 bucket writes | under $0.50, once |
| Hourly sync after that | proportional to servers changed upstream, plus one bucket write each | cents a month |
| One assessment | ~6 writes, one package download (≤30 MB) | 60 a day ≈ 11k writes a month: cents |
| API cold start | 513 reads to load the index | negligible |
| Storage | ~112k small documents | well under $1 a month |

The hourly job already exists and already runs; these add work to it only when the switches are on. The
part to watch is memory, not money: the API holds the whole index in memory, which at 112k servers is the
largest thing it holds. It has not been load-tested when deployed.

## Corrections, reports and disclosure

A wrong assessment is withdrawn, never edited: it stays readable, marked withdrawn with the reason, and the
server is assessed again. Anyone signed in can report an inaccurate finding, ask for a reassessment, suggest
a package or report a vulnerability from a server's page; staff accept or reject each with a written answer.
Reading never needs an account.

A newly found exploitable vulnerability is not published as a finding. The maintainer is told first.

## What is not built

- Sandbox (dynamic) testing, and therefore evidence level L2. No third-party package is ever executed.
- Review by a person under a defined procedure (L3).
- Discovery from GitHub or other registries; listing a running server's tools over MCP.
- Analysis of dependencies, of languages other than JavaScript, TypeScript and Python, and of remote-only
  servers.
- Vulnerability matching for declared dependencies.
- Enforcement in the MCP gateway from registry findings. The SDK helpers evaluate a policy you write, on
  your side; they do not change what the gateway allows.
- Parquet snapshots. The dataset is JSON Lines.
- Popularity. The registry collects no usage data.
- Production signing: it needs the Cloud KMS key that the Model Registry also waits for.

## Independence

Browsing, search, the dataset, the API, the scanner and offline verification are free and need no account.
Nothing a publisher or customer pays for changes a finding, the order of results, or whether a server is
listed.
