<p align="center">
  <img src="docs/images/icon.png" width="112" alt="Semantic Markdown icon">
</p>

<h1 align="center">Semantic Markdown (<code>.smd</code>)</h1>

<p align="center">
  <b>Semantic Markdown (.smd) is an open-source Markdown format for software specifications, architecture RFCs, and project plans shared by people and AI coding agents.</b><br>
  Record requirements, decisions, risks, schemas, milestones, and tasks in Markdown. Validate and trace them in CI with the CLI, explore their live preview and interactive semantic graph in VS Code, or retrieve multi-hop adaptive context from an AI agent.
</p>

<p align="center"><sub>Formerly <b>Styled Markdown</b>. Same format, new name: see <a href="docs/guides/upgrading.md#moving-from-styled-markdown">moving from Styled Markdown</a>.</sub></p>

<p align="center">
  <a href="https://github.com/bislink360/semantic-markdown/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/bislink360/semantic-markdown?label=release&color=4f46e5"></a>
  <a href="docs/reference/compatibility.md"><img alt="Spec: smd v2, stable" src="https://img.shields.io/badge/spec-smd%20v2%20stable-7c3aed"></a>
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-22c55e"></a>
</p>

<p align="center">
  <a href="https://bislink360.github.io/semantic-markdown/">Semantic Markdown documentation</a> ·
  <a href="#install">Install</a> ·
  <a href="#for-ai-agents">For agents</a> ·
  <a href="#whats-new-and-revised-through-v81">What's new in v8.1</a> ·
  <a href="https://bislink360.github.io/semantic-markdown/playground/">Playground</a> ·
  <a href="docs/reference/features.md">Feature guide</a> ·
  <a href="docs/reference/spec.md">Specification</a>
</p>

<p align="center">
  <a href="https://bislink360.github.io/semantic-markdown/playground/"><img src="docs/images/playground.gif" width="800" alt="Writing a short .smd document in the playground: the preview shows a decision, a risk and tasks as they are typed; the agent view gives an agent the same document in about half the tokens, without the people-only notes; Diagnostics catches a misspelled status."></a>
</p>

---

## Install

**Claude Code:** the plugin brings the reading and writing skills and the `smd` MCP server.

```text
/plugin marketplace add bislink360/semantic-markdown
/plugin install semantic-markdown@semantic-markdown
```

**Codex** discovers this repository's project skills for reading and writing `.smd`. For setup in another repository, see [Skills in Codex](docs/guides/agent-setup.md#skills-in-codex).

**Any agent, one project:** run this in your repository and commit the result. It installs the skills (Claude Code) or a rules file (Cursor, Copilot, `AGENTS.md`), the CLI at `.smd/smd.cjs`, the MCP server config and the `AGENTS.md` snippet.

```bash
npx semantic-markdown init --agent claude      # or cursor, copilot, agents
```

**VS Code:** install **Semantic Markdown** from the [Marketplace](https://marketplace.visualstudio.com/items?itemName=bislink360.semantic-markdown), or `code --install-extension bislink360.semantic-markdown`. **Cursor, VSCodium, Windsurf, Antigravity:** download **`semantic-markdown-8.0.0.vsix`** from the [latest release](https://github.com/bislink360/semantic-markdown/releases/latest), then `cursor --install-extension semantic-markdown-8.0.0.vsix` (`codium …` for VSCodium), or **Extensions: Install from VSIX…**. Open a `.smd` file and press **`Ctrl+K V`** (**`Cmd+K V`** on macOS) for the live **`Preview | Graph`** pane, or click the hierarchy icon in the editor title bar for **Open Semantic Graph to the Side**.

**CLI and library** (Node.js 22+):

```bash
npm install -g https://github.com/bislink360/semantic-markdown/releases/download/v8.0.0/semantic-markdown-8.0.0.tgz   # the smd command
smd validate docs/
smd graph index                        # optional: build local .semantic-md/graph.db knowledge graph
```

> Until the npm registry and Open VSX listings are live, `npx semantic-markdown …` requires installing from the [latest GitHub release](https://github.com/bislink360/semantic-markdown/releases/latest) tarball first, or running `node smd.cjs init --agent claude` with the [single-file CLI](docs/guides/install.md#install-the-smd-cli).

Everything else (the MCP server on its own, `smd-language-server` / `smd lsp`, JetBrains 2025.3+, Obsidian, MkDocs, Tree-sitter, Neovim/Helix/Zed, the GitHub Action, pre-commit hooks, Astro and Docusaurus): **[docs/guides/install.md](docs/guides/install.md)**. Or try it first in the **[web playground](https://bislink360.github.io/semantic-markdown/playground/)**, nothing to install.

![A Semantic Markdown document rendered in the preview](docs/images/01-overview.png)

## For AI agents

Semantic Markdown makes the meaning of a document explicit, so an agent can tell an accepted decision from a proposal, a hard constraint from a side note, verified evidence from an unchecked implementation claim, and its own instructions (`:::agent`, `:::non-goals`) from content strictly reserved for people (`{agent=skip}`, `:::human`). The tools let it read only what a task needs:

| Command (CLI) or tool (MCP) | Gives the agent |
|---|---|
| `smd read spec.smd` · MCP `read` | The whole agent view when it fits a budget (default 2,000 tokens), else a compact outline with token costs; supports `--section` (`--exact`), `--view <name>` (front-matter task views), `--follow` (dependency & constraint closure), `--evidence`, and `--provenance <manifest.json>` |
| `smd graph init\|index\|query\|feedback\|inspect` | Zero-daemon embedded SQLite WAL knowledge graph (`.semantic-md/graph.db`): deterministic section/reference/concept/128-D cosine indexing, sub-25 ms multi-hop Recursive CTE context retrieval, and bounded task-outcome weight reinforcement & decay |
| `smd query "requirement > acceptance" docs/` · MCP `query` | Tree-selector block queries (`>`, descendant space, `:not(…)`) across docs; `--contract` carries applicable constraints, dangers, and `depends-on` closures; `--follow` walks incoming/outgoing references |
| `smd trace docs/` | Requirement traceability matrix across files: status, `:::acceptance` coverage (`--uncovered`), task claims, `:::evidence` pass/fail/staleness, and human sign-off |
| `smd tasks docs/` · MCP `tasks` | Open tasks across documents with `{#id}`, `:depends[…]` blockers (`--order deps`), owner, priority, and due date, overdue first (`--csv`, `--gantt`) |
| `smd review spec.smd …` · `smd updates` | Manage inline `:::comment` and `:::suggestion` lifecycles (`comment`, `suggest`, `answer`, `accept`, `reject`, `resolve`, `rebase`) guarded by block content revisions (`smd rev`); `smd updates --since <ref>` summarizes feedback changes since a commit or checkpoint |
| `smd validate docs/` · MCP `validate` | Diagnostics with stable rule codes, view-fidelity error guards, and machine-applicable fixes (`--fix`, `--format github`) |
| `smd mcp --allow-write [--allow-suggest]` | Opt-in revision-guarded MCP mutation tools: `check_task`, `set_status`, `add_decision`, and `suggest` |

**What it saves, measured.** The agent view drops styling, layout and content marked for people only. On seven sample documents ([extension/test/samples](extension/test/samples/)), the full agent view is **4–37% smaller** than the file (median ≈17%) and `--brief` **13–43%**; reading the outline plus one section costs **about 80% less** than the file on 6k–8k-token documents, and a targeted `smd query` across multi-section specs saves **45–85%** vs. reading each section. For a small document (under ≈1,500 tokens) the skill and tool overhead costs more than it saves: just read the file, as the reader skill does. Methodology, fixed costs and a break-even table: **[docs/reports/tokens.md](docs/reports/tokens.md)**; `smd savings docs/` reports token counts and percentage savings for your own repository.

Measured on [`checkout-redesign.smd`](extension/test/samples/checkout-redesign.smd), a ≈2,500-token PRD (≈4 characters per token):

| How it's read | ≈ tokens | Saving |
|---|---:|---:|
| Raw file | 2,471 | — |
| `smd agent` (whole document) | 1,540 | 38% |
| `smd agent --brief` | 1,406 | 43% |
| `smd outline` + `smd agent --section "open questions"` | 630 | 75% |
| `smd tasks` on all 7 samples vs. reading them | 704 vs 7,328 | 90% |
| `smd query "decision, risk"` on all 7 samples vs. reading them | 827 vs 7,328 | 89% |

**Spec-driven work:** `spec`, `plan`, `test-plan`, and `tasks` templates turn a feature into linked documents with typed `{#id}` requirements, cross-file `verifies=spec.smd#R1` acceptance blocks, task views (`views:`), `smd tasks` as the work queue, `smd trace` for verification evidence, and `smd validate` as the CI gate: [docs/guides/spec-driven.md](docs/guides/spec-driven.md). Setup for each agent: [docs/guides/agent-setup.md](docs/guides/agent-setup.md) and [docs/reference/agents.md](docs/reference/agents.md).

---

## What's New and Revised Through v8.1

This section covers the major capabilities added across **v4.0 – v8.1** alongside behavior revisions that supersede older (`v2.x`–`v3.x`) documentation.

### 1. Adaptive Semantic Markdown Graph Layer & Interactive `Preview | Graph` Tab
- **Local-first, zero-LLM graph construction ([docs/rfcs/adaptive-semantic-graph.smd](docs/rfcs/adaptive-semantic-graph.smd)):** `smd graph init` and `smd graph index` create an embedded SQLite WAL knowledge graph at `.semantic-md/graph.db` using Node's built-in `node:sqlite` (zero external runtime dependencies, zero network or LLM calls). It preserves the full `H0` + `H1`–`H6` section tree without flattening, isolates parent `SHA-256` `content_hash` digests from child subsection edits, and seeds structural (`PARENT_OF`, `NEXT_SECTION`), explicit (`REFERENCES` from links, `:::include`, `:ref`, `verifies=`, `depends=`, `decides=`), `SHARES_CONCEPT`, and bidirectional `SEMANTIC` edges (128-D L2-normalized local feature-hashed cosine similarity ≥ `0.65`).
- **Incremental `WriteCoordinator` & sub-25 ms Recursive CTE retrieval:** VS Code file saves/deletes update only mutated section subtrees in a single transaction while preserving learned weights across heading renames; `--force` rebuilds swap shadow tables atomically (`BEGIN IMMEDIATE` `ALTER TABLE`) with zero reader downtime; `smd graph query` runs cycle-safe weighted multi-hop traversal in `< 2 ms` p95 across 10,000 sections; and `smd graph feedback` applies bounded `[0.05, 2.00]` outcome reinforcement (`accepted`, `edited`, `rejected`) plus 5-session ignore decay.
- **Interactive `Preview | Graph` visualizer in VS Code & Web Playground:** Switch seamlessly between **Preview** and **Graph** at the top of any `.smd` preview (or run **Semantic Markdown: Open Semantic Graph to the Side**). Filter by edge family (`Hierarchy`, `Flow`, `Semantic & Deps`, `Refs & Files`) and node scope (`All`, `Sections & IDs`, `Semantic only`), search `#id`/titles, zoom `50%`–`200%`, inspect 1-hop incoming/outgoing edge weights (hydrated live from `.semantic-md/graph.db` in VS Code), and click to reveal exact source lines.

![Interactive Semantic Graph Explorer in the Preview | Graph tab](docs/images/07-semantic-graph.png)

### 2. Semantic Data-Flow & Enterprise Architecture DSL (```` ```flow ````)
- **Multi-layer zoomable architecture diagrams ([docs/rfcs/semantic-data-flow.smd](docs/rfcs/semantic-data-flow.smd)):** Declare system topologies in flat ```` ```flow ```` blocks using dot-paths (`bus.orders`) with single-declaration automatic upward edge roll-up, clickable `⊕ N` containers, external `◀`/`▶` context stubs, breadcrumbs, cross-file `drill=path.smd#id` links, optical `+`/`−`/drag pan-zoom, and 58 vendor-independent pure-SVG component archetypes (`< 8 KB`, zero external runtime dependencies, with `flow/vendor-kind` `--fix` auto-devendoring).
- **All 7 EA governance pillars & GitHub Mermaid fallback:** Switch orthogonal boundary lenses (`zone`, `owner`, `domain`, `region`, `stage`, `lifecycle`), trace component lineage, inspect clickable edge contracts (`schema=`, `compat=`, `auth=`, `MB/s`), audit PII masking & residency (`flow/unmasked-pii`, `flow/residency-violation`), simulate blast-radius outages (`Tier-0`–`Tier-3`, `Multi-AZ`, `RTO`/`RPO`), step `As-Is → Target` lifecycle timelines, toggle FinOps/latency/saturation heatmaps, traverse governance links (`decision=`, `risk=`, `api=`, `schema=`, `runbook=`) in `DocumentGraph` / `F2` rename, and export valid GitHub ```` ```mermaid ```` via `smd export --to md`.

### 3. Rich Preview UX, Computed Views & 24+ New Semantic Containers / Directives
- **Preview UX upgrades:** Collapsible **Preview Lens & Triage Filter** bar (`All`, `Open work`, `Risks & blockers`, `Decisions`, `Requirements`), rich hover/focus **`:ref[id]` preview popovers**, automatic **incoming backlinks footers** on referenced blocks, **Given / When / Then / And** acceptance step badges, and side-by-side `:::example{kind=do}` / `:::example{kind=dont}` pairing.
- **Computed visual blocks:** `:::doc-health` (open tasks, questions, unvalidated assumptions, risks, and review items), `:::trace-matrix` (live requirement coverage, passing evidence, and sign-off table), and `:::dependency-graph` (inline SVG DAG with cycle highlighting and zero external chart libraries).
- **Requirements, verification & review lifecycle blocks:** `:::requirement`, `:::constraint` (`scope=`, `applies-to=`, `level=`), `:::acceptance` (`verifies=`, `test=`), `:::assumption` (`review-by=`), `:::evidence` (`supports=`, `contradicts=`, `method=`, `result=`, `rev=`), `:::non-goals` (always carried to agents), `:::limitation`, `:::deprecated`, lifecycle `:::question` (`open` / `answered` / `incorporated` / `withdrawn`), `:::comment`, and `:::suggestion`.
- **Architecture, KPI, schema & operations blocks:** `::::alternatives` / `:::option` (with interactive **Cards / Table** toggle), `::::compare` / `:::before` / `:::after` (**Split / Toggle** view), `:::metrics` KPI grids with `:metric{target=… series="…"}` inline sparklines, `:::schema` (structured field definitions with one-click **Copy JSON** skeleton), `:::milestone`, `:::gate` (live readiness checklist counter and task blocking), and `:::incident` (severity + detected/mitigated/resolved timeline bar).
- **Spec v2 inline directives:** `:depends[R1,M1]`, `:since[8.0]`, `:file[path/to/file.ts:42]` (checked against workspace files), `:http[200 OK]`, `:sparkline[10,14,12,18,22]`, `:flag[feature_key]{state=on|rollout|off|removed}`, `:role[DRI]`, and `:progress[80%]{basis=tasks|measured|estimate}`.

<table>
<tr>
<td width="50%"><img src="docs/images/06-rich-preview.png" alt="Preview | Graph switcher, Document Health, Coverage Traceability Matrix, and inline SVG Dependency Graph"><br><sub><b>Computed governance & traceability:</b> <code>Preview | Graph</code> bar, <code>:::doc-health</code>, <code>:::trace-matrix</code>, and inline SVG <code>:::dependency-graph</code></sub></td>
<td width="50%"><img src="docs/images/08-engineering-ops.png" alt="Alternatives comparison, Before/After split, KPI sparklines, Schema with Copy JSON, Milestone, Gate, Incident timeline, and Spec v2 directives"><br><sub><b>Architecture, delivery & ops:</b> <code>::::alternatives</code>, <code>::::compare</code>, <code>:::metrics</code> sparklines, <code>:::schema</code>, <code>:::milestone</code>, <code>:::gate</code>, <code>:::incident</code>, and inline directives</sub></td>
</tr>
</table>

### 4. Additional VS Code Extension, Playground, LSP & Ecosystem Capabilities
- **VS Code extension intelligence:** Workspace-wide **Go to Definition, Hover Previews, Find References, and Rename** across headings and `{#id}` blocks (updating `verifies=`, `depends-on=`, `applies-to=`, `:ref[…]`, `:depends[…]`, front-matter `views:`, `rev=ID@hash`, and cross-file `spec.smd#R1` references); `Ctrl+T` workspace symbols for requirements, decisions, risks, APIs, alternatives, options, schemas, milestones, gates, and incidents; **"What the Agent View Leaves Out…"** quick-pick inspector; **Block Editor** inline **Accept / Reject / Resolve / Rebase** buttons on review blocks; `alert/caution` quick fixes (`> [!CAUTION]` → `:::danger` or `:::warning`); and offline PDF isolation (`smd.export.pdfOffline`).
- **Web Playground (`playground/`):** Added both the interactive **Graph** tab and **Compare with .md** side-by-side view (comparing `.smd` against **Exported** or **Unconverted** Markdown rendered with **GitHub** or **Plain CommonMark** rules in isolated CSP sandboxes).
- **Multi-editor & static-site ecosystem:** Dedicated **`smd-language-server`** (`smd lsp --stdio`) with full diagnostics, code actions, references, and workspace rename for Neovim, Helix, and Zed; native **JetBrains IDE plugin** (2025.3+); **Obsidian plugin**; **MkDocs plugin**; **Tree-sitter grammar**; **MADR & Spec Kit importers** (`smd from-md --from madr|spec-kit`); and **`smd build`** static documentation sites generating `llms.txt`, `sitemap.xml`, `robots.txt`, Open Graph cards, client-side search, and project dashboards.

### 4. Revisions & Breaking Changes Since Earlier READMEs (`v4.0` → `v8.0`)

If you are upgrading from an older release or referencing pre-`v7.0`/`v8.0` examples, note these deliberate design revisions:

| Area | Earlier Behavior (`v2.x` – `v6.x`) | Current Behavior (`v8.0`) |
|---|---|---|
| **Spec version & migration** | Dual Spec v1 (`smd: 1`) / Spec v2 (`smd: 2`) modes, `smd migrate --to 2`, `Migrate to Spec v2` VS Code commands, `spec` render option, and `V1_DIRECTIVES` export | **Spec v2 everywhere:** every `.smd` and `.md` file is parsed with Spec v2 rules. Spec v1 runtime branches, `smd migrate`, VS Code migration commands, `spec` options, and `V1_DIRECTIVES` are removed (`smd: 1` emits a quick-fix warning to `smd: 2`) |
| **People-only content isolation** | Naming an `{agent=skip}` section unlocked it; `--include-human` (and MCP `includeHuman`) revealed `:::human` blocks; hidden items could appear in `tasks`/`outline`/`index` | **Strict audience boundary:** `{agent=skip}` subtrees and `:::human` blocks never reach agents through *any* read, query, outline, task/risk/decision list, diff, trace, or `--follow` walk. Deprecated `--include-human` and MCP `includeHuman` are removed (`AgentViewOptions.includeHuman` remains in TypeScript for human site search indices) |
| **Agent-view fidelity & validation** | Duplicate IDs and broken references were warnings; agent views printed unwritten default attributes; empty directives and 4.1+ enum typos warned | **Strict view-fidelity errors:** `id/duplicate`, `ref/unknown`, `ref/ambiguous`, `link/missing-anchor`, empty directive brackets (`directive/content`), and invalid enumerated values (`attrs/value`) are `error`s. IDs support dots (`{#FR-1.1}`), and agent views state only attributes the author wrote |
| **npm package API tiering** | Experimental builders, third-party exporters, review mutators, and importers exported from root `semantic-markdown` | **Two-tier entry points:** stable browser-safe primitives stay on `semantic-markdown` (plus `agentText` and `peopleOnly`); `buildSite`, `smdToConfluence`, `smdToNotion`, review/issue/report helpers, MADR/Spec-Kit importers, `renderSemanticGraphView`, and `parseAdaptiveDocument` export from `semantic-markdown/experimental` |
| **HTML/PDF security & CLI checks** | Standalone HTML allowed active raw document scripts; preview opened arbitrary URI schemes; `smd validate` exited `0` on missing paths; `smd savings --price` estimated dollars | **Hardened defaults:** exported HTML/sites and PDFs enforce a strict Content Security Policy (`smd.export.contentPolicy`, default `true`) and optional `--offline` PDF printing; preview file links are confined to the workspace; `smd validate` exits `2` on missing input paths; `smd savings` reports token counts and percentages only; and the repository license is **Apache-2.0** |

---

## Why Semantic Markdown?

Markdown is the lingua franca of engineering docs, but teams keep stretching it. `**IMPORTANT:**` stands in for warnings, raw HTML for color and layout, and nobody finds a broken diagram or stale cross-reference until someone opens the file. AI agents reading those docs spend tokens on decoration and history, and can't tell a hard constraint from a side note.

- **Every `.md` file is already a valid `.smd` file.** Rename it and add structure where it helps.
- **Meaning is explicit.** `:::warning`, `:::requirement`, `:::constraint`, `:::decision`, `:::risk`, `:::schema`, `:::api` and `:::agent` say what content *is*, not just how it looks.
- **Everything is validated,** with rule codes and automatic fixes, in VS Code, LSP editors, and CI.
- **Agents read only what matters,** through task views (`views:`), the adaptive SQLite semantic graph (`smd graph`), the outline, and `--contract` queries.
- **Requirements, evidence, and reviews live in the document.** `:::requirement`, `:::constraint`, `:::acceptance` and `:::evidence` blocks with revision hashes (`rev=`), lifecycle questions, and `:::comment` / `:::suggestion` blocks that detect when their target changed.
- **Safe and portable.** Strict CSP on HTML/PDF exports, workspace-confined links, allowlisted styles, and one-command export to HTML, GitHub Markdown, Confluence, Notion, PDF, or Word.
- **Stable.** Spec v2 gets no breaking syntax changes; tool releases follow the [compatibility policy](docs/reference/compatibility.md).

| | Developers | Product & project managers | AI agents |
|---|---|---|---|
| Write | API blocks, schemas, live code embeds, `:file`/`:http`/`:flag` directives, Mermaid, math | Decisions, alternatives, risks, milestones, release gates, incidents, KPI sparklines | A writer skill with 16 templates, revision hashes, and a validator |
| Read | Live `Preview \| Graph` explorer, `:ref` hover cards, backlinks, Preview Lens | Document Health summary, traceability matrix, overdue tasks, status workflow | `smd read --view`, `smd graph query`, and `--contract` block queries |
| Check | Problems panel + quick fixes, workspace-wide `#id` rename, `smd validate` in CI | `smd trace --uncovered` and `smd tasks` across all docs, overdue & blocked first | `--json` diagnostics, `--provenance` manifests, and adaptive graph feedback |

## A taste of the syntax

````markdown
---
smd: 2
title: Saved Searches
summary: Let users save a search and get notified when new results match.
status: review
owners: ["@product-search"]
---

:::metrics Key metrics
:metric[38%]{label="Abandonment" delta="-2.1pp" trend=down good=down target=30% series="44,42,40,38"}
:::

:::requirement{#R1 priority=P0 status=accepted owner=@api-team} Filter validation
`GET /v1/search` requires the `filters` object from 2026-11-01.
:::

- [ ] Idempotent subscription endpoint {#T1} :priority[P0] @api-team :due[2026-10-03] :depends[R1]

:::decision{#D1 status=accepted date=2026-09-08 owner=@maya applies-to=R1} Accordion layout on mobile
Won usability testing on completion rate.
:::

```mermaid
flowchart LR
    accTitle: Saved search notification flow
    A[Search] --> B[Save] --> C[Notify]
```

## Background {agent=skip}
History and research. People see it; agents never receive it.

:::agent
- All prices are integer cents.
:::
````

Every construct, with what it renders, what an agent reads and its plain-Markdown fallback: **[the feature guide](docs/reference/features.md)** (its [At a glance](docs/reference/features.md#at-a-glance) section lists everything the format, the VS Code extension, the CLI and the skills do).

## At a glance

<table>
<tr>
<td width="50%"><img src="docs/images/02-project-management.png" alt="KPIs, tasks with owners and due dates, decision, risk and timeline"><br><sub><b>Project management:</b> KPI tiles, tasks with priority/owner/due date, decisions, risks, timelines</sub></td>
<td width="50%"><img src="docs/images/03-developers.png" alt="API endpoint, embedded source code with highlighted lines, sequence diagram"><br><sub><b>Developers:</b> API endpoints, code embedded from the repo with line highlights, Mermaid diagrams</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/04-dark-layout.png" alt="Dark theme with cards, tabs, flowchart and agent block"><br><sub><b>Layout & theming:</b> cards, columns, tabs, diagrams, math. Light and dark follow VS Code.</sub></td>
<td width="50%"><img src="docs/images/05-agent-view.png" alt="smd outline and smd agent output"><br><sub><b>Agent view:</b> an outline with per-section token costs, then only the section needed</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/06-rich-preview.png" alt="Document health, requirement coverage trace matrix, and inline SVG dependency graph"><br><sub><b>Governance & traceability:</b> <code>:::doc-health</code>, <code>:::trace-matrix</code>, and inline SVG <code>:::dependency-graph</code></sub></td>
<td width="50%"><img src="docs/images/07-semantic-graph.png" alt="Interactive Semantic Graph Explorer in the Preview | Graph tab"><br><sub><b>Interactive Semantic Graph:</b> live multi-scope SVG graph, edge filters, 1-hop inspector, and SQLite weights</sub></td>
</tr>
</table>

## On GitHub

GitHub renders `.md` files but shows `.smd` files as source. You can write Semantic Markdown syntax in `.md` files, generate `.md` copies in CI with `smd export --to md`, or post the changed sections on pull requests: **[docs/guides/github-and-ci.md](docs/guides/github-and-ci.md)** compares them, with complete workflows. To check documents on every pull request, with each problem annotated on its line:

```yaml
- uses: bislink360/semantic-markdown/validate@v8.0.0
  with:
    paths: docs
```

## Documentation

All the documentation, grouped into guides, reference, reports, RFCs and requirements: **[docs/README.md](docs/README.md)**. The ones most people need:

| Document | For |
|---|---|
| [docs/guides/install.md](docs/guides/install.md) | Installing and updating the VS Code extension, the CLI and library, JetBrains, MkDocs, the playground and Obsidian |
| [docs/guides/agent-setup.md](docs/guides/agent-setup.md) | Setting up AI agents: the Claude Code plugin, `smd init --agent`, the MCP server and the agent skills |
| [docs/reference/features.md](docs/reference/features.md) | Feature guide: every construct with syntax, rendering, agent view and plain-Markdown fallback; the VS Code extension, the CLI and the Block Editor |
| [docs/rfcs/adaptive-semantic-graph.smd](docs/rfcs/adaptive-semantic-graph.smd) | Adaptive Semantic Markdown Graph Layer RFC: SQLite WAL schema, `WriteCoordinator`, Recursive CTE traversal, reinforcement math, and `Preview \| Graph` UI |
| [docs/reference/agents.md](docs/reference/agents.md) | One-page guide to paste into any agent's instructions, and the MCP server's tools |
| [docs/guides/github-and-ci.md](docs/guides/github-and-ci.md) | The GitHub Action, pre-commit hooks, and making `.smd` documents readable on GitHub |
| [docs/guides/editors.md](docs/guides/editors.md) | Using `.smd` in Neovim, Helix, Zed, JetBrains IDEs and other editors via `smd-language-server` |
| [docs/guides/spec-driven.md](docs/guides/spec-driven.md) | Spec → plan → test-plan → tasks with an agent |
| [docs/guides/upgrading.md](docs/guides/upgrading.md) | Upgrading across major releases (7.0, 6.0, 5.0, 2.0) and moving from Styled Markdown |
| [docs/reports/tokens.md](docs/reports/tokens.md) | What the agent view and `smd query` save, measured, and when direct file reads win |
| [docs/reference/spec.md](docs/reference/spec.md) | The formal specification (Spec v2) and all validation rule codes |
| [docs/reference/compatibility.md](docs/reference/compatibility.md) | The stability promise: Spec v2 stability, `semantic-markdown` vs `semantic-markdown/experimental`, and release cadence |

## Contributing

Bug reports, ideas and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md) for the setup, the repository layout and good first issues, and [Discussions](https://github.com/bislink360/semantic-markdown/discussions) for questions. To build and test:

```bash
cd extension
npm install
npm run build             # bundle extension + CLI; refresh skills/*/scripts/smd.cjs & MkDocs bridge
npm run check:arch        # verify strict L0 <- L1 <- L2 core layer DAG and browser purity
npm test                  # unit tests
npm run test:vscode       # integration checks inside a real VS Code
npm run package           # → semantic-markdown-8.0.0.vsix
npm run build:npm         # → ../npm/dist (the zero-dependency npm package + ./experimental)
npm run build:playground  # → dist/playground (the web playground; open its index.html)
```

Press **F5** in `extension/` to launch an Extension Development Host with the test samples open.

## Author

**Roshan Alwis**, [bislink360](https://github.com/bislink360)

## License

Copyright 2026 bislink360. Licensed under the [Apache License, Version 2.0](LICENSE).
