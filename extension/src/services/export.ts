import { renderPage, smdToMarkdown, type ExportOptions } from '../core';
import { notionRequests, smdToConfluence, smdToNotion } from '../core/experimental';
import { smdToPandocHtml } from '../core/pandoc';

/** Text-producing single-document export formats shared by CLI and VS Code. */
export type TextExportFormat = 'html' | 'md' | 'pandoc-html' | 'confluence' | 'notion';

export interface TextExportOptions extends ExportOptions {
  /** Standalone HTML only: emit content security policy (default: true). */
  contentPolicy?: boolean;
  /** Standalone HTML only: due/overdue date reference. */
  today?: string;
  /** Standalone HTML only: fixed CSP nonce. */
  nonce?: string;
}

export interface TextExportDescriptor {
  readonly name: TextExportFormat;
  readonly extension: string;
  readonly render: (text: string, options: TextExportOptions) => string;
}

/** Declarative registry for text-based single-document exporters. */
export const TEXT_EXPORT_FORMATS: Readonly<Record<TextExportFormat, TextExportDescriptor>> = {
  html: {
    name: 'html',
    extension: '.html',
    render: (text, opts) => renderPage(text, {
      readFile: opts.readFile,
      file: opts.file,
      lang: opts.lang,
      comments: opts.comments,
      contentPolicy: opts.contentPolicy,
      today: opts.today,
      nonce: opts.nonce,
    }),
  },
  md: {
    name: 'md',
    extension: '.md',
    render: (text, opts) => smdToMarkdown(text, { readFile: opts.readFile, file: opts.file, comments: opts.comments }),
  },
  'pandoc-html': {
    name: 'pandoc-html',
    extension: '.html',
    render: (text, opts) => smdToPandocHtml(text, { readFile: opts.readFile, file: opts.file, lang: opts.lang, comments: opts.comments }),
  },
  confluence: {
    name: 'confluence',
    extension: '.confluence.xml',
    render: (text, opts) => smdToConfluence(text, { readFile: opts.readFile, file: opts.file, lang: opts.lang, comments: opts.comments }),
  },
  notion: {
    name: 'notion',
    extension: '.notion.json',
    render: (text, opts) => `${JSON.stringify(notionRequests(smdToNotion(text, { readFile: opts.readFile, file: opts.file, lang: opts.lang, comments: opts.comments })), null, 2)}\n`,
  },
};

/** Render a `.smd` document into one of the registered text export formats. */
export function exportDocumentText(format: TextExportFormat, text: string, options: TextExportOptions = {}): string {
  return TEXT_EXPORT_FORMATS[format].render(text, options);
}
