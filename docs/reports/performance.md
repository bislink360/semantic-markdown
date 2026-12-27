# Performance: parse counts and read latency

This page answers one question from the implementation review (C11). Does `smd read` do enough repeated work to need a cache? `readDocument` builds a full agent view and then, for a long document, calls `outline`, which builds another full view and the section costs. The editor's status bar builds a full and a brief view on every update. Nobody had measured what that costs.

Short answer, on one machine. Without includes, every call parses the document once. The existing parse cache answers all other lookups. The outline path repeats projection passes, not parsing. That costs about 2–3 ms on the large repo documents and about 29 ms on a 50k-token document. With `:::include`, included files are parsed and read several times per call, and the parse cache does not help. That is the one place where repeated work is clearly visible. It is still under 50 ms at p95 for the case measured.

No cache was added. A follow-up fixed the two slow paths this profile found, the `maxTokens` budget on large documents and the repeated loading of includes. Both now do less work within one call, and their output is byte for byte the same. See [Follow-up](#follow-up-the-two-slow-paths) at the end. The results below are from before that change.

## What is measured

The profiler is `extension/test/bench/profile.ts`. For each document it runs these calls.

| Call | What it is |
|---|---|
| `readDocument full` / `readDocument outline` | `smd read` and MCP `read`. `outline` is what `auto` does for a document over the 2,000-token budget, a full view and then `outline` |
| `agentView`, `agentView brief`, `agentView section`, `agentView maxTokens=1000`, `agentView embed` | `smd agent` and its options. `section` asks for the first `##` heading |
| `outline`, `sectionCosts` | `smd outline` and the section costs it uses |
| `editor status` | A full and a brief view of the same text, as the status bar does on each update |
| `editor status after edit` | The same, with a small edit before each run |

For every call it records the following.

- **Parse counts.** `parseSmd` calls and cache hits, the block parses behind the misses (full or incremental), and the lines markdown-it read, also given as a multiple of the document's body lines. It also counts `expandedFigures` passes, which number figures and walk includes. The counts come from `parseCounts`, a small internal counter in `extension/src/core/parse.ts`. It is not API and nothing else reads it.
- **Reads.** The `readFile` callback is wrapped. It counts calls and distinct paths per call.
- **Latency.** p50, p95, min and max over 30 timed runs after 5 warm-up runs. Each call is timed twice. `cold` clears the parse cache before every run, like a fresh `smd read` process. `warm` keeps it, like a long-running MCP server or editor that sees the same text again.
- **Memory.** `process.memoryUsage()` before and after the timed runs, and the peak heap during them. This is rough. The garbage collector runs when it likes, so peak heap growth mostly shows garbage not yet collected.

The documents are the two large repo documents, the samples in `extension/test/samples/`, composites of about 8k, 20k and 50k tokens built from the samples (unique headings, one `:::agent` block), and one composite with includes. That one is a root of about 6k tokens. It includes `part-a.smd` whole, which includes `part-b.smd`, and it also includes one section of `part-b.smd` directly. Each part is about 1k tokens. The files are written to a new folder under the OS temp folder and removed afterwards. `today` is fixed at 2026-11-01.

## How to run it

```sh
cd extension
npm run bench:profile                 # table on stdout
npm run bench:profile -- --json       # raw numbers with machine, commit and settings
npm run bench:profile -- --runs 50 --warmup 3 --only composite
```

A full run takes about 1.5 minutes here. `test/profile.test.ts` is a smoke test that runs the measuring function on one small document with 2 runs.

## Machine and commit

| | |
|---|---|
| CPU | AMD Ryzen AI 9 HX PRO 370 (24 threads), 55.6 GB RAM |
| OS | Windows 11 (Windows_NT 10.0.26200 x64) |
| Node | v24.13.0, run with `--expose-gc` |
| Commit | `750ef2e` plus uncommitted local changes in `extension/src`, including in-progress work on `agentView.ts` |
| Settings | 30 timed runs per call and cache state, 5 warm-up runs |

All numbers below come from this one machine and one run. Treat them as rough sizes, not as limits.

## Results

### Parse counts

For every document without includes the counts were the same, from the 41-line sample to the 50k-token composite. Cold means a run that starts with an empty parse cache.

| Call | `parseSmd` calls (cache hits) | Block parses, cold | Block parses, warm | Figure passes |
|---|---:|---:|---:|---:|
| `readDocument full` | 7 (6) | 1 full | 0 | 1 |
| `readDocument outline` | 23–24 (22–23) | 1 full | 0 | 3 |
| `agentView`, `brief`, `embed` | 7 (6) | 1 full | 0 | 1 |
| `agentView section` | 12 (11) | 1 full | 0 | 1 |
| `agentView maxTokens=1000` | 8–14 (7–13) | 1 full | 0 | 1 |
| `outline` | 16–17 (15–16) | 1 full | 0 | 2 |
| `sectionCosts` | 7 (6) | 1 full | 0 | 1 |
| `editor status` (full + brief) | 14 (13) | 1 full | 0 | 2 |
| `editor status after edit` | 14 (13) | 1 full | 1 incremental | 2 |

markdown-it read each document's body exactly once per cold call. After an edit the warm run re-read 4–55% of the lines, depending on where the edit fell.

With includes the picture changes. Lines read are a multiple of the root's body lines, so the included files add to them. Reading every file once would be about 1.4×.

| Call | `parseSmd` calls (hits) | Block parses, cold | Block parses, warm | Lines read ×doc, cold | Reads (distinct) |
|---|---:|---:|---:|---:|---:|
| `readDocument full` | 27 (17) | 1 full + 9 incremental | 10 incremental | 2.9 | 6 (2) |
| `readDocument outline` | 84 (53) | 1 full + 30 incremental | 30 incremental | 9.8 | 18 (2) |
| `outline` | 57 (36) | 1 full + 20 incremental | 20 incremental | 6.9 | 12 (2) |
| `editor status` | 54 (34) | 1 full + 19 incremental | 20 incremental | 5.9 | 12 (2) |

Each view loads every `:::include` twice, once to number figures and once to show the text. The root has three includes (two direct, one nested), so one view makes six reads. The outline path builds three views, so it makes eighteen. The parse cache keeps the last three texts. An include brings in several texts per file (the file, its included lines, and the inline-text variants), so entries push each other out and the warm runs parse as much as the cold ones. That cause is read from the code. The profiler only shows the effect.

Code embeds (`agentView embed`) read the embedded file once per fence, with no reuse. The 50k composite read the same file 24 times in one call.

### Latency (ms, p50 / p95)

| Document | Tokens (file → view) | `readDocument full` cold | warm | `readDocument outline` cold | warm | `editor status` cold | warm |
|---|---|---:|---:|---:|---:|---:|---:|
| `docs/rfcs/collaboration.smd` | 8.3k → 6.4k | 5.3 / 8.3 | 1.5 / 3.0 | 8.3 / 13.9 | 3.9 / 5.2 | 8.0 / 11.2 | 2.3 / 4.2 |
| `docs/rfcs/spec-v2.smd` | 6.0k → 5.5k | 4.6 / 7.5 | 1.1 / 3.0 | 7.3 / 10.8 | 3.0 / 4.6 | 5.0 / 7.8 | 1.8 / 2.3 |
| composite ≈8k | 9.8k → 6.7k | 8.0 / 13.4 | 2.1 / 2.6 | 13.0 / 15.8 | 7.0 / 8.2 | 11.3 / 16.2 | 4.4 / 5.0 |
| composite ≈20k | 20.0k → 14.3k | 14.8 / 19.4 | 4.5 / 5.5 | 26.2 / 39.5 | 14.4 / 17.3 | 21.4 / 30.1 | 9.0 / 10.3 |
| composite ≈50k | 50.6k → 36.1k | 36.0 / 49.8 | 12.3 / 14.2 | 64.9 / 84.0 | 39.5 / 41.4 | 43.9 / 57.2 | 23.0 / 24.0 |
| composite with includes | 6.1k → 6.5k | 12.4 / 18.2 | 10.8 / 12.8 | 34.0 / 46.9 | 30.6 / 39.8 | 22.1 / 32.6 | 20.3 / 21.8 |

Every call on every sample stayed under 6.4 ms at p95, cold. Standalone `outline` on the 50k composite took 49.2 / 65.7 ms cold.

One call stood out, and it has nothing to do with parsing. `agentView` with `maxTokens=1000` took 54 ms at p50 on the 20k composite and 495 ms on the 50k composite, warm or cold alike (467 ms warm). The time goes into fitting the budget, not into parsing. `readDocument` does not use that path. It only uses `maxTokens` to choose between the whole view and the outline.

### Memory

Peak heap growth during 60 timed runs was 20–150 MB, highest on the 50k composite. RSS grew by at most 55 MB. A forced GC ran before each call's runs but not between runs, so these numbers include garbage. They do not show retained memory.

## What the numbers say

- **Without includes the document is not parsed twice.** `readDocument` with the outline makes 23–24 `parseSmd` calls, but all except the first hit the cache. markdown-it reads the document once per cold call.
- **The double work is projection, not parsing.** The outline path does three figure passes and several transforms. On the repo documents it adds 2–3 ms at p50 over a full read. On the 50k composite it adds about 29 ms (64.9 vs 36.0 ms).
- **Parsing is most of a cold read.** Cold minus warm is the parse. It is about 70% of a cold `readDocument full` (36.0 vs 12.3 ms on the 50k composite, 5.3 vs 1.5 ms on the RFC). A fresh `smd read` process pays it once, and a long-running process pays it once per new text.
- **The editor's two projections share one parse.** After an edit the second view parses nothing. The first does an incremental update.
- **Includes are where repeated work shows.** Included files are read twice per view and parsed several times per call. The cache does not help, so warm latency is about cold latency (10.8 vs 12.4 ms for a full read). For a document of this size the absolute cost is still small.

On these numbers a cross-request cache is not warranted for documents without includes. The parse is already shared within a call and across calls on the same text. The remaining repeated work costs a few milliseconds on real documents. Two narrower follow-ups looked worth doing. One is reusing included-file reads and parses within a single request. The other is the `maxTokens` budget path on very large documents. Both are done, see the next section.

## Follow-up: the two slow paths

### What changed

**The budget path.** To fit `maxTokens`, the view omits sections one at a time and checks the size after each. Each check used to rebuild and recount the whole view, and each rebuild worked out every omitted section's pointer again by scanning all view lines. That made the cost grow with the square of the document. Now each section's text, token cost and pointer are worked out once per call. With the default estimate (characters / 4) a check needs only the view's length, and that length is now added up from the lines without building the text. Runs of blank lines and the joins with the header and footnotes are counted exactly as assembling the view would treat them. With a real tokenizer the whole text is still built and counted at each check, since its count does not follow from the length. The code is `draftCount` and `ViewLength` in `extension/src/core/agentView.ts`.

**Includes.** `agentView`, `outline` and `sectionCosts` now read each file once per call, and keep every text they parse until the call returns (`withParses` in `extension/src/core/parse.ts`). Before, numbering figures and showing the text each loaded every include, and the included texts pushed each other out of the three-entry parse cache. Nothing is kept after the call, so this adds no cross-request cache. A document that changes between calls is read and parsed again, as before.

### Output is unchanged

`extension/test/viewOutput.test.ts` checks 190 groups of views against digests written by the code before the change (`test/viewOutput.digests.json`). The groups cover every sample, the 8k, 20k and 50k composites, the composite with includes, and five small documents made for edge cases of the budget path. Those are blank-line runs, whitespace-only lines, a parent section omitted before its child, GitHub alerts (whose closing tag is out of source-line order) and a multi-line front matter value. Each document is read with `brief`, a section, `embed`, includes off, provenance, constraints, without line refs, with up to 52 `maxTokens` budgets (alone, brief and with a word-count tokenizer), and through `outline`, `sectionCosts` and `readDocument`.

Two further checks were run once and not kept. A comparison of old and new output over 3,474 views found no difference. A build of the new code that also built the full text at every budget check and compared lengths ran 16,804 budgeted views over 17 documents, and all 236,434 checks matched.

### Parse counts with includes, after

For the composite with includes. Before, each view read 6 files and markdown-it read 2.9× the root's lines. Now each file is read once and parsed once per call.

| Call | `parseSmd` calls (hits) | Block parses, cold | Block parses, warm | Lines read ×doc, cold | Reads (distinct) |
|---|---:|---:|---:|---:|---:|
| `readDocument full` | 27 (22) | 1 full + 4 incremental | 5 incremental | 1.5 | 2 (2) |
| `readDocument outline` | 84 (74) | 1 full + 9 incremental | 10 incremental | 2.9 | 4 (2) |
| `outline` | 57 (52) | 1 full + 4 incremental | 5 incremental | 1.5 | 2 (2) |
| `agentView maxTokens=1000` | 50 (45) | 1 full + 4 incremental | 5 incremental | 1.5 | 2 (2) |
| `editor status` | 54 (44) | 1 full + 9 incremental | 10 incremental | 2.9 | 4 (2) |

About 1.4× is reading every file once, so what is left is close to that. `readDocument outline` and `editor status` make two separate calls, so each reads and parses the includes once. Warm runs still parse the included texts. Keeping them across calls would be the cross-request cache this page argues against. Code embeds with `embed` are also read once per call now (1 read instead of 24 on the 50k composite). Documents without includes parse exactly as before.

### Latency, before and after

The machine was busier during this run than during the first one, and the profiler's absolute times varied by up to 2× between runs. So old and new code were timed in one process, alternating run by run, 30 runs each after 5 warm-up runs. Cold clears the parse cache first, warm repeats the call on the same text. Times are ms, p50 / p95.

| Document | Call | Before, cold | Before, warm | After, cold | After, warm |
|---|---|---:|---:|---:|---:|
| composite ≈20k | `agentView maxTokens=1000` | 64.0 / 75.7 | 51.4 / 64.2 | 24.9 / 37.4 | 14.7 / 18.9 |
| composite ≈50k | `agentView maxTokens=1000` | 542.7 / 597.9 | 511.3 / 605.5 | 68.9 / 94.7 | 44.3 / 57.0 |
| composite with includes | `agentView` | 13.6 / 19.5 | 12.8 / 16.4 | 7.9 / 13.6 | 7.7 / 11.8 |
| composite with includes | `agentView maxTokens=1000` | 28.7 / 38.4 | 23.0 / 27.8 | 11.2 / 15.8 | 10.9 / 14.5 |
| composite with includes | `readDocument full` | 13.0 / 16.7 | 12.2 / 16.9 | 7.4 / 11.3 | 7.2 / 11.6 |
| composite with includes | `readDocument outline` | 41.7 / 45.6 | 38.9 / 43.8 | 17.8 / 26.8 | 17.5 / 21.9 |
| composite with includes | `editor status` | 26.2 / 29.5 | 27.2 / 34.2 | 15.4 / 24.5 | 15.3 / 19.2 |

The budget path on the 50k composite is about 8× faster, and about 2.6× on the 20k one. What remains there is mostly the two view passes it always made, a full one and then a brief one. About a quarter is the size checks, which still scan the view's lines once per omitted section (290 on the 50k composite at 1,000 tokens). Views of the composite with includes are 1.7–2.3× faster. A full `npm run bench:profile` run on the new code, on the same busy machine, put every call on every sample under 10.2 ms at p95, cold.

## If a cache is added later

The review sets the conditions. A cache of parsed documents or views would need to key on all of the following.

- The document text and the revision of every file it reads (includes and embeds, nested ones too).
- The date policy, since `today` changes due dates and task state in the view.
- The spec version, from front matter and from the including document.
- The view options (`brief`, `sections`, `exactSections`, `includes`, `embed`, `includeHuman`, `lineRefs`, `maxTokens`, tokenizer, file).

A cross-request cache also needs bounded memory and invalidation. Accept it only when the output is identical and this profiler shows lower latency.

## Shared scenarios (improvement roadmap t-03)

The scenario runner (`npm run bench:scenarios`, described in [extension/test/bench/README.md](../../extension/test/bench/README.md)) is where the M2 performance tasks record their baselines. These are the first results of its shared scenarios. They are a starting point to compare against on this machine, not limits.

The machine is the one above, with Node v24.13.0 and `--expose-gc`, on commit `18a44c8` plus the runner itself. Each mode had 15 timed runs after 3 warm-up runs, and the heap was collected before each run. Times are medians in ms. "Misses" are parse cache misses. "Reads" are file reads, with distinct files in brackets.

| Scenario and case | Cold | Cached | After an edit | Misses (cold, cached) | Reads | cv |
|---|---:|---:|---:|---|---|---:|
| References, 40 documents | 16.4 | 15.8 | 15.4 | 38, 40 | 39 (39) | 4% |
| Rename, 40 documents | 16.1 | 16.4 | 15.7 | 38, 40 | 39 (39) | 4% |
| References, 200 documents | 67.2 | 61.7 | 63.3 | 198, 200 | 199 (199) | 3–14% |
| Workspace symbols, 40 documents | 27.1 | 1.6 | 3.0 | none | 40 (40), then 0 | 4–10% |
| Workspace symbols, 200 documents | 139 | 5.7 | 7.6 | none | 200 (200), then 0 | 10–16% |
| Validate with includes | 35.4 | 26.3 | 31.6 | 3, 0 | 21 (3) | 6–17% |
| Render with includes | 15.7 | 15.9 | 15.6 | no `parseSmd` calls | 8 (3) | 2–8% |
| Agent view with includes | 17.1 | 16.9 | 17.2 | 7, 7 | 2 (2) | 3–4% |
| Rule chain, 10 / 25 / 49 rounds | 4.5 / 11.3 / 26.7 | 3.5 / 8.8 / 22.5 | | 1, 0 | none | 4–10% |
| Rule chain, 60 rules past the limit | 33.3 | 29.8 | | 1, 0 | none | 4–6% |
| Budget at 20% of the view, 200 sections | 39.1 | 24.1 | | 1, 0 | none | 8–9% |

Process cases are a new Node process each run.

| Case | Median ms | Peak memory MB |
|---|---:|---:|
| Node alone (`node -e 0`) | 80 | 61 |
| `smd --version` | 137 | 76 |
| `smd validate` on a small document | 255 | 105 |
| `smd agent` on a small document | 161 | 80 |
| Extension activation (load 52 ms, `activate()` 0.8 ms) | 138 | 75 |

What they show.

- **References and rename re-parse the workspace on every request.** A repeated request on the same server misses the parse cache for every document. It costs as much as the first, and the cost grows with the workspace. This is the work t-20 targets.
- **Workspace symbols cache well.** After the first index, a repeat reads no file, and a changed file costs one read.
- **Includes are read again within one call.** Validation reads the 3 included files 21 times, and the agent view misses the parse cache for included text even when the document is unchanged (CL-14, t-19 and t-21).
- **The rule chain stays small.** At 49 rounds, the longest chain the 50-block limit lets through, a section read takes 27 ms. From 10 to 49 rounds the time grows about as fast as the chain does at these sizes, so the quadratic cost of the rounds does not show yet (t-58).
- **CLI startup is mostly loading.** `smd --version` takes about 57 ms more than Node alone, and `activate()` itself under 1 ms after a 52 ms load. The bundle load is where t-23 and t-43 can gain.

## Parses within one references or rename request (t-20)

t-20 asked that one find-references or rename request parse each document at most once, in VS Code and in the language server. Measured on the shared 40-document workspace with unsaved text in the open document, it already does, so no request-local cache was added.

A temporary counter in `parseSmd` recorded each document it parsed during one request. A heading whose GitHub id differs from its own was added, so a request looks for two names.

| Request | Language server | VS Code |
|---|---|---|
| References to a block id every document names | 40 parses of 40 documents | 40 of 40 |
| Rename of that block id | 40 of 40 | 44 of 44 (its workspace also holds `test/samples`) |
| References to a heading with a GitHub id | 6 of 6 | 5 of 5 |
| Rename of that heading | 1 of 1 | 1 of 1 |

No document was parsed twice within a request. Documents that don't contain the id are skipped before they are parsed. In VS Code, a repeated references request showed 3 documents parsed twice, but the counter sees every parse in the extension host, which was indexing and validating the new files for the Tasks view at the same time. `test/requestParses.test.ts` keeps the bound: a request parses at most as many documents as the workspace has, first time and repeated. Making the language server walk the workspace twice in one request fails it.

What a request costs is the repeat. The parse cache keeps three documents, so a second identical request parses every document again and reads every file again. With the runner's numbers above, that is 40 parses, 39 file reads, 10 stats and 5 folder listings in 16 ms for 40 documents, and 200 parses and 199 reads in 62 ms for 200. Only a cache that outlives the request removes that, which is the workspace index t-49 decides on.

## Heading lookups from the cached parse (t-16)

The editors' heading lookups rendered the whole document to HTML to read its headings (CL-09). That covers the outline (`documentSymbols`), the heading under the cursor (`headingAt`), the section and document previews hovers show (`sectionExcerpt`, `documentPreview`) and heading rename (`renameHeading`, which rendered the document twice). They now read `parseSmd(text).headings`, which is cached and updated in small pieces after an edit. The lookups that resolve includes keep rendering (`includeCheck.ts`, `toMarkdown.ts` with a reader).

`test/headingParity.test.ts` checks that the parse gives the same headings as a render without a reader. That covers all 218 documents of both corpora, the focused fixtures, the samples and the docs, and none differ.

The `heading-lookups` scenario measures each lookup on a composite of about 20k tokens (80 KB), and a heading rename through the language server on the shared 40-document workspace. The machine was busy, so the old and new code ran alternately from two worktrees, twice. These are the medians of the second round, in ms.

| Lookup | Cold, before → after | Cached, before → after | After an edit, before → after |
|---|---|---|---|
| Outline symbols | 40.7 → 28.1 | 32.7 → 1.4 | 34.2 → 11.4 |
| Heading under the cursor | 73.6 → 29.6 | 60.2 → 0.1 | 55.0 → 10.1 |
| Section preview | 76.2 → 47.0 | 44.4 → 0.2 | 50.2 → 16.4 |
| Document preview | 42.5 → 52.4 | 43.0 → 0.6 | 46.5 → 21.0 |
| Rename a heading | 198.6 → 93.8 | 137.2 → 41.9 | 190.9 → 70.9 |
| Language server heading rename, 40 documents | 13.8 → 9.6 | 14.0 → 8.1 | 16.0 → 10.9 |

The gain is in repeated and edited lookups, which is what an editor does on every hover and keystroke. A cached lookup now takes well under 2 ms, about 2% of a render or less. After an edit it costs 17–50% of a render. Cold lookups mostly got faster too, but a cold parse can cost as much as a render, the runs were noisy, and the document preview was slower cold in one round, so no cold-path gain is claimed. The language server's workspace symbols, cached by modification time, were the same within noise.

## Graph indexes (t-17)

The document graph scanned every edge for each question it was asked (CL-11). `incoming` and `appliesTo` filtered all edges on each call, `nodeAt` searched the blocks, and finding the block a link sits in scanned every block for each link. `trace.ts` filtered all edges per requirement.

| Lookup | Now | What it keeps |
|---|---|---|
| `incoming` | An index by target node, built once on first use | Edges of the given documents only, in the order `allEdges` lists them |
| `appliesTo` | `applies-to` edges grouped by the target's file | A rule binds what its target holds, in the target's document |
| `nodeAt` | An exact map from start line to block | Only the line a block starts on. When two blocks start on one line, such as a task underlined as a heading, the first listed |
| The block a link sits in | A table with one number per line, built in one sweep | The innermost block: the one that starts last, and of those the last listed. Memory doesn't grow with nesting |
| `trace.ts` | Edges grouped by target | The same order |

`test/graphIndex.test.ts` compares each lookup with a plain scan on every document of the corpora and on 300 random block layouts.

The `graph-traversal` scenario walks 20 linked documents of 40 requirements each. The old and new code ran alternately, twice. These are the medians of the second round, in ms, for a whole run, which also builds the graph and derives its edges.

| Case | Before | After |
|---|---:|---:|
| Incoming edges of all 800 requirements | 364 | 139 |
| Rules that apply to all 800 requirements | 206 | 136 |
| Follow edges three hops from 20 requirements | 174 | 146 |
| Mandatory closure of 20 requirements | 171 | 148 |
| Requirement trace | 537 | 187 |
| Deriving every edge | 62.9 | 63.6 |

Timed alone on the same documents, 800 `incoming` calls went from 124 ms to 0.15 ms and 800 `appliesTo` calls from 34 ms to 0.08 ms. Building the index once takes 0.6 ms. The `rule-chain` scenario came out the same within noise.

## Adaptive graph single-file sync (ag-18 / R7)

In `v9.0.0`, running `smd graph index` after one file gained a single section took 41.60 s on a 10,000-section synthetic corpus and 11.75 s (cap 24) / 19.28 s (no cap) on 97 Kubernetes KEP documents (7,288 sections). Profiling identified four causes:

1. **Unchanged files ran full AST and embedding extraction.** Incremental `reindexWorkspace` called `parseAdaptiveDocument` on every file before comparing `file_hash`. Computing `computeAdaptiveFileHash(content)` (`sha256Hex(agentText(raw))`) upfront skips AST, `DocumentGraph`, and 128-D embedding extraction on every unchanged file.
2. **Every affected peer rescanned all $N$ workspace nodes ($O(N^2)$) and hashed discarded pairs.** `applyParsedFileWrite` recomputed pairwise edges for all sections of the edited file (including unchanged sections) and ran a full $N$-node scan for every peer sharing a concept or embedding threshold. Now only added or modified sections of the edited file are scored (`scorePairwiseCrossDocInferred` without SHA-256 `edge_id` hashing on discarded pairs), unchanged sections retain their stored outgoing and incoming inferred edges in place, and a peer scans `allCurrentNodes` only when a removed or weakened edge actually vacates a Top-$M$ slot (`needsRefill`).
3. **SQLite query plans and per-peer read transactions.** Combining `WHERE source_id = ? AND edge_type IN (...)` let SQLite scan `idx_edges_type` instead of `idx_edges_source_weight`, and running per-peer `SELECT`s outside a transaction acquired a separate WAL shared-memory lock per peer on Windows. Disabling the low-selectivity `edge_type` index with `+edge_type`, wrapping the read pass in one `BEGIN TRANSACTION`, and writing only the exact per-peer delta (`peerEdgeIdsToDelete` / `peerEdgesToUpsert`) reduced SQLite B-tree edge mutations on a 1,000-section sync from ~41,800 to ~80.
4. **Full-crawl Top-$M$ streaming (`buildBoundedCrossDocumentEdges`) and buffer-reusing `sha256Hex`.** Reusing `TextEncoder` and the 64-word schedule buffer in `core/sha256.ts` and maintaining per-source Top-$M$ buffers before hashing survivors cut full `smd graph init` time and heap use as well.

Wall-clock time of `smd graph index` after one file gains a section (measured on the machine above, Windows 11, Node v24.13.0, against the Q2 targets of `< 2.0 s` at 10,000 synthetic sections and `< 1.0 s` on 97 KEP-scale documents; `test/adaptiveGraphContextFixes.test.ts` and `test/adaptiveGraphBounded.test.ts` verify exact node- and edge-level parity with a clean crawl):

| Corpus | Sections | Edges | v9.0.0 single-file sync | After | Target |
|---|---:|---:|---:|---:|---:|
| Synthetic, 50 files (cap 24) | 1,001 | 26,823 | 1.03 s | 0.12 s (116 ms) | — |
| Synthetic, 250 files (cap 24) | 5,001 | 134,027 | 10.72 s | 0.38 s (384 ms) | — |
| Synthetic, 500 files (cap 24) | 10,001 | 268,027 | 41.60 s | 0.72 s (723 ms) | < 2.00 s |
| 97 KEP-scale documents (cap 24) | 7,276 | 196,064 | 11.75 s | 0.40 s (404 ms) | < 1.00 s |
| 97 KEP-scale documents (no cap) | 7,276 | 378,432 | 19.28 s | 0.37 s (368 ms) | < 1.00 s |
