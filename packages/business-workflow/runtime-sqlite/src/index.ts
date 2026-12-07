/** Persistent single-cursor business runs with concurrent, event-scheduled execution across instances. */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { resolveBinding, workflowGraphSchema } from '@deepseek-ai/dsh-business-workflow-core'
import type { ExecutableWorkflowNode, WorkflowGraphV2, WorkflowNodeV2, WorkflowSideEffect } from '@deepseek-ai/dsh-business-workflow-core'
import { DomainError } from '@deepseek-ai/dsh-storage-domain'
import type { Domain, DomainSpec, KvTable } from '@deepseek-ai/dsh-storage-domain'

const boundJson = z.string().max(262144)
const checkpointSchema = z.enum(['ready', 'executing', 'waiting', 'failed', 'completed', 'canceled'])
const runSchema = z.object({
  id: z.string().regex(/^ts-[0-9a-f]{64}$/u),
  tenantId: z.string(),
  name: z.string(),
  draftJson: boundJson,
  inputJson: boundJson,
  ownerSessionId: z.string(),
  workflowId: z.string(),
  workflowVersion: z.number().int().nonnegative(),
  graph: workflowGraphSchema,
  startedAt: z.string(),
  endedAt: z.string(),
  revision: z.number().int().nonnegative(),
  state: checkpointSchema,
  waitingSince: z.string().optional(),
  replayOnRestart: z.boolean().optional(),
  attempts: z.record(z.string(), z.number().int().nonnegative()).optional(),
  uncertainStep: z.boolean().optional(),
  nodeId: z.string(),
  error: z.string(),
  completed: z.array(z.string()).max(64),
  results: z.array(z.object({ nodeId: z.string(), json: boundJson }).strict()).max(64),
}).strict()

/** Route this domain to SQLite without moving the existing catalog or conversation bindings. */
export const workflowRuntimeDomain = { name: 'business_workflow_runtime', version: 1,
  tables: { runs: { valueSchema: runSchema } } } as const satisfies DomainSpec

export type WorkflowCheckpoint = z.infer<typeof runSchema>

/** Work submitted through a trusted, already authorized caller. */
export interface NativeWorkflowStart {
  requestId: string
  name: string
  draftJson: string
  inputJson: string
  ownerSessionId: string
  workflowId: string
  workflowVersion: number
  graph: WorkflowGraphV2
}

/** The trusted identity of one node attempt and its stable step identity. */
export interface WorkflowStepAttempt {
  readonly runId: string
  readonly nodeId: string
  readonly attempt: number
  readonly stepKey: string
  readonly idempotencyKey: string
}

/** Step execution and read-only recovery policy supplied by the Host. */
export interface NativeWorkflowOptions {
  tenantId: string
  maxConcurrentSteps: number
  stepTimeoutMs: number
  /** Admit replay for known safe actions. An omitted policy holds interrupted actions for review. */
  canReplayAction?(action: string): boolean
  actionSideEffect?(action: string): WorkflowSideEffect | undefined
  requireHumanBeforeWrite?: boolean
  execute(node: ExecutableWorkflowNode, input: unknown, signal: AbortSignal, attempt: WorkflowStepAttempt): Promise<unknown>
  onStorageFailure(): void
}

const maximumOutputBytes = 256 * 1024
const maximumSavedBytes = 2 * 1024 * 1024

/** A fresh native identity never collides with Flowable's process ids. */
export function isNativeRun(id: string): boolean { return /^ts-[0-9a-f]{64}$/u.test(id) }

/** A gate id is stable across restart. This graph format visits a node at most once. */
export function gateId(run: WorkflowCheckpoint): string {
  return digest(run.state === 'failed' ? [run.id, run.nodeId, run.revision] : [run.id, run.nodeId])
}

function digest(parts: readonly (string | number)[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function attemptOf(run: WorkflowCheckpoint): number {
  const attempts = run.attempts
  return attempts && Object.hasOwn(attempts, run.nodeId) ? (attempts[run.nodeId] ?? 1) : 1
}

/** Whether this failed step can be retried with its current receipt. */
export function canRetryStep(run: WorkflowCheckpoint): boolean {
  if (run.state !== 'failed') return false
  const node = currentNode(run)
  return node?.kind === 'action' || node?.kind === 'agent' || node?.kind === 'condition'
}

/**
 * Find the current node even when the saved pointer refers to a missing step.
 * @param run - the pinned execution checkpoint.
 * @returns undefined if the pointer does not name a graph node.
 */
export function currentNode(run: WorkflowCheckpoint): WorkflowNodeV2 | undefined {
  return run.graph.nodes.find(node => node.id === run.nodeId)
}

/** Read the exact input seen by a node from the same snapshot that owns its gate. */
export function nodeInput(run: WorkflowCheckpoint, node: Extract<WorkflowNodeV2, { input: unknown }>): unknown {
  return resolveBinding(node.input, JSON.parse(run.inputJson) as unknown, (source) => {
    const saved = run.results.find(result => result.nodeId === source)
    return saved === undefined ? undefined : JSON.parse(saved.json) as unknown
  })
}

function nextNode(graph: WorkflowGraphV2, source: string, on: 'next' | 'true' | 'false'): string {
  const edge = graph.edges.find(edge => edge.source === source && edge.on === on)
  if (!edge) throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
  return edge.target
}

function withResult(run: WorkflowCheckpoint, value: unknown): WorkflowCheckpoint['results'] {
  const json = boundJson.safeParse(JSON.stringify(value))
  if (!json.success || Buffer.byteLength(json.data, 'utf8') > maximumOutputBytes
    || run.results.reduce((sum, item) => sum + Buffer.byteLength(item.json, 'utf8'), 0)
      + Buffer.byteLength(json.data, 'utf8') > maximumSavedBytes) throw new Error('WORKFLOW_OUTPUT_TOO_LARGE')
  return [...run.results, { nodeId: run.nodeId, json: json.data }]
}

function advance(run: WorkflowCheckpoint, value: unknown, on: 'next' | 'true' | 'false' = 'next'): WorkflowCheckpoint {
  const nodeId = nextNode(run.graph, run.nodeId, on)
  if (nodeId === run.nodeId || run.completed.includes(nodeId)) throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
  const next = currentNode({ ...run, nodeId })
  if (!next) throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
  const waiting = next.kind === 'human' || next.kind === 'wait'
  return { ...run, state: waiting ? 'waiting' : 'ready', nodeId, replayOnRestart: undefined, uncertainStep: undefined,
    waitingSince: waiting ? new Date().toISOString() : undefined,
    results: withResult(run, value), completed: [...run.completed, run.nodeId] }
}

function isRunnable(run: WorkflowCheckpoint): boolean { return run.state === 'ready' || run.state === 'executing' }
function isTerminal(run: WorkflowCheckpoint): boolean { return run.state === 'completed' || run.state === 'canceled' }
class StaleCheckpoint extends Error {}

function failed(run: WorkflowCheckpoint, error: string, uncertainStep = false): WorkflowCheckpoint {
  return { ...run, state: 'failed', error, uncertainStep: uncertainStep || undefined }
}

function reviewed(run: WorkflowCheckpoint): boolean {
  return run.graph.nodes.some(node => node.kind === 'human' && run.completed.includes(node.id) &&
    run.results.some(row => row.nodeId === node.id && (JSON.parse(row.json) as { approved?: boolean } | null)?.approved === true))
}

function failureCode(error: unknown): string {
  const code = error instanceof Error ? 'code' in error ? error.code : error.message : undefined
  return typeof code === 'string' && /^[A-Z0-9_]{1,96}$/u.test(code) ? code : 'WORKFLOW_STEP_FAILED'
}

/** Owns a native execution domain for one deployment, including cancellation and draining its workers. */
export class SqliteWorkflowRuntime {
  private readonly lifetime = new AbortController()
  private readonly table: KvTable<string, WorkflowCheckpoint>
  private readonly starts = new Map<string, Promise<WorkflowCheckpoint>>()
  private readonly active = new Map<string, { cancel: AbortController; done: Promise<void> }>()
  private readonly ready = new Set<string>()
  private scheduled = false
  private unavailable = false

  constructor(private readonly domain: Domain<typeof workflowRuntimeDomain>, private readonly options: NativeWorkflowOptions) {
    this.table = domain.table('runs')
    for (const [id, run] of this.table.entries()) {
      if (run.tenantId === options.tenantId && isRunnable(run)) this.ready.add(id)
    }
    this.schedule()
  }

  get healthy(): boolean { return !this.unavailable && !this.lifetime.signal.aborted }

  /** Return only snapshots of this deployment. */
  list(): WorkflowCheckpoint[] {
    return [...this.table.entries()].flatMap(([, run]) => run.tenantId === this.options.tenantId ? [run] : [])
  }

  /** Inspect an owned instance, including a completed one. */
  detail(id: string): WorkflowCheckpoint {
    const run = this.table.get(id)
    if (!run || run.tenantId !== this.options.tenantId) throw new Error('WORKFLOW_PROCESS_NOT_OWNED')
    return run
  }

  /** Accept one durable delivery. Conflicting reuses of a delivery key fail. */
  async start(request: NativeWorkflowStart, signal: AbortSignal): Promise<WorkflowCheckpoint> {
    this.assertAccepting()
    signal.throwIfAborted()
    const id = 'ts-' + createHash('sha256').update(JSON.stringify([this.options.tenantId, request.requestId])).digest('hex')
    const existing = this.table.get(id) ?? await this.createOnce(id, request)
    if (existing.draftJson !== request.draftJson || existing.inputJson !== request.inputJson
      || existing.ownerSessionId !== request.ownerSessionId || existing.workflowId !== request.workflowId
      || existing.workflowVersion !== request.workflowVersion) throw new Error('WORKFLOW_DELIVERY_CONFLICT')
    return existing
  }

  private createOnce(id: string, request: NativeWorkflowStart): Promise<WorkflowCheckpoint> {
    const existing = this.starts.get(id)
    if (existing) return existing
    const start = request.graph.nodes.find(node => node.kind === 'start')
    if (!start) throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
    const seed = { id, tenantId: this.options.tenantId, name: request.name, draftJson: request.draftJson,
      inputJson: request.inputJson, ownerSessionId: request.ownerSessionId, workflowId: request.workflowId,
      workflowVersion: request.workflowVersion, graph: request.graph, startedAt: new Date().toISOString(),
      endedAt: '', revision: 0, state: 'ready' as const, nodeId: start.id, error: '', completed: [], results: [] }
    const run = advance(seed, { result: JSON.parse(request.inputJson) as unknown })
    const pending = this.table.put(id, run).then(() => {
      this.enqueue(run)
      return run
    }).finally(() => { this.starts.delete(id) })
    this.starts.set(id, pending)
    return pending
  }

  /** Complete the exact claimed human/wait gate. Concurrent retries compare it at the commit point. */
  async completeGate(id: string, receipt: string, kind: 'human' | 'wait', approved: boolean): Promise<WorkflowCheckpoint> {
    this.assertAccepting()
    this.detail(id)
    const updated = await this.table.update(id, (run) => {
      const node = currentNode(run)
      if (run.state !== 'waiting' || node?.kind !== kind || gateId(run) !== receipt) {
        throw new Error(kind === 'human' ? 'CURRENT_HUMAN_TASK_REQUIRED' : 'CURRENT_WAIT_REQUIRED')
      }
      if (!approved) return { ...run, state: 'canceled', endedAt: new Date().toISOString(), revision: run.revision + 1 }
      let next: WorkflowCheckpoint
      try {
        next = advance(run, { result: nodeInput(run, node) ?? null, ...(kind === 'human' ? { approved: true } : { arrived: true }) })
      } catch (error) {
        next = failed(run, failureCode(error))
      }
      return { ...next, revision: run.revision + 1 }
    })
    if (updated.state === 'failed') throw new Error(updated.error)
    this.enqueue(updated)
    return updated
  }

  /**
   * Requeue only a failed node with its current attempt receipt.
   * @param id - owned run.
   * @param receipt - the receipt of the failed attempt shown to the operator.
   * @param confirmUncertain - explicit confirmation after checking the external system.
   * @returns the next attempt's durable checkpoint.
   */
  async retryStep(id: string, receipt: string, confirmUncertain = false): Promise<WorkflowCheckpoint> {
    this.assertAccepting()
    this.detail(id)
    const updated = await this.table.update(id, (run) => {
      if (!canRetryStep(run) || gateId(run) !== receipt) throw new Error('WORKFLOW_RETRY_NOT_CURRENT')
      if (run.uncertainStep && !confirmUncertain) throw new Error('WORKFLOW_UNCERTAIN_CONFIRMATION_REQUIRED')
      return { ...run, state: 'ready', error: '', uncertainStep: undefined, replayOnRestart: undefined,
        attempts: { ...run.attempts, [run.nodeId]: attemptOf(run) + 1 }, revision: run.revision + 1 }
    })
    this.enqueue(updated)
    return updated
  }

  /** Cancel a run before awaiting in-flight work, so callbacks cannot commit later results. */
  async cancel(id: string): Promise<WorkflowCheckpoint> {
    this.assertAccepting()
    const current = this.detail(id)
    if (isTerminal(current)) return current
    const updated = await this.table.update(id, run => isTerminal(run) ? run
      : { ...run, state: 'canceled', endedAt: new Date().toISOString(), revision: run.revision + 1 })
    this.ready.delete(id)
    const active = this.active.get(id)
    active?.cancel.abort()
    await active?.done
    return updated
  }

  /** Stop accepting and resume any unfinished replayable checkpoints on the next open. */
  async close(): Promise<void> {
    this.lifetime.abort()
    await Promise.allSettled([...this.starts.values(), ...[...this.active.values()].map(work => work.done)])
    await this.domain.close()
  }

  private assertAccepting(): void {
    if (!this.healthy) throw new Error('WORKFLOW_RUNTIME_UNAVAILABLE')
  }

  private enqueue(run: WorkflowCheckpoint): void {
    if (!isRunnable(run)) return
    this.ready.add(run.id)
    this.schedule()
  }

  private schedule(): void {
    if (!this.healthy || this.scheduled || !this.ready.size || this.active.size >= this.options.maxConcurrentSteps) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      if (!this.healthy) return
      for (const id of this.ready) {
        if (this.active.size >= this.options.maxConcurrentSteps) break
        if (this.active.has(id)) continue
        this.ready.delete(id)
        let run: WorkflowCheckpoint | undefined
        try {
          run = this.table.get(id)
        } catch {
          this.failStorage()
          return
        }
        if (!run || !isRunnable(run)) continue
        const cancel = new AbortController()
        const signal = AbortSignal.any([this.lifetime.signal, cancel.signal])
        const done = this.step(run, signal).finally(() => {
          this.active.delete(id)
          this.schedule()
        })
        this.active.set(id, { cancel, done })
      }
    })
  }

  private failStorage(): void {
    if (this.unavailable) return
    this.unavailable = true
    for (const work of this.active.values()) work.cancel.abort()
    this.options.onStorageFailure()
  }

  private async commit(run: WorkflowCheckpoint, next: WorkflowCheckpoint): Promise<WorkflowCheckpoint | undefined> {
    // Evaluate graph transitions before calling the storage backend. The update callback only checks the revision.
    try {
      return await this.table.update(run.id, (current) => {
        if (current.revision !== run.revision) throw new StaleCheckpoint()
        return { ...next, revision: current.revision + 1 }
      })
    } catch (error) {
      if (!(error instanceof StaleCheckpoint) && !(error instanceof DomainError && error.code === 'missing-key')) {
        this.failStorage()
      }
      return undefined
    }
  }

  private async step(run: WorkflowCheckpoint, signal: AbortSignal): Promise<void> {
    let checkpoint = run
    let timeout: AbortSignal | undefined
    let writeDispatched = false
    try {
      signal.throwIfAborted()
      const node = currentNode(run)
      if (!node || node.kind === 'start' || run.completed.includes(run.nodeId)) throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
      const liveEffect = node.kind === 'action' ? this.options.actionSideEffect?.(node.action) : undefined
      const write = node.kind === 'action' && (node.sideEffect === 'write' || liveEffect === 'write')
      const replay = node.kind === 'condition' || (node.kind === 'action' && !write && this.options.canReplayAction?.(node.action) === true)
      if (run.state === 'executing' && (!replay || run.replayOnRestart === false)) {
        await this.commit(run, failed(run, 'WORKFLOW_STEP_INTERRUPTED', write))
        return
      }
      if (node.kind === 'human' || node.kind === 'wait') {
        await this.commit(run, { ...run, state: 'waiting', waitingSince: new Date().toISOString() })
        return
      }
      if (node.kind === 'end') {
        await this.commit(run, { ...run, state: 'completed', endedAt: new Date().toISOString(),
          completed: [...run.completed, node.id] })
        return
      }

      if (node.kind === 'action') {
        if ((liveEffect === 'write' && node.sideEffect !== 'write')
          || (liveEffect !== undefined && node.sideEffect !== undefined && liveEffect !== node.sideEffect)) {
          throw new Error('WORKFLOW_ACTION_POLICY_CHANGED')
        }
        if (write && (run.graph.requireHumanBeforeWrite !== false || this.options.requireHumanBeforeWrite !== false) && !reviewed(run)) {
          throw new Error('WORKFLOW_WRITE_APPROVAL_REQUIRED')
        }
      }
      const attempt = attemptOf(run)
      const claimed = await this.commit(run, { ...run, state: 'executing', replayOnRestart: replay,
        attempts: { ...run.attempts, [run.nodeId]: attempt } })
      if (!claimed) return
      checkpoint = claimed
      signal.throwIfAborted()
      timeout = AbortSignal.timeout(this.options.stepTimeoutMs)
      const bounded = AbortSignal.any([signal, timeout])
      const input = node.kind === 'action' && node.paramsJson !== undefined ? JSON.parse(node.paramsJson) as unknown : nodeInput(claimed, node)
      if (input === undefined && (node.kind !== 'condition' || node.operator !== 'exists')) {
        throw new Error('WORKFLOW_INPUT_NOT_AVAILABLE')
      }
      let next: WorkflowCheckpoint
      if (node.kind === 'condition') {
        const matches = node.operator === 'exists' ? input !== undefined
          : node.operator === 'eq' ? input === node.expected : input !== node.expected
        next = advance(claimed, { result: matches }, matches ? 'true' : 'false')
      } else {
        writeDispatched = write
        const execution = { runId: run.id, nodeId: node.id, attempt, stepKey: digest([run.id, node.id]),
          idempotencyKey: digest([run.id, node.id, attempt]) }
        const output = await this.options.execute(node, input, bounded, execution)
        bounded.throwIfAborted()
        next = advance(claimed, output)
      }
      signal.throwIfAborted()
      const committed = await this.commit(claimed, next)
      if (committed) this.enqueue(committed)
    } catch (error) {
      if (signal.aborted) return
      await this.commit(checkpoint, failed(checkpoint, timeout?.aborted ? 'WORKFLOW_STEP_TIMED_OUT' : failureCode(error), writeDispatched))
    }
  }
}
