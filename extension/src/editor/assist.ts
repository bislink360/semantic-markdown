/**
 * Host-agnostic completion and hover intelligence shared by the Language Server and VS Code extension.
 * Re-exported here as the canonical `editor/assist` entry point while `lspAssist.ts` stays compatible.
 */
export {
  COMPLETION_KIND,
  completionsAt,
  hoverAt,
  type AssistEnv,
  type AssistItem,
  type Completion,
  type FolderEntry,
} from '../lspAssist';
