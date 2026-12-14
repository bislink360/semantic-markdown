# Semantic Markdown syntax reference (spec v2)

Everything in CommonMark + GitHub-Flavored Markdown is valid. The `.smd` additions, with every attribute and allowed value, are split by topic. Read only the file for the construct you're using; `smd validate --fix` catches the rest.

| File | Covers |
|---|---|
| `syntax/basics.md` | Front matter keys, block container rules (`:::name{attrs} Title` … `:::`, nesting, closing fences), headings (`{agent=skip}`, `{#id}`), `:::agent` and `:::human` |
| `syntax/callouts.md` | `note` `info` `tip` `success` `warning` `danger` `question`, `{collapsible}`, `:::details`, GitHub alerts |
| `syntax/project.md` | Tasks (`- [ ] … :priority[P1] @owner :due[…]`), `:::decision`, `:::risk`, `:::risk-matrix`, `:::doc-health`, `::::alternatives`/`:::option`, `:::metrics`, `:::milestone`, `:::gate`, `:::incident`, `:::changelog` |
| `syntax/developer.md` | `:::api`, `:::schema`, code fence options and source embeds, `:::include`, math, Mermaid diagrams |
| `syntax/flow.md` | ```` ```flow ```` zoomable system & data-flow architecture DSL: `a.b.c` layers, 58 vendor-neutral `kind=` icons, boundaries, PII/DR/FinOps & governance links |
| `syntax/layout.md` | `tabs`/`tab`, `columns`/`column`, `compare`/`before`/`after`, `card`, `box`, `steps`, `timeline` |
| `syntax/figures-and-notes.md` | `:::figure` and `:ref`, `:::glossary`, `:::quote`, footnotes |
| `syntax/inline.md` | Inline directives (`:badge`, `:status`, `:priority`, `:due`, `:metric`, `:progress`, `:kbd`, `:mention`, `:file`, `:http`, `:sparkline`, `:flag`, `:role`), `[text]{color=…}`, `{{variables}}`, attribute lists and named colors |
| `syntax/requirements.md` | `:::requirement`, `:::constraint`, `:::acceptance`, `:::assumption`, `:::evidence`, `:::trace-matrix`, `:::dependency-graph`, question lifecycle, `supersedes`, `depends-on`, `:depends`, `:::non-goals`, `:::example`, `:::limitation`, `:::deprecated` and `:since` |
| `syntax/review.md` | `:::comment` and `:::suggestion`, revisions, stale targets and `smd review` |
| `syntax/spec-v2.md` | What `smd: 2` changes from v1, errors in every document, silencing validation rules |

New syntax goes in the topic file it belongs to, and in this table if it adds a construct.
