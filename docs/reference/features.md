# Semantic Markdown feature guide

Every Semantic Markdown feature, with its syntax, what it renders, what an AI agent reads (the **agent view**), and what it becomes in plain GitHub Markdown (`smd export --to md`). The formal rules are in [reference/spec.md](spec.md).

## At a glance

The short version of this guide; each item is described in full in the sections below.

<details open>
<summary><b>Format</b></summary>

| Area | Features |
|---|---|
| **Foundation** | 100% CommonMark + GFM (tables, task lists, autolinks) · YAML front matter with a status header, owners, tags, TOC and accent color |
| **Callouts** | `note` `info` `tip` `success` `warning` `danger` `question`, optionally collapsible · `details` · GitHub alerts (`> [!NOTE]`, `> [!WARNING]`…) render as callouts |
| **Styling** | 14 theme-aware named colors · `[text]{color bg border size weight font style}` · `==highlight==` |
| **Inline** | `:badge` `:status` `:priority` `:due` `:metric` (with optional `target` and inline `series` sparkline) `:progress` `:kbd` `:mention` `:file` `:http` `:sparkline` `:flag` `:role` · inline and display math (KaTeX) · front matter values in text with `{{version}}` |
| **Layout** | `tabs` · `columns` · `compare`/`before`/`after` · `card` · `box` · `steps` · `timeline` (nest to any depth) |
| **Project management** | `decision` (ADR records, `supersedes`, `depends-on`) · `alternatives`/`option` · `risk` (impact × likelihood) · `risk-matrix` · `doc-health` · `metrics` · `milestone` · `gate` · `incident` · tasks with owner, priority, due date and `:depends` · overdue and blocked detection |
| **Requirements** | `requirement` · `constraint` · `acceptance` (with styled Given/When/Then cues) · `assumption` · `evidence`, each with an id and incoming backlinks · `trace-matrix` · `dependency-graph` · `non-goals` · `example` (do, dont — auto-paired side-by-side) · `limitation` · `deprecated` and `:since` · questions with a lifecycle (open, answered, incorporated, withdrawn) |
| **Review** | `comment` and `suggestion` on any block with an id, against its revision, with stale detection · `smd review` to accept, reject and resolve |
| **Developers** | `api` endpoint blocks · `schema` data models (with JSON skeleton copy) · code titles · line highlights `{2,5-7}` · live source embeds `file="…" lines="…"` · shared text included from other documents `:::include{file="…" section="…"}` · syntax highlighting |
| **Diagrams** | Semantic Data-Flow & Enterprise Architecture DSL (```` ```flow ````: multi-layer `a.b.c` & `drill=` zoom, 58 vendor-neutral SVG component icons, orthogonal boundaries, PII lineage, blast-radius outage simulator, clickable edge contracts, lifecycle timeline, FinOps/p99/saturation heatmaps, and GitHub Mermaid export) · Every Mermaid type (flowchart, sequence, gantt, ER, state, class, pie, mindmap, timeline, xychart…), themed to match the document |
| **Audience** | `:::agent` (instructions for AI) · `:::human` (people only) · `## Heading {agent=skip}` |
| **Safety** | No scripts, whitelisted CSS values, sandboxed file embeds and includes, strict Mermaid |

</details>

<details open>
<summary><b>VS Code extension</b></summary>

- **Live preview** (`Ctrl+K V`) with scroll sync, double-click to jump to source, clickable task checkboxes, and light/dark themes
- **[Block Editor (Preview)](#block-editor-preview):** the rendered document, edited one block's source at a time (opt-in through **Open With…**), with **Accept**, **Reject**, **Resolve** and **Rebase** on review blocks
- **Validation** as you type, with **quick fixes** (`:::warnign` → `:::warning`, `flowchat` → `flowchart`, `blu` → `blue`), and Mermaid syntax errors on the exact line
- **IntelliSense:** completions for blocks, directives, attributes, allowed values and front matter; paths and `#anchors` in links, `related:` and `file="…"` embeds; hover docs; color picker
- **Go to definition** for `#anchor` and `other.smd#anchor` links, files and reference links, and for block ids in `verifies=`, `depends-on=`, `:ref[…]` and the other id attributes, here and in another document (`spec.smd#R1`)
- **Format Document** and format on save, with the same rules as `smd fmt`: container fences, attribute lists, table columns and blank lines
- **Find references** (`Shift+F12`) and **rename** (`F2`) for headings and block ids: renaming a heading updates every link to its anchor across the workspace, and renaming a block id (`{#R1}`) updates every id attribute, `:ref`, `:depends` and link that names it
- **Refactorings** (`Ctrl+.`): wrap a selection in a callout, card, `:::details`, `:::agent` or `:::human`; change a callout's type; convert a `> **Warning:**` or `> [!WARNING]` blockquote into `:::warning`
- **SMD Tasks view** in the Explorer: open tasks from every `.smd` in the workspace, grouped by owner, due date or document, overdue first, with checkboxes that update the file and an overdue badge
- **Document status** in the status bar: click it to move a document from `draft` to `review` to `approved` (or `deprecated`, `archived`); only the front matter `status:` (and `updated:`) changes, as one undoable edit
- **Workspace symbols** (`Ctrl+T`) across every `.smd` heading, decision, risk and API endpoint (`POST /v1/orders`), and **hover previews** of linked sections, linked documents and `file="…"` code embeds
- **Editing comfort:** Enter continues task lists (unchecked, keeping `@owner`), bullets and numbered lists; paste or drop images to save them in `docs/images/` with a relative link; **Set Up Spell Checking** teaches cSpell to skip directives, attributes and code
- **Outline, folding** and **50 snippets** (`prd`-style blocks, `decision`, `risk`, `requirement`, `constraint`, `acceptance`, `assumption`, `evidence`, `non-goals`, `example`, `limitation`, `deprecated`, `api`, `figure`, `glossary`, `changelog`, `quote`, `mermaid`, `gantt`, `task`, `embed`, `transclude`…)
- **Agent view** (🤖 button), **brief agent view**, **copy for an agent** (whole doc or picked sections), and a **status-bar token counter**
- **Export** to standalone HTML, plain GitHub Markdown, Confluence, Notion or Word (.docx) · **Convert** `.md` → `.smd` · **Validate workspace** · **Migrate to Spec v2** (and **Preview Migration to Spec v2**)
- **Built-in Markdown preview:** `.md` files that opt in with `smd: 1` in their front matter render `.smd` syntax (callouts, directives, attribute lists, Mermaid, code titles) in VS Code's own preview too; `smd.markdownPreview.enabled` set to `always` does it for every `.md` file, `never` for none

</details>

<details open>
<summary><b>CLI (<code>smd</code>)</b></summary>

| Command | Purpose |
|---|---|
| `smd read <file> [--max-tokens N]` | One call for agents: the whole agent view when it fits the budget (default 2,000 tokens), else the outline and how to read single sections |
| `smd index <dir> [-o catalog.json]` | JSON catalog of every doc (title, summary, status, owners, tags, sections, token costs, open tasks, risks…) so agents pick which docs to read |
| `smd outline <file> [--related] [--compact]` | Sections with line ranges and token costs; `--related` adds each `related:` doc's title, status, summary and cost; `--compact` prints one unpadded row per heading (`21-26 ## Why laws ≈203`), the form `smd read` returns |
| `smd agent <file> [--section …] [--brief] [--max-tokens N]` | Compact agent view; `--max-tokens` condenses it and leaves out the least important sections (with pointers) to fit |
| `smd agent <file> --provenance view.json` | Also writes a JSON manifest of the view: source hashes, settings, selected sections, a source map and every omission with its reason (also on `smd read`) |
| `smd agent <file> --section … --constraints` | Experimental: also lists the constraints outside those sections (danger blocks in full, warnings, accepted decisions and open questions as pointers). Without it, a section view still shows the danger blocks of other sections |
| `… --tokenizer o200k_base` | Exact token counts next to the estimate on `outline` and `agent`, if you have installed `js-tiktoken` (OpenAI encodings; approximate for Claude) |
| `smd tasks <dir> [--mine @me]` | Open tasks across docs, overdue first |
| `smd issues <dir> [--apply] [--create] [--close]` | Sync tasks with GitHub Issues through your `gh` login. A dry run unless `--apply`: checks off tasks whose issue closed, `--create` opens issues for unlinked tasks (and links them), `--close` closes issues of done tasks |
| `smd decisions <dir> [--status accepted] [--md]` | Decision log across docs, newest first; `--md -o docs/decisions.smd` writes an ADR index to commit |
| `smd tasks <dir> --csv` · `--gantt [--smd]` | Export tasks to a spreadsheet, or a Mermaid Gantt chart of due dates (`--smd`: a document `smd export --to html` draws) |
| `smd risks <dir> [--html]` | Risk register: every risk scored impact × likelihood, highest first, with a matrix; `--html` for a colour-coded page |
| `smd report <dir> --since <date\|git-ref> [-o status.smd]` | Draft a status report: tasks done and added since, open tasks (overdue and due this week first), decisions since, high-impact risks, linked to their sections |
| `smd query "<selector>" <paths> [--json]` | Blocks by type and attributes, e.g. `risk[impact>=high]`, and by where they sit: `heading[title=Rollout] task`, `requirement > acceptance`, `risk:not([status=closed])` |
| `smd query … --follow "*" [--direction in] [--depth 2]` | Also the blocks each match links to, as one-line pointers with their cost, and what it depends on in full (`depends-on`, `applies-to`, `include`) |
| `smd read <file> --section … --follow "*"` | The same for what a read shows: after the view, the blocks it links to as pointers and what it depends on in full, counted in the budget ([below](#following-references-from-a-read)) |
| `smd query … --constraints` | Also the documents' `:::agent` blocks and document-wide `:::constraint` blocks. Without it, a line says when a document has some |
| `smd query … --contract [--json] [--provenance <file.json>]` | Each document's matches as a section read carries them: their agent instructions and dangers, the constraints that apply, what they depend on, and whether the result is complete ([below](#with-the-read-contract)) |
| `smd review <file>` · `smd review accept\|reject\|resolve … <item> --by @me` | Open comments and suggestions with their targets and whether each is stale; each review step is its own command ([below](#review-comments-and-suggestions-smd-review)) |
| `smd trace <paths> [--uncovered]` | Each requirement with its status, acceptance criteria, task claims, evidence and acceptance by a person, kept apart; `smd agent --evidence` shows the evidence in the view ([below](#tracing-requirements-smd-trace)) |
| `smd updates <file> --since <ref\|rev:…>` | What changed in the document's feedback since a checkpoint: answers, accepted and rejected suggestions, checked tasks, changed requirements |
| `smd rev <file> <id>…` | A block's current revision, as `R1@3f2a9c1b0d4e`, to record in `rev=` on a comment, suggestion or evidence record |
| `smd agent <file> --view <name>` · `--views` | A task view the author declared in the front matter, with its mandatory blocks in full ([Task views](#task-views)) |
| `smd diff <paths> --since <git-ref>` / `smd diff <old> <new>` | Only the sections that changed, in the agent view: catch up on a doc without rereading it |
| `smd validate <paths> [--fix] [--json] [--strict]` | Check files (CI-friendly exit codes); rules configurable in `smd.config.json` / `.smdrc` and with `<!-- smd-disable-next-line code -->`; `--format github` for pull request annotations ([GitHub Action](../guides/github-and-ci.md#github-actions)) |
| `smd fmt <paths> [--check]` | Format files in place; `--check` fails CI on unformatted files |
| `smd migrate <paths> --to 2 [--dry-run \| --check]` | Migrate docs to spec v2 (`smd: 2`) so each keeps its meaning: only `.smd` files that need it, each written whole or not at all, then checked; the notes it prints are left to you. `--dry-run` reports the plan, `--check` fails CI when a doc still needs it ([steps](spec.md#101-migrating-to-spec-v2)); also **Migrate to Spec v2** in VS Code |
| `smd init <file> --template prd` | New doc from 16 templates (`smd templates` lists them), with `smd: 2` |
| `smd export <file> --to <format> [-o out]` | Every export in one command. Without `--to`, the extension of `-o` picks the format (`.html`, `.md`, `.pdf`, `.docx`). The older names `smd render`, `to-md`, `pdf` and `docx` still work |
| `… --to html` · `md` | A standalone page with a print stylesheet (Print → Save as PDF), or plain GitHub Markdown |
| `… --to pdf [--format A4\|Letter] [--landscape] [--browser <path>]` | PDF with diagrams as vectors, printed by an installed Chrome, Edge, Chromium or Brave (or Playwright or Puppeteer, if installed; smd bundles no browser); also **Export to PDF** in VS Code and the JetBrains plugin |
| `… --to docx [--engine builtin|pandoc] [--reference-doc house.docx]` | Word document (Word, LibreOffice, Google Docs) with real headings, lists, tables, footnotes and links, written by smd with nothing to install, or converted by [Pandoc](https://pandoc.org/installing.html) when you have it (Word equations too); also **Export to Word (.docx)** in VS Code and the JetBrains plugin |
| `… --to confluence` · `notion` | A page for your wiki: Confluence storage format (callouts, code, expands, tasks and statuses as built-in macros) or Notion API blocks cut into request bodies. It only writes the file: no network, no credentials ([mapping](#confluence-and-notion-smd-export)) |
| `smd from-md` · `meta` | Upgrade Markdown to `.smd`; a document's full JSON summary |
| `smd from-md <file> --from madr\|spec-kit` | Import a MADR decision record as a `:::decision`, or a GitHub Spec Kit `tasks.md` with task ids and `:depends`, keeping every line of text ([details](#import-from-madr-and-spec-kit-smd-from-md---from)) |
| `smd build <dir> --out site` | Static docs site: a page per doc, sidebar, breadcrumbs, search, backlinks and a task/decision/risk dashboard |
| `smd mcp [--root <dir>] [--allow-write] [--allow-suggest] [--included-instructions off]` | MCP server for agents: `read`, `tasks`, `query` and `validate` as tools (the older `outline`, `section` and `agent` still answer; `--legacy-tools` lists them); `--allow-write` adds `check_task`, `set_status` and `add_decision`, `--allow-suggest` adds `suggest` ([setup](agents.md#mcp-server)) |
| `smd lsp --stdio` | Language server for Neovim, Helix, Zed and other LSP editors: diagnostics, quick fixes, outline, hover, completion, go to definition, formatting (also `smd-language-server`; [setup](../guides/editors.md)) |
| `smd init --agent claude|cursor|copilot|agents` | Set up an agent in a project in one command: skills or rules, the CLI at `.smd/smd.cjs`, the MCP server config and the `AGENTS.md` snippet |
| `smd skills install [--global] [--target …]` | Install the agent skills, or rules for Cursor, Copilot and `AGENTS.md` |
| `smd savings <dirs> [--json]` | Repo-wide token report: raw files vs agent view vs `--brief`, and the saving in tokens and as a percentage per full read of every document |

**Publish a docs site:** `smd build docs --out site` turns a folder of `.smd` files (and `.md` with `--md`) into a static site in the same folder structure, with links between documents rewritten to pages, a sidebar, previous/next links, backlinks, a search box that works offline, and a dashboard of open tasks, decisions and risks. Open `site/index.html` from disk or upload the folder to any static host (`--base /docs/` for absolute links). It only writes to a new, empty or previously built folder, and `--clean` removes only files of the previous build. See the [feature guide](#publish-a-docs-site-smd-build).

</details>

<details open>
<summary><b>Agent skills</b></summary>

| Skill | What it teaches an agent |
|---|---|
| **`semantic-markdown-writer`** | Create and edit `.smd` that follows every rule: choose a template (PRD, ADR, RFC, runbook, API, status report, meeting notes, postmortem, release notes, OKRs, onboarding, test plan, PR description, and spec, plan and tasks for [spec-driven work](../guides/spec-driven.md)), fill it, validate with `--fix`, and keep it cheap for agents to read |
| **`semantic-markdown-reader`** | Read `.smd` with minimal tokens: `outline` first, then only the relevant sections through the agent view, and raw lines only when editing |

</details>


## Contents

[At a glance](#at-a-glance)

**Format**
1. [Documents and front matter](#1-documents-and-front-matter)
   - [Spec versions: `smd: 1` and `smd: 2`](#spec-versions-smd-1-and-smd-2)
2. [Callouts and collapsibles](#2-callouts-and-collapsibles)
3. [Text styling and colors](#3-text-styling-and-colors)
4. [Inline directives](#4-inline-directives)
   - [Progress with a basis](#progress-with-a-basis)
5. [Tasks with owners, priorities and due dates](#5-tasks-with-owners-priorities-and-due-dates)
6. [Project blocks: decisions, risks, timelines](#6-project-blocks-decisions-risks-timelines)
   - [Requirements, constraints and acceptance criteria](#requirements-constraints-and-acceptance-criteria)
   - [Questions, superseded decisions and dependencies](#questions-superseded-decisions-and-dependencies)
   - [Tracing requirements: `smd trace`](#tracing-requirements-smd-trace)
   - [Selecting by tree and graph: `smd query`](#selecting-by-tree-and-graph-smd-query)
7. [Developer blocks: APIs, code, embeds](#7-developer-blocks-apis-code-embeds)
8. [Layout: tabs, columns, cards, boxes, steps](#8-layout-tabs-columns-cards-boxes-steps)
9. [Diagrams and math](#9-diagrams-and-math)
10. [Audience: agent, human, agent=skip](#10-audience-agent-human-agentskip)
11. [Headings, links and anchors](#11-headings-links-and-anchors)

**Tools**

12. [VS Code: preview](#12-vs-code-preview)
13. [VS Code: editing assistance](#13-vs-code-editing-assistance)
    - [Block Editor (Preview)](#block-editor-preview)
14. [VS Code: agent view and token counter](#14-vs-code-agent-view-and-token-counter)
15. [Validation and quick fixes](#15-validation-and-quick-fixes)
16. [Export and conversion](#16-export-and-conversion)
17. [CLI reference](#17-cli-reference)
    - [Collaborating on .smd](#collaborating-on-smd)
    - [Review comments and suggestions: `smd review`](#review-comments-and-suggestions-smd-review)
    - [Feedback since a checkpoint: `smd updates`](#feedback-since-a-checkpoint-smd-updates)
    - [Task views](#task-views)
18. [Templates](#18-templates)
19. [Web playground](#19-web-playground)

---

## 1. Documents and front matter

![Document header with status, version, owners and tags](../images/01-overview.png)

```yaml
---
smd: 2
title: Saved Searches
summary: Let users save a search with its filters and get notified when new results match.
status: review            # draft | review | approved | deprecated | archived
owners: ["@product-search", "@api-team"]
tags: [search, q4]
version: 0.3
updated: 2026-09-26
accent: indigo            # accent color for headings, links, mentions
toc: true                 # table of contents
theme: auto               # auto | light | dark
lang: de                  # language of the rendered labels (optional, default English)
typography: true          # smd: 2 only: curly quotes, dashes and ellipses (optional; v1 always has them)
---
```

- **Preview:** a header card with a status pill, version, date, owners and tags, plus an optional table of contents.
- **Agent view:** `# Saved Searches`, one `status: review · owners: … · tags: …` line, and `summary: …`.
- **Tip:** the `summary` is the first thing every agent reads. Make it self-contained.
- **Schema:** keys and values are completed and checked from one JSON Schema, published as [`smd-frontmatter.schema.json`](../../extension/schemas/smd-frontmatter.schema.json) and as `semantic-markdown/frontmatter.schema.json` on npm for YAML tooling and pipelines. Typing `updated: ` suggests today's date.
- **Status workflow:** in VS Code the status bar shows `status` and changes it, bumping `updated`; see [section 13](#13-vs-code-editing-assistance).
- **Variables:** any key can be shown in the text with `{{key}}`, e.g. `Version {{version}}`; see [Front matter variables](#front-matter-variables).
- **Broken front matter stays visible (2.0):** front matter that doesn't parse, often because the closing `---` was forgotten and a later `---` rule closed it, shows as written in a red "Front matter could not be read" block in the preview, the Block Editor and the exports, and as a `[front matter could not be read]` line with the lines in the agent view, instead of hiding everything above that `---`. `smd validate` reports it as `frontmatter/invalid`. `...` also closes front matter.
- **Staleness:** a live document whose `updated` date is more than 180 days old gets a `frontmatter/stale` hint. Bump `updated` after a review, or set `status: archived`. The threshold is set with `smd.validation.staleAfterDays` or `smd validate --stale-after <days>`, where `0` turns it off.
- **Language:** `lang` sets the language of the labels the renderer adds; see [Localized labels](#localized-labels).

### Spec versions: `smd: 1` and `smd: 2`

The `smd` key is the document's spec version: it picks the rules every tool reads the document with (rendering, the agent view, exports, the validator, `smd fmt`, the Block Editor).

- **`smd: 2`** (or `"2"`) is spec v2. Since 2.0, `smd init`, `smd from-md` and the other writers put it in new documents.
- **`smd: 1`, or no `smd` key,** is spec v1, read as in 1.x; so is every `.md` file. A value that isn't a whole number (`smd: true`, `smd: 1.5`) is read as v1 with a `frontmatter/version` warning, and a newer version (`smd: 3`) with the v2 rules and a warning.
- **`typography: true`** turns typographic quotes, dashes and ellipses on in a spec v2 document. A v1 document always has them and ignores the key.

What readers see differently in a spec v2 document:

| Source | Spec v1 | Spec v2 |
|---|---|---|
| `"quotes"`, `--`, `...`, `(c)` | Curly quotes, dashes, `…`, `©` | As typed, unless `typography: true` |
| `example.com`, `README.md` in text | Links | Text; `https://…`, `www.…` and e-mail addresses are still links |
| `## Returns {ok}` | "Returns" (`#returns`) | "Returns {ok}" (`#returns-ok`) |
| `:abbr[HTML]`, `:Badge[x]` | Text | Directives: `HTML` in a plain span, and a badge (write `\:abbr[HTML]` to keep the text) |
| `version: 2.10`, shown by `{{version}}` and the header | `2.1` | `2.10` |
| `:::include{section="refund"}` with a `## Refunds` heading | Includes it (a part of the heading's text matches) | A missing section (only the id or the whole text match) |

What writers must watch: in spec v2, `$$` display math opens and closes only on a line of its own, a closing fence closes the container opened with as many colons, and `\\` in a quoted attribute value is one backslash. The stricter checks of 2.0 (duplicate attributes, title conflicts, Mermaid syntax, figure `kind`, front matter that can't be read) apply to both versions. Every rule, side by side: [reference/spec.md §10](spec.md#10-versioning). To move a document: [`smd migrate`](#migrating-to-spec-v2-smd-migrate).

### Localized labels

The words the renderer adds around your text follow the document's `lang:`, a BCP 47 tag. Labels ship in English, German (`de`), Spanish (`es`), French (`fr`), Japanese (`ja`), Portuguese (`pt`) and Chinese (`zh`); regional tags use their language (`pt-BR` → `pt`, `zh-Hant` → `zh`).

```yaml
lang: de
```

| English | `lang: de` |
|---|---|
| Note, Warning (callout titles) | Hinweis, Warnung |
| Figure 2, Table 1 | Abbildung 2, Tabelle 1 |
| 📅 2026-01-15 · overdue | 📅 2026-01-15 · überfällig |
| Owners · Updated 2026-10-01 · draft | Verantwortlich · Aktualisiert am 2026-10-01 · Entwurf |
| Impact **high** · Likelihood **medium** | Auswirkung **hoch** · Wahrscheinlichkeit **mittel** |

- **Covered:** the document header (labels, status and audience), the table of contents title, callout titles and their screen-reader prefix, `:::details`, tabs, `:::agent`/`:::human` labels, decisions and their status, risks (labels, levels, status) and the risk matrix, figure labels and `:ref[…]`, the footnotes heading and back links, include notes, quote attributions, `:priority[high]` and other word priorities, `:due[…]` notes, metric and status-dot words, progress bar names, copy buttons and diagram messages, and the `smd build` site's navigation, search and dashboard.
- **Not translated:** your text, dates and numbers, and anything for agents and tools: the agent view, `smd export --to md` (its figure labels stay "Figure 2"), `smd outline` and validator messages stay English.
- **English stays as it was:** without `lang`, or with `lang: en`, output is byte for byte what it was before 1.6.
- **Other languages:** a well-formed tag without labels (say `lang: ko`) renders English labels but marks the page as that language; `smd validate` reports it as `frontmatter/lang` (info) with the supported list.
- **Fallback for documents without `lang`:** `smd export --lang de` (every format but `md`) and `smd build --lang de` (which also sets the site's navigation; without it the home document's `lang` is used), `renderSmd(text, { lang: 'de' })`, and the markdown-it plugin's `lang` option or `env.lang`.

## 2. Callouts and collapsibles

```markdown
:::warning Breaking change
`GET /v1/search` requires the `filters` object from 2026-11-01.
:::

:::tip{collapsible} Advanced options
Starts collapsed. Use {collapsible=open} to start expanded.
:::

:::details Full log
Collapsed section for long content.
:::
```

| Type | Color | Use for | Agent view | GitHub Markdown |
|---|---|---|---|---|
| `note` | gray | neutral remark | `<note>` | `> [!NOTE]` |
| `info` | blue | background | `<info>` | `> [!NOTE]` |
| `tip` | teal | advice | `<tip>` | `> [!TIP]` |
| `success` | green | done / good | `<success>` | `> [!TIP]` |
| `warning` | amber | caveat | `<warning>` | `> [!WARNING]` |
| `danger` | red | hard constraint | `<danger>`, **always included**: a section view shows the dangers of other sections under "Dangers elsewhere in the document" | `> [!CAUTION]` |
| `question` | purple | open decision | `<question>`; with a lifecycle `<question id="Q1" status="open">` ([below](#questions-superseded-decisions-and-dependencies)) | `> [!IMPORTANT]` |
| `details` | — | long optional content | `<details>` (omitted with `--brief`, except `:::agent` and `:::danger` blocks inside) | `<details><summary>` |

### GitHub alerts

GitHub's alert syntax works too: a blockquote whose first line is only `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` or `[!CAUTION]` (in any case) renders as the matching callout, so a README-style document looks the same in the preview and on GitHub.

```markdown
> [!WARNING]
> Rotate the keys before you deploy.
```

| Alert | Renders as | Agent view |
|---|---|---|
| `[!NOTE]` | `note` | `<note>` |
| `[!TIP]` | `tip` | `<tip>` |
| `[!IMPORTANT]` | `info` (as `smd from-md` converts it) | `<info>` |
| `[!WARNING]` | `warning` | `<warning>` |
| `[!CAUTION]` | `danger` | `<danger>` |

A `[!CAUTION]` alert is a danger for agents, carried into every section read like `:::danger`. Since 6.0.0 the validator suggests the container instead (`alert/caution`, info): `:::danger` for a hard constraint, `:::warning` for a caveat.

The callout shows its type as its title (alerts have none of their own). `smd export --to md` keeps the alert as written, and the exports show it as the callout. Anything else stays a blockquote, as on GitHub: text after the marker on its line, an unknown kind, a quote with only the marker, or a quote inside a list item or another quote. Use `:::warning Title` when you want a title or `{collapsible}`. Since 1.10; earlier versions show the quote with its `[!WARNING]` line.

## 3. Text styling and colors

```markdown
[red text]{color=red}  [soft background]{bg=amber}  [outlined]{border=purple}
[big bold]{size=lg weight=bold}  [code-like]{font=mono}  [removed]{style=strike}
[brand color]{color="#0ea5e9"}  ==highlighted==
```

| Attribute | Values |
|---|---|
| `color`, `bg`, `border` | `red` `orange` `amber` `yellow` `green` `teal` `cyan` `blue` `indigo` `purple` `pink` `gray` `muted` `accent`, or `#hex` / `rgb()` / `hsl()` |
| `size` | `xs` `sm` `md` `lg` `xl` `2xl` |
| `weight` | `normal` `medium` `bold` |
| `font` | `sans` `serif` `mono` |
| `style` | `italic` `underline` `strike` |
| `align` (blocks) | `left` `center` `right` |

Named colors are theme tokens tuned for light and dark mode. Only whitelisted values are rendered, so documents can't inject CSS. **Agent view:** plain text. **GitHub:** bold, italic and strike are kept, and a span with a `color` or `bg` but none of those is *italic*, so it stays set apart.

- **Quotes in values:** a quoted value can hold its own quote with a backslash, `title="It's \"done\""` or `label='The team\'s share'` (since 1.10). Other backslashes are kept as written (`file="C:\docs\plan.smd"`), except that `\\` is one backslash in an `smd: 2` document.
- **Case:** the values a block or directive takes from a list, and the front matter `status`, `audience` and `theme`, match in any case (`:::decision{status=Accepted}`, `:metric{trend=Up}`, `theme: Dark`) and render as the lower-case value. Style values and named colors match only as written: `color=Red` is an error, with a fix to `red`.

## 4. Inline directives

```markdown
:badge[Shipped]{color=green}   :status[At risk]{color=red}   :priority[P1]   :due[2026-10-15]
:metric[42%]{label="Activation" delta="+3%" trend=up}   :progress{value=65}   :kbd[Ctrl+K V]   :mention[@team]
```

| Directive | Renders | Agent view | GitHub |
|---|---|---|---|
| `:badge[x]{color}` | colored pill | `[x]` | `` `x` `` |
| `:status[x]{color}` | dot + label | `[status: x (ok/warn/bad)]` | `🟢 x` |
| `:priority[P0–P4]` | auto-colored pill (P0 red → P4 gray) | `[P0]` | `**P0**` |
| `:due[YYYY-MM-DD]` | date pill: amber ≤ 7 days, red overdue | `(due …, OVERDUE)` | `📅 …` |
| `:metric[v]{label delta trend good}` | KPI tile; the delta is green when it moves the `good` way | `label: v (delta, trend, good or bad)`: the trend as written, and good or bad only when `good` is written | `**v** label (delta)` |
| `:progress{value color label basis}` | progress bar (`basis` is `tasks`, `measured` or `estimate`) | `65%` | `▰▰▰▰▰▰▱▱▱▱ 65%` |
| `:kbd[Ctrl+S]` | key caps | `Ctrl+S` | `<kbd>Ctrl</kbd>+<kbd>S</kbd>` |
| `:mention[@x]` | highlighted mention | `@x` | `@x` |
| `:ref[fig-id]` | the figure's number as a link (see [§9](#figures-and-numbered-references)) | `Figure 2 (fig-id)` | `[Figure 2](#fig-id)` |
| `:depends[R1,Q1]` (`smd: 2`, on a task) | "depends on R1, Q1", each id linked to its block ([§5](#5-tasks-with-owners-priorities-and-due-dates)) | `(depends on R1, Q1)` | `(depends on R1, Q1)` |
| `:abbr[x]{.class color}`, any other name (`smd: 2` only) | `x` in a plain `smd-directive smd-directive-abbr` span, styled as `[x]{…}` is; a `directive/unknown` warning | `x` | `x` |

**Spec v2 (`smd: 2`).** Any `:name[…]` is a directive, so a directive a later release adds shows its content in older 2.x tools, and names are read in any case (`:Badge[x]` is a badge). In documents without `smd: 2`, only the names above, in lower case, are directives; anything else is text. Write `\:abbr[HTML]` to keep a colon as text in either.

### Progress with a basis

A progress bar can say how its number was found, so nobody reads an estimate as a measurement.

```markdown
Done so far: :progress{basis=tasks}
Load test coverage: :progress{value=40 basis=measured}
Docs: :progress{value=40 basis=estimate}
Migration: :progress{value=unknown}
```

| Bar | Renders | Agent view | GitHub |
|---|---|---|---|
| `basis=tasks` | the checked tasks of its section, "8 of 10 tasks checked" | `[progress 80%: 8 of 10 tasks checked]` | `▰▰▰▰▰▰▰▰▱▱ 8 of 10 tasks checked` |
| `value=40 basis=measured` | "40% (measured)" | `[progress 40% (measured)]` | `▰▰▰▰▱▱▱▱▱▱ 40% (measured)` |
| `value=40 basis=estimate` | "40% (estimated)" | `[progress 40% (estimated)]` | `▰▰▰▰▱▱▱▱▱▱ 40% (estimated)` |
| `value=unknown` | "unknown", with no fill | `[progress unknown]` | `progress unknown` |

- `basis=tasks` counts the tasks in the section of the nearest heading above the bar, its subsections included, or in the whole document when the bar comes before the first heading. A section without tasks gives an empty bar. A `value` next to it is ignored and warned (`progress/basis-value`).
- Screen readers hear the same words, as the bar's `aria-valuetext`. On a bar with a basis, `label=` names the bar for them and is not shown. The words follow the document's `lang`.
- A bar with a number and no basis renders as before and gets the hint `progress/basis`, which asks for one. Hints never fail `smd validate`.
- `smd report` writes `:progress{value=N basis=measured}`, and the `okrs` and `status-report` templates write a basis.

### Footnotes

```markdown
Retries are capped at five[^retries], as the SRE review asked[^SRE].

[^retries]: Five covers 99.9% of transient failures in last quarter's logs.
[^sre]: SRE review, 2026-09-12.
    Lines indented by 4 spaces continue the footnote, even across paragraphs.
```

GitHub-compatible footnotes (since 1.6). Labels are numbers or words, matched case-insensitively. The preview numbers footnotes by their first reference and lists them in a section at the end, each with a back link (↩︎) to every reference; hovering `[^retries]` in the editor shows the footnote, and typing `[^` completes the labels. As on GitHub, a definition nothing references is not shown and a reference without a definition stays plain text: the validator reports both (`footnote/unused`, `footnote/undefined`), plus repeated labels (`footnote/duplicate`). **Agent view:** as written, `[^1]` in the text and the definitions where they are; `smd agent --section` adds the definitions a section references but doesn't contain. **GitHub:** unchanged (GitHub renders footnotes).

### Front matter variables

```markdown
---
version: "2.10"
release:
  date: 2026-10-20
---

## What's new in {{version}}

Version {{version}} ships on {{release.date}}. :badge[v{{version}}]{color=indigo}
```

`{{name}}` shows the value of a front matter key (since 1.6): *Version 2.10 ships on 2026-10-20*. Dots reach nested keys (`{{release.date}}`) and list items (`{{owners.0}}`); a whole list shows as `a, b`. Use it for the version, product name, dates or owners you'd otherwise repeat and forget to update. With `smd: 2` values show as written (`version: 2.10` shows `2.10`); in `smd: 1` documents YAML reads `2.10` as the number 2.1, so quote it there (`version: "2.10"`).

- **Where:** text, headings, lists, tables, link text, image alt text, block titles and directive content (`:badge[v{{version}}]`, `:due[{{release.date}}]`). Code, math, URLs, raw HTML and attribute lists keep `{{…}}` as written, and so does the front matter (the header shows the title as written).
- **Literal braces:** a name the front matter doesn't define stays as written, so Handlebars or Jinja examples render as before; `\{{name}}` or a code span keeps the braces even when it is defined. The validator notes undefined names (`variable/undefined`, info, with a fix for a near miss such as `{{verison}}`) and warns about a name that is a mapping (`variable/not-text`).
- **Heading ids** come from the heading as written (`#whats-new-in-version`), so links keep working when the value changes.
- **Editor:** typing `{{` completes the front matter names with their values, and hovering a variable shows its value (VS Code and the language server).
- **Agent view** and **GitHub** (`smd export --to md`): the values, so agents and readers see `2.10`. Older `.smd` tools and plain Markdown show `{{version}}` as written.

## 5. Tasks with owners, priorities and due dates

```markdown
- [ ] Idempotent order creation :priority[P0] @api-team :due[2026-10-03]
- [ ] Legal review of new terms :priority[P1] @legal :due[2026-09-20]
- [x] Kickoff with design @sam
- [ ] Ship the migration @ops {#ship-migration}
- [ ] Build the overflow line :depends[R2] {#t2}
```

- **Preview:** checkboxes are clickable and update the source. Overdue dates turn red.
- **Task ids:** a trailing `{#id}` gives a task an id, as on headings, so links (`[x](#ship-migration)`), and later answers and reviews, can point at it. The line stays a GitHub task. The preview puts the id on the task and hides it from the text, the agent view and `smd tasks` show it, `--json` has `id`, and `smd query "task[id=ship-migration]"` finds it. Ids share one namespace per document with headings, figures and containers: two blocks with one id get `id/duplicate`, and a link to it gets `link/ambiguous-anchor`, since it resolves to neither.
- **Dependencies** (`smd: 2`). `:depends[R2]` names the blocks a task waits for, by id, comma-separated. The preview shows "depends on R2" with a link. A task is **blocked** while a task it depends on is unchecked, a requirement is not `implemented` or `verified`, or a question is open ([§6](#questions-superseded-decisions-and-dependencies)). `smd tasks` adds `(depends on R2; BLOCKED by R2)` and counts blocked tasks in its summary, `--json` has `depends` and `blocked`, and `smd query "task[blocked=true]"` or `"task[depends=R2]"` finds them. In a document without `smd: 2`, `:depends[…]` is text.
- **SMD Tasks view** (VS Code Explorer): open tasks from every `.smd` file in the workspace, grouped by owner, due date or document; see [section 13](#13-vs-code-editing-assistance).
- **Problems panel:** open tasks past their due date show a `task/overdue` notice.
- **`smd tasks docs/`** lists open tasks across every document, overdue first, then by priority. `--mine @api-team` filters by owner, `--json` gives machine-readable output, `--csv` and `--gantt` export (below).
- **`--order deps`** lists each task after the tasks its `:depends[…]` names by `{#id}`, in the same file or as `plan.smd#T1` in another listed file, and keeps the priority order otherwise. A task that waits for a requirement or a question doesn't move. Tasks in a dependency cycle keep their order among themselves. The default, `--order priority`, is the order above. It applies to the text, `--json` and `--csv`.
- **Tasks are what the preview shows with a checkbox.** A task-shaped line in code, in raw HTML or display math, or one that continues a paragraph (`- [ ] x` indented four spaces under a line of text) is text in the preview and on GitHub, so `smd tasks`, `smd meta`, outlines, the Tasks view and `task/overdue` leave it out too. Tasks in a section marked `{agent=skip}` or a `:::human` block are for people: since 6.0.0 the agent-facing lists (`smd tasks`, `smd meta`, outlines, `smd index` and the MCP `tasks` tool) leave them out as well, while the preview and the Tasks view show them.

```text
docs/checkout.smd:61  [ ] [P1] Server-side validation returns all field errors @api-team (due 2026-09-25, OVERDUE)  — Requirements
docs/checkout.smd:62  [ ] [P0] Idempotent order creation @api-team (due 2026-10-03)  — Requirements
docs/checkout.smd:73  [ ] Build the overflow line (depends on R2; BLOCKED by R2) {#t2}  — Tasks
[smd] 3 task(s) open, 1 overdue, 1 blocked.
[smd] Checked boxes are implementation claims, not verification: smd trace shows the evidence.
```

- **`smd report docs/ --since 2026-09-01`** drafts a status report from what happened to these tasks since a date or Git revision (see [§6](#6-project-blocks-decisions-risks-timelines)).

### Export: CSV and a Gantt chart

`smd tasks` takes the same filters (`--all`, `--mine`) with one export format, printed or written with `-o <file>`:

- **`--csv`** for spreadsheets. RFC 4180: a header row, then one record per task with CRLF line endings, UTF-8 without a byte order mark (in Excel, open it with *Data → From Text/CSV*). Columns, always in this order: `file,line,done,text,owners,priority,due,overdue,section`. `line` is 1-based, as `smd tasks` prints it (`--json` and the library use zero-based lines). `done` and `overdue` are `true`/`false`, owners are joined with `;`. Fields with a comma, a quote or a line break are quoted, with quotes doubled.
  - **Formula guard:** a field that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading `'`, so a spreadsheet shows it as text instead of running it as a formula. This includes owners: Excel reads `@maya` as a formula, so the cell is `'@maya;@li`. Use `--json` when a program, not a person, reads the export.
- **`--gantt`** prints a Mermaid `gantt` chart: `dateFormat YYYY-MM-DD`, one `section` per document, and one milestone per task on its due date, named by its text and owners. Done tasks (with `--all`) are marked `done`, overdue ones `crit`. Tasks without a real `YYYY-MM-DD` due date are left out; stderr says how many. `--title "…"` sets the chart title (default `Tasks`).
  - **Dependencies:** a task whose `:depends[…]` names charted tasks of its document comes after them in its section. When they are all due no later than it, it becomes a bar that starts `after` them and ends on its own due date, so the chart shows what it waits for. The tasks it waits for get a Mermaid id, their own `{#id}` when Mermaid can read it, else `task-1`, `task-2`… A task due before something it depends on stays a milestone on its date. A chart without such dependencies is unchanged.
- **`--gantt --smd`** wraps the chart in a small `.smd` document with a `mermaid` fence, so `smd export --to html` or the preview draws it.

```text
smd tasks docs/ --csv -o tasks.csv
smd tasks docs/ --all --gantt --smd --title "Q4 plan" -o timeline.smd
smd export timeline.smd -o timeline.html
```

```text
gantt
  title Q4 plan
  dateFormat YYYY-MM-DD
  section docs/checkout.smd
    Server-side validation returns all field errors @api-team :crit, milestone, 2026-09-25, 0d
    Idempotent order creation @api-team :milestone, 2026-10-03, 0d
```

With `- [ ] Write the spec :due[2026-10-01] {#spec}` and `- [ ] Build it :due[2026-10-10] :depends[spec]`:

```text
    Write the spec :milestone, spec, 2026-10-01, 0d
    Build it :after spec, 2026-10-10
```

Characters Mermaid would misread in a name (`:`, `#`, `;`, `%`) become Mermaid entity codes such as `#58;`, which the chart shows as the character itself. So does the first letter of a name that starts with a Gantt keyword (`title`, `click`, `section`…) or a date.

### Sync with GitHub Issues: `smd issues`

`smd issues docs/` keeps tasks and GitHub Issues in step, through your own [GitHub CLI](https://cli.github.com) (`gh`, logged in with `gh auth login`), so no token passes through smd. **It is a dry run unless you add `--apply`:** it reads the issues' states, prints the plan and changes nothing, on GitHub or on disk.

```bash
smd issues docs/                            # the plan only
smd issues docs/ --apply                    # check off tasks whose issue was closed
smd issues docs/ --apply --create --label backlog   # also open an issue for each open task without one
smd issues docs/ --apply --close            # also close the issue of each done task
```

A task is linked to an issue by a reference anywhere on its line, no new syntax. The first one counts, and references in code spans don't:

```markdown
- [ ] Ship the quote endpoint @api [#123](https://github.com/acme/shop/issues/123)
- [ ] Fix the flaky test https://github.com/acme/shop/issues/124
- [x] Kickoff with design acme/shop#125
```

A bare `#123` is not a link (it is too common in prose), and neither are pull request URLs.

| Task | Its issue | With `--apply` |
|---|---|---|
| open, no link | — | with `--create`: a new issue in `--repo` (default: the current folder's repository, from `gh repo view`); ` [#N](../url)` is appended to the task line |
| open | closed as completed | the task is checked off (`- [ ]` → `- [x]`) |
| open | closed as not planned | left alone, listed under "Skipped" |
| done | open | with `--close`: the issue is closed as completed, with a comment pointing to the task |
| done, no link | — | left alone |

- **New issues:** the title is the task text without owner, priority, due date or emphasis. The body names the file, line and section, then owners, priority and due date. Owners are in code spans, so nobody is @-mentioned (an owner like `@api-team` may not be a GitHub user). `--label` adds labels (repeatable or comma-separated; they must exist in the repository).
- **Only the intended lines change:** a check-off changes the box, a new link is appended to the line. A task line that changed since it was read is not touched. Line endings (CRLF) are kept.
- **Idempotent:** a linked task never gets a second issue, and each issue is closed once, so running it again is safe.
- **Polite and stoppable:** one `gh` call at a time. The first failure stops the run; what was done, what failed and what was not run is reported. An issue that can't be read is skipped.
- **Exit codes:** 0 done (or nothing to do), 1 a `gh` call failed or an issue could not be read, 2 usage errors, and when `gh` is missing or not logged in to github.com. `--json` prints the plan or the results as JSON (`actions[]` with `kind`, `status`, `file`, `line`, `text`, `issue`; `skipped[]`; `inSync`).

```text
Dry run: nothing is changed. Add --apply to sync (--create to open issues, --close to close them).

Check off tasks whose issue was closed (1):
  docs/plan.smd:5  Fix the flaky test  acme/shop#120

Open issues for tasks without one in acme/shop (1):
  docs/plan.smd:4  Ship the quote endpoint  (needs --create)

Close issues whose task is done (1):
  docs/plan.smd:6  Kickoff with design  acme/shop#118  (needs --close)

[smd] dry run, nothing changed: 1 task(s) to check off, 1 issue(s) to create (needs --create), 1 issue(s) to close (needs --close); 1 in sync.
```

## 6. Project blocks: decisions, risks, timelines

![KPI tiles, tasks, decision, risk and timeline](../images/02-project-management.png)

```markdown
:::decision{status=accepted date=2026-09-08 owner=@maya} Accordion layout on mobile
Won usability testing on completion rate (91% vs 84%).
:::

:::risk{impact=high likelihood=medium owner=@payments status=open} Apple Pay verification delays launch
Start in week 1; Google Pay can launch alone.
:::

:::timeline
- [x] **2026-09-15** — Kickoff
- [ ] **2026-10-20** — 10% A/B test
:::
```

| Block | Attributes | Agent view |
|---|---|---|
| `decision` | `status`: proposed · accepted · rejected · superseded · deprecated; `date`; `owner`; `supersedes`; `depends-on`; `applies-to` | `<decision status="accepted" …> title …</decision>`, with `superseded-by` when another decision supersedes it |
| `risk` | `impact`, `likelihood`: low · medium · high · critical; `owner`; `status`: open · mitigated · accepted · closed; `depends-on` | `<risk impact="high" …> title …</risk>` |
| `timeline` | — (checked items show as done) | the list |
| `risk-matrix` | title after the name; no body | `[risk matrix: title — …]` pointer (the risks are already `<risk>` blocks) |
| `changelog` | title after the name; one heading per release | `<changelog title="…">` with `## 1.2.0 (2026-03-01)` entry lines |

Rejected and superseded decisions are struck through in the preview. `smd meta` lists all decisions and risks as JSON.

### Requirements, constraints and acceptance criteria

Write requirements, constraints and acceptance criteria as blocks with ids instead of tables, so a plan, a task, a test or a review can name them, and agents, `smd query` and the validator can read them.

```markdown
:::constraint{#C1 scope=document} Included files stay inside the workspace
No reader follows a path outside the allowed roots.
:::

:::requirement{#R1 priority=P0 status=accepted owner=@api-team} Section reads keep applicable instructions
Detail and rationale.

:::acceptance{#AC1 test="test/sections.test.ts"}
Given a document with an agent block in section 2
When an agent reads only section 3.1
Then the view holds the agent block
:::
:::

:::assumption{#A1 owner=@maya review-by=2026-12-01} Most documents stay under 4,000 tokens
:::

:::evidence{#E1 supports=R1 method=test result=pass commit=1a2b3c4 date=2026-11-07 by=@ci}
The section-read tests pass.
:::
```

| Block | Attributes (default first) | Agent view | GitHub |
|---|---|---|---|
| `requirement` | `priority` P0–P4 or critical, high, medium, low · `status` proposed, accepted, implemented, verified, deprecated · `owner` · `depends-on` | `<requirement id="R1" priority="P0" status="accepted" owner="@api-team">` | `> [!IMPORTANT]` with `**Requirement R1** · P0 · accepted · @api-team` |
| `constraint` | `scope` section, document · `applies-to` · `level` must, should · `owner` · `depends-on` | `<constraint id="C1" scope="document" level="must">` | `> [!CAUTION]` for must, `> [!WARNING]` for should |
| `acceptance` | `verifies` (requirement ids) · `test` (a relative path) | `<acceptance id="AC1" verifies="R1" test="…">` | `> [!NOTE]` with `**Acceptance AC1** · verifies R1` |
| `assumption` | `status` unvalidated, validated, invalid · `owner` · `review-by` · `depends-on` | `<assumption id="A1" status="unvalidated" …>` | `> [!WARNING]`, or `> [!NOTE]` once validated |
| `evidence` | `supports` · `contradicts` · `method` · `result` pass, fail, inconclusive · `source` · `commit` · `date` · `by` · `rev` | `<evidence id="E1" supports="R1" method="test" result="pass" …>` | `> [!TIP]` for pass, `> [!CAUTION]` for fail, else `> [!NOTE]` |

- **Preview.** Each tag is a panel with its kind, its id, pills that say their value in words as well as in colour, and its facts. Ids in `verifies`, `applies-to`, `supports`, `contradicts` and `depends-on` link to their blocks. An unvalidated assumption past its `review-by` date says "overdue". The exports (HTML, PDF, Word, Confluence, Notion) show the same panels.
- **People set the states.** A requirement without `status` is `proposed`, and the agent view says so. Acceptance criteria say how to check a requirement. They don't prove that it passed, and no tool marks a requirement `verified` by itself. An acceptance block nested in a requirement verifies it.
- **Evidence** records a check for or against a block. `method=acceptance` with a person in `by` records that a person accepted the result. `rev` keeps the revision of each block it supports, as `R1@3f2a9c1b0d4e` ([revisions](spec.md#310-review-comments-and-suggestions)).
- **Constraints for agents.** A constraint with `scope=document`, or one above the first heading, binds the whole document. `applies-to` names the blocks or headings it binds. `smd query --constraints` adds the document-wide ones to a result, and `--follow` brings the `applies-to` constraints of each match ([below](#selecting-by-tree-and-graph-smd-query)). An accepted decision with `applies-to` binds what it names in the same way (since 4.1.0). `smd agent --section` and `smd read --section` show the constraints that apply from other sections under "Constraints that apply here" ("Constraints and decisions that apply here" when a linked decision is among them), and the blocks the selected content depends on under "Dependencies of the selected content", including one in another file (`depends-on=other.smd#R1`) that the host may read. A dependency that can't be shown makes the view say it is incomplete: one that is missing, outside what the host may read, or in an `{agent=skip}` section or `:::human` block of its file. `--max-tokens` keeps the sections those need.
- **Budgets.** `smd agent --max-tokens` keeps a section with an accepted, implemented or verified requirement, or an unvalidated assumption, longer. `--brief` condenses a deprecated requirement to one line, `[requirement R7 (deprecated): Title — omitted, see L12]`.
- **Catalog.** `smd index` counts the tags each document has under `counts.tags`, as `{"requirement": 3, "constraint": 1}`. Documents without tags have no `tags` key.
- **Editor.** The outline and workspace symbols list each tag as `R1 — Title` with its state. Typing an id attribute offers the document's ids (requirement ids for `verifies`), and hovering a tag shows its defaults. Go to definition, hover, find references and rename work on block ids as they do on headings ([§13](#13-vs-code-editing-assistance)), and hovering an id lists the evidence that supports or contradicts it. The snippets are `requirement` (also `req`), `constraint`, `acceptance` (also `given`), `assumption` and `evidence`.
- **Other documents.** An id attribute or `:ref` names a block of another document with its path, `verifies=spec.smd#R1` or `:ref[spec.smd#R1]`, so a test plan can verify the requirements of a separate spec. The path is relative to the document, to a `.smd` or `.md` file. `smd validate` checks it as it checks links: `link/missing-file` when the file does not exist, then `ref/unknown` (`figure/unknown-ref` for `:ref`) when no block there has the id, with a fix to the closest one, and `ref/ambiguous` when two do. The preview links it to that document as written, the agent view shows `spec.smd#R1` and `smd to-md` writes `[spec.smd#R1](spec.smd#R1)`. `smd trace` and `smd query --follow` follow it to the other document when it is among the files given.
- **Validation.** A requirement or acceptance block without an id warns, and the fix adds the next free id in the document's own pattern (`R4` after `R3`). The other checks are in [§15](#15-validation-and-quick-fixes).
- **Templates.** `spec` and `prd` write their requirements, acceptance criteria and constraints with these blocks ([§18](#18-templates)).
- `.smd` tools 4.0.0 and earlier show each tag as a plain box with its title and a `container/unknown` warning.

### Non-goals, examples, limitations and deprecated content

```markdown
:::non-goals
- No requirements-management tool.
- No test runner integration.
:::

:::example{kind=dont} Spell the id as an attribute
`:::requirement{id=R1}`
:::

:::limitation{#L1 status=open affects=R1 owner=@api-team} PDF export needs a local browser
Workaround: export HTML and print it.
:::

:::deprecated{since=2.0 use="`smd export`"} `smd convert`
Still works, and goes away in 3.0. Added :since[1.6].
:::
```

| Block | Attributes (default first) | Agent view | GitHub |
|---|---|---|---|
| `non-goals` | none | `<non-goals>`, in every view | `> [!IMPORTANT]` with `**Non-goals**` |
| `example` | `kind` do, dont (none means neutral) | `<example kind="dont">` | `> [!TIP]` for do, `> [!CAUTION]` for don't, else `> [!NOTE]` |
| `limitation` | `status` open, mitigated, resolved · `affects` · `owner` | `<limitation id="L1" status="open" affects="R1">` | `> [!WARNING]`, or `> [!NOTE]` once resolved |
| `deprecated` | `since` · `use` | `<deprecated since="2.0" use="…">` | `> [!WARNING]` with `**Deprecated** · since 2.0` |

- **Non-goals stay in view.** A section view that doesn't include the non-goals still shows them, under "Document-wide agent instructions", and `--max-tokens` never drops them. The `spec` and `prd` templates use the block instead of a bold **Non-goals** paragraph. Written as prose, it gets the hint `non-goals/list`.
- **Bad examples say so.** `kind=dont` shows a red "don't" pill in the preview and `kind="dont"` in the agent view, so an agent never copies it.
- **Limitations** are known issues and threats to validity, with the blocks they affect linked. One that is not resolved is kept longer by `--max-tokens`.
- **Deprecated content** names the version and the replacement. `smd query "deprecated[since=2.0]"` lists it.
- **`:since[1.6]`** shows a small "since 1.6" label, in spec v2 documents only.
- The outline notes `non-goals`, `limitation` and `deprecated`, and workspace symbols list them (not examples).

### Questions, superseded decisions and dependencies

```markdown
:::question{#Q1 status=open owner=@maya due=2026-12-01 between=C2,R2} Do C2 and R2 disagree?
:::

:::comment{for=Q1 kind=answer author=@sam date=2026-11-08}
No. C2 is a should, so R2's overflow line still applies.
:::

:::decision{#D1 status=superseded date=2026-10-01} Keep one cache for every reader
:::

:::decision{#D2 status=accepted date=2026-11-01 supersedes=D1 depends-on=R1} Give each reader its own cache
:::
```

- **Question lifecycle.** A question with `status`, `owner`, `due`, `between` or `reason` has a state. It is `open`, `answered`, `incorporated` (the answer is in the document now) or `withdrawn` (with a `reason`). It is answered only when an answer exists, which is a `:::comment{kind=answer for=Q1}` anywhere in the document or a `kind=answer` comment nested in the question. `smd review answer` writes one and sets the state ([§17](#review-comments-and-suggestions-smd-review)). Without an answer, a written `answered` still shows and reads as `open`, with a `question/unanswered` warning.
- The preview shows the state as a pill, with the owner and due date ("overdue" once it passes). `between=C2,R2` shows both blocks as conflicting links, and nothing picks a winner. The agent view writes `<question id="Q1" status="answered" …>` with the answer after it. A question without these attributes reads as before everywhere.
- `smd query "question[status=open]"` finds the open questions, those without a status included, and `smd query question` still finds every one. Once a document uses the lifecycle, `smd index` counts only its open questions in `counts.questions`.
- **Superseded decisions.** `supersedes=D1` names the decision D2 replaces. The preview and the agent view add "superseded by D2" to D1 (`superseded-by="D2"`), `smd decisions` adds `(superseded by D2)` to its line and to the ADR index, `--json` has `supersededBy: ["D2"]`, and `decision/supersedes` warns until D1 says `status=superseded`, with a fix that sets it.
- **Dependencies.** `depends-on=` on a requirement, constraint, decision, risk or assumption names what it needs, and `:depends[…]` does the same on a task ([§5](#5-tasks-with-owners-priorities-and-due-dates)). The preview links each id. `smd query --follow depends-on` includes those blocks in full. A chain that comes back to its start is `depends/cycle`, and an accepted decision that depends on a superseded one is `decision/depends-superseded`.

### Tracing requirements: `smd trace`

A checked task says someone did the work, an acceptance criterion says how to check it, and an evidence record says a check ran. `smd trace` keeps the three apart, so nobody mistakes one for another.

```bash
smd trace docs/spec.smd
smd trace docs/ --uncovered      # only requirements no acceptance criterion covers; exit code 1 when it lists any
smd trace docs/ --json
```

`--uncovered` works as a CI gate: it exits 1 when it lists a requirement and 0 when every requirement has an acceptance criterion, with `--json` too. A plain `smd trace` only reports and always exits 0.

```text
docs/spec.smd:14  R1  Section reads keep applicable instructions
  status      accepted
  coverage    1 acceptance criterion: AC1 (nested)
  claims      no tasks
  evidence    1 record: 1 passing, 0 failing, 0 inconclusive, 0 outdated · methods: test
  acceptance  accepted by @maya

docs/spec.smd:24  R2  Budgets report what does not fit
  status      proposed
  coverage    1 acceptance criterion: AC2 (verifies)
  claims      0 of 1 task checked (implementation claims, not verification)
  evidence    none: no verification record supports R2
  acceptance  none

Requirements: 2. Covered by acceptance criteria: 2 of 2. With current passing evidence: 1 of 2. Accepted by a person: 1 of 2. Checked tasks are implementation claims, not verification.
```

- **status** is what the requirement says, `proposed` when it says nothing. A requirement marked `verified` without current passing evidence is flagged here and warned by `requirement/verified`.
- **coverage** lists the acceptance criteria that verify it, nested in it or by `verifies=`.
- **claims** counts the tasks inside the requirement and the tasks that `:depends` on it, checked of total. They are claims, never evidence.
- **evidence** counts the verification records that support it, as passing, failing, inconclusive and outdated, with their methods. A record is outdated when the requirement changed after the revision its `rev` holds (`evidence/stale`). A record without `rev` counts as current.
- **acceptance** is a current `method=acceptance result=pass` record, with the person in its `by`.
- An acceptance criterion, task or evidence record in another of the files traced counts when it names the requirement with its path, as `verifies=spec.smd#R1`, and is listed with its file (`docs/test-plan.smd TC-01 (verifies)`; `file` in `--json`). An id without a path names a block of its own document, so the summary says so when several files are traced. The library has `traceRequirements`, `formatTrace`, `traceSummary` and `evidenceRecords`.
- `smd tasks` ends with one more line on stderr, `Checked boxes are implementation claims, not verification: smd trace shows the evidence.`, and its stdout is unchanged.

**Evidence in the agent view.** `smd agent <file> --evidence` (also `smd read`) shows, after each requirement and acceptance criterion in the view, the evidence that supports or contradicts it, in full and from any section.

```text
<requirement id="R1" priority="P0" status="accepted" owner="@api-team"> Section reads keep applicable instructions
…
</requirement>
[evidence for R1: E1 supports it · test · pass · by @ci · 2026-11-07 · L41]
<evidence id="E1" supports="R1" method="test" result="pass" commit="1a2b3c4" date="2026-11-07" by="@ci">
The section-read tests pass.
</evidence>

<requirement id="R2" priority="P1" status="proposed" depends-on="R1"> Budgets report what does not fit
</requirement>
[evidence: none for R2]
```

A record that sits inside the block says "shown above" instead of repeating it, and an outdated one is marked `OUTDATED`. Use it for review. Without `--evidence` the view is unchanged. A task view with `evidence: full` does the same ([Task views](#task-views)).

### Release history: `:::changelog`

```markdown
:::changelog Release history
## 1.2.0 — 2026-03-01
- Added CSV export
- Fixed the date picker in Safari

## [1.1.0] - 2026-01-15
### Added
- Dark theme
:::
```

- Each heading directly inside the block is a release: the version, a separator (` — `, ` – ` or ` - `) and the date as `YYYY-MM-DD`; `## Unreleased` (no date) is fine. Write releases **newest first**, as on GitHub and in Keep a Changelog (whose `## [1.1.0] - 2026-01-15` headings and `### Added` subsections work as they are).
- It renders as a timeline: one dot per release, the version, then the date as `<time datetime="2026-03-01">`, then its notes. The headings stay headings, with the same ids and outline entries as anywhere else (`#120-2026-03-01`), so links to them keep working.
- The validator warns about a date that isn't a real `YYYY-MM-DD` date (`changelog/date`, with a fix for `2026/3/1`), a version listed below an older one (`changelog/order`, versions compared as semantic versions, pre-releases before their release) and a version listed twice (`changelog/duplicate`).
- **Agent view:** `<changelog title="Release history">`, each release as `## 1.2.0 (2026-03-01)  [L2]` followed by its notes. **GitHub** (`smd export --to md`): a bold title, then the headings and lists as written. `smd query changelog` finds the blocks; snippet `changelog`.
- Older `.smd` tools (1.5 and earlier) show the headings and lists in a plain box, with a `container/unknown` warning.

### Risk register and risk matrix

Each risk is scored **impact × likelihood**, each level ranked `low` 1, `medium` 2, `high` 3, `critical` 4, so a score runs from 1 to 16. A missing or unknown level counts as `medium` (the spec's default impact) and is flagged, and a risk without `status` is `open`.

**`:::risk-matrix`** draws an impact × likelihood grid of the risks in the same document, cells coloured green → red by score and listing their risks (a risk with an `{#id}` links to its block). Closed risks are left out. In plain Markdown (`smd export --to md`) it becomes a table, and in the agent view a one-line pointer.

```markdown
:::risk-matrix Launch risks
:::
```

**`smd risks`** is the register across documents: one line per risk, highest score first (then impact, then path and line), followed by a matrix of counts. Closed risks are left out unless `--all`; `--status open,accepted` and `--owner @name` filter, `--json` gives the register for tools, and `--html` a standalone page (light/dark) with the colour-coded matrix linking to the register table (`-o risks.html` writes it to a file).

```bash
smd risks docs/
smd risks docs/ --status open --owner @payments
smd risks docs/ --html -o risks.html
```

```text
docs/checkout.smd:145  [6] high×medium  Apple Pay domain verification delays launch  @payments  open  — Risks  → Verification needs the production domain and a certificate from the PSP.
docs/plan.smd:40  [4] medium?×medium?  Nobody has scored this yet  open  — Launch  → Impact and likelihood are missing.

impact ↓ likelihood →       low    medium      high  critical
critical                      ·         ·         ·         ·
high                          ·         1         ·         ·
medium                        ·         1         ·         ·
low                           ·         ·         ·         ·
```

`--json` prints `{ risks: [{ path, line, title, id?, impact, likelihood, score, owner, status, section, summary, defaulted }], matrix: { impact, likelihood, counts }, documents, documentsWithRisks }`; `line` is zero-based and `defaulted` lists the levels that were not set. The summary is a `Mitigation:` line from the body when there is one, else the body's first sentence.

**`smd query`** selects blocks across documents by type and attributes, and prints each one in the agent view (`--titles` for one line per block, `--json` for tools):

```bash
smd query "decision[status=accepted]" docs/
smd query "risk[impact>=high][status!=closed]" docs/
smd query "api[method=POST|PUT], question" docs/
smd query "task[owner=@api-team][due<today][done=false]" docs/
```

```text
docs/checkout.smd:145-147  risk  Apple Pay domain verification delays launch  {impact=high likelihood=medium owner=@payments status=open}  — Risks
```

| Selector part | Meaning |
|---|---|
| `decision`, `risk`, `api`, `warning`, … | Any container type. `callout` is any callout, `task` a task item, `heading` a heading with its section, `*` (or nothing) any block. `a, b` lists alternatives. |
| `[key]` | The attribute is set (and not `false`) |
| `[key=a\|b]` `[key!=v]` | Equals one of the values / none of them. Case-insensitive; a leading `@` is ignored. |
| `[key*=v]` `[key^=v]` `[key$=v]` | Contains / starts with / ends with |
| `[key<v]` `<=` `>` `>=` | Numbers, dates (`YYYY-MM-DD` or `today`), priorities (`P0` < `P1` …, `critical` = `P0`, `high` = `P1`) and risk levels (`low` < `medium` < `high` < `critical`) |

Every block also has `title`, `section` (the heading it sits under) and `type`. Defaults count: a decision without `status` is `proposed` and a risk without `impact` is `medium`. Tasks have `done`, `overdue`, `owner`, `priority`, `due`, `id`, `depends` and `blocked`; headings have `level` and `id`; comments and suggestions have `stale`. A misspelled type or attribute is an error with a suggestion, and the exit code is 1 when nothing matches.

Selectors can also say where a block sits (`heading[title=Rollout] task`), and `--follow` reads what a match links to. See [Selecting by tree and graph](#selecting-by-tree-and-graph-smd-query).

**`smd decisions`** is the decision log across documents (an ADR index): every `:::decision`, newest date first and undated last, one line each with its location, date, status, title, owner and document › section:

```bash
smd decisions docs/                                   # everything
smd decisions docs/ --status accepted                 # binding decisions
smd decisions docs/ --status open --owner @maya       # still to decide (open = proposed)
smd decisions docs/ --md -o docs/decisions.smd        # an ADR index to commit
```

```text
docs/adr-0007-event-bus.smd:11  2026-09-18  [accepted]  Publish order events to AWS EventBridge  @platform  — ADR-0007: Use a managed event bus for order events
docs/checkout.smd:139  2026-09-11  [rejected]  Build our own wallet integration  @maya  — Checkout Redesign › Decisions
docs/adr-0007-event-bus.smd:44  2026-06-02  [superseded]  Add a retry queue in front of each HTTP consumer  @platform  — ADR-0007: Use a managed event bus for order events › Consequences
```

When a later decision of the same document names one in `supersedes=`, its line says so after the title, as in `[superseded]  One shared cache  (superseded by D5, D7)`. A decision of another listed document that names it as `old.smd#D1` is shown by its path from the superseded decision's document, as in `(superseded by adr/new.smd#D7)`. The ADR index adds the same note after the struck-out decision, and `--json` gives the ids as `supersededBy`, a field that is only there when a decision names this one.

- `--status` takes a comma-separated list (`accepted,proposed`) of `proposed`, `accepted`, `rejected`, `superseded`, `deprecated`, or `open` for `proposed`. A decision without a status is `proposed`. `--owner @name` keeps decisions whose `owner` includes that name.
- `--json` prints one object per decision: `title`, `status`, `date`, `owner`, `path`, `line` and `endLine` (zero-based), `section`, `anchor` (the decision's `{#id}`, else its section's heading id), `document` (the document's title) and `adr`. `adr` is `true` for a document's own decision, as in an ADR: its first decision, when the document is tagged `adr` or the decision comes before any `##` section.
- `--md` prints an ADR index: front matter and a table of date, status badge, decision, owner and document, with each decision linked to its section (an ADR's own decision to its document) and rejected, superseded and deprecated ones struck through. Links are relative to the `-o` file (to the working directory without `-o`), so the index passes `smd validate` and `smd fmt --check`; `--title` sets its title. Regenerate it instead of editing it.

**`smd report`** drafts a status report (the `status-report` template) from how tasks and decisions changed since a Git commit, branch or tag, or a date:

```bash
smd report docs/ --since 2026-09-01 -o docs/status-2026-09-30.smd     # since the last commit before Sep 1
smd report docs/ --since v1.3.0 --title "Checkout squad"             # since a tag, to stdout
```

```text
[smd] Status report since 2026-09-01 (c1802c4) from 4 file(s): 5 done, 3 new, 1 removed; 9 open, 1 overdue, 2 due soon; 2 decision change(s), 1 high-impact risk(s).
```

- The draft has a **Summary** (status, progress and counts, with a line for you to replace; the front matter `summary` too), **Done since** (tasks that went from `[ ]` to `[x]`, and new tasks already done), **New since**, **Removed since** (only when tasks disappeared), **Open tasks** split into *Overdue*, *Due in the next 7 days* and *Other open tasks* (by priority), **Risks and blockers** (open risks with impact high or critical), **Decisions since** (new decisions, and ones whose status changed), **Decisions needed** (proposed decisions) and **Sources**. Each item links to its section (`docs/plan.smd#rollout`), relative to the `-o` file.
- `--since` takes a Git revision, or a date `YYYY-MM-DD` that means the last commit before that day (`git rev-list -1 --before=<date> HEAD`); the earlier version of each file is read with `git show`, and documents deleted since count too. Before the first commit, every task is new.
- Tasks have no ids, so a task is the same task when its document and text match (ignoring case and spacing); its owner, priority and due date may change. A reworded task shows up as removed and added. Decisions are matched by document and title the same way.
- Without Git history (outside a repository), `--since` a date reports the current state only and the draft says so; `--since` a revision is an error.
- Items are plain list entries, not tasks, decisions or risks of their own, so the report doesn't add to `smd tasks` or `smd decisions`, and it passes `smd validate --strict` and `smd fmt --check`. `-o` never overwrites a file: the draft is for you to edit. `--today` sets the date for overdue and due-soon tasks and the title.

### Selecting by tree and graph: `smd query`

Selectors combine as in CSS, so a query can say where a block sits in the document.

| Selector | Matches |
|---|---|
| `heading[title=Rollout] task` | tasks anywhere under the Rollout heading, nested containers included |
| `heading[level=2] > decision` | decisions directly in a level-2 section, not inside another container |
| `requirement > acceptance` | acceptance blocks nested directly in a requirement |
| `risk:not([status=closed])` | risks that aren't closed. `:not(…)` takes lists and combinators too |
| `decision risk` | risks inside a decision |

The lifecycle states are attributes like any other. `question[status=open]` also finds the questions with no status, `suggestion[status=rejected]` the rejected suggestions, `comment[kind=answer]` the answers, `task[done=false]` the open tasks and `task[blocked=true]` the blocked ones. An id attribute matches when any id it lists does, so `acceptance[verifies=R1]` finds `verifies=R1,R2`, and an acceptance block nested in R1 too.

Selectors that worked before match the same blocks in the same order, and print the same output. Each match in the library also records its `ancestors`, the headings and containers that hold it, outermost first. `smd query --json` keeps its released array, without them.

**Rules that bind the whole document.** A query that picks one block can miss the rules around it. When a document has `:::agent` blocks or document-wide constraints that the matches don't show, `smd query` ends that document's part with one line.

```text
[smd] docs/spec.smd: 1 agent block and 2 document-wide constraints not included. Add --constraints to include them.
```

The line is on stdout, or on stderr with `--json`, so the JSON keeps its shape. `--constraints` adds those blocks after the document's matches, under "Agent blocks and document-wide constraints of docs/spec.smd, which apply to every match in it". Sections marked `{agent=skip}` and `:::human` blocks stay out.

**Following references.** `--follow` reads what each match links to, and what links to it.

```bash
smd query "requirement[id=R2]" docs/spec.smd --follow "*" --direction both
```

```text
docs/spec.smd:24-25  — Requirements
<requirement id="R2" priority="P1" status="proposed" depends-on="R1"> Budgets report what does not fit
</requirement>
  <- verifies    acceptance  AC2  [L27]  §Requirements  ≈38 tokens
  <- between     question  Do C2 and R2 disagree?  [L63]  §Questions  ≈24 tokens
  <- depends-on  task  Build the overflow line  [L73]  §Tasks  ≈13 tokens
Dependencies (mandatory edges, included in full):
docs/spec.smd:14-22  — Requirements  (depends-on from L24)
<requirement id="R1" priority="P0" status="accepted" owner="@api-team"> Section reads keep applicable instructions
…
docs/spec.smd:33-34  — Requirements  (applies-to from L33)
<constraint id="C2" applies-to="R2" level="should"> Keep views under 2,000 tokens
</constraint>
```

- **Edges.** `--follow` takes edge types, kinds or `*`, separated by commas. The navigation edges are `link`, `ref` and `related`. The mandatory ones are `include`, `applies-to` and `depends-on`. The evidence edges are `verifies`, `supports` and `contradicts`, the lifecycle ones `supersedes` and `between`, and the review edge is `for`. A task's `:depends[…]` is a `depends-on` edge. Edges are worked out from the source on every call and never stored.
- **Direction and depth.** `--direction out` (the default) follows what the match names, `in` what names the match, and `both` both. `--depth 1` to `3` sets how many hops pointers go.
- **Pointers.** Each neighbor is one line with `->` (out) or `<-` (in), the edge type, the block's type and title, its line, its section and the tokens it would cost to read. A deeper neighbor is indented under the one it was reached from. A block the result already shows says "(shown in this result)", and a target that can't be read says `missing`, `ambiguous` or `denied`.
- **Mandatory edges** are followed to their closure, whatever the direction. What a match `depends-on` or `include`s, and the constraints that `applies-to` it, come in full under "Dependencies (mandatory edges, included in full)", then what those need, up to 5 hops and 50 blocks. A dependency that is missing, ambiguous, outside the paths given, in a cycle, or past those limits gets an "Unsatisfied dependency" line, and the match ends with "the result is incomplete". The summary on stderr then says "Incomplete".
- **Other files** are read only inside the files and folders given on the command line. A link to a file outside them is `denied`, and its content, or even whether it exists, stays unknown.
- **JSON.** With `--follow` or `--constraints`, `--json` prints an object instead of the array. It has `matches` (each with `ancestors`, and with `--follow` its `neighbors`, `dependencies`, `unsatisfied` and `cut`), `constraints`, `edges`, `complete` and `tokens` (`shown`, `pointers`, `dependencies`).
- **Library.** The npm package exports `queryDocuments`, `DocumentGraph`, `mandatoryClosure`, `followEdges`, `edgeTypes`, `dependencyProblems`, `formatQueryResult` and `queryResultJson`.

#### With the read contract

`--constraints` and `--follow` add parts of what a match needs, but an agent that acts on a match needs all of it. `--contract` gives each document's matches the safeguards a section read carries, worked out by the same rules.

```bash
smd query "requirement[id=R1]" docs/runbook.smd --contract
```

- **What it prints.** For each document with matches, an agent view of the matched blocks under their headings, with the header line `(excerpt — query: requirement[id=R1]; 1 block)`. Above them come the document's `:::agent` blocks and non-goals, then "Constraints that apply here", then "Dependencies of the selected content" and anything not satisfied, then the dangers. A section read of the match's section carries the same constraints, dependencies and dangers.
- **Which constraints apply.** A document-scoped one, or one above the first heading. A `scope=section` one whose section holds a match, or holds a section that holds one. One whose `applies-to` names a match, a dependency or a heading above either. The `scope=section` ones of the section a dependency sits in. One whose `applies-to` names nothing the reader can find applies to every result and makes it incomplete. Sections marked `{agent=skip}` and `:::human` blocks stay out, as in every view.
- **Dependencies** are the `depends-on` and `:depends` closure of the matches and of the constraints that apply, up to 5 hops and 50 blocks, read from other files as `smd agent` reads them. What can't be carried is listed under "Not satisfied" with its kind (`missing`, `ambiguous`, `hidden`, `denied`, `cycle`, `depth`, `limit`, `include` or `unresolved-target`), and stderr warns that the view is incomplete.
- **Several documents.** One document's view is printed as it is. With matches in several, each view follows a `==> docs/a.smd <==` line.
- **JSON.** `--json` prints `documents` (each with `file`, `matches` with one-based lines, `text` and `mandatory`: `constraints`, `dependencies`, `unsatisfied`, `complete` and `completeness`), then `complete` and `completeness` over all of them. `completeness` has `coverage`, `resolution` and `budget`.
- **Provenance.** `--provenance <file.json>` writes the manifest of each view (`smd-projection/1`, as `smd agent --provenance`), as a JSON array in document order. Each manifest's `query` has the selector and the matched blocks, and its output lines count from its own view's first line.
- **Not with** `--follow` or `--titles` (exit code 2). `--constraints` adds nothing to it. Without `--contract` the output is what it always was.
- **MCP and library.** The MCP `query` tool takes `contract: true` and returns the same views and summary. The npm package exports `queryView(text, selector, options)`, which returns the view of one document's matches, with `matches`, `mandatory` and, with `provenance`, the manifest, or null when nothing matches.

#### Following references from a read

`smd read` takes the same `--follow`, `--direction` and `--depth`. It follows the edges of the content it shows, the selected sections or the whole document, and prints what it found after the view.

```bash
smd read docs/spec.smd --section "Requirements" --follow "*" --direction both
```

```text
…the view of the Requirements section…

Edges followed from this content (*; both; depth 1):
  -> link        heading  Design  [L40]  ≈84 tokens
  <- link        heading  Rollout  docs/rollout.smd [L5]  ≈60 tokens
Dependencies along these edges (included in full):
docs/terms.smd  (include from L31)
A term means one thing.
[smd] sections · agent view ≈620 tokens · file ≈1840 tokens
[smd] followed: 2 neighbor(s) as pointers (≈144 tokens not read). 1 dependency included (≈6 tokens). ≈52 tokens added after the view.
```

- **Nothing twice.** Edges between parts of the content read are not neighbors. What the view already shows is not repeated: the selected sections, `:::agent` and `:::danger` blocks, "Constraints that apply here", "Dependencies of the selected content" and includes shown in place. A dependency the view already lists under "Not satisfied" is not listed again.
- **Hidden stays hidden.** Edges written in `{agent=skip}` sections the read doesn't select, or in `:::human` blocks, are not followed, and a dependency inside them is not shown. The same goes for the `{agent=skip}` sections and `:::human` blocks of other files.
- **Incomplete.** A mandatory dependency that is missing, ambiguous, denied, in a cycle or past the limits gets an "Unsatisfied dependency" line, and the part ends with `[incomplete: N mandatory dependencies are not satisfied along the followed edges]`. stderr says so too. `complete` in the provenance is false when the view itself lists a dependency under "Not satisfied", even though that one isn't listed again.
- **One reader.** The view reads the files its dependencies name with the same reader as the followed edges, so a dependency in another file is either shown in the view or listed as not satisfied, never both.
- **Budget.** The followed text counts toward `--max-tokens`: a document whose view fits but whose view and followed edges don't comes back as the outline, and an outline follows nothing. The stderr summary gives the pointers, the dependencies and the tokens added.
- **Other files** are read only inside the document's folder. With `--direction in` or `both`, the `.smd` files in that folder are searched for edges that point at the content too.
- **Provenance.** `--provenance` adds a `follow` object to the manifest (the edge types, direction and depth, each pointer, dependency and unsatisfied edge with one-based lines, and the hashes of the files the dependencies came from), maps the added lines in `sourceMap`, and lists unsatisfied edges as `dependency` omissions.
- **Not with** `--outline` or `--view` (exit code 2). Unknown edge types and bad `--direction` or `--depth` values exit with 2 and the same messages as `smd query`. Without `--follow`, `smd read` prints the view alone, and the MCP `read` tool has no follow option.
- **Library.** `readSmd(source, { file, sections, follow, direction, depth, readDocument, documents })` is the same read, with `READ_BUDGET` and `READ_MODES`. `readDocument` reads another file by path (other files are denied without it), `documents` adds documents whose edges point in, and `result.follow` holds the neighbors, dependencies, unsatisfied edges and token counts.

## 7. Developer blocks: APIs, code, embeds

![API endpoint, embedded source with highlighted lines, sequence diagram](../images/03-developers.png)

````markdown
:::api{method=POST path="/v1/orders" auth="bearer token"} Create an order
| Field | Type | Required |
| --- | --- | --- |
| `items` | LineItem[] | yes |

**Responses:** `201` created · `409` idempotency key reused
:::

```ts title="src/retry.ts" {2,4-5}
…code…
```

```ts file="../src/pricing.ts" lines="7-13"
```
````

| Feature | Details |
|---|---|
| `:::api` | Method badge (GET blue, POST green, PUT/PATCH amber, DELETE red…), path, auth. `method` and `path` are required. Agent view: `API POST /v1/orders — Create an order (auth: bearer token)`. |
| `title="…"` | File-name header on a code block |
| `{2,4-5}` | Highlighted lines (with `lines=`, the numbers refer to lines of the embedded file) |
| `file="…" lines="a-b"` | Embeds real source, so docs never drift from code. The preview refreshes on save, and the validator reports missing files or out-of-range lines. For safety, only files inside the workspace or the document's folder can be embedded. Agent view: `[code: path lines a-b — read that file]` (inline it with `--embed`). |
| Highlighting | 35+ languages (highlight.js), with a copy button on hover |

### Include another document: `:::include`

Write shared text once (terms, a glossary, a setup section) and include it wherever it is needed:

```markdown
## Pricing

:::include{file="shared/terms.smd" section="Pricing" level=3}
See [Pricing](shared/terms.smd#pricing) in the shared terms.
:::
```

| Attribute | Meaning |
|---|---|
| `file` | The document to include, relative to this one. Its body is included, without the front matter. |
| `section` | Only this section (with its subsections): a heading's id or its whole text, in any case. With `smd: 2` nothing else matches; `smd: 1` documents also match a part of a heading's text, like `smd agent --section`. |
| `level` | The level its top heading becomes, here `###` under `## Pricing`; the other headings move with it. |

- **The body is the fallback.** It shows only where the file can't be included (and in tools before 1.6, which render the block as a plain box), so a link to the file is a good body.
- **Same rendering.** Included text is parsed like the rest of the document: every block and nested includes work, and links, images and code embeds in it still point where they did from their own folder. A subtle rule in the margin shows its extent on hover.
- **Ids stay stable.** The document's own heading ids never change; included headings are numbered where they would clash (`#pricing-1`), and the document may link to them.
- **Safe.** Files are read with the same sandbox as code embeds (the workspace, the document's folder, its Git repository; the MCP server's root). Cycles (`a → b → a`) stop with a note, includes nest at most 8 deep, and a document includes at most 200 times and 2,000,000 characters.
- **Everywhere it reads.** The preview (it refreshes when the included file is saved), `smd export` (`html`, `pdf`, `docx`, `confluence` and `notion`), `smd build` and the markdown-it, remark and rehype plugins (given a `readFile`) include. The agent view shows the text in `<included file="shared/terms.smd" section="Pricing">…</included>` (`smd agent --no-includes` shows a one-line pointer instead). Sections the included file marks `{agent=skip}` stay out, and its `:::agent` blocks apply to the whole document: a section view of another section lists them under "Document-wide agent instructions", and `smd export --to md` inlines it, since GitHub can't include. A host that does not trust included files can turn their instructions off with `--included-instructions off` on `smd agent`, `smd read`, `smd query --contract` and `smd mcp` (since 4.1.0): each such `:::agent` block becomes one line, `[agent instructions in shared.smd L4 not shown: …]`, and the manifest lists it as an `included-instructions` omission. Body text that starts like a wrapper the view writes, `<included …>` or `<agent-instructions>`, is shown with `&lt;`, so it cannot pass for carried instructions. `smd outline`, `query`, `tasks`, `decisions`, `risks`, `index` and `diff` work per file.
- **Editor help.** Completion of paths in `file="…"`, go to definition on the path, hover preview of the included document, the `transclude` snippet, and warnings for a missing file or section, a file outside the workspace, cycles and limits (`include/*`).

## 8. Layout: tabs, columns, cards, boxes, steps

![Cards in columns, tabs, flowchart and agent block in dark mode](../images/04-dark-layout.png)

```markdown
::::columns
:::column{width=60%}
:::card{accent=teal} Frontend
- React 19
:::
:::
:::column
Right side
:::
::::

::::tabs
:::tab npm
npm install
:::
:::tab pnpm
pnpm install
:::
::::

:::steps
1. Install
2. Configure
:::

:::box{bg=indigo align=center}
Any styled block.
:::
```

Nesting works at any depth. Write each closing fence with as many colons as its opener, as `smd fmt` does: in an `smd: 2` document a closing fence closes the innermost block opened with that many colons (and any block left open inside it), so a missing `:::` inside `::::tabs` no longer swallows the rest of the document; a fence whose count no open block has closes the innermost one (`container/colons`). In spec v1 any closing fence closes the innermost block, so the extra colons on outer blocks are only for readability. A `:::` inside a code block or `$$` display math never closes a block. Columns stack on narrow screens. **Agent view:** layout wrappers disappear and tab labels become `Tab "npm":`.

**Unknown containers** (a misspelt name, or a container from a newer version) render as a box with their content and keep their title: `:::frobnicate Release notes` shows **Release notes** as a card-style title in the box, a `Release notes:` line in the agent view and a `**Release notes**` paragraph in `smd export --to md`, and the validator warns `container/unknown` with the closest known name. Before 1.10 the title was dropped. A `:::box` takes no title, as before.

## 9. Diagrams and math

````markdown
```mermaid
sequenceDiagram
    Client->>API: POST /v1/orders
    API-->>Client: 201
```

Inline $E = mc^2$ and display:

$$
\int_0^1 x^2\,dx = \frac{1}{3}
$$
````

- **Mermaid:** every type is supported, colored from the document palette, and follows light/dark mode. The validator catches unknown diagram types (`flowchat` → `flowchart`).
- **Math:** KaTeX, inline and display, with syntax errors reported. `$5 and $10` stays plain text. Put a display block's `$$` delimiters on lines of their own (or `$$ x $$` on one line): in an `smd: 2` document only such lines open and close it, so `$$5 per seat` is text. Display math is opaque, like code: a `:::` line inside it never closes the container around it.
- **Agent view:** diagrams are kept (they're compact); `--brief` turns them into `[diagram: sequenceDiagram, 4 lines — see L10-L15]` (or `[flow "…": N nodes (depth D), M edges, K boundaries — see La-Lb]` for ```` ```flow ````). Code (fenced and indented) and math (`$…$` and `$$` blocks) stay exactly as written in the agent view and `smd export --to md`: no directive, styled span or `{{variable}}` inside them is converted.

### Semantic Data-Flow & Enterprise Architecture diagrams (`flow`)

````markdown
```flow title="Order Ingestion & Lakehouse"
lens zone
zoom 1
boundary dmz "Edge DMZ" {lens=zone trust=dmz color=amber}
boundary vpc "Data VPC" {lens=zone trust=restricted decision=#D1 color=blue}
gw "API Gateway" {kind=gateway tech="Envoy" stage=ingest zone=dmz owner=@edge}
bus "Event Bus" {kind=bus tech="Kafka" stage=ingest zone=vpc owner=@stream retention="7d"}
bus.orders "orders.v2" {kind=topic partitions=12 schema=#OrderEvent}
etl "Stream Masker" {kind=compute tech="Flink" stage=process zone=vpc owner=@data}
lake "Lakehouse" {kind=lakehouse tech="Iceberg" stage=serve zone=vpc owner=@bi retention="7y"}
gw -> bus.orders "Avro + mTLS" {mode=async data=pii auth=mtls schema=#OrderEvent compat=backward}
bus.orders -> etl "Stream" {mode=stream data=pii}
etl -> lake "Parquet" {mode=stream data=masked transforms=mask-pii}
```
````

- **Multi-layer zoom (`L1 → LN`) & 58 vendor-neutral icons:** write hierarchy flat via dots (`bus.orders`) with edges declared once; zoomed-out views automatically roll leaf edges up to visible containers badged with **`⊕ N`**, and clicking `⊕ N` zooms inside with dashed `◀`/`▶` external context stubs, breadcrumbs/`Escape`, `drill=other.smd#id` cross-file drill-down, and `+`/`−`/drag optical pan-zoom. Cloud/product names on `kind=` (`kind=s3`) warn `flow/vendor-kind` and auto-fix via `smd validate --fix` to `kind=object-store tech="S3"`.
- **Enterprise Architecture lenses, governance & GitHub fallback:** switch orthogonal **Boundaries** (`zone`, `owner`, `domain`, `region`, `stage`, `lifecycle`), trace component lineage, click arrows to open the **Edge Contract Inspector**, simulate outages (**Simulate Outage**), audit **Compliance & PII** masking/residency, step **Lifecycle Timelines** (`As-Is` → `Target`), toggle **FinOps / `p99` / Saturation Heatmaps**, query `smd query "flow[kind=bus]"`, and export natively rendered GitHub ```` ```mermaid ```` diagrams via `smd export --to md`.

### Figures and numbered references

````markdown
Orders move through the states in :ref[fig-states]; the limits are in :ref[tbl-limits].

:::figure{#fig-states} Order states
```mermaid
stateDiagram-v2
  [*] --> Pending --> Paid
```
:::

:::figure{#tbl-limits kind=table} Rate limits per plan
| Plan | Requests per minute |
| ---- | ------------------- |
| Free | 60                  |
:::
````

- **`:::figure`** puts a caption under an image, diagram, table or code block, numbered in document order: *Figure 1: Order states*. `kind=table` counts *Table 1, 2…* separately (its caption sits above the table) and `kind=listing` *Listing 1, 2…* for code.
- **`:ref[id]`** shows the figure's number as a link (*Figure 1*), before or after the figure and in titles. Numbers are computed, so they stay right when figures move. Since 3.1 it also names any other block with that `{#id}`, a heading, task or container: it shows the id as written (*R1*), linked, with the block's title as its tooltip.
- The validator warns about a `:ref` to an id no block has (`figure/unknown-ref`, with a fix for a near miss), about a `:ref` to an id two blocks give (`ref/ambiguous`) about two figures with one id (`figure/duplicate-id`) and reports an unknown `kind` as an error (`attrs/value`, with a fix; the warning `figure/kind` before 2.0).
- **Agent view:** `<figure id="fig-states"> Figure 1: Order states` … `</figure>`, and references read `Figure 1 (fig-states)`, so an agent can find the figure by id. **GitHub** (`smd export --to md`): an `<a id>` anchor, the content and a `**Figure 1:** Order states` line; references become `[Figure 1](#fig-states)` links.
- Older `.smd` tools (1.5 and earlier) show a figure's content in a plain box without the caption, with a `container/unknown` warning, and `:ref[…]` as written.

### Glossary and abbreviations

```markdown
Every API call counts against the SLO. When the error budget is spent, deploys stop.

:::glossary Glossary
- **API**: Application Programming Interface
- **SLO**: Service level objective: the target share of good requests
- **Error budget**: How much unreliability the SLO allows in a period
:::
```

- **`:::glossary`** renders its `- **Term**: definition` list as a definition list, each term with its own anchor (`#term-api`, `#term-error-budget`).
- **Hover definitions:** the first use of each term in every section (between two headings) gets a dotted underline, shows its definition on hover and links to it, so keyboard and screen-reader users reach it too. Abbreviations are `<abbr title="…">`. Later uses in the same section stay plain, so paragraphs don't fill with underlines.
- **Matching:** whole words only. An abbreviation (capitals, no lower-case letters: `API`, `SLO`, `P99`) matches exactly as written; other terms also match with a small or capital first letter (`Error budget`, `error budget`). Headings (their ids never change), code, math, links, URLs and attribute values are left alone, and so are `API-first` and `API.md`. Straight and typographic quotes and dashes are the same for matching, so `Builder's rule` is found whether the text shows `Builder's` or `Builder’s`, with typography on or off.
- The validator warns about list items in a glossary that aren't `**Term**: definition` (`glossary/entry`: that list then renders as a plain list) about terms defined twice (`glossary/duplicate`) and about a term whose id `term-…` a heading or another element also has (`glossary/duplicate-id`), and notes terms never used (`glossary/unused`, info).
- **Agent view:** `<glossary title="Glossary">` with the entries as written, once; uses in the text are not expanded, so they cost no extra tokens. **GitHub** (`smd export --to md`): a bold title and the list as it is.
- **Includes and footnotes:** included text counts as part of the document both ways: `:::include` a shared glossary to use its terms, and the document's terms are marked in included text too. Footnotes are never marked.
- **Editor:** hover a term anywhere in the text, or in its entry, to see its definition (VS Code and the language server; the document's own glossaries); the `glossary` snippet starts a block.
- Older `.smd` tools (1.5 and earlier) show the list in a plain box with a `container/unknown` warning, and the terms as plain text.

### Quotes with attribution

```markdown
:::quote{author="Ada Lovelace" source="Notes on the Analytical Engine" cite="https://example.com/notes"}
The Analytical Engine weaves algebraic patterns just as the Jacquard loom weaves flowers and leaves.
:::
```

- Renders as `<figure class="smd-quote">` with the body in a `<blockquote cite="…">` and the attribution below: "— Ada Lovelace, *Notes on the Analytical Engine*" (`<figcaption>— Author, <cite>Source</cite></figcaption>`). The source links to `cite` when both are given. A quote is never numbered as a figure, so `:ref[…]` and figure numbers ignore it.
- `cite` must be an `http(s)` or relative URL; anything else (`javascript:`, `data:`, `mailto:`) is left out and reported (`quote/cite`). The validator also warns about a quote with no text (`quote/empty`) or no `author` (`quote/author`).
- **Agent view:** `<quote author="Ada Lovelace" source="…" cite="…">` … `</quote>`. **GitHub** (`smd export --to md`): a blockquote ending with a `— Ada Lovelace, *[Source](../url)*` line. `smd query 'quote[author*=lovelace]'` finds quotes; snippet `quote`.
- Older `.smd` tools (1.5 and earlier) show the text in a plain box without the attribution, with a `container/unknown` warning.

## 10. Audience: agent, human, agent=skip

```markdown
## Background {agent=skip}
History and research. People see a "humans only" tag; agents skip the section.

:::human Thanks
People-only content anywhere in the document.
:::

:::agent Engineering constraints
- All prices are integer cents.
- If the open question is unresolved, show wallet buttons after the email field.
:::
```

| Construct | Preview | Agent view |
|---|---|---|
| `:::agent` | Collapsed "For agents" panel (configurable) | `<agent-instructions>`, included even when only one section is requested, unless it sits in an `{agent=skip}` section or a `:::human` block |
| `:::human` | "For humans" panel | omitted, always (`--include-human` is ignored since 6.0.0) |
| `## … {agent=skip}` | "humans only" tag on the heading | whole section omitted, subsections included, whatever section, query or dependency asks for it |

Audience marks come before everything else. Naming a skipped section (or a subsection of it) does not show it, a query never matches a block inside it or inside `:::human`, a task view cannot pin its lines, and a dependency walk never includes it. The view records the exclusion as an omission, also for a section the caller named, and offers no command to recover it. A visible requirement that depends on a hidden block reports the dependency as `hidden` and the read as incomplete. Since 6.0.0 a constraint whose `applies-to` names the hidden block is not carried, `--follow` lists no pointer into hidden content, a read of a skipped section says `(excerpt — no section shown)` instead of naming it, `smd updates` reports no change made there, and nothing lifts the marks: `--include-human` is deprecated and ignored. Naming a skipped section alone adds no unsatisfied dependency. This is a retrieval policy, not access control or a confidentiality boundary.

An `:::agent` block inside a section marked `{agent=skip}` is omitted with the section, so agents never receive it; the validator warns about it (`container/agent-in-skip`). Keep what agents need outside the hidden region, and the background inside it.

## 11. Headings, links and anchors

- `## Title {#custom-id}` sets a stable anchor, and `{.lead}` adds a class (`{.page-break}` starts a new page when printed: [section 16](#pdf-and-printing)).
- Headings get automatic ids, so `[see API](#api)` works. Broken anchors and missing relative files are reported. How ids are made is in [reference/spec.md §4.2.3](spec.md#423-heading-ids).
- **GitHub ids** work too. GitHub keeps `_` and doesn't collapse hyphens, so `## max_tokens` is `#maxtokens` here and `#max_tokens` on GitHub. A link by the GitHub id is accepted, with an info note and a quick fix to `#maxtokens` (it doesn't work in the preview), and go to definition, hover, find references and rename follow it. `smd export --to md` writes `<a id="maxtokens"></a>` before such headings, so links by either id work on GitHub; `smd from-md` drops those lines again.
- The outline view and folding follow headings and blocks.

---

## 12. VS Code: preview

| Feature | How |
|---|---|
| Open preview | `Ctrl+K V` (side) · `Ctrl+Shift+V` (current tab) · preview icon in the title bar |
| Live update | Updates as you type; embedded source files refresh on save. Updates keep your place: the same content stays at the top even when you add lines above it, unchanged Mermaid diagrams aren't redrawn, and the selected tab and opened/closed collapsibles stay as you left them, also after the preview tab was hidden. |
| Scroll sync | The preview follows the editor. **Double-click** in the preview to jump to that line. |
| Task toggling | Click a checkbox in the preview to update the source |
| Theme | Follows VS Code light/dark/high contrast. Override with `smd.preview.theme` or front matter `theme:`. |
| Security | A strict Content Security Policy: scripts in documents never run |
| Links | `http`, `https` and `mailto` links open in your browser or mail app. A relative or `file:` link opens in an editor when the file, with symbolic links resolved, is inside a workspace folder (or beside a document that is in none). Any other link, such as `command:` or `vscode:`, is not opened, and a message shows it. The Block Editor follows the same rules |

**`.md` files in VS Code's built-in preview.** A `.md` file that opts in with an `smd` front matter key (`smd: 1` or `smd: 2`) renders its `.smd` syntax in VS Code's own Markdown preview too (`Ctrl+Shift+V` on a `.md` file): containers, inline directives, attribute lists, `==marks==`, Mermaid diagrams (drawn in the preview's theme), and code titles, line highlights and `file="…"` embeds. Plain Markdown looks as before, and code blocks without `.smd` attributes keep VS Code's highlighting. Compared with the `.smd` preview:

- math is VS Code's own while `markdown.math.enabled` is on (the default); with it off, the `.smd` math rules apply
- task lists, the front matter header and the table of contents are left to VS Code, and tabs show one after another
- `smd.markdownPreview.enabled` says which `.md` files get it: `opt-in` (the default since 2.0: only files with an `smd` key), `always` (every `.md` file, as in 1.x; `true` still means this) or `never` (`false`); settings apply after **Developer: Reload Window**

## 13. VS Code: editing assistance

| Feature | How |
|---|---|
| Syntax highlighting | Blocks, attributes, directives, math and front matter |
| Completions | After `:::` (blocks, with snippets for tabs/columns), `:` (directives), `{` (attributes), `=` (allowed values: colors, statuses, HTTP methods…), front matter keys and values, Mermaid types, front matter names with their values after `{{`. In links (`](…`, `[label]: …`), `related:` entries, `file="…"` embeds and `:::include{file="…"}`: relative files and folders, then after `#` the headings and ids of this or the linked document |
| Hover | Documentation for blocks and directives; the definition of a glossary term; the value of a `{{variable}}`; on an id in `verifies=R1`, `:ref[R1]` or `:depends[R1]`, the block it names (kind, attributes, title and the first lines of its body), here or in another document, then the evidence in that document that supports or contradicts it (up to five records, each with its method, result, author and date, and `OUTDATED` when the block changed after the record was made) |
| Color picker | Swatches next to `color=`, `bg=`, `border=`, `accent:` |
| Outline & folding | Headings in the Outline view; fold blocks, code and front matter |
| Go to definition | `F12` or `Ctrl+Click` on `#anchor`, `other.smd#anchor`, a relative file, a `related:` entry or a `[text][label]` reference jumps to the heading, `{#id}` block, file or definition. On an id in an id attribute (`verifies=R1,R2`, `depends-on=`, `applies-to=`, `supports=`, `supersedes=`, `for=`…), in `:ref[R1]` or in a task's `:depends[R1]`, it jumps to the block with that id, in another document for `spec.smd#R1`. An id two blocks give lists both |
| Format Document | `Shift+Alt+F` or format on save applies the `smd fmt` rules: container fence colons by nesting level, canonical attribute lists, aligned tables, blank lines around blocks. Layout only; the rendered document never changes |
| Find references | `Shift+F12` on a heading, or on the `#anchor` of a link, lists the heading and every link, id attribute and `:ref` that names it in the workspace's `.smd` and `.md` files. On a block id, in its `{#R1}` or anywhere it is named, it lists the `{#R1}` and every id attribute, `:ref`, `:depends` and link that names it, in this document and as `spec.smd#R1` in others |
| Rename heading | `F2` on a heading renames it and updates every `#anchor` and `other.smd#anchor` link to it across the workspace, including the numbered anchors of later headings with the same text, and every id attribute and `:ref` that names its id. Headings with an explicit `{#id}` keep their anchor, so links are left alone. Links by the heading's GitHub id (`#max_tokens`) follow it too |
| Rename block id | `F2` on a block id, in its `{#R1}` or anywhere it is named, renames it and updates every id attribute (`verifies=R1,R2` becomes `verifies=R7,R2`), `:ref[R1]`, `:depends[R1]`, `#R1` link and `spec.smd#R1` across the workspace. Nothing else in the files changes, and line endings stay. The rename is refused, with the reason, for a name that can't be an id (letters, digits, `-` and `_`), an id the document already has, and a heading's id from its text (rename the heading). When two blocks give the id, only the `{#R1}` under the cursor is renamed, which tells them apart |
| Refactorings | `Ctrl+.` with a selection wraps it in `:::note`, `:::tip`, `:::warning`, `:::danger`, `:::card`, `:::details`, `:::agent` or `:::human` (a selection that splits a code block or container isn't offered). On a callout's opening line: convert it to another callout type. In a blockquote that starts with `[!NOTE]`-style alerts or a bold label (`**Warning:**`, `**Tip**:`…): convert it to the matching callout |
| SMD Tasks view | In the Explorer of any workspace with `.smd` files: the open tasks of every `.smd` file. **Group Tasks By…** in the view's title bar switches between owner (Unassigned last), due date (Overdue, Today, This week, Later, No due date) and document, and is remembered per workspace. Inside each group: overdue first, then priority, then due date. Each task shows its priority, due date and owners; hover for its section and file. Click to open it at its line; tick the checkbox to check it off in the file (saved unless it had unsaved changes). The eye button shows completed tasks too; the badge counts overdue tasks. Updates as you type, save, and create or delete files |
| Document status | The status bar shows the front matter `status` of the active `.smd` file (`Draft`, `Review`, `Approved`, `Deprecated`, `Archived`, each with its icon), **No status** when there is none, and a warning for a value outside the five. Its tooltip says **Semantic Markdown spec v2** for a document with `smd: 2`. Click it, or run **Set Document Status…**, to pick a status: the usual next step (draft → review → approved → deprecated → archived) comes first, the current one is marked, and each says what it means to readers. Only the front matter changes, as one undoable edit that is not saved: the `status:` value is replaced in place (quotes and comments kept), or a `status:` line is added after `summary:` (else `title:`, else at the end); a file without front matter gets `smd: 2` and `status:` (since 2.0; `smd: 1` when spec v2 would show it differently, e.g. it has quotes the typographer curls, so its rules never change). An existing `updated:` is set to today (`smd.status.updateDate`). Front matter that does not parse is left alone |
| Workspace symbols | `Ctrl+T` searches every `.smd` in the workspace: headings, `:::decision` and `:::risk` titles, and `:::api` endpoints by method and path (`post orders` finds `POST /v1/orders — Create an order`) |
| Hover previews | Hover a link's text or target: `#anchor` and `other.smd#anchor` show the start of that section, `other.smd` shows its title, status, summary and sections. Hover a ```` ```ts file="…" lines="…" ```` line to see the embedded code |
| Lists on Enter | Enter on `- [x] Ship it @maya` starts `- [ ] ` with the cursor before ` @maya`. Bullets repeat, numbers count up, Enter on an empty item ends the list, and code blocks are left alone (`smd.editor.continueLists`) |
| Images | Paste an image, or drop image files, to save them in `docs/images/` (`smd.images.folder`) and insert `![alt](../relative/path.png)`. Images already in the workspace are linked where they are; name clashes get `-1`, `-2`… |
| Spell checking | **Set Up Spell Checking (cSpell)** adds an `smd` entry to cSpell's `languageSettings`, so container and directive names, attribute lists, `@mentions`, link targets, front matter and code aren't flagged; titles and link text still are |
| Snippets (50) | `frontmatter` `callout` `details` `card` `tabs` `columns` `steps` `agent` `human` `decision` `risk` `requirement` (`req`) `constraint` `acceptance` (`given`) `assumption` `evidence` `non-goals` `example` `limitation` `deprecated` `risk-matrix` `api` `timeline` `figure` `ref` `glossary` `changelog` `quote` `task` `priority` `due` `metric` `badge` `status` `progress` `kbd` `mermaid` `sequence` `gantt` `pie` `math` `code` `embed` `skip` `table` `tasks`… |

### Block Editor (Preview)

An optional editor for `.smd` files (since 1.8): the document as the preview renders it, edited one block at a time. It works on the same document as the text editor, so save, undo, the unsaved-changes dot, Git diffs and Problems work as usual, and only the lines of the block you edit change: nothing is reformatted. It is a preview, so its look and keys may change in minor releases. On macOS, use `Cmd` where this says `Ctrl`.

| Task | How |
|---|---|
| Open and close | Right-click a `.smd` file or its tab → **Open With…** → **Semantic Markdown Block Editor (Preview)**, or run **Semantic Markdown: Open Block Editor**. **Semantic Markdown: Reopen in Text Editor** (also an icon in the title bar) goes back. It is never the default editor |
| Edit a block | Click it, or press `Enter` (or `F2`), to edit its Markdown source in place. What you type goes into the document when you pause, leave the block, press `Ctrl+Enter` (done) or save; `Escape` puts the block back as it was when you started. If a text editor changes the block meanwhile, your text is kept and you choose which version stays |
| Undo | In a block's text box (and the form's text fields), `Ctrl+Z` and `Ctrl+Y` undo and redo your typing there. Elsewhere `Ctrl+Z` undoes the document, as in the text editor: each written edit, insert, move, delete or fix is a step. **Edit → Undo** always undoes the document |
| Move around | `↑` `↓` go from block to block, into callouts, tabs and other containers too; `Home` `End` go to the first and last |
| Toolbar | **Insert…** (`Ctrl+/`: the snippet templates, inserted after the current block), **Move up** and **Move down** (`Alt+↑` `Alt+↓`), **Delete**, **Properties**, **Problems…**, **Edit in text editor** and, for a document without one, **Add front matter** |
| Container attributes | With a container selected, **Properties** sets its title and attributes in a form, such as a risk's impact or a callout's color |
| Tasks | Task checkboxes tick as in the preview |
| Problems and quick fixes | Each block shows a badge with its problem count, blocks inside containers too: a problem counts on the innermost block that holds its line, and a container's badge counts its fences and the lines in it that render nothing. Click the badge, press `Ctrl+.` or choose **Problems…** to list them with the quick fixes VS Code has for them; choose one to apply it as the light bulb would. A fix that also changes other lines or files asks first, and `Ctrl+Z` undoes it |
| Inline items | Click a `:badge`, `:status`, `:priority`, `:progress`, `:due`, `:metric`, `:kbd` or `:mention`, or a styled `[text]{…}` span (from the keyboard, `Tab` from the block to the item and `Enter`), to change it in a small form: its text, a date picker for `:due`, a list for values with fixed choices such as `:priority`, and the named colors (`color`, plus `bg` and `border` on spans). In an `smd: 2` document a directive outside the vocabulary (`:abbr[HTML]`) gets a generic form: its text, color, background and border. `Enter` applies and `Escape` cancels. Only that item's own text changes; an item the form can't change safely (one over two lines, say) opens the block's source instead |
| Tables | Press `Enter` on a table, click a cell or choose **Edit as grid** to edit it cell by cell, also inside a container. Arrow keys and `Tab` move between cells, `Enter` writes the cell and goes down, `Escape` undoes the cell or closes the grid. The grid's toolbar adds a row above or below and a column left or right, deletes a row or column, sets a column's alignment and has **Align table** (`smd fmt`'s table layout, for that table only). Only the cell you edit changes, nothing is realigned unless you ask, and a pipe you type is written escaped. `F2` and **Edit** edit the table's source; a table whose rows have more or fewer cells than the header opens there |
| Front matter | Select it and choose **Properties**: text fields for `title`, `summary`, `version` and `lang`, lists of choices for `status`, `audience`, `theme`, `accent`, `toc`, `typography` and `smd`, date pickers for `updated` and `created`, and comma-separated `owners`, `tags` and `related`. Only that key's value changes; comments, key order and quoting stay, a new key goes at the end, and emptying a field removes the key. Front matter the form can't edit safely (anchors, aliases, flow mappings, a block scalar on the key you change) opens with **Edit YAML**; `Enter` always edits the YAML |
| Drag and drop | A handle appears left of the block under the mouse: drag it to move the block among its siblings (the top-level blocks, or the blocks of the same container), as `Alt+↑` `Alt+↓` do. A block never moves into or out of a container |
| Images | Paste an image (`Ctrl+V`) to add it after the current block, or drop image files from your file manager onto a block. They are saved where image paste in the text editor saves them (`smd.images.folder`, `docs/images` by default, never over an existing file) and linked as `![name](../relative/path.png)`. PNG, JPEG, GIF, WebP, BMP, AVIF and SVG, up to 10 MB each. Files dragged from VS Code's Explorer can't be dropped here (a webview gets a dropped file's contents, not its location); if VS Code opens a dropped file instead, hold `Shift` while dropping |
| Review blocks | An open suggestion shows **Accept** and **Reject** (**Rebase** instead of Accept when it is stale or has no `rev`), and an open comment **Resolve**. Each is the step `smd review` makes, as one undoable edit, recorded with your name from `smd.review.author` (asked once when it is empty). See [Review comments and suggestions](#review-comments-and-suggestions-smd-review) |
| Not yet | Formatted (WYSIWYG) text editing, dragging a block into or out of a container, and selecting several blocks. Link and footnote definitions show as small source boxes; lines inside a container that render nothing are edited with the container |

## 14. VS Code: agent view and token counter

| Feature | How |
|---|---|
| **Show Agent View** | 🤖 in the editor title bar: a live, read-only view of exactly what an agent reads |
| **Show Brief Agent View** | The condensed version (`--brief`) |
| **What the Agent View Leaves Out…** | Each omission of the agent view and the brief view with its reason; choose one to select its lines in the source |
| **Copy Agent View to Clipboard** | Right-click menu. Paste into any chat tool. |
| **Copy Sections for an Agent…** | Pick sections; agent instructions are included automatically |
| **Token counter** | The status bar shows `🤖 ≈1.5k tok`; hover to compare raw, agent-view and brief sizes |

## 15. Validation and quick fixes

Problems appear as you type in the Problems panel and from `smd validate` in CI. Every diagnostic has a **stable rule code**, and many come with a **fix**.

| Examples | Rule | Quick fix |
|---|---|---|
| `:::warnign` | `container/unknown` | → `:::warning` |
| `:badg[x]` | `directive/unknown` | → `:badge` |
| `[x]{color=blu}` | `attrs/value` | → `blue` |
| `:::risk{impact=hgh}` | `attrs/value` | → `high` |
| `[x]{colr=red}` | `attrs/unknown` | → `color` |
| `:::api{method=POST}` | `attrs/required` | — |
| unclosed `:::` | `container/unclosed` | adds the closing `:::` at the end |
| `:::agent` under a `## … {agent=skip}` heading | `container/agent-in-skip` | — (move the instructions agents need into visible content, or drop `agent=skip`) |
| A constraint, danger, requirement or accepted decision under `{agent=skip}` or in `:::human` | `audience/rule-in-skip` | — (state what agents need in visible content, or drop the mark; nothing is moved for you) |
| "Must not", "never" or "do not" in prose under `{agent=skip}` or in `:::human` (info) | `audience/normative-in-skip` | — (move the rule out, or write it as a `:::constraint`) |
| `> [!CAUTION]` (info, since 6.0.0) | `alert/caution` | in the editor: convert the blockquote to `:::danger` (preferred) or `:::warning` |
| unclosed ```` ``` ```` | `fence/unclosed` | adds the closing fence at the end |
| ```` ```mermaid flowchat ```` | `mermaid/type` | → `flowchart` |
| `A->>B hi` in a sequence diagram | `mermaid/syntax` (an error since 2.0) | — (reported on the line, with what was expected) |
| `$$\frac{1}{$$` | `math/syntax` | — |
| `file="nope.ts"` | `fence/embed-missing` | — |
| `:::include{file="nope.smd"}`, `section="Nope"`, `a.smd` including `b.smd` including `a.smd` | `include/missing-file`, `include/missing-section`, `include/cycle` | — |
| `[x](#rolout)`, `[x](../plan.smd#rolout)` | `link/missing-anchor` | → closest heading id |
| `[x](#max_tokens)` to `## max_tokens` (GitHub's id) | `link/github-anchor` (info) | → `#maxtokens` |
| `[x](../gone.md)`, `related: [gone.smd]` | `link/missing-file` | — |
| `[x][undefined-ref]` | `link/undefined-reference` | — |
| `:ref[fig-chekout]` | `figure/unknown-ref` | → closest figure id |
| two `:::figure{#fig-a}` | `figure/duplicate-id` | — |
| `:::figure{kind=tabel}` | `attrs/value` (`figure/kind`, a warning, before 2.0) | → `table` |
| `[x]{color=red color=blue}`, `{#a #b}`, `{.x .x}` | `attrs/duplicate` (a hint in 1.10) | → `{color=blue}` (each once, with the value that is used) |
| `:::note{title="A"} B` | `container/title-conflict` (a hint in 1.10) | removes `B`, which is not shown |
| `:::agent{priority=high}` | `attrs/unknown` (removed in 2.0; `deprecated/agent-priority` in 1.10) | removes `priority` |
| `[^retires]` with only `[^retries]: …` defined | `footnote/undefined` | → `[^retries]` |
| `[^old]: …` that nothing references, `[^1]: …` twice | `footnote/unused` (info), `footnote/duplicate` | — |
| `- API: …` in a `:::glossary` | `glossary/entry` | — (write `- **API**: …`) |
| two `- **API**: …` entries | `glossary/duplicate` | — |
| a term **Limits** (`#term-limits`) and a heading `## Term limits` | `glossary/duplicate-id` | — (give the heading `{#…}`, or rename one) |
| a term no text uses | `glossary/unused` (info) | — |
| `{{verison}}` with `version:` in the front matter | `variable/undefined` (info) | → `{{version}}` |
| `{{owner}}` where `owner:` is a mapping | `variable/not-text` | — |
| `## 1.2.0 — 2026/3/1` in a `:::changelog` | `changelog/date` | → `2026-03-01` |
| `## 1.1.0` above `## 1.2.0`, or `## 1.2.0` twice | `changelog/order`, `changelog/duplicate` | — |
| `:::quote` with no text, no `author`, or `cite="javascript:…"` | `quote/empty`, `quote/author`, `quote/cite` | — |
| `:::requirement Title` with no `{#id}` (also `:::acceptance`) | `requirement/id`, `acceptance/id` | adds the next free id, `{#R4}` after `R3` |
| `:::requirement{#R1 status=accepted}` that no acceptance block verifies | `requirement/uncovered` (hint) | — |
| `:::acceptance` with no `verifies` outside a requirement, or `verifies=` naming a decision | `acceptance/verifies`, `acceptance/verifies-type` | — |
| `:::acceptance{test="gone.test.ts"}` | `link/missing-file` | — |
| `:::constraint` above the first heading without `scope=document` | `constraint/scope` (info) | adds `scope=document` |
| document-wide constraints over 500 tokens together | `constraint/size` (hint) | — |
| an unvalidated `:::assumption` past `review-by`, or an accepted requirement that `depends-on` an invalid one | `assumption/overdue` (info), `assumption/invalid` | — |
| `:::non-goals` written as prose, with no list item | `non-goals/list` (hint) | — |
| `:::evidence` with neither `supports` nor `contradicts`, an empty `supports=`, or without `rev` | `evidence/unlinked` (info), `evidence/rev` (hint) | — |
| `:::evidence{source="javascript:…"}`, or `commit=main` | `evidence/source` (the source is left out of every output), `evidence/commit` | — |
| `:::evidence{rev=R1@…}` after R1 changed | `evidence/stale` | — (recheck R1, then record its new revision) |
| `:::requirement{status=verified}` with no current passing evidence | `requirement/verified` | — |
| `:::question{status=answered}` with no answer, `withdrawn` with no `reason`, open past `due` | `question/unanswered`, `question/reason`, `question/overdue` (info) | — |
| `supersedes=D1` while D1 isn't `superseded` | `decision/supersedes` | sets `status=superseded` on D1 |
| an accepted decision that `depends-on` a superseded one, or a `depends-on` chain back to its start | `decision/depends-superseded`, `depends/cycle` | — |
| `verifies=R9`, `depends-on=R9`, `for=R9` with no such id | `ref/unknown` | → closest id |
| `verifies=spec.smd#R9` or `:ref[spec.smd#R9]` when `spec.smd` is missing, or has no `R9` | `link/missing-file`, then `ref/unknown` (`figure/unknown-ref` for `:ref`) | → closest id in `spec.smd` |
| `:::comment` with no `for`, or no `rev`, or whose target changed | `review/for`, `review/rev` (hint), `review/stale` | — |
| an open comment or suggestion | `review/open` (hint; an error in a document with `status: approved`) | — |
| `status=resolved` without `by` and `on` | `review/transition` | — |
| `:progress{value=40}` without `basis`, `:progress{basis=tasks value=40}` | `progress/basis` (hint), `progress/basis-value` | — |
| a task view with an unknown key, a missing section, a bad query or value | `views/key`, `views/section`, `views/query`, `views/value` | — |
| missing `smd: 1` | `frontmatter/version` | adds it |
| `smd: true`, `smd: 1.5`, `smd: [2]` | `frontmatter/version` (a warning since 2.0; read as version 1) | → `smd: 1` |
| `smd: 2.0` | `frontmatter/version` (warning; read as version 2) | → `smd: 2` |
| `smd: 3` | `frontmatter/version` (warning; read with the newest rules, v2) | — |
| `theme: neon` | `frontmatter/value` | — (lists the allowed values) |
| `status: aproved`, `theme: Dark` | `frontmatter/status`, `frontmatter/value` | → `approved`, `dark` |
| `toc: yes`, `updated: 2026/9/5` | `frontmatter/type`, `frontmatter/date` | → `true`, `2026-09-05` |
| `updated` more than 180 days ago | `frontmatter/stale` | — |
| overdue open task | `task/overdue` | — |
| a pipe inside a code span in a table cell (`grep a`, pipe, `wc -l`) | `table/pipe-in-code` (info): the pipe still splits the cell, as on GitHub | puts a backslash before the pipe |

**Spec v2.** These hints (and one info) point at what spec v2 (`smd: 2`) reads differently. `heading/attrs-text` is reported only in documents without `smd: 2`, since a spec v2 document already reads `## Returns {ok}` as heading text. They never fail a check, `--strict` included, and each fix keeps how the document renders today:

| Examples | Rule | Quick fix |
|---|---|---|
| `::::` closing `:::tab` | `container/colons` | → `:::` (the opener's count, as `smd fmt` writes it) |
| `## Object {}`, `## Returns {ok}` | `heading/attrs-text` | removes the braces |
| `section="deploy"` finding `## Rapid deployment` (`smd: 1`; with `smd: 2` it finds nothing: `include/missing-section`) | `include/section-match` (info) | → `section="rapid-deployment"` |

**Errors since 2.0, in every document.** Duplicate attributes, container title conflicts, an invalid figure `kind` and Mermaid syntax errors are errors, so `smd validate` fails on them. Rendering doesn't change: the last duplicate is used and `title=` wins. `smd validate --fix` and `smd migrate --to 2` fix the duplicates, the title conflicts and `priority` on `:::agent` (now an unknown attribute); a Mermaid error is fixed by hand. A rule setting or suppression comment that names a removed code (`figure/kind`, `deprecated/agent-priority`) gets a `rules/unknown` warning that names the code to use instead.

The full list is in [reference/spec.md §7](spec.md#7-validation-rules). **Validate All .smd Files in Workspace** checks the whole project.

To check documents before they are committed, use the `smd-validate`, `smd-fmt` and `smd-fmt-check` hooks for the [pre-commit](https://pre-commit.com) framework, lint-staged, or a plain Git hook: see [guides/install.md › Pre-commit hooks](../guides/github-and-ci.md#pre-commit-hooks).

### What `--fix` changes

A fix is attached only when there is exactly one sensible repair. VS Code offers the same fixes as quick fixes, and `--json` includes them as `fix` for agents. `smd validate --fix` applies them and checks again until nothing is left to fix (a code block is closed before the container around it).

| Rule | Fixed when |
|---|---|
| `frontmatter/version` | `smd:` is missing (adds `smd: 1`), or its value is not a whole number, e.g. `true` or `1.5` (→ `smd: 1`, the version it is read with), or a whole number written as a decimal, e.g. `2.0` (→ `smd: 2`) |
| `frontmatter/unknown-key` | a standard key is close, e.g. `titel` → `title` |
| `frontmatter/status`, `frontmatter/audience`, `frontmatter/value` | exactly one allowed value is close, e.g. `aproved` → `approved`, `Dark` → `dark` |
| `frontmatter/accent` | the color is a misspelled named color, e.g. `bleu` → `blue` |
| `frontmatter/type` | a true/false key holds `yes`, `no`, `on`, `off` or a quoted `"true"`/`"false"` |
| `frontmatter/date` | the date is year-first with other separators or no zero padding, e.g. `2026/9/5` → `2026-09-05` |
| `container/unknown`, `directive/unknown`, `mermaid/type`, `rules/unknown` | a known name is close |
| `container/unclosed`, `fence/unclosed` | the block starts without indentation: the closing line goes at the end of the document, where the block already ends when rendered |
| `attrs/unknown` | exactly one accepted attribute name is close and not already set, e.g. `colr` → `color`; always for `priority` on `:::agent`, which is removed |
| `attrs/value` | exactly one allowed value is close (block and directive values, named colors, `size`, `weight`, `font`, `align`, `:priority[…]`, heading `agent=skip`), or a `date`/`:due[…]` is year-first, e.g. `2026/10/5` → `2026-10-05` |
| `link/missing-anchor` | a heading id is close |
| `link/github-anchor` | always: the heading's own id |
| `footnote/undefined` | exactly one defined footnote label is close, e.g. `[^retires]` → `[^retries]` |
| `variable/undefined` | a front matter key is close, e.g. `{{verison}}` → `{{version}}` |
| `container/colons`, `attrs/duplicate`, `container/title-conflict`, `heading/attrs-text`, `include/section-match` | always (except `{agent}` after a heading, and title text beside an HTML comment): the change keeps how the document renders, and makes it read the same in spec v2 |

Everything else needs a decision only the author can make (which file was meant, where a block should end inside a list, what a missing attribute should be), so it has no fix. Fixes never touch values with several equally close matches, dates like `09/05/2026` whose day/month order is unclear, or `style=…`, which takes several words.

### In GitHub Actions

`uses: bislink360/semantic-markdown/validate@v3.0.0` validates on every pull request and shows each problem as an inline annotation on the changed lines, plus a job summary with counts per severity and the first 50 problems linked to their lines. It runs the bundled CLI with the runner's Node.js 22+, without installing anything; the inputs (`paths`, `fail-on: error|warning|never`, `strict`, `config`, `mermaid`, `stale-after`, `summary`, `cli`) are in [guides/install.md](../guides/github-and-ci.md#github-actions).

Underneath it is `smd validate --format github`, which prints one [workflow command](https://docs.github.com/actions/reference/workflow-commands-for-github-actions) per problem:

```text
::error file=docs/plan.smd,line=42,col=1,endColumn=7,title=smd container/unclosed::":::note" is never closed. Add a line with ::: after its content.
::warning file=docs/my plan.smd,line=7,col=9,endColumn=19,title=smd link/missing-file::"missing.smd" does not exist.
::notice file=docs/plan.smd,line=61,col=95,endColumn=110,title=smd task/overdue::Open task is overdue (due 2026-09-25).
```

- Errors are `::error`, warnings `::warning`, info `::notice`; hints are left out (GitHub shows only a few annotations per step). A problem in a rule config file is a `::warning` titled `smd config`.
- Lines and columns are 1-based and `endColumn` is inclusive. Paths are relative to `$GITHUB_WORKSPACE` (the repository root), else the current folder, with forward slashes.
- `%`, carriage returns and line feeds are escaped in messages (`%25`, `%0D`, `%0A`), and also `:` and `,` in the path and title (`%3A`, `%2C`), so every problem is one line.
- `--summary <file>` appends the Markdown summary to a file with any output format, e.g. `--summary "$GITHUB_STEP_SUMMARY"`. Links point at the commit when `GITHUB_SERVER_URL`, `GITHUB_REPOSITORY` and `GITHUB_SHA` are set.
- The exit code is the same as for text output, and `--format json` is `--json`.
- A path you name that doesn't exist is listed on stderr, or in `inputErrors` (`path`, `message`) with `--format json`. The other files are still checked and reported, and the exit code is 2 whatever they hold. A folder with no `.smd` files is not a missing path.

### Configuring rules

Put a `smd.config.json` (or `.smdrc`, `.smdrc.json`) next to your documents or in any parent folder. The nearest one applies, and the search stops at the repository root. Turn rules off, or change their severity, by code, by category (`link/*`) or for every rule (`*`). The most specific key wins:

```json
{
  "rules": {
    "frontmatter/unknown-key": "off",
    "link/*": "error",
    "task/overdue": "warning"
  }
}
```

Settings are `off`, `error`, `warning`, `info` and `hint`. VS Code completes and checks rule codes in these files, reloads them as you edit, and shows any problems on the config file. `smd validate` prints them and counts them as warnings; use `--config <file>` to point at a specific file.

Silence a rule in one place with an HTML comment, which renders as nothing:

```markdown
<!-- smd-disable-next-line link/missing-file -->
See the [draft](drafts/not-yet.smd).

Legacy table [x]{color=brand} <!-- smd-disable-line attrs/value -->

<!-- smd-disable link/* -->
…a section of links that are checked elsewhere…
<!-- smd-enable link/* -->
```

Without codes, a comment silences every rule. Codes can be separated by spaces or commas. An unknown code is reported as `rules/unknown`, with a fix when a close match exists. Comments inside code blocks are ignored.

## 16. Export and conversion

Every export of a document is one command, **`smd export <file> --to <format> [-o <file>]`**, with the options of its format. It writes to `-o`, else prints the result (`pdf` and `docx` are written next to the document instead). Without `--to`, the extension of `-o` picks the format: `.html`, `.md`, `.pdf` or `.docx` (in any case); `--to` wins when both are given, so `--to docx --html-only -o page.html` still writes Pandoc's HTML. With neither, or an unknown format, it exits with code 2 and lists the formats. `smd export --help` lists every option.

| Command | Result |
|---|---|
| **Export to HTML** / `smd export --to html` | A standalone page you can share with anyone, under a content policy (below). Math and diagrams load KaTeX and Mermaid from a CDN at pinned versions. It has a print stylesheet |
| `smd export --to pdf` | A PDF of that page, printed by a headless browser you install (below) |
| **Export to Word (.docx)** / `smd export --to docx` | A Word document for Word, LibreOffice or Google Docs: headings, lists, tables, footnotes and links become Word's own. Written by smd itself, or converted by Pandoc when you have it, which adds Word equations (below) |
| **Export to Plain Markdown** / `smd export --to md` | GitHub-compatible Markdown: callouts → GitHub alerts, badges → code spans, status → 🟢/🔴, embeds inlined |
| **Export to Confluence (Storage Format)** / `smd export --to confluence` | A Confluence page body: callouts, code, expands, task lists and statuses as Confluence's own macros (below) |
| **Export to Notion (JSON)** / `smd export --to notion` | Notion API blocks, cut into the request bodies the API takes (below) |
| **Convert Markdown File to .smd** / `smd from-md` | Adds front matter (`smd: 2` since 2.0) and turns GitHub alerts into callouts |
| `smd from-md --from madr` · `--from spec-kit` | The same, for a file another tool wrote: a MADR decision record or a Spec Kit `tasks.md` (below) |
| `smd build <dir> --out site` | A static docs site: every document as a page, with navigation, search, backlinks and a dashboard |

**Raw HTML in exported pages and sites.** Since 5.0, the page Export to HTML writes and every page of an `smd build` site load under a content security policy, as the page printed to PDF does. Only the page's own scripts run: the runtime, the site's script and its search index, and the diagram library. The document's scripts, event attributes such as `onerror` and `javascript:` links do nothing, and its `iframe` (including `srcdoc`), `object`, `embed`, `meta` and `base` elements are renamed so they do nothing either. Styles, images, fonts, ordinary raw HTML, diagrams and math look as before, from disk (`file://`) and from a web server. The page's nonce comes from the page itself, so the same document gives the same file and a site build stays reproducible. For a document whose embeds or scripts you trust, such as a video `iframe`, turn the policy off with `--no-content-policy` on `smd export --to html` and `smd build`, or the `smd.export.contentPolicy` setting for Export to HTML. PDF export always prints under the policy.

**Pinned CDN assets.** A page with math loads KaTeX's stylesheet, and a page with diagrams loads Mermaid, from jsDelivr at the exact versions the extension bundles (KaTeX 0.16.47 and Mermaid 11.17.2 in this release), each with an `integrity` hash of its bytes and `crossorigin="anonymous"`. A browser refuses a file whose bytes differ, and a new Mermaid release never changes a page you already exported. A page with neither loads nothing from the CDN. The build computes the hashes from the bundled files, and the npm package exports them as `CDN_ASSETS`.

**Older names.** The commands before 2.0 still work, with the same options, output and exit codes: `smd render` is `smd export --to html`, `smd to-md` is `--to md`, `smd pdf` is `--to pdf` and `smd docx` is `--to docx`. They are deprecated and may be removed in a later major release ([spec §11](spec.md#11-deprecated)). `smd build` stays its own command: it writes a folder from many documents, not one file.

### Import from MADR and Spec Kit: `smd from-md --from`

Decision records and task lists that other tools wrote can become `.smd` documents with one command, one file at a time. Each import converts the prose as `smd from-md` does, keeps every line of text it doesn't map, and prints a warning on stderr for anything it kept as text instead of mapping. The exit code stays 0.

```bash
smd from-md docs/decisions/0005-use-postgres.md --from madr -o docs/decisions/0005-use-postgres.smd
smd from-md specs/001-photo-albums/tasks.md --from spec-kit -o specs/001-photo-albums/tasks.smd
```

**`--from madr`** reads a [MADR](https://adr.github.io/madr/) record: MADR 3 and 4 front matter (`status`, `date`, `decision-makers` or `deciders`) or MADR 2's bullets after the title (`* Status:`, `* Deciders:`, `* Date:`).

- The record's `# title` becomes the document's `title` and the title of a `:::decision` block. The block wraps the text of the "Decision Outcome" section (`Chosen option: …`) up to its first subsection, or comes first in the body when there is no such section.
- `status` (`proposed`, `accepted`, `rejected`, `deprecated` or `superseded`, in any case) becomes the decision's `status`, the date its `date` when it is `YYYY-MM-DD`, and the decision makers its `owner` and the document's `owners`. The document's `status` follows the decision's: `approved` for accepted, `review` for proposed, `deprecated` for deprecated and superseded, `archived` for rejected, `draft` without one. It gets `tags: [adr]` and `updated` from the date (else today, or `--today`).
- A status with more text keeps it as the decision's first line, so `superseded by [ADR-0005](0005-use-kafka.md)` gives `status=superseded` and the line "Superseded by [ADR-0005](0005-use-kafka.md)". `superseded-by` is never written: the successor says `supersedes=` ([spec §3.9](spec.md#39-semantic-tags-requirements-constraints-acceptance-assumptions-evidence)), which you add when both records are `.smd`.
- An unknown status is kept as written (a `Status: …` line in the decision, or MADR 2's bullet where it was), the decision gets no status, and a warning says so. A date that isn't `YYYY-MM-DD`, MADR's `consulted` and `informed`, and other keys stay in the front matter as written.

**`--from spec-kit`** reads a [GitHub Spec Kit](https://github.com/github/spec-kit) `tasks.md`. Every line stays as written, including the phase headings, `[P]` markers, story labels such as `[US1]`, file paths and checked boxes (`[X]`), so Spec Kit's own commands still find their tasks.

- A task whose text starts with an id such as `T001` gets that id as `{#T001}` at the end of its line, in the same case, so `smd tasks`, `smd query "task[id=T001]"` and links can name it.
- A note in a task that it depends on other tasks of the file, as a plain list of ids such as `(depends on T012, T013)` or `Depends on: T014`, also gets `:depends[T012,T013]`, so `smd tasks` shows it as blocked until they are checked and `--order deps` lists it after them. A note that names an id no other task has, a range (`T012-T014`) or more words is left as text, with a warning. So is a second task with the same id, which gets no `{#id}`.
- The `# Tasks: …` heading becomes the `title`, with `status: draft` and `updated`; Spec Kit's `description` stays in the front matter. The phase-level "Dependencies & Execution Order" section stays prose.

The library exports the same conversions as `madrToSmd(text, fallbackTitle, { today })` and `specKitTasksToSmd(…)`, each returning `{ text, warnings }`.

### Publish a docs site: `smd build`

```bash
smd build docs --out site                       # open site/index.html, or serve the folder
smd build docs --out site --md --title "Handbook" --base /handbook/ --clean
smd build docs --out site --url https://example.com/handbook/ --image card.png   # for search engines and link previews
```

- **Pages:** every `.smd` file under the folder becomes a page in the same place (`docs/guide/setup.smd` → `site/guide/setup.html`); `--md` adds `.md` files. The home page (`index.html`) is the folder's `index.smd`, else its `README.smd`/`README.md`, else a generated index of every document with its summary and status.
- **Links:** links between documents point at their pages, anchors included (`setup.smd#install` → `setup.html#install`, `.md` too); external links stay as they are. Linked local files such as images are copied with the same relative path (only from inside the folder, never dot folders). Links are relative, so the site works from disk (`file://`) and from any static web server; `--base /docs/` makes them absolute for a fixed deployment path.
- **Navigation:** a sidebar with the folder tree, documents and folders ordered by title (a folder's `index`/`README` is its overview page), breadcrumbs, and previous/next links in sidebar order. On narrow screens the sidebar opens from a menu button. Pages follow the reader's light or dark theme (or the document's `theme:`).
- **Search:** a search box on every page searches titles, headings, summaries and an excerpt of every section, in the browser. The index (`_smd/search-index.js`) is built with the site; nothing is sent anywhere.
- **Backlinks:** each page lists the pages that link to it (links and front matter `related:`).
- **Dashboard:** `dashboard.html` collects open tasks (overdue first, then by priority and due date), decisions (newest first) and open risks (with the impact × likelihood matrix) from every document, each linked to its section. `--today YYYY-MM-DD` sets the date for overdue tasks.
- **Search engines, link previews and AI tools:** each page has a meta description from its front matter `summary:` and Open Graph and Twitter card tags, so a shared link shows its title and summary. The site gets an `llms.txt` ([llmstxt.org](https://llmstxt.org)) listing every document with its summary. With `--url https://example.com/docs/` (the address the site is served from; an absolute `--base` counts too) pages also get a canonical link and `og:url`, and the site a `sitemap.xml` to submit to Google Search Console or Bing Webmaster Tools. A site served from the root of its host also gets a `robots.txt` naming the sitemap (crawlers ignore one in a subfolder, such as a GitHub project page). `--image` sets the preview image (`og:image`): a URL, or a path under `--url`, ideally 1200×630. Links between pages stay relative with `--url`. A home document whose title differs from `--title` is named in the home page's `<title>` (`Handbook · Getting started`).
- **Offline:** the stylesheet and scripts are written once to `_smd/`. Only pages with Mermaid diagrams or math load Mermaid and the KaTeX stylesheet from a CDN, at pinned versions with integrity hashes, as `smd export --to html` does.
- **Content policy:** every page loads under the content policy of `smd export --to html` (section 16), so a document's scripts, event attributes, frames and plug-ins do nothing, and only the site's own scripts and the diagram library run. `--no-content-policy` builds the pages without it, for documents whose embeds or scripts you trust.
- **Safe output:** `--out` (default `site`) must be outside the source folder and must not contain it. An existing folder is only written to when it is empty or a previous build, which `smd build` recognizes by the `.smd-site.json` it writes (the list of files it created). `--clean` first deletes exactly those files, never anything else; without it, files of documents you removed stay until the next `--clean`.

### Confluence and Notion: `smd export`

```bash
smd export docs/plan.smd --to confluence -o plan.xml   # Confluence storage format
smd export docs/plan.smd --to notion -o plan.json      # Notion API request bodies
```

Both write a file (or print it without `-o`) and nothing else: smd never calls the Confluence or Notion API and needs no credentials. In VS Code, **Export to Confluence (Storage Format)** and **Export to Notion (JSON)** save `plan.confluence.xml` or `plan.notion.json` next to the document. In code, `smdToConfluence(text, options)` returns the XML and `smdToNotion(text, options)` the blocks, with `notionRequests(blocks)` to cut them into requests. Options: `readFile` (for `:::include` and code embeds; the CLI and VS Code read files as rendering does), `agentBlocks` (`collapsed` by default, as in the preview), `lang` (labels such as "Note" and "Figure 2" for documents without `lang:`) and `header: false` to leave out the front matter lines.

Both start from the same parse as `smd export --to html`, so includes, figure numbers, footnotes, variables and glossaries come out as rendered, and the human view applies: `:::agent` blocks are collapsed (or `expanded`, or `hidden`), `:::human` blocks and `{agent=skip}` sections stay. The front matter title is the page's own title, so it is not repeated; status, version, updated date, summary, owners and tags start the page. The output is the same every time for the same input (due dates are written as dates, never as "overdue").

| `.smd` | Confluence storage format | Notion blocks |
|---|---|---|
| Headings, paragraphs, lists, quotes, rules, tables | `<h1>`–`<h6>`, `<p>`, `<ul>`/`<ol>`, `<blockquote>`, `<hr />`, `<table>` | `heading_1`–`heading_3` (`####` and deeper are `heading_3`), `paragraph`, `bulleted_list_item`/`numbered_list_item`, `quote`, `divider`, `table` |
| `**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, `==mark==`, `[text]{color=… bg=… weight=bold style=… font=mono}` | `<strong>`, `<em>`, `<u>`, `<code>`, `<span style="…">` for colour, background and strikethrough (size, border and alignment are dropped) | `rich_text` annotations: bold, italic, strikethrough, underline, code, colour (`yellow_background` for marks) |
| Links | `<a href>`; `#id` links become `<ac:link ac:anchor>`, and the heading or figure they point at gets an `anchor` macro | Absolute http(s) URLs only; links within the page and relative links are plain text |
| Callouts | `info` (note, info, question), `tip` (tip, success), `note` (warning: Confluence's yellow panel), `warning` (danger: its red one), titled; `{collapsible}` inside an `expand` | `callout` with an emoji and a background colour |
| Code fences and `file="…"` embeds | `code` macro with `language` and `title` (the code in CDATA) | `code` with `language` (Notion's list; others are `plain text`) and the title as caption |
| Mermaid | A `code` macro titled "Mermaid diagram" (no app needed) | `code` with language `mermaid`, which Notion draws |
| Math | Inline: `<code>`; display: a `code` macro titled LaTeX | `equation`, inline and as a block |
| `:::details`, tabs, collapsed `:::agent` | `expand` macros (one per tab) | `toggle` blocks |
| `:::card`, `:::human`, expanded `:::agent`, `:::decision`, `:::risk`, `:::api` | `panel` macros; decisions and risks open with their facts (the status as a `status` macro) | `callout` with 🗂️ 👤 🤖 ⚖️ 🚩 🔌 |
| Task lists | `<ac:task-list>` with complete and incomplete tasks | `to_do` with `checked` |
| `:badge`, `:status`, `:priority` | `status` macro (Grey, Red, Yellow, Green, Blue, Purple) | Coloured code text |
| `:due[2026-10-01]`, decision and changelog dates | `<time datetime="2026-10-01" />` | A date mention |
| `:kbd`, `:mention`, `:progress`, `:metric` | Code, text, `65%`, **42%** Activation ▲ +3% | The same, as text |
| `:::figure` and `:ref[id]` | An anchor, the content, then **Figure 1:** *caption*; references link to the anchor | The content and the caption; references are text |
| Footnotes | A linked superscript number; the notes in a numbered list at the end, with anchors | `[1]` in the text; a divider and a numbered list at the end |
| Images | By URL, `<ac:image><ri:url>`; a relative path as an `<ri:attachment>` of the same file name (upload the file to the page); `data:` URIs and absolute paths keep their alt text | An `image` block for a paragraph that is only an image with an http(s) URL; otherwise the alt text |
| `:::risk-matrix` | A table of the risks by impact and likelihood | The same table |
| `:::glossary` | A list of **Term**: definition | The same list |
| Columns, steps, timeline, `:::box`, changelog | Their content in order (the layout is dropped) | The same |

**Raw HTML is never passed through.** Confluence storage format is XHTML, so HTML in a document could add elements or attributes to the page; both exporters drop the tags instead and keep the text (an HTML block becomes paragraphs of its text; comments, scripts and styles disappear). Text is escaped for XML (or JSON), characters XML can't hold are dropped, and code goes in CDATA sections with `]]>` split.

**Notion's limits.** Notion takes at most 2000 characters in a rich text object, 100 rich text objects in a block, 100 blocks in a `children` array, two levels of nesting and 1000 blocks in one request. The export keeps within them: long text and code are split into several objects (never inside an emoji), a block with more than 100 objects continues in another of the same type, more than 100 children follow their block instead of nesting in it, a table of more than 100 rows continues in another table under the same header, and blocks nested deeper than two levels follow their parent (a table that deep becomes a paragraph per row). `smd export --to notion` writes a JSON array of request bodies, each at most 100 top-level and 1000 blocks. Send them in order to the page, for example:

```bash
jq -c '.[]' plan.json | while read -r body; do
  curl -sS -X PATCH "https://api.notion.com/v1/blocks/$PAGE_ID/children" \
    -H "Authorization: Bearer $NOTION_TOKEN" -H "Notion-Version: 2022-06-28" \
    -H "Content-Type: application/json" --data "$body"
done
```

For Confluence, put the file's content in `body.storage.value` (with `"representation": "storage"`) of a create or update page request, or paste it into the editor with **Insert markup** → Confluence storage format.

### Use in other tools

Static site generators built on remark/rehype can render `.smd` content with the npm package's plugins. They render the whole file with `renderSmd`, so the HTML is the same as `smd export --to html`'s:

| Import | Use |
|---|---|
| `semantic-markdown/remark` (`remarkSmd`) | `remarkPlugins` in unified, Astro, Docusaurus or `@next/mdx` |
| `semantic-markdown/rehype` (`rehypeSmd`) | pipelines that only take `rehypePlugins` |

- Use `.md` files: MDX parses `{…}` and `<…>` as JSX before plugins run, so `.mdx` files with `.smd` syntax don't compile. With MDX, use `format: 'detect'` and `rehype-raw`.
- The page needs `semantic-markdown/smd.css`, KaTeX's CSS for math, and Mermaid plus the runtime (`SMD_RUNTIME_JS`) for diagrams and tabs.
- Front matter works whether the source still has it or the host removed it (Astro's `file.data.astro.frontmatter` is read); `header: false` leaves out the title header when the site layout shows the title.

Configuration for Astro, Docusaurus and Next.js, and which hosts are tested: [npm package README](../../npm/README.md#remark-and-rehype-plugins-astro-docusaurus-nextjs).

**MkDocs.** The `mkdocs-semantic-markdown` plugin builds the `.smd` files of an MkDocs site as pages in its theme: front matter `title` is the page title, the theme's table of contents comes from the document's headings and ids, links between `.smd` and `.md` pages point at the built pages, `smd.css` and the runtime are added, and `.smd` blocks follow the theme's light or dark mode. `:::include` and code embeds read only inside `docs_dir`. `validate: true` reports `smd validate`'s problems in the build log, with errors as MkDocs warnings so `mkdocs build --strict` fails on them; `md_syntax: true` renders `.smd` syntax in `.md` pages too. It needs Node.js 22+ on `PATH`. Install and options: [guides/install.md](../guides/install.md#mkdocs-plugin) and the [plugin README](../../integrations/mkdocs/README.md).

**Obsidian.** The Semantic Markdown plugin for Obsidian renders `.smd` syntax in notes with the same engine, bundled into the plugin. In reading view, `:::` containers are drawn from their full source although Obsidian splits them into several Markdown blocks, inline directives and `[text]{…}` spans are rendered inside Obsidian's own text, and `[[wikilinks]]`, math and Mermaid inside containers are Obsidian's. ```` ```smd ```` blocks render in reading view and Live Preview, `.smd` files open as notes, and `smd.css` follows the Obsidian theme in light and dark mode. Settings turn containers, inline directives and `:::agent` blocks (collapsed, expanded, hidden) on and off. A note's raw HTML is never rendered: the engine runs with raw HTML off and its output goes through Obsidian's sanitizer. Live Preview shows the rest of the syntax as source. Install and limitations: [guides/install.md](../guides/install.md#obsidian-plugin) and the [plugin README](../../integrations/obsidian/README.md).

**Use in other tools.** Anything that renders Markdown with [markdown-it](https://github.com/markdown-it/markdown-it) can render `.smd` syntax with the npm package's plugin, `md.use(require('semantic-markdown/markdown-it'))`, styled by `semantic-markdown/smd.css`. It adds rules to the host's own instance and leaves plain Markdown alone; options are in the [package README](../../npm/README.md#markdown-it-plugin). Other tools can call `renderSmd()` from the same package or run `smd export --to html`.

### PDF and printing

Pages from `smd export --to html` (and **Export to HTML**) print well from any browser: **Print → Save as PDF** gives a clean PDF with no extra software. The print stylesheet:

- uses 16 mm × 14 mm page margins (the paper size comes from the print dialog) and always the light palette, with block backgrounds kept;
- leaves out screen-only parts (copy buttons, the tab bar) and **`:::agent` blocks**, which are instructions for AI agents rather than for readers of a printout. `:::human` blocks print;
- prints every tab of a `:::tabs` block, one under the other with its label, and opens collapsed `:::details` and collapsible callouts while printing;
- wraps long code lines and shows wide tables and diagrams in full instead of scrolling;
- keeps headings with what follows them, and avoids breaking callouts, cards, boxes, decisions, risks, API blocks, code blocks, diagrams, images and table rows across pages where they fit on one.

Two utility classes, set with the usual attribute list (no new syntax), control printing:

```text
## Appendix {.page-break}           the heading starts a new page
:::box{.page-break}                 any block can start a new page too
:::card{.no-print} Internal notes   left out of the printout
```

**`smd export plan.smd --to pdf [-o plan.pdf] [--format A4|Letter] [--landscape] [--browser <path>]`** renders the document and prints it to `plan.pdf` (by default next to the document) in A4 (the default) or Letter. It prints with a headless Chromium-based browser, which smd does not bundle (the npm package keeps zero dependencies). It uses the first of:

1. the browser at **`--browser <path>`**, or in the **`SMD_BROWSER`** environment variable (a Chrome, Edge, Chromium or Brave executable; a path that doesn't exist exits with code 2);
2. **Playwright** or **Puppeteer**, if installed: `playwright`, then `@playwright/test`, then `puppeteer`, in the current folder's `node_modules`, next to smd and in the global npm folder (as for `--tokenizer`);
3. an **installed browser** (since 2.3.0): Google Chrome, Microsoft Edge, Chromium or Brave, where they install (Windows: Program Files and the user's app data; macOS: `/Applications` and `~/Applications`; Linux: `google-chrome`, `chromium`, `microsoft-edge` or `brave-browser` on the `PATH`). If one won't start, the next is tried.

Edge comes with Windows, so usually there is nothing to install. Otherwise install one of the browsers, or a package:

```bash
npm install --save-dev playwright && npx playwright install chromium   # or:
npm install --save-dev puppeteer
```

With none of them, `smd export --to pdf` exits with code 2 and suggests the browser route above. The message on success names the browser: `Wrote plan.pdf (printed with Google Chrome)`. An installed browser runs headless with a throwaway profile, driven over the DevTools protocol on a pipe; it prints the same page, with the same paper size and margins, as Playwright does.

**In the editors:** **Semantic Markdown: Export to PDF** in VS Code (settings `smd.export.browserPath`, `smd.export.pdfFormat`, `smd.export.pdfLandscape`) and **Export Semantic Markdown to PDF** in the JetBrains plugin (**Settings → Languages & Frameworks → Semantic Markdown → Export to PDF**) find a browser the same way.

It waits until the page has finished rendering: the runtime sets `data-smd-ready` on `<html>` once Mermaid diagrams are drawn and fonts are loaded (after 60 s it prints anyway, with a warning). So **diagrams are in the PDF as vector SVG**, and math as KaTeX text. Mermaid and the KaTeX stylesheet still load from the CDN, so diagrams need a network connection. The page is printed from a temporary file beside the document, so relative image paths resolve. Each export creates its own file, with a random name, and removes only that file afterwards, so two exports at once, or a file already there, never clash. PDFs always use the light theme.

**Scripts in the document don't run while it prints.** The printed page has a content security policy that lets only its own runtime and the diagram library run. The document's scripts, event attributes such as `onerror` and `javascript:` links do nothing. Its `iframe` (including `srcdoc`), `object`, `embed`, `meta` and `base` elements are renamed so they do nothing either, since a policy can't stop a `meta` refresh. Styles, images, fonts, ordinary raw HTML, diagrams and math print as before. Since 5.0 Export to HTML and `smd build` pages use the same policy, and there `--no-content-policy` turns it off. PDF export has no such option.

### Word (.docx): `smd export --to docx`

**`smd export plan.smd --to docx [-o plan.docx] [--engine builtin|pandoc] [--reference-doc house-style.docx]`** writes `plan.docx` (by default next to the document), a Word document that Microsoft Word, LibreOffice, Apple Pages and Google Docs (upload it to Drive, then **Open with Google Docs**) open. One of two engines writes it:

1. **[Pandoc](https://pandoc.org/installing.html)** 3.0 or newer, when you have it: at **`--pandoc <path>`**, else the **`SMD_PANDOC`** environment variable, else `pandoc` on the `PATH` (a `--pandoc` or `SMD_PANDOC` path that doesn't exist exits with code 2). smd does not bundle it; see [guides/install.md](../guides/install.md#optional-pandoc-for-word-export). Its documents have Word's own equations and syntax-highlighted code.
2. **The built-in writer** (since 2.4.0), otherwise: smd writes the `.docx` itself, so Word export works with nothing to install. The message names it: `Wrote plan.docx (written by the built-in writer)`.

**`--engine builtin`** or **`--engine pandoc`** picks one (`pandoc` without Pandoc exits with code 2 and an install link). Before 2.4.0 a missing Pandoc was an error; now it means the built-in writer, and anyone with Pandoc gets the same file as before.

**In the editors:** **Semantic Markdown: Export to Word (.docx)** in VS Code (command palette and editor context menu; settings `smd.export.docxEngine` and `smd.export.pandocPath`) and **Export Semantic Markdown to Word (.docx)** in the JetBrains plugin (editor right-click menu or **Tools**; **Settings → Languages & Frameworks → Semantic Markdown → Export to Word**) choose the engine the same way.

With Pandoc, smd renders the document as for the preview, reshapes the HTML into a form Pandoc's HTML reader maps well to Word (the library's `smdToPandocHtml`), and runs `pandoc -f html -t docx` on it, with the document's folder as the place to find images. The built-in writer works from the same document tree as the Confluence and Notion exports. Either way, the Word document follows the printout:

| In the document | In Word |
|---|---|
| Front matter | `title` → the Title, `summary` → the Subtitle, `owners` → authors, `tags` → keywords (document properties); status, version, `updated` and audience are the first paragraph; `toc: true` adds a table of contents |
| Headings, lists, tables, links, images, `==marks==` | Word's own; links between sections and to figures (`:ref`) are internal links |
| Callouts, decisions, risks | Block quotes, starting with the title in bold ("Warning: Breaking change"), the decision's status, date and owner, or the risk's impact and likelihood |
| `:::details`, collapsible callouts, cards, boxes, columns, `:::human` | Expanded: the title in bold, then the content |
| `:::tabs` | Each tab as a heading one level below the current section, then its content |
| `:::figure` | A Word caption ("Figure 1: …", localized); a table figure's caption is the table's caption |
| `[^1]` footnotes | Real Word footnotes |
| `$…$`, `$$…$$`, math fences | Word equations (from the TeX) |
| Code blocks | Code with Pandoc's syntax highlighting; titles in bold above |
| Mermaid diagrams | Their source as a code block (Pandoc can't draw them; export to HTML or PDF for the picture) |
| Tasks | ☐ / ☑ before the text; done tasks drop "overdue" |
| `:badge`, `:priority`, `:status` | Bold text: **[Shipped]**, **[P1]**, **On track**; `:progress` its percentage, `:metric` value, label and change, `:kbd` code |
| `[text]{…}` | Bold, italic, underline, strikethrough and monospace are kept; colours, backgrounds and sizes are dropped |
| `:::agent` | Left out, as in print (`.no-print` blocks too) |

The built-in writer differs where Pandoc does more, or less:

| In the document | Built-in writer |
|---|---|
| Front matter | `title` → the Title and the document's title property; status, version, `updated`, summary, owners and tags are the first paragraphs; no table of contents |
| Callouts | A bar in the callout's colour and a tint, under the title in bold and colour |
| Decisions, risks, cards, `:::details`, tabs, API blocks | Expanded under their title in bold, with a bar on the left |
| Images | Embedded when they are PNG, JPEG or GIF files beside the document (or `data:` URIs), at their size up to the width of the page; images on the web are links; others keep their alt text. Each one it can't embed is a warning |
| `$…$`, `$$…$$`, math fences | The TeX, in Cambria Math italics (Pandoc writes Word equations) |
| Code blocks | Monospaced on a grey background, no highlighting; titles in bold above |
| `:badge`, `:priority`, `:status` | Bold text on their colour |
| `[text]{…}` | Bold, italic, underline, strikethrough, monospace, colours and backgrounds are kept; sizes are dropped |
| `:::figure` | The caption as a paragraph below ("Figure 1: …") |

Styles come from Pandoc's default template, or the built-in writer's (Calibri 11 pt, with the same style names: "Heading 1", "Body Text", "Block Text", "Source Code", "Verbatim Char"…). **`--reference-doc`** takes a `.docx` whose styles to use instead (fonts, heading colours, "Block Text" for quotes, "Image Caption" and "Table Caption"), for example one made with `pandoc -o custom-reference.docx --print-default-data-file reference.docx` and edited in Word; it works with both engines. `--lang <tag>` sets the language of the labels for documents without `lang:`, as for `--to html`.

**`--html-only`** writes that HTML instead (to `-o` or stdout), to run Pandoc yourself or with other options: `smd export plan.smd --to docx --html-only -o plan.html`, then `pandoc plan.html -f html -t docx -o plan.docx` in the document's folder. The HTML has no scripts, classes or styles beyond what Pandoc reads.

### Accessibility

Rendered pages (the preview, `smd export --to html`, `smd build` sites and `smd risks --html`) aim at WCAG 2.2 AA:

- **Contrast:** text has at least 4.5:1 against its background, and focus rings and status dots 3:1, in the light and the dark theme. Named colors, badges, pills, callouts, due dates and risk matrix bands are checked by a test that reads the colors from `smd.css`.
- **Keyboard:** every control has a visible focus ring. Tabs follow the WAI-ARIA tabs pattern: Tab enters the tab list, **←/→** move between tabs (wrapping), **Home/End** jump to the first and last, and the panel is next in the Tab order. Collapsibles (`:::details`, collapsible callouts, `:::agent`) are native `<details>` and open with **Enter** or **Space**. Copy buttons appear on keyboard focus and announce "Code copied". Code blocks, tables and diagrams that scroll sideways can be focused and scrolled with the arrow keys. Sites have a "Skip to content" link, and **Escape** closes the sidebar menu (back to its button) and the search results.
- **Screen readers:** pages declare their language (`lang="en"`, or the document's `lang:`; see [Localized labels](#localized-labels)) and use `main`, `header` and named `nav` landmarks. Task checkboxes are named by their text, table header cells have `scope`, progress bars have a name and value, and status dots are hidden behind their text. Meaning carried by color also comes in words: a callout with its own title starts with its type ("Warning:"), overdue dates say "overdue" (and due-soon dates "due soon" to screen readers), and metric deltas say "up, good". Search announces the number of results.
- **Images and diagrams:** `![alt](../…)` becomes the image's alt text; an empty alt marks a decorative image. Name a Mermaid diagram with `accTitle:` and `accDescr:` lines, which Mermaid turns into the SVG's title and description. Without `accTitle`, the page names the diagram after the caption of the `:::figure` around it, then after the diagram's own title, and otherwise calls it "Diagram". Without `accDescr`, its source is its description. The hint `mermaid/acc-title` points out diagrams that would only be called "Diagram". Math is rendered with MathML for screen readers.
- **Motion:** with the system's "reduce motion" setting, transitions and smooth scrolling are turned off.

## 17. CLI reference

```text
smd read <file> [--max-tokens <n>]                   one call for agents: the whole agent view if it fits n tokens
                 (default 2000), else the outline and how to read sections with smd agent --section
smd outline <file> [--related] [--compact] [--tokenizer <name>]  sections, line ranges, token costs, markers; --related adds related docs; --compact as smd read returns it
smd agent <file> [--section "<heading>"]… [--exact] [--brief] [--embed] [--no-includes] [--no-lines]
                 [--max-tokens <n>] [--tokenizer <name>]   fit the view into n tokens; exact counts
                 --no-includes: a pointer per :::include instead of the included text
                 --included-instructions off: a pointer per :::agent block of an included file
                 --evidence: the evidence of each requirement shown, in full
smd agent <file> --view <name> [--inspect] · --views   an author's task view, or the list of them
smd tasks <files|dirs> [--all] [--mine @name] [--order priority|deps] [--json]
smd tasks <files|dirs> [--all] [--mine @name] --csv [-o tasks.csv]                 spreadsheet export
smd tasks <files|dirs> [--all] [--mine @name] --gantt [--smd] [--title "…"] [-o <file>]   Mermaid Gantt chart
smd risks <files|dirs> [--status <list>] [--owner @name] [--all] [--json] [--html] [-o <file>]   risk register
smd issues <files|dirs> [--repo owner/name] [--apply] [--create] [--close] [--label <name>]… [--json]
                 sync tasks with GitHub Issues via gh: a DRY RUN that changes nothing unless --apply
                 (see "Sync with GitHub Issues" in section 5)
smd query "<selector>" <files|dirs> [--json] [--titles] [--brief] [--no-lines] [--constraints]   blocks by type, attributes and place
smd query "<selector>" <files|dirs> --follow <types|kinds|*> [--direction out|in|both] [--depth 1-3]   and what they link to
smd trace <files|dirs> [--uncovered] [--json]      each requirement: status, coverage, task claims, evidence, acceptance
smd review <files|dirs> [--all] [--json]           open comments and suggestions, and which are stale
smd review comment|suggest|answer <file> <id> --text "…" --by @name     add a review block
smd review accept|reject|withdraw|resolve|reopen|rebase|incorporate <file> <item> --by @name [--reason "…"]
smd updates <file> --since <commit|tag|branch|rev:<revision>> [--json]   feedback that changed since a checkpoint
smd rev <file> <id>… [--json]                                            a block's revision for rev=
smd diff <old.smd> <new.smd> [--json] [--brief] [--no-lines] [--exit-code]          sections that changed
smd diff <files|dirs> --since <git-ref> [--json] [--brief] [--no-lines] [--exit-code]
smd merge --install [--dir <repo>] [--command "<cmd>"]   block-aware Git merge driver for *.smd (below); --uninstall removes it
smd merge <ancestor> <current> <other> [<marker-size>] [<path>]   what Git runs: smd merge %O %A %B %L %P
smd meta <file> [--no-diagnostics]                   JSON: front matter, outline, tasks, decisions, risks, agent blocks
smd index <files|dirs> [-o catalog.json] [--compact] JSON catalog of every document, for agent routing
smd decisions <files|dirs> [--status <list>] [--owner @name] [--json] [--md] [-o <file>] [--title "…"]   decision log, ADR index
smd report <files|dirs> --since <date|git-ref> [-o report.smd] [--title "…"] [--today YYYY-MM-DD]   draft a status report
smd validate <files|dirs> [--json] [--fix] [--strict] [--config <file>] [--no-mermaid] [--stale-after <days>]
smd validate <files|dirs> --format github [--summary <file>] [...]   GitHub annotations (section 15); --summary appends a job summary
smd fmt <files|dirs> [--check] [--stdout]           format in place; --check exits 1 on unformatted files
smd migrate <files|dirs> --to 2 [--dry-run | --check] [--json] [--no-verify] [--keep-typography] [--link-domains] [--quote-variables]
                 migrate to spec v2 (below); --dry-run reports the plan, --check exits 1 when something needs it
smd export <file> --to <format> [-o <file>] [--lang <tag>] [--comments]   one export command (section 16); -o's extension
                 (.html, .md, .pdf, .docx) picks the format when --to is missing
smd export <file> --to html [-o out.html] [--no-content-policy] [--today YYYY-MM-DD]   standalone page, with a print stylesheet, under a content policy
smd export <file> --to md [-o out.md]               plain GitHub-flavored Markdown
smd export <file> --to pdf [-o out.pdf] [--format A4|Letter] [--landscape] [--browser <path>]   PDF; an installed Chrome, Edge, Chromium or Brave, or Playwright/Puppeteer
smd export <file> --to docx [-o out.docx] [--engine builtin|pandoc] [--pandoc <path>] [--reference-doc <file.docx>] [--html-only]   Word; Pandoc if installed, else built in
smd export <file> --to confluence|notion [-o <file>]   Confluence storage format or Notion API blocks
                 older names, still working: smd render (--to html), smd to-md, smd pdf, smd docx
smd build <dir> [--out site] [--title "…"] [--base /docs/] [--url https://…/] [--image <url|path>] [--md] [--clean] [--comments] [--no-content-policy] [--today YYYY-MM-DD]
                 static docs site: pages, sidebar, search, backlinks, dashboard (section 16)
smd from-md <file.md> [-o out.smd]
smd from-md <file.md> --from madr|spec-kit [-o out.smd] [--today YYYY-MM-DD]   import a MADR decision record or a Spec Kit tasks.md
smd init <file> [--template <name>] [--title "…"]
smd init --agent claude|cursor|copilot|agents [--dir <project>]   set up an agent in a project: skills or rules,
                 .smd/smd.cjs, the MCP server config and the AGENTS.md snippet (re-run to update; MCP configs are merged)
smd templates
smd savings <files|dirs> [--json]   tokens saved, as a number and a percentage, per full read of every
                 document: raw file vs agent view vs --brief
smd skills install [--dir <path>] [--global] [--only reader|writer]
smd mcp [--root <dir>] [--allow-write] [--allow-suggest] [--legacy-tools] [--included-instructions off]   MCP server over stdio (tools below)
smd lsp [--stdio]                                    language server over stdio for other editors (below); also smd-language-server
smd skills install --target cursor,copilot,agents [--dir <project>]   rules for other agents + .smd/smd.cjs
smd --version
```

`validate` and `fmt` take any number of files and directories, so Git hooks pass them just the staged files (setups for pre-commit, lint-staged and plain Git hooks are in [guides/install.md](../guides/github-and-ci.md#pre-commit-hooks)). After `--`, every argument is a file, even one whose name starts with `-`.

Options that take a value also take it as `--name=value`. An option the command doesn't read is ignored with a warning on stderr, and a suggestion when a known option is close, so machine output stays parseable; in a later minor release it becomes an error. `smd lsp` accepts any option, since editors pass their own.

**Exit codes** are the same for every command:

| Code | Meaning |
|---|---|
| `0` | Done, or nothing to report |
| `1` | Problems found (validation errors, `--strict` warnings, `fmt --check` or `migrate --check` changes, `diff --exit-code` changes, a query with no match, `trace --uncovered` listing a requirement), or an unexpected error, printed as one line `smd: <message>` (`SMD_DEBUG=1` adds the stack) |
| `2` | Usage error: an unknown command, a missing or wrong argument, a file argument that is missing or is a folder, or a path given to `smd validate` that doesn't exist |

Machine output (`--json`, `--format github`, CSV) goes to stdout and messages go to stderr, whatever the exit code.

### Migrating to spec v2: `smd migrate`

`smd migrate <files|dirs> --to 2` migrates each document so that it means the same under spec v2 (`smd: 2`, Semantic Markdown 2.0) as it does today, and `--dry-run` reports what it would change: closing fences with their container's colon count, duplicate attributes collapsed, hidden container title text removed, `$$` delimiters on their own lines, `{}` and bare `{word}` after headings removed, quoted attribute values written with spec v2's `\\` escapes, literal unknown `:name[…]` escaped, include sections by the heading's id, a note naming each included file whose text spec v2 reads differently, enumerated values in the vocabulary's case, and `smd: 2`. The steps, and which RFC proposal each follows, are in [reference/spec.md §10.1](spec.md#101-migrating-to-spec-v2). Unlike `smd fmt`, it changes text, so it is a command of its own.

```text
docs/plan.smd: 2 changes and 1 note to migrate from smd: 1 to spec v2

  Closing fences (proposal 3; v1 rendering kept):
    Spec v2 pairs a closing fence with the innermost open container that has as many colons (proposal 3). …
    line 15
      - ::::
      + :::

  Typography (proposal 8; v2 meaning kept):
    line 23, note: … The typographer changes 4 places today (4 quotes), on line(s) 23. Run with --keep-typography …
```

Without `--dry-run` it writes (since 2.0; 1.10 only reported), carefully:

- Only `.smd` files, and only those whose plan changes something: a document that already says `smd: 2` has nothing to migrate, so running it again changes nothing. A file argument that isn't `.smd` stops the command before anything is written.
- Each file whole or not at all: the migrated text goes to a temporary file in the same folder, which is renamed over the file. Line endings, and a missing newline at the end, stay as they are. A file that can't be written is left as it was and named on stderr.
- Never through a symbolic link that leads outside the files and folders given (a link inside them writes the file it leads to, once).
- It prints each file it writes, with the notes the plan leaves to you (typography left off, a link in the title, a value shown as written …), then a summary:

```text
docs/plan.smd: migrated to spec v2 (2 changes, 1 note)
  line 23, note: Typography: Spec v2 turns the typographer off … Run with --keep-typography …

3 files checked: 1 migrated to spec v2 (2 changes).
1 note to follow up: see them under each file.
Verified: nothing is left to migrate, and spec v2 renders each file as v1 rendered it, apart from what the notes and v2-meaning steps say (typography).
Review the changes (git diff) before you commit them.
```

- Then it checks each file it wrote (`--no-verify` skips it): it reads the file back, plans it again (nothing may be left), and renders it with the v2 rules to compare with the original rendered with the v1 rules. A difference that no note or v2-meaning step explains is a warning on stderr, not a failure. Text that an `:::include` brings in is read with the including document's rules, so the plan notes each include whose text spec v2 shows differently, naming the included file to migrate too, and the summary names those files: `Verified: nothing is left to migrate, and spec v2 renders the text of each file as v1 rendered it. The text included from docs/parts/terms.smd renders differently: see the notes, and migrate it too.`
- `--check` writes nothing; it lists the files that need migrating and exits 1 if there are any, as `smd fmt --check` does, for CI. `--dry-run` reports the plan and writes nothing.
- `--json` (with `--dry-run` or `--check`) prints the plan: per file, each step's `kind`, `proposal`, `keeps` (`v1`: v1 rendering unchanged; `v2`: the v2 meaning kept), 0-based `line` and `endLine`, `before`, `after`, `reason` and `note`, and the migrated text as `result`.
- `--keep-typography` adds `typography: true` where the typographer changes text, to keep curly quotes and dashes under v2, which turns them off; `--link-domains` writes bare domains linked today as Markdown links to the same address (`[example.com](http://example.com)`), so spec v2, which links only GFM autolink literals, shows them as v1 does; `--quote-variables` quotes front matter values shown other than as written (`version: 2.10`). Without them, each is a note.
- Exit codes: writing, 0 when done or nothing needs migrating, 1 when a file could not be written (or a link leads outside the paths given); `--dry-run` and `--check`, 0 when nothing needs migrating and 1 when something does; 2 on a usage error (`--to` other than 2, an unknown option, `--json` without `--dry-run` or `--check`, a file that isn't `.smd`, or no files).
- In VS Code, **Semantic Markdown: Preview Migration to Spec v2** shows the report for the current file in an output panel, with an **Apply** button; **Semantic Markdown: Migrate to Spec v2** applies the plan to the open document as one edit, which Undo reverts, saves nothing, and shows the notes in the output panel.

### Document catalog: `smd index`

`smd index docs/ -o docs/catalog.json` writes one JSON entry per document, so an agent can choose what to read across many documents without opening any of them:

```json
{
  "format": "smd-index",
  "version": 1,
  "smd": 2,
  "generator": "smd 2.4.0",
  "documents": [
    {
      "path": "docs/api-orders.smd",
      "smd": 1,
      "title": "Orders API",
      "summary": "Create, fetch and cancel orders. …",
      "status": "approved",
      "owners": ["@api-team"],
      "tags": ["api", "reference", "orders"],
      "audience": null,
      "updated": "2026-09-24",
      "related": [],
      "tokens": { "file": 748, "agent": 562 },
      "counts": {
        "openTasks": 0, "doneTasks": 3, "overdueTasks": 0, "decisions": {}, "risks": 0, "openRisks": 0,
        "questions": 0, "apis": 3, "diagrams": 0, "agentInstructions": 1
      },
      "sections": [
        { "level": 2, "text": "Endpoints", "id": "endpoints", "line": 24, "endLine": 45, "tokens": 188 }
      ]
    }
  ]
}
```

- `path` is relative to the working directory, with `/` separators. Documents are sorted by path.
- Each entry's `smd` is its document's spec version (1 or 2); the catalog's own `smd` is the newest spec version the tool knows (2 since 2.0), and `generator` the tool's version.
- `title` comes from front matter, else the first `#` heading, else the file name. Missing metadata is `null` or `[]`.
- `tokens.file` is the raw file, `tokens.agent` the full `smd agent` view. Each section's `tokens` is what `smd outline` shows for it (subsections included). `line` and `endLine` are zero-based, as in `smd meta` and `smd query --json`. Since 6.0.0 a section marked `{agent=skip}` (with its subsections) is not listed, and the counts leave out what it and every `:::human` block hold; older catalogs may still carry `"agent": "skip"`.
- `counts.decisions` groups decisions by status. `openRisks` counts risks whose status is not `mitigated` or `closed`. `agentInstructions` counts `:::agent` blocks. `questions` counts every `:::question`, or only the open ones once a question of the document uses the lifecycle. `tags` counts the requirements, constraints, acceptance blocks, assumptions and evidence a document has, and is left out when it has none.
- The output has no timestamps, so a committed catalog only changes when documents do. `overdueTasks` depends on the date: pass `--today YYYY-MM-DD` to pin it.
- `--compact` prints one line instead of indented JSON.

How an agent routes with it: read the catalog, pick documents by `summary`, `status`, `tags`, `owners` and counts (for example skip `deprecated` documents, or look for open risks), check the reading cost in `tokens.agent`, then run `smd outline <file>` or go straight to `smd agent <file> --section "<id>"`.

### MCP server

`smd mcp` serves the reading commands to any Model Context Protocol client (Claude Code, Cursor, VS Code, Claude Desktop) over stdio, so agents can use them without a shell:

| Tool | Arguments | Same as |
|---|---|---|
| `read` | `file`, `sections?[]`, `exact?`, `brief?`, `mode?` (`auto`, `outline` or `full`), `maxTokens?` | `smd read`: by default the whole agent view when it fits `maxTokens` (2,000), else the outline; `sections` reads only those sections (`exact` matches only an id or a whole heading), `outline` and `full` force one |
| `tasks` | `paths[]?`, `all?`, `mine?` | `smd tasks` |
| `query` | `selector`, `paths[]?`, `brief?`, `titles?` | `smd query` |
| `validate` | `paths[]?` | `smd validate --json` |

These four are what `tools/list` shows (under 500 tokens with the server's instructions). The tools of earlier versions, `outline` (`file`), `section` (`file`, `sections[]`, `brief?`) and `agent` (`file`, `brief?`, `includeHuman?`, ignored since 6.0.0), still answer when called, and `smd mcp --legacy-tools` lists them again. They are still served in 3.x.

With `--allow-write`, three tools change documents. Each checks the result with the validator and stays inside the root:

| Tool | Arguments | Does |
|---|---|---|
| `check_task` | `file`, `line`, `done?`, `text?`, `revision?` | Ticks the task on that line (`done: false` unticks it) |
| `set_status` | `file`, `status`, `revision?` | Sets the front matter `status` |
| `add_decision` | `file`, `section`, `title`, `status?`, `owner?`, `body`, `revision?` | Appends a `:::decision` block at the end of the section |

With writes on, `read` ends with `[revision …]`, a hash of the file as read. Pass it back as `revision` and the tool refuses, writing nothing, if the file changed since. Writes check the result with the folder's rule config and Mermaid, and go through a temporary file that replaces the original.

With `--allow-suggest`, one tool proposes changes without making them. The default tool list doesn't change.

| Tool | Arguments | Does |
|---|---|---|
| `suggest` | `file`, `id`, `text`, `revision`, `title?`, `author?` | Inserts a `:::suggestion` for the block with that id, with the block's revision, written by `author` (default `@agent`), for a person to accept or reject with `smd review`. It refuses when the file changed since the `read` that gave `revision`, or when the suggestion would add validation errors |

Paths are relative to `--root` (default: the current folder). Paths outside it are refused, and only `.smd` files are read; without `--allow-write`, nothing is written. Register it with, for example:

```bash
claude mcp add smd -- npx -y -p semantic-markdown smd mcp
```

Cursor, VS Code and Claude Desktop settings: [reference/agents.md](agents.md#mcp-server).

### Language server

`smd lsp --stdio` (also installed by the npm package as `smd-language-server`) brings the extension's editing features to Neovim, Helix, Zed and any other Language Server Protocol client. It needs no dependencies and speaks LSP over stdio:

| Feature | LSP method |
|---|---|
| Problems as you type (same rules and config files as `smd validate`, Mermaid syntax errors included) | `textDocument/publishDiagnostics` |
| Quick fixes (the `fix` of each problem that has one) | `textDocument/codeAction` |
| Outline: headings as a tree, decisions, risks and APIs in their section | `textDocument/documentSymbol` |
| Symbol search across the workspace's `.smd` files | `workspace/symbol` |
| Hover: blocks, inline directives, link and embed previews, and the block an id names with its evidence | `textDocument/hover` |
| Completion: blocks, attributes, front matter, directives, languages, link paths and anchors | `textDocument/completion` |
| Go to definition for links, anchors and block ids (`verifies=R1`, `:ref[spec.smd#R1]`) | `textDocument/definition` |
| Find references for headings and block ids across the workspace's `.smd` files | `textDocument/references` |
| Rename a heading or a block id, with every link, id attribute, `:ref` and `:depends` that names it | `textDocument/rename`, `textDocument/prepareRename` |
| Formatting (as `smd fmt`) | `textDocument/formatting` |

Positions are UTF-16 columns, as LSP specifies (UTF-8 or UTF-32 when the client offers only those). Setups for Neovim, Helix and Zed: [guides/editors.md](../guides/editors.md).

### Syntax highlighting with Tree-sitter

Editors that highlight with Tree-sitter (Neovim, Helix, Zed, Emacs 29+) can use the grammar in [`integrations/tree-sitter-smd`](../../integrations/tree-sitter-smd). It highlights front matter, `:::` containers with their names, attributes and titles, inline directives, `[text]{…}` spans, `==highlight==`, `$math$` and `$$` blocks, `{{variables}}`, footnotes, task boxes and `{#id}` attribute lists, and folds containers, code, math and front matter. Known container and directive names (from `spec.ts`) are highlighted differently from unknown ones, which still parse. The grammar parses only the `.smd` syntax: the rest of each document is injected into the editor's own Markdown grammars, the front matter into YAML, math into LaTeX and fenced code into its language. Fenced code and math stay opaque, so a `:::` inside a code block never ends a container. Since 2.0.2 it reads each document with the rules of its spec version, as the renderer does: in an `smd: 2` document, closing fences pair by colon count, `$$` math opens and closes only on lines that are just `$$`, and directive names are read in any case ([the grammar's README](../../integrations/tree-sitter-smd/README.md#spec-versions)). Setup for each editor: [the grammar's README](../../integrations/tree-sitter-smd/README.md#editor-setup) and [guides/editors.md](../guides/editors.md#syntax-highlighting-with-tree-sitter).

### What changed: `smd diff`

`smd diff` shows an agent only what changed in a document, so it can catch up without rereading it. Compare two files, or each `.smd` file with its version at a Git commit, branch or tag:

```bash
smd diff docs/plan-v1.smd docs/plan.smd
smd diff docs/ --since HEAD~5          # also lists files added and deleted since
smd diff docs/plan.smd --since main --json
```

```text
docs/plan.smd: changed since HEAD~5

Front matter:
  status: draft → accepted

[changed L41-47]
### Rollout  [L41]
Ship to 10% of EU traffic first, then 50%.

[renamed from "Objectives" L12-20]
## Goals  [L12]

[removed: ## Open questions, was L60-66]
```

- Sections are matched by heading id, then by content, so a renamed heading is a rename, not a removal and an addition.
- A change is shown in the smallest section that contains it (a heading up to the next heading), so unchanged subsections stay out. Content before the first heading counts as a section.
- Only changes an agent can see count: styling, comments and `:::human` content don't. Since 6.0.0 a section marked `{agent=skip}` is not listed at all, in either version.
- Line refs point into the new version. stderr shows the token cost against the full agent view.
- `--json` gives front-matter changes and sections (`change`, `heading`, `level`, `id`, `line`, `endLine`, `oldLine`, `oldEndLine`, `oldHeading`, `text`). The exit code is 0; with `--exit-code` it is 1 when something changed.

### Collaborating on .smd

A `.smd` file is plain text, so people and agents collaborate on it the way they do on code. The plan behind this section is [rfcs/collaboration.smd](../rfcs/collaboration.smd).

**Git, with `smd merge`.** Git's line merge conflicts when two branches edit neighbouring lines, even in different blocks: two items of one list, two rows of one table, two front matter keys, a heading and the paragraph under it. `smd merge` is a Git merge driver that resolves those. Set it up once per clone:

```bash
smd merge --install            # or: smd merge --install --dir path/to/repo
git add .gitattributes && git commit -m "Merge .smd files by block"
```

`--install` writes `merge.smd` to the repository's local Git config (`.git/config`, never your global config) and adds `*.smd merge=smd` to `.gitattributes`. The `.gitattributes` line is committed, but it runs nothing by itself: the driver command lives in each clone's own config, so cloning a repository can't make anyone run it, and every clone runs `--install` once. The driver line runs the CLI file that did the install with `node`, by its absolute path (`node "/path/to/smd.cjs" merge %O %A %B %L %P`), so it works from the skills bundle, an npm install or a checkout. If that file moves (an npm upgrade to another folder, an `npx` cache that is cleared), run `--install` again, or pass `--command smd` to run the `smd` on your PATH. Running it again is safe, and `smd merge --uninstall` removes both.

What it does on each merge of a `.smd` file:

- It runs Git's own merge (`git merge-file`) first. When that is clean, its result is written unchanged, byte for byte.
- Only when Git leaves conflicts does it merge by blocks: front matter keys, list items (at any level), table rows, a container's opening line, children and closing line, and other blocks. A block only one side changed comes from that side as written; the same change on both sides is taken once. Front matter merges key by key, keeping comments and order, and an `updated:` date changed on both sides takes the later date.
- Where both sides changed one block differently, it leaves conflict markers inside that block only (with your `merge.conflictStyle`, `diff3` included). Exit code 1 tells Git the file still needs resolving.
- Lines neither side changed stay exactly as they were, line breaks included (LF, CRLF or mixed). It never reformats or realigns a table, so a merged table may fail `smd fmt --check` until you run `smd fmt`.
- When it is unsure (the versions are read with different spec versions, the file isn't UTF-8, or the merged blocks would read differently, such as a container fence one side removed), it leaves Git's own conflicts.

Limits: the driver runs wherever Git merges locally (`git merge`, `git rebase`, `git cherry-pick`, `git pull`, agents working in branches or worktrees). GitHub's merge button and other server-side merges don't run custom merge drivers: resolve such a pull request locally, or merge the base branch into it locally first. `smd diff --since <ref>` (above) shows what changed after a merge.

**Live Share.** VS Code Live Share co-edits `.smd` files like any text file: cursors, following and the preview on the host. The Block Editor writes every change as an ordinary text edit, so edits from the Block Editor should reach the other participants too. On a guest, includes, code embeds and images may not render yet, because the shared file is not on disk there (phase 2 of the RFC).

**Agents.** Agents edit `.smd` files with their own file tools, or through `smd mcp --allow-write` (`check_task`, `set_status`, `add_decision`, each changing only its own lines), or propose changes for a person with `smd mcp --allow-suggest` and `smd review suggest` ([below](#review-comments-and-suggestions-smd-review)). Parallel agents in separate branches or worktrees merge with `smd merge` like people do, and `smd diff --since` lets an agent catch up on what others changed without rereading whole documents.

### Review comments and suggestions: `smd review`

People and agents review a document inside it. A comment or a suggestion is a block after the block it is about, named by that block's id and written against its revision, so a reviewer sees when the text changed under a remark.

```markdown
:::requirement{#R1 status=accepted} The cache keeps results for 10 minutes
Pricing pages use the same cache.
:::

:::comment{for=R1 author=@maya date=2026-11-06 rev=69a84ed3b073} Too long?
Pricing changes hourly, so 10 minutes may show stale prices.
:::

:::suggestion{for=R1 author=@agent date=2026-11-06 rev=69a84ed3b073} Shorter cache
The cache keeps results for 5 minutes, and pricing pages bypass it.
:::
```

- **Target and revision.** `for` names the target by its id, and the target may be a heading, a task or a container. `rev` is the target's revision, a 12-digit hash of its text that leaves out attributes, nested comments, suggestions and evidence ([spec §3.10](spec.md#310-review-comments-and-suggestions)). When the target's text changes, an open item is **stale**. The tools show it as stale and refuse to accept a stale suggestion until someone rebases it.
- **States.** A comment is `open` or `resolved`, and `kind` is `remark` (the default), `correction` or `answer`. A suggestion is `open`, `accepted`, `rejected` or `withdrawn`. A closed item stays in the file, with `by`, `on` and, for a rejected or withdrawn suggestion, `reason`.
- **Preview and Block Editor.** An open item is a review box with its author, date, kind and target, and a "stale" pill when stale. A closed one is a one-line record you can open.
- **Agent view.** Open items in a compact form, `<comment for="R1" author="@maya" kind="remark" stale="true" current-rev="…">`. Closed ones are left out and counted on one line that names the `smd query` that lists them. Answers stay with their question.
- **Exports.** `smd export` (every format), `smd to-md` and `smd build` leave review blocks out, and the site's search index too. `--comments` keeps them.
- **Query.** `smd query "comment[stale=true]"`, `"suggestion[status=open]"`, `"comment[kind=answer]"`. Each item has its attributes, its defaults and `stale`.

**The commands.** Each step is its own command. It takes `--by @name`, records `on` as today (or `--today YYYY-MM-DD`), changes only the lines it must, keeps the file's line endings and never formats.

```bash
smd review docs/                                         # open items, their targets, and which are stale
smd review docs/plan.smd --all --json                    # closed items and answers too, as JSON
smd review comment docs/plan.smd R1 --text "Too long?" --by @maya [--title "…"] [--kind correction]
smd review suggest docs/plan.smd R1 --text "The cache keeps results for 5 minutes." --by @maya
smd review accept docs/plan.smd 18 --by @maya            # an item by its {#id} or the line it opens on
smd review reject docs/plan.smd 18 --by @maya --reason "Too aggressive"
smd review withdraw docs/plan.smd 18 --by @agent --reason "Superseded by S4"
smd review resolve docs/plan.smd 14 --by @maya
smd review reopen docs/plan.smd 14 --by @maya
smd review rebase docs/plan.smd 18 --by @maya            # shows the target's text now, records its revision
smd review answer docs/plan.smd Q1 --text "Visa and Mastercard only." --by @bo
smd review incorporate docs/plan.smd Q1 --by @maya
```

```text
docs/plan.smd:14: comment (remark) for R1 [stale], @maya, 2026-11-06 — Too long?
docs/plan.smd:18: suggestion for R1, @agent, 2026-11-06 — Shorter cache
```

| Command | Does |
|---|---|
| `comment`, `suggest` | Adds a comment, or a replacement for the body, after the target, with `for`, `author`, `date` and the target's `rev` |
| `accept` | Replaces the target's body with the suggestion's and records `accepted`. Refused when the suggestion is stale or has no `rev` |
| `reject`, `withdraw` | Records `rejected` (with an optional `--reason`) or `withdrawn` (with a required `--reason`). `withdraw` also takes a question |
| `resolve`, `reopen` | Records a comment as `resolved`, or sets an item, or a question, back to `open` |
| `rebase` | Prints the target's text now and records its revision, so a person re-accepts a stale item on purpose |
| `answer`, `incorporate` | Adds a `kind=answer` comment after a question and sets it to `answered`, then later to `incorporated` |

A list exits 0. A step that is refused (a stale suggestion, an unknown item, the wrong state) writes nothing and exits 1 with the reason. A usage error, such as a missing `--by` or `--text`, exits 2.

**Block Editor.** An open suggestion shows **Accept** and **Reject**, or **Rebase** instead of Accept when it is stale or has no `rev`. An open comment shows **Resolve**. Each runs the same step as `smd review`, as one undoable edit. They record your name from the setting `smd.review.author` (`@maya`). When it is empty, the editor asks once and keeps the answer there.

**Agents.** `smd mcp --allow-suggest` adds one tool, `suggest`, that inserts a suggestion with the target's revision for a person to accept or reject ([MCP server](#mcp-server)). It never edits content.

**Validation.** `review/for` (no target), `review/stale`, `review/rev` (no revision, a hint), `review/open` (a hint, and an error in a document with `status: approved`) and `review/transition` (a closed item without `by` and `on`). Answers are never open or stale.

`.smd` tools 4.0.0 and earlier show comments and suggestions as plain boxes, in the preview and in every export.

### Feedback since a checkpoint: `smd updates`

An agent that read a document before asks what happened to the feedback since, without reading it again.

```bash
smd updates docs/plan.smd --since HEAD~3
smd updates docs/plan.smd --since rev:3f2a9c1b0d4e --json
```

```text
Feedback updates in docs/plan.smd since HEAD~3 (abc1234) (rev:… → rev:…):
- question Q1 answered (open → answered) [L12] · affected: comment (for) [L16], task T3 (depends-on) [L35]
- suggestion S1 for R1 rejected (open → rejected) by @maya on 2026-11-07 [L23] · affected: requirement R1 (for) [L8]
- task "Write the docs" checked [L34] (matched by text)
3 other changed lines, not listed (smd diff docs/plan.smd --since <commit> shows them).
Next checkpoint: --since rev:… or --since 1a2b3c4
Reading these updates records nothing: it is not incorporation, implementation or verification.
```

- **What it lists.** Questions answered, incorporated, withdrawn or reopened. Suggestions added, accepted, rejected, withdrawn or reopened. Comments added, resolved or reopened. Tasks added, removed, checked or reopened. Requirements, constraints, acceptance criteria, decisions, assumptions and evidence added, removed, changed (by their block revision) or with a new status. Each change names the blocks linked to it by `verifies`, `depends-on`, `applies-to`, `supports`, `contradicts` or `for`, as affected.
- **Matching.** Blocks are matched by id. A block without an id is matched by its text and attributes, and the line says "(matched by text)". Other changed lines are counted, never replayed.
- **Content for people.** Since 6.0.0 both versions are compared as agents read them: a change inside a section marked `{agent=skip}` or a `:::human` block is neither listed nor counted. The revisions are those of the whole file, so a `rev:` checkpoint is found as before.
- **Checkpoints.** `--since` takes a Git commit, tag or branch, or `rev:` and the 12-digit revision of the document from an earlier read (the provenance manifest gives it, and so does the MCP `read` tool when writes or suggestions are on). A `rev:` is looked for in the current text and in the file's last 200 commits. The output ends with the next checkpoint to use.
- An unknown checkpoint exits 2 and says how to recover. Read the document in full (`smd read <file> --full`), or pass a Git ref. `--json` gives `since`, `changes`, `otherChangedLines`, `revision`, `next` and `note`.
- Reading the updates records nothing. It is not incorporation, implementation or verification.

### Token budgets and exact counts

Token counts are estimates (characters / 4) unless you pass `--tokenizer`.

**`smd agent <file> --max-tokens <n>`** fits the agent view into a budget, for prompts with a fixed context size. When the view is too big it:

1. condenses it as `--brief` does (diagrams, long code, `:::details` except the `:::agent` and `:::danger` blocks inside them, completed tasks), then
2. leaves out whole sections, least important first, until it fits. Each one is replaced by a pointer that says how to read it:

```text
[section omitted: ## Architecture, L90-L128, ≈231 tokens — smd agent checkout-redesign.smd --section "Architecture"]
[section omitted: ## Rollout, L130-L170, ≈310 tokens, holds warning, question — smd agent checkout-redesign.smd --section "Rollout"]
```

When the section shows a warning or a question, the pointer names them after its tokens, so a budget never hides one silently. A section with a danger is never left out.

| Rule | Sections |
|---|---|
| Never left out | the header (title, front matter, summary), text before the first `##` section, sections with `:::agent` instructions or a danger (a `:::danger` block or CAUTION alert, their own or from a file they include), sections requested with `--section` (and their subsections) |
| Kept longer | sections with a `:::warning` callout (or a WARNING alert), an accepted decision, an accepted, implemented or verified requirement, an unvalidated assumption, a `:::question` or an open task |
| Left out first | everything else; the deepest headings first, then the largest, then the latest. A section is left out after its subsections, and its pointer then replaces theirs |

A section is only left out when its content costs more than its pointer. stderr reports the result, e.g. `[smd] budget 700 tokens: condensed as --brief; omitted 6 section(s): ## Snapshot (≈55), …; now ≈656 tokens.` When even the smallest view is over the budget, smd prints it anyway, ends it with `[budget: ≈437 of 300 tokens, required content does not fit]` (so an agent that never sees stderr still knows), warns on stderr and exits 0. The warning suggests fewer sections only when you asked for some. Without `--max-tokens` the output is unchanged.

**`--tokenizer <name>`** on `smd agent` and `smd outline` adds exact counts next to the estimate (`≈1531 est · 1402 o200k_base tokens`), and `--max-tokens` then counts with it. On `smd read` it decides the routing: the whole view or the outline is chosen by the tokenizer's count, not the estimate. Names: `o200k_base` (GPT-4o and later), `cl100k_base`, `p50k_base`, `r50k_base`. smd has no runtime dependencies, so it uses the [`js-tiktoken`](https://www.npmjs.com/package/js-tiktoken) package only if you have installed it, in your project (`npm install --save-dev js-tiktoken`, run smd from the project folder) or globally (`npm install -g js-tiktoken`). When it is missing, smd says how to install it and exits 2.

These are OpenAI encodings. There is no public tokenizer for current Claude models, so for Claude these counts are approximate too: leave some headroom in a budget.

### Task views

An author can name, in the front matter, what an agent needs to read for a task. The agent then asks for the view by name instead of guessing which sections matter.

```yaml
views:
  implement-r1:
    sections: [Requirements]
    query: "requirement[id=R1]"
    mandatory: [C1]
    optional: [AC1]
    budget: 1500
    evidence: full
    description: Implement R1
```

```bash
smd agent docs/spec.smd --views                    # the document's views
smd agent docs/spec.smd --view implement-r1        # the view (also smd read --view)
smd agent docs/spec.smd --view implement-r1 --inspect
```

```text
# Task views
views: implement-r1
(task view "implement-r1" — sections: Requirements; mandatory: C1)

## Requirements  [L14]
<requirement id="R1" status="accepted"> Reads keep their rules
</requirement>
…
## Rules  [L24]
<constraint id="C1" applies-to="R1" level="must"> No network access
</constraint>

Optional context (pointers, not read):
-> AC1  acceptance  [L19]  §Requirements  (shown in this view)
```

| Key | Value |
|---|---|
| `sections` | headings by text or id, each with its subsections |
| `query` | one `smd query` selector, whose matches are shown |
| `mandatory` | block ids shown in full, with what they need (`depends-on`, `include`, `applies-to`), even in other files of the folder |
| `optional` | block ids listed as one-line pointers with their cost, under "Optional context (pointers, not read)" |
| `budget` | tokens, a number or a string of digits, used as `--max-tokens` |
| `evidence` | `pointers` (the default) or `full`, which shows evidence as `--evidence` does |
| `description` | text for people |

- The view is an agent view. It has the header, the document's agent instructions and dangers, the sections, then the query's matches and the mandatory blocks in document order under their headings. The header shows `views: <names>` instead of the raw map.
- Mandatory content is never left out for the budget and never condensed by `--brief`. Dependencies in other files come under "Dependencies in other files (mandatory, in full)".
- A mandatory id that names nothing, or a dependency that can't be read, is listed under "Unsatisfied requirements of this view", and the view ends with "This view is incomplete". The view is still printed, the command exits 0, and stderr warns.
- `--section`, `--brief` and `--max-tokens` on top of `--view` are the agent's own choices. `--max-tokens` takes the place of the author's `budget`. The provenance manifest (`--provenance`) keeps the author's policy and the agent's choices apart in its `view` field.
- `--inspect` explains the view for people, with what the author selected, what the agent added, the dependencies followed, the pointers, what was left out and why, the budget, and whether it is complete. A view name the document doesn't have exits 1 and lists the names it has.
- The validator checks each view (`views/key`, `views/section`, `views/query`, `views/value`) and the ids in `mandatory` and `optional` (`ref/unknown`, `ref/ambiguous`). The library exports `taskViews`, `findTaskView`, `taskView`, `taskViewProblems`, `formatTaskViewInspection`, `formatTaskViewList` and `TaskViewError`.

## 18. Templates

`smd init docs/x.smd --template <name> --title "…"`. The writer skill starts from the same templates. Since 2.0 they say `smd: 2`: text shows as written (straight quotes; add `typography: true` for curly ones), and only `https://`, `www.` and e-mail addresses are links.

| Template | Sections |
|---|---|
| `prd` | Snapshot (KPIs), Background (agent-skip), Goals, Requirements (`:::requirement` blocks with ids), Design, Decisions, Risks, Rollout (timeline), Open questions, Implementation notes (agent) |
| `adr` | Decision, Context, Options (table), Consequences, Risk, Discussion (agent-skip), Rules (agent) |
| `rfc` | Problem, Proposal (diagram), Detailed design (types, API), Alternatives, Rollout, Open questions, Constraints (agent) |
| `runbook` | Danger box, Symptoms, Triage (steps), Mitigations (tabs), Escalation, History (agent-skip), Automation rules (agent) |
| `api` | Overview, Endpoints (`:::api`), Errors, Changelog (timeline), Rules (agent) |
| `status-report` | Summary (status, progress, KPIs), Done, Next, Risks, Decisions needed |
| `meeting-notes` | Attendees, Decisions, Action items, Notes (agent-skip) |
| `postmortem` | Blameless note, Summary (severity, KPIs), Impact, Timeline, Root cause, Contributing factors (columns), Action items, Decision, Supporting data (agent-skip), Follow-up rules (agent) |
| `release-notes` | Highlights (card), Breaking changes (danger, migration steps), Deprecations (warning), Changes (Added/Changed/Fixed), Upgrade, Known issues, Upgrade rules (agent) |
| `okrs` | Period and overall progress, Objectives with key-result tables (owner, baseline, target, progress, confidence), Initiatives, Risks, Scoring tip, Rules (agent) |
| `onboarding` | Buddy and manager, Start-here tip, Day 1 setup (tasks, steps, code), Week 1, First 90 days (timeline), Key links, People to meet, Team history (agent-skip), Rules (agent) |
| `test-plan` | Scope, Strategy (table), Environments (table), Test cases (acceptance blocks that verify the spec's requirements, `verifies=spec.smd#R1`), Results (table), Entry and exit criteria (columns), Risks, Schedule (timeline), Testing rules (agent). `smd validate` reports `spec.smd` as a missing file until the spec exists beside it |
| `pr-description` | Links and risk, Summary, Changes, Testing, Risk and rollback (warning), Checklist, Screenshots (agent-skip), Review focus (agent) |
| `spec` | Problem, Goals and non-goals, User stories, Requirements (`:::requirement` with ids and priorities), Acceptance criteria (`:::acceptance` with `verifies`), Constraints (`:::constraint{scope=document}`), Open questions, Rules for implementers (agent) |
| `plan` | `related:` the spec; Approach (diagram), Decisions, Risks, Phases (steps), Testing, Open questions, Rules for following the plan (agent) |
| `tasks` | `related:` the spec and the plan; work rules (agent) first, then tasks by phase with requirement, priority, owner and due date, and Done when |

`spec`, `plan` and `tasks` are the spec-driven workflow kit: put them side by side in one folder per feature (`specs/saved-searches/spec.smd`, `plan.smd`, `tasks.smd`), so their `related:` links resolve. How an agent works through them: [guides/spec-driven.md](../guides/spec-driven.md).

## 19. Web playground

A static page that runs the engine in the browser: edit `.smd` on the left, and see five views on the right, updated as you type.

| Tab | What it shows |
|---|---|
| **Preview** | The rendered document with `smd.css` and the page runtime: tabs, copy buttons, KaTeX math and Mermaid diagrams (Mermaid loads the first time a document has a diagram) |
| **Compare with .md** | The preview side by side with the same document as Markdown. One menu picks the document: **Exported** (the default) is what `smd export --to md` writes, and **Unconverted** is the `.smd` text as if the file were renamed to `.md`, so blocks, roles and attributes appear as raw text. The other picks the renderer: **GitHub** (the default) draws alerts, math, Mermaid, task checkboxes, footnotes and `:emoji:` shortcodes as GitHub does and filters raw HTML as github.com does, and **Plain CommonMark** shows the baseline every Markdown tool supports, where alerts are plain quotes with their `[!TIP]` line, math is text, diagrams are code and front matter is hidden. Both are open-source renderers rather than Semantic Markdown's: markdown-it, GitHub alerts, KaTeX, Mermaid and github-markdown-css. The view gets more of the window while it is open |
| **Agent view** | What `smd agent` gives an AI agent, with its token estimate next to the source's |
| **Diagnostics** | `smd validate`'s problems; clicking one selects its range in the editor |
| **Markdown** | The plain Markdown export (`smd export --to md`), with a copy button |

**Copy link** compresses the document into the link, after `#smd=`. That part of a URL is never sent to a server, so sharing needs no backend; links over 8 KB get a warning because some apps cut them off. Opening a link loads its document, and the last draft is kept in the browser. The theme follows the system, or pick light or dark. Below 768 px the editor and the views stack.

The editor is a plain text area: Tab and Shift+Tab indent and outdent (Esc, then Tab, moves focus on), with line numbers. There is no file system, so `:::include` blocks and `file="…"` code embeds show their fallback notes.

Shared documents are untrusted: the preview renders in a sandboxed frame with an opaque origin, under a Content Security Policy that runs only the playground's own scripts and loads nothing remote (not even images). The threat model is in [playground/README.md](../../playground/README.md).

Build it with `npm run build:playground` in `extension/` and open `extension/dist/playground/index.html` (it works from `file://` and from any static host), or unzip `semantic-markdown-playground.zip` from a GitHub Release. The latest release's playground is hosted at [bislink360.github.io/semantic-markdown/playground/](https://bislink360.github.io/semantic-markdown/playground/) (the Pages workflow publishes it from `main`, next to the homepage).
