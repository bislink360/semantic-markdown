import { closeContainers, closerColons, CONTAINER_CLOSE, CONTAINER_OPEN, displayMath, parseContainerInfo } from './containers';
import { parseFenceInfo } from './fence';
import { parseFrontMatter } from './frontmatter';
import { inlineText } from './inlineText';
import { htmlCommentLines, parseSmd } from './parse';
import { compareTasks, extractTasks, type TaskInfo } from './tasks';
import { closesFenceLine, codeFenceOpen } from './util';
import { validateSmd, type Diagnostic, type ValidateOptions } from './validate';

export { compareTasks, extractTasks, type TaskInfo };

export interface DecisionInfo { title: string; status: string; date?: string; owner?: string; line: number }
export interface RiskInfo { title: string; impact: string; likelihood?: string; owner?: string; status?: string; line: number }

/** A machine-readable summary of an .smd document — what an agent needs before reading the whole thing. */
export interface SmdDocumentInfo {
  frontMatter: Record<string, unknown>;
  title: string | null;
  summary: string | null;
  outline: Array<{ level: number; text: string; id: string; line: number; agent?: string }>;
  tasks: { total: number; done: number; open: TaskInfo[] };
  decisions: DecisionInfo[];
  risks: RiskInfo[];
  agentBlocks: Array<{ title: string; line: number; content: string }>;
  containers: Record<string, number>;
  diagrams: Array<{ type: string; line: number }>;
  diagnostics: { errors: number; warnings: number; items: Diagnostic[] };
}

/** A container getDocumentInfo has open: an `agent` block collects its body lines. */
interface OpenBlock { name: string; colons: number; line: number; title: string; body: string[] }

/** A container closes; an `agent` block's body, without the closing fence's line, is one of the document's agent blocks. */
function closeBlock(done: OpenBlock, agentBlocks: SmdDocumentInfo['agentBlocks']): void {
  if (done.name !== 'agent') return;
  done.body.pop(); // the closing fence itself (or, for one closed with a container around it, that one's fence)
  agentBlocks.push({ title: done.title, line: done.line, content: done.body.join('\n').trim() });
}

export function getDocumentInfo(text: string, options: ValidateOptions = {}): SmdDocumentInfo {
  const fm = parseFrontMatter(text);
  const rendered = parseSmd(text);
  const lines = text.split(/\r?\n/);
  const agentBlocks: SmdDocumentInfo['agentBlocks'] = [];
  const decisions: DecisionInfo[] = [];
  const risks: RiskInfo[] = [];
  const containers: Record<string, number> = {};
  const diagrams: SmdDocumentInfo['diagrams'] = [];

  const stack: OpenBlock[] = [];
  let fence: { char: string; len: number } | null = null;
  const inMath = displayMath(lines);
  const comments = htmlCommentLines(text);
  const inComment = (line: number) => comments.some(([a, b]) => line >= a && line < b);
  for (let i = fm.bodyStartLine; i < lines.length; i++) {
    const line = lines[i];
    for (const s of stack) if (s.name === 'agent') s.body.push(line);
    if (fence) {
      if (closesFenceLine(line, fence.char, fence.len)) fence = null;
      continue;
    }
    if (inMath(i) || inComment(i)) continue;
    const f = codeFenceOpen(line);
    if (f) {
      fence = { char: f.char, len: f.len };
      if (parseFenceInfo(f.info).lang.toLowerCase() === 'mermaid') {
        const kind = lines.slice(i + 1).find((l) => l.trim() && !l.trim().startsWith('%%'))?.trim().split(/[\s;:]/)[0] ?? 'unknown';
        diagrams.push({ type: kind, line: i });
      }
      continue;
    }
    if (CONTAINER_CLOSE.test(line) && stack.length) {
      for (const done of closeContainers(stack, closerColons(line), rendered.spec, (s) => s.colons)) closeBlock(done, agentBlocks);
      continue;
    }
    const open = CONTAINER_OPEN.exec(line);
    const info = open ? parseContainerInfo(open[3] + open[4]) : null;
    if (open && info) {
      containers[info.name] = (containers[info.name] ?? 0) + 1;
      const v = info.attrs.values;
      const title = inlineText(info.title, { variables: fm.data });
      if (info.name === 'decision') decisions.push({ title, status: v.status ?? 'proposed', date: v.date, owner: v.owner, line: i });
      if (info.name === 'risk') risks.push({ title, impact: v.impact ?? 'medium', likelihood: v.likelihood, owner: v.owner, status: v.status, line: i });
      stack.push({ name: info.name, colons: open[2].length, line: i, title, body: [] });
    }
  }

  const all = extractTasks(text, options.today);
  const items = validateSmd(text, options);
  return {
    frontMatter: fm.data,
    title: typeof fm.data.title === 'string' ? fm.data.title : rendered.headings.find((h) => h.level === 1)?.text ?? null,
    summary: typeof fm.data.summary === 'string' ? fm.data.summary : null,
    outline: rendered.headings.map((h) => ({ level: h.level, text: h.text, id: h.slug, line: h.line, ...(h.agent ? { agent: h.agent } : {}) })),
    tasks: { total: all.length, done: all.filter((t) => t.done).length, open: all.filter((t) => !t.done) },
    decisions,
    risks,
    agentBlocks,
    containers,
    diagrams,
    diagnostics: {
      errors: items.filter((d) => d.severity === 'error').length,
      warnings: items.filter((d) => d.severity === 'warning').length,
      items,
    },
  };
}
