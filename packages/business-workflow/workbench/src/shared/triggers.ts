/** Browser-safe settings and status for published workflow automation. */

/** Shared path used by the server and callback URLs shown to the local operator. */
export const workflowHookPrefix = '/api/business-workflows/hooks'

/** Fixed cadence or local time rule using an explicit time zone. */
export interface ScheduleTriggerRule {
  kind: 'every' | 'daily' | 'weekly' | 'cron'
  timezone: string
  intervalSeconds?: number | undefined
  timeOfDay?: string | undefined
  weekdays?: number[] | undefined
  cron?: string | undefined
}

/** Configuration for a signature-verified trigger, with a named credential. */
export interface WebhookTriggerSettings {
  secretCredentialRef: string
  maxBodyBytes?: number | undefined
  timestampSkewSeconds?: number | undefined
  inputMappingJson?: string | undefined
}

/** Accepted start origin shown on instance summaries. */
export type WorkflowRunSource = 'conversation' | 'workbench' | 'schedule' | 'webhook'

/** Create or replace a trigger by its current configuration revision. */
export interface SaveWorkflowTriggerRequest {
  id?: string | undefined
  expectedRevision: number
  workflowId: string
  name: string
  kind: 'schedule' | 'webhook'
  enabled: boolean
  inputsJson: string
  maxConcurrentRuns?: number | undefined
  minIntervalSeconds?: number | undefined
  schedule?: ScheduleTriggerRule | undefined
  webhook?: WebhookTriggerSettings | undefined
}

/** Trigger settings and recorded status. The signer secret stays on the Host. */
export interface WorkflowTriggerView extends SaveWorkflowTriggerRequest {
  id: string
  revision: number
  maxConcurrentRuns: number
  minIntervalSeconds: number
  nextRunAt: string
  lastTriggeredAt: string
  lastRunId: string
  lastError: string
  updatedAt: string
  webhookPath: string
  secretReady: boolean
}
