/** Shared JSON-RPC 2.0 constants, base types and stdio console guard for LSP and MCP servers (`t-44`, `HL5`). */

export const JSONRPC_ERRORS = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
} as const;

export type JsonRpcId = string | number | null;

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcError;
}

/**
 * Redirect `console.log/info/debug/warn` to `console.error` while a stdio JSON-RPC server runs so third-party
 * output (e.g. Mermaid) never corrupts stdout, and restore the original methods once the server exits.
 */
export async function withStderrConsole<T>(run: () => Promise<T>): Promise<T> {
  const prev = { log: console.log, info: console.info, debug: console.debug, warn: console.warn };
  console.log = console.info = console.debug = console.warn = console.error;
  try {
    return await run();
  } finally {
    console.log = prev.log;
    console.info = prev.info;
    console.debug = prev.debug;
    console.warn = prev.warn;
  }
}
