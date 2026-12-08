/** Versioned execution graph and deterministic bindings for saved business workflows. */
import { z } from 'zod'

export * from './actions.ts'
export * from './data-flow.ts'

const id = z.string().min(1).max(128)
const path = z.array(z.string())
const binding = z.discriminatedUnion('from', [
  z.object({ from: z.literal('inputs'), path }).strict(),
  z.object({ from: z.literal('node'), nodeId: id, path }).strict(),
])
const identity = { id, name: z.string().min(1).max(256) }
const data = { ...identity, input: binding }

/** A layout-independent executable graph node or control step. */
export const workflowNodeSchema = z.discriminatedUnion('kind', [
  z.object({ ...identity, kind: z.literal('start') }).strict(),
  z.object({ ...identity, kind: z.literal('end'), outputMappingJson: z.string().max(16384).optional() }).strict(),
  z.object({ ...data, kind: z.literal('action'), action: id, paramsJson: z.string().max(16384).optional(), bindingsJson: z.string().max(16384).optional(),
    sideEffect: z.enum(['read', 'write']).optional() }).strict(),
  z.object({ ...data, kind: z.literal('agent'), instruction: z.string().min(1).max(4096),
    bindingsJson: z.string().max(16384).optional(), outputSchemaJson: z.string().max(16384).optional() }).strict(),
  z.object({ ...data, kind: z.literal('human') }).strict(),
  z.object({ ...data, kind: z.literal('wait') }).strict(),
  z.object({ ...data, kind: z.literal('condition'), operator: z.enum(['eq', 'neq', 'exists']),
    expected: z.union([z.string(), z.number(), z.boolean(), z.null()]) }).strict(),
])

/** Wire-safe graph persisted by the native engine, independent of editor layout. */
export const workflowGraphSchema = z.object({
  schemaVersion: z.literal(2),
  requireHumanBeforeWrite: z.boolean().optional(),
  nodes: z.array(workflowNodeSchema).min(2).max(64),
  edges: z.array(z.object({ source: id, target: id, on: z.enum(['next', 'true', 'false']) }).strict()).max(128),
}).strict()

export type WorkflowGraphV2 = z.infer<typeof workflowGraphSchema>
export type WorkflowNodeV2 = WorkflowGraphV2['nodes'][number]
export type WorkflowBinding = z.infer<typeof binding>
/** Runtime-owned nodes that call an injected Host operation. */
export type ExecutableWorkflowNode = Extract<WorkflowNodeV2, { kind: 'action' | 'agent' }>

/** Prefix of the actions that launch a pinned native child workflow. */
export const subworkflowActionPrefix = 'subworkflow.'
