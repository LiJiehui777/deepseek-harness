/** Versioned execution graph and deterministic bindings for saved business workflows. */
import { z } from 'zod'
import { conditionCaseSchema, conditionOperatorSchema, conditionValueSchema, foreachConfigSchema, humanReviewSchema,
  parallelBranchSchema, workflowBindingSchema as binding, workflowNodeIdSchema as id,
  workflowOutletIdSchema as outletId } from './control-wire.ts'

export * from './actions.ts'
export * from './data-flow.ts'
export * from './control-wire.ts'
export * from './conditions.ts'
export * from './foreach.ts'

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
  z.object({ ...data, kind: z.literal('wait'),
    callbackCredentialRef: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u).optional() }).strict(),
  z.object({ ...data, kind: z.literal('condition'), operator: z.enum(['eq', 'neq', 'exists']),
    expected: z.union([z.string(), z.number(), z.boolean(), z.null()]) }).strict(),
])

/** Wire-safe graph persisted by the native engine, independent of editor layout. */
export const workflowGraphV2Schema = z.object({
  schemaVersion: z.literal(2),
  requireHumanBeforeWrite: z.boolean().optional(),
  nodes: z.array(workflowNodeSchema).min(2).max(64),
  edges: z.array(z.object({ source: id, target: id, on: z.enum(['next', 'true', 'false']) }).strict()).max(128),
}).strict()

/** Legacy native execution graph retained for existing publications. */
export type WorkflowGraphV2 = z.infer<typeof workflowGraphV2Schema>
/** Node stored in a V2 definition. */
export type WorkflowNodeV2 = WorkflowGraphV2['nodes'][number]

const [startNode, endNode, actionNode, agentNode, humanNode, waitNode, conditionNode] = workflowNodeSchema.options

/** Layout-independent V3 nodes, sharing the unchanged basic V2 node definitions. */
export const workflowNodeV3Schema = z.discriminatedUnion('kind', [
  startNode, endNode, actionNode, agentNode, waitNode,
  humanNode.extend(humanReviewSchema.shape),
  conditionNode.extend({
    operator: conditionOperatorSchema, expected: conditionValueSchema.optional(),
    cases: z.array(conditionCaseSchema).min(1).max(8).optional(),
  }),
  z.object({ ...identity, kind: z.literal('foreach'), ...foreachConfigSchema.shape,
    itemsSource: binding, maxIterations: z.number().int().min(1).max(50), bodyKind: z.enum(['action', 'agent']),
    action: id.optional(), sideEffect: z.enum(['read', 'write']).optional(), paramsJson: z.string().max(16384).optional(),
    instruction: z.string().min(1).max(4096).optional(), outputSchemaJson: z.string().max(16384).optional(),
  }).strict(),
  z.object({ ...identity, kind: z.literal('parallel'), branches: z.array(parallelBranchSchema).min(2).max(6), joinNodeId: id }).strict(),
  z.object({ ...identity, kind: z.literal('join'), parallelNodeId: id, onBranchError: z.enum(['fail_fast', 'wait_all']).optional() }).strict(),
])

/** Edge labels for the forward graph and explicit rework links. */
export const workflowEdgeV3Schema = z.object({ source: id, target: id, on: z.union([
  z.enum(['next', 'true', 'false', 'rework']),
  z.templateLiteral(['case:', outletId]),
  z.templateLiteral(['branch:', outletId]),
]) }).strict()

/** V3 graphs can include branch, rework, loop, and paired parallel nodes. */
export const workflowGraphV3Schema = workflowGraphV2Schema.extend({
  schemaVersion: z.literal(3),
  nodes: z.array(workflowNodeV3Schema).min(2).max(64),
  edges: z.array(workflowEdgeV3Schema).max(576),
})

/** Pinned graph versions accepted by native checkpoints and published definitions. */
export const workflowGraphSchema = z.discriminatedUnion('schemaVersion', [workflowGraphV2Schema, workflowGraphV3Schema])
/** Any native definition admitted by the runtime. */
export type WorkflowGraph = z.infer<typeof workflowGraphSchema>
/** Extended executable graph used by the TypeScript runtime. */
export type WorkflowGraphV3 = z.infer<typeof workflowGraphV3Schema>
/** A V3 graph node, including advanced control steps. */
export type WorkflowNodeV3 = WorkflowGraphV3['nodes'][number]
/** A node from either compatible graph version. */
export type WorkflowNode = WorkflowGraph['nodes'][number]

/** Lookup of startup data or a predecessor output. */
export type WorkflowBinding = z.infer<typeof binding>
/** Runtime-owned nodes that call an injected Host operation. */
export type ExecutableWorkflowNode = Extract<WorkflowNodeV2, { kind: 'action' | 'agent' }>

/** Prefix of the actions that launch a pinned native child workflow. */
export const subworkflowActionPrefix = 'subworkflow.'
