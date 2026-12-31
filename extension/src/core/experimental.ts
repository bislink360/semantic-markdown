// Experimental APIs exported as `semantic-markdown/experimental`.
// These surfaces (static site builder, Confluence/Notion exporters, review mutations,
// issue sync planning, status reports and third-party importers) may evolve faster than
// the stable core entry point (`semantic-markdown`).
export { madrToSmd, specKitTasksToSmd, IMPORT_FORMATS } from './importers';
export type { ImportFormat, ImportOptions, ImportResult } from './importers';

export { buildSite } from './site';
export type { SiteAssets, SiteBuild, SiteFile, SiteOptions, SiteSource } from './site';
export type { SitePage } from './siteNav';

export { statusChanges, statusReport, statusReportMarkdown } from './report';
export type { ReportDecision, ReportDocument, ReportRisk, ReportTask, StatusChanges, StatusReportOptions } from './report';

export {
  addIssueLink, checkTaskLine, issueDraft, issueKey, issueTasks, parseIssueRefs, planIssueSync, stripIssueRefs, taskIssueRef,
} from './issues';
export type {
  IssueDraftSource, IssueRef, IssueState, IssueSyncAction, IssueSyncKind, IssueSyncOptions, IssueSyncPlan, IssueTask,
} from './issues';

export { smdToConfluence } from './confluence';
export { smdToNotion, notionRequests, NOTION_LIMITS } from './notion';
export type { NotionAnnotations, NotionBlock, NotionRequest, NotionRichText } from './notion';
export type { ExportOptions } from './exportTree';

export {
  reviewItems, withoutReviewBlocks, addComment, addSuggestion, answerQuestion, incorporateQuestion, acceptSuggestion, rejectSuggestion, withdrawItem,
  resolveComment, reopenItem, rebaseItem, CLOSED_STATES,
} from './review';
export type { ReviewItem, ReviewResult, ReviewActor, ReviewWrite, ReviewType } from './review';

export { buildSemanticGraphModel, renderSemanticGraphView } from './graphVisualizer';
export type {
  VisualNodeCategory, VisualEdgeFamily, VisualGraphNode, VisualGraphEdge,
  SemanticGraphStats, SemanticGraphModel, SemanticGraphViewOptions, SemanticGraphViewResult,
} from './graphVisualizer';

export {
  STRUCTURAL_BASE_WEIGHT, DEFAULT_SEMANTIC_THRESHOLD, DEFAULT_HOP_DECAY,
  WEIGHT_MIN, WEIGHT_MAX, DEFAULT_ALPHA, DEFAULT_BETA, IMPLICIT_IGNORE_SIGNAL, EMBEDDING_DIM,
  roundWeight, computeEdgeId, computeNodeId, tokenizeForEmbedding, computeSectionEmbedding,
  cosineSimilarity, serializeEmbedding, deserializeEmbedding, parseAdaptiveDocument,
  resolveExplicitReferenceEdges, computePairwiseCrossDocEdges, buildAllCrossDocumentEdges,
  computeUpdatedEdgeWeight,
} from './adaptiveGraphModel';
export type {
  AdaptiveEdgeType, AdaptiveNodeRecord, AdaptiveEdgeRecord, FeedbackEventRecord,
  ReferenceCandidate, ParsedAdaptiveDocument, DiffSummary, TraversalOptions,
  RankedSection, ContextRankedSection, CarriedRuleRecord, EdgeSignal, WeightUpdateParams, WriteCoordinator, SemanticGraph,
  CrossDocSemanticOptions,
} from './adaptiveGraphModel';
