<p align="center">
  <img src="https://raw.githubusercontent.com/bislink360/semantic-markdown/main/docs/images/icon.png" width="96" alt="Semantic Markdown">
</p>

# semantic-markdown

**Semantic Markdown (`.smd`)** is Markdown for developers, product managers and AI agents: callouts, requirements, constraints, acceptance criteria, evidence, decisions, alternatives, risks, schemas, milestones, release gates, incidents, API blocks, KPI sparklines, multi-layer zoomable ```` ```flow ```` Enterprise Architecture diagrams, and audience-aware content — with validation, an embedded SQLite **Adaptive Semantic Graph**, and token-efficient **agent views**.

This package provides the complete engine as a **library** (`semantic-markdown` and `semantic-markdown/experimental`), the **`smd` CLI**, and **`smd-language-server`**, with **zero external runtime dependencies**.

![Rendered Semantic Markdown](https://raw.githubusercontent.com/bislink360/semantic-markdown/main/docs/images/01-overview.png)

- 📦 One install gives you rendering, validation, auto-fixes, format conversion, traceability, review lifecycles, adaptive SQLite context graphs, and agent views
- 🧩 CommonJS + ES2022 ESM + TypeScript types; the library entries (`semantic-markdown` and `semantic-markdown/experimental`) are pure and browser-safe (zero `node:*` imports)
- 🤖 Built for LLM pipelines: `agentView()` cuts 5–37% of tokens from a whole document while keeping meaning, ~80% when reading an outline + section, and 45–85% on multi-section `smd query` lookups ([measured](https://github.com/bislink360/semantic-markdown/blob/main/docs/reports/tokens.md))

## Install

```bash
# From the latest GitHub Release tarball (Node.js 22+):
npm install -g https://github.com/bislink360/semantic-markdown/releases/download/v8.0.0/semantic-markdown-8.0.0.tgz

# Once published to the npm registry:
npm install semantic-markdown        # library + local `smd` command
npm install -g semantic-markdown     # global `smd` and `smd-language-server`
```

## CLI

```bash
# Validation, formatting & traceability
smd validate docs/ --fix                     # check files, auto-fix typos; exit code 1 on errors (2 on missing paths)
smd validate docs/ --format github           # GitHub Actions annotations (--summary "$GITHUB_STEP_SUMMARY" adds a job summary)
smd fmt docs/ --check                        # formatting check for CI; without --check formats in place
smd trace docs/ --uncovered                  # requirement → acceptance → evidence coverage matrix across files
smd rev docs/spec.smd R1 D1                  # print block content revision hashes (R1@3f2a9c1b0d4e) for rev= attributes

# Adaptive Semantic Markdown Graph Layer (.semantic-md/graph.db, zero-daemon built-in node:sqlite WAL)
smd graph init                               # initialize .semantic-md/graph.db in the workspace
smd graph index                              # index .smd/.md sections, references, concepts & 128-D embeddings (--force swaps atomically)
smd graph query "docs/spec.smd#overview" --hops 2 --top-k 8 --min-weight 0.25   # sub-25ms Recursive CTE multi-hop retrieval
smd graph feedback --session s1 --edge <edge_id> --signal accepted              # bounded weight reinforcement/decay (accepted|edited|rejected)
smd graph inspect docs/spec.smd              # inspect indexed sections, content hashes, and highest-weighted edges

# Token-efficient agent reading, task views, queries & provenance
smd read docs/spec.smd                       # full agent view if within 2,000 tokens, else compact outline with token costs
smd read docs/spec.smd --view storage        # build a named front-matter `views:` projection with mandatory closure
smd read docs/spec.smd --section api --follow "*" --evidence --provenance manifest.json
smd outline docs/spec.smd --compact          # sections, line ranges, and token cost per section
smd agent docs/spec.smd --section api        # compact agent view of one section (+ carried :::agent, :::non-goals, dangers & constraints)
smd query "requirement > acceptance" docs/   # tree selectors (>, space, :not(…)); add --contract and --follow for full rule safeguards

# Work queues, decisions, risks, reviews & status diffs
smd tasks docs/ --mine @alice --order deps   # open tasks across docs: {#id}, :depends blockers, priority, owner, due date
smd tasks docs/ --csv -o tasks.csv           # spreadsheet export; or --gantt [--smd] for a dependency-aware Mermaid Gantt chart
smd decisions docs/ --status accepted --md   # decision log across docs, newest first, with superseded-by backlinks
smd risks docs/ --html -o risks.html         # risk register: impact × likelihood colour-coded matrix
smd review docs/spec.smd                     # list open :::comment / :::suggestion items & staleness (subcommands: comment, suggest, answer, accept, reject, resolve, rebase)
smd updates docs/spec.smd --since HEAD~5     # feedback, requirement, decision, and task changes since a commit or rev: checkpoint
smd diff docs/ --since HEAD~3                # changed agent-view sections since a commit
smd report docs/ --since 2026-09-01 -o status.smd
smd issues docs/                             # GitHub Issues sync plan via gh (--apply [--create] [--close] syncs)

# Exports, static sites, imports, skills, MCP & LSP
smd export docs/spec.smd -o spec.html        # standalone CSP-protected HTML page (--no-content-policy opts out)
smd export docs/spec.smd --to pdf --offline  # PDF printed via Chrome/Edge/Chromium/Brave (--offline blocks outbound network)
smd export docs/spec.smd --to docx           # Word .docx (Pandoc if installed, else built-in writer)
smd export docs/spec.smd -o spec.md          # plain GitHub Markdown (semantic blocks → clean GitHub alerts/tables)
smd export docs/spec.smd --to confluence -o spec.xml
smd export docs/spec.smd --to notion -o spec.json
smd from-md adr.md --from madr               # import MADR 2/3/4 records (or --from spec-kit for Spec Kit tasks.md)
smd build docs/ --out site --url https://example.com/docs/   # static docs site with search, dashboard, llms.txt & sitemap.xml
smd init docs/plan.smd --template prd        # new document (smd: 2) from one of 16 templates (smd templates lists them)
smd init --agent claude                      # skills, CLI and MCP config for an agent (also cursor, copilot, agents)
smd skills install --global                  # install AI agent skills globally
smd mcp                                      # MCP server (stdio): read, tasks, query, validate (--allow-write, --allow-suggest)
smd lsp --stdio                              # language server for Neovim, Helix, Zed, JetBrains (also `smd-language-server`)
```

Run `smd --help` for every command and option. All documents are parsed under **Spec v2** (`LATEST_SPEC === 2`).

## Library (`semantic-markdown` & `semantic-markdown/experimental`)

Stable, browser-safe core primitives export from `semantic-markdown`; higher-level builders, third-party exporters/importers, review mutators, and the pure graph visualizer / adaptive graph domain model export from `semantic-markdown/experimental`:

```ts
import {
  renderSmd, renderPage, LATEST_SPEC, validateSmd, applyFixes, formatSmd,
  agentView, agentText, peopleOnly, outline, readSmd, querySmd, queryDocuments, queryView,
  DocumentGraph, mandatoryClosure, followEdges, traceRequirements, blockRevision,
  taskViews, taskView, feedbackUpdates, smdToMarkdown, smdToPandocHtml, markdownToSmd,
  getDocumentInfo, extractTasks, tasksToCsv, tasksToGantt, indexEntry, smdIndex,
  decisionLog, decisionLogMarkdown, riskRegister, riskRegisterText, renderRiskPage,
  diffSmd, CDN_ASSETS, CONTAINERS, INLINE_DIRECTIVES,
} from 'semantic-markdown';

import {
  // Interactive SVG Semantic Graph Visualizer & Adaptive Graph AST/embedding/feedback model
  buildSemanticGraphModel, renderSemanticGraphView,
  parseAdaptiveDocument, resolveExplicitReferenceEdges, buildCrossDocumentSemanticEdges, computeUpdatedEdgeWeight,
  // Static site builder, Confluence/Notion exporters, importers, review mutators, issue sync & status reports
  buildSite, smdToConfluence, smdToNotion, notionRequests, NOTION_LIMITS,
  madrToSmd, specKitTasksToSmd, reviewItems, acceptSuggestion, statusChanges, statusReportMarkdown,
  issueTasks, planIssueSync,
} from 'semantic-markdown/experimental';
```

### Render & visualize

```ts
const { html, frontMatter, headings } = renderSmd(source, {
  agentBlocks: 'collapsed',                           // collapsed | expanded | hidden
  readFile: (path) => fs.readFileSync(path, 'utf8'),  // enables ```ts file="…" embeds and :::include (sandbox yourself)
  lang: 'en',                                         // de | en | es | fr | ja | pt | zh
});

// Complete standalone HTML page under a strict Content Security Policy by default:
const page = renderPage(source);
const trusted = renderPage(source, { contentPolicy: false }); // allow active raw HTML/embeds

// Pure browser-safe SVG Semantic Graph visualization (used by VS Code Preview | Graph and Web Playground):
const graphView = renderSemanticGraphView(source, { filePath: 'docs/spec.smd' });
graphView.stats; // { nodes, edges, sections, semanticBlocks, externalDocs, cycles }
graphView.html;  // interactive <section class="smd-gview">…</section> fragment
```

The front-matter JSON Schema is at `semantic-markdown/frontmatter.schema.json` (`FRONTMATTER_SCHEMA`). Style fragments with `import 'semantic-markdown/smd.css'`. Diagrams render client-side with [Mermaid](https://mermaid.js.org) (`CDN_ASSETS.mermaidJs` pins the integrity-hashed bundle), and math server-side with KaTeX.

### markdown-it plugin

Add `.smd` syntax (including computed blocks `:::doc-health`, `:::trace-matrix`, `:::dependency-graph`, and `:::risk-matrix`) to your own `markdown-it` 13/14 instance without bundling duplicate `markdown-it` or `highlight.js` copies:

```ts
import MarkdownIt from 'markdown-it';
import smd from 'semantic-markdown/markdown-it';
import 'semantic-markdown/smd.css';

const md = new MarkdownIt({ html: true, linkify: true }).use(smd, { preset: 'smd' });
md.render(':::warning Heads up\nShips :badge[v8.0]{color=indigo} under :flag[adaptive_graph]{state=on}.\n:::');
```

### remark and rehype plugins (Astro, Docusaurus, Next.js)

Drop-in plugins for unified, Astro, Docusaurus 3 (`markdown.format: 'detect'`), and Next.js with zero unified runtime dependencies:

```js
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import rehypeStringify from 'rehype-stringify';
import { remarkSmd } from 'semantic-markdown/remark';

const file = await unified()
  .use(remarkParse)
  .use(remarkSmd, { header: true })
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeStringify, { allowDangerousHtml: true })
  .process(source);
```

### Validate, trace, and project for AI agents

```ts
const diagnostics = validateSmd(source, { fileExists: (p) => fs.existsSync(p) });
const { text, applied } = applyFixes(source, diagnostics);

// Strict audience stripping while preserving 1:1 source line numbers:
const agentOnlySource = agentText(source);

// Budgeted / task-view / dependency-following reads:
const read = readSmd(source, {
  file: 'docs/spec.smd',
  sections: ['Requirements'],
  follow: '*',
  direction: 'both',
  depth: 1,
  readDocument: (p) => ({ text: fs.readFileSync(p, 'utf8') }),
});
```

## More

- **VS Code extension:** live `Preview | Graph` explorer, Block Editor, validation, workspace `#id` rename, and agent view — [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=bislink360.semantic-markdown) or `.vsix` on [GitHub Releases](https://github.com/bislink360/semantic-markdown/releases/latest)
- **Adaptive Semantic Graph RFC:** [docs/rfcs/adaptive-semantic-graph.smd](https://github.com/bislink360/semantic-markdown/blob/release/v8.0.0/docs/rfcs/adaptive-semantic-graph.smd)
- **AI agent skills & MCP setup:** [docs/guides/agent-setup.md](https://github.com/bislink360/semantic-markdown/blob/main/docs/guides/agent-setup.md)
- [Feature guide](https://github.com/bislink360/semantic-markdown/blob/main/docs/reference/features.md) · [Specification](https://github.com/bislink360/semantic-markdown/blob/main/docs/reference/spec.md) · [Compatibility policy](https://github.com/bislink360/semantic-markdown/blob/main/docs/reference/compatibility.md)

Author: **Roshan Alwis** · License: Apache-2.0
