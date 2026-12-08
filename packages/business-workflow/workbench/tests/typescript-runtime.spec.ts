/** Runs the shipped v1 drafts against the native Host provider and a real SQLite file. */
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SqliteWorkflowRuntime, workflowRuntimeDomain } from '@deepseek-ai/dsh-business-workflow-runtime-sqlite'
import type { NativeWorkflowOptions, WorkflowCheckpoint } from '@deepseek-ai/dsh-business-workflow-runtime-sqlite'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type CliAccounts from '@deepseek-ai/dsh-cli-account'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import type { ToolCallId, UserMessage } from '@deepseek-ai/dsh-llm'
import { executeOne } from './execute.ts'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import Storage, { StorageError } from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageSqlite from '@deepseek-ai/dsh-storage-sqlite'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { expect, it, vi } from 'vitest'
import BusinessWorkflows, { type Config } from '../src/index.ts'
import { createEngineCheckDraft } from '../src/shared/engine-check.ts'
import { createTemplate, parseDraft, serializeDraft } from '../src/shared/draft.ts'
import { compileTypescript } from '../src/host/typescript-graph.ts'
import type { WorkflowActionDefinition } from '../src/host/action-registry.ts'
import { FlowableClient, string } from '../src/host/flowable.ts'
import type { ConfigureWorkflowSubPluginRequest, ProcessId } from '../src/shared/runtime.ts'

const flowableUrl = process.env.DSH_FLOWABLE_TEST_URL
const flowablePassword = process.env.DSH_FLOWABLE_TEST_PASSWORD
const integrationDraft = serializeDraft(createEngineCheckDraft(key => key))
const integrationGraph = compileTypescript(parseDraft(integrationDraft))
const timestamp = (seconds: number) => new Date(Date.UTC(2026, 0, 2, 0, 0, seconds)).toISOString()

function checkpoint(index: number, patch: Partial<WorkflowCheckpoint> = {}): WorkflowCheckpoint {
  return { id: 'ts-' + index.toString(16).padStart(64, '0'), tenantId: 'test', name: 'Integration check',
    draftJson: integrationDraft, graph: integrationGraph, inputJson: '{"approved":true}',
    ownerSessionId: '', workflowId: '', workflowVersion: 0,
    startedAt: timestamp(0), endedAt: '', revision: 0, state: 'ready', nodeId: 'engine-check-1', error: '',
    completed: ['engine-check-0'], results: [{ nodeId: 'engine-check-0', json: '{"result":{"approved":true}}' }],
    ...patch }
}

async function seedRuns(ctx: Context, rows: readonly WorkflowCheckpoint[]): Promise<void> {
  const domain = await ctx.storageDomain.open(workflowRuntimeDomain)
  try {
    for (const run of rows) await domain.table('runs').put(run.id, run)
  } finally { await domain.close() }
}

async function useSqlite(ctx: Context, path: string): Promise<void> {
  await ctx.plugin(Storage).await()
  await ctx.plugin(StorageSqlite, { path }).await()
  await ctx.plugin(StorageDomain, { backend: 'sqlite' }).await()
}

async function openHost(path: string, engineConfig: Partial<Config> = {}, fixture?: {
  seed?: readonly WorkflowCheckpoint[]
  owner?: SessionId
}) {
  const ctx = new Context()
  try {
    for (const name of ['typert', 'agentDefaultModel'] as const) ctx.provide(name, {} as never)
    ctx.provide('sessions', { flush: () => Promise.resolve() } as never)
    const owner = fixture?.owner
    const notices = vi.fn<(message: UserMessage) => void>()
    const agent = owner ? { id: owner, session: { id: owner, header: { id: owner } },
      status: 'idle', ctx, inbox: { nextStep: [], nextTurn: [] }, steer: notices } as unknown as Agent : undefined
    ctx.provide('agents', { list: () => [], get: (id: SessionId) => id === owner ? agent : undefined,
      currentInitiator: () => undefined } as never)
    ctx.provide('credentials', { resolve: () => Promise.resolve({ value: flowablePassword ?? 'fixture', source: 'env' }) } as never)
    await useSqlite(ctx, path)
    if (fixture?.seed) await seedRuns(ctx, fixture.seed)
    await ctx.plugin(SessionProjectionRegistry).await()
    await ctx.plugin(SystemPrompt).await()
    await ctx.plugin(ToolRuntime).await()
    await ctx.plugin(NativeRegistry).await()
    await ctx.plugin(BusinessWorkflows, { engine: 'typescript', tenantId: 'test', requestTimeoutMs: 1000,
      pollIntervalMs: 100, analysisTimeoutMs: 10000, lockDurationMs: 30000, maxTemplates: 8, ...engineConfig }).await()
    return { ctx, service: ctx.businessWorkflows, agent, notices, close: () => ctx.fiber.dispose() }
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

async function gate(service: BusinessWorkflows, id: ProcessId, kind: 'human' | 'wait') {
  await expect.poll(async () => (await service.detail(id)).items[0]?.kind).toBe(kind)
  const item = (await service.detail(id)).items[0]
  if (!item) throw new Error('Current gate missing')
  return item
}

it('接入验证 starts with no Flowable and preserves both gates across Host restarts', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-native-engine-'))
  let host: Awaited<ReturnType<typeof openHost>> | undefined
  onTestFinished(async () => {
    await host?.close()
    await rm(dir, { recursive: true, force: true })
  })
  const path = join(dir, 'runtime.sqlite')
  host = await openHost(path)
  expect(await host.service.health()).toMatchObject({ engine: 'typescript', connected: true })
  const request = { requestId: randomUUID(), draftJson: integrationDraft, inputJson: '{"approved":true}' }
  const [started, duplicate] = await Promise.all([host.service.start(request), host.service.start(request)])
  expect(started.id).toMatch(/^ts-/u)
  expect(started.id).toBe(duplicate.id)
  await expect(host.service.start({ ...request, inputJson: '{"approved":false}' })).rejects.toThrow('WORKFLOW_DELIVERY_CONFLICT')
  const human = await gate(host.service, started.id, 'human')
  expect(human.nodeId).toBe('engine-check-2')
  expect((await host.service.detail(started.id)).results).toContainEqual({ nodeId: 'engine-check-1', json: '{"result":{"approved":true}}' })

  await host.close()
  host = await openHost(path)
  expect((await gate(host.service, started.id, 'human')).id).toBe(human.id)
  const review = await Promise.allSettled([
    host.service.review(started.id, human.id, true),
    host.service.review(started.id, human.id, true),
  ])
  expect(review.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(review).toContainEqual({ status: 'rejected', reason: new Error('CURRENT_HUMAN_TASK_REQUIRED') })
  const wait = await gate(host.service, started.id, 'wait')
  expect(wait.nodeId).toBe('engine-check-3')
  await host.close()

  host = await openHost(path)
  expect((await gate(host.service, started.id, 'wait')).id).toBe(wait.id)
  await host.service.arrive(started.id, wait.id)
  await expect.poll(async () => (await host.service.detail(started.id)).status).toBe('completed')
  const completed = await host.service.detail(started.id)
  expect(completed.completed).toEqual([
    'engine-check-0', 'engine-check-1', 'engine-check-2', 'engine-check-3', 'engine-check-4', 'engine-check-5',
  ])
  await expect(host.service.arrive(started.id, wait.id)).rejects.toThrow('CURRENT_WAIT_REQUIRED')
})

it('advances four instances while a fifth analysis is blocked and holds the interrupted analysis on restart', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-native-concurrency-'))
  let ctx: Context | undefined
  let runtime: SqliteWorkflowRuntime | undefined
  onTestFinished(async () => {
    await runtime?.close()
    await ctx?.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  })

  const slow = 'slow'
  const values = [slow, 'second', 'third', 'fourth', 'fifth']
  const releases = new Map(values.map(value => [value, Promise.withResolvers<undefined>()]))
  const draft = createTemplate('concurrency', 'Concurrent analysis', '', [
    { kind: 'start', name: 'Start' }, { kind: 'agent', name: 'Analyze', instruction: 'Summarize input' },
    { kind: 'human', name: 'Review', role: 'Local operator' }, { kind: 'end', name: 'Done' },
  ])
  Object.assign(draft.nodes[1]!, { source: '', field: 'case' })
  const compiled = compileTypescript(draft)
  const execute = vi.fn<NativeWorkflowOptions['execute']>(async (node, input, signal) => {
    expect(node.kind).toBe('agent')
    const release = typeof input === 'string' ? releases.get(input) : undefined
    if (release) {
      signal.throwIfAborted()
      const aborted = Promise.withResolvers<undefined>()
      const abort = () => { aborted.reject(signal.reason) }
      signal.addEventListener('abort', abort, { once: true })
      try { await Promise.race([release.promise, aborted.promise]) }
      finally { signal.removeEventListener('abort', abort) }
    }
    return { result: input }
  })
  const storageError = vi.fn()
  const open = async () => {
    ctx = new Context()
    await useSqlite(ctx, join(dir, 'runtime.sqlite'))
    return new SqliteWorkflowRuntime(await ctx.storageDomain.open(workflowRuntimeDomain), {
      tenantId: 'concurrent', maxConcurrentSteps: 5, stepTimeoutMs: 15000, execute, onStorageFailure: storageError,
    })
  }

  const first = runtime = await open()
  const [held, ...others] = await Promise.all(values.map(value => first.start({
    graph: compiled, requestId: randomUUID(), name: draft.name, draftJson: serializeDraft(draft),
    inputJson: JSON.stringify({ case: value }), ownerSessionId: '', workflowId: '', workflowVersion: 0,
  }, new AbortController().signal)))
  if (!held) throw new Error('Missing slow instance')
  await expect.poll(() => execute.mock.calls.length).toBe(values.length)
  expect(first.list().map(run => run.state)).toEqual(Array(5).fill('executing'))
  for (const value of values.slice(1)) releases.get(value)?.resolve(undefined)
  await expect.poll(() => others.map(run => first.detail(run.id).state)).toEqual(Array(4).fill('waiting'))
  expect(first.detail(held.id).state).toBe('executing')

  await first.close()
  runtime = undefined
  await ctx?.fiber.dispose()
  const reopened = runtime = await open()
  await expect.poll(() => reopened.detail(held.id)).toMatchObject({ state: 'failed', error: 'WORKFLOW_STEP_INTERRUPTED' })
  expect(reopened.detail(held.id).results.map(result => result.nodeId)).toEqual(['concurrency-0'])
  expect(execute.mock.calls.map(([, input]) => input).sort()).toEqual([...values].sort())
  expect(storageError).not.toHaveBeenCalled()
})

it.skipIf(!flowableUrl || !flowablePassword)('keeps old Flowable runs and publications live when TypeScript is enabled', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-native-switch-'))
  const path = join(dir, 'runtime.sqlite')
  const tenantId = `dh-switch-${randomUUID().slice(0, 12)}`
  const legacy = { baseUrl: flowableUrl ?? '', username: 'dh-workflow', requestTimeoutMs: 5000 }
  const credentials = () => Promise.resolve(flowablePassword ?? '')
  const config = { ...legacy, tenantId, passwordEnv: 'FLOWABLE_TEST' }
  let host: Awaited<ReturnType<typeof openHost>> | undefined
  onTestFinished(async () => {
    try {
      await host?.close()
      const api = new FlowableClient(legacy, credentials, new AbortController().signal)
      for (const deployment of await api.list(`service/repository/deployments?tenantId=${tenantId}&size=100`)) {
        await api.request(`service/repository/deployments/${string(deployment.id)}?cascade=true`, 'DELETE')
      }
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
  host = await openHost(path, { ...config, engine: 'flowable' })
  const draft = integrationDraft, inputJson = '{"approved":true}'
  const saved = await host.service.saveTemplate({ id: 'engine-check', draftJson: draft, expectedRevision: 0 })
  const published = await host.service.publishTemplate(saved.id, saved.revision)
  const start = { id: saved.id, version: 1, requestId: randomUUID(), inputJson }
  const old = await host.service.startPublished(start)
  expect(old.id).not.toMatch(/^ts-/u)
  const review = await gate(host.service, old.id, 'human')

  await host.close()
  host = await openHost(path, config)
  expect((await gate(host.service, old.id, 'human')).id).toBe(review.id)
  expect((await host.service.startPublished(start)).id).toBe(old.id)
  const latest = await host.service.publishTemplate(saved.id, published.revision)
  expect(latest.published?.version).toBe(2)
  const native = await host.service.startPublished({ ...start, version: 2, requestId: randomUUID() })
  expect(native.id).toMatch(/^ts-/u)
  expect((await host.service.list()).map(run => run.id)).toEqual(expect.arrayContaining([old.id, native.id]))

  await host.service.review(old.id, review.id, true)
  const wait = await gate(host.service, old.id, 'wait')
  await host.service.arrive(old.id, wait.id)
  await expect.poll(async () => (await host.service.detail(old.id)).status).toBe('completed')
  expect((await host.service.detail(old.id)).workflowVersion).toBe(1)
  expect((await gate(host.service, native.id, 'human')).nodeId).toBe('engine-check-2')
})

async function openSeededHost(seed: readonly WorkflowCheckpoint[]) {
  const dir = await mkdtemp(join(tmpdir(), 'dh-native-checkpoints-'))
  try {
    const host = await openHost(join(dir, 'runtime.sqlite'), {}, { seed })
    return { service: host.service, async [Symbol.asyncDispose]() {
      try { await host.close() }
      finally { await rm(dir, { recursive: true, force: true }) }
    } }
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    throw error
  }
}

it('shows a corrupt node pointer as a failed instance and advances another run in the same engine', async () => {
  const corrupt = checkpoint(1, { nodeId: 'missing-node' })
  const valid = checkpoint(2)
  await using host = await openSeededHost([corrupt, valid])
  const { service } = host
  const corruptId = brandString<ProcessId>(corrupt.id)
  await expect.poll(async () => (await service.detail(corruptId)).items[0]).toMatchObject({
    nodeId: 'missing-node', error: 'WORKFLOW_ACTIVITY_UNKNOWN', status: 'failed',
  })
  const waiting = await gate(service, brandString<ProcessId>(valid.id), 'human')
  expect(waiting.nodeId).toBe('engine-check-2')
  expect(await service.health()).toMatchObject({ connected: true })
  const next = await service.start({ requestId: randomUUID(), draftJson: integrationDraft, inputJson: '{"approved":true}' })
  expect((await gate(service, next.id, 'human')).nodeId).toBe(waiting.nodeId)
})

it('replays admitted reads, preserves old read checkpoints, and holds attempts without replay permission', async () => {
  const read = checkpoint(1, { state: 'executing', replayOnRestart: true })
  const olderRead = checkpoint(2, { state: 'executing' })
  const held = checkpoint(3, { state: 'executing', replayOnRestart: false })
  const unknownAction = checkpoint(4, { state: 'executing', replayOnRestart: true,
    graph: { ...integrationGraph, nodes: integrationGraph.nodes.map(node => node.kind === 'action'
      ? { ...node, action: 'example.write' } : node) } })
  await using host = await openSeededHost([read, olderRead, held, unknownAction])
  const { service } = host
  for (const row of [read, olderRead]) {
    const id = brandString<ProcessId>(row.id)
    await gate(service, id, 'human')
    expect((await service.detail(id)).results).toContainEqual({ nodeId: 'engine-check-1', json: '{"result":{"approved":true}}' })
  }
  for (const row of [held, unknownAction]) {
    const id = brandString<ProcessId>(row.id)
    await expect.poll(async () => (await service.detail(id)).items[0]).toMatchObject({
      nodeId: 'engine-check-1', status: 'failed', error: 'WORKFLOW_STEP_INTERRUPTED',
    })
    expect((await service.detail(id)).results.map(result => result.nodeId)).toEqual(['engine-check-0'])
  }
})

it('aborts in-flight work and disables launches after the checkpoint store rejects writes', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-native-storage-error-'))
  const ctx = new Context()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() }
    finally { await rm(dir, { recursive: true, force: true }) }
  })
  await useSqlite(ctx, join(dir, 'runtime.sqlite'))
  const domain = await ctx.storageDomain.open(workflowRuntimeDomain)
  const ready = checkpoint(1)
  await domain.table('runs').put(ready.id, ready)
  const failed = vi.fn()
  const started = Promise.withResolvers<AbortSignal>()
  const execute = vi.fn<NativeWorkflowOptions['execute']>((_node, _input, signal) => {
    started.resolve(signal)
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(new Error('Fixture step aborted', { cause: signal.reason })) }, { once: true })
    })
  })
  const engine = new SqliteWorkflowRuntime(domain, {
    tenantId: 'test', maxConcurrentSteps: 2, stepTimeoutMs: 5000, execute, onStorageFailure: failed,
  })
  try {
    const signal = await started.promise
    vi.spyOn(domain.table('runs'), 'update').mockRejectedValueOnce(new StorageError('unknown-state', 'fixture write failure'))
    await engine.start({ ...ready, requestId: randomUUID() }, new AbortController().signal)
    await expect.poll(() => engine.healthy).toBe(false)
    expect(signal.aborted).toBe(true)
    expect(failed).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledTimes(1)
    await expect(engine.start({ ...ready, requestId: randomUUID() }, new AbortController().signal))
      .rejects.toThrow('WORKFLOW_RUNTIME_UNAVAILABLE')
  } finally { await engine.close() }
})

it('returns the oldest 30 approvals across both engines and keeps the concurrency setting inert in Flowable mode', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-native-review-order-'))
  let host: Awaited<ReturnType<typeof openHost>> | undefined
  onTestFinished(async () => {
    try { await host?.close() }
    finally { await rm(dir, { recursive: true, force: true }) }
  })
  let reviewsAvailable = true
  const flowableRows = [
    { id: 'review-early', processInstanceId: 'flowable-early', name: 'Legacy early', createTime: timestamp(2) },
    { id: 'review-late', processInstanceId: 'flowable-late', name: 'Legacy late', createTime: timestamp(49) },
  ]
  await using server = createServer((request, response) => {
    request.resume()
    response.setHeader('Content-Type', 'application/json')
    if (request.url?.startsWith('/service/query/tasks?')) {
      response.statusCode = reviewsAvailable ? 200 : 503
      response.end(JSON.stringify({ data: flowableRows, total: flowableRows.length }))
    } else response.end('[]')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Fixture server is not listening')
  const config = { baseUrl: `http://127.0.0.1:${address.port}`, username: 'fixture', passwordEnv: 'TEST_PASSWORD', maxConcurrentSteps: 2 }
  const path = join(dir, 'runtime.sqlite')
  host = await openHost(path, { ...config, engine: 'flowable' })
  const unmounted = await host.ctx.storageDomain.open(workflowRuntimeDomain)
  await unmounted.close()
  await host.close()

  const owner = brandString<SessionId>('approval-order-owner')
  const pending = { state: 'waiting' as const, nodeId: 'engine-check-2', ownerSessionId: owner }
  const late = checkpoint(0, { ...pending, waitingSince: timestamp(4) })
  const older = checkpoint(1, { ...pending, startedAt: timestamp(1) })
  const early = checkpoint(2, { ...pending, startedAt: timestamp(2), waitingSince: timestamp(3) })
  const later = Array.from({ length: 29 }, (_, i) => checkpoint(i + 3, { ...pending, waitingSince: timestamp(i + 5) }))
  host = await openHost(path, config, { owner, seed: [late, older, early, ...later] })
  const inbox = await host.service.conversationReviews(owner)
  expect(inbox.total).toBe(34)
  expect(inbox.items.map(item => item.processId)).toEqual([
    older.id, 'flowable-early', early.id, late.id, ...later.slice(0, 26).map(run => run.id),
  ])
  reviewsAvailable = false
  const nativeInbox = await host.service.conversationReviews(owner)
  expect(nativeInbox.total).toBe(32)
  expect(nativeInbox.items.map(item => item.processId)).toEqual([
    older.id, early.id, late.id, ...later.slice(0, 27).map(run => run.id),
  ])
})

const actionResult = { type: 'object', properties: { result: {} }, required: ['result'] }
const sampleAction = { category: 'connector', provider: 'workflow-tests', title: { zh: '测试动作', en: 'Test action' },
  description: { zh: '测试动作', en: 'Test action' }, inputSchema: {}, outputSchema: actionResult } as const

it('rejects a write reachable on a branch that bypasses review, even when another branch has review', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-write-paths-'))
  const host = await openHost(join(dir, 'runtime.sqlite'))
  onTestFinished(async () => { await host.close(); await rm(dir, { recursive: true, force: true }) })
  const execute = vi.fn(() => ({ result: 'written' }))
  const definition = { ...sampleAction, id: 'test.write', sideEffect: 'write', execute } as const
  expect(() => host.ctx.workflowActions.register({ ...definition, replayOnRestart: true })).toThrow('WORKFLOW_ACTION_DEFINITION_INVALID')
  host.ctx.workflowActions.register({ ...definition, replayOnRestart: false })
  const draft = createTemplate('paths', 'Two paths', 'One bypasses review', [
    { kind: 'start', name: 'Start' }, { kind: 'condition', name: 'Split', instruction: 'Check approval flag' },
    { kind: 'human', name: 'Review', role: 'Local operator' }, { kind: 'action', name: 'Write', action: 'test.write' },
    { kind: 'end', name: 'Done' },
  ])
  draft.nodes[1]!.otherwise = draft.nodes[3]!.id
  const draftJson = serializeDraft(draft)
  const saved = await host.service.saveTemplate({ id: draft.id, expectedRevision: 0, draftJson })
  await expect(host.service.publishTemplate(draft.id, saved.revision)).rejects.toThrow('WORKFLOW_WRITE_APPROVAL_REQUIRED')
  await expect(host.service.start({ requestId: randomUUID(), draftJson, inputJson: '{"approved":true}' }))
    .rejects.toThrow('WORKFLOW_WRITE_APPROVAL_REQUIRED')
  expect(execute).not.toHaveBeenCalled()
})

it('pins action effects when publishing and keeps a transient read retry scoped to its failed attempt', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-action-policy-'))
  const host = await openHost(join(dir, 'runtime.sqlite'))
  onTestFinished(async () => { await host.close(); await rm(dir, { recursive: true, force: true }) })
  const execute = vi.fn<WorkflowActionDefinition['execute']>()
    .mockImplementationOnce(() => { throw new Error('FIXTURE_READ_FAILED') })
    .mockReturnValue({ result: 'read' })
  const action = { ...sampleAction, id: 'test.transient', sideEffect: 'read', replayOnRestart: true, execute } as const
  const dispose = host.ctx.workflowActions.register(action)
  const draft = createTemplate('read-retry', 'Transient read', 'A retryable read', [
    { kind: 'start', name: 'Start' }, { kind: 'action', name: 'Read', action: action.id }, { kind: 'end', name: 'Done' },
  ])
  const draftJson = serializeDraft(draft)
  const saved = await host.service.saveTemplate({ id: draft.id, expectedRevision: 0, draftJson })
  const { published } = await host.service.publishTemplate(draft.id, saved.revision)
  expect(published).toMatchObject({ requiredActions: [action.id], maxSideEffect: 'read' })
  const started = await host.service.startPublished({ id: draft.id, version: 1, requestId: randomUUID(), inputJson: '{}' })
  await expect.poll(async () => (await host.service.detail(started.id)).items[0]?.status).toBe('failed')
  const failed = (await host.service.detail(started.id)).items[0]!
  expect(failed).toMatchObject({ retryable: true })
  expect(failed.uncertainStep).toBeUndefined()
  vi.spyOn(host.ctx.agents, 'currentInitiator').mockReturnValueOnce({} as never)
  await expect(host.service.retryStep(started.id, failed.id, {})).rejects.toThrow('WORKFLOW_UI_ACTION_REQUIRED')
  const attempts = await Promise.allSettled([
    host.service.retryStep(started.id, failed.id, {}), host.service.retryStep(started.id, failed.id, {}),
  ])
  expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(attempts).toContainEqual({ status: 'rejected', reason: new Error('WORKFLOW_RETRY_NOT_CURRENT') })
  await expect.poll(async () => (await host.service.detail(started.id)).status).toBe('completed')
  expect(execute.mock.calls.map(call => call[1].attempt)).toEqual([1, 2])
  expect(execute.mock.calls[0]![1].stepKey).toBe(execute.mock.calls[1]![1].stepKey)
  expect(execute.mock.calls[0]![1].idempotencyKey).not.toBe(execute.mock.calls[1]![1].idempotencyKey)

  dispose()
  const unexpectedWrite = vi.fn(() => ({ result: 'written' }))
  host.ctx.workflowActions.register({ ...action, sideEffect: 'write', replayOnRestart: false, execute: unexpectedWrite })
  const changed = await host.service.startPublished({ id: draft.id, version: 1, requestId: randomUUID(), inputJson: '{}' })
  await expect.poll(async () => (await host.service.detail(changed.id)).items[0]?.error).toBe('WORKFLOW_ACTION_POLICY_CHANGED')
  expect(unexpectedWrite).not.toHaveBeenCalled()
  expect((await host.service.subPlugins()).find(view => view.workflowId === draft.id)).toMatchObject({
    ready: false, unavailableActions: [action.id],
  })

  const lateId = 'test.late-write'
  const old = await publish(host.service, sampleWorkflow('late-write', lateId))
  expect((await host.service.subPlugins()).find(view => view.workflowId === old.id)?.missingActions).toEqual([lateId])
  host.ctx.workflowActions.register({ ...sampleAction, id: lateId, sideEffect: 'write', replayOnRestart: false, execute: unexpectedWrite })
  expect((await host.service.subPlugins()).find(view => view.workflowId === old.id)).toMatchObject({
    ready: false, missingActions: [], unavailableActions: [lateId],
  })
})

it('does not replay an interrupted write after restart and retries only after an operator confirms', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-uncertain-write-'))
  const path = join(dir, 'runtime.sqlite')
  let host = await openHost(path)
  onTestFinished(async () => { await host.close(); await rm(dir, { recursive: true, force: true }) })
  const write = vi.fn<WorkflowActionDefinition['execute']>()
    .mockImplementationOnce(async (_input, execution) => {
      await once(execution.signal, 'abort')
      execution.signal.throwIfAborted()
    })
    .mockReturnValue({ result: 'written once after confirmation' })
  const action = { ...sampleAction, id: 'test.interrupted-write', sideEffect: 'write', replayOnRestart: false, execute: write } as const
  host.ctx.workflowActions.register(action)
  const draft = createTemplate('write-restart', 'Interrupted write', 'Approved by local operator', [
    { kind: 'start', name: 'Start' }, { kind: 'human', name: 'Review', role: 'Local operator' },
    { kind: 'action', name: 'Write', action: action.id }, { kind: 'end', name: 'Done' },
  ])
  const started = await host.service.start({ requestId: randomUUID(), draftJson: serializeDraft(draft), inputJson: '{"approved":true}' })
  const review = await gate(host.service, started.id, 'human')
  expect(write).not.toHaveBeenCalled()
  await host.service.review(started.id, review.id, true)
  await expect.poll(() => write.mock.calls.length).toBe(1)
  await host.close()

  host = await openHost(path)
  host.ctx.workflowActions.register(action)
  await expect.poll(async () => (await host.service.detail(started.id)).items[0]?.error).toBe('WORKFLOW_STEP_INTERRUPTED')
  const failed = (await host.service.detail(started.id)).items[0]!
  expect(failed).toMatchObject({ retryable: true, uncertainStep: true })
  await expect(host.service.retryStep(started.id, failed.id, {})).rejects.toThrow('WORKFLOW_UNCERTAIN_CONFIRMATION_REQUIRED')
  expect(write).toHaveBeenCalledTimes(1)
  await host.service.retryStep(started.id, failed.id, { confirmUncertain: true })
  await expect.poll(async () => (await host.service.detail(started.id)).status).toBe('completed')
  expect(write).toHaveBeenCalledTimes(2)
  const attempts = write.mock.calls.map(([, execution]) => execution)
  expect(attempts.map(execution => execution.attempt)).toEqual([1, 2])
  expect(attempts[0]?.stepKey).toBe(attempts[1]?.stepKey)
  expect(attempts[0]?.idempotencyKey).not.toBe(attempts[1]?.idempotencyKey)
  expect((await host.service.detail(started.id)).completed.filter(id => id === review.nodeId)).toHaveLength(1)
})


it('passes a valid input binding to the WeCom list action and defaults older unshaped input', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-wecom-pagination-'))
  const host = await openHost(join(dir, 'runtime.sqlite'))
  onTestFinished(async () => { await host.close(); await rm(dir, { recursive: true, force: true }) })
  const runRegistered = vi.fn<CliAccounts['runRegistered']>().mockResolvedValue({ exitCode: 0, stdout: '{"items":[]}', stderr: '' })
  host.ctx.provide('cliAccounts', { runRegistered, registeredAccountPhase: () => 'connected' } as unknown as CliAccounts)
  const opts = { signal: new AbortController().signal }
  await host.ctx.workflowActions.execute('wecom.todos.list', { limit: 5, cursor: 'next-page' }, opts)
  await host.ctx.workflowActions.execute('wecom.todos.list', { approved: true }, opts, true)
  expect(runRegistered.mock.calls.map(([, args]) => args[3])).toEqual([
    '{"limit":5,"status_filter":["proceed"],"cursor":"next-page"}',
    '{"limit":10,"status_filter":["proceed"]}',
  ])
  await expect(host.ctx.workflowActions.execute('wecom.todos.list', { approved: true }, { ...opts, fixedParams: true }))
    .rejects.toThrow('WORKFLOW_ACTION_INPUT_INVALID')
})

async function publish(service: BusinessWorkflows, draft: ReturnType<typeof createTemplate>, expectedRevision = 0) {
  const saved = await service.saveTemplate({ id: draft.id, expectedRevision, draftJson: serializeDraft(draft) })
  return service.publishTemplate(draft.id, saved.revision)
}

async function pluginPolicy(service: BusinessWorkflows, workflowId: string, patch: Partial<ConfigureWorkflowSubPluginRequest>) {
  const current = (await service.subPlugins()).find(view => view.workflowId === workflowId)!
  return service.configureSubPlugin({ workflowId, expectedRevision: current.revision, enabled: current.enabled,
    exposure: current.exposure, allowSubworkflow: current.allowSubworkflow, ...patch })
}

function sampleWorkflow(id: string, action: string, review = false) {
  const draft = createTemplate(id, id, 'Published test workflow', [
    { kind: 'start', name: 'Start' }, ...(review ? [{ kind: 'human', name: 'Review', role: 'Owner' } as const] : []),
    { kind: 'action', name: 'Action', action }, { kind: 'end', name: 'Done' },
  ])
  draft.nodes[review ? 2 : 1]!.paramsJson = '{}'
  return draft
}

it('keeps independent publication settings, enforces their revision and tool cap, and disposes live tools', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-subplugin-settings-'))
  const path = join(dir, 'runtime.sqlite')
  let host = await openHost(path, { maxDirectTools: 1 })
  onTestFinished(async () => { await host.close(); await rm(dir, { recursive: true, force: true }) })
  const first = await publish(host.service, sampleWorkflow('first-flow', 'core.echo', true))
  await publish(host.service, sampleWorkflow('second-flow', 'core.echo'))
  expect(await host.service.subPlugins()).toContainEqual(expect.objectContaining({
    workflowId: first.id, enabled: true, exposure: 'exclusive-session', revision: 0, ready: true,
  }))
  vi.spyOn(host.ctx.agents, 'currentInitiator').mockReturnValueOnce({} as never)
  await expect(pluginPolicy(host.service, first.id, { exposure: 'direct-tool' })).rejects.toThrow('WORKFLOW_UI_ACTION_REQUIRED')
  const configured = await pluginPolicy(host.service, first.id, { exposure: 'direct-tool', allowSubworkflow: true })
  const named = 'wf_' + configured.slug
  expect(host.ctx.tools.get(named)).toBeDefined()
  expect((await host.service.actions()).find(action => action.id === 'subworkflow.' + configured.slug)?.replayOnRestart).toBe(false)
  await expect(pluginPolicy(host.service, first.id, { expectedRevision: 0 })).rejects.toThrow('WORKFLOW_SUBPLUGIN_REVISION_CONFLICT')
  await expect(pluginPolicy(host.service, 'second-flow', { exposure: 'direct-tool' })).rejects.toThrow('WORKFLOW_DIRECT_TOOL_LIMIT')
  const started = await host.service.startPublished({ id: first.id, version: 1, requestId: randomUUID(), inputJson: '{}' })
  const waiting = await gate(host.service, started.id, 'human')
  await pluginPolicy(host.service, first.id, { enabled: false })
  expect(host.ctx.tools.get(named)).toBeUndefined()
  expect((await host.service.actions()).some(action => action.id === 'subworkflow.' + configured.slug)).toBe(false)
  await expect(host.service.startPublished({ id: first.id, version: 1, requestId: randomUUID(), inputJson: '{}' }))
    .rejects.toThrow('WORKFLOW_SUBPLUGIN_DISABLED')
  await host.service.review(started.id, waiting.id, true)
  await expect.poll(async () => (await host.service.detail(started.id)).status).toBe('completed')

  await host.close()
  host = await openHost(path)
  expect(await host.service.subPlugins()).toContainEqual(expect.objectContaining({ workflowId: first.id, enabled: false, revision: 2 }))
  await pluginPolicy(host.service, first.id, { enabled: true })
  expect(host.ctx.tools.get(named)).toBeDefined()
  await host.service.unpublishTemplate(first.id, first.revision)
  expect(host.ctx.tools.get(named)).toBeUndefined()
})

it('rejects nested writes without parent review and pins the approved child across a cold restart', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-subworkflow-restart-'))
  const path = join(dir, 'runtime.sqlite')
  const owner = brandString<SessionId>('nested-fixture-owner')
  let host = await openHost(path, { maxConcurrentSteps: 1 }, { owner })
  onTestFinished(async () => { await host.close(); await rm(dir, { recursive: true, force: true }) })
  const write = vi.fn(() => ({ result: 'fixture write complete' }))
  const definition = { ...sampleAction, id: 'test.child-write', sideEffect: 'write', replayOnRestart: false, execute: write } as const
  host.ctx.workflowActions.register(definition)
  const child = await publish(host.service, sampleWorkflow('child-write', definition.id, true))
  const plugin = await pluginPolicy(host.service, child.id, { allowSubworkflow: true })
  const action = 'subworkflow.' + plugin.slug
  const noReview = sampleWorkflow('without-review', action)
  await expect(publish(host.service, noReview)).rejects.toThrow('WORKFLOW_WRITE_APPROVAL_REQUIRED')

  const parent = await publish(host.service, sampleWorkflow('parent-write', action, true))
  await pluginPolicy(host.service, parent.id, { exposure: 'catalog' })
  const agent = host.agent!
  const call = await executeOne(host.ctx, { agent, name: 'business_workflow_start',
    arguments: { workflowId: parent.id, version: 1, inputs: {} },
    callId: brandString<ToolCallId>('parent-request'), signal: new AbortController().signal })
  expect(call.isError).toBe(false)
  expect(call.concludesTurn).toBe(true)
  const accepted = (await host.service.list()).find(run => run.name === parent.id)!
  const parentGate = await gate(host.service, accepted.id, 'human')
  expect(write).not.toHaveBeenCalled()
  await pluginPolicy(host.service, child.id, { enabled: false })
  await host.service.review(accepted.id, parentGate.id, true)
  await expect.poll(async () => (await host.service.detail(accepted.id)).childRunId).toBeDefined()
  const childId = (await host.service.detail(accepted.id)).childRunId!
  const childGate = await gate(host.service, childId, 'human')
  expect((await host.service.detail(childId)).parentRunId).toBe(accepted.id)
  expect((await host.service.conversationReviews(owner)).items).toContainEqual({
    processId: childId, taskId: childGate.id, name: 'Review',
  })
  await host.close()
  expect(write).not.toHaveBeenCalled()

  host = await openHost(path, { maxConcurrentSteps: 1 }, { owner })
  host.ctx.workflowActions.register(definition)
  await agentEvents(host.ctx, host.agent!).serial('agent/created', { source: 'resume' })
  expect(write).not.toHaveBeenCalled()
  expect((await gate(host.service, childId, 'human')).id).toBe(childGate.id)
  await host.service.reviewFromConversation(owner, childId, childGate.id, true)
  await expect.poll(async () => (await host.service.detail(accepted.id)).status).toBe('completed')
  expect(write).toHaveBeenCalledTimes(1)
  const result = (await host.service.detail(accepted.id)).results.at(-1)
  expect(result?.json).toBe('{"result":"fixture write complete"}')
  await expect.poll(() => host.notices.mock.calls.length).toBe(1)
  expect(JSON.stringify(host.notices.mock.calls[0]![0].content)).toContain('fixture write complete')
})

it('releases all parent slots, cancels an exact child, and rejects cycles or excessive nesting', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-subworkflow-slots-'))
  const host = await openHost(join(dir, 'runtime.sqlite'), { maxConcurrentSteps: 1, maxSubworkflowDepth: 1 })
  onTestFinished(async () => { await host.close(); await rm(dir, { recursive: true, force: true }) })
  const child = await publish(host.service, sampleWorkflow('slot-child', 'core.echo', true))
  const childPolicy = await pluginPolicy(host.service, child.id, { allowSubworkflow: true })
  const draft = sampleWorkflow('slot-parent', 'subworkflow.' + childPolicy.slug)
  const parent = await publish(host.service, draft)
  const parentPolicy = await pluginPolicy(host.service, parent.id, { allowSubworkflow: true })
  await expect(publish(host.service, sampleWorkflow('depth-limit', 'subworkflow.' + parentPolicy.slug)))
    .rejects.toThrow('WORKFLOW_SUBWORKFLOW_DEPTH')
  await expect(publish(host.service, sampleWorkflow(child.id, 'subworkflow.' + parentPolicy.slug), child.revision))
    .rejects.toThrow('WORKFLOW_SUBWORKFLOW_CYCLE')
  const originals = await Promise.all(Array.from({ length: 4 }, () =>
    host.service.startPublished({ id: parent.id, version: 1, requestId: randomUUID(), inputJson: '{}' })))
  const children = await Promise.all(originals.map(async (run) => {
    await expect.poll(async () => (await host.service.detail(run.id)).childRunId).toBeDefined()
    const id = (await host.service.detail(run.id)).childRunId!
    return { id, task: await gate(host.service, id, 'human') }
  }))
  expect(new Set(children.map(child => child.id)).size).toBe(4)
  const aborted = originals[0]!, abortedChild = children[0]!
  await host.service.cancel(aborted.id)
  expect((await host.service.detail(abortedChild.id)).status).toBe('canceled')
  await expect(host.service.review(abortedChild.id, abortedChild.task.id, true)).rejects.toThrow('CURRENT_HUMAN_TASK_REQUIRED')
  await Promise.all(children.slice(1).map(({ id, task }) => host.service.review(id, task.id, true)))
  for (const run of originals.slice(1)) await expect.poll(async () => (await host.service.detail(run.id)).status).toBe('completed')
})

it('retries the exact failed child step through its parent without resending an earlier approved write', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-subworkflow-retry-'))
  const host = await openHost(join(dir, 'runtime.sqlite'), { maxConcurrentSteps: 1 })
  onTestFinished(async () => { await host.close(); await rm(dir, { recursive: true, force: true }) })
  const write = vi.fn(() => ({ result: 'initial write' }))
  const failOnce = vi.fn<WorkflowActionDefinition['execute']>()
    .mockImplementationOnce(() => { throw new Error('FIXTURE_READ_FAILED') })
    .mockReturnValue({ result: 'read completed' })
  host.ctx.workflowActions.register({ ...sampleAction, id: 'test.once-written', sideEffect: 'write', replayOnRestart: false, execute: write })
  host.ctx.workflowActions.register({ ...sampleAction, id: 'test.read-on-retry', sideEffect: 'read', replayOnRestart: true, execute: failOnce })
  const child = createTemplate('retry-child', 'Child with an earlier write', 'Retry one step', [
    { kind: 'start', name: 'Start' }, { kind: 'human', name: 'Authorize child', role: 'Owner' },
    { kind: 'action', name: 'Write', action: 'test.once-written' }, { kind: 'action', name: 'Read', action: 'test.read-on-retry' },
    { kind: 'end', name: 'Done' },
  ])
  const childEntry = await publish(host.service, child)
  const plugin = await pluginPolicy(host.service, childEntry.id, { allowSubworkflow: true })
  const parent = await publish(host.service, sampleWorkflow('retry-parent', 'subworkflow.' + plugin.slug, true))
  const run = await host.service.startPublished({ id: parent.id, version: 1, requestId: randomUUID(), inputJson: '{}' })
  const parentReview = await gate(host.service, run.id, 'human')
  await host.service.review(run.id, parentReview.id, true)
  await expect.poll(async () => (await host.service.detail(run.id)).childRunId).toBeDefined()
  const childId = (await host.service.detail(run.id)).childRunId!
  const childReview = await gate(host.service, childId, 'human')
  await host.service.review(childId, childReview.id, true)
  await expect.poll(async () => (await host.service.detail(run.id)).items[0]?.error).toBe('WORKFLOW_SUBWORKFLOW_FAILED')
  const receipt = (await host.service.detail(run.id)).items[0]!.id
  const attempts = await Promise.allSettled([
    host.service.retryStep(run.id, receipt, {}), host.service.retryStep(run.id, receipt, {}),
  ])
  expect(attempts.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1)
  await expect.poll(async () => (await host.service.detail(run.id)).status).toBe('completed')
  expect(write).toHaveBeenCalledTimes(1)
  expect(failOnce).toHaveBeenCalledTimes(2)
  expect((await host.service.detail(childId)).status).toBe('completed')
})

it('resolves typed references and fixed parameters in a local trial without starting a run', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-workflow-bindings-'))
  const host = await openHost(join(dir, 'runtime.sqlite'))
  onTestFinished(async () => { await host.close(); await rm(dir, { recursive: true, force: true }) })
  const draft = createTemplate('bindings', 'Bindings', 'Combine two upstream outputs with startup data', [
    { kind: 'start', name: 'Start' },
    { kind: 'action', name: 'Read first', action: 'core.echo' },
    { kind: 'action', name: 'Read second', action: 'core.echo' },
    { kind: 'action', name: 'Merge', action: 'core.echo' },
    { kind: 'end', name: 'End' },
  ])
  const node = draft.nodes[3]!
  node.paramsJson = '{"count":99,"fixedText":"{{literal}}"}'
  node.bindingsJson = JSON.stringify({ count: '{{inputs.count}}', tags: '{{nodes.bindings-1.result.tags}}',
    title: '{{nodes.bindings-2.result.title}}', summary: 'First: {{nodes.bindings-1.result.tags.0}} ({{inputs.count}})' })
  const sampleJson = JSON.stringify({
    inputs: { count: 2 },
    nodes: { 'bindings-1': { result: { tags: ['overdue', 'inspection'] } }, 'bindings-2': { result: { title: 'Review' } } },
  })
  const request = { draftJson: serializeDraft(draft), nodeId: node.id, sampleJson }
  const trial = await host.service.testNode(request)
  const result = { count: 2, fixedText: '{{literal}}', tags: ['overdue', 'inspection'], title: 'Review', summary: 'First: overdue (2)' }
  expect(JSON.parse(trial.inputJson)).toEqual(result)
  expect(JSON.parse(trial.outputJson)).toEqual({ result })
  expect(await host.service.list()).toEqual([])
  await expect(host.service.testNode({ ...request, sampleJson: '{}' })).rejects.toThrow('WORKFLOW_BINDING_VALUE_MISSING')
  await expect(host.service.testNode({ ...request, sampleJson: '{"nodes":{"bindings-4":{"result":{}}}}' }))
    .rejects.toThrow('WORKFLOW_BINDING_NOT_UPSTREAM')
  node.bindingsJson = '{"value":"{{nodes.bindings-4.result}}"}'
  await expect(host.service.testNode({ ...request, draftJson: serializeDraft(draft) })).rejects.toThrow('WORKFLOW_BINDING_NOT_UPSTREAM')
  node.bindingsJson = '{"value":"{{inputs.constructor.name}}"}'
  await expect(host.service.testNode({ ...request, draftJson: serializeDraft(draft) })).rejects.toThrow('WORKFLOW_BINDING_EXPRESSION_INVALID')
  const attributedCall = vi.spyOn(host.ctx.agents, 'currentInitiator').mockReturnValue({} as never)
  await expect(host.service.testNode(request)).rejects.toThrow('WORKFLOW_UI_ACTION_REQUIRED')
  attributedCall.mockRestore()

  const legacy = await openHost(join(dir, 'flowable-mode.sqlite'), { engine: 'flowable', baseUrl: flowableUrl ?? 'http://127.0.0.1:1',
    username: 'dh-workflow', passwordEnv: 'FLOWABLE_TEST' })
  try {
    await expect(legacy.service.testNode(request)).rejects.toThrow('WORKFLOW_ACTION_REQUIRES_TYPESCRIPT')
    const legacyDraft = parseDraft(request.draftJson)
    legacyDraft.nodes[3]!.paramsJson = ''
    await expect(publish(legacy.service, legacyDraft)).rejects.toThrow('WORKFLOW_ACTION_REQUIRES_TYPESCRIPT')
  } finally { await legacy.close() }
})

it('passes a child explicit end result to its parent and exposes missing values as failed end steps', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-workflow-end-result-'))
  const host = await openHost(join(dir, 'runtime.sqlite'), { maxConcurrentSteps: 1 })
  onTestFinished(async () => { await host.close(); await rm(dir, { recursive: true, force: true }) })
  const childDraft = sampleWorkflow('explicit-child', 'core.echo')
  childDraft.nodes[1]!.paramsJson = '{"raw":"from child action"}'
  childDraft.nodes[2]!.outputMappingJson = '{"summary":"Mapped: {{nodes.explicit-child-1.result.raw}}"}'
  const child = await publish(host.service, childDraft)
  const policy = await pluginPolicy(host.service, child.id, { allowSubworkflow: true })
  const parentDraft = sampleWorkflow('explicit-parent', 'subworkflow.' + policy.slug)
  parentDraft.nodes[2]!.outputMappingJson = '{"childSummary":"{{nodes.explicit-parent-1.result.summary}}"}'
  const parent = await publish(host.service, parentDraft)
  const run = await host.service.startPublished({ id: parent.id, version: 1, requestId: randomUUID(), inputJson: '{}' })
  await expect.poll(async () => (await host.service.detail(run.id)).status).toBe('completed')
  expect((await host.service.detail(run.id)).results.at(-1)).toEqual({
    nodeId: 'explicit-parent-2', json: '{"result":{"childSummary":"Mapped: from child action"}}',
  })

  const end = parentDraft.nodes[2]!
  end.outputMappingJson = '{"missing":"{{inputs.notPassed}}"}'
  const invalid = await host.service.start({ requestId: randomUUID(), draftJson: serializeDraft(parentDraft), inputJson: '{}' })
  await expect.poll(async () => (await host.service.detail(invalid.id)).items[0]).toMatchObject({
    nodeId: end.id, kind: 'end', status: 'failed', error: 'WORKFLOW_BINDING_VALUE_MISSING',
  })
  const [item] = (await host.service.detail(invalid.id)).items
  expect(item?.retryable).toBeUndefined()
})

it('tests a node on an unfinished draft, while checking ancestor membership and cycles', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-partial-workflow-'))
  const host = await openHost(join(dir, 'runtime.sqlite'))
  onTestFinished(async () => { await host.close(); await rm(dir, { recursive: true, force: true }) })
  const draft = createTemplate('partial', 'Partial workflow', 'A step with no connected successor', [
    { kind: 'start', name: 'Start' }, { kind: 'action', name: 'Read A', action: 'core.echo' },
    { kind: 'action', name: 'Read B', action: 'core.echo' }, { kind: 'action', name: 'Combine', action: 'core.echo' },
    { kind: 'action', name: 'Unfinished action', action: 'core.echo' },
  ])
  const node = draft.nodes[3]!
  node.next = ''
  node.bindingsJson = '{"a":"{{nodes.partial-1.result.a}}","b":"{{nodes.partial-2.result.b}}","case":"{{inputs.case}}"}'
  draft.nodes[4]!.paramsJson = '{will be edited later'
  const request = () => ({ draftJson: JSON.stringify({ version: 1, draft }), nodeId: node.id,
    sampleJson: '{"inputs":{"case":"inspection"},"nodes":{"partial-1":{"result":{"a":3}},"partial-2":{"result":{"b":false}}}}' })
  await expect(host.service.testNode(request())).resolves.toMatchObject({
    outputJson: '{"result":{"a":3,"b":false,"case":"inspection"}}',
  })
  expect(await host.service.list()).toEqual([])
  node.next = draft.nodes[1]!.id
  await expect(host.service.testNode(request())).rejects.toThrow('WORKFLOW_TRIAL_UPSTREAM_CYCLE')
  node.next = ''
  node.bindingsJson = '{"b":"{{nodes.partial-4.result.b}}"}'
  await expect(host.service.testNode(request())).rejects.toThrow('WORKFLOW_BINDING_NOT_UPSTREAM')
})

it('preserves controller graph identity when a saved workflow is republished with new canvas positions', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-workflow-layout-'))
  const host = await openHost(join(dir, 'runtime.sqlite'))
  onTestFinished(async () => { await host.close(); await rm(dir, { recursive: true, force: true }) })
  const draft = sampleWorkflow('layout-hash', 'core.echo')
  const first = await publish(host.service, draft)
  const node = draft.nodes[1]!
  draft.layout = { [node.id]: { x: 237, y: -42 } }
  const moved = await publish(host.service, draft, first.revision)
  expect(parseDraft(moved.draftJson).layout).toEqual(draft.layout)
  expect(moved.published?.definitionId).toBe(first.published?.definitionId)
  expect(moved.published?.executionGraphJson).toBe(first.published?.executionGraphJson)
  const invalid = moved.draftJson.replace('"x": 237', '"x": 1e400')
  expect(() => parseDraft(invalid)).toThrow('WORKFLOW_LAYOUT_INVALID')
  const poisoned = moved.draftJson.replace('"layout-hash-1": {', '"__proto__": {')
  expect(() => parseDraft(poisoned)).toThrow('WORKFLOW_LAYOUT_INVALID')
})
