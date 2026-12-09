import yaml, { type Schema, type Type } from 'js-yaml';

export interface FrontMatter {
  /** Parsed YAML (empty object when there is no front matter). */
  data: Record<string, unknown>;
  /** True when a front matter block exists. */
  present: boolean;
  /** Zero-based line index of the first body line. */
  bodyStartLine: number;
  /** Markdown body with the front matter removed. */
  body: string;
  error?: { message: string; line: number };
}

/**
 * Split `---` YAML front matter from the Markdown body. CORE_SCHEMA is used
 * so dates such as `updated: 2026-09-01` stay plain strings.
 */
export function parseFrontMatter(text: string): FrontMatter {
  return splitFrontMatter(text, yaml.CORE_SCHEMA);
}

/** The YAML types whose values a document shows differently from how they are written: `2.10` is 2.1, `True` is true. */
const RESPELLED = ['bool', 'int', 'float'] as const;

/**
 * CORE_SCHEMA, except that a plain scalar YAML reads as a boolean or a number stays the text written in the source
 * (`2.10`, `True`, `0x1F`, `1e3`). Quoted, block and null values read as in CORE_SCHEMA.
 */
const SOURCE_SPELLING = yaml.CORE_SCHEMA.extend({
  implicit: RESPELLED.map((name) => {
    // js-yaml exports its types at run time; its typings leave them (and their tag) out.
    const type = (yaml as unknown as { types: Record<(typeof RESPELLED)[number], Type & { tag: string }> }).types[name];
    return new yaml.Type(type.tag, { kind: 'scalar', resolve: (data: string) => type.resolve(data), construct: (data: string) => data });
  }),
});

/**
 * The front matter data of `text` as spec v2 shows it (SPEC §4.7): what {@link parseFrontMatter} reads, except that
 * every plain number and boolean, in lists and nested mappings too, is the string written in the YAML source
 * (`version: 2.10` is `"2.10"`, not 2.1). Undefined when the text has no front matter, or front matter that doesn't parse.
 */
export function sourceSpelledData(text: string): Record<string, unknown> | undefined {
  const fm = splitFrontMatter(text, SOURCE_SPELLING);
  return fm.present && !fm.error ? fm.data : undefined;
}

const MAX_FRONTMATTER_CHARS = 128 * 1024;
const MAX_YAML_ALIASES = 64;
const MAX_FM_CACHE = 64;

interface CachedYaml {
  data: Record<string, unknown>;
  error?: { message: string; line: number };
}

const yamlCache = new Map<string, CachedYaml>();

function cloneYaml<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(cloneYaml) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    Object.defineProperty(out, k, { value: cloneYaml(v), enumerable: true, configurable: true, writable: true });
  }
  return out as T;
}

function parseYamlCached(raw: string, schema: Schema, schemaKey: 'core' | 'source'): CachedYaml {
  const key = `${schemaKey}\0${raw}`;
  const cached = yamlCache.get(key);
  if (cached) {
    yamlCache.delete(key);
    yamlCache.set(key, cached);
    return { data: cloneYaml(cached.data), ...(cached.error ? { error: { ...cached.error } } : {}) };
  }
  let entry: CachedYaml;
  if (raw.length > MAX_FRONTMATTER_CHARS) {
    entry = { data: {}, error: { message: `Front matter exceeds the ${MAX_FRONTMATTER_CHARS} byte limit.`, line: 1 } };
  } else {
    const aliases = raw.match(/(?:^|[\s,[\]{}])\*[^\s,[\]{}]+/g);
    if (aliases && aliases.length > MAX_YAML_ALIASES) {
      entry = { data: {}, error: { message: `Front matter has too many YAML aliases (limit ${MAX_YAML_ALIASES}).`, line: 1 } };
    } else {
      try {
        const loaded = yaml.load(raw, { schema });
        if (loaded !== undefined && loaded !== null && (typeof loaded !== 'object' || Array.isArray(loaded))) {
          entry = { data: {}, error: { message: 'Front matter must be a YAML mapping (key: value pairs).', line: 1 } };
        } else {
          entry = { data: (loaded as Record<string, unknown>) ?? {} };
        }
      } catch (e) {
        const err = e as { reason?: string; message: string; mark?: { line: number } };
        entry = { data: {}, error: { message: `Invalid YAML front matter: ${err.reason ?? err.message}`, line: 1 + (err.mark?.line ?? 0) } };
      }
    }
  }
  if (yamlCache.size >= MAX_FM_CACHE) {
    const oldest = yamlCache.keys().next().value;
    if (oldest !== undefined) yamlCache.delete(oldest);
  }
  yamlCache.set(key, entry);
  return { data: cloneYaml(entry.data), ...(entry.error ? { error: { ...entry.error } } : {}) };
}

function splitFrontMatter(text: string, schema: Schema): FrontMatter {
  // Scan only the front matter prefix line-by-line instead of splitting the entire document body.
  const firstNl = text.indexOf('\n');
  const firstLine = (firstNl === -1 ? text : text.slice(0, firstNl)).replace(/\r$/, '');
  if (firstLine.trimEnd() !== '---') {
    return { data: {}, present: false, bodyStartLine: 0, body: text };
  }
  if (firstNl === -1) {
    return {
      data: {}, present: true, bodyStartLine: 0, body: text,
      error: { message: 'Front matter starts with "---" but is never closed.', line: 0 },
    };
  }
  let pos = firstNl + 1;
  let lineIdx = 1;
  let end = -1;
  let rawEnd = -1;
  let bodyOffset = text.length;
  while (pos <= text.length) {
    const nl = text.indexOf('\n', pos);
    const lineEnd = nl === -1 ? text.length : nl;
    const stripped = (lineEnd > pos && text[lineEnd - 1] === '\r' ? text.slice(pos, lineEnd - 1) : text.slice(pos, lineEnd)).trimEnd();
    if (stripped === '---' || stripped === '...') {
      end = lineIdx;
      rawEnd = pos > firstNl + 1 ? pos - 1 : firstNl + 1;
      bodyOffset = nl === -1 ? text.length : nl + 1;
      break;
    }
    if (nl === -1) break;
    pos = nl + 1;
    lineIdx++;
  }
  if (end === -1) {
    return {
      data: {}, present: true, bodyStartLine: 0, body: text,
      error: { message: 'Front matter starts with "---" but is never closed.', line: 0 },
    };
  }
  const rawSlice = end === 1 ? '' : text.slice(firstNl + 1, rawEnd);
  const raw = rawSlice.includes('\r') ? rawSlice.replace(/\r\n/g, '\n').replace(/\r$/, '') : rawSlice;
  const bodySlice = text.slice(bodyOffset);
  const body = bodySlice.includes('\r\n') ? bodySlice.replace(/\r\n/g, '\n') : bodySlice;
  const parsed = parseYamlCached(raw, schema, schema === yaml.CORE_SCHEMA ? 'core' : 'source');
  return {
    data: parsed.data,
    present: true,
    bodyStartLine: end + 1,
    body,
    ...(parsed.error ? { error: parsed.error } : {}),
  };
}

/**
 * The lines of closed front matter that could not be read (its YAML does not parse, or is a list or a scalar), as
 * written: rendering shows them in an error block and the agent view lists them, so nothing above the closing line
 * is hidden. Undefined for any other document (front matter that is never closed is not front matter).
 */
export function unreadFrontMatter(text: string, fm: Pick<FrontMatter, 'bodyStartLine'> & Partial<Pick<FrontMatter, 'error'>>): string[] | undefined {
  if (!fm.error || fm.bodyStartLine < 2) return undefined;
  return text.split(/\r?\n/).slice(1, fm.bodyStartLine - 1);
}

export function asStringList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x));
  if (typeof v === 'string' && v.trim()) return v.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}
