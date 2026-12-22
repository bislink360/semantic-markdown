// Block Editor wire protocol: message types, runtime validation (readEditorMessage), and image magic-byte sniffing.
import { FRONT_MATTER_FIELDS } from './core/frontMatterEdit';
import {
  INTERACTIVE_ACTIONS,
  type InteractiveAction,
  type InteractiveKind,
} from './core/interactiveEdit';
import type { LineRange } from './core/sourceEdit';
import { TABLE_ALIGNS, type TableAlign, type TableCellRef } from './core/tableEdit';

export type DiagnosticSeverity = 'error' | 'warning' | 'info';

/** A problem VS Code reports on a line. */
export interface LineDiagnostic {
  line: number;
  message: string;
  severity: DiagnosticSeverity;
}

/** Where a template goes when it isn't put after a block. */
export type InsertPosition = 'start' | 'end';
export type MoveDirection = 'up' | 'down';
export type { TableAlign };
/** Where a dropped block goes when it isn't put before a sibling: after the last one. */
export const END = 'end';

/** What the editor page asks for. Anything else it sends is ignored. */
export type EditorMessage =
  | { type: 'ready' }
  | { type: 'edit'; key: string; baseVersion: number; oldText: string; newText: string; editId: string }
  | { type: 'insert'; template: string; atKey?: string; position?: InsertPosition; editId?: string }
  | { type: 'delete'; key: string; editId?: string }
  | MoveMessage
  | { type: 'setAttr'; key: string; name: string; value: string | true | null; editId?: string }
  | { type: 'setTitle'; key: string; title: string; editId?: string }
  | SetInlineMessage
  | TableMessage
  | { type: 'addFrontMatter'; editId?: string }
  | SetFrontMatterMessage
  | ImageMessage
  | { type: 'getFixes'; key: string; requestId: number }
  | ApplyFixMessage
  | ReviewMessage
  | InteractiveMessage
  | { type: 'toggleTask'; line: number }
  | { type: 'openLink'; href: string }
  | { type: 'revealLine'; line: number }
  | { type: 'flushed'; requestId: number };

export interface SetInlineMessage {
  type: 'setInline';
  key: string;
  index: number;
  name: string;
  content?: string;
  attrs?: Record<string, string | null>;
  editId?: string;
}

export type TableMessage =
  | { type: 'tableCell'; key: string; row: number; col: number; text: string; editId?: string }
  | { type: 'tableRow'; key: string; op: 'insert' | 'delete'; at: number; editId?: string }
  | { type: 'tableCol'; key: string; op: 'insert' | 'delete' | 'align'; at: number; align?: TableAlign; editId?: string }
  | { type: 'tableAlign'; key: string; editId?: string };

export type MoveMessage =
  | { type: 'move'; key: string; direction: MoveDirection; to?: undefined; editId?: string }
  | { type: 'move'; key: string; to: string; direction?: undefined; editId?: string };

export interface ImageMessage {
  type: 'image';
  mime: string;
  data: string;
  name?: string;
  atKey?: string;
  position?: 'end';
  editId?: string;
}

export interface SetFrontMatterMessage {
  type: 'setFrontMatter';
  key: string;
  name: string;
  value: string | string[] | null;
  editId?: string;
}

export interface ApplyFixMessage {
  type: 'applyFix';
  key: string;
  index: number;
  version: number;
  confirm?: true;
  editId?: string;
}

/** What a review block's buttons do (feedback loop RFC): accept or reject a suggestion, resolve a comment, rebase a stale item. */
export type ReviewAction = 'accept' | 'reject' | 'resolve' | 'rebase';
export const REVIEW_ACTIONS: readonly ReviewAction[] = ['accept', 'reject', 'resolve', 'rebase'];

export interface ReviewMessage {
  type: 'review';
  key: string;
  action: ReviewAction;
  editId?: string;
}

export type { InteractiveAction, InteractiveKind };

export interface InteractiveMessage {
  type: 'interactive';
  key: string;
  action: InteractiveAction;
  text?: string;
  editId?: string;
}

export interface InteractiveView {
  kind: InteractiveKind;
  id?: string;
  status: string;
  actions: InteractiveAction[];
}

/** The messages the session itself answers; the provider runs the others (toggleTask, openLink, revealLine). */
export type SessionMessage = Exclude<EditorMessage, { type: 'toggleTask' | 'openLink' | 'revealLine' }>;

export interface BlockProblems {
  count: number;
  severity: DiagnosticSeverity;
  messages: string[];
}

export type FormFieldKind = 'title' | 'select' | 'flag' | 'text' | 'color' | 'date' | 'list';

export interface FormField {
  name: string;
  kind: FormFieldKind;
  label: string;
  value: string;
  options?: string[];
  refused?: string;
}

export interface ContainerForm {
  name: string;
  fields: FormField[];
}

export interface InlineView {
  index: number;
  name: string;
  label: string;
  text: string;
  fields?: FormField[];
}

export interface BlockView {
  key: string;
  kind: 'block' | 'gap';
  type: string;
  container?: string;
  start: number;
  end: number;
  source: string;
  blank?: boolean;
  html?: string;
  children?: BlockView[];
  form?: ContainerForm;
  problems?: BlockProblems;
  inline?: InlineView[];
  table?: TableView;
  review?: ReviewView;
  interactive?: InteractiveView;
}

export interface ReviewView {
  type: 'comment' | 'suggestion';
  status: string;
  stale: boolean;
  actions: ReviewAction[];
}

export interface TableView {
  rows?: string[][];
  aligns?: TableAlign[];
  refused?: string;
}

export interface FrontMatterView {
  key: string;
  start: number;
  end: number;
  source: string;
  problems?: BlockProblems;
  fields?: FormField[];
  formRefused?: string;
}

export interface TemplateView {
  name: string;
  description?: string;
}

export interface RenderMessage {
  type: 'render';
  version: number;
  open: string;
  header: string;
  toc: string;
  tail: string;
  themePref: string;
  frontMatter: FrontMatterView | null;
  blocks: BlockView[];
  renamed: Record<string, string>;
  pins: Record<string, LineRange>;
  templates: TemplateView[];
}

export interface FocusRequest {
  line: number;
  edit?: boolean;
  select?: { from: number; to: number };
  inline?: number;
  cell?: TableCellRef;
}

export type FixScope = 'block' | 'lines' | 'files';

export interface FixView {
  title: string;
  scope: FixScope;
}

export interface FixesMessage {
  type: 'fixes';
  requestId: number;
  key: string;
  version: number;
  fixes: FixView[];
  error?: string;
}

export type HostMessage =
  | RenderMessage
  | FixesMessage
  | { type: 'confirmFix'; editId?: string; key: string; index: number; version: number; text: string }
  | { type: 'ack'; editId: string; version: number; focus?: FocusRequest }
  | { type: 'conflict'; editId: string; key: string; currentText: string | null }
  | { type: 'notice'; editId?: string; text: string; fallback?: string }
  | { type: 'flush'; requestId: number };

// Message validation (as readPosition in previewSync.ts: anything malformed is ignored)

/** The longest text an edit may carry (characters). */
export const MAX_TEXT = 4_000_000;
const KEY = /^[0-9a-z]{1,16}#\d{1,9}$/;
const ID = /^[\w-]{1,64}$/;
const ATTR_NAME = /^[A-Za-z_][\w-]{0,63}$/;
export const MAX_VALUE = 2000;

type Raw = Record<string, unknown>;
type Reader = (m: Raw) => EditorMessage | undefined;

const isKey = (v: unknown): v is string => typeof v === 'string' && KEY.test(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isText = (v: unknown, max = MAX_TEXT): v is string => typeof v === 'string' && v.length <= max;
const isId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
const optionalId = (v: unknown): boolean => v === undefined || isId(v);
const withId = (message: EditorMessage, editId: unknown): EditorMessage => (isId(editId) ? ({ ...message, editId } as EditorMessage) : message);

function readValue(v: unknown): string | true | null | undefined {
  if (v === null || v === true) return v;
  return isText(v, MAX_VALUE) ? v : undefined;
}

function readInsert(m: Raw): EditorMessage | undefined {
  if (!isText(m.template, 200) || !optionalId(m.editId)) return undefined;
  if (m.atKey !== undefined) return isKey(m.atKey) ? withId({ type: 'insert', template: m.template, atKey: m.atKey }, m.editId) : undefined;
  if (m.position === 'start' || m.position === 'end') return withId({ type: 'insert', template: m.template, position: m.position }, m.editId);
  return undefined;
}

function readSetAttr(m: Raw): EditorMessage | undefined {
  const value = readValue(m.value);
  if (!isKey(m.key) || typeof m.name !== 'string' || !ATTR_NAME.test(m.name) || value === undefined || !optionalId(m.editId)) return undefined;
  return withId({ type: 'setAttr', key: m.key, name: m.name, value }, m.editId);
}

const MAX_INLINE = 10_000;
const MAX_INLINE_ATTRS = 16;
const INLINE_NAME = /^[a-z][a-z0-9-]{0,31}$/;

function readInlineAttrs(v: unknown): Record<string, string | null> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const entries = Object.entries(v);
  if (entries.length > MAX_INLINE_ATTRS) return undefined;
  const valid = entries.every(([name, value]) => ATTR_NAME.test(name) && (value === null || isText(value, MAX_VALUE)));
  return valid ? Object.fromEntries(entries as [string, string | null][]) : undefined;
}

function readSetInline(m: Raw): EditorMessage | undefined {
  if (!isKey(m.key) || !isCount(m.index) || m.index > MAX_INLINE || typeof m.name !== 'string' || !INLINE_NAME.test(m.name) || !optionalId(m.editId)) {
    return undefined;
  }
  const message: SetInlineMessage = { type: 'setInline', key: m.key, index: m.index, name: m.name };
  if (m.content !== undefined) {
    if (!isText(m.content, MAX_VALUE)) return undefined;
    message.content = m.content;
  }
  if (m.attrs !== undefined) {
    const attrs = readInlineAttrs(m.attrs);
    if (!attrs) return undefined;
    message.attrs = attrs;
  }
  return withId(message, m.editId);
}

const MAX_TABLE_INDEX = 100_000;
const MAX_CELL = 10_000;
const isIndex = (v: unknown): v is number => isCount(v) && v <= MAX_TABLE_INDEX;

function readTableCell(m: Raw): EditorMessage | undefined {
  if (!isKey(m.key) || !isIndex(m.row) || !isIndex(m.col) || !isText(m.text, MAX_CELL) || !optionalId(m.editId)) return undefined;
  return withId({ type: 'tableCell', key: m.key, row: m.row, col: m.col, text: m.text }, m.editId);
}

function readTableRow(m: Raw): EditorMessage | undefined {
  if (!isKey(m.key) || (m.op !== 'insert' && m.op !== 'delete') || !isIndex(m.at) || !optionalId(m.editId)) return undefined;
  return withId({ type: 'tableRow', key: m.key, op: m.op, at: m.at }, m.editId);
}

function readTableCol(m: Raw): EditorMessage | undefined {
  if (!isKey(m.key) || (m.op !== 'insert' && m.op !== 'delete' && m.op !== 'align') || !isIndex(m.at) || !optionalId(m.editId)) return undefined;
  if (m.op !== 'align') return m.align === undefined ? withId({ type: 'tableCol', key: m.key, op: m.op, at: m.at }, m.editId) : undefined;
  const align = TABLE_ALIGNS.find((a) => a === m.align);
  return align ? withId({ type: 'tableCol', key: m.key, op: 'align', at: m.at, align }, m.editId) : undefined;
}

/** The image types the page may send, and the extension each is saved with (as editing.ts's imageExtension). */
export const IMAGE_TYPES: Readonly<Record<string, string>> = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/bmp': '.bmp', 'image/avif': '.avif', 'image/svg+xml': '.svg',
};
/** The largest image the page may send: 10 MB, and its base64 length. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_BASE64 = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function readImage(m: Raw): EditorMessage | undefined {
  const typed = typeof m.mime === 'string' && Object.hasOwn(IMAGE_TYPES, m.mime);
  const data = typeof m.data === 'string' && m.data.length > 0 && m.data.length <= MAX_IMAGE_BASE64 && m.data.length % 4 === 0 && BASE64.test(m.data);
  if (!typed || !data || (m.name !== undefined && !isLine(m.name)) || !optionalId(m.editId)) return undefined;
  const message: ImageMessage = { type: 'image', mime: m.mime as string, data: m.data as string };
  if (typeof m.name === 'string') message.name = m.name.slice(0, 200);
  if (m.atKey !== undefined) {
    if (!isKey(m.atKey)) return undefined;
    message.atKey = m.atKey;
  } else if (m.position !== 'end') {
    return undefined;
  } else {
    message.position = 'end';
  }
  return withId(message, m.editId);
}

const MAGIC: Readonly<Record<string, (b: Uint8Array) => boolean>> = {
  'image/png': (b) => starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  'image/jpeg': (b) => starts(b, [0xff, 0xd8, 0xff]),
  'image/gif': (b) => starts(b, [0x47, 0x49, 0x46, 0x38]),
  'image/webp': (b) => starts(b, [0x52, 0x49, 0x46, 0x46]) && ascii(b, 8, 12) === 'WEBP',
  'image/bmp': (b) => starts(b, [0x42, 0x4d]),
  'image/avif': (b) => ascii(b, 4, 8) === 'ftyp' && /^avi[fs]$/.test(ascii(b, 8, 12)),
  'image/svg+xml': (b) => /<svg[\s>]/.test(ascii(b, 0, Math.min(b.length, 4096))),
};
const starts = (b: Uint8Array, magic: readonly number[]) => magic.every((byte, i) => b[i] === byte);
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/** An image's bytes, if they are what its type says (by their first bytes); else why it is refused. */
export function imageBytes(mime: string, data: string): Uint8Array | { refused: string } {
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  } catch {
    return { refused: 'The image could not be read.' };
  }
  if (bytes.length > MAX_IMAGE_BYTES) return { refused: 'The image is larger than 10 MB.' };
  const check = MAGIC[mime];
  return check?.(bytes) ? bytes : { refused: `That file is not the ${IMAGE_TYPES[mime]?.slice(1).toUpperCase() ?? 'image'} it says it is.` };
}

function readMove(m: Raw): EditorMessage | undefined {
  if (!isKey(m.key) || !optionalId(m.editId)) return undefined;
  if (m.to === undefined) return m.direction === 'up' || m.direction === 'down' ? withId({ type: 'move', key: m.key, direction: m.direction }, m.editId) : undefined;
  return m.direction === undefined && (isKey(m.to) || m.to === END) ? withId({ type: 'move', key: m.key, to: m.to }, m.editId) : undefined;
}

const MAX_LIST_ITEMS = 200;
const isLine = (v: unknown): v is string => isText(v, MAX_VALUE) && !/[\r\n]/.test(v);

function readSetFrontMatter(m: Raw): EditorMessage | undefined {
  if (!isKey(m.key) || typeof m.name !== 'string' || !FRONT_MATTER_FIELDS.includes(m.name) || !optionalId(m.editId)) return undefined;
  const list = Array.isArray(m.value) && m.value.length <= MAX_LIST_ITEMS && m.value.every((item) => isLine(item) && item.trim() !== '');
  if (m.value !== null && !isLine(m.value) && !list) return undefined;
  const value = list ? [...(m.value as string[])] : (m.value as string | null);
  return withId({ type: 'setFrontMatter', key: m.key, name: m.name, value }, m.editId);
}

/** The most quick fixes the host lists for a block. */
export const MAX_FIXES = 50;

function readApplyFix(m: Raw): EditorMessage | undefined {
  if (!isKey(m.key) || !isCount(m.index) || m.index >= MAX_FIXES || !isCount(m.version) || !optionalId(m.editId)) return undefined;
  if (m.confirm !== undefined && m.confirm !== true) return undefined;
  const message: ApplyFixMessage = { type: 'applyFix', key: m.key, index: m.index, version: m.version };
  if (m.confirm) message.confirm = true;
  return withId(message, m.editId);
}

const READERS: Readonly<Record<string, Reader>> = {
  ready: () => ({ type: 'ready' }),
  edit: (m) =>
    isKey(m.key) && isCount(m.baseVersion) && isText(m.oldText) && isText(m.newText) && isId(m.editId)
      ? { type: 'edit', key: m.key, baseVersion: m.baseVersion, oldText: m.oldText, newText: m.newText, editId: m.editId }
      : undefined,
  insert: readInsert,
  delete: (m) => (isKey(m.key) && optionalId(m.editId) ? withId({ type: 'delete', key: m.key }, m.editId) : undefined),
  move: readMove,
  setAttr: readSetAttr,
  setTitle: (m) =>
    isKey(m.key) && isText(m.title, MAX_VALUE) && optionalId(m.editId) ? withId({ type: 'setTitle', key: m.key, title: m.title }, m.editId) : undefined,
  setInline: readSetInline,
  tableCell: readTableCell,
  tableRow: readTableRow,
  tableCol: readTableCol,
  tableAlign: (m) => (isKey(m.key) && optionalId(m.editId) ? withId({ type: 'tableAlign', key: m.key }, m.editId) : undefined),
  addFrontMatter: (m) => (optionalId(m.editId) ? withId({ type: 'addFrontMatter' }, m.editId) : undefined),
  setFrontMatter: readSetFrontMatter,
  image: readImage,
  getFixes: (m) => (isKey(m.key) && isCount(m.requestId) ? { type: 'getFixes', key: m.key, requestId: m.requestId } : undefined),
  applyFix: readApplyFix,
  review: (m) => (isKey(m.key) && REVIEW_ACTIONS.includes(m.action as ReviewAction) && optionalId(m.editId)
    ? withId({ type: 'review', key: m.key, action: m.action as ReviewAction }, m.editId) : undefined),
  interactive: (m) => {
    if (!isKey(m.key) || !INTERACTIVE_ACTIONS.includes(m.action as InteractiveAction) || !optionalId(m.editId)) return undefined;
    if (m.text !== undefined && !isText(m.text, 20_000)) return undefined;
    const msg: InteractiveMessage = { type: 'interactive', key: m.key, action: m.action as InteractiveAction };
    if (typeof m.text === 'string') msg.text = m.text;
    return withId(msg, m.editId);
  },
  toggleTask: (m) => (isCount(m.line) ? { type: 'toggleTask', line: m.line } : undefined),
  openLink: (m) => (isText(m.href, 4096) && m.href !== '' ? { type: 'openLink', href: m.href } : undefined),
  revealLine: (m) => (isCount(m.line) ? { type: 'revealLine', line: m.line } : undefined),
  flushed: (m) => (isCount(m.requestId) ? { type: 'flushed', requestId: m.requestId } : undefined),
};

/** A message from the editor page, or undefined when it is not one (wrong type, missing or malformed fields). */
export function readEditorMessage(raw: unknown): EditorMessage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const m = raw as Raw;
  if (typeof m.type !== 'string' || !Object.hasOwn(READERS, m.type)) return undefined;
  return READERS[m.type](m);
}
