// Bridge re-exporting the open-source Markdown packages installed in extension/node_modules
// for playground/src/compareMarkdown.ts (until root npm workspaces hoist dependencies).
export { default as MarkdownIt, type StateCore, type Token } from 'markdown-it';
export { default as githubAlerts } from 'markdown-it-github-alerts';
export { default as mathKatex } from '@vscode/markdown-it-katex';
export { default as footnotes } from 'markdown-it-footnote';
export { full as emoji } from 'markdown-it-emoji';
