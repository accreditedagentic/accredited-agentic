# Agent Directory

A public directory of AI agent projects and frameworks, discovered automatically from public sources. A
directory entry is a **software project** (a repository, a package). It is never a deployed agent identity:
the agents an organization registers and runs stay in that organization's agent registry, and the two are
connected only when a verified owner links its own agents to its own project.

Status: the code runs against the real public APIs from the command line and passes its unit tests; its
routes are registered and it runs on the emulators. **It is not deployed.** Nothing here has had an
independent security review.

## Rules the code keeps

- **Nothing is invented.** A value the sources did not give is `null`, an empty list or `"no evidence"`.
  Ingestion never creates a record to reach a target count.
- **Every value is traceable.** Each record carries `citations`: the exact request (`source`, `url`,
  `fetchedAt`) and the `fields` that rest on it. `uncitedFields()` in `dedupe.ts` checks this and the
  ingestion summary counts records that fail it (zero in the measured run below).
- **A listing has to earn its place.** Discovery is by topic and keyword, which anyone can put on
  anything. A project is written as a listing only when it passes the relevance gate below. The target
  count is a ceiling, never a quota: fewer accurate listings are better than more.
- **A status is only what its evidence supports.** A discovered project is never shown as claimed,
  registered, monitored or evaluated. Ingestion cannot change a listing's status or owner.
- **Upstream text is untrusted.** It is reduced to plain text and cut to length; addresses must be `https`
  on a public-looking host; licenses must be known SPDX identifiers; names are validated before they are
  used in a request.

## Layout

```
packages/contracts/src/directory.ts    Vocabulary, stored documents, API shapes, request schemas (zod)
packages/server/src/directory/
  http.ts          The only way out: host allowlist, redirects, budget, rate limits, backoff, size caps
  normalize.ts     Sanitizing, canonical repository addresses, SPDX licenses, evidence-only classification
  sources/         github.ts, npm.ts, pypi.ts (the DirectorySource interface in types.ts), osv.ts
  dedupe.ts        Keys, merging per-source facts into one record, citations
  history.ts       Change history (diff of two records, bounded)
  status.ts        Status derived from evidence
  pipeline.ts      Discovery paging, refresh and enrichment of one project, in-memory collection (no storage)
  store.ts         Firestore writes: project + index row, status recompute, cached index
  ingest.ts        runDirectoryDiscovery, runDirectoryRefresh, re-ingest of one project, the run lease
  claims.ts        Claims, proof of ownership, owner details, agent links, reports
  public.ts        List, detail, stats
  admin.ts         Queue, decisions, visibility, revoke, assessment
  routes.ts        directoryRoutes
scripts/directory-ingest.ts            The same pipeline from the command line, without Firestore
tests/directory/                       Unit tests (*.test.ts) and emulator tests (*.emu.test.ts)
```

`http.ts`, `normalize.ts`, `sources/*`, `dedupe.ts`, `history.ts`, `status.ts` and `pipeline.ts` import
neither Firestore nor the server's configuration. The server and the command-line run share them.

## Statuses

`DIRECTORY_STATUSES = ['discovered', 'claimed', 'registered', 'monitored', 'evaluated']`

| Status | Meaning | Evidence stored in `statusEvidence` |
| --- | --- | --- |
| Discovered | Found in public sources; nobody has claimed it and nothing has been verified, registered or assessed. | none |
| Claimed | An organization proved control of the repository or package. | `claimed`: claim id, organization id, method, time verified |
| Registered | The owner has linked at least one of its registered agents to the project. | `registered`: organization id, the linked agent ids that exist in its registry, time checked |
| Monitored | A linked agent of the owner has reported an event in the last 7 days. | `monitored`: agent id, time of its last event, time checked |
| Evaluated | An assessment record id is attached. | `evaluated`: assessment id, time attached |

`deriveDirectoryStatus()` computes the status and evidence; `statusOf()` reads a status off stored evidence
at a given time, so a monitored status whose event has aged past 7 days reads as registered on the next
request without waiting for a job. Links count only under a verified claim, and only agents that exist in
the claiming organization's own registry (`organizations/{org}/agents/{id}`, not deleted) count. The agent's
`lastEventAt` is the field the event ingestion already maintains (throttled to one write per 30 seconds).

`evaluated` outranks the others and needs only an attached assessment id. The id is attached by an
administrator; the directory does not check that the id names an existing assessment record, because it
has no knowledge of that collection. If it should, `attachAssessment()` in `admin.ts` is the place.

The public API returns dates and counts as evidence. Organization ids, claim ids and agent ids are returned
only to the owner (`GET /directory/mine`) and to staff.

## The record

`AgentProjectRecord` (what the command-line run writes) and `AgentProjectDoc` (what Firestore stores: the
record plus status, claim, owner-provided details, links, moderation, change history).

| Field | Source |
| --- | --- |
| `id`, `slug`, `key` | The deduplication key, and the same with `/` and `:` replaced by `~` |
| `name`, `developer`, `developerKind`, `description` | GitHub first, then npm, then PyPI. For a package, the developer is the npm scope or the PyPI author name; email addresses are never stored |
| `repositoryUrl` | Canonical form of the key |
| `websiteUrl`, `documentationUrl` | GitHub homepage, npm homepage, PyPI `project_urls` |
| `license` | SPDX identifier or expression from GitHub, npm, or PyPI (`license_expression`, an unambiguous classifier, or a short `license`). `NOASSERTION`, `UNLICENSED` and free text are `null` |
| `languages` | GitHub only (primary language from search, full list after enrichment). A package's ecosystem is not taken as proof of a language |
| `topics` | GitHub topics and package keywords |
| `kind` | `framework`, `agent`, `toolkit`, `mcp-server` or `unknown`, on positive evidence only (see Kind), with `kindEvidence` |
| `relevance` | `{ score, signals[{ strength, evidence }], notSoftware }` (see Relevance gate) |
| `framework` | A known framework, only with evidence (own package, then a required dependency, then a topic), with `frameworkEvidence`; otherwise `null` |
| `supportedModels`, `supportedTools` | Provider and tool families shown by dependencies (including optional extras) or topics, with evidence lists. Empty means no evidence, not "none" |
| `mcp` | `yes` with `mcpEvidence`, otherwise `no evidence` |
| `latestVersion`, `releases` | The primary package (npm, then PyPI), else GitHub releases. At most 20 releases |
| `lastUpstreamUpdate` | Latest of the repository's last push and the packages' latest release |
| `securityPolicyUrl` | Set when `SECURITY.md` exists at the root, `.github/` or `docs/` of the default branch |
| `vulnerabilities` | OSV for each linked npm / PyPI package and GitHub's published repository advisories: `id`, `aliases`, `summary`, `severity` (the label the source gives), `sourceUrl`, `source`. At most 50, flagged when truncated |
| `vulnerabilitiesCheckedAt` | `null` until a vulnerability source was asked. An empty list with a time means none are listed |
| `popularity.stars`, `popularity.weeklyDownloads` | As reported, each with its `source` and `asOf` |
| `packages`, `flags.fork`, `flags.archived`, `upstreamMissing`, `sources` | |
| `citations` | `{ source, url, fetchedAt, fields[] }` |
| `dateDiscovered`, `dateLastReviewed`, `enrichedAt` | First seen; last time any source was read; when every detail request had completed |
| `facts` | What each source said, kept so the record can be rebuilt. Not returned by the public API |

OSV answers for every published version of a package, so a listed vulnerability may already be fixed in the
current release. The directory shows what is documented and links to it; it does not score, re-rate or
claim that a project is or is not vulnerable.

## Kind

`detectKind()` in `normalize.ts`. A kind needs positive evidence, and the evidence is stored in
`kindEvidence` (`description:<clause>`, `topic:<x>`, `name:<x>` or `package:<x>`). A topic such as
`ai-agents` says only that a project has something to do with agents, and most projects carrying it are
tools, skills or infrastructure *for* agents, so it is never enough for `agent`. In order:

1. Reading material (see the gate) has no kind.
2. `mcp-server`: the name has that shape (`x-mcp-server`, `x-mcp`), or the description says "MCP server".
3. What the description says the project is: the noun that closes each of its first three statements,
   before any "for …", "with …" or "that …" (`headNouns()`). `agent`, `assistant`, `copilot` or `chatbot`
   gives `agent`; `framework`, in a clause about agents or LLMs, gives `framework`; `SDK`, `library`,
   `toolkit`, `kit`, `plugin`, `tools` or `skills` gives `toolkit`. A statement that opens with an
   instruction ("Ship durable AI agents …", "Build your own agent …") or is about what the project does
   to something else ("turns your agent into …") says nothing about what the project is.
4. `mcp-server`: an MCP-server topic.
5. `framework`: it is a known framework's own package, has an agent-framework topic, or the description
   calls it an agent framework.
6. `toolkit`: a toolkit or SDK topic.
7. Otherwise `unknown`.

"Open source AI coding agent. Designed for large projects" is an `agent`. "Memory library for building
stateful agents" is a `toolkit`. "Search infrastructure for AI" and "Stealth browser infrastructure for AI
agents" are `unknown`: nothing says which of the four kinds they are, and the directory does not guess.
Descriptions in scripts written without spaces are not read this way; those projects get a kind only from
a name, topic or package.

## Relevance gate

`assessRelevance()` and `relevanceGate()` in `normalize.ts`: pure functions, tested on real projects in
`tests/directory/relevance.test.ts`. A discovered project that does not pass is **not written**: it gets
no document, no index row and no page, and the run counts it under the reason it failed.

The score adds each strength of evidence once (`relevance.signals` keeps what counted):

| Strength | Points | Evidence |
| --- | --- | --- |
| weak | 1 | A topic or keyword the project gave itself that names agents, LLMs or MCP |
| stronger | 2 | The opening sentence of its own description states an agent, LLM or MCP purpose. A mention further down, inside parentheses, or as "agent-ready" / "AI-native" does not count |
| strong | 3 | It is, or requires, a known agent framework or MCP SDK (its own package, or a required dependency; optional dependencies do not count) |

The gate, in order:

1. **Not a software project.** Reading material and lists of links are out whatever their score: a topic
   such as `awesome-list`, `roadmap`, `tutorial` or `interview-questions`, a name starting `awesome-`, or a
   description that says it is a roadmap, list, course, tutorial, book, guide or set of lessons.
   `relevance.notSoftware` holds the evidence.
2. **Low relevance.** `score < minRelevanceScore` (default 3: a topic *and* a stated purpose, or a
   framework / MCP SDK dependency by itself). A repository with an `ai-agents` topic and a description
   that does not mention agents scores 1 and is out, however many stars it has.
3. **Below popularity floor.** It must meet one floor that applies to it, from figures the search
   responses already carry: `minGithubStars` (default 500) for a repository, `minNpmWeeklyDownloads`
   (default 5000) for an npm package. A project with both needs only one, so a small package of a
   well-known repository is listed with it. PyPI reports no popularity figure, so a project known only
   through PyPI has no floor to meet; those come only from the configured seed list.

The gate applies when discovery would create a listing. A project that is already listed is updated
whatever the gate says, and is not removed if it later falls below it: an administrator restricts or
suspends it. Because a project that fails is not stored, it is not enriched either, so dependency evidence
(which for a repository arrives with enrichment) cannot rescue it; it is judged again from the search
result on every discovery cycle. An administrator's edit to the thresholds takes effect on the next run.

On the 1,000 records of the first measured run (no gate), the default thresholds keep 372: 293 fail on
relevance, 35 are reading material and 300 are below a floor. With the download floor at 2000, 1000 and 0
the same records keep 499, 598 and 672.

## Sources

Each source implements `DirectorySource` (`discover` a page from a cursor, `fetch` one project, `enrich`
it). Adding one means a file in `sources/`, an id in `DIRECTORY_SOURCE_IDS`, and an entry in `SOURCES`.

| Source | Discovery | Detail |
| --- | --- | --- |
| GitHub | `GET api.github.com/search/repositories?q=topic:<topic>`, most-starred first, 100 a page, up to 10 pages a topic (the API's own limit of 1000 results) | `/repos/{o}/{r}`, `/languages`, `/releases`, `/security-advisories`; `SECURITY.md`, `package.json`, `pyproject.toml` from `raw.githubusercontent.com` |
| npm | `GET registry.npmjs.org/-/v1/search?text=keywords:<keyword>`, 250 a page, up to 1000 a keyword | The package document, `api.npmjs.org/downloads/point/last-week/<name>`, OSV |
| PyPI | No search API exists and HTML is not scraped: a configured list of package names, 5 a page | `GET pypi.org/pypi/<name>/json`, OSV |

A source with several search terms asks them **in turn**, one page each (`termTurn()` in
`sources/types.ts`): the first page of every GitHub topic before the second page of any, and the same for
npm keywords. No single term supplies a run before the others have been asked.

**Share cap.** Listings whose primary source is one source (GitHub, else npm, else PyPI) may take at most
`maxSourceShare` of `targetCount` (default 0.6, so 600 of 1000). A source at its cap is not asked again in
that run and creates nothing; what it already holds is still refreshed. The server counts what each source
holds from the index, so the cap holds across runs.

Packages a repository's own manifests declare are looked up too, and linked only when the package's own
repository field points back at that repository.

**No HTML page is requested anywhere.** All requests go through `DirectoryHttp`:

- **Allowlist.** `api.github.com`, `raw.githubusercontent.com`, `registry.npmjs.org`, `api.npmjs.org`,
  `pypi.org`, `api.osv.dev`; `https` only, no credentials in the address, no port. A redirect is followed
  only within the same host.
- **Identity.** `User-Agent: accredited-agentic-directory`. Unauthenticated by default. `AA_GITHUB_TOKEN`,
  if set, is sent to `api.github.com` and to no other host. No personal or account detail is sent.
- **Rate limits.** `x-ratelimit-remaining`, `x-ratelimit-reset`, `x-ratelimit-resource` and `retry-after`
  are read on every response. A window known to be empty is not asked again: the client sleeps when the
  reset is within `maxWaitMs` (15 s for scheduled runs, 75 s for the command line) and otherwise fails that
  source for the run, which resumes from its cursor next time.
- **Backoff.** 429, 5xx, a rate-limited 403 and network errors are retried with exponential backoff
  (1 s base, 30 s cap, jitter over the upper half, never sooner than `retry-after`), at most 4 tries.
- **Budget.** Every request, retry and redirect counts against a per-run budget.
- **Size and time.** Bodies are read with a byte cap (2 MiB by default) and a 20 s timeout.

What the unauthenticated limits allow: GitHub search is 10 requests a minute and gives 100 repositories
each, so discovery is fast. GitHub's core API is 60 requests an hour and full detail costs about 4 of
them per repository, so about 15 repositories an hour can be fully enriched without a token. Raw files,
npm, PyPI and OSV are not bound by that limit, and enrichment is recorded part by part so a pass that the
quota interrupts is finished by a later one. A token raises the core limit to 5000 an hour.

## Deduplication

One project per canonical repository address: host, owner and repository lowercased, `.git` and trailing
slashes removed, `http`, `git://`, `git+https://`, `git@host:` and `github:` forms all reduced to
`https://host/owner/repo`. Known forges are `github.com`, `gitlab.com`, `bitbucket.org` and `codeberg.org`.

- A package whose repository field names a repository joins that repository's project.
- A package with no (recognizable) repository is its own entry, `npm:<name>` or `pypi:<name>`.
- If such an entry later names a repository, its stand-alone entry is folded into the repository's project
  (unless it has been claimed, in which case it is left and an audit event asks for review).
- A project holds at most 10 packages per ecosystem (large monorepos); further ones are counted and dropped.
- Forks are skipped unless `includeForks` is set, and flagged when included. Archived repositories are
  included and flagged.

## Updates and change history

The stored record is always rebuilt from the per-source facts. Re-ingesting compares the rebuilt record
with the stored one and appends `{ field, old, new, at, source }` for each descriptive field that differs
(`TRACKED_FIELDS` in `history.ts`; star counts, download counts and the last-push time are excluded because
they move constantly). The list keeps the newest 50 entries and cuts long values.

A repository or package that answers 404 is marked `upstreamMissing: true`. Its listing and everything
known about it are kept. A repository that now answers under another name is flagged the same way and the
new address is ingested as its own project.

## Claims

1. A member with `agents.manage` (owner or admin) of an organization starts a claim. The server issues a
   random token (`aa-claim-` + 24 random bytes). It is not a secret: it proves control by being published.
2. The owner publishes it:
   - **GitHub repository:** a file `accredited-agentic.txt` or `.well-known/accredited-agentic.txt` on the
     default branch with the token on a line of its own. Read through `raw.githubusercontent.com`.
   - **npm-only listing:** `"accreditedAgentic": "<token>"` in the latest published `package.json`. Read
     from `registry.npmjs.org/<name>/latest`.
   - **PyPI-only listings and repositories on other forges:** there is no automatic proof yet. The claim
     waits in the admin queue and a person approves or rejects it.
3. `verify` fetches the proof and compares tokens in constant time. On a match, inside one transaction that
   checks the listing is still unclaimed, the listing gets its owner and the status is derived again.

Claims expire after 7 days, are limited per organization per day (`claimsPerOrgPerDay`, default 5), allow
20 verification attempts at least 10 seconds apart, and are audited. A listing claimed by one organization
cannot be claimed by another; an administrator can revoke a claim, which also removes its links and
owner-provided details and returns the listing to discovered.

Owners can submit descriptive details (`description`, `websiteUrl`, `documentationUrl`,
`securityPolicyUrl`, `supportedModels`, `supportedTools`). They are stored in `ownerProvided`, separate from
the discovered values, labelled `provided by the owner`, sanitized, and never merged into the record.

Anyone signed in with a verified email can report an inaccuracy (limited per person per day). A report
changes nothing by itself: it waits in the admin queue.

## API

All under `/api/v1/directory`. Everything answers `503 NOT_CONFIGURED` unless the directory is enabled
(`AA_DIRECTORY_ENABLED=true`; on by default only on the emulators).

| Method and path | Who | What |
| --- | --- | --- |
| `GET /stats` | public | Real counts by status, kind and source |
| `GET /vocabulary` | public | Statuses with labels and meanings, kinds, sources |
| `GET /projects` | public | `q`, `status`, `kind`, `language`, `framework`, `license`, `mcp` (`yes` / `no-evidence`), `sort` (`relevance`, `stars`, `downloads`, `updated`, `discovered`, `name`), `page`, `pageSize` (≤ 100) |
| `GET /projects/:id` | public | The record, citations, status with evidence dates, owner-provided details, change history |
| `POST /projects/:id/reports` | signed in | Report an inaccuracy |
| `GET /mine` | member (`agents.read`) | The organization's claims and owned listings |
| `POST /projects/:id/claims` | member (`agents.manage`) | Start a claim |
| `POST /claims/:claimId/verify` | member (`agents.manage`) | Check the published token |
| `DELETE /claims/:claimId` | member (`agents.manage`) | Cancel a pending claim |
| `PUT /projects/:id/owner-details` | owner | Owner-provided details |
| `POST /projects/:id/agents`, `DELETE /projects/:id/agents/:agentId` | owner | Link or unlink one of the organization's agents |
| `GET /admin/overview`, `GET /admin/queue`, `GET /admin/projects/:id` | staff | Counts, settings, cursors, runs; open reports and pending claims; everything stored about a project |
| `POST /admin/reports/:id/approve\|reject`, `POST /admin/claims/:id/approve\|reject` | staff | Decide |
| `POST /admin/projects/:id/visibility` | staff | `listed`, `restricted` (hidden from lists, notice on its page) or `suspended` (page removed) |
| `POST /admin/projects/:id/revoke-claim`, `/clear-owner-details`, `/assessment`, `/reingest` | staff | |
| `POST /admin/run` | staff | One small discovery pass now (ignores the discovery switch, never the emergency stop) |
| `GET /admin/settings`, `PUT /admin/settings` | staff | Settings below |

Staff means the same `registry_admin` custom claim that guards Registry Management. Claim approval,
revocation and attaching an assessment also need a recent sign-in.

## Settings and switches

Two switches, like the model registry:

- `AA_DIRECTORY_ENABLED` (environment). Routes answer only when it is `true`. Default: on for the
  emulators, off when deployed.
- `enabled` (stored setting, `directorySettings/automation`). Scheduled discovery and refresh run only when
  it is `true`. **Default `false` everywhere**, so nothing reaches outside until an administrator turns it on.

| Setting | Default |
| --- | --- |
| `enabled`, `emergencyStop` | `false`, `false` |
| `githubTopics` | `ai-agents`, `ai-agent`, `agent-framework`, `llm-agents`, `autonomous-agents`, `mcp-server`, `multi-agent` |
| `npmKeywords` | `ai-agent`, `ai-agents`, `agent-framework`, `llm-agent`, `mcp-server`, `multi-agent` |
| `pypiSeeds` | 20 package names (see `DEFAULT_DIRECTORY_SETTINGS`) |
| `requestBudgetPerRun` | 120 |
| `targetCount` | 1000 |
| `includeForks` | `false` |
| `minRelevanceScore` | 3 (0 to 6) |
| `minGithubStars` | 500 |
| `minNpmWeeklyDownloads` | 5000 |
| `maxSourceShare` | 0.6 (0.05 to 1) |
| `claimsPerOrgPerDay`, `reportsPerUserPerDay` | 5, 10 |

Other environment variables: `AA_GITHUB_TOKEN` (optional), `AA_DIRECTORY_RUN_DEADLINE_MS` (default 240000).

## Scheduled entry points

```ts
runDirectoryDiscovery(budget?)   // one bounded pass; resumes from directoryState/cursors
runDirectoryRefresh(limit = 25)  // re-checks the projects whose detail was checked longest ago
```

Both return a summary and do nothing (saying why) when the directory is not enabled, discovery is off, the
emergency stop is set, or another run holds the lease (`directoryState/lease`, 10 minutes). Discovery walks
one page from each source in turn, writes the candidates that pass the relevance gate, stores the cursor
after each stored page, stops creating listings at `targetCount` or at a source's share cap, and spends
what is left of its budget refreshing the stalest projects. The run summary has `counts.notListed`,
`notListed` by reason, and `createdBySource`. When every source has
finished, the next run starts a new cycle from the top. Newly discovered projects are first in the refresh
queue (`lastCheckedAt` is epoch 0 until their detail has been checked).

## Command line

```
tsx scripts/directory-ingest.ts --target 1000 --out .runtime/directory-ingest.json
    [--budget 400] [--enrich N] [--sources github,npm,pypi] [--max-wait 75]
    [--topics a,b] [--keywords a,b] [--pypi a,b] [--include-forks]
    [--min-score 3] [--min-stars 500] [--min-downloads 5000] [--max-share 0.6]
```

Runs the same sources, normalization, deduplication and relevance gate against the real APIs, without
Firestore, and writes `{ summary, settings, records }`. Every candidate is held in memory for
deduplication; only listings are written to the file. The summary has candidates, distinct projects and
listings per source, projects seen, projects not listed by reason, repeat sightings, duplicates merged,
packages dropped, kinds, requests by host, retries, rate-limit waits, errors, and the cursors it stopped
at. `--target` is a ceiling: when fewer projects pass, the file holds fewer and says so.

Two measured runs, both unauthenticated with `--target 1000 --budget 300`. Numbers differ from run to run
as the sources change.

| | 2026-12-30, before the gate | 2026-12-30, with the gate (defaults) |
| --- | --- | --- |
| Listings written | 1000 | 936 |
| Projects seen | 1000 (stopped at the target) | 4354 |
| Not listed | not applicable | 3418: 2188 below a popularity floor, 1117 low relevance, 105 not software, 8 share cap |
| By primary source | first supplied by GitHub 389, npm 603, PyPI 8 | GitHub 600 (at its cap), npm 327, PyPI 9 |
| Kind | agent 700, mcp-server 175, toolkit 70, framework 43, unknown 12 | unknown 382, mcp-server 257, toolkit 110, framework 108, agent 79 |
| Requests | 104 | 145 (0 retries, 1 rate-limit wait, 0 errors) |
| Time | 27 s | 85 s |
| Records with an uncited field | 0 | 0 |

In the second run GitHub was asked for two pages of each of its seven topics before reaching its share,
and npm for every page of every keyword.

## Firestore

Collections, all server-only (they fall under the deny-all rule in `firestore.rules`):

| Collection | Contents |
| --- | --- |
| `directoryProjects` | `AgentProjectDoc`, id = slug |
| `directoryIndex` | `DirectoryIndexEntry` per project, and `_state` (a version counter for the cached index) |
| `directoryClaims`, `directoryReports` | |
| `directoryAuditEvents` | Append-only |
| `directorySettings` | `automation` |
| `directoryState` | `cursors`, `runs`, `lease` |

Every query is an equality filter, an `array-contains`, or an ordering on a single field, so no composite
index is needed.

## Tests

- `tests/directory/*.test.ts`: unit tests on recorded, trimmed responses from the real APIs
  (`tests/directory/fixtures`) and a stand-in for `fetch`. No network, no emulators.
- `tests/directory/*.emu.test.ts`: ingestion, claims and route permissions against the emulators, with
  upstream requests answered from a table.

## Known limits

- Kind and relevance are read from topics, names, dependencies and the wording of a one-line
  description. About four in ten listings in the measured run have kind `unknown`, because their
  description says what they are for and not which kind of thing they are. A project tagged `mcp-server`
  or `agent-framework` that is mainly something else takes that kind from its own topic; `kindEvidence`
  shows why.
- The gate still lets through projects that are only adjacent to agents when their opening sentence
  mentions agents (a job queue "for Bun and AI agents", a repository of samples for an agent SDK), and it
  keeps out real agent projects whose opening sentence does not (in the first run: AutoGPT, LibreChat,
  Daytona). An administrator can lower `minRelevanceScore`; there is no per-project override yet.
- A listing that later falls below the gate is not removed automatically.
- The share cap also binds GitHub: with the defaults it stops at 600 listings even when more would pass.
- Without a token, full GitHub detail reaches about 15 repositories an hour.
- PyPI discovery is a seed list plus packages that discovered repositories declare.
- Download counts exist for npm only; PyPI's JSON API does not report them.
- Only GitHub repositories are fetched for detail; a project on another forge keeps what its packages say.
- The public list is filtered in memory from a cached index, as the model registry's is. That is sound for
  thousands of projects, not for hundreds of thousands.
- An organization's name is shown publicly on a listing it has claimed.
