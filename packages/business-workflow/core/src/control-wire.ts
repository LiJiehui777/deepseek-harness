/** Browser-safe control-flow contracts shared by the editor and execution compiler. */
import { z } from 'zod'

export { resolveBinding, resolveNodeInput } from './data-flow.ts'

/** Identifier shared by executable nodes and editor references. */
export const workflowNodeIdSchema = z.string().min(1).max(128)
const path = z.array(z.string())
/** Input path from startup values or a known predecessor. */
export const workflowBindingSchema = z.discriminatedUnion('from', [
  z.object({ from: z.literal('inputs'), path }).strict(),
  z.object({ from: z.literal('node'), nodeId: workflowNodeIdSchema, path }).strict(),
])
/** Operators admitted by V3 conditions. */
export const conditionOperators = ['eq', 'neq', 'exists', 'not_exists', 'gt', 'gte', 'lt', 'lte', 'contains', 'not_contains',
  'starts_with', 'ends_with', 'in', 'not_in', 'is_empty', 'not_empty'] as const
/** Comparison operators validated in saved conditions. */
export const conditionOperatorSchema = z.enum(conditionOperators)
/** Comparison selected for one condition rule. */
export type WorkflowConditionOperator = z.infer<typeof conditionOperatorSchema>
const conditionScalar = z.union([z.string().max(1024), z.number(), z.boolean(), z.null()])
/** Bounded right operand for a comparison. */
export const conditionValueSchema = z.union([
  conditionScalar, z.array(z.union([z.string().max(256), z.number(), z.boolean()])).max(64),
])
/** One typed test over an admitted binding. */
export const conditionRuleSchema = z.object({
  input: workflowBindingSchema, operator: conditionOperatorSchema, expected: conditionValueSchema.optional(),
}).strict()
/** Stable address for a case or parallel output. */
export const workflowOutletIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/u)
/** Ordered case with all-or-any matching and bounded rules. */
export const conditionCaseSchema = z.object({
  id: workflowOutletIdSchema, label: z.string().min(1).max(64), match: z.enum(['all', 'any']), rules: z.array(conditionRuleSchema).min(1).max(8),
}).strict()
/** Named group of rules evaluated in one condition case. */
export type WorkflowConditionCase = z.infer<typeof conditionCaseSchema>
/** Typed field offered to an authenticated reviewer. */
export const workflowReviewFieldSchema = z.object({
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/u), description: z.string().max(240),
  type: z.enum(['string', 'number', 'boolean']), required: z.boolean(),
}).strict()
/** Durable review form and rejection policy. */
export const humanReviewSchema = z.object({
  rejectAction: z.enum(['cancel', 'rework']).optional(), rejectTargetNodeId: workflowNodeIdSchema.optional(),
  maxReworks: z.number().int().min(1).max(10).optional(), requireCommentOnReject: z.boolean().optional(),
  reviewFields: z.array(workflowReviewFieldSchema).max(8).optional(),
}).strict()
/** Bounded data submitted for an active approval receipt. */
export const workflowReviewDecisionSchema = z.object({ comment: z.string().max(4096).optional(),
  fields: z.record(z.string(), z.union([z.string().max(4096), z.number(), z.boolean()])).optional(),
}).strict()
/** Operator comment and typed form submissions. */
export type WorkflowReviewDecision = z.infer<typeof workflowReviewDecisionSchema>
/** Bounded item selection and loop execution policy. */
export const foreachConfigSchema = z.object({
  itemsSource: workflowBindingSchema.optional(), maxIterations: z.number().int().min(1).max(50).optional(),
  overflowPolicy: z.enum(['fail', 'truncate']).optional(), onItemError: z.enum(['stop', 'skip']).optional(),
  bodyKind: z.enum(['action', 'agent']).optional(), itemBindingsJson: z.string().max(16384).optional(),
}).strict()
/** Identity and label for one paired parallel branch. */
export const parallelBranchSchema = z.object({ id: workflowOutletIdSchema, label: z.string().min(1).max(64) }).strict()

/**
 * Recognize a native publication across compatible graph versions.
 * @param definitionId - engine definition stored with the publication.
 * @returns whether the definition belongs to the native runtime.
 */
export function isNativeDefinitionId(definitionId: string): boolean {
  return definitionId.startsWith('ts-v2:') || definitionId.startsWith('ts-v3:')
}
