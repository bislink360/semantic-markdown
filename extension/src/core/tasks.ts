import { maskCodeSpans } from './codeSpans';
import { parseFrontMatter } from './frontmatter';
import { plainInlineText } from './inlineText';
import { dueState } from './markdownItHtml';
import { blockers, dependsIds } from './semanticTags';
import { specVersion, type SpecVersion } from './specVersion';
import { scanTasks } from './taskLines';
import { priorityRank } from './util';
import { shownValues, substituteLine } from './variables';

export interface TaskInfo {
  text: string;
  /** Zero-based line. */
  line: number;
  /** The id written as a trailing `{#id}` on the task's line (`- [ ] Ship it {#ship}`), which links and feedback can target. */
  id?: string;
  done: boolean;
  /** Nearest heading above the task. */
  section: string | null;
  assignees: string[];
  priority?: string;
  due?: string;
  overdue?: boolean;
  /** The ids `:depends[…]` lists on the task (spec v2), when it has any. */
  depends?: string[];
  /** The ids in `depends` whose block isn't done yet: an unchecked task, a requirement not implemented, an open question. */
  blocked?: string[];
}

/** Parse every task (open and done) with its owner, priority and due date. Fenced and indented code holds none (see scanTasks). */
export function extractTasks(text: string, today?: string): TaskInfo[] {
  const fm = parseFrontMatter(text);
  const spec = specVersion(fm.data);
  // `{{name}}` shows the values as the document shows them: spelled as written in spec v2.
  const shown = shownValues(fm.data, text, spec) as Record<string, unknown>;
  const tasks: TaskInfo[] = [];
  let section: string | null = null;
  for (const item of scanTasks(text, fm.bodyStartLine, spec)) {
    if (item.kind === 'heading') section = plainInlineText(item.text, spec, shown);
    else tasks.push(taskInfo(item, section, { data: shown, spec }, today));
  }
  // A task that depends on blocks is blocked while one of them isn't done.
  for (const t of tasks) if (t.depends) t.blocked = blockers(t.depends, text);
  return tasks;
}

/** A task's due date, priority and mentions; in spec v2 the directive names are read in any case (`:Due[…]`). */
const TASK_FIELDS = {
  1: { due: /:due\[([^\]]+)\]/, priority: /:priority\[([^\]]+)\]/, mention: /:mention\[([^\]]+)\]/g },
  2: { due: /:due\[([^\]]+)\]/i, priority: /:priority\[([^\]]+)\]/i, mention: /:mention\[([^\]]+)\]/gi },
} as const;

/** One task line as a task, under the heading `section`. */
function taskInfo(
  item: { line: number; mark: string; body: string; id?: string }, section: string | null, { data, spec }: { data: Record<string, unknown>; spec: SpecVersion }, today?: string,
): TaskInfo {
  const body = substituteLine(item.body, data, spec);
  const fields = TASK_FIELDS[spec];
  const due = fields.due.exec(body)?.[1]?.trim();
  const priority = fields.priority.exec(body)?.[1]?.trim();
  const assignees = [
    ...[...body.matchAll(fields.mention)].map((x) => x[1].trim()),
    ...[...maskCodeSpans(body).matchAll(/(?:^|\s)(@[\w.-]+)/g)].map((x) => x[1]),
  ];
  const done = item.mark !== ' ';
  const depends = dependsIds(body, spec);
  return {
    // Owner, priority, due date and dependencies live in their own fields, so strip them from the text.
    text: plainInlineText(body, spec)
      .replace(/\s*\(due [^)]*\)/, '')
      .replace(/\s*\(depends on [^)]*\)/g, (m) => (depends.length ? '' : m))
      .replace(/\s*\[(?:P\d|critical|high|medium|low)\]/i, '')
      .replace(/(^|\s)@[\w.-]+(?=\s|$)/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim(),
    line: item.line,
    ...(item.id ? { id: item.id } : {}),
    done,
    section,
    assignees: [...new Set(assignees)],
    ...(priority ? { priority } : {}),
    ...(due ? { due, overdue: !done && dueState(due, today) === 'overdue' } : {}),
    ...(depends.length ? { depends } : {}),
  };
}

/** Overdue first, then by priority, due date (none last), file and line: the order of `smd tasks` and the tasks view. */
export function compareTasks(a: TaskInfo & { file: string }, b: TaskInfo & { file: string }): number {
  return Number(b.overdue ?? false) - Number(a.overdue ?? false) || priorityRank(a.priority) - priorityRank(b.priority)
    || (a.due ?? '9999').localeCompare(b.due ?? '9999') || a.file.localeCompare(b.file) || a.line - b.line;
}
