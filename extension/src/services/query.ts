import {
  queryDocuments, queryView, withheldMatches,
  type DocumentRead, type QueryDocumentsResult, type QueryViewResult, type Selector,
} from '../core';

/** A document loaded for querying, with its display name (relative or CLI path) and text. */
export interface QuerySource {
  readonly path: string;
  readonly text: string;
  readonly readFile?: (relativePath: string) => string | undefined;
}

export interface WorkspaceQueryOptions {
  brief?: boolean;
  lineRefs?: boolean;
  today?: string;
  constraints?: boolean;
  follow?: string;
  direction?: 'out' | 'in' | 'both';
  depth?: number;
  readDocument?: (filePath: string) => DocumentRead;
}

export interface ContractQueryOptions {
  brief?: boolean;
  lineRefs?: boolean;
  today?: string;
  provenance?: boolean;
  includedInstructions?: 'carry' | 'off';
}

export interface ContractViewItem {
  readonly file: string;
  readonly result: QueryViewResult;
}

export interface ContractQueryResult {
  readonly views: ContractViewItem[];
  readonly withheld: number;
}

/**
 * Shared agent-facing workspace query used by CLI `smd query` and MCP `query`.
 * Always enforces `forAgents: true` so `{agent=skip}` and `:::human` content is withheld and counted uniformly.
 */
export function runWorkspaceQuery(
  sources: readonly QuerySource[],
  selectors: readonly Selector[],
  options: WorkspaceQueryOptions = {},
): QueryDocumentsResult {
  return queryDocuments(
    sources.map((s) => ({ path: s.path, text: s.text })),
    [...selectors],
    {
      brief: options.brief,
      lineRefs: options.lineRefs,
      today: options.today,
      constraints: options.constraints,
      forAgents: true,
      ...(options.follow !== undefined
        ? { follow: options.follow, direction: options.direction, depth: options.depth, readDocument: options.readDocument }
        : {}),
    },
  );
}

/**
 * Shared contract-aware query (`--contract` / MCP `contract: true`): reads each source once, computes both
 * `queryView` and `withheldMatches` without re-reading files from disk.
 */
export function runContractQuery(
  sources: readonly QuerySource[],
  selector: string,
  options: ContractQueryOptions = {},
): ContractQueryResult {
  const views: ContractViewItem[] = [];
  let withheld = 0;
  for (const source of sources) {
    withheld += withheldMatches(source.text, selector, options.today);
    const result = queryView(source.text, selector, {
      brief: options.brief,
      lineRefs: options.lineRefs,
      today: options.today,
      readFile: source.readFile,
      file: source.path,
      provenance: options.provenance,
      ...(options.includedInstructions ? { includedInstructions: options.includedInstructions } : {}),
    });
    if (result) views.push({ file: source.path, result });
  }
  return { views, withheld };
}
