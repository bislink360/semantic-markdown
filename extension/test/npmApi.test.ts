// API export snapshot tests for `semantic-markdown` (`.`) and `semantic-markdown/experimental`,
// plus verification of the deduplicated writer skill CLI forwarding stub (r-09, t-34).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as stable from '../src/core';
import * as experimental from '../src/core/experimental';

const root = join(__dirname, '..', '..');
const npmDist = join(root, 'npm', 'dist');

const EXPECTED_STABLE_EXPORTS = [
  'ALIGN_VALUES', 'ASSUMPTION_STATUS', 'AUDIENCE_VALUES', 'CALLOUT_TYPES', 'CDN_ASSETS', 'CLOSURE_LIMITS',
  'COMMENT_KINDS', 'COMMENT_STATUS', 'COMPARE_MODES', 'CONSTRAINT_LEVELS', 'CONSTRAINT_SCOPES', 'CONTAINERS', 'DECISION_STATUS',
  'DECISION_STATUS_FILTERS', 'DocumentGraph', 'EDGE_KINDS', 'EFFORT_LEVELS', 'EVIDENCE_METHODS', 'EVIDENCE_RESULTS',
  'EXAMPLE_KINDS', 'EdgeTypeError', 'FIGURE_KINDS', 'FLAG_STATES',
  'FLOW_ARROWS', 'FLOW_AUTH_MODES', 'FLOW_BOOLEANS', 'FLOW_BOUNDARY_ATTRS', 'FLOW_COMPAT_MODES', 'FLOW_DATA_CLASSES',
  'FLOW_DELIVERIES', 'FLOW_DIRECTIONS', 'FLOW_EDGE_ATTRS', 'FLOW_ENUM_VALUES', 'FLOW_HA_MODES', 'FLOW_ICON_PATHS',
  'FLOW_KINDS', 'FLOW_KIND_SPECS', 'FLOW_LENSES', 'FLOW_LIFECYCLES', 'FLOW_MODES', 'FLOW_NODE_ATTRS',
  'FLOW_PRIMARY_KINDS', 'FLOW_REF_ATTRS', 'FLOW_RESILIENCE_MODES', 'FLOW_SUBRESOURCE_KINDS', 'FLOW_TIERS',
  'FLOW_TRANSFORMS', 'FLOW_TRUST_LEVELS', 'FLOW_VENDOR_ALIASES',
  'FONT_VALUES', 'FRONTMATTER_KEYS', 'FRONTMATTER_SCHEMA',
  'GATE_KINDS', 'GATE_STATUS', 'HTTP_METHODS', 'ID_ATTRIBUTES', 'INCIDENT_SEVERITIES', 'INCIDENT_STATUS', 'INDEX_FORMAT', 'INDEX_VERSION', 'INLINE_DIRECTIVES', 'LATEST_SPEC',
  'LIMITATION_STATUS', 'MANDATORY_EDGES', 'MAX_FOLLOW_DEPTH', 'MERMAID_TYPES', 'MILESTONE_STATUS', 'NAMED_COLORS',
  'NEW_VALUE_KEYS', 'OPTION_STATUS', 'PRIORITY_VALUES', 'PROGRESS_BASES', 'PROVENANCE_SCHEMA', 'QUESTION_STATUS',
  'READ_BUDGET', 'READ_MODES', 'REQUIREMENT_STATUS', 'RISK_LEVELS', 'RISK_STATUS', 'RULE_CODES', 'SCHEMA_FORMATS',
  'SIZE_VALUES', 'SMD_CSS', 'SMD_RUNTIME_JS', 'SMD_SITE_CSS', 'SMD_SITE_JS', 'SMD_VERSION', 'STATUS_VALUES',
  'STYLE_KEYS', 'SUGGESTION_STATUS', 'SUPPORTED_LANGUAGES', 'SelectorError', 'TASK_CSV_COLUMNS',
  'TEXT_STYLE_VALUES', 'TaskViewError', 'UPDATES_NOTE', 'VARIABLE_SYNTAX', 'VIEW_EVIDENCE',
  'VIEW_KEYS', 'WEIGHT_VALUES', 'acyclicPrerequisites', 'agentText', 'agentView', 'applyFixes', 'applyRuleSettings',
  'blockRevision', 'checkMermaid', 'compareRisks', 'constraintNote', 'decisionLog', 'decisionLogMarkdown',
  'dependencyProblems', 'diffSmd', 'documentConstraints', 'documentRisks', 'dueState', 'duplicateIds',
  'edgeNeeds', 'edgeTypes', 'effectiveRootDepth', 'estimateTokens', 'evidenceRecords', 'extractTasks', 'feedbackUpdates',
  'fillTemplate', 'findTaskView', 'flowIconGroup', 'flowIconSvg', 'flowToMermaid', 'followEdges', 'formatFeedbackUpdates', 'formatQueryResult',
  'formatRelated', 'formatSmd', 'formatTaskViewInspection', 'formatTaskViewList', 'formatTrace',
  'frontMatterValues', 'ganttDate', 'ganttDocument', 'getDocumentInfo', 'hasMermaidFence', 'idList',
  'indexEntry', 'inlineText', 'isActiveInPhase', 'isInactiveDecision', 'isKnownDirective', 'isValidNodePath', 'layoutFlowScope', 'mandatoryClosure', 'markdownToSmd',
  'matchLanguage', 'mermaidBlocks', 'orderByPrerequisites', 'outline', 'outlineProvenance', 'parseFenceInfo', 'parseFlowBlock',
  'parseFrontMatter', 'parseLatencyMs', 'parseMonthlyCost', 'parsePerGbRate', 'parsePercent', 'parseSelector', 'parseSmd', 'parseThroughputMbps', 'peopleOnly', 'pointerLine', 'projectFlowScope', 'queryDocuments', 'queryResultJson',
  'queryResultSummary', 'querySmd', 'queryView', 'readRuleConfig', 'readSmd', 'rehypeSmd', 'relatedDocs',
  'relatedEntries', 'remarkSmd', 'renderFlowHtml', 'renderFlowSvgElement', 'renderPage', 'renderRiskPage', 'renderSmd', 'renderSmdFile',
  'renderStandaloneHtml', 'resolveId', 'revisionOfText', 'riskBand', 'riskLine', 'riskMatrix',
  'riskMatrixHtml', 'riskMatrixText', 'riskRegister', 'riskRegisterHtml', 'riskRegisterSummary',
  'riskRegisterText', 'riskScore', 'riskSummary', 'scanFlowBlocks', 'slugify', 'smdIndex', 'smdToMarkdown', 'smdToPandocHtml',
  'specVersion', 'suggest', 'summarizeSmd', 'taskPrerequisites', 'taskView', 'taskViewProblems', 'taskViews',
  'tasksToCsv', 'tasksToGantt', 'traceRequirements', 'traceSummary', 'validateSmd', 'valueSeverity',
  'withheldMatches',
];

const EXPECTED_EXPERIMENTAL_EXPORTS = [
  'CLOSED_STATES', 'DEFAULT_ALPHA', 'DEFAULT_BETA', 'DEFAULT_HOP_DECAY', 'DEFAULT_SEMANTIC_THRESHOLD', 'EMBEDDING_DIM',
  'IMPLICIT_IGNORE_SIGNAL', 'IMPORT_FORMATS', 'NOTION_LIMITS', 'STRUCTURAL_BASE_WEIGHT', 'WEIGHT_MAX', 'WEIGHT_MIN',
  'acceptSuggestion', 'addComment', 'addIssueLink', 'addSuggestion', 'answerQuestion', 'buildAllCrossDocumentEdges',
  'buildSemanticGraphModel', 'buildSite', 'checkTaskLine', 'computeEdgeId', 'computeNodeId', 'computePairwiseCrossDocEdges',
  'computeSectionEmbedding', 'computeUpdatedEdgeWeight', 'cosineSimilarity', 'deserializeEmbedding', 'incorporateQuestion',
  'issueDraft', 'issueKey', 'issueTasks', 'madrToSmd', 'notionRequests', 'parseAdaptiveDocument', 'parseIssueRefs',
  'planIssueSync', 'rebaseItem', 'rejectSuggestion', 'renderSemanticGraphView', 'reopenItem', 'resolveComment',
  'resolveExplicitReferenceEdges', 'reviewItems', 'roundWeight', 'serializeEmbedding', 'smdToConfluence', 'smdToNotion',
  'specKitTasksToSmd', 'statusChanges', 'statusReport', 'statusReportMarkdown', 'stripIssueRefs', 'taskIssueRef',
  'tokenizeForEmbedding', 'withdrawItem', 'withoutReviewBlocks',
];

test('r-09: stable (.) and ./experimental source entries match their API snapshots with zero overlap', () => {
  const stableKeys = Object.keys(stable).sort();
  const experimentalKeys = Object.keys(experimental).sort();
  assert.deepEqual(stableKeys, EXPECTED_STABLE_EXPORTS);
  assert.deepEqual(experimentalKeys, EXPECTED_EXPERIMENTAL_EXPORTS);
  const stableSet = new Set(stableKeys);
  const overlap = experimentalKeys.filter((k) => stableSet.has(k));
  assert.deepEqual(overlap, [], 'stable and experimental runtime exports must be disjoint');
});

test('r-09: npm/package.json declares ./experimental and built bundles match snapshots', async () => {
  const pkg = JSON.parse(readFileSync(join(root, 'npm', 'package.json'), 'utf8')) as {
    exports: Record<string, { types?: string; import?: string; require?: string }>;
  };
  assert.deepEqual(pkg.exports['./experimental'], {
    types: './dist/types/experimental.d.ts',
    import: './dist/experimental.mjs',
    require: './dist/experimental.cjs',
  });

  if (!existsSync(join(npmDist, 'index.cjs'))) return; // unbuilt CI lane
  const req = createRequire(import.meta.url);
  const cjsStable = req(join(npmDist, 'index.cjs')) as Record<string, unknown>;
  const cjsExp = req(join(npmDist, 'experimental.cjs')) as Record<string, unknown>;
  assert.deepEqual(Object.keys(cjsStable).sort(), EXPECTED_STABLE_EXPORTS);
  assert.deepEqual(Object.keys(cjsExp).sort(), EXPECTED_EXPERIMENTAL_EXPORTS);

  const esmStable = (await import(pathToFileURL(join(npmDist, 'index.mjs')).href)) as Record<string, unknown>;
  const esmExp = (await import(pathToFileURL(join(npmDist, 'experimental.mjs')).href)) as Record<string, unknown>;
  assert.deepEqual(Object.keys(esmStable).sort(), EXPECTED_STABLE_EXPORTS);
  assert.deepEqual(Object.keys(esmExp).sort(), EXPECTED_EXPERIMENTAL_EXPORTS);
  assert.ok(existsSync(join(npmDist, 'types', 'experimental.d.ts')));
});

test('t-34: writer skill CLI forwards cleanly to the single committed reader CLI bundle', () => {
  const readerCli = join(root, 'skills', 'semantic-markdown-reader', 'scripts', 'smd.cjs');
  const writerCli = join(root, 'skills', 'semantic-markdown-writer', 'scripts', 'smd.cjs');
  assert.ok(existsSync(readerCli));
  assert.ok(existsSync(writerCli));
  const writerSrc = readFileSync(writerCli, 'utf8');
  assert.ok(writerSrc.length < 256, `expected tiny forwarding stub in writer skill, got ${writerSrc.length} bytes`);
  const readerVer = execFileSync(process.execPath, [readerCli, '--version'], { encoding: 'utf8' }).trim();
  const writerVer = execFileSync(process.execPath, [writerCli, '--version'], { encoding: 'utf8' }).trim();
  assert.equal(writerVer, readerVer);
  assert.match(writerVer, /^smd \d+\.\d+\.\d+ \(Semantic Markdown spec v2\)$/);
});
