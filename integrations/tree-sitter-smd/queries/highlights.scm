;
; These cover the syntax .smd adds. Markdown itself (headings, emphasis, links, lists…) is
; highlighted by the injected markdown and markdown_inline grammars (see injections.scm).
; Capture names follow nvim-treesitter; Helix and Zed read the same names. Patterns never capture
; the same node twice, so they work whichever pattern order an editor gives precedence to.
;
; The known container and directive names below must match extension/src/core/spec.ts
; (CONTAINERS and INLINE_DIRECTIVES); extension/test/treeSitter.test.ts checks that they do.
; Names that are not known still parse and are highlighted as @tag / @function.

(front_matter_delimiter) @punctuation.delimiter

(container_fence) @punctuation.special

((container_name) @tag.builtin
  (#any-of? @tag.builtin
    "note" "info" "tip" "success" "warning" "danger" "question"
    "details" "card" "box" "tabs" "tab" "columns" "column" "steps"
    "agent" "human" "include" "decision" "risk" "risk-matrix" "timeline"
    "changelog" "figure" "quote" "glossary" "requirement" "constraint"
    "acceptance" "assumption" "evidence" "non-goals" "example" "limitation" "deprecated" "comment" "suggestion" "api"
    "trace-matrix" "dependency-graph" "doc-health"
    "alternatives" "option" "compare" "before" "after" "metrics"
    "schema" "milestone" "gate" "incident"))

((container_name) @tag
  (#not-any-of? @tag
    "note" "info" "tip" "success" "warning" "danger" "question"
    "details" "card" "box" "tabs" "tab" "columns" "column" "steps"
    "agent" "human" "include" "decision" "risk" "risk-matrix" "timeline"
    "changelog" "figure" "quote" "glossary" "requirement" "constraint"
    "acceptance" "assumption" "evidence" "non-goals" "example" "limitation" "deprecated" "comment" "suggestion" "api"
    "trace-matrix" "dependency-graph" "doc-health"
    "alternatives" "option" "compare" "before" "after" "metrics"
    "schema" "milestone" "gate" "incident"))

(container_title) @markup.heading

(attribute_list
  [
    "{"
    "}"
  ] @punctuation.bracket)

(attribute_name) @attribute

(attribute
  "=" @operator)

(attribute_value) @string

(attribute_id) @label

(attribute_class) @type

(directive
  ":" @punctuation.special)

((directive_name) @function.builtin
  (#any-of? @function.builtin
    "badge" "kbd" "progress" "mention" "status" "priority" "due" "metric" "ref"
    "depends" "since" "file" "http" "sparkline" "flag" "role"))

((directive_name) @function
  (#not-any-of? @function
    "badge" "kbd" "progress" "mention" "status" "priority" "due" "metric" "ref"
    "depends" "since" "file" "http" "sparkline" "flag" "role"))

(directive
  [
    "["
    "]"
  ] @punctuation.bracket)

(directive_content) @string

(span
  [
    "["
    "]"
  ] @punctuation.bracket)

(span_content) @markup.italic

(mark
  "==" @punctuation.delimiter)

(mark_content) @diff.plus

(math_block
  (math_delimiter) @punctuation.delimiter)

(inline_math
  "$" @punctuation.delimiter)

(math_content) @markup.math

(variable
  [
    "{{"
    "}}"
  ] @punctuation.special)

(variable_name) @constant

[
  (footnote_reference)
  (footnote_label)
] @markup.link.label

(task_checked) @markup.list.checked

(task_unchecked) @markup.list.unchecked

(code_span) @markup.raw

(code_fence_delimiter) @punctuation.delimiter

(info_string
  (language) @label)

(code_content) @markup.raw.block
