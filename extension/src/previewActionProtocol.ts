// Wire protocol and runtime validation for interactive actions and card quick-edits in the Semantic Markdown Preview webview.
import {
  EDITABLE_CONTAINERS,
  INTERACTIVE_ACTIONS,
  INTERACTIVE_KINDS,
  type EditableAttrField,
  type EditableBlock,
  type InteractiveAction,
  type InteractiveBlock,
  type InteractiveKind,
} from './core/interactiveEdit';

export type { EditableAttrField, EditableBlock, InteractiveAction, InteractiveBlock, InteractiveKind };

export const MAX_ACTION_TEXT = 20_000;
export const MAX_BODY_TEXT = 200_000;
const REQUEST_ID = /^[\w-]{1,64}$/;
const ATTR_NAME = /^[A-Za-z_][\w-]{0,63}$/;
const MAX_ATTR_VALUE = 2_000;
const MAX_ATTR_COUNT = 32;

/** Message posted from the preview webview to the extension host when the user interacts with a semantic block. */
export interface PreviewInteractiveMessage {
  type: 'interactiveAction';
  requestId: string;
  version: number;
  line: number;
  kind: InteractiveKind;
  action: InteractiveAction;
  text?: string;
}

/** Message posted when the user saves a quick-edit card (attributes, title, and/or body) inside the Preview. */
export interface PreviewEditBlockMessage {
  type: 'editBlock';
  requestId: string;
  version: number;
  line: number;
  kind: string;
  title?: string;
  attrs?: Record<string, string | true | null>;
  body?: string;
}

/** Reply posted back from the extension host to the preview webview once the action completes or is refused. */
export type PreviewInteractiveReply =
  | { type: 'interactiveResult'; requestId: string; ok: true; message: string; version: number }
  | { type: 'interactiveResult'; requestId: string; ok: false; error: string };

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** Validate an incoming webview payload as a `PreviewEditBlockMessage`, returning `undefined` when malformed. */
export function readPreviewEditBlockMessage(raw: unknown): PreviewEditBlockMessage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const m = raw as Record<string, unknown>;
  if (m.type !== 'editBlock') return undefined;
  if (typeof m.requestId !== 'string' || !REQUEST_ID.test(m.requestId)) return undefined;
  if (!isInt(m.version) || !isInt(m.line)) return undefined;
  if (typeof m.kind !== 'string' || !EDITABLE_CONTAINERS.includes(m.kind)) return undefined;
  if (m.title !== undefined && (typeof m.title !== 'string' || m.title.length > MAX_ATTR_VALUE)) return undefined;
  if (m.body !== undefined && (typeof m.body !== 'string' || m.body.length > MAX_BODY_TEXT)) return undefined;
  let attrs: Record<string, string | true | null> | undefined;
  if (m.attrs !== undefined) {
    if (!m.attrs || typeof m.attrs !== 'object' || Array.isArray(m.attrs)) return undefined;
    const entries = Object.entries(m.attrs as Record<string, unknown>);
    if (entries.length > MAX_ATTR_COUNT) return undefined;
    attrs = {};
    for (const [key, value] of entries) {
      if (!ATTR_NAME.test(key)) return undefined;
      if (value !== null && value !== true && (typeof value !== 'string' || value.length > MAX_ATTR_VALUE)) return undefined;
      attrs[key] = value;
    }
  }
  return {
    type: 'editBlock',
    requestId: m.requestId,
    version: m.version,
    line: m.line,
    kind: m.kind,
    ...(m.title !== undefined ? { title: m.title } : {}),
    ...(attrs !== undefined ? { attrs } : {}),
    ...(m.body !== undefined ? { body: m.body } : {}),
  };
}

/** Validate an incoming webview payload as a `PreviewInteractiveMessage`, returning `undefined` when malformed. */
export function readPreviewInteractiveMessage(raw: unknown): PreviewInteractiveMessage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const m = raw as Record<string, unknown>;
  if (m.type !== 'interactiveAction') return undefined;
  if (typeof m.requestId !== 'string' || !REQUEST_ID.test(m.requestId)) return undefined;
  if (!isInt(m.version) || !isInt(m.line)) return undefined;
  if (typeof m.kind !== 'string' || !(INTERACTIVE_KINDS as readonly string[]).includes(m.kind)) return undefined;
  if (typeof m.action !== 'string' || !(INTERACTIVE_ACTIONS as readonly string[]).includes(m.action)) return undefined;
  if (m.text !== undefined && (typeof m.text !== 'string' || m.text.length > MAX_ACTION_TEXT)) return undefined;
  return {
    type: 'interactiveAction',
    requestId: m.requestId,
    version: m.version,
    line: m.line,
    kind: m.kind as InteractiveKind,
    action: m.action as InteractiveAction,
    ...(m.text !== undefined ? { text: m.text } : {}),
  };
}
