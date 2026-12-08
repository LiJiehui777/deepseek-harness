/** Durable trigger records and the validation of owner-supplied settings. */
import { randomBytes } from 'node:crypto'
import { isCredentialRefName } from '@deepseek-ai/dsh-credentials'
import { mappingDependencies } from '@deepseek-ai/dsh-business-workflow-core'
import type { DomainSpec } from '@deepseek-ai/dsh-storage-domain'
import { workflowHookPrefix } from '../shared/triggers.ts'
import { MIN_EVERY_INTERVAL_SECONDS } from '@deepseek-ai/dsh-schedule'
import { z } from 'zod'
import { parseActionParams, assertWorkflowDataFields } from '../shared/action-params.ts'
import type { SaveWorkflowTriggerRequest } from '../shared/triggers.ts'

export const triggerBodyDefault = 65_536
export const triggerClockSkewDefault = 300
export const triggerClockSkewMaximum = 900
export { workflowHookPrefix }

const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u)
const key = z.string().regex(/^[a-z0-9]{64}$/u)
const scheduleRule = z.object({
  kind: z.enum(['every', 'daily', 'weekly', 'cron']),
  timezone: z.string().min(1).max(96),
  intervalSeconds: z.number().int().min(MIN_EVERY_INTERVAL_SECONDS).max(31_536_000).optional(),
  timeOfDay: z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/u).optional(),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  cron: z.string().min(1).max(192).optional(),
}).strict()
const webhookFields = {
  secretCredentialRef: z.string().max(128).refine(isCredentialRefName),
  maxBodyBytes: z.number().int().min(1).max(131_072).default(triggerBodyDefault),
  timestampSkewSeconds: z.number().int().min(1).max(triggerClockSkewMaximum).default(triggerClockSkewDefault),
  inputMappingJson: z.string().max(16_384).optional(),
}
const editFields = {
  workflowId: identifier,
  name: z.string().trim().min(1).max(120),
  kind: z.enum(['schedule', 'webhook']),
  enabled: z.boolean(),
  inputsJson: z.string().max(131_072),
  maxConcurrentRuns: z.number().int().min(1).max(32).default(1),
  minIntervalSeconds: z.number().int().min(1).max(86_400).default(60),
  schedule: scheduleRule.optional(),
}
const saveSchema = z.object({ ...editFields,
  id: identifier.optional(),
  expectedRevision: z.number().int().nonnegative(),
  webhook: z.object(webhookFields).strict().optional(),
}).strict()
const entry = z.object({ ...editFields,
  id: identifier,
  tenantId: z.string(),
  revision: z.number().int().positive(),
  webhook: z.object({ ...webhookFields, pathToken: key }).strict().optional(),
  nextRunAt: z.string(),
  lastTriggeredAt: z.string(),
  lastAcceptedAt: z.number().int().nonnegative().optional(),
  lastRunId: z.string(),
  lastError: z.string(),
  updatedAt: z.string(),
}).strict()
const delivery = z.object({
  tenantId: z.string(),
  triggerId: z.string(),
  deliveryKey: z.string(),
  runId: z.string(),
  payloadHash: key,
  workflowVersion: z.number().int().nonnegative(),
  triggerRevision: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
  complete: z.boolean(),
}).strict()
const origin = z.object({
  tenantId: z.string(),
  triggerId: identifier,
  source: z.enum(['schedule', 'webhook', 'workbench']),
  createdAt: z.number().int().nonnegative().optional(),
}).strict()

/** Independent rules, delivery receipts, and instance source labels. */
export const triggerDomain = { name: 'business_workflow_triggers', version: 1,
  tables: { entries: { valueSchema: entry }, deliveries: { valueSchema: delivery }, origins: { valueSchema: origin } },
} as const satisfies DomainSpec

export type TriggerRecord = z.infer<typeof entry>
export type TriggerDelivery = z.infer<typeof delivery>

/**
 * Validate and normalize fields submitted by an operator.
 * @param request - proposed revision and settings.
 * @param oldToken - existing hook token, retained through edits and enable changes.
 * @returns normalized values with a server-assigned path token for webhooks.
 */
export function validateTriggerRequest(request: SaveWorkflowTriggerRequest, oldToken?: string) {
  const result = saveSchema.safeParse(request)
  if (!result.success) throw new Error('WORKFLOW_TRIGGER_CONFIGURATION_INVALID')
  const { schedule, webhook, inputsJson, ...fields } = result.data
  if (result.data.kind === 'schedule' ? !schedule || !!webhook : !webhook || !!schedule) {
    throw new Error('WORKFLOW_TRIGGER_CONFIGURATION_INVALID')
  }
  let inputs: unknown
  try { inputs = JSON.parse(inputsJson) }
  catch { throw new Error('WORKFLOW_TRIGGER_INPUT_INVALID') }
  assertWorkflowDataFields(inputs)
  if (inputs === null || typeof inputs !== 'object' || Array.isArray(inputs)) throw new Error('WORKFLOW_TRIGGER_INPUT_INVALID')
  const mapping = webhook?.inputMappingJson?.trim()
  if (mapping) {
    parseActionParams(mapping)
    if (mappingDependencies(mapping).size) throw new Error('WORKFLOW_TRIGGER_MAPPING_INPUTS_ONLY')
  }
  return { ...fields, schedule, inputsJson: JSON.stringify(inputs),
    webhook: webhook && { ...webhook, pathToken: oldToken ?? randomBytes(32).toString('hex') } }
}
