/** Adapt native checkpoints to the process evidence already consumed by the workbench and chat. */
import { brandString } from '@deepseek-ai/dsh-brand'
import { canRetryStep, currentNode, gateId, workflowCursors } from '@deepseek-ai/dsh-business-workflow-runtime-sqlite'
import type { WorkflowNodeV3 } from '@deepseek-ai/dsh-business-workflow-core'
import type { WorkflowCheckpoint } from '@deepseek-ai/dsh-business-workflow-runtime-sqlite'
import type { EngineWorkItem, ProcessDetail, ProcessId, ProcessSummary, WorkItemId, WorkflowRunSource } from '../shared/runtime.ts'

/** Project a durable native run into the existing run list. */
export function nativeSummary(run: WorkflowCheckpoint, source?: WorkflowRunSource): ProcessSummary {
  return { id: brandString<ProcessId>(run.id), name: run.name, startedAt: run.startedAt, endedAt: run.endedAt,
    source: source ?? (run.ownerSessionId ? 'conversation' : 'workbench'),
    pendingReview: workflowCursors(run).some(cursor => cursor.state === 'waiting' && currentNode(cursor)?.kind === 'human'),
    status: run.state === 'completed' || run.state === 'canceled' ? run.state : 'running' }
}

/** Project the currently admitted work item and completed evidence. */
export function nativeDetail(run: WorkflowCheckpoint, source?: WorkflowRunSource): ProcessDetail {
  const summary = nativeSummary(run, source)
  const items: EngineWorkItem[] = []
  const cursors = summary.status === 'running' ? workflowCursors(run) : []
  for (const cursor of cursors) {
    const node = currentNode(cursor)
    const branchId = cursor.branch?.branchId
    if (!node || (node.kind === 'start' && cursor.state === 'failed')) {
      items.push({ id: brandString<WorkItemId>(gateId(cursor)), nodeId: cursor.nodeId, name: node?.name ?? cursor.nodeId,
        kind: 'action', status: 'failed', error: cursor.error || 'WORKFLOW_ACTIVITY_UNKNOWN', ...(branchId && { branchId }) })
    } else if (node.kind !== 'start' && (node.kind !== 'end' || cursor.state === 'failed')) {
      const status = cursor.state === 'failed' ? cursor.error === 'CONNECTOR_NOT_CONFIGURED' ? 'unavailable' : 'failed'
        : cursor.state === 'executing' ? 'executing' : 'waiting'
      const human: Extract<WorkflowNodeV3, { kind: 'human' }> | undefined = node.kind === 'human' ? node : undefined
      items.push({ id: brandString<WorkItemId>(gateId(cursor)), nodeId: node.id, name: node.name, kind: node.kind,
        status, error: cursor.error, ...(branchId && { branchId }), ...(canRetryStep(cursor) ? { retryable: true } : {}),
        ...(human && run.graph.schemaVersion === 3 ? {
          review: { fields: human.reviewFields ?? [], requireCommentOnReject: human.requireCommentOnReject ?? false,
            targetName: human.rejectAction === 'rework' ? run.graph.nodes.find(item => item.id === human.rejectTargetNodeId)?.name : undefined,
            maxReworks: human.maxReworks ?? 3, reworkCount: run.reworks?.[node.id] ?? 0 },
        } : {}),
        ...(cursor.uncertainStep ? { uncertainStep: true } : {}) })
    }
  }
  const childRunId = cursors.find(item => item.childRunId)?.childRunId
  return { ...summary, draftJson: run.draftJson, inputJson: run.inputJson, ownerSessionId: run.ownerSessionId,
    ...(run.parentRunId === undefined ? {} : { parentRunId: brandString<ProcessId>(run.parentRunId) }),
    ...(childRunId === undefined ? {} : { childRunId: brandString<ProcessId>(childRunId) }),
    workflowId: run.workflowId, workflowVersion: run.workflowVersion, completed: run.completed, results: run.results, items }
}
