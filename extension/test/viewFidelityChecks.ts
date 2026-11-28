import assert from 'node:assert/strict';
import { agentView, CONTAINERS, validateSmd, type ContainerSpec } from '../src/core';
import { idOwners } from '../src/core/parse';
import { querySmd } from '../src/core/query';

/**
 * The view fidelity rules as checks of one block kind, read from the block registry (CONTAINERS). viewFidelity.test.ts
 * runs each on every declared kind, and registryProbe.ts on a kind declared only there (R11, AC18).
 */

export const doc = (...body: string[]) => `---\nsmd: 2\ntitle: T\n---\n\n${body.join('\n')}\n`;
export const kinds = () => Object.keys(CONTAINERS);

export interface BlockOptions { id?: string; attrs?: string; body?: string }

/** A value a required attribute accepts: its first allowed value, else a plain word. */
const requiredValue = (spec: ContainerSpec, key: string) => spec.values?.[key]?.[0] ?? 'x';

/** The lines of one block of `kind`, inside the parent the registry asks for, with its required attributes. */
export function block(kind: string, options: BlockOptions = {}): string[] {
  const spec = CONTAINERS[kind];
  const required = (spec.required ?? []).map((key) => `${key}=${requiredValue(spec, key)}`);
  const items = [options.id ? `#${options.id}` : '', ...required, options.attrs ?? ''].filter(Boolean).join(' ');
  const lines = [`:::${kind}${items ? `{${items}}` : ''}`, options.body ?? bodyOf(kind), ':::'];
  return spec.parent ? [`::::${spec.parent}`, ...lines, '::::'] : lines;
}

export const bodyOf = (kind: string) => `Body of ${kind}.`;
export const idOf = (kind: string) => `b.${kind}.1`;
/** A line that refers to `id` and that every view shows: an open task that depends on it. */
export const referrer = (id: string) => `- [ ] Use it :depends[${id}]`;

/** Whether the view gives `id` on the block that has it, in either form a view writes. */
export const showsId = (view: string, id: string) => view.includes(`id="${id}"`) || view.includes(`{#${id}}`);
/** The view line that gives `id`. */
export const headLine = (view: string, id: string) => view.split('\n').find((l) => l.includes(`id="${id}"`) || l.includes(`{#${id}}`)) ?? '';
/** The `key="…"` keys of a view line, without the id and a title. */
export const shownKeys = (line: string) => [...line.matchAll(/ ([a-z][\w-]*)="/g)].map((m) => m[1]).filter((k) => k !== 'id' && k !== 'title');

export const errors = (text: string, codes?: readonly string[]) =>
  validateSmd(text).filter((d) => d.severity === 'error' && (!codes || codes.includes(d.code)));

export const ID_CODES = ['id/duplicate', 'id/grammar', 'figure/duplicate-id', 'ref/unknown', 'ref/ambiguous', 'figure/unknown-ref', 'link/missing-anchor', 'attrs/syntax'];
export const view = (text: string) => agentView(text, { today: '2026-01-01' }).text;

export const REJECTED: ReadonlyArray<[id: string, char: string]> = [['a:b', ':'], ['a/b', '/'], ['café', 'é'], ['a.', '.']];

export function checkDottedId(kind: string): void {
  const id = idOf(kind);
  const text = doc('## Section {#s.1}', '', ...block(kind, { id }), '', referrer(id), `- [ ] Back to the section :depends[s.1]`);
  assert.ok(idOwners(text).has(id), `${kind}: the id "${id}" is given as written`);
  assert.deepEqual(validateSmd(text).filter((d) => ID_CODES.includes(d.code)), [], `${kind}: no id or reference problem`);
  const shown = view(text);
  assert.doesNotMatch(shown, /no block has this id|resolution failed/, `${kind}: every reference resolves`);
  if (shown.includes(bodyOf(kind))) assert.ok(showsId(shown, id), `${kind}: a referenced id is shown as written\n${shown}`);
}

export function checkRejected(kind: string): void {
  for (const [id, char] of REJECTED) {
    const found = errors(doc(...block(kind, { id })), ['id/grammar']);
    assert.equal(found.length, 1, `${kind}: {#${id}} is one id/grammar error, got ${JSON.stringify(validateSmd(doc(...block(kind, { id }))))}`);
    assert.ok(found[0].message.includes(`"${char}"`), `${kind}: the message names "${char}": ${found[0].message}`);
    assert.ok(found[0].message.includes(`:::${kind}`), `${kind}: the message names the construct: ${found[0].message}`);
    assert.match(found[0].message, /letters.*digits/, `${kind}: the message states the rule`);
  }
}

export function checkNoUnwrittenValue(kind: string): void {
  const id = idOf(kind);
  const shown = view(doc(...block(kind, { id }), '', referrer(id)));
  if (!showsId(shown, id)) return;
  const written = new Set(CONTAINERS[kind].required ?? []);
  const extra = shownKeys(headLine(shown, id)).filter((k) => !written.has(k));
  assert.deepEqual(extra, [], `${kind}: the view states only what the source writes\n${shown}`);
}

export function checkWrittenDefault(kind: string): void {
  const id = idOf(kind);
  for (const [key, value] of Object.entries(CONTAINERS[kind].defaults ?? {})) {
    const shown = view(doc(...block(kind, { id, attrs: `${key}=${value}` }), '', referrer(id)));
    if (!shown.includes(bodyOf(kind))) continue;
    assert.ok(headLine(shown, id).toLowerCase().includes(value.toLowerCase()), `${kind}: the written ${key}=${value} is shown\n${shown}`);
  }
}

export function checkQueryDefault(kind: string): void {
  for (const [key, value] of Object.entries(CONTAINERS[kind].defaults ?? {})) {
    const text = doc(...block(kind, { id: idOf(kind) }));
    const found = querySmd(text, `${kind}[${key}=${value}]`);
    assert.equal(found.length, 1, `${kind}[${key}=${value}] matches a block that leaves ${key} out`);
    assert.equal(found[0].attrs[key], value, `${kind}: the query result keeps the default`);
  }
}

export function checkUnreferencedId(kind: string): void {
  const id = idOf(kind);
  const shown = view(doc(...block(kind, { id })));
  if (!shown.includes(bodyOf(kind))) return;
  assert.equal(showsId(shown, id), !!CONTAINERS[kind].showsId, `${kind}: an id nothing refers to is shown only where the registry says so\n${shown}`);
}

export function checkDuplicate(kind: string): void {
  const id = idOf(kind);
  const found = errors(doc(...block(kind, { id }), '', ...block(kind, { id })), ['id/duplicate', 'figure/duplicate-id']);
  assert.equal(found.length, 1, `${kind}: a duplicate id is an error`);
  assert.ok(found[0].message.includes(id) && /agent/i.test(found[0].message), `${kind}: ${found[0].message}`);
}

/** The checks of R1, R2, R3 and R7 that run on one kind. */
export const KIND_CHECKS: ReadonlyArray<(kind: string) => void> = [checkDottedId, checkRejected, checkNoUnwrittenValue, checkWrittenDefault, checkQueryDefault, checkUnreferencedId, checkDuplicate];
