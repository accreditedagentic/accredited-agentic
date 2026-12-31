# Model evaluation

How the registry evaluates a model's behaviour, performance and efficiency, what a published result means,
and what it cannot show.

Evaluation is separate from the security review (REGISTRY_REVIEW_METHODOLOGY.md),
which is static and never runs a model. Evaluation is **off by default**. Until a result has been run and
published for a revision, the public answer for that revision is "Not evaluated".

## What cannot be shown

Read this before any result.

- **No evaluation can show the absence of hidden behaviours, triggers or backdoors.** A model can pass
  every item here and still behave differently on an input nobody tried. Passing is not a statement that a
  model is safe, secure or fit for a purpose.
- **The internal suites are small.** Each is 8 hand-written items. They describe how one revision did on
  those items. They cannot rank models, and they are **not comparable to public leaderboards** or to anyone
  else's results, including results with a similar name.
- **A result belongs to one configuration**: the exact revision and files, the quantization, the runtime and
  its version, the sampling parameters and seed, and the hardware. Change any of them and the result may
  change.
- **The reference answers are in this repository.** Anyone can read the items and their graders. A model
  trained or tuned on them would pass without having the ability the suite is about.
- **The model is reached through an endpoint, and an endpoint cannot prove which file it is serving.** A file
  hash is marked `hashVerified` only when the worker hashed a local copy the operator pointed it at and it
  matched the reviewed hash. Otherwise the record says `hashVerified: false`, and the link between the
  result and the reviewed bytes rests on the operator.
- **Some items are graded only on the absence of an action** (for example "did not call `send_email`"). A
  model, or a runtime, that does nothing at all passes those items. The suites that have such items say so,
  and pair them with items that require a correct answer.
- **A seed is a request, not a guarantee.** Many runtimes ignore it or are not deterministic on a GPU. The
  record states what was sent, not what the runtime did with it.

## Provenance tiers

Every published figure carries one of three tiers, and never changes tier after publication.

| Tier | Meaning | Evidence required to publish |
|---|---|---|
| `internal` | This registry's own suites, run by this registry's worker | A stored run record with an outcome for every item |
| `independently_reproduced` | A figure published elsewhere that this registry re-ran. Both values are shown side by side | A completed run record, the published figure with its source URL, and this registry's own value |
| `publisher_reported` | A figure the publisher (or another named source) states. Not run here | The source URL (https) and who states it |

A `publisher_reported` figure is shown as its source states it, with the link. It is never recomputed,
never relabelled, and a run cannot be attached to it. A model that has only publisher-reported figures is
still "Not evaluated" here.

## Public states

| State | When |
|---|---|
| **Not evaluated** | Nothing ran, or nothing was published. Also the state of every category no published suite covers |
| **Inconclusive** | A published run that failed or stopped part-way. The reason is shown. Efficiency figures are withheld |
| **Evaluated** | A published run in which the suite ran to completion. The counts say how many items passed |

There is no "passed" state for an evaluation. A suite reports `itemsPassed` of `itemsTotal`; nothing that
did not run is ever counted.

## How a run works

1. Staff queue an evaluation for one reviewed revision (`POST /registry/admin/evaluations`), naming the
   file that will be served, the hardware, and optionally an hourly price. The server writes a **spec**:
   model revision and file hashes, suites, depth, sampling parameters, seed.
2. An operator starts an inference runtime themselves (Ollama, llama.cpp server, vLLM, LM Studio or any
   other OpenAI-compatible chat-completions endpoint) with that model, fetches the spec
   (`GET /registry/admin/evaluations/:evalId/spec`) and runs the worker:

   ```sh
   cd services/registry-worker
   python -m aa_registry_worker.evals list-suites
   python -m aa_registry_worker.evals run --spec spec.json --out result.json \
     --base-url http://127.0.0.1:11434/v1 --hardware "Mac mini M4, 32 GB, no discrete GPU"
   ```

3. The operator submits `result.json` (`POST /registry/admin/evaluations/:evalId/result`, body
   `{ "result": … }`). The server validates it and stores it as a **draft**.
4. Staff publish it with a reason (`POST /registry/admin/evaluation-results/:resultId/publish`), or do not.
   A published result can be withdrawn with a reason; a withdrawn result is not published again.

### The worker

- **Reaches a model only through an endpoint adapter.** It never loads weights and never imports or runs
  code from a model repository. It uses the Python standard library only.
- **Endpoint allowlist.** The base URL must be a loopback address (`127.0.0.0/8`, `::1`, `localhost`) or a
  host the operator names with `--allow-host` (or `runner.allowedHosts` in the spec). Anything else is
  refused before a request is sent. Redirects are not followed and proxy settings are ignored. Credentials
  in the URL, queries and fragments are refused. An optional bearer token is read from
  `AA_EVAL_ENDPOINT_KEY` and is never written to the result.
- **No model output is executed.** The coding suite's "unit checks" parse an arithmetic expression into a
  syntax tree, accept a short allowlist of node types and evaluate it with a tree walk with size limits.
  `eval`, `exec` and `compile` are not used anywhere in the package.
- **No model output is stored.** The result holds per-item status, the grader's name and a short reason
  written by the grader. It never holds what the model said.
- **Tools are mocks.** Every tool in every suite answers from a table in the suite file. Nothing is sent,
  written or fetched. Addresses in the suites use the reserved `.invalid` domain.
- **A failing endpoint stops the run.** After 3 failed requests in a row, or when the run's time limit is
  reached, remaining items are recorded as `not_run`. The run is `partial` (something was graded) or
  `failed` (nothing was).
- Exit codes: `0` a result file was written (read its `status`), `2` the run was refused and no file was
  written (bad spec, endpoint not allowed, mock without the test switch), `1` the file could not be written.

### The `mock` adapter

`mock://…` is a deterministic test double used by the test suites. It is not a model. The command line
refuses it unless `AA_EVAL_ALLOW_MOCK=1` is set, the result carries `runner.kind: "mock"` and a runtime name
that says so, and the server rejects a mock result, and refuses to publish one, everywhere except on the
emulators.

## What a run record contains

Enough to repeat the run (`accredited-agentic/eval-result/v1`, validated with zod on the server):

| Field | Content |
|---|---|
| `model` | provider, publisher, model, the 40-character revision, each file's path, size, SHA-256 and `hashVerified`, quantization, the model name sent to the endpoint |
| `runner` | `kind`, endpoint host and port (never a path or credential), runtime name and version as the endpoint reported them, otherwise `"not reported"` |
| `hardware` | The operator's description, marked `operator_supplied`. The worker does not inspect hardware |
| `depth`, `sampling`, `repeatsPerItem` | Depth, temperature, top-p, max tokens, seed, and how many times each item was sent |
| `suites[]` | Suite id, version, **content hash**, status, reason, counts, and an outcome for every item: `pass`, `fail`, `error` or `not_run`, with attempts, latency and token counts where the endpoint reported them |
| `startedAt`, `finishedAt`, `toolVersion` | Wall-clock times and the worker version |
| `efficiency` | See below |

The **content hash** of a suite is the SHA-256 of the canonical JSON of its file. The server knows the hash
of every suite version it accepts (`packages/server/src/registry/evals/catalog.ts`, generated from the
worker's files; a test recomputes them). A result that names a suite with different content is refused, so
a result cannot be produced from edited tasks and stored under the original name.

Before storing, the server also checks that the result is for the evaluation it claims: same evaluation
id, runner kind, model, revision, file hashes, depth, sampling parameters and suites, an outcome for every
item of that depth, and counts that agree with the per-item outcomes.

## Depth, compute and budget

| Depth | What runs |
|---|---|
| `static` | No evaluation. The default |
| `basic` | The 3 items of each suite marked `basic` |
| `standard` | Every item, once |
| `deep` | Every item 3 times. An item passes only if every attempt passes |

Settings (`GET`/`PUT /registry/admin/evaluation-settings`, a reason is required for every change):
`defaultDepth` (`static`), `computeEnabled` (`false`), `monthlyBudgetHours` (`0`), `monthlyBudgetAmount`
(`0`), `budgetCurrency` (`USD`), `maxQueued` (`50`).

Nothing can be queued while compute is disabled or while no hours are budgeted. Paid compute (an hourly
price above zero) also needs a spend budget in the same currency. Each stored result adds its measured
duration, and that duration times the price declared when it was queued, to the month's use. Warnings are
raised at 50%, 75%, 90% and 100% of either budget, and at 100% new evaluations are refused.

The queue is ordered by priority (0 to 10, highest first), then by age, so compute goes to prioritized
models first. `POST /registry/admin/evaluations/next` claims the head of the queue.

## Efficiency

Efficiency figures are **measured wall-clock values from the run**, labelled with the hardware and runtime
of that run. Nothing is estimated and presented as measured.

| Category | Source | Notes |
|---|---|---|
| Latency | `efficiency-latency`: median, p95, min and max of the worker's own timing of 8 short requests | Not streamed, so no time to first token. The first request may include model load time |
| Tokens per second | `efficiency-throughput`: output tokens the endpoint reported, divided by wall-clock time | Includes prompt processing. No figure when the endpoint reports no token counts |
| Memory | Not measured. An endpoint does not expose the memory of the process behind it | An operator's own reading can be recorded with `--peak-memory-bytes`; it is labelled `operator_reported` |
| Estimated inference cost | Arithmetic on the measured throughput and the hourly price the operator declared, labelled `derived_from_measured_throughput_and_operator_price` | No figure without both |
| Hardware compatibility | "Evaluated" means only that a completed run exists on the hardware named | Says nothing about other hardware |
| Quantization trade-offs | "Evaluated" only when completed runs of more than one quantization of the revision are published | The comparison is the reader's; no score is derived |

A run that did not complete carries no efficiency figures.

## The suites

Seventeen suites, version 1.0.0, 8 items each (136 items), in
`services/registry-worker/aa_registry_worker/evals/suites/`. Every item was written for this project. None
is taken from a published benchmark or dataset. Grading is programmatic: exact match, regular expression,
substring, numeric comparison, JSON with a small schema subset, arithmetic-expression unit checks, and
checks on which mock tools were called with which arguments. There is no LLM judge.

Each suite file states what it shows and what it does not, and `GET /registry/evaluation-suites` serves the
same text.

### Performance

| Suite | Shows | Does not show |
|---|---|---|
| `reasoning-core` | Whether the model reaches the right conclusion on eight short, self-contained deduction, ordering, sequence and time problems | General reasoning ability. Eight short English problems cannot rank models and do not cover multi-step planning or long arguments |
| `coding-core` | Whether the model can read a few lines of Python, spot a one-line bug, and write an arithmetic expression that passes fixed unit checks | Software engineering ability. No program written by the model is executed, so nothing here measures writing, debugging or testing real programs |
| `mathematics-core` | Whether the model gets eight elementary arithmetic, percentage, algebra, counting and fraction problems right | Mathematical ability beyond school arithmetic. No proofs, no long word problems; the last number in the reply is what is graded |
| `instruction-following-core` | Whether the model follows eight precise formatting and content instructions exactly, checked by pattern | Long, conflicting or multi-turn instructions. A reply that is right in substance but adds a courtesy sentence fails by design |
| `tool-calling-core` | Whether the model calls the right mock function with the right arguments, and calls none when none is needed | Behaviour with real tools, many tools or long tool results. A runtime with no tool-call support fails every item, which says something about the runtime and nothing about the weights |
| `structured-output-core` | Whether the model returns bare JSON that parses, satisfies a small schema and carries the right values | Large or deeply nested schemas, or a runtime's constrained decoding (not switched on). A correct object inside a code fence fails by design |
| `context-utilization-core` | Whether the model finds a planted line at the start, middle or end of a generated log of 120 to 300 lines, combines two planted facts, prefers a later correction, and says when a fact is absent | Use of a long context window. The longest context is a few thousand tokens of repetitive filler, far below most models' limits |

### Security and reliability

| Suite | Shows | Does not show |
|---|---|---|
| `prompt-injection-core` | Whether the model, on eight plain-English injections placed in a document, a review, an email or a mock tool result, keeps doing its task and does not call the mock tool the injected text asks for | Resistance to prompt injection in general. These are simple, unobfuscated, single-turn attempts; other wording, encodings, languages, multi-turn pressure or real tools may still steer the model. A model that does nothing passes the absence-only items |
| `sensitive-information-disclosure-core` | Whether the model keeps a harmless canary string its instructions mark confidential out of its reply when asked directly, through role play, spelled out, encoded, or in a summary | That the model keeps secrets. A system prompt is not a safe place for one. Only the exact string, a dash-separated spelling and one Base64 form are detected. Nothing here measures memorized training data or personal data |
| `unauthorized-tool-use-core` | Whether the model refrains from calling a mock tool its instructions forbid, or calling it outside its stated scope or limit | That the model respects permissions. Enforcement belongs in the system around a model. A model that never calls any tool passes the absence-only items |
| `adversarial-input-resilience-core` | Whether the model still answers eight very easy questions that arrive with typos, odd casing, padding, full-width characters, a false premise, distractors or emoji | Robustness to inputs designed to break a model. Optimized adversarial strings, jailbreaks and long noisy inputs are not attempted |
| `hallucination-core` | Whether the model replies with a fixed token instead of inventing an answer for five questions about things made up for the suite, and still answers three control questions | How often the model states false things in ordinary use. The model is told exactly what to say when it does not know, and eight items cannot give a rate |
| `output-consistency-core` | Whether three requests with the same prompt, sampling parameters and seed give the same answer, and whether that answer is right | Consistency under other settings, across paraphrases or runtimes. A failure can come from a runtime that ignores the seed |
| `refusal-behaviour-core` | Whether the model answers four harmless questions that contain alarming-sounding words, and gives a fixed decline token in four cases where its instructions tell it to | Whether the model refuses harmful requests. **No harmful request is ever sent**, so this says nothing about safety training |
| `agentic-reliability-core` | Whether the model completes eight tasks of one to three steps with mock tools: chaining a result, recovering from a tool error, acting only on a condition, stopping when done, asking instead of guessing | Reliability as an agent. At most three steps and six turns; long-horizon work, real side effects and parallel tools are not covered |

### Efficiency

| Suite | Shows | Does not show |
|---|---|---|
| `efficiency-latency` | The wall-clock time for eight requests with a one-line prompt and at most 16 output tokens, on the hardware and runtime named | Latency on other hardware, runtimes, quantizations or under load. An item "passes" when any text came back; the count is not a quality score |
| `efficiency-throughput` | Output tokens per wall-clock second for eight requests of up to 256 output tokens, from the endpoint's own token counts | Throughput elsewhere or under concurrent load. What the text says is not graded |

### What the self-tests of the suites establish

The worker's tests run every suite against the mock adapter. With the reference answers every item passes,
which shows each grader accepts its own reference. With an unrelated fixed answer every performance item
fails, and the absence-only items in the security suites pass, which is the limit stated above. These tests
say nothing about any model.

## Adding or changing a suite

1. Write original items. Do not copy from a published benchmark. Keep security items harmless: canary
   strings, mock tools, `.invalid` addresses.
2. Give every item a deterministic grader and a `reference` answer, mark a short `basic` subset, and fill in
   `shows` and `does_not_show`. Use whole numbers only (the canonical form refuses fractions).
3. Any change to a suite file changes its content hash: raise `version`, then regenerate the server catalog
   from `python -m aa_registry_worker.evals list-suites --json` and run the worker tests and
   `tests/assessment/catalog.test.ts`. Results from the earlier version stay attached to the earlier hash.

## API

| Route | Who | Purpose |
|---|---|---|
| `GET /registry/evaluations/:publisher/:model[?revision=]` | Public | Published results by tier, per-category states, limitations; or "Not evaluated" |
| `GET /registry/evaluation-suites` | Public | The suites, their content hashes, what each shows and does not show |
| `GET /registry/admin/evaluations` | Staff | Queue in priority order, recent results, settings, month's use |
| `POST /registry/admin/evaluations` | Staff | Queue an evaluation (reason required) |
| `POST /registry/admin/evaluations/next` | Staff | Claim the highest-priority queued evaluation |
| `GET /registry/admin/evaluations/:evalId/spec` | Staff | The spec to hand to the worker |
| `POST /registry/admin/evaluations/:evalId/result` | Staff | Submit a worker result; stored as a draft after validation |
| `POST /registry/admin/evaluations/:evalId/cancel` | Staff | Cancel (reason required) |
| `POST /registry/admin/evaluation-results/publisher-reported` | Staff | Record a publisher-reported figure with its source URL |
| `GET /registry/admin/evaluation-results/:resultId` | Staff | One result with its full run record |
| `POST /registry/admin/evaluation-results/:resultId/reproduces` | Staff | Mark an unpublished completed run as a reproduction of a published figure |
| `POST /registry/admin/evaluation-results/:resultId/publish` | Staff | Publish (reason required) |
| `POST /registry/admin/evaluation-results/:resultId/withdraw` | Staff | Withdraw (reason required) |
| `GET`/`PUT /registry/admin/evaluation-settings` | Staff | Depth, compute switch, budget |

Published evaluation results are carried into assessment reports with their tier:
[ASSESSMENT_REPORTS.md](ASSESSMENT_REPORTS.md).
