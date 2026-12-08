/** Browser-only draft and preview data; these are not engine execution receipts. */
export type NodeKind = 'start' | 'action' | 'agent' | 'condition' | 'human' | 'wait' | 'end'
export type View = 'flows' | 'editor' | 'instances' | 'inbox' | 'runs' | 'tasks'
export interface DraftNode {
  id: string
  kind: NodeKind
  name: string
  action: string
  paramsJson?: string
  bindingsJson?: string
  outputSchemaJson?: string
  outputMappingJson?: string
  instruction: string
  source: string
  field: string
  role: string
  next: string
  otherwise: string
  operator: 'eq' | 'neq' | 'exists'
  expected: string
}
/** Startup fields advertised to the Agent and validated before acceptance. */
export interface WorkflowInputField {
  name: string
  description: string
  type: 'string' | 'number' | 'boolean'
  required: boolean
}
/** Position in the editor canvas coordinate system. */
export interface WorkflowPosition { x: number; y: number }

export interface WorkflowDraft {
  id: string
  name: string
  description: string
  inputs: WorkflowInputField[]
  nodes: DraftNode[]
  layout?: Record<string, WorkflowPosition> | undefined
}
export type IssueCode = 'start' | 'end' | 'target' | 'cycle' | 'unreachable' | 'source' | 'required' | 'actionParams' | 'dataConfig'
export interface DraftIssue { code: IssueCode; nodeId: string }
export type PreviewStatus = 'ready' | 'human' | 'event' | 'completed' | 'rejected' | 'stopped'
export interface PreviewRun {
  id: string
  draft: WorkflowDraft
  current: string
  status: PreviewStatus
  completed: string[]
  conditionPasses: boolean
}
export type PreviewDecision = 'next' | 'approve' | 'reject' | 'arrived'
