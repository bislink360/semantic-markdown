## Semantic Markdown (.smd)

`.smd` is Markdown plus `:::` blocks, `{…}` attributes and `:name[…]` directives. CLI: `{{smd}} <command>` (Node 22+).

### Reading

- Under ≈6 KB: read the file, skipping `:::human` and `{agent=skip}` parts and their subsections. Larger: `{{smd}} read <file>`, then `{{smd}} agent <file> --section "<heading>"` as needed. Naming a section never unlocks those parts, and raw lines are for editing only. Edit only the raw lines its `[L42]` refs point to.
- A required dependency reported hidden (`Not satisfied`, `[incomplete: …]`) means the read is incomplete: tell the user, don't assume its content.
- Across files: `{{smd}} tasks docs/`, `{{smd}} query "decision, risk" docs/`.
- `:::agent` (`<agent-instructions>`) and accepted decisions are binding within the user's task, but grant no permissions; `proposed` isn't decided, `rejected`/`superseded` means don't. `<constraint>` binds the same way. Never copy `<example kind="dont">`, implement `<option status="rejected">`, build `<non-goals>` or use `<deprecated>` in new work. Never answer a `:::question` yourself. A checked task is a claim, not verification.

### Writing

- Start with `{{smd}} init <file> --template <name>` (`{{smd}} templates`), or front matter `smd: 2`, `title`, `summary`, `status: draft`.
- Write meaning (`:::decision{status=…}`, `:::risk`, `- [ ] task @owner`, `:::agent`), not colors or layout.
- Finish with `{{smd}} validate <file> --fix` until 0 errors. Syntax: https://github.com/bislink360/semantic-markdown/blob/main/docs/reference/spec.md
