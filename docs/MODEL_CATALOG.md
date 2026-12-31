# Model catalog

The catalog is a wide, shallow tier next to the Model Registry. The registry indexes a model in depth: several provider requests per model, then an optional download, scan, archive and signed manifest. That is right for a reviewed model and too expensive for breadth. The catalog holds provider-reported metadata for on the order of 10,000 repositories at about one provider request per 500 to 1,000 of them, and a model moves to the deep index only when a person asks for it.

A catalog record says what the provider and the publisher declare. No file has been read, hashed, scanned or archived. Nothing in the catalog marks a model as reviewed, archived or downloadable, and no wording in it says a model is safe.

## What a record holds

A record (`CatalogModelDoc` in `packages/contracts/src/catalog.ts`) is built from one item of the provider's list response. A value the provider did not report is stored as `null`, and `null` always means "not reported".

| Field | Source | Notes |
|---|---|---|
| `publisher`, `name`, `repoUrl` | `id` | Ids without a namespace are skipped. |
| `providerRepoId` | `_id` | The provider's stable id. It survives a rename or a move. |
| `headRevision` | `sha` | The commit the metadata describes. |
| `downloadLocation` | `id`, `sha` | The repository's file tree at that commit. |
| `architecture`, `modelType`, `architectures` | `config.model_type`, `config.architectures`, else `gguf.architecture` | |
| `family` | the registry's existing `familyOf` rules, on the name and then the model type | |
| `parameterCount` | `safetensors.total` | Only what the provider reports. Never read from a name. `adapter: true` when the tags or library say the repository is an adapter, because the count then covers the adapter only. |
| `releasedAt` | `createdAt` | When the repository was created, which can differ from the model's announcement. The provider stamps every repository older than its records with one fixed date (2022-03-02); `releasedAtIsProviderFloor` is true for those. |
| `modifiedAt` | `lastModified` | |
| `licenseId`, `licenseName` | `cardData.license`, else the `license:` tag; `cardData.license_name` | As declared. |
| `licenseClass`, `licenseRule`, `licenseCaveats` | rules below | |
| `extraTerms` | `cardData` has `extra_gated_prompt`, `extra_gated_fields` or `license_link` | The same test the deep index uses. |
| `gated`, `gatedMode` | `gated` | |
| `pipelineTag`, `capabilities`, `modalities`, `categories`, `categoryEvidence` | `pipeline_tag`, `tags`, `library_name` | Capabilities use the registry's existing `capabilitiesFromTags`. |
| `contextLength`, `contextLengthBasis` | `config.max_position_embeddings` and similar keys when present, else `gguf.context_length` | In practice the list response carries a trimmed `config`, so the value comes from the GGUF metadata or is null. |
| `weightFormats` | file names in `siblings`, classified by the registry's existing `classifyFile` | |
| `quantization` | file names, tags, repository name, `config.quantization_config` | "Detected from file names and tags": see below. |
| `library`, `languages`, `baseModels`, `tags` | `library_name`, `cardData.language`, `cardData.base_model`, `tags` | Capped: 100 tags, 20 languages, 5 base models. |
| `downloads`, `likes` | `downloads`, `likes` | Provider-reported, by the provider's own definition. |
| `hasModelCard` | a `README.md` among the file names | |
| `fileCount` | number of file names listed | |
| `files`, `totalBytes` | not available | The list API reports neither sizes nor hashes. Both stay null and are filled only by the deep index. |
| `source` | | `{ provider, url, fetchedAt, via: 'list_api' }`. |

Every upstream string is untrusted. Strings are stripped of control and invisible characters and angle brackets and are capped; identifiers must look like identifiers; numbers and dates are range-checked; anything else becomes null (`packages/registry/src/catalog/normalize.ts`).

### The request

```
GET https://huggingface.co/api/models?sort=<key>&direction=-1&limit=<n>&expand[]=author&expand[]=cardData&…
```

The `expand[]` fields are author, cardData, config, createdAt, disabled, downloads, gated, gguf, lastModified, library_name, likes, pipeline_tag, private, safetensors, sha, siblings and tags. `expand[]` is used instead of `full=true&config=true` because it costs the same single request and also returns the card metadata (the declared licence), the safetensors totals (the parameter count), the GGUF header summary (the context length) and the `disabled` flag, which `full=true` leaves out. Later pages come from the `Link: <…>; rel="next"` header; the cursor is followed only when it points at `https://huggingface.co/api/models`.

## Licence classes

`LICENSE_CLASSES = ['open_source', 'open_weight', 'research_only', 'restricted', 'unverified']`. A class describes the licence the publisher declared, from its identifier. It is not legal advice, no licence text is read, and a class never by itself permits archiving or redistribution: that stays with the redistribution engine in `packages/registry/src/license.ts` and with a person.

The rules are a table in `packages/registry/src/catalog/license.ts`. The first rule that matches wins, and the restrictive rules come first.

1. **research_only**: `mrl`, `mnpl`, `apple-amlr`, `intel-research`, `tongyi-qianwen-research`, and any identifier that starts with `cc-by-nc`, contains `nc` as a separate part, or contains `noncommercial`, `non-commercial`, `non-production`, `research` or `evaluation-only`.
2. **restricted**: identifiers that say `proprietary`, `all-rights-reserved`, `commercial-…` or `closed-…`.
3. **open_source**: `apache-2.0`, `mit`, `mit-0`, `bsd`, `bsd-2-clause`, `bsd-3-clause`, `bsd-3-clause-clear`, `mpl-2.0`, `gpl`, `gpl-2.0`, `gpl-3.0`, `lgpl`, `lgpl-2.1`, `lgpl-3.0`, `lgpl-lr`, `agpl-3.0`, `cc0-1.0`, `unlicense`, `isc`, `zlib`, `bsl-1.0`, `artistic-2.0`, `epl-1.0`, `epl-2.0`, `eupl-1.1`, `eupl-1.2`, `ecl-2.0`, `afl-3.0`, `osl-3.0`, `ms-pl`, `ncsa`, `postgresql`, `ofl-1.1`, `lppl-1.3c`.
4. **open_weight**: the OpenRAIL family, `bigscience-bloom-rail-1.0`, `llama2` to `llama4`, `gemma`, `cc-by-2.0` to `cc-by-4.0`, `cc-by-sa-3.0`, `cc-by-sa-4.0`, `cdla-permissive-1.0`, `cdla-permissive-2.0`, `cdla-sharing-1.0`, `odc-by`, `odbl`, `pddl`, `etalab-2.0`, `apple-ascl`, `nvidia-open-model…`, `deepseek`, `qwen`, `tongyi-qianwen`, and identifiers that call themselves `open-weight`.

Then:

- No identifier, or `unknown`: **unverified**. If the repository is gated: **restricted** (access behind terms nobody declared).
- `other` says only that the terms are custom. The publisher's `license_name` is tried against the table, and may move the class to research_only or open_weight, never to open_source. A name the table does not know, or extra terms, or gating: **restricted**. Otherwise **unverified**.
- An identifier the table does not know: **unverified**, or **restricted** when gated.

Gating and extra terms do not change the class of a recognized licence. They are reported next to it as `licenseCaveats` (`gated`, `extra_terms`, `declared_by_name`).

The table agrees with the registry's licence policies, and a test holds that in place: every policy whose commercial use is prohibited is research_only, every conditional one is open_weight, and nothing classed open_source has a policy that is not permitted.

To extend the table, add an identifier or pattern to `LICENSE_CLASS_RULES` and a row to the table in `tests/catalog/license.unit.test.ts`. Read the licence first.

## Categories

`MODEL_CATEGORIES` and the rule for each are in `MODEL_CATEGORY_INFO` (contracts); the task and tag lists are in `packages/registry/src/catalog/categories.ts`. Categories come from evidence only. A model can have several. A model with no matching evidence has none, and `categoryEvidence` records what decided each one (for example `pipeline_tag:text-generation`).

| Category | Rule |
|---|---|
| Large language models | Task `text-generation` or `text2text-generation`, or one of those tags, or the `conversational` tag. This is the task family; it is assigned whatever the size. |
| Reasoning | Tag `reasoning` or `thinking`. |
| Coding | Tag `code`, `coding` or `code-generation`. |
| Embedding | Task `feature-extraction`, `sentence-similarity` or `text-ranking`; or tag `sentence-transformers` or `embeddings`. |
| Multimodal | Task `image-text-to-text`, `visual-question-answering`, `document-question-answering`, `video-text-to-text`, `audio-text-to-text`, `image-text-to-image`, `image-text-to-video`, `visual-document-retrieval` or `any-to-any`; or tag `multimodal`. |
| Vision | The provider's computer-vision tasks: image classification, object detection, segmentation, depth estimation, text-to-image, image-to-image, image-to-text, image-to-video, text-to-video, video-to-video, unconditional image generation, video classification, zero-shot image classification and object detection, mask generation, image feature extraction, keypoint detection, text-to-3d, image-to-3d; or tag `vision`. |
| Audio | Task `automatic-speech-recognition`, `text-to-speech`, `text-to-audio`, `audio-to-audio`, `audio-classification` or `voice-activity-detection`. |
| Robotics | Task `robotics`; library `lerobot`; or tag `robotics` or `lerobot`. |
| Small language models | Qualifies as a language model above, the provider reports fewer than 4 billion parameters (`SMALL_MODEL_MAX_PARAMETERS`), and the repository is not an adapter. Never assigned when the count is not reported, which includes every GGUF-only repository. |
| Specialized research | Task `time-series-forecasting`, `tabular-classification`, `tabular-regression`, `graph-ml` or `reinforcement-learning`; or tag `biology`, `chemistry`, `medical`, `climate`, `physics`, `protein` or `genomics`. |

A repository name is never evidence for a category.

## Quantization and formats

`weightFormats` maps the listed file names onto the registry's `FILE_FORMATS` with the existing `classifyFile`, keeping weight formats only.

`quantization` is `{ schemes, levels, evidence }`:

- `schemes`: `GGUF` (a `.gguf` file, the `gguf` tag, or the name), `AWQ`, `GPTQ`, `EXL2`, `EXL3`, `MLX`, `BITSANDBYTES` (a tag, the repository name with the term as a separate part, or `config.quantization_config`).
- `levels`: precision labels read from names with the existing `quantizationOf`, such as `Q4_K_M`, `Q8_0`, `F16`, `4bit`.
- `evidence`: which of `file_names`, `tags`, `repo_name`, `config` contributed.

No file is opened. This reports what the names say, and an empty list does not prove that no quantized file exists (`QUANTIZATION_NOTE` says so wherever it is shown).

## Assessment states

`ASSESSMENT_STATES = ['pending_analysis', 'in_progress', 'no_issues_in_scope', 'potential_concerns', 'high_risk', 'quarantined', 'inconclusive']`, with labels and meanings in `ASSESSMENT_STATE_INFO`. `assessmentStateOf` (`packages/registry/src/catalog/assessment.ts`) maps the deep index's own statuses onto them:

| Deep index | Assessment |
|---|---|
| not in the deep index | pending_analysis, always |
| public status `indexed` (includes a passed review that is not published) | pending_analysis; in_progress while a job is running; inconclusive when the job failed |
| `in_progress` | in_progress |
| `passed` | no_issues_in_scope |
| `review_required` | potential_concerns; inconclusive when the security status is `incomplete` |
| `blocked` | high_risk |
| `outdated` | inconclusive |
| `revoked`, or a blocking advisory on the version | quarantined |

The public status leads because it already withholds a review that has not been published. The other inputs only move the answer towards caution. "No issues found in scope" means the mandatory checks in the stated scope completed for one revision; it says nothing about anything outside that scope.

## Storage and cost

Two server-only collections:

- `registryCatalog/{provider~publisher~model}`: the full record, with a change history bounded to 20 entries. About 2 kB on average in real data (largest seen: 3.2 kB).
- `registryCatalogIndex/c0000 … c0031`: compact rows (`CatalogIndexEntry`) for every repository, packed into 32 chunk documents by a hash of the id. Each chunk is gzip-compressed JSON in one bytes field, so Firestore builds no index entries for the rows. `registryCatalogIndex/_state` holds a version counter, the chunk count and the row count.

Settings are in `registrySettings/catalog`, and the pass cursors, the lease and the last run summaries in `registrySettings/catalogState`.

At 10,000 rows a chunk holds about 310 rows and is well under 200 kB compressed (a test packs 10,000 rows with long quantization lists and checks this). The fullest chunk is tracked; the admin overview reports `needsRechunk` above 1,500 rows per chunk, and `POST /registry/admin/catalog/reindex` with a `chunkCount` spreads the rows over more chunks by reading the chunks only.

### Reads per request

| Request | Firestore reads |
|---|---|
| List, search, filter, sort, page | **0** on a warm instance. The rows are in memory. Once every 30 seconds an instance reads `_state` (1 read); if the version moved it reloads the chunks (32 reads). The deep index's own state doc is read by the existing `loadIndex` on its existing schedule. |
| Cold start | 1 + 32 reads for the catalog, whatever its size. |
| Stats | 0 beyond the above, plus 2 small reads (settings, run state) at most once a minute. |
| Detail | 1 document read (2 when the id is only known to the fixture provider), plus 1 version read when the model is also in the deep index. |
| Compare | Per model: 1 to 2 catalog document reads; when the model is in the deep index, 1 version read and, if a review is public, 1 report read. At most 4 models. |

A list request never reads `registryCatalog`. Filtering 10,000 rows in memory is a few milliseconds. Paging is by page number or by an opaque `cursor` (the sort key and id of the last row), which stays correct when rows are added between requests.

### Reads and writes per ingest run

With the defaults (15 requests, 500 models per request, 3,000 new records per run):

- Start: 1 + 32 reads to load the rows, a few reads for settings and state, 2 small transactions for the lease.
- Per page: one write per new or changed repository; **no document write for an unchanged repository** (its row's popularity figures and check time are updated in the chunk); one read per changed repository, for its history; at most 32 chunk transactions (1 read and 1 write each); 1 write for the cursor; 1 write for the version counter; 1 audit write per recorded change.
- End: 1 state write and 1 audit event.

Filling an empty catalog to 10,000 therefore costs about 10,000 document writes plus roughly 32 chunk writes per page, over four runs. A later cycle over an unchanged catalog costs about 32 chunk reads and writes per page and no document writes. Provider requests: about 20 to fill 10,000 at 500 per page, plus the pages of later passes that mostly repeat.

`rebuildCatalogIndexFromDocs` is the one operation that reads every document. It is a repair tool behind an admin route and is never part of a request or a scheduled run.

### Firestore rules and indexes

Both collections start with `registry`, are not named in `firestore.rules`, and so fall under the deny-all rule like every other registry collection. No composite index is needed: nothing queries `registryCatalog` except by document id. Optional, to reduce index storage: single-field exemptions for `registryCatalog.tags`, `registryCatalog.history`, `registryCatalog.languages` and `registryCatalog.categoryEvidence`.

## Ingest

`runCatalogIngest({ budgetRequests, maxNew, restart, deadlineMs, actor })` in `packages/server/src/registry/catalog/ingest.ts`.

- **Passes.** The configured list orders in turn (default: most downloaded, most liked, trending, recently created), then each configured publisher in full. A pass ends at the provider's last page or after `maxPagesPerPass` pages.
- **Bounded.** A run stops at `budgetRequests` provider requests, at `maxNew` new records, at its deadline (4 minutes by default), or when the provider's window is half used.
- **Resumable.** The provider's cursor for each pass is stored after every page. A run that stops for any reason continues there. When a run fills up part-way through a page, the cursor stays on that page so the rest is added next time.
- **Incremental.** When every pass is done the cycle is complete, and a new one starts after `cycleHours` (24). A later cycle rewrites only what changed.
- **Deduplicated** on provider, publisher and model, within a run and across passes. A repository the provider renamed or moved is recognized by `providerRepoId`: the record moves to the new address, and the old address keeps a record that says where it went.
- **Target.** No record is added beyond `targetCount` (10,000). Existing ones keep being refreshed.
- **Skipped.** Private repositories, disabled repositories and ids without a namespace are counted and not stored.
- **Single writer.** Ingest and refresh take a ten-minute lease, so only one of them rewrites index chunks at a time.
- **Off by default.** `enabled` is false until an administrator turns it on, except on the emulators. The registry's own `AA_REGISTRY_ENABLED` switch and its emergency stop also apply.

### Rate limits

The anonymous quota is 500 requests per 5 minutes. A run makes 15 requests by default, at least 1.5 seconds apart, through the registry's guarded fetch (Hugging Face hosts only, HTTPS only, every redirect checked). After each response the `RateLimit` and `RateLimit-Policy` headers are read (`"api";r=498;t=130`, `…;q=500;w=300`), and the run stops while at least half of the window is unused. On 429 or 5xx the request is retried up to three more times with exponential backoff and jitter (2 s base, 120 s cap), never sooner than `Retry-After` or the window reset asks for. If the provider asks for longer than the cap, the run ends and resumes later. The guarded fetch underneath also retries a 429 or 5xx up to twice on its own, honouring `Retry-After` up to 20 seconds. `AA_HF_TOKEN` is sent when configured.

### Change history

A change is recorded on the document (`history`, newest last, 20 kept) and as one audit event (`catalog.<kind>`): `license_changed`, `gated_changed`, `revision_changed`, `upstream_missing`, `upstream_restored`, `publisher_changed`, `renamed`. A gap in the data is not a change: a gating value that is not reported on either side, or a missing commit id, records nothing.

## Monitoring

`runCatalogRefresh(limit, { budgetRequests, deadlineMs, actor })` in `monitor.ts` takes the `limit` records checked longest ago, groups them by publisher and lists each publisher once (`author=<publisher>`, newest change first, up to 5 pages). Every catalog record in that listing is compared, so one request refreshes all of a publisher's records.

A record the listing did not return is asked about directly, with the existing `checkUpstreamChanges`, before anything is recorded. Only a confirmed absence sets `upstreamMissing`; the last known metadata is kept. A lookup that fails leaves the record for the next run. A missing record is left out of the public list unless `upstream=missing` or `upstream=any` is asked for, and comes back with `upstream_restored` if the provider serves it again.

When a changed record is also in the deep index and the change is a new revision, a new licence or a disappearance, the existing `checkModelUpstream` runs. It records the new revision as its own pending version and notifies followers; the catalog duplicates none of that. Deep checks make several provider requests each, so a run triggers at most `maxDeepChecksPerRun` (10); the deep index's own monitoring covers the rest.

Known limits: a repository that moved to another publisher is followed when the ingest next lists it under its new address, not by the refresh. A publisher with more than 5,000 repositories is not listed in full, so its stale records are checked one request each.

## API

Public, under `/api/v1`. Every route answers `NOT_CONFIGURED` until the registry and the catalog are both enabled.

| Route | |
|---|---|
| `GET /registry/catalog` | Query: `q`, `category`, `licenseClass`, `license`, `format`, `quantization`, `publisher`, `family`, `capability`, `assessment`, `gated`, `size`, `minParams`, `maxParams`, `upstream`, `sort` (`downloads`, `likes`, `released`, `modified`, `added`, `name`, `parameters`), `order`, `page`, `pageSize` (at most 100), `cursor`. Lists take comma-separated values. Returns `items` (each with `assessment` and `registryPath`), `total`, `nextCursor`, `facets` with counts, and `notes`. A size filter never matches a model without a reported parameter count. |
| `GET /registry/catalog/stats` | Real counts per licence class, category, assessment state, format and quantization scheme. |
| `GET /registry/catalog/models/:publisher/:model` | The record, its licence class with meaning, its assessment state, and `registry` (path, status) when the model is in the deep index. |
| `GET /registry/compare?ids=a/b,c/d` | Two to four models. Aligned rows: licence class, declared licence, assessment, finding counts, last reviewed, reviewed revision, archive, parameters, context window, weight formats, quantization, hardware estimate, gating, categories, dates, head revision, downloads, likes. |

In a comparison every unknown cell is `null`. Finding counts, the review date and the reviewed revision appear only when a review is public (the same rule as the public report). `archived` is `false` for a model the registry holds no archive of and `null` for a model it does not know. The hardware estimate reuses `estimateHardware` and is made only when the provider reports a parameter count and the repository is not an adapter; it assumes 16-bit weights and says so.

Staff (`registry_admin`), under `/registry/admin/catalog`:

| Route | |
|---|---|
| `GET` | Settings, pass cursors, last runs, index size, counts. |
| `POST /ingest` | Run one bounded pass now. Body: `reason`, optional `budgetRequests`, `maxNew`, `restart`. |
| `POST /refresh` | Run one refresh. Body: `reason`, optional `limit`. |
| `POST /promote` | Add a catalog model to the deep index with the existing `indexModel`. Body: `publisher`, `model`, `reason`. Metadata only: no review is started and nothing is downloaded. |
| `GET /settings`, `PUT /settings` | `enabled`, `passes`, `publishers`, `budgetRequests`, `maxNewPerRun`, `pageSize`, `maxPagesPerPass`, `targetCount`, `cycleHours`, `refreshPerRun`, `maxDeepChecksPerRun`. A change needs a reason and a recent sign-in. |
| `POST /reindex` | `chunkCount` to resize the packed index, or `fromDocuments: true` to rebuild it. |

## Offline run

```
tsx scripts/catalog-ingest.ts --target 10000 --out .runtime/catalog.json
```

Runs the same list, normalize and classify code against the real provider without Firestore and writes the records and a summary: requests made, pages, records, duplicates, skipped private and disabled repositories, counts per licence class and category, and nulls per field. Options: `--page-size`, `--passes`, `--publishers`, `--budget`, `--max-pages`. It synthesizes nothing and downloads no model file.

## Tests

- `tests/catalog/*.unit.test.ts`: pure, no emulators. Licence table, categories, quantization, formats, assessment mapping, normalization of recorded and hostile items, Link and RateLimit parsing, backoff bounds, change detection, merging and deduplication, chunking, query, cursor paging, compare alignment, and the walk against a stand-in provider.
- `tests/catalog/*.emu.test.ts`: need the emulators. Ingest and history, refresh and deletion, the deep-index hook, index maintenance, the routes, staff gating and promotion.
- `tests/catalog/fixtures/hf-list.json`: eleven items recorded from the provider on 2026-12-29, trimmed and otherwise unchanged.
