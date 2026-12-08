/** Editor-owned options and graph outlets for extended workflow nodes. */
import { z } from 'zod'
import { conditionCaseSchema, foreachConfigSchema, humanReviewSchema, parallelBranchSchema } from '@deepseek-ai/dsh-business-workflow-core/control-wire'
import type { DraftNode } from './types.ts'

const destination = z.string().max(128)
export const advancedDraftSchema = z.object({
  cases: z.array(conditionCaseSchema.extend({ next: destination })).max(8).optional(),
  ...humanReviewSchema.shape,
  ...foreachConfigSchema.shape,
  branches: z.array(parallelBranchSchema.extend({ next: destination })).max(6).optional(),
  joinNodeId: destination.optional(),
  parallelNodeId: destination.optional(),
  onBranchError: z.enum(['fail_fast', 'wait_all']).optional(),
})
export type DraftControls = z.infer<typeof advancedDraftSchema>

/** A stable canvas output that identifies its corresponding draft field. */
export type WorkflowOutlet = 'next' | 'otherwise' | `case:${string}` | `branch:${string}`

interface Outlet {
  outlet: WorkflowOutlet
  target: string
  label?: string | undefined
}

/** List forward edges only. Human rework is stored separately from the DAG. */
export function outletsOf(node: DraftNode): Outlet[] {
  if (node.kind === 'end') return []
  if (node.kind === 'parallel') return (node.branches ?? []).map(row => ({
    outlet: `branch:${row.id}`, target: row.next, label: row.label,
  }))
  if (node.kind === 'condition') return [
    ...(node.cases?.length ? node.cases.map((row): Outlet => ({ outlet: `case:${row.id}`, target: row.next, label: row.label }))
      : [{ outlet: 'next' as const, target: node.next }]),
    { outlet: 'otherwise', target: node.otherwise },
  ]
  return [{ outlet: 'next', target: node.next }]
}

/** Update exactly one output port. */
export function patchOutlet(node: DraftNode, outlet: WorkflowOutlet, target: string): Partial<DraftNode> {
  if (outlet === 'next' || outlet === 'otherwise') return { [outlet]: target }
  if (outlet.startsWith('case:')) return { cases: node.cases?.map(row => `case:${row.id}` === outlet ? { ...row, next: target } : row) }
  return { branches: node.branches?.map(row => `branch:${row.id}` === outlet ? { ...row, next: target } : row) }
}

/** Whether the node needs the V3 graph format. */
export function usesExtendedWorkflow(node: DraftNode): boolean {
  return node.kind === 'foreach' || node.kind === 'parallel' || node.kind === 'join' || !!node.cases?.length
    || node.rejectAction !== undefined || node.rejectTargetNodeId !== undefined || node.maxReworks !== undefined
    || node.requireCommentOnReject !== undefined || !!node.reviewFields?.length
    || (node.kind === 'condition' && node.operator !== 'eq' && node.operator !== 'neq' && node.operator !== 'exists')
    || [node.bindingsJson, node.outputMappingJson].some(value => value !== undefined && /\{\{\s*feedback\./u.test(value))
}
