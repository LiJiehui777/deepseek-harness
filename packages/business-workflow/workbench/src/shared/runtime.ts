import type { WorkflowActionDescriptor } from '@deepseek-ai/dsh-business-workflow-core'
/** Browser-safe projections of business workflow execution. */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { WorkflowRunSource } from './triggers.ts'
export type * from './triggers.ts'
import type { ManagedWorkflowPackage } from './workflow-packages.ts'

export type * from './workflow-packages.ts'

/** A native or Flowable process instance identity. */
export type ProcessId = Branded<'BusinessWorkflowProcessId'>
/** Engine-owned task, execution, or job identity. */
export type WorkItemId = Branded<'BusinessWorkflowWorkItemId'>
/** Engine connection facts; credentials never reach the browser. */
export interface EngineHealth {
  /** TypeScript when that engine accepts new work. Omitted for legacy Flowable clients. */
  engine?: 'typescript'
  webhooksEnabled?: boolean
  connected: boolean
  version: string
  error: string
  refreshIntervalMs: number
}
/** Durable process-list projection. */
export interface ProcessSummary {
  id: ProcessId
  name: string
  status: 'running' | 'completed' | 'canceled'
  startedAt: string
  endedAt: string
  source?: WorkflowRunSource
  pendingReview?: boolean
}
/** Current engine wait, review, or external job. */
export interface EngineWorkItem {
  id: WorkItemId
  nodeId: string
  name: string
  kind: 'foreach' | 'parallel' | 'join' | 'human' | 'wait' | 'agent' | 'action' | 'condition' | 'end'
  status: 'waiting' | 'executing' | 'unavailable' | 'failed'
  error: string
  retryable?: boolean
  uncertainStep?: boolean
  review?: HumanReviewView | undefined
  branchId?: string | undefined
}
/** A run pins its submitted draft and inputs in its owning engine. */
export interface ProcessDetail extends ProcessSummary {
  draftJson: string
  inputJson: string
  ownerSessionId: string
  parentRunId?: ProcessId
  childRunId?: ProcessId
  workflowId: string
  workflowVersion: number
  items: EngineWorkItem[]
  completed: string[]
  results: Array<{ nodeId: string; json: string }>
  outputHistory?: WorkflowOutputAudit[] | undefined
}
/** Isolated draft-node execution against local operator samples. */
export interface TestWorkflowNodeRequest {
  draftJson: string
  nodeId: string
  /** Optional JSON object with `inputs` and `nodes` keyed by upstream node id. */
  sampleJson?: string
}

/** Resolved input and node outcome, in persisted workflow output shape. */
export interface TestWorkflowNodeResult {
  nodeId: string
  inputJson: string
  outputJson: string
}

/** Explicit start request; repeated delivery retains one business key in one DH host. */
export interface StartProcessRequest {
  requestId: string
  draftJson: string
  inputJson: string
}

/** Server-owned editable draft and its immutable active publication. */
export interface WorkflowTemplate {
  id: string
  tenantId: string
  revision: number
  lastVersion: number
  draftJson: string
  updatedAt: string
  published: WorkflowPublication | null
  managedPackage?: ManagedWorkflowPackage | undefined
}
/** Exact engine definition selected by a publication. */
export interface WorkflowPublication {
  version: number
  definitionId: string
  draftJson: string
  publishedAt: string
  requiredActions?: string[] | undefined
  maxSideEffect?: 'read' | 'write' | undefined
  executionGraphJson?: string | undefined
}
/** How a published workflow is exposed in ordinary and explicitly bound conversations. */
export type WorkflowExposureMode = 'exclusive-session' | 'catalog' | 'direct-tool'

/** Durable settings and current connector availability of a publication. */
export interface WorkflowSubPluginView {
  workflowId: string
  slug: string
  name: string
  version: number
  enabled: boolean
  exposure: WorkflowExposureMode
  allowSubworkflow: boolean
  revision: number
  updatedAt: string
  native: boolean
  directTool?: string
  ready: boolean
  missingActions: string[]
  unavailableActions: string[]
  maxSideEffect: 'read' | 'write'
}

/** Local operator update against an observed settings revision. */
export interface ConfigureWorkflowSubPluginRequest {
  workflowId: string
  expectedRevision: number
  enabled: boolean
  exposure: WorkflowExposureMode
  allowSubworkflow: boolean
}

/** Optimistic save; zero means create. */
export interface SaveTemplateRequest {
  id: string
  expectedRevision: number
  draftJson: string
}
/** Start only the current publication, with a caller-provided delivery key. */
export interface StartPublishedRequest {
  id: string
  version: number
  requestId: string
  inputJson: string
}

/** Published workflow identity displayed by the conversation selector. */
export interface WorkflowChoice {
  id: string
  version: number
  name: string
}
/** Server-owned conversation binding and current choices; selection never starts a run. */
export interface ConversationWorkflowState {
  sessionId: string
  revision: number
  selection: WorkflowChoice | null
  choices: WorkflowChoice[]
  selectedAvailable: boolean
  busy: boolean
}
/** Optimistic selection change; null explicitly returns to ordinary chat. */
export interface SelectConversationWorkflowRequest {
  expectedRevision: number
  selection: { id: string; version: number } | null
}

/** One current human task belonging to the conversation that started its run. */
export interface ConversationReviewTask {
  processId: ProcessId
  taskId: WorkItemId
  name: string
}
/** The oldest 30 pending reviews and full count, independent of the current workflow selection. */
export interface ConversationReviews {
  items: ConversationReviewTask[]
  following: ConversationFollow[]
  total: number
  refreshIntervalMs: number
  error: string
}
/** Workflow checkpoints followed by the original conversation without model polling. */
export interface ConversationFollow {
  processId: ProcessId
  name: string
  phase: 'running' | 'human' | 'wait' | 'settling' | 'blocked'
  step: string
  previousStep: string
  stepKind: EngineWorkItem['kind'] | null
  /** The pinned graph contains simulated todo input; other nodes retain their own effects. */
  simulated: boolean
}
/** Pinned process evidence and the exact current human node input; null means the task has ended. */
export interface ConversationReviewDetail {
  process: ProcessDetail
  inputJson: string | null
}

/** The action catalog's Remote projection. Typert transports open JSON Schemas as strings. */
export interface WorkflowActionView extends Omit<WorkflowActionDescriptor, 'inputSchema' | 'outputSchema'> {
  inputSchemaJson: string
  outputSchemaJson: string
}

/** Operator confirmation for retrying the exact failed step. */
export interface RetryWorkflowStepOptions {
  confirmUncertain?: boolean
}

/** Workbench slices changed since the previous stream frame. */
export type WorkbenchChangeScope = 'catalog' | 'actions' | 'subPlugins' | 'workflowPackages' | 'runs' | 'triggers'

/** Invalidation only. The client reads the affected snapshots through the owner-only Remote. */
export interface WorkbenchChangeFrame {
  seq: number
  scopes: WorkbenchChangeScope[]
  runIds: string[] | '*'
}

/** Typed input from the local reviewer. */
export interface HumanReviewDecision {
  comment?: string | undefined
  fields?: Record<string, string | number | boolean> | undefined
}

/** Settings of the exact active review gate. */
export interface HumanReviewView {
  fields: Array<{ name: string; description: string; type: 'string' | 'number' | 'boolean'; required: boolean }>
  requireCommentOnReject: boolean
  targetName?: string | undefined
  reworkCount: number
  maxReworks: number
}

/** Prior committed node visit or loop item. */
export interface WorkflowOutputAudit {
  nodeId: string
  json: string
  visit: number
  itemIndex?: number | undefined
  branchId?: string | undefined
  createdAt: string
}
