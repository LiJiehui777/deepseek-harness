/** Browser-safe workflow action metadata. */

export type WorkflowSideEffect = 'read' | 'write'

/** Provider groups displayed in the workflow action picker. */
export type WorkflowActionCategory = 'builtin' | 'connector' | 'mcp' | 'plugin' | 'subworkflow'

/** Action labels published in Chinese and English. */
export type WorkflowActionText = { readonly zh: string; readonly en: string }

/** Serializable action metadata. Host handlers and accounts are never included. */
export interface WorkflowActionDescriptor {
  readonly id: string
  readonly category: WorkflowActionCategory
  readonly provider: string
  readonly title: WorkflowActionText
  readonly description: WorkflowActionText
  readonly sideEffect: WorkflowSideEffect
  readonly replayOnRestart: boolean
  readonly inputSchema: Record<string, unknown>
  readonly outputSchema: Record<string, unknown>
  readonly available: boolean
  readonly unavailableReason?: string
}
