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
import type { ProcessId } from '../src/shared/runtime.ts'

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
    for (const name of ['typert', 'agentDefaultModel', 'sessions'] as const) ctx.provide(name, {} as never)
    const owner = fixture?.owner
    const agent = owner ? { id: owner, session: { header: { id: owner } } } : undefined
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
    return { ctx, service: ctx.businessWorkflows, close: () => ctx.fiber.dispose() }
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
