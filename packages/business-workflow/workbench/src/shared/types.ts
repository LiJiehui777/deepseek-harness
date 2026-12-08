import type { WorkflowConditionOperator } from '@deepseek-ai/dsh-business-workflow-core'
import type { DraftControls } from './draft-controls.ts'

/** Browser-only draft and preview data. */
export type NodeKind = 'start' | 'action' | 'agent' | 'condition' | 'human' | 'wait' | 'end' | 'foreach' | 'parallel' | 'join'
export type View = 'flows' | 'editor' | 'instances' | 'inbox' | 'runs' | 'tasks' | 'triggers'
export interface DraftNode extends DraftControls {
  id: string
  kind: NodeKind
  name: string
  action: string
  paramsJson?: string
  bindingsJson?: string
  outputSchemaJson?: string
  outputMappingJson?: string
  callbackCredentialRef?: string
  instruction: string
  source: string
  field: string
  role: string
  next: string
  otherwise: string
  operator: WorkflowConditionOperator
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
