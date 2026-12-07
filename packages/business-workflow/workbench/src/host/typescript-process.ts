/** Adapt native checkpoints to the process evidence already consumed by the workbench and chat. */
import { brandString } from '@deepseek-ai/dsh-brand'
import { canRetryStep, currentNode, gateId } from '@deepseek-ai/dsh-business-workflow-runtime-sqlite'
import type { WorkflowCheckpoint } from '@deepseek-ai/dsh-business-workflow-runtime-sqlite'
import type { EngineWorkItem, ProcessDetail, ProcessId, ProcessSummary, WorkItemId } from '../shared/runtime.ts'

/** Project a durable native run into the existing run list. */
export function nativeSummary(run: WorkflowCheckpoint): ProcessSummary {
  return { id: brandString<ProcessId>(run.id), name: run.name, startedAt: run.startedAt, endedAt: run.endedAt,
    status: run.state === 'completed' || run.state === 'canceled' ? run.state : 'running' }
}

/** Project the currently admitted work item and completed evidence. */
export function nativeDetail(run: WorkflowCheckpoint): ProcessDetail {
  const summary = nativeSummary(run)
  const items: EngineWorkItem[] = []
  if (summary.status === 'running') {
    const node = currentNode(run)
    if (!node || (node.kind === 'start' && run.state === 'failed')) {
      items.push({ id: brandString<WorkItemId>(gateId(run)), nodeId: run.nodeId, name: node?.name ?? run.nodeId,
        kind: 'action', status: 'failed', error: run.error || 'WORKFLOW_ACTIVITY_UNKNOWN' })
    } else if (node.kind !== 'start' && (node.kind !== 'end' || run.state === 'failed')) {
      const status = run.state === 'failed' ? run.error === 'CONNECTOR_NOT_CONFIGURED' ? 'unavailable' : 'failed'
        : run.state === 'executing' ? 'executing' : 'waiting'
      items.push({ id: brandString<WorkItemId>(gateId(run)), nodeId: node.id, name: node.name, kind: node.kind,
        status, error: run.error, ...(canRetryStep(run) ? { retryable: true } : {}),
        ...(run.uncertainStep ? { uncertainStep: true } : {}) })
    }
  }
  return { ...summary, draftJson: run.draftJson, inputJson: run.inputJson, ownerSessionId: run.ownerSessionId,
    ...(run.parentRunId === undefined ? {} : { parentRunId: brandString<ProcessId>(run.parentRunId) }),
    ...(run.childRunId === undefined ? {} : { childRunId: brandString<ProcessId>(run.childRunId) }),
    workflowId: run.workflowId, workflowVersion: run.workflowVersion, completed: run.completed, results: run.results, items }
}
