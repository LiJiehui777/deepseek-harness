/** Persistent single-cursor business runs with concurrent, event-scheduled execution across instances. */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { evaluateCondition, evaluateMapping, foreachBody, foreachInput, foreachItems, matchesWorkflowCondition,
  resolveNodeInput, subworkflowActionPrefix, workflowGraphSchema, workflowReviewDecisionSchema } from '@deepseek-ai/dsh-business-workflow-core'
import type { ExecutableWorkflowNode, ForeachNode, WorkflowGraph, WorkflowNode, WorkflowNodeV3, WorkflowReviewDecision,
  WorkflowSideEffect, WorkflowValues } from '@deepseek-ai/dsh-business-workflow-core'
import { DomainError } from '@deepseek-ai/dsh-storage-domain'
import type { Domain, DomainSpec, KvTable } from '@deepseek-ai/dsh-storage-domain'
import { StepOutputs, StepOutputError, stepOutputKey, stepOutputSchema, type OutputWrite, type StepOutput } from './step-outputs.ts'

const boundJson = z.string().max(262144)
const subworkflowSchema = z.object({
  name: z.string(), draftJson: boundJson, workflowId: z.string(), workflowVersion: z.number().int().positive(),
  graph: workflowGraphSchema, sideEffect: z.enum(['read', 'write']),
}).strict()
const subworkflowsSchema = z.record(z.string().regex(/^subworkflow\.[a-z][a-z0-9_]{1,47}$/u), subworkflowSchema)
const checkpointSchema = z.enum(['ready', 'executing', 'waiting', 'failed', 'completed', 'canceled'])
const feedbackSchema = z.object({ humanNodeId: z.string(), humanNodeName: z.string(), targetNodeId: z.string(),
  comment: z.string(), count: z.number().int().positive(), at: z.string() }).strict()
const foreachStateSchema = z.object({
  nodeId: z.string(), visit: z.number().int().positive(), total: z.number().int().nonnegative().max(50),
  index: z.number().int().nonnegative().max(50), itemAttempts: z.number().int().positive(),
  failures: z.array(z.object({ index: z.number().int().nonnegative(), error: z.string() }).strict()).max(50),
  itemOutputKeys: z.array(z.string().nullable()).max(50),
}).strict()
type ForeachState = z.infer<typeof foreachStateSchema>
type Human = Extract<WorkflowNodeV3, { kind: 'human' }>
type Edge = WorkflowGraph['edges'][number]

const branchSchema = z.object({
  branchId: z.string().min(1).max(32), nodeId: z.string(), state: checkpointSchema, revision: z.number().int().nonnegative(),
  error: z.string(), waitingSince: z.string().optional(), replayOnRestart: z.boolean().optional(),
  uncertainStep: z.boolean().optional(), childRunId: z.string().optional(), childFailureReceipt: z.string().optional(),
  childRetryable: z.boolean().optional(), foreachState: foreachStateSchema.optional(),
  reworkFeedback: feedbackSchema.optional(), lastNodeId: z.string().optional(),
}).strict()
type BranchCursor = z.infer<typeof branchSchema>
const parallelStateSchema = z.object({ parallelNodeId: z.string(), joinNodeId: z.string(), visit: z.number().int().positive(),
  branches: z.array(branchSchema).min(2).max(6),
}).strict()

interface BranchPosition {
  branchId: string
  joinNodeId: string
  parallelNodeId: string
  parallelVisit: number
  lastNodeId?: string | undefined
}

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
  parentRunId: z.string().optional(),
  depth: z.number().int().nonnegative().optional(),
  visits: z.record(z.string(), z.number().int().positive()).optional(),
  reworks: z.record(z.string(), z.number().int().nonnegative()).optional(),
  reworkFeedback: feedbackSchema.optional(),
  foreachState: foreachStateSchema.optional(),
  parallelState: parallelStateSchema.optional(),
  childRunId: z.string().optional(),
  childFailureReceipt: z.string().optional(),
  childRetryable: z.boolean().optional(),
  subworkflows: subworkflowsSchema.optional(),
  nodeId: z.string(),
  error: z.string(),
  completed: z.array(z.string()).max(64),
  results: z.array(z.object({ nodeId: z.string(), json: boundJson }).strict()).max(64).default([]),
  outputRefs: z.record(z.string().min(1).max(128), z.string().max(320)).optional(),
  outputHistory: z.array(z.string().max(320)).max(512).optional(),
  totalOutputBytes: z.number().int().nonnegative().max(8 * 1024 * 1024).optional(),
}).strict()

/** Route this domain to SQLite without moving the existing catalog or conversation bindings. */
export const workflowRuntimeDomain = { name: 'business_workflow_runtime', version: 2, compatibleVersions: [1],
  tables: { runs: { valueSchema: runSchema }, step_outputs: { valueSchema: stepOutputSchema } } } as const satisfies DomainSpec

/** Durable run with an optional in-memory projection of a branch cursor. */
export type WorkflowCheckpoint = z.infer<typeof runSchema> & {
  /** Present only in an ephemeral view of one branch. */
  branch?: BranchPosition | undefined
}
/** One child definition pinned by a root run before it is accepted. */
export type NativeSubworkflow = z.infer<typeof subworkflowSchema>

/** Work submitted through a trusted, already authorized caller. */
export interface NativeWorkflowStart {
  requestId: string
  name: string
  draftJson: string
  inputJson: string
  ownerSessionId: string
  workflowId: string
  workflowVersion: number
  graph: WorkflowGraph
  subworkflows?: Record<string, NativeSubworkflow> | undefined
}

interface ChildStart extends NativeWorkflowStart {
  parentRunId: string
  depth: number
}


/** The trusted identity of one node attempt and its stable step identity. */
export interface WorkflowStepAttempt {
  readonly runId: string
  readonly nodeId: string
  readonly attempt: number
  readonly stepKey: string
  readonly idempotencyKey: string
  readonly feedback?: WorkflowCheckpoint['reworkFeedback']
  readonly branchId?: string | undefined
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
  maxSubworkflowDepth?: number
  childInput?(definition: NativeSubworkflow, value: unknown): string
  execute(node: ExecutableWorkflowNode, input: unknown, signal: AbortSignal, attempt: WorkflowStepAttempt): Promise<unknown>
  onStorageFailure(): void
}

/**
 * Identify native workflows from their disjoint process id format.
 * @param id - process id from either supported engine.
 * @returns true for a native workflow id.
 */
export function isNativeRun(id: string): boolean { return /^ts-[0-9a-f]{64}$/u.test(id) }

/**
 * Compute the instance identity for a tenant and its admitted delivery.
 * @param tenantId - owning deployment.
 * @param requestId - trusted delivery key.
 * @returns the same id used at runtime admission.
 */
export function nativeWorkflowRunId(tenantId: string, requestId: string): string {
  return 'ts-' + digest([tenantId, requestId])
}

function nodeVisit(run: WorkflowCheckpoint, id: string = run.nodeId): number {
  return run.visits && Object.hasOwn(run.visits, id) ? (run.visits[id] ?? 1) : 1
}

function nodeIdentity(run: WorkflowCheckpoint): (string | number)[] {
  const visit = nodeVisit(run)
  if (run.branch) return [run.id, run.nodeId, visit, run.branch.branchId, run.branch.parallelNodeId, run.branch.parallelVisit]
  return visit === 1 ? [run.id, run.nodeId] : [run.id, run.nodeId, visit]
}

/**
 * Derive the exact gate receipt.
 * @param run - current run or branch cursor.
 * @returns stable receipt for this visit or failed attempt.
 */
export function gateId(run: WorkflowCheckpoint): string {
  const identity = run.branch ? [run.id, run.nodeId, nodeVisit(run), run.branch.branchId] : nodeIdentity(run)
  return digest(run.state === 'failed' ? [...identity, run.revision] : identity)
}

function digest(parts: readonly (string | number)[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function attemptOf(run: WorkflowCheckpoint): number {
  const attempts = run.attempts
  return attempts && Object.hasOwn(attempts, run.nodeId) ? (attempts[run.nodeId] ?? 1) : 1
}

/**
 * Check whether a failed step can be retried.
 * @param run - current run or branch cursor.
 * @returns whether to offer its current receipt for retry.
 */
export function canRetryStep(run: WorkflowCheckpoint): boolean {
  if (run.state !== 'failed' || run.childRetryable === false) return false
  const node = currentNode(run)
  return node?.kind === 'action' || node?.kind === 'agent' || node?.kind === 'condition'
    || (node?.kind === 'foreach' && run.foreachState !== undefined)
}

/**
 * Find the current node even when the saved pointer refers to a missing step.
 * @param run - the pinned execution checkpoint.
 * @returns undefined if the pointer does not name a graph node.
 */
export function currentNode(run: WorkflowCheckpoint): WorkflowNode | undefined {
  return run.graph.nodes.find(node => node.id === run.nodeId)
}

function selectBranch(run: WorkflowCheckpoint, id: string): WorkflowCheckpoint | undefined {
  const group = run.parallelState
  const branch = group?.branches.find(item => item.branchId === id)
  if (!group || !branch) return undefined
  const { branchId, lastNodeId, reworkFeedback, ...cursor } = branch
  return { ...run, ...cursor, reworkFeedback: reworkFeedback ?? run.reworkFeedback,
    // Optional fields can be absent on a restored cursor.
    waitingSince: branch.waitingSince, replayOnRestart: branch.replayOnRestart, uncertainStep: branch.uncertainStep,
    childRunId: branch.childRunId, childFailureReceipt: branch.childFailureReceipt,
    childRetryable: branch.childRetryable, foreachState: branch.foreachState,
    branch: { branchId, lastNodeId, joinNodeId: group.joinNodeId, parallelNodeId: group.parallelNodeId, parallelVisit: group.visit } }
}

/**
 * Inspect the independent current cursors of a checkpoint.
 * @param run - root checkpoint of this instance.
 * @returns one linear cursor or the cursors that still have work in the current block.
 */
export function workflowCursors(run: WorkflowCheckpoint): WorkflowCheckpoint[] {
  if (!run.parallelState || isTerminal(run)) return [run]
  const active = run.parallelState.branches.flatMap((branch) => {
    const cursor = selectBranch(run, branch.branchId)
    return cursor && !isTerminal(cursor) ? [cursor] : []
  })
  return !active.length && run.state === 'failed' ? [run] : active
}

function childFailure(run: WorkflowCheckpoint): WorkflowCheckpoint {
  const blocked = workflowCursors(run).filter(cursor => cursor.state === 'failed')
  return blocked.length === 1 ? blocked[0] ?? run : run
}

function branchCheckpoint(run: WorkflowCheckpoint, revision: number): BranchCursor {
  if (!run.branch) throw new Error('WORKFLOW_PARALLEL_STRUCTURE_INVALID')
  return { branchId: run.branch.branchId, lastNodeId: run.branch.lastNodeId, revision, nodeId: run.nodeId, state: run.state,
    error: run.error, waitingSince: run.waitingSince, replayOnRestart: run.replayOnRestart, uncertainStep: run.uncertainStep,
    childRunId: run.childRunId, childFailureReceipt: run.childFailureReceipt, childRetryable: run.childRetryable,
    foreachState: run.foreachState, reworkFeedback: run.reworkFeedback }
}

function mergeRecord<T>(base: Record<string, T> | undefined, before: Record<string, T> | undefined,
  after: Record<string, T> | undefined): Record<string, T> {
  const result = new Map(Object.entries(base ?? {}))
  for (const key of Object.keys(before ?? {})) if (!after || !Object.hasOwn(after, key)) result.delete(key)
  for (const [key, value] of Object.entries(after ?? {})) if (before?.[key] !== value) result.set(key, value)
  return Object.fromEntries(result)
}

function mergeBranch(head: WorkflowCheckpoint, before: WorkflowCheckpoint, next: WorkflowCheckpoint): WorkflowCheckpoint {
  const group = head.parallelState
  const branch = next.branch
  if (!group || !branch) throw new StaleCheckpoint()
  const branches = group.branches.map(row => row.branchId === branch.branchId ? branchCheckpoint(next, before.revision + 1) : row)
  const join = head.graph.nodes.find(node => node.id === group.joinNodeId)
  const pending = branches.find(row => row.state === 'ready' || row.state === 'executing')
  const failed = branches.find(row => row.state === 'failed')
  const waiting = branches.find(row => row.state === 'waiting')
  const state = failed && (join?.kind !== 'join' || join.onBranchError !== 'wait_all' || (!pending && !waiting))
    ? 'failed' : pending?.state ?? waiting?.state ?? 'ready'
  const completed = head.completed.filter(id => !before.completed.includes(id) || next.completed.includes(id))
  for (const id of next.completed) if (!completed.includes(id)) completed.push(id)
  return { ...head, state, completed, error: state === 'failed' ? failed?.error ?? '' : '',
    visits: mergeRecord(head.visits, before.visits, next.visits), reworks: mergeRecord(head.reworks, before.reworks, next.reworks),
    attempts: mergeRecord(head.attempts, before.attempts, next.attempts),
    outputRefs: mergeRecord(head.outputRefs, before.outputRefs, next.outputRefs), parallelState: { ...group, branches } }
}

function checkpointValues(run: WorkflowCheckpoint): WorkflowValues {
  return { inputs: JSON.parse(run.inputJson) as unknown, output(nodeId) {
    const saved = run.results.find(result => result.nodeId === nodeId)
    return saved === undefined ? undefined : JSON.parse(saved.json) as unknown
  } }
}

/**
 * Read the input seen by an open step.
 * @param run - materialized checkpoint owning the step.
 * @param node - executable node or gate.
 * @returns the node's resolved input.
 */
export function nodeInput(run: WorkflowCheckpoint, node: Extract<WorkflowNode, { input: unknown }>): unknown {
  return resolveNodeInput(node, checkpointValues(run))
}

function nextNode(graph: WorkflowGraph, source: string, on: Edge['on']): string {
  const edge = graph.edges.find(edge => edge.source === source && edge.on === on)
  if (!edge) throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
  return edge.target
}

function advance(run: WorkflowCheckpoint, on: Edge['on'] = 'next'): WorkflowCheckpoint {
  const nodeId = nextNode(run.graph, run.nodeId, on)
  if (run.branch && nodeId === run.branch.joinNodeId) return { ...run, nodeId, state: 'completed',
    waitingSince: undefined, error: '', replayOnRestart: undefined, uncertainStep: undefined, childRunId: undefined, foreachState: undefined,
    completed: [...run.completed, run.nodeId], branch: { ...run.branch, lastNodeId: run.nodeId } }
  if (nodeId === run.nodeId || run.completed.includes(nodeId)) throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
  const next = currentNode({ ...run, nodeId })
  if (!next) throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
  const waiting = next.kind === 'human' || next.kind === 'wait'
  return { ...run, state: waiting ? 'waiting' : 'ready', nodeId, error: '', replayOnRestart: undefined, uncertainStep: undefined,
    childRunId: undefined, childFailureReceipt: undefined, childRetryable: undefined,
    waitingSince: waiting ? new Date().toISOString() : undefined, foreachState: undefined,
    completed: [...run.completed, run.nodeId] }
}

function isTerminal(run: WorkflowCheckpoint): boolean { return run.state === 'completed' || run.state === 'canceled' }
class StaleCheckpoint extends Error {}

function failed(run: WorkflowCheckpoint, error: string, uncertainStep = false): WorkflowCheckpoint {
  return { ...run, state: 'failed', error, uncertainStep: uncertainStep || undefined }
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
  private readonly writes = new Map<string, Promise<void>>()
  private readonly outputs: StepOutputs
  private readonly active = new Map<string, { cancel: AbortController; done: Promise<void>; cursor: WorkflowCheckpoint }>()
  private readonly ready = new Set<string>()
  private scheduled = false
  private unavailable = false

  constructor(private readonly domain: Domain<typeof workflowRuntimeDomain>, private readonly options: NativeWorkflowOptions) {
    this.table = domain.table('runs')
    this.outputs = new StepOutputs(domain.table('step_outputs'))
    for (const [, run] of this.table.entries()) if (run.tenantId === options.tenantId) this.enqueue(run)
    this.schedule()
  }

  /** Whether this runtime still accepts work. */
  get healthy(): boolean { return !this.unavailable && !this.lifetime.signal.aborted }

  /**
   * List the deployment's lightweight snapshots.
   * @returns owned checkpoints without loading their separate output rows.
   */
  list(): WorkflowCheckpoint[] {
    return [...this.table.entries()].flatMap(([, run]) => run.tenantId === this.options.tenantId ? [run] : [])
  }

  /**
   * Inspect an owned instance, including a completed one.
   * @param id - instance identity.
   * @returns checkpoint with its current outputs.
   */
  detail(id: string): WorkflowCheckpoint {
    return this.materialize(this.checkpoint(id))
  }

  /**
   * Inspect an owned lightweight checkpoint.
   * @param id - instance identity.
   * @returns durable state and output references.
   */
  checkpoint(id: string): WorkflowCheckpoint {
    const run = this.table.get(id)
    if (!run || run.tenantId !== this.options.tenantId) throw new Error('WORKFLOW_PROCESS_NOT_OWNED')
    return run
  }

  /**
   * Read one node result from an owned run.
   * @param id - instance identity.
   * @param nodeId - requested output producer.
   * @returns the output JSON when the step has completed.
   */
  nodeOutput(id: string, nodeId: string): string | undefined {
    return this.outputs.get(this.checkpoint(id), nodeId)
  }

  /**
   * Read history omitted from the active result list.
   * @param id - owned instance identity.
   * @returns prior visits and single-item results in commit order.
   */
  outputAudit(id: string): Array<Pick<StepOutput, 'nodeId' | 'json' | 'visit' | 'itemIndex' | 'branchId' | 'createdAt'>> {
    const run = this.checkpoint(id)
    const current = new Set(Object.values(run.outputRefs ?? {}))
    return (run.outputHistory ?? []).filter(key => !current.has(key)).map((key) => {
      const { nodeId, json, visit, itemIndex, branchId, createdAt } = this.outputs.read(run, key)
      return { nodeId, json, visit, itemIndex, branchId, createdAt }
    })
  }

  /**
   * Resolve an active or committed wait receipt, including the branch that owned it.
   * @param id - owned run identity.
   * @param receipt - exact signed receipt from the callback URL.
   * @returns wait node and committed delivery when known.
   */
  waitReceipt(id: string, receipt: string): {
    node: Extract<WorkflowNode, { kind: 'wait' }>
    active: boolean
    json: string | undefined
  } | undefined {
    const run = this.checkpoint(id)
    const live = workflowCursors(run).find(cursor => cursor.state === 'waiting' && gateId(cursor) === receipt)
    const node = live && currentNode(live)
    if (node?.kind === 'wait') return { node, active: true, json: undefined }
    for (const candidate of run.graph.nodes) {
      if (candidate.kind !== 'wait' || !candidate.callbackCredentialRef) continue
      if (gateId({ ...run, nodeId: candidate.id, state: 'waiting' }) === receipt) {
        return { node: candidate, active: false, json: this.outputs.get(run, candidate.id) }
      }
    }
    for (const key of run.outputHistory ?? []) {
      const row = this.outputs.read(run, key)
      if (row.itemIndex !== undefined) continue
      const wait = run.graph.nodes.find(candidate => candidate.id === row.nodeId && candidate.kind === 'wait')
      const identity = row.branchId ? [id, row.nodeId, row.visit, row.branchId]
        : row.visit > 1 ? [id, row.nodeId, row.visit] : [id, row.nodeId]
      if (wait?.kind === 'wait' && digest(identity) === receipt) {
        return { node: wait, active: false, json: row.json }
      }
    }
    return undefined
  }

  private materialize(run: WorkflowCheckpoint): WorkflowCheckpoint {
    return run.outputHistory?.length ? { ...run, results: this.outputs.results(run) } : run
  }

  private values(run: WorkflowCheckpoint): WorkflowValues {
    return { inputs: JSON.parse(run.inputJson), feedback: run.reworkFeedback, output: (nodeId) => {
      const json = this.outputs.get(run, nodeId)
      return json === undefined ? undefined : JSON.parse(json)
    } }
  }

  private serialize<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const next = (this.writes.get(id) ?? Promise.resolve()).then(operation)
    const tail = next.then(() => {}, () => {})
    this.writes.set(id, tail)
    return next.finally(() => { if (this.writes.get(id) === tail) this.writes.delete(id) })
  }

  /**
   * Check whether this tenant has already accepted the durable run id.
   * @param id - engine instance id.
   * @returns true for an existing owned checkpoint.
   */
  hasRun(id: string): boolean {
    return this.table.get(id)?.tenantId === this.options.tenantId
  }

  /**
   * Accept one durable delivery. Conflicting reuses of its key fail.
   * @param request - pinned graph and run admission data.
   * @param signal - operator or Host cancellation before admission.
   * @returns the accepted instance checkpoint.
   */
  async start(request: NativeWorkflowStart, signal: AbortSignal): Promise<WorkflowCheckpoint> {
    this.assertAccepting()
    signal.throwIfAborted()
    const id = nativeWorkflowRunId(this.options.tenantId, request.requestId)
    const existing = this.table.get(id) ?? await this.createOnce(id, request)
    if (existing.draftJson !== request.draftJson || existing.inputJson !== request.inputJson
      || existing.ownerSessionId !== request.ownerSessionId || existing.workflowId !== request.workflowId
      || existing.workflowVersion !== request.workflowVersion) throw new Error('WORKFLOW_DELIVERY_CONFLICT')
    return this.materialize(existing)
  }

  private createOnce(id: string, request: NativeWorkflowStart | ChildStart): Promise<WorkflowCheckpoint> {
    const existing = this.starts.get(id)
    if (existing) return existing
    const start = request.graph.nodes.find(node => node.kind === 'start')
    if (!start) throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
    const seed = { id, tenantId: this.options.tenantId, name: request.name, draftJson: request.draftJson,
      inputJson: request.inputJson, ownerSessionId: request.ownerSessionId, workflowId: request.workflowId,
      workflowVersion: request.workflowVersion, graph: request.graph, startedAt: new Date().toISOString(),
      ...('parentRunId' in request ? { parentRunId: request.parentRunId, depth: request.depth } : {}),
      ...(request.subworkflows === undefined ? {} : { subworkflows: request.subworkflows }),
      endedAt: '', revision: 0, state: 'ready' as const, nodeId: start.id, error: '', completed: [], results: [] }
    const next = advance(seed)
    const pending = this.outputs.put(seed, { nodeId: start.id, value: { result: JSON.parse(request.inputJson) } })
      .then(async ({ index, key }) => {
        const run = { ...next, ...index, outputRefs: { [start.id]: key } }
        await this.table.put(id, run)
        this.changed(run)
        return run
      }).finally(() => { this.starts.delete(id) })
    this.starts.set(id, pending)
    return pending
  }

  /**
   * Complete the exact claimed gate under the checkpoint update.
   * @param id - owned instance.
   * @param receipt - current gate identifier.
   * @param kind - admitted human approval or wait receipt.
   * @param approved - approval decision, or true for an arrival.
   * @param event - signed external delivery data for a wait.
   * @param decision - operator's typed review values.
   * @returns committed instance checkpoint.
   */
  async completeGate(id: string, receipt: string, kind: 'human' | 'wait', approved: boolean,
    event?: { deliveryId: string; payload: Record<string, unknown> }, decision?: WorkflowReviewDecision): Promise<WorkflowCheckpoint> {
    this.assertAccepting()
    const updated = await this.serialize(id, async () => {
      const root = this.checkpoint(id)
      const run = workflowCursors(root).find(item => item.state === 'waiting' && gateId(item) === receipt)
      const node = run && currentNode(run)
      if (!run || node?.kind !== kind || !this.ancestors(run)) {
        throw new Error(kind === 'human' ? 'CURRENT_HUMAN_TASK_REQUIRED' : 'CURRENT_WAIT_REQUIRED')
      }
      const review = node.kind === 'human' ? this.reviewValues(node, decision, approved) : undefined
      if (!approved) {
        if (node.kind === 'human' && 'rejectAction' in node && node.rejectAction === 'rework') {
          await this.rework(run, node, review?.comment ?? '')
          return this.materialize(this.checkpoint(id))
        }
        const canceled = { ...root, state: 'canceled' as const, endedAt: new Date().toISOString() }
        const output = review && run.graph.schemaVersion === 3
          ? { nodeId: node.id, visit: nodeVisit(run), value: { approved: false, decision: 'cancel', ...review } } : undefined
        return this.materialize(await this.persist(root, canceled, output && { ...output, branchId: run.branch?.branchId }))
      }
      let updated: WorkflowCheckpoint
      try {
        const confirmation = kind === 'human' ? { approved: true, ...(run.graph.schemaVersion === 3 && review) }
          : { arrived: true, ...(event && { deliveryId: event.deliveryId, event: event.payload }) }
        const value = { result: resolveNodeInput(node, this.values(run)) ?? null, ...confirmation }
        updated = await this.persist(run, advance(run), { nodeId: node.id, visit: nodeVisit(run), value })
      } catch (error) {
        if (this.unavailable || error instanceof StaleCheckpoint) throw error
        updated = await this.persist(run, failed(run, failureCode(error)))
      }
      if (updated.state === 'failed') throw new Error(updated.error)
      return this.materialize(this.checkpoint(updated.id))
    })
    if (updated.state === 'canceled' && updated.parallelState) await this.cancelBranch(id, new Set())
    return updated
  }

  private reviewValues(node: Extract<WorkflowNode, { kind: 'human' }>, raw: WorkflowReviewDecision | undefined, approved: boolean) {
    const { comment: input, fields = {} } = workflowReviewDecisionSchema.parse(raw ?? {})
    const comment = input?.trim() ?? ''
    if (!approved && 'requireCommentOnReject' in node && node.requireCommentOnReject && !comment) {
      throw new Error('WORKFLOW_REVIEW_COMMENT_REQUIRED')
    }
    const configured = 'reviewFields' in node ? node.reviewFields ?? [] : []
    for (const name of Object.keys(fields)) {
      if (!configured.some(field => field.name === name)) throw new Error('WORKFLOW_REVIEW_FIELDS_INVALID')
    }
    for (const field of configured) {
      const value = Object.hasOwn(fields, field.name) ? fields[field.name] : undefined
      if (approved && field.required && (value === undefined || (typeof value === 'string' && !value.trim()))) {
        throw new Error('WORKFLOW_REVIEW_FIELDS_INVALID')
      }
      if (value !== undefined && typeof value !== field.type) throw new Error('WORKFLOW_REVIEW_FIELDS_INVALID')
    }
    return { comment, fields }
  }

  private rework(run: WorkflowCheckpoint, node: Human, comment: string): Promise<WorkflowCheckpoint> {
    const target = node.rejectTargetNodeId
    if (!target || !run.completed.includes(target)) throw new Error('WORKFLOW_REWORK_TARGET_NOT_VISITED')
    const count = ((run.reworks && Object.hasOwn(run.reworks, node.id) ? run.reworks[node.id] : undefined) ?? 0) + 1
    const ended = count > (node.maxReworks ?? 3)
    const output = { nodeId: node.id, visit: nodeVisit(run), value: {
      approved: false, decision: ended ? 'cancel' : 'rework', comment, reworkCount: count,
    }, active: ended }
    if (ended) {
      const root = this.checkpoint(run.id)
      return this.persist(root, { ...root, state: 'canceled', endedAt: new Date().toISOString() }, { ...output, branchId: run.branch?.branchId })
    }
    const invalid = new Set([node.id])
    const pending = [target]
    while (pending.length) {
      const current = pending.pop()
      if (current === undefined || invalid.has(current)) continue
      invalid.add(current)
      for (const edge of run.graph.edges) if (edge.source === current && edge.on !== 'rework') pending.push(edge.target)
    }
    const visits = { ...run.visits }
    for (const id of invalid) if (id === node.id || run.completed.includes(id)) visits[id] = nodeVisit(run, id) + 1
    const reworkFeedback = {
      humanNodeId: node.id, humanNodeName: node.name, targetNodeId: target, comment, count, at: new Date().toISOString(),
    }
    const outputRefs = Object.fromEntries(Object.entries(run.outputRefs ?? {}).filter(([id]) => !invalid.has(id)))
    const attempts = Object.fromEntries(Object.entries(run.attempts ?? {}).filter(([id]) => !invalid.has(id)))
    return this.persist(run, { ...run, nodeId: target, state: 'ready', error: '', visits, attempts, reworkFeedback,
      reworks: { ...run.reworks, [node.id]: count }, waitingSince: undefined, outputRefs,
      completed: run.completed.filter(id => !invalid.has(id)), results: run.results.filter(row => !invalid.has(row.nodeId)) }, output)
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
    const run = this.retryCursor(id, receipt)
    this.assertRetry(run, receipt, confirmUncertain)
    if (run.childRunId && run.error === 'WORKFLOW_SUBWORKFLOW_FAILED') {
      const child = this.linkedChild(run)
      if (!child || child.state !== 'failed') throw new Error('WORKFLOW_RETRY_NOT_CURRENT')
      const failed = childFailure(child)
      if (gateId(failed) !== run.childFailureReceipt) throw new Error('WORKFLOW_RETRY_NOT_CURRENT')
      // Retry the exact failed child step. Earlier work inside that child stays committed.
      await this.retryStep(child.id, gateId(failed), confirmUncertain)
      return this.detail(id)
    }
    return this.serialize(id, async () => {
      const current = this.retryCursor(id, receipt)
      this.assertRetry(current, receipt, confirmUncertain)
      const child = this.linkedChild(current)
      if (child && child.state !== 'canceled') throw new Error('WORKFLOW_RETRY_NOT_CURRENT')
      const updated = await this.persist(current, { ...current, state: 'ready', error: '', uncertainStep: undefined, replayOnRestart: undefined,
        childRunId: undefined, childFailureReceipt: undefined, childRetryable: undefined,
        attempts: { ...current.attempts, [current.nodeId]: attemptOf(current) + 1 },
        foreachState: current.foreachState && { ...current.foreachState, itemAttempts: current.foreachState.itemAttempts + 1 } })
      return this.materialize(this.checkpoint(updated.id))
    })
  }

  private retryCursor(id: string, receipt: string): WorkflowCheckpoint {
    const current = workflowCursors(this.checkpoint(id)).find(cursor => cursor.state === 'failed' && gateId(cursor) === receipt)
    if (!current) throw new Error('WORKFLOW_RETRY_NOT_CURRENT')
    return current
  }

  private assertRetry(run: WorkflowCheckpoint, receipt: string, confirmUncertain: boolean): void {
    if (!canRetryStep(run) || gateId(run) !== receipt || !this.ancestors(run)) throw new Error('WORKFLOW_RETRY_NOT_CURRENT')
    if (run.uncertainStep && !confirmUncertain) throw new Error('WORKFLOW_UNCERTAIN_CONFIRMATION_REQUIRED')
  }

  /**
   * Cancel a durable run and drain in-flight work before cascading to its child.
   * @param id - owned workflow instance.
   * @returns the canceled checkpoint.
   */
  async cancel(id: string): Promise<WorkflowCheckpoint> {
    this.assertAccepting()
    return this.materialize(await this.cancelBranch(id, new Set()))
  }

  private async cancelBranch(id: string, visited: Set<string>): Promise<WorkflowCheckpoint> {
    const updated = await this.serialize(id, async () => {
      const current = this.checkpoint(id)
      if (visited.has(id) || current.state === 'completed') return undefined
      visited.add(id)
      return current.state === 'canceled' ? current
        : this.persist(current, { ...current, state: 'canceled', endedAt: new Date().toISOString() })
    })
    if (!updated) return this.checkpoint(id)
    for (const key of this.ready) if (key === id || key.startsWith(id + '#')) this.ready.delete(key)
    const active = [...this.active.values()].filter(work => work.cursor.id === id)
    for (const work of active) work.cancel.abort()
    await Promise.allSettled(active.map(work => work.done))
    for (const child of this.childIds(updated)) if (this.hasRun(child)) await this.cancelBranch(child, visited)
    this.changed(updated)
    return updated
  }

  /** Stop accepting and resume any unfinished replayable checkpoints on the next open. */
  async close(): Promise<void> {
    this.lifetime.abort()
    await Promise.allSettled([...this.starts.values(), ...[...this.active.values()].map(work => work.done)])
    await Promise.allSettled(this.writes.values())
    await this.domain.close()
  }

  private assertAccepting(): void {
    if (!this.healthy) throw new Error('WORKFLOW_RUNTIME_UNAVAILABLE')
  }

  private linkedChild(run: WorkflowCheckpoint): WorkflowCheckpoint | undefined {
    if (!run.childRunId) return undefined
    const child = this.table.get(run.childRunId)
    return child && child.parentRunId === run.id && child.tenantId === run.tenantId && child.ownerSessionId === run.ownerSessionId
      ? child : undefined
  }

  private childIds(run: WorkflowCheckpoint): string[] {
    return [...new Set([...(run.childRunId ? [run.childRunId] : []),
      ...(run.parallelState?.branches.flatMap(branch => branch.childRunId ? [branch.childRunId] : []) ?? [])])]
  }

  private suspended(run: WorkflowCheckpoint): boolean {
    let item: WorkflowCheckpoint | undefined = run
    const seen = new Set<string>()
    while (item && !seen.has(item.id)) {
      seen.add(item.id)
      const group = item.parallelState
      const join = group && item.graph.nodes.find(node => node.id === group.joinNodeId)
      if (group && item.branch && join?.kind === 'join' && join.onBranchError !== 'wait_all'
        && item.state !== 'failed' && group.branches.some(row => row.state === 'failed')) return true
      const parentId: string | undefined = item.parentRunId
      if (!parentId) break
      const parent = this.table.get(parentId)
      if (!parent || isTerminal(parent)) break
      item = workflowCursors(parent).find(cursor => cursor.childRunId === item?.id)
    }
    return false
  }

  private ancestors(run: WorkflowCheckpoint): WorkflowCheckpoint | undefined {
    let cursor = run
    const seen = new Set([run.id])
    while (cursor.parentRunId) {
      if (seen.has(cursor.parentRunId)) return undefined
      const parent = this.table.get(cursor.parentRunId)
      if (!parent || isTerminal(parent) || !this.childIds(parent).includes(cursor.id) || parent.tenantId !== run.tenantId
        || parent.ownerSessionId !== run.ownerSessionId || (parent.depth ?? 0) + 1 !== cursor.depth) return undefined
      seen.add(parent.id)
      cursor = parent
    }
    return cursor
  }

  private needsStep(run: WorkflowCheckpoint): boolean {
    if (isTerminal(run) || this.suspended(run)) return false
    if (run.parallelState && !run.branch) return run.state !== 'failed' && run.parallelState.branches.every(row => row.state === 'completed')
    if (run.state === 'ready' || run.state === 'executing') return true
    if (run.parentRunId && !this.ancestors(run)) return true
    if (!run.childRunId) return false
    const child = this.linkedChild(run)
    if (!child) return run.state === 'waiting'
    if (child.state === 'completed') return run.state === 'waiting' || run.error === 'WORKFLOW_SUBWORKFLOW_FAILED'
    if (child.state === 'failed' || child.state === 'canceled') {
      return run.state === 'waiting'
        || (run.childFailureReceipt !== undefined && run.childFailureReceipt !== gateId(childFailure(child)))
    }
    return run.state === 'failed' && (run.error === 'WORKFLOW_SUBWORKFLOW_FAILED' || run.error === 'WORKFLOW_SUBWORKFLOW_CANCELED')
  }

  private enqueue(run: WorkflowCheckpoint): void {
    for (const cursor of workflowCursors(run)) {
      if (this.needsStep(cursor)) this.ready.add(cursor.branch ? cursor.id + '#' + cursor.branch.branchId : cursor.id)
    }
    if (run.parallelState && !run.branch && this.needsStep(run)) this.ready.add(run.id)
    this.schedule()
  }

  private changed(run: WorkflowCheckpoint): void {
    this.enqueue(run)
    if (run.parentRunId) {
      const parent = this.table.get(run.parentRunId)
      if (parent && this.childIds(parent).includes(run.id)) this.enqueue(parent)
    }
    if (run.state === 'failed' && run.parallelState) {
      for (const work of this.active.values()) {
        const current = this.table.get(work.cursor.id)
        const cursor = current && work.cursor.branch ? selectBranch(current, work.cursor.branch.branchId) : current
        if (cursor && this.suspended(cursor)) work.cancel.abort()
      }
    }
    if (isTerminal(run) || run.parallelState) {
      const visited = new Set([run.id])
      const children = this.childIds(run)
      for (const id of children) {
        if (visited.has(id)) continue
        visited.add(id)
        const child = this.table.get(id)
        if (!child || child.tenantId !== run.tenantId) continue
        this.enqueue(child)
        children.push(...this.childIds(child))
      }
    }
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
          const [runId, branchId] = id.split('#', 2)
          const saved = runId && this.table.get(runId)
          run = saved ? branchId ? selectBranch(saved, branchId) : saved : undefined
          if (!run || !this.needsStep(run)) continue
        } catch {
          this.failStorage()
          return
        }
        const cancel = new AbortController()
        const signal = AbortSignal.any([this.lifetime.signal, cancel.signal])
        const done = this.step(run, signal).finally(() => {
          this.active.delete(id)
          this.schedule()
        })
        this.active.set(id, { cancel, done, cursor: run })
      }
    })
  }

  private failStorage(): void {
    if (this.unavailable) return
    this.unavailable = true
    for (const work of this.active.values()) work.cancel.abort()
    this.options.onStorageFailure()
  }

  private async persist(run: WorkflowCheckpoint, next: WorkflowCheckpoint, output?: OutputWrite): Promise<WorkflowCheckpoint> {
    const head = this.checkpoint(run.id)
    const branch = run.branch
    const current = branch ? selectBranch(head, branch.branchId) : head
    if (!current || current.revision !== run.revision
      || (branch && (current.branch?.parallelNodeId !== branch.parallelNodeId || current.branch.parallelVisit !== branch.parallelVisit))
      || (branch && isTerminal(head))) throw new StaleCheckpoint()
    try {
      const write = output && { ...output, branchId: output.branchId ?? branch?.branchId }
      const saved = write && await this.outputs.put(head, write)
      const ref = saved && write && write.active !== false && write.itemIndex === undefined
        ? { ...next.outputRefs, [write.nodeId]: saved.key } : next.outputRefs
      const proposed = { ...next, outputRefs: ref }
      const updated = await this.table.update(run.id, (latest) => {
        if (latest.revision !== head.revision) throw new StaleCheckpoint()
        const row = branch ? mergeBranch(latest, run, proposed) : proposed
        return { ...row, ...saved?.index, revision: latest.revision + 1 }
      })
      this.changed(updated)
      return branch ? selectBranch(updated, branch.branchId) ?? updated : updated
    } catch (error) {
      if (!(error instanceof StepOutputError) && !(error instanceof StaleCheckpoint)
        && !(error instanceof DomainError && error.code === 'missing-key')) this.failStorage()
      throw error
    }
  }

  private commit(run: WorkflowCheckpoint, next: WorkflowCheckpoint, output?: OutputWrite): Promise<WorkflowCheckpoint | undefined> {
    return this.serialize(run.id, async () => {
      try { return await this.persist(run, next, output) }
      catch (error) {
        if (error instanceof StaleCheckpoint || this.unavailable || (error instanceof DomainError && error.code === 'missing-key')) return undefined
        throw error
      }
    })
  }

  private assertWriteReviewed(run: WorkflowCheckpoint): void {
    if (run.graph.requireHumanBeforeWrite === false && this.options.requireHumanBeforeWrite === false) return
    const ancestors = new Set<string>()
    const pending = [run.nodeId]
    while (pending.length) {
      const id = pending.pop()
      if (id === undefined || ancestors.has(id)) continue
      ancestors.add(id)
      for (const edge of run.graph.edges) if (edge.target === id && edge.on !== 'rework') pending.push(edge.source)
    }
    const approved = run.graph.nodes.some((node) => {
      if (node.kind !== 'human' || !ancestors.has(node.id) || !run.completed.includes(node.id)) return false
      const json = this.outputs.get(run, node.id)
      return json !== undefined && (JSON.parse(json) as { approved?: boolean } | null)?.approved === true
    })
    if (!approved) throw new Error('WORKFLOW_WRITE_APPROVAL_REQUIRED')
  }

  private async enterChild(run: WorkflowCheckpoint, node: Extract<WorkflowNode, { kind: 'action' }>,
    root: WorkflowCheckpoint, iteration?: { state: ForeachState; input: unknown }): Promise<void> {
    const definitions = root.subworkflows
    const definition = definitions && Object.hasOwn(definitions, node.action) ? definitions[node.action] : undefined
    if (!definition || !this.options.childInput) throw new Error('WORKFLOW_SUBWORKFLOW_UNAVAILABLE')
    if (node.sideEffect !== definition.sideEffect) throw new Error('WORKFLOW_ACTION_POLICY_CHANGED')
    if (definition.sideEffect === 'write') this.assertWriteReviewed(run)
    const depth = (run.depth ?? 0) + 1
    if (depth > (this.options.maxSubworkflowDepth ?? 3)) throw new Error('WORKFLOW_SUBWORKFLOW_DEPTH')
    if (!run.childRunId) {
      const id = 'ts-' + digest(iteration ? [...this.itemIdentity(run, iteration.state), iteration.state.itemAttempts]
        : [...nodeIdentity(run), attemptOf(run)])
      // Persist the intent before creating the child. Restart repeats admission with the same id.
      await this.commit(run, { ...run, state: 'waiting', childRunId: id, waitingSince: new Date().toISOString() })
      return
    }
    const child = this.linkedChild(run)
    if (!child) {
      if (this.table.get(run.childRunId)) throw new Error('WORKFLOW_SUBWORKFLOW_LINK_INVALID')
      const input = iteration ? iteration.input : resolveNodeInput(node, this.values(run))
      const inputJson = this.options.childInput(definition, input)
      await this.createOnce(run.childRunId, { ...definition, inputJson, parentRunId: run.id, depth,
        ownerSessionId: run.ownerSessionId, requestId: run.childRunId })
      return
    }
    if (child.state === 'completed') {
      const results = this.outputs.results(child)
      const explicit = results.findLast(({ nodeId }) => child.graph.nodes.some(item => item.id === nodeId
        && item.kind === 'end' && item.outputMappingJson !== undefined))
      const business = results.findLast(({ nodeId }) => child.graph.nodes.some(item => item.id === nodeId
        && (item.kind === 'agent' || item.kind === 'action' || item.kind === 'foreach' || item.kind === 'join')))
      const result = explicit ?? business ?? results.at(-1)
      const value: unknown = result ? JSON.parse(result.json) : { result: null }
      if (iteration) await this.finishItem(run, iteration.state, value)
      else await this.commit(run, advance(run), { nodeId: node.id, visit: nodeVisit(run), value })
      return
    }
    if (child.state === 'failed' || child.state === 'canceled') {
      const failure = childFailure(child)
      const interrupted = workflowCursors(child).some(cursor => cursor.uncertainStep)
        || (child.state === 'canceled' && definition.sideEffect === 'write')
      const error = child.state === 'failed' ? 'WORKFLOW_SUBWORKFLOW_FAILED' : 'WORKFLOW_SUBWORKFLOW_CANCELED'
      const loop = currentNode(run)
      if (iteration && loop?.kind === 'foreach' && loop.onItemError === 'skip' && !interrupted && definition.sideEffect === 'read') {
        await this.cancelBranch(child.id, new Set())
        await this.finishItem(run, iteration.state, undefined, error)
        return
      }
      await this.commit(run, { ...failed(run, error, interrupted), childFailureReceipt: gateId(failure),
        childRetryable: child.state === 'canceled' || canRetryStep(failure) })
      return
    }
    if (run.state === 'failed') {
      await this.commit(run, { ...run, state: 'waiting', error: '', uncertainStep: undefined, childFailureReceipt: undefined, childRetryable: undefined })
    }
  }

  private async finishItem(run: WorkflowCheckpoint, state: ForeachState, value: unknown, error?: string): Promise<void> {
    const key = error ? null : stepOutputKey(run.id, state.nodeId, state.visit, state.index)
    await this.commit(run, { ...run, state: 'ready', error: '', replayOnRestart: undefined, uncertainStep: undefined,
      childRunId: undefined, childFailureReceipt: undefined, childRetryable: undefined, waitingSince: undefined,
      foreachState: { ...state, index: state.index + 1, itemAttempts: 1, itemOutputKeys: [...state.itemOutputKeys, key],
        failures: error ? [...state.failures, { index: state.index, error }] : state.failures } },
    error ? undefined : { nodeId: state.nodeId, visit: state.visit, itemIndex: state.index, value })
  }

  private async stepEach(run: WorkflowCheckpoint, node: ForeachNode, root: WorkflowCheckpoint, signal: AbortSignal): Promise<void> {
    const values = this.values(run)
    const items = foreachItems(node, values)
    const state = run.foreachState
    if (!state) {
      await this.commit(run, { ...run, state: 'ready', foreachState: { nodeId: node.id, visit: nodeVisit(run),
        total: items.length, index: 0, itemAttempts: 1, failures: [], itemOutputKeys: [] } })
      return
    }
    if (state.total !== items.length || state.visit !== nodeVisit(run) || state.nodeId !== node.id) throw new Error('WORKFLOW_FOREACH_STATE_INVALID')
    if (state.index === state.total) {
      const result = state.itemOutputKeys.map((key): unknown => key === null ? null : JSON.parse(this.outputs.read(run, key).json))
      await this.commit(run, advance(run), { nodeId: node.id, visit: state.visit, value: {
        result, failures: state.failures, total: state.total, succeeded: state.total - state.failures.length, failed: state.failures.length,
      } })
      return
    }
    const body = foreachBody(node)
    const child = body.kind === 'action' && body.action.startsWith(subworkflowActionPrefix)
    const live = body.kind === 'action' && !child ? this.options.actionSideEffect?.(body.action) : undefined
    const write = body.kind === 'action' && (body.sideEffect === 'write' || live === 'write')
    const replay = body.kind === 'action' && !child && !write && this.options.canReplayAction?.(body.action) === true
    if (run.state === 'executing' && (!replay || run.replayOnRestart === false)) {
      await this.commit(run, failed(run, 'WORKFLOW_STEP_INTERRUPTED', write))
      return
    }
    if (body.kind === 'action' && live !== undefined && (body.sideEffect !== undefined || live === 'write') && live !== body.sideEffect) {
      throw new Error('WORKFLOW_ACTION_POLICY_CHANGED')
    }
    let input: unknown
    try { input = foreachInput(node, values, items[state.index], state.index) }
    catch (error) {
      if (node.onItemError !== 'skip' || write || run.state === 'executing') throw error
      await this.finishItem(run, state, undefined, failureCode(error))
      return
    }
    if (body.kind === 'action' && child) {
      await this.enterChild(run, body, root, { state, input })
      return
    }
    if (write) this.assertWriteReviewed(run)
    const claimed = await this.commit(run, { ...run, state: 'executing', replayOnRestart: replay })
    if (!claimed || signal.aborted) return
    if (!this.ancestors(claimed)) {
      await this.commit(claimed, { ...claimed, state: 'canceled', endedAt: new Date().toISOString() })
      return
    }
    const timeout = AbortSignal.timeout(this.options.stepTimeoutMs)
    const bounded = AbortSignal.any([signal, timeout])
    const identity = this.itemIdentity(run, state)
    try {
      bounded.throwIfAborted()
      const value = await this.options.execute(body, input, bounded, { runId: run.id, nodeId: node.id,
        attempt: state.itemAttempts, stepKey: digest(identity), idempotencyKey: digest([...identity, state.itemAttempts]),
        feedback: run.reworkFeedback, branchId: run.branch?.branchId })
      bounded.throwIfAborted()
      await this.finishItem(claimed, state, value)
    } catch (error) {
      if (signal.aborted) return
      const code = timeout.aborted ? 'WORKFLOW_STEP_TIMED_OUT' : failureCode(error)
      if (node.onItemError === 'skip' && !write) await this.finishItem(claimed, state, undefined, code)
      else await this.commit(claimed, failed(claimed, code, write))
    }
  }

  private itemIdentity(run: WorkflowCheckpoint, state: ForeachState): (string | number)[] {
    return [run.id, state.nodeId, state.visit, ...(run.branch ? [run.branch.branchId, run.branch.parallelVisit] : []), state.index]
  }

  private async parallel(run: WorkflowCheckpoint, node: Extract<WorkflowNodeV3, { kind: 'parallel' }>): Promise<void> {
    if (run.branch) throw new Error('WORKFLOW_PARALLEL_STRUCTURE_INVALID')
    const group = run.parallelState
    if (!group) {
      const branches: BranchCursor[] = node.branches.map(({ id }) => {
        const nodeId = nextNode(run.graph, node.id, `branch:${id}`)
        return { branchId: id, nodeId, revision: 0, error: '', state: nodeId === node.joinNodeId ? 'completed' : 'ready' }
      })
      await this.commit(run, { ...run, completed: [...run.completed, node.id],
        parallelState: { parallelNodeId: node.id, joinNodeId: node.joinNodeId, visit: nodeVisit(run), branches } })
      return
    }
    if (!group.branches.every(row => row.state === 'completed')) return
    const result = Object.fromEntries(group.branches.map((row) => {
      const json = row.lastNodeId ? this.outputs.get(run, row.lastNodeId) : undefined
      const value: unknown = json === undefined ? null : JSON.parse(json)
      return [row.branchId, value]
    }))
    const latestFeedback = group.branches.map(branch => branch.reworkFeedback)
      .filter(feedback => feedback !== undefined).sort((left, right) => right.at.localeCompare(left.at))[0]
    const joined = { ...run, nodeId: group.joinNodeId, parallelState: undefined, reworkFeedback: latestFeedback ?? run.reworkFeedback }
    await this.commit(run, advance(joined), { nodeId: group.joinNodeId, visit: nodeVisit(run, group.joinNodeId), value: { result } })
  }

  private async step(run: WorkflowCheckpoint, signal: AbortSignal): Promise<void> {
    let checkpoint = run
    let timeout: AbortSignal | undefined
    let writeDispatched = false
    try {
      signal.throwIfAborted()
      const root = this.ancestors(run)
      if (!root) {
        await this.commit(run, { ...run, state: 'canceled', endedAt: new Date().toISOString() })
        return
      }
      const node = currentNode(run)
      if (!node || node.kind === 'start' || (node.kind !== 'parallel' && run.completed.includes(run.nodeId))) {
        throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
      }
      if (node.kind === 'parallel') { await this.parallel(run, node); return }
      if (node.kind === 'foreach') { await this.stepEach(run, node, root, signal); return }
      if (node.kind === 'join') throw new Error('WORKFLOW_ACTIVITY_UNKNOWN')
      if (node.kind === 'action' && node.action.startsWith(subworkflowActionPrefix)) {
        await this.enterChild(run, node, root)
        return
      }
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
        const output = node.outputMappingJson === undefined ? undefined
          :  { nodeId: node.id, visit: nodeVisit(run), value: { result: evaluateMapping(node.outputMappingJson, this.values(run), ['feedback']) } }
        await this.commit(run, { ...run, state: 'completed', endedAt: new Date().toISOString(),
          completed: [...run.completed, node.id] }, output)
        return
      }

      if (node.kind === 'action') {
        if ((liveEffect === 'write' && node.sideEffect !== 'write')
          || (liveEffect !== undefined && node.sideEffect !== undefined && liveEffect !== node.sideEffect)) {
          throw new Error('WORKFLOW_ACTION_POLICY_CHANGED')
        }
        if (write) this.assertWriteReviewed(run)
      }
      const attempt = attemptOf(run)
      const claimed = await this.commit(run, { ...run, state: 'executing', replayOnRestart: replay,
        attempts: { ...run.attempts, [run.nodeId]: attempt } })
      if (!claimed) return
      checkpoint = claimed
      signal.throwIfAborted()
      if (!this.ancestors(claimed)) {
        await this.commit(claimed, { ...claimed, state: 'canceled', endedAt: new Date().toISOString() })
        return
      }
      timeout = AbortSignal.timeout(this.options.stepTimeoutMs)
      const bounded = AbortSignal.any([signal, timeout])
      const input = resolveNodeInput(node, this.values(claimed))
      if (input === undefined && (node.kind !== 'condition' || (run.graph.schemaVersion === 2 && node.operator !== 'exists'))) {
        throw new Error('WORKFLOW_INPUT_NOT_AVAILABLE')
      }
      let next: WorkflowCheckpoint
      let value: unknown
      if (node.kind === 'condition') {
        if (run.graph.schemaVersion === 2 && (node.operator === 'eq' || node.operator === 'neq' || node.operator === 'exists')) {
          if (node.expected === undefined || Array.isArray(node.expected)) throw new Error('WORKFLOW_CONDITION_INVALID')
          const matches = matchesWorkflowCondition({ ...node, operator: node.operator, expected: node.expected }, input)
          value = { result: matches }
          next = advance(claimed, matches ? 'true' : 'false')
        } else {
          const selected = evaluateCondition(node, this.values(claimed))
          value = selected.output
          next = advance(claimed, selected.edge)
        }
      } else {
        writeDispatched = write
        const identity = nodeIdentity(run)
        const execution = { runId: run.id, nodeId: node.id, attempt, stepKey: digest(identity),
          idempotencyKey: digest([...identity, attempt]), feedback: run.reworkFeedback, branchId: run.branch?.branchId }
        value = await this.options.execute(node, input, bounded, execution)
        bounded.throwIfAborted()
        next = advance(claimed)
      }
      signal.throwIfAborted()
      await this.commit(claimed, next, { nodeId: node.id, visit: nodeVisit(run), value })
    } catch (error) {
      if (signal.aborted) return
      await this.commit(checkpoint, failed(checkpoint, timeout?.aborted ? 'WORKFLOW_STEP_TIMED_OUT' : failureCode(error), writeDispatched))
    }
  }
}
