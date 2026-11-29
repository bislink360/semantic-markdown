declare module '*.smd' {
  const content: string;
  export default content;
}
declare module '*.md' {
  const content: string;
  export default content;
}

// markdown-it plugins without type definitions of their own, used by the playground's Compare tab.
declare module 'markdown-it-footnote' {
  import type MarkdownIt from 'markdown-it';
  const footnote: (md: MarkdownIt) => void;
  export default footnote;
}
declare module 'markdown-it-emoji' {
  import type MarkdownIt from 'markdown-it';
  type EmojiPlugin = (md: MarkdownIt, options?: { shortcuts?: Record<string, string | string[]>; defs?: Record<string, string> }) => void;
  export const full: EmojiPlugin;
  export const light: EmojiPlugin;
  export const bare: EmojiPlugin;
}
