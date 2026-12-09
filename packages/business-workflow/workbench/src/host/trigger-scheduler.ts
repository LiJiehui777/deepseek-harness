/** Durable workflow triggers, one scheduling timer, and idempotent deliveries. */
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { evaluateMapping } from '@deepseek-ai/dsh-business-workflow-core'
import type { ProcessDetail } from '../shared/runtime.ts'
import type { SaveWorkflowTriggerRequest, WorkflowRunSource, WorkflowTriggerView } from '../shared/triggers.ts'
import { advanceSchedule, initializeSchedule } from './trigger-schedule.ts'
import { triggerClockSkewMaximum, validateTriggerRequest, workflowHookPrefix, type triggerDomain, type TriggerRecord, type TriggerDelivery } from './trigger-fields.ts'

interface TriggerOptions {
  tenantId: string
  now(): number
  prepare(workflowId: string, inputsJson?: string, launching?: boolean): { version: number; inputsJson: string }
  runIdentity(requestId: string): string
  runExists(runId: string): boolean
  runStartedAt(runId: string): number
  activeRuns(): ReadonlySet<string>
  launch(request: { id: string; version: number; requestId: string; inputJson: string }): Promise<ProcessDetail>
  secretReady(ref: string): Promise<boolean>
  onError(): void
}

interface TriggerDeliveryRequest {
  key: string
  hash: string
  acceptedAt: number
  inputJson(): string
  source: 'schedule' | 'webhook' | 'workbench'
}

interface DeliveryResult { runId: string; duplicate: boolean }

const maxDeliveries = 2_000
const retentionMs = 7 * 24 * 60 * 60 * 1_000
const signatureLifetimeMs = triggerClockSkewMaximum * 2 * 1_000
const timerGraceMs = 5_000
const iso = (time: number): string => new Date(time).toISOString()

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function errorCode(error: unknown): string {
  return error instanceof Error && /^[A-Z0-9_]{1,100}$/u.test(error.message) ? error.message : 'WORKFLOW_TRIGGER_FAILED'
}

/** Owns all automation admissions for a single workflow tenant. */
export class WorkflowTriggers {
  private readonly entries
  private readonly deliveries
  private readonly origins
  private timer: ReturnType<typeof setTimeout> | undefined
  private tail: Promise<unknown> = Promise.resolve()
  private closed = false

  constructor(private readonly domain: Domain<typeof triggerDomain>, private readonly options: TriggerOptions) {
    this.entries = domain.table('entries')
    this.deliveries = domain.table('deliveries')
    this.origins = domain.table('origins')
  }

  /** Skip overdue persisted times before arming the first timer. */
  async start(): Promise<void> {
    await this.serial(async () => {
      await this.pruneExpired(this.options.now())
      await this.pruneOrigins()
      await this.sweep(true)
    })
    this.arm()
  }

  /** Project settings and the status of the configured credential reference for each hook. */
  list(): Promise<WorkflowTriggerView[]> {
    return Promise.all(this.records().map(record => this.view(record)))
  }

  /** Check stored rules, including disabled rules, for a workflow in this tenant. */
  hasWorkflow(id: string): boolean {
    return this.records().some(record => record.workflowId === id)
  }

  /** Store an owner-approved trigger revision and recalculate its next waking time. */
  save(request: SaveWorkflowTriggerRequest): Promise<WorkflowTriggerView> {
    return this.serial(async () => {
      const previous = request.id === undefined ? undefined : this.entry(request.id)
      if (request.expectedRevision !== (previous?.revision ?? 0)) throw new Error('WORKFLOW_TRIGGER_REVISION_CONFLICT')
      const parsed = validateTriggerRequest(request, previous?.webhook?.pathToken)
      const { id = randomUUID(), expectedRevision, schedule, webhook, ...config } = parsed
      if (previous && (previous.kind !== config.kind || previous.workflowId !== config.workflowId)) {
        throw new Error('WORKFLOW_TRIGGER_IDENTITY_CHANGED')
      }
      const now = this.options.now()
      if (config.enabled || !previous) this.options.prepare(config.workflowId, schedule ? config.inputsJson : undefined)
      const timing = schedule && initializeSchedule(id, config.name, schedule, now)
      const nextRunAt = config.enabled && timing
        ? previous?.enabled && isDeepStrictEqual(previous.schedule, timing.rule) && previous.nextRunAt
          ? previous.nextRunAt : timing.nextRunAt
        : ''
      const record: TriggerRecord = { ...previous, ...config, id, tenantId: this.options.tenantId,
        schedule: timing?.rule, webhook, nextRunAt, revision: expectedRevision + 1, updatedAt: iso(now),
        lastTriggeredAt: previous?.lastTriggeredAt ?? '', lastRunId: previous?.lastRunId ?? '', lastError: '' }
      await this.entries.put(id, record)
      this.arm()
      return this.view(record)
    })
  }

  /** Withdraw a trigger at the revision the operator reviewed. */
  remove(id: string, expectedRevision: number): Promise<void> {
    return this.serial(async () => {
      if (this.entry(id).revision !== expectedRevision) throw new Error('WORKFLOW_TRIGGER_REVISION_CONFLICT')
      await this.entries.delete(id)
      this.arm()
    })
  }

  /** Start one live instance with the saved fixed inputs through normal approval rules. */
  runNow(id: string): Promise<DeliveryResult> {
    return this.serial(() => {
      const record = this.entry(id)
      return this.dispatch(record, { key: 'manual-' + randomUUID(), acceptedAt: this.options.now(),
        inputJson: () => record.inputsJson, hash: digest(record.inputsJson), source: 'workbench' })
    })
  }

  /** Read a matching enabled webhook definition before attempting signature verification. */
  hook(pathToken: string): TriggerRecord | undefined {
    return this.records().find(record => record.enabled && record.webhook?.pathToken === pathToken)
  }

  /** Admit a verified delivery after rechecking the exact trigger revision. */
  receiveHook(candidate: TriggerRecord, key: string, hash: string, payload: unknown): Promise<DeliveryResult> {
    return this.serial(() => {
      const record = this.entry(candidate.id)
      if (!record.webhook || record.revision !== candidate.revision || !record.enabled) throw new Error('WORKFLOW_TRIGGER_CHANGED')
      const mapping = record.webhook.inputMappingJson?.trim()
      return this.dispatch(record, { key, hash, acceptedAt: this.options.now(), source: 'webhook', inputJson: () => {
        const input = mapping ? evaluateMapping(mapping, { inputs: payload, output: () => undefined }) : payload
        return JSON.stringify(input)
      } })
    })
  }

  /** Apply a verified wait callback once, keeping its receipt through a Host restart. */
  receiveWait(runId: string, receipt: string, key: string, hash: string, completed: () => boolean,
    isCurrent: () => boolean, arrive: () => Promise<void>): Promise<DeliveryResult> {
    return this.serial(async () => {
      const scope = 'wait:' + runId + ':' + receipt
      const id = this.deliveryId(scope, key)
      const previous = this.deliveries.get(id)
      if (previous && previous.payloadHash !== hash) throw new Error('WORKFLOW_TRIGGER_DELIVERY_CONFLICT')
      if (previous?.complete) return { runId, duplicate: true }
      if (previous && completed()) {
        await this.deliveries.put(id, { ...previous, complete: true })
        return { runId, duplicate: true }
      }
      if (!isCurrent()) throw new Error('CURRENT_WAIT_REQUIRED')
      const now = this.options.now()
      const record = previous ?? { tenantId: this.options.tenantId, triggerId: scope, deliveryKey: key,
        payloadHash: hash, runId, workflowVersion: 0, triggerRevision: 0, createdAt: now, complete: false }
      if (!previous) await this.reserve(id, record, now)
      await arrive()
      await this.deliveries.put(id, { ...record, complete: true })
      return { runId, duplicate: false }
    })
  }

  /** Find the persisted start source even after the delivery receipt has expired. */
  source(runId: string): WorkflowRunSource | undefined {
    const row = this.origins.get(runId)
    return row?.tenantId === this.options.tenantId ? row.source : undefined
  }

  /** Stop wakeups and wait for previously admitted storage operations. */
  async close(): Promise<void> {
    this.closed = true
    clearTimeout(this.timer)
    await this.tail
    await this.domain.close()
  }

  private records(): TriggerRecord[] {
    return [...this.entries.entries()].flatMap(([, record]) => record.tenantId === this.options.tenantId ? [record] : [])
  }

  private entry(id: string): TriggerRecord {
    const record = this.entries.get(id)
    if (!record || record.tenantId !== this.options.tenantId) throw new Error('WORKFLOW_TRIGGER_NOT_FOUND')
    return record
  }

  private async view(record: TriggerRecord): Promise<WorkflowTriggerView> {
    const { tenantId: _tenant, lastAcceptedAt: _accepted, webhook, ...fields } = record
    if (!webhook) return { ...fields, expectedRevision: record.revision, webhookPath: '', secretReady: false }
    const { pathToken, ...settings } = webhook
    return { ...fields, webhook: settings, expectedRevision: record.revision,
      webhookPath: workflowHookPrefix + '/trigger/' + pathToken, secretReady: await this.options.secretReady(webhook.secretCredentialRef) }
  }

  /** Serialize access to trigger entries. Operations that also need the catalog take this lock first. */
  serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(() => {
      if (this.closed) throw new Error('WORKFLOW_TRIGGER_UNAVAILABLE')
      return work()
    })
    this.tail = result.catch(() => {})
    return result
  }

  private arm(): void {
    clearTimeout(this.timer)
    if (this.closed) return
    const next = this.records().reduce((earliest, row) => {
      const time = Date.parse(row.nextRunAt)
      return row.enabled && row.schedule && Number.isFinite(time) ? Math.min(time, earliest) : earliest
    }, Infinity)
    if (!Number.isFinite(next)) return
    const wait = Math.max(0, Math.min(next - this.options.now(), MAX_TIMER_DELAY_MS))
    this.timer = setTimeout(() => {
      void this.serial(() => this.sweep(false)).then(() => { this.arm() }).catch(() => { if (!this.closed) this.options.onError() })
    }, wait)
    this.timer.unref()
  }

  private async sweep(restoring: boolean): Promise<void> {
    const now = this.options.now()
    for (const record of this.records()) {
      const due = Date.parse(record.nextRunAt)
      if (!record.enabled || !record.schedule || !Number.isFinite(due) || due > now) continue
      const occurrence = advanceSchedule(record.id, record.name, record.schedule, record.nextRunAt, now)
      const missed = (restoring && due < now) || now - due > timerGraceMs || occurrence.occurrenceAt !== record.nextRunAt
      const advanced = { ...record, nextRunAt: occurrence.nextScheduledAt ?? '',
        lastError: missed ? 'WORKFLOW_TRIGGER_MISSED_OCCURRENCE' : record.lastError }
      await this.entries.put(record.id, advanced)
      if (missed) continue
      try {
        await this.dispatch(advanced, { key: occurrence.occurrenceAt, hash: digest(record.inputsJson),
          acceptedAt: due, inputJson: () => record.inputsJson, source: 'schedule' })
      } catch (error) {
        if (this.closed) return
        if (errorCode(error) === 'WORKFLOW_TRIGGER_FAILED') this.options.onError()
      }
    }
  }

  private deliveryId(triggerId: string, key: string): string {
    return digest(JSON.stringify([this.options.tenantId, triggerId, key]))
  }

  private async pruneExpired(now: number): Promise<void> {
    const expired = [...this.deliveries.entries()].flatMap(([key, value]) =>
      value.tenantId === this.options.tenantId && value.createdAt <= now - retentionMs ? [key] : [])
    if (expired.length) await this.deliveries.deleteMany(expired)
  }

  private async reserve(id: string, row: TriggerDelivery, now: number): Promise<void> {
    await this.pruneExpired(now)
    const records = [...this.deliveries.entries()].filter(([, value]) => value.tenantId === this.options.tenantId)
    const excess = records.length - maxDeliveries + 1
    if (excess > 0) {
      const evictable = records.filter(([, value]) => value.createdAt < now - signatureLifetimeMs)
        .sort(([, a], [, b]) => a.createdAt - b.createdAt)
      if (evictable.length < excess) throw new Error('WORKFLOW_TRIGGER_QUEUE_FULL')
      await this.deliveries.deleteMany(evictable.slice(0, excess).map(([key]) => key))
    }
    await this.deliveries.put(id, row)
  }

  private async dispatch(record: TriggerRecord, request: TriggerDeliveryRequest): Promise<DeliveryResult> {
    try {
      if (!record.enabled) throw new Error('WORKFLOW_TRIGGER_DISABLED')
      const id = this.deliveryId(record.id, request.key)
      const previous = this.deliveries.get(id)
      if (previous && previous.payloadHash !== request.hash) throw new Error('WORKFLOW_TRIGGER_DELIVERY_CONFLICT')
      if (previous && (previous.complete || this.options.runExists(previous.runId))) {
        if (!previous.complete) await this.accept(record, id, previous, request.acceptedAt)
        return { runId: previous.runId, duplicate: true }
      }
      const spec = this.options.prepare(record.workflowId, request.inputJson(), true)
      if (previous && (previous.workflowVersion !== spec.version || previous.triggerRevision !== record.revision)) {
        throw new Error('WORKFLOW_TRIGGER_CHANGED')
      }
      if (record.lastAcceptedAt !== undefined && request.acceptedAt - record.lastAcceptedAt < record.minIntervalSeconds * 1_000) {
        throw new Error('WORKFLOW_TRIGGER_COOLDOWN')
      }
      const active = this.options.activeRuns()
      const count = [...this.origins.entries()].filter(([runId, value]) => value.tenantId === this.options.tenantId
        && value.triggerId === record.id && active.has(runId)).length
      if (count >= record.maxConcurrentRuns) throw new Error('WORKFLOW_TRIGGER_CONCURRENCY_LIMIT')
      const requestId = 'trigger-' + id
      const runId = this.options.runIdentity(requestId)
      const receipt = previous ?? { tenantId: this.options.tenantId, triggerId: record.id, deliveryKey: request.key,
        payloadHash: request.hash, runId, workflowVersion: spec.version, triggerRevision: record.revision,
        createdAt: this.options.now(), complete: false }
      if (!previous) await this.reserve(id, receipt, receipt.createdAt)
      await this.origins.put(runId, {
        tenantId: this.options.tenantId, triggerId: record.id, source: request.source, createdAt: receipt.createdAt,
      })
      await this.options.launch({ id: record.workflowId, version: spec.version, requestId, inputJson: spec.inputsJson })
      await this.accept(record, id, receipt, request.acceptedAt)
      return { runId, duplicate: false }
    } catch (error) {
      if (record.enabled && errorCode(error) !== 'WORKFLOW_TRIGGER_DELIVERY_CONFLICT') {
        await this.entries.update(record.id, current => ({ ...current, lastError: errorCode(error) }))
      }
      throw error
    }
  }

  private async accept(record: TriggerRecord, id: string, delivery: TriggerDelivery, acceptedAt: number): Promise<void> {
    await this.entries.update(record.id, (current) => {
      if ((current.lastAcceptedAt ?? 0) > acceptedAt) return current
      return { ...current, lastTriggeredAt: iso(this.options.now()), lastAcceptedAt: acceptedAt, lastRunId: delivery.runId, lastError: '' }
    })
    await this.deliveries.put(id, { ...delivery, complete: true })
    await this.pruneOrigins()
  }

  private async pruneOrigins(): Promise<void> {
    const active = this.options.activeRuns()
    const settled = [...this.origins.entries()].filter(([id, row]) => row.tenantId === this.options.tenantId && !active.has(id))
    if (settled.length <= maxDeliveries) return
    const time = ([id, row]: typeof settled[number]): number => row.createdAt ?? this.options.runStartedAt(id)
    settled.sort((left, right) => time(right) - time(left) || left[0].localeCompare(right[0]))
    await this.origins.deleteMany(settled.slice(maxDeliveries).map(([id]) => id))
  }
}
