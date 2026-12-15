# Semantic Markdown (.smd) for VS Code

> **Formerly Styled Markdown** (`bislink360.styled-markdown`). Same format, settings and commands under a new name. [Moving from Styled Markdown](https://github.com/bislink360/semantic-markdown/blob/main/docs/guides/upgrading.md#moving-from-styled-markdown)

**One document format for developers, product managers and AI agents.** Semantic Markdown is Markdown plus callouts, requirements, constraints, acceptance criteria, evidence, decisions, alternatives, risks, schemas, milestones, release gates, incidents, API blocks, KPI sparklines, and audience-aware content — with a live **`Preview | Graph`** explorer, real-time validation, and token-efficient views for AI agents.

Every `.md` file is already valid `.smd`, so you can rename a file and start adding structure. All documents are read under **Spec v2** (`smd: 2`). Needs VS Code 1.97 or newer.

![Semantic Markdown preview](https://raw.githubusercontent.com/bislink360/semantic-markdown/main/docs/images/01-overview.png)

## Highlights

- **Live Preview & Interactive Semantic Graph (`Preview | Graph`):** press `Ctrl+K V` to open the live preview side-by-side — themed to match VS Code, with scroll sync, double-click to jump to source, clickable tasks, Mermaid diagrams, KaTeX math, tabs, columns, a collapsible **Preview Lens & Triage Filter** bar (`All`, `Open work`, `Risks & blockers`, `Decisions`, `Requirements`), hover/focus **`:ref[id]` preview cards**, and automatic **incoming backlinks footers**. Switch to the **`Graph`** tab at the top of the preview (or click the hierarchy icon in the editor title bar for **Open Semantic Graph to the Side**) to explore the interactive SVG semantic graph with edge-family toggles (`Hierarchy`, `Flow`, `Semantic & Deps`, `Refs & Files`), scope filters, node search, `50%`–`200%` zoom, a 1-hop neighbor inspector, and click-to-reveal editor line sync.
- **Adaptive SQLite Knowledge Graph sync (`.semantic-md/graph.db`):** when a workspace has an initialized `.semantic-md/graph.db` (`smd graph index`), saving or deleting `.smd`/`.md` files in VS Code automatically updates mutated section subtrees via the single-transaction `WriteCoordinator` while preserving learned edge weights, and the Graph view hydrates live adaptive weights onto its edges.
- **Semantic Data-Flow & Enterprise Architecture explorer (```` ```flow ````):** declare multi-layer zoomable architectures (`a.b.c` dot-hierarchy with automatic upward edge roll-up, clickable `⊕ N` containers, `◀`/`▶` context stubs, breadcrumbs, cross-file `drill=`, and `+`/`−`/drag optical pan-zoom) across 58 vendor-independent pure-SVG component archetypes (with `flow/vendor-kind` `--fix`), switchable orthogonal boundary lenses, PII & residency lineage, blast-radius outage simulation, clickable edge contract inspector, `As-Is → Target` lifecycle timelines, FinOps/latency/saturation heatmaps, and native GitHub ```` ```mermaid ```` export.
- **Computed governance & visual blocks:** `:::doc-health` (open tasks, questions, unvalidated assumptions, risks, and reviews), `:::trace-matrix` (requirement → acceptance → evidence coverage table), and `:::dependency-graph` (inline SVG DAG with cycle detection and zero external chart libraries).
- **Requirements, decisions, architecture & operations blocks:** `:::requirement`, `:::constraint`, `:::acceptance` (with Given/When/Then step badges), `:::assumption`, `:::evidence` (with `rev=` revision hashes), `:::non-goals`, `:::example{kind=do|dont}` (paired side-by-side), `:::limitation`, `:::deprecated`, `:::decision` (`supersedes=`, `applies-to=`), `::::alternatives` / `:::option` (Cards/Table switcher), `::::compare` / `:::before` / `:::after` (Split/Toggle switcher), `:::metrics` KPI grids with `:metric{target=… series="…"}` sparklines, `:::schema` (with one-click **Copy JSON** skeleton), `:::milestone`, `:::gate` (live readiness counter), and `:::incident` (severity + timeline bar).
- **Inline review lifecycle & Block Editor (`smd.blockEditor`):** `:::question` (`open` / `answered` / `incorporated` / `withdrawn`), `:::comment`, and `:::suggestion` blocks track their target block's content revision (`rev=`) and flag stale items automatically. Open a file with **Open With… → Semantic Markdown Block Editor (Preview)** to edit blocks in place (`Ctrl+/` templates, `Alt+↑`/`Alt+↓` or drag reorder, cell-by-cell table grid, image paste/drop) and apply one-click **Accept / Reject / Resolve / Rebase** actions on review blocks (recorded under `smd.review.author`).
- **SMD Tasks view** in the Explorer: open tasks from every `.smd` file in the workspace (including `{#id}` and `:depends[…]` blockers), grouped by owner, due date (Overdue, Today, This week, Later) or document, overdue first, then by priority. Tick a checkbox to check the task off in its file, click a task to open it, and see the overdue count as a badge.
- **Document status workflow:** the status bar shows the front-matter `status` of the active document. Click it to advance `draft` → `review` → `approved` (or `deprecated` / `archived`), optionally stamping `updated:` to today (`smd.status.updateDate`).
- **Developer blocks & Spec v2 directives:** `:::api` endpoint cards, code line highlights `{2,5-7}`, live source embeds `file="…" lines="…"`, `:::include{file="…" section="…"}`, GitHub alerts (`> [!NOTE]`, `> [!CAUTION]` with quick fixes to `:::danger`/`:::warning`), and inline directives (`:badge`, `:status`, `:priority`, `:due`, `:depends`, `:progress{basis=…}`, `:metric`, `:sparkline`, `:file`, `:http`, `:flag`, `:role`, `:kbd`, `:since`, `:mention`, `:ref`).
- **Validation, quick fixes & formatter:** real-time diagnostics with stable rule codes (`Ctrl+.` quick fixes for typos, missing IDs, and cautions), Mermaid syntax checking on the exact line before rendering, workspace-confined link checks, `smd.config.json` / `.smdrc` schema completion, `<!-- smd-disable-next-line … -->` suppressions, and `Shift+Alt+F` formatting identical to `smd fmt`.
- **Workspace-wide IntelliSense & `#id` refactoring:** completion for all containers, directives, attributes, paths, `#anchors`, `views:`, and `{{variables}}`; hover previews for `:ref[id]`, glossary terms, linked sections, and embedded files; Go to Definition, Find References, and **Workspace Rename (`F2`)** for both headings and `{#id}` blocks (updating `verifies=`, `depends-on=`, `applies-to=`, `:ref[…]`, `:depends[…]`, `views:`, `rev=ID@…`, and cross-file `spec.smd#R1` links); and `Ctrl+T` workspace symbol search across headings, requirements, decisions, risks, APIs, alternatives, options, schemas, milestones, gates, and incidents.
- **Agent view & omission inspector:** 🤖 shows the exact token-efficient projection an AI agent receives (`{agent=skip}` and `:::human` strictly excluded), a status-bar token counter, clipboard helpers, and **What the Agent View Leaves Out…** to inspect and jump to every omitted or condensed range.
- **Safe, portable exports:** standalone HTML and PDF exports run under a strict Content Security Policy (`smd.export.contentPolicy`) with optional offline PDF isolation (`smd.export.pdfOffline`), alongside GitHub Markdown, Confluence (storage format), Notion (JSON), Word (`.docx`), and `.md` → `.smd` conversion.

![Interactive Semantic Graph Explorer](https://raw.githubusercontent.com/bislink360/semantic-markdown/release/v8.0.0/docs/images/07-semantic-graph.png)

![Computed governance, traceability, and inline dependency graph](https://raw.githubusercontent.com/bislink360/semantic-markdown/release/v8.0.0/docs/images/06-rich-preview.png)

## Commands

| Command | Default key / UI |
|---|---|
| Semantic Markdown: Open Preview to the Side (`Preview \| Graph`) | `Ctrl+K V` · preview icon in title bar |
| Semantic Markdown: Open Preview | `Ctrl+Shift+V` |
| Semantic Markdown: Open Semantic Graph to the Side | Hierarchy icon in title bar |
| Semantic Markdown: Open Semantic Graph | Command Palette |
| Semantic Markdown: Open Block Editor / Reopen in Text Editor | **Open With…** · ⋯ in the title bar |
| Semantic Markdown: Show Agent View / Show Brief Agent View | 🤖 in the title bar |
| Semantic Markdown: What the Agent View Leaves Out… | Command Palette |
| Semantic Markdown: Copy Agent View / Copy Sections for an Agent… | Editor context menu |
| Semantic Markdown: Export to HTML / Export to Plain Markdown (.md) | Editor context menu |
| Semantic Markdown: Export to Confluence (Storage Format) / Export to Notion (JSON) | Editor context menu |
| Semantic Markdown: Export to Word (.docx) (built in; uses [Pandoc](https://pandoc.org/installing.html) when installed) | Editor context menu |
| Semantic Markdown: Export to PDF (prints with Chrome, Edge, Chromium or Brave) | Editor context menu |
| Semantic Markdown: Convert Markdown File to .smd | Explorer context menu on `.md` |
| Semantic Markdown: Validate All .smd Files in Workspace | Command Palette |
| Semantic Markdown: Set Up Spell Checking (cSpell) | Command Palette |
| Semantic Markdown: Set Document Status… | Click document status in the status bar |
| Semantic Markdown: Group Tasks By… / Show Completed Tasks / Hide Completed Tasks / Refresh Tasks | SMD Tasks view title bar |

## Settings

| Setting | Default | Description |
|---|---|---|
| `smd.preview.theme` | `auto` | `auto` follows VS Code; or force `light` / `dark` |
| `smd.preview.showAgentBlocks` | `collapsed` | How `:::agent` blocks appear to humans: `collapsed`, `expanded`, `hidden` |
| `smd.preview.allowHtml` | `true` | Render raw HTML (scripts never run) |
| `smd.markdownPreview.enabled` | `opt-in` | Which `.md` files get `.smd` syntax in VS Code's built-in Markdown preview: `opt-in` (only those whose front matter has an `smd:` key), `always` or `never` |
| `smd.validation.enabled` | `true` | Report problems |
| `smd.validation.checkLinks` | `true` | Warn about relative links, images, `:file[…]` and `related:` entries that point to missing files or headings |
| `smd.validation.mermaid` | `true` | Parse Mermaid diagrams and report syntax errors before they render |
| `smd.validation.staleAfterDays` | `180` | Flag a document as stale when `updated` is older than this and its status isn't archived or deprecated (`0`: off) |
| `smd.editor.continueLists` | `true` | Enter continues task lists (unchecked, keeping `@owner`), bullets and numbered lists; Enter on an empty item ends the list |
| `smd.review.author` | `""` | Your `@handle` for Block Editor review actions (**Accept**, **Reject**, **Resolve**, **Rebase**); prompted once when empty |
| `smd.images.folder` | `docs/images` | Where pasted and dropped images are saved, relative to the workspace folder |
| `smd.export.docxEngine` | `auto` | What writes Export to Word (.docx): `auto` (Pandoc when set or on `PATH`, else built-in writer), `builtin` or `pandoc` |
| `smd.export.pandocPath` | `""` | Pandoc path for Export to Word (.docx) when not on `PATH` (machine setting; empty checks `SMD_PANDOC`, then `PATH`) |
| `smd.export.browserPath` | `""` | Browser executable for Export to PDF (machine setting; empty checks `SMD_BROWSER`, Playwright/Puppeteer, then Chrome/Edge/Chromium/Brave) |
| `smd.export.pdfFormat` | `A4` | Paper size for Export to PDF: `A4` or `Letter` |
| `smd.export.pdfLandscape` | `false` | Export to PDF in landscape |
| `smd.export.pdfOffline` | `false` | Block outbound `http`/`https` requests while printing Export to PDF (local `file:` loads are always confined to document/workspace folders) |
| `smd.export.contentPolicy` | `true` | Write Export to HTML pages under a strict Content Security Policy so document scripts, event attributes, frames and plug-ins are inert (PDF export always enforces CSP) |
| `smd.status.updateDate` | `true` | Set Document Status also updates the front-matter `updated` date to today when present |

## Syntax at a glance

````markdown
---
smd: 2
title: Saved Searches
summary: Let users save a search and get notified about new results.
status: review
---

:::doc-health Document Health
:::

:::requirement{#R1 priority=P0 status=accepted owner=@api-team} Filter validation
The `filters` parameter is required on `GET /v1/search`.
:::

- [ ] Idempotent subscription creation {#T1} :priority[P0] @api-team :due[2026-10-03] :depends[R1]

:::decision{#D1 status=accepted date=2026-09-08 owner=@maya applies-to=R1} Accordion layout on mobile
:::

```mermaid
flowchart LR
  accTitle: Saved search flow
  A[Search] --> B[Save] --> C[Notify]
```

## Background {agent=skip}

:::agent
Constraints for AI agents working on this document.
:::
````

## Learn more

- [Feature guide](https://github.com/bislink360/semantic-markdown/blob/main/docs/reference/features.md)
- [Adaptive Semantic Graph RFC](https://github.com/bislink360/semantic-markdown/blob/release/v8.0.0/docs/rfcs/adaptive-semantic-graph.smd)
- [Installation guide](https://github.com/bislink360/semantic-markdown/blob/main/docs/guides/install.md)
- [Agent skills for Claude and other agents](https://github.com/bislink360/semantic-markdown/blob/main/docs/guides/agent-setup.md)
- [Specification](https://github.com/bislink360/semantic-markdown/blob/main/docs/reference/spec.md)

Author: **Roshan Alwis** · License: Apache-2.0
