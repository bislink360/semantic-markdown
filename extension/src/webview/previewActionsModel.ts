// Pure UI descriptors and DOM selector matching for interactive controls in the Preview webview (no DOM side effects).
import type { InteractiveAction, InteractiveBlock, InteractiveKind } from '../previewActionProtocol';

export type ButtonTone = 'default' | 'primary' | 'accept' | 'reject';

export interface FormSubmitOption {
  action: InteractiveAction;
  label: string;
  tone: ButtonTone;
}

export interface ActionFormSpec {
  mode: 'multiline' | 'singleline';
  heading: string;
  placeholder: string;
  submits: readonly FormSubmitOption[];
}

export interface ActionButtonSpec {
  action: InteractiveAction;
  label: string;
  title: string;
  tone: ButtonTone;
  form?: ActionFormSpec;
}

/** Expected CSS class on the rendered container element for each interactive block kind. */
export const KIND_SELECTOR: Readonly<Record<InteractiveKind, string>> = {
  question: '.smd-callout-question',
  decision: '.smd-decision',
  option: '.smd-option',
  assumption: '.smd-assumption',
  gate: '.smd-gate',
  suggestion: '.smd-review-suggestion',
  comment: '.smd-review-comment',
};

const CALLOUT_KINDS = new Set(['note', 'info', 'tip', 'success', 'warning', 'danger', 'question']);

/** Rendered CSS selector for any quick-editable semantic container kind. */
export function editableSelector(kind: string): string {
  if (CALLOUT_KINDS.has(kind)) return `.smd-callout-${kind}`;
  return `.smd-${kind}`;
}

export type PreviewViewTab = 'preview' | 'edit' | 'graph';

/** Arrow/Home/End keyboard target index inside the `Preview | Edit | Graph` tab bar; -1 for other keys. */
export function nextViewTabIndex(key: string, current: number, count: number): number {
  if (count <= 0) return -1;
  if (key === 'ArrowRight') return (current + 1) % count;
  if (key === 'ArrowLeft') return (current - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return -1;
}

/** Build the visible action buttons and optional inline input form descriptors for an interactive block. */
export function buttonsForBlock(block: InteractiveBlock): ActionButtonSpec[] {
  const out: ActionButtonSpec[] = [];
  for (const action of block.actions) {
    out.push(specFor(block, action));
  }
  return out;
}

function specFor(block: InteractiveBlock, action: InteractiveAction): ActionButtonSpec {
  switch (action) {
    case 'answer': {
      const first = block.status === 'open';
      return {
        action,
        label: first ? 'Answer…' : 'Add Answer…',
        title: first ? 'Provide an answer to this open question' : 'Append another answer comment to this question',
        tone: first ? 'primary' : 'default',
        form: {
          mode: 'multiline',
          heading: first ? 'Answer question' : 'Add answer',
          placeholder: 'Write your answer (Markdown supported)…',
          submits: [{ action: 'answer', label: 'Submit Answer', tone: 'primary' }],
        },
      };
    }
    case 'incorporate':
      return {
        action,
        label: '✓ Incorporate',
        title: 'Mark this answered question as incorporated into the document',
        tone: 'accept',
      };
    case 'withdraw':
      return {
        action,
        label: 'Withdraw…',
        title: 'Withdraw this question with a reason',
        tone: 'default',
        form: {
          mode: 'singleline',
          heading: 'Withdraw question',
          placeholder: 'Reason for withdrawing this question…',
          submits: [{ action: 'withdraw', label: 'Withdraw', tone: 'reject' }],
        },
      };
    case 'accept':
      return {
        action,
        label: '✓ Accept',
        title:
          block.kind === 'suggestion'
            ? 'Replace the target block with this suggestion and record acceptance'
            : 'Mark this decision as accepted',
        tone: 'accept',
      };
    case 'reject':
      if (block.kind === 'suggestion') {
        return {
          action,
          label: '✕ Reject',
          title: 'Reject this suggestion and leave its target unchanged',
          tone: 'reject',
        };
      }
      return {
        action,
        label: block.kind === 'option' ? '✕ Reject' : '✕ Reject',
        title: `Mark this ${block.kind} as rejected`,
        tone: 'reject',
      };
    case 'rebase':
      return {
        action,
        label: '↻ Rebase',
        title: 'Target changed since this suggestion was written: record the current revision so it can be accepted',
        tone: 'default',
      };
    case 'resolve':
      return {
        action,
        label: '✓ Resolve',
        title: 'Mark this comment as resolved',
        tone: 'accept',
      };
    case 'comment': {
      const submits: FormSubmitOption[] = [{ action: 'comment', label: 'Add Comment', tone: 'primary' }];
      if (block.kind === 'decision' && block.status === 'proposed') {
        submits.push(
          { action: 'accept', label: '✓ Accept & Comment', tone: 'accept' },
          { action: 'reject', label: '✕ Reject & Comment', tone: 'reject' },
        );
      }
      return {
        action,
        label: '💬 Comment…',
        title: 'Attach a review comment or rationale note to this decision',
        tone: 'default',
        form: {
          mode: 'multiline',
          heading: block.status === 'proposed' ? 'Comment or decide with rationale' : 'Add comment',
          placeholder: 'Write rationale or review comment…',
          submits,
        },
      };
    }
    case 'choose':
      return {
        action,
        label: '✓ Choose',
        title: 'Select this option as chosen',
        tone: 'accept',
      };
    case 'defer':
      return {
        action,
        label: 'Defer',
        title: 'Mark this option as deferred',
        tone: 'default',
      };
    case 'validate':
      return {
        action,
        label: '✓ Validate',
        title: 'Mark this assumption as validated',
        tone: 'accept',
      };
    case 'invalidate':
      return {
        action,
        label: '✕ Invalidate',
        title: 'Mark this assumption as invalid',
        tone: 'reject',
      };
    case 'ready':
      return {
        action,
        label: '✓ Ready',
        title: 'Mark this gate as ready',
        tone: 'accept',
      };
    case 'block':
      return {
        action,
        label: '✕ Block',
        title: 'Mark this gate as blocked',
        tone: 'reject',
      };
    case 'waive':
      return {
        action,
        label: 'Waive',
        title: 'Mark this gate as waived',
        tone: 'default',
      };
    case 'reopen':
      return {
        action,
        label: '↺ Reopen',
        title: `Return this ${block.kind} to its open or proposed state`,
        tone: 'default',
      };
  }
}

/** Stable identity key for preserving an open inline form draft across preview re-renders. */
export function draftIdentity(block: Pick<InteractiveBlock, 'kind' | 'line' | 'id'>): string {
  return block.id ? `${block.kind}#${block.id}` : `${block.kind}@${block.line}`;
}

export function toneClass(tone: ButtonTone): string {
  if (tone === 'primary') return 'pa-primary';
  if (tone === 'accept') return 'pa-accept';
  if (tone === 'reject') return 'pa-reject';
  return '';
}
