/** Runs the shipped v1 drafts against the native Host provider and a real SQLite file. */
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gateId, SqliteWorkflowRuntime, workflowRuntimeDomain } from '@deepseek-ai/dsh-business-workflow-runtime-sqlite'
import type { NativeWorkflowOptions, WorkflowCheckpoint } from '@deepseek-ai/dsh-business-workflow-runtime-sqlite'
import { Context } from '@deepseek-ai/cordis'
import { matchesConditionRule, workflowGraphV2Schema } from '@deepseek-ai/dsh-business-workflow-core'
import { brandString } from '@deepseek-ai/dsh-brand'
import type CliAccounts from '@deepseek-ai/dsh-cli-account'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import type { ToolCallId, UserMessage } from '@deepseek-ai/dsh-llm'
import { executeOne } from './execute.ts'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import Storage, { StorageError } from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as StorageSqlite from '@deepseek-ai/dsh-storage-sqlite'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import BusinessWorkflows, { type Config } from '../src/index.ts'
import { createEngineCheckDraft } from '../src/shared/engine-check.ts'
import { createTemplate, parseDraft, serializeDraft } from '../src/shared/draft.ts'
import { compileTypescript } from '../src/host/typescript-graph.ts'
import { catalogSpec } from '../src/host/catalog.ts'
import { subPluginSpec } from '../src/host/subplugin-host.ts'
import { triggerDomain } from '../src/host/trigger-fields.ts'
import { initializeSchedule } from '../src/host/trigger-schedule.ts'
import type { WorkflowActionDefinition } from '../src/host/action-registry.ts'
import { FlowableClient, string } from '../src/host/flowable.ts'
import type { ConfigureWorkflowSubPluginRequest, ProcessId, WorkItemId } from '../src/shared/runtime.ts'

const flowableUrl = process.env.DSH_FLOWABLE_TEST_URL
const flowablePassword = process.env.DSH_FLOWABLE_TEST_PASSWORD
const integrationDraft = serializeDraft(createEngineCheckDraft(key => key))
const integrationGraph = workflowGraphV2Schema.parse(compileTypescript(parseDraft(integrationDraft)))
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
  storage?: 'json' | 'sqlite'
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
    if (fixture?.storage === 'json') {
      await ctx.plugin(Storage).await()
      await ctx.plugin(StorageJson, { root: path }).await()
      await ctx.plugin(StorageDomain, { backend: 'json' }).await()
    } else {
      await useSqlite(ctx, path)
    }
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

it.each(['sqlite', 'json'] as const)('接入验证 preserves both gates across Host restarts with %s storage', async (storage) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-native-engine-'))
  let host: Awaited<ReturnType<typeof openHost>> | undefined
  onTestFinished(async () => {
    await host?.close()
    await rm(dir, { recursive: true, force: true })
  })
  const path = join(dir, storage === 'sqlite' ? 'runtime.sqlite' : 'storages')
  host = await openHost(path, {}, { storage })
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
  host = await openHost(path, {}, { storage })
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

  host = await openHost(path, {}, { storage })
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

it('limits conversation close actions to a local owner and leaves unrelated follows and engine runs untouched', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-conversation-close-'))
  const owner = brandString<SessionId>('conversation-close-owner')
  const remote = brandString<SessionId>('enterprise-conversation-close')
  const waiting = { state: 'waiting' as const, nodeId: 'engine-check-3', ownerSessionId: owner }
  const hidden = checkpoint(101, waiting)
  const stopped = checkpoint(102, waiting)
  const sibling = checkpoint(103, waiting)
  const foreign = checkpoint(104, { ...waiting, ownerSessionId: 'foreign-owner' })
  const hosted = await openHost(join(dir, 'runtime.sqlite'), {}, { owner, seed: [hidden, stopped, sibling, foreign] })
  onTestFinished(async () => { await hosted.close(); await rm(dir, { recursive: true, force: true }) })
  const { ctx, service, agent, notices } = hosted
  if (!agent) throw new Error('Missing conversation owner')
  const id = brandString<ProcessId>(hidden.id)
  const stoppedId = brandString<ProcessId>(stopped.id)
  const siblingId = brandString<ProcessId>(sibling.id)
  for (const act of [service.unfollowFromConversation.bind(service), service.cancelFromConversation.bind(service)]) {
    vi.spyOn(ctx.agents, 'currentInitiator').mockReturnValueOnce(agent)
    await expect(act(owner, id)).rejects.toThrow('WORKFLOW_UI_ACTION_REQUIRED')
    await expect(act(remote, id)).rejects.toThrow('WORKFLOW_LOCAL_CONVERSATION_REQUIRED')
    await expect(act(owner, brandString<ProcessId>(foreign.id))).rejects.toThrow('WORKFLOW_PROCESS_NOT_OWNED_BY_CONVERSATION')
  }
  await service.followFromConversation(owner, id)
  await service.followFromConversation(owner, stoppedId)
  await service.followFromConversation(owner, siblingId)
  expect((await service.conversationReviews(owner)).following).toHaveLength(3)
  await service.unfollowFromConversation(owner, id)
  expect(await service.detail(id)).toMatchObject({ status: 'running', items: [{ kind: 'wait' }] })
  expect(await service.cancelFromConversation(owner, stoppedId)).toMatchObject({ status: 'canceled', items: [] })
  expect(await service.cancelFromConversation(owner, stoppedId)).toMatchObject({ status: 'canceled' })
  expect((await service.conversationReviews(owner)).following.map(follow => follow.processId)).toEqual([siblingId])
  expect((await service.list()).filter(run => run.id === stoppedId || run.id === id))
    .toEqual(expect.arrayContaining([expect.objectContaining({ id, status: 'running' }),
      expect.objectContaining({ id: stoppedId, status: 'canceled' })]))
  expect(notices).not.toHaveBeenCalled()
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
  runRegistered.mockResolvedValueOnce({ exitCode: 0, stdout: '{"items_count":0,"has_more":false}', stderr: '' })
  await expect(host.ctx.workflowActions.execute('wecom.todos.list', {}, opts)).resolves.toMatchObject({
    result: { items: [], has_more: false, next_cursor: '' },
  })
  runRegistered.mockResolvedValueOnce({ exitCode: 0, stdout: '{"items_count":1,"has_more":false}', stderr: '' })
  await expect(host.ctx.workflowActions.execute('wecom.todos.list', {}, opts)).rejects.toThrow('WECOM_TODOS_INVALID_RESULT')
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

async function withWorkflowStorage(path: string, use: (ctx: Context) => Promise<void>): Promise<void> {
  const ctx = new Context()
  try {
    await useSqlite(ctx, path)
    await use(ctx)
  } finally { await ctx.fiber.dispose() }
}

it('restricts workflow deletion to the owning operator at the current unpublished revision', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-template-delete-guards-'))
  const path = join(dir, 'runtime.sqlite')
  const foreign = sampleWorkflow('foreign-workflow', 'core.echo')
  const foreignRecord = { id: foreign.id, tenantId: 'other', revision: 1, lastVersion: 0,
    updatedAt: timestamp(0), draftJson: serializeDraft(foreign), published: null }
  await withWorkflowStorage(path, async (ctx) => {
    const catalog = await ctx.storageDomain.open(catalogSpec)
    await catalog.table('templates').put(foreign.id, foreignRecord)
  })
  const { ctx, service, close } = await openHost(path)
  onTestFinished(async () => { await close(); await rm(dir, { recursive: true, force: true }) })
  const draft = sampleWorkflow('deletable', 'core.echo')
  const saved = await publish(service, draft)
  const initiator = vi.spyOn(ctx.agents, 'currentInitiator').mockReturnValue({} as never)
  await expect(service.deleteTemplate(draft.id, saved.revision)).rejects.toThrow('WORKFLOW_UI_ACTION_REQUIRED')
  initiator.mockRestore()
  await expect(service.deleteTemplate(draft.id, saved.revision - 1)).rejects.toThrow('WORKFLOW_REVISION_CONFLICT')
  await expect(service.deleteTemplate(draft.id, saved.revision)).rejects.toThrow('WORKFLOW_DELETE_PUBLISHED_FORBIDDEN')
  await expect(service.deleteTemplate(foreign.id, foreignRecord.revision)).rejects.toThrow('WORKFLOW_TEMPLATE_NOT_OWNED')
  expect(await service.templates()).toEqual([saved])
})

it('blocks deletion while enabled or disabled automation rules still reference the workflow', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-template-delete-triggers-'))
  const { service, close } = await openHost(join(dir, 'runtime.sqlite'))
  onTestFinished(async () => { await close(); await rm(dir, { recursive: true, force: true }) })
  const saved = await publish(service, sampleWorkflow('deletable-trigger', 'core.echo'))
  const request = { workflowId: saved.id, expectedRevision: 0, name: 'Keep rule', enabled: true, kind: 'schedule',
    inputsJson: '{}', schedule: { kind: 'every', timezone: 'UTC', intervalSeconds: 3600 } } as const
  const trigger = await service.saveTrigger(request)
  const draft = await service.unpublishTemplate(saved.id, saved.revision)
  await expect(service.deleteTemplate(draft.id, draft.revision)).rejects.toThrow('WORKFLOW_DELETE_HAS_TRIGGERS')
  const disabled = await service.saveTrigger({ ...request, id: trigger.id, expectedRevision: trigger.revision, enabled: false })
  await expect(service.deleteTemplate(draft.id, draft.revision)).rejects.toThrow('WORKFLOW_DELETE_HAS_TRIGGERS')
  expect(await service.templates()).toEqual([draft])
  await service.deleteTrigger(trigger.id, disabled.revision)
  await service.deleteTemplate(draft.id, draft.revision)
  expect(await service.templates()).toEqual([])
})

it('cleans up only the deleted workflow settings and selections and streams the catalog change', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-template-delete-cleanup-'))
  const path = join(dir, 'runtime.sqlite')
  const owner = brandString<SessionId>('local-selection')
  const removedId = 'removed-template'
  const retainedId = 'retained-template'
  const record = { sessionId: owner, tenantId: 'test', revision: 4,
    selection: { id: removedId, version: 1, name: removedId } }
  await withWorkflowStorage(path, async (ctx) => {
    const bindings = (await ctx.storageDomain.open(catalogSpec)).table('bindings')
    await bindings.put(owner, record)
    await bindings.put('other-tenant', { ...record, sessionId: 'other-tenant', tenantId: 'elsewhere' })
    await bindings.put('other-selection', { ...record, sessionId: 'other-selection', selection: { ...record.selection, id: retainedId } })
  })
  let host: Awaited<ReturnType<typeof openHost>> | undefined = await openHost(path, {}, { owner })
  const { ctx, service, agent } = host
  const signal = new AbortController()
  onTestFinished(async () => {
    signal.abort()
    await host?.close()
    await rm(dir, { recursive: true, force: true })
  })
  const publication = await publish(service, sampleWorkflow(removedId, 'core.echo'))
  const other = await publish(service, sampleWorkflow(retainedId, 'core.echo'))
  const run = await service.startPublished({ id: publication.id, version: 1, requestId: randomUUID(), inputJson: '{}' })
  await expect.poll(async () => (await service.detail(run.id)).status).toBe('completed')
  const history = await service.detail(run.id)
  const plugin = await pluginPolicy(service, publication.id, { exposure: 'direct-tool' })
  const retained = await pluginPolicy(service, other.id, { exposure: 'exclusive-session' })
  expect(plugin.revision).toBe(1)
  const releaseBound = vi.fn()
  const restrict = vi.spyOn(ctx.tools, 'restrict').mockImplementation(policy => policy.allow ? releaseBound : () => {})
  vi.spyOn(ctx.agents, 'list').mockReturnValue([agent!])
  const draft = await service.unpublishTemplate(publication.id, publication.revision)
  expect((await service.conversationWorkflow(owner)).selection).toEqual(record.selection)
  expect(restrict.mock.calls[0]?.[0].allow).toContain('business_workflow_start')
  expect(releaseBound).not.toHaveBeenCalled()
  const stream = service.watchWorkbench(signal.signal)[Symbol.asyncIterator]()
  expect((await stream.next()).value).toMatchObject({ seq: 1 })
  const change = stream.next()
  await service.deleteTemplate(draft.id, draft.revision)
  const update = await change
  const catalogChange = !update.done && update.value.scopes.includes('catalog') ? update : await stream.next()
  expect(!catalogChange.done && catalogChange.value.scopes).toContain('catalog')
  expect(!catalogChange.done && catalogChange.value.scopes).toContain('subPlugins')
  expect(await service.templates()).toEqual([other])
  expect(await service.conversationWorkflow(owner)).toMatchObject({ selection: null, revision: 5 })
  expect(releaseBound).toHaveBeenCalledTimes(1)
  expect(await service.detail(run.id)).toEqual(history)
  signal.abort()
  await stream.return?.()
  await host.close()
  host = undefined
  await withWorkflowStorage(path, async (ctx) => {
    const catalog = await ctx.storageDomain.open(catalogSpec)
    const bindings = catalog.table('bindings')
    const settings = (await ctx.storageDomain.open(subPluginSpec)).table('entries')
    expect(settings.get(draft.id)).toBeUndefined()
    expect(settings.get(other.id)?.revision).toBe(retained.revision)
    expect(bindings.get('other-tenant')).toMatchObject({ selection: record.selection, revision: 4 })
    expect(bindings.get('other-selection')).toMatchObject({ selection: { id: other.id }, revision: 4 })
  })
})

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

it('computes fixed, daily, weekly and cron workflow schedules with the shared time rules', () => {
  const now = Date.parse('2026-12-07T00:30:00.000Z')
  const timezone = 'Asia/Shanghai'
  const first = (rule: Parameters<typeof initializeSchedule>[2]) => initializeSchedule('fixture', 'Fixture', rule, now).nextRunAt
  expect(first({ kind: 'every', timezone, intervalSeconds: 60 })).toBe('2026-12-07T00:31:00.000Z')
  expect(first({ kind: 'daily', timezone, timeOfDay: '09:00' })).toBe('2026-12-07T01:00:00.000Z')
  expect(first({ kind: 'weekly', timezone, timeOfDay: '09:00', weekdays: [0] })).toBe('2026-12-13T01:00:00.000Z')
  expect(first({ kind: 'cron', timezone, cron: '15 9 * * 1-5' })).toBe('2026-12-07T01:15:00.000Z')
  expect(() => first({ kind: 'every', timezone, intervalSeconds: 59 })).toThrow('WORKFLOW_TRIGGER_SCHEDULE_INVALID')
  expect(() => first({ kind: 'daily', timezone: 'Unknown/Zone', timeOfDay: '09:00' })).toThrow('WORKFLOW_TRIGGER_SCHEDULE_INVALID')
})

it('holds scheduled writes for a local review, skips missed slots, and blocks inactive publications', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-native-schedules-'))
  const path = join(dir, 'runtime.sqlite')
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const now = Date.parse('2026-12-07T00:00:00.000Z')
  vi.setSystemTime(now)
  let host: Awaited<ReturnType<typeof openHost>> | undefined
  onTestFinished(async () => {
    await host?.close()
    vi.useRealTimers()
    await rm(dir, { recursive: true, force: true })
  })
  host = await openHost(path)
  const write = vi.fn(() => Promise.resolve({ receipt: 'fixture-write' }))
  const action = { id: 'fixture.schedule.write', provider: 'fixture', category: 'connector', sideEffect: 'write',
    title: { en: 'Fixture write', zh: '测试写入' }, description: { en: 'Writes to a test fixture', zh: '写入测试夹具' },
    replayOnRestart: false, inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    execute: write } satisfies WorkflowActionDefinition
  host.ctx.workflowActions.register(action)
  const draft = sampleWorkflow('schedule-fixture', action.id, true)
  const published = await publish(host.service, draft)
  const service = host.service
  const request = { workflowId: draft.id, expectedRevision: 0, name: 'Scheduled fixture', enabled: true, kind: 'schedule',
    inputsJson: '{}', schedule: { kind: 'every', timezone: 'UTC', intervalSeconds: 60 } } as const
  const initiator = vi.spyOn(host.ctx.agents, 'currentInitiator').mockReturnValue({} as never)
  await expect(service.triggers()).rejects.toThrow('WORKFLOW_UI_ACTION_REQUIRED')
  await expect(service.saveTrigger(request)).rejects.toThrow('WORKFLOW_UI_ACTION_REQUIRED')
  await expect(service.deleteTrigger('missing', 0)).rejects.toThrow('WORKFLOW_UI_ACTION_REQUIRED')
  await expect(service.runTriggerNow('missing')).rejects.toThrow('WORKFLOW_UI_ACTION_REQUIRED')
  initiator.mockRestore()
  const trigger = await service.saveTrigger(request)
  expect(trigger.nextRunAt).toBe(new Date(now + 60_000).toISOString())
  await expect(service.saveTrigger({ ...request, id: trigger.id })).rejects.toThrow('WORKFLOW_TRIGGER_REVISION_CONFLICT')
  await vi.advanceTimersByTimeAsync(60_000)
  const first = await vi.waitFor(async () => {
    const run = (await service.list())[0]!
    expect(run).toMatchObject({ source: 'schedule', pendingReview: true })
    return run
  })
  expect(write).not.toHaveBeenCalled()
  await expect(service.runTriggerNow(trigger.id)).rejects.toThrow('WORKFLOW_TRIGGER_COOLDOWN')
  await vi.advanceTimersByTimeAsync(60_000)
  await vi.waitFor(async () => {
    expect(await service.triggers()).toMatchObject([{ lastRunId: first.id, lastError: 'WORKFLOW_TRIGGER_CONCURRENCY_LIMIT' }])
  })
  expect(await service.list()).toHaveLength(1)
  const human = (await service.detail(first.id)).items[0]!
  await service.review(first.id, human.id, true)
  await vi.waitFor(async () => { expect((await service.detail(first.id)).status).toBe('completed') })
  expect(write).toHaveBeenCalledTimes(1)

  await host.close()
  vi.setSystemTime(now + 360_000 + 15_000)
  host = await openHost(path)
  host.ctx.workflowActions.register(action)
  const restored = host.service
  expect(await restored.list()).toMatchObject([{ id: first.id, source: 'schedule' }])
  expect(await restored.triggers()).toMatchObject([{
    lastError: 'WORKFLOW_TRIGGER_MISSED_OCCURRENCE', nextRunAt: new Date(now + 420_000).toISOString(),
  }])
  await pluginPolicy(restored, draft.id, { enabled: false })
  await vi.advanceTimersByTimeAsync(60_000)
  await vi.waitFor(async () => {
    expect(await restored.triggers()).toMatchObject([{ lastError: 'WORKFLOW_SUBPLUGIN_DISABLED' }])
  })
  await pluginPolicy(restored, draft.id, { enabled: true })
  await restored.unpublishTemplate(draft.id, published.revision)
  await vi.advanceTimersByTimeAsync(60_000)
  await vi.waitFor(async () => {
    expect(await restored.triggers()).toMatchObject([{ lastError: 'WORKFLOW_PUBLICATION_NOT_CURRENT' }])
  })
  expect(await restored.list()).toHaveLength(1)
  const disabled = await restored.saveTrigger({ ...request, id: trigger.id, expectedRevision: trigger.revision, enabled: false })
  expect(disabled.nextRunAt).toBe('')
  await restored.deleteTrigger(trigger.id, disabled.revision)
  expect(await restored.triggers()).toEqual([])
})

it('projects Feishu task and document responses and checks the current account after approval', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-feishu-actions-'))
  const host = await openHost(join(dir, 'runtime.sqlite'))
  onTestFinished(async () => { await host.close(); await rm(dir, { recursive: true, force: true }) })
  let connected = false
  let verified = false
  const runRegistered = vi.fn<CliAccounts['runRegistered']>().mockImplementation((provider, args) => {
    expect(provider).toBe('@deepseek-ai/dsh-feishu')
    const response = (value: unknown) => Promise.resolve({ exitCode: 0, stderr: '', stdout: JSON.stringify(value) })
    if (args[0] === 'auth') {
      expect(args).toEqual(['auth', 'status', '--verify', '--json'])
      return response({ identities: { user: { available: true, verified } } })
    }
    if (args[1] === 'tasks') {
      expect(args).toEqual(['task', 'tasks', 'list', '--as', 'user', '--params',
        '{"type":"my_tasks","completed":false,"page_size":5,"page_token":"prior-page"}', '--format', 'json'])
      return response({ code: 0, data: { items: [{ guid: 'fixture-task', summary: 'Agenda', completed_at: '0' }],
        has_more: true, page_token: 'next-page' } })
    }
    if (args[0] === 'docs') {
      expect(args).toEqual(['docs', '+fetch', '--doc=https://example.feishu.cn/docx/Document123',
        '--doc-format', 'markdown', '--as', 'user'])
      return response({ ok: true, data: { document: { document_id: 'Document123',
        content: 'Authorization: Bearer not-for-drafts\nhttps://a.example/doc?private=hidden\n' + '会'.repeat(30_000) } } })
    }
    expect(args.slice(0, 5)).toEqual(['task', '+create', '--as', 'user', '--summary=Fixture follow-up'])
    expect(args[5]).toMatch(/^--idempotency-key=[a-f0-9]{64}$/u)
    return response({ ok: true, data: { guid: 'fixture-created', summary: 'Fixture follow-up' } })
  })
  host.ctx.provide('cliAccounts', {
    runRegistered, registeredAccountPhase: () => connected ? 'connected' : 'not-connected',
  } as unknown as CliAccounts)
  const registry = host.ctx.workflowActions
  expect(registry.get('feishu.tasks.list')).toMatchObject({ available: false, unavailableReason: 'FEISHU_WORKFLOW_AUTH_REQUIRED' })
  connected = true
  expect(registry.get('feishu.tasks.list')).toMatchObject({ available: true, sideEffect: 'read', replayOnRestart: true })
  expect(registry.get('feishu.tasks.create')).toMatchObject({ available: true, sideEffect: 'write', replayOnRestart: false })
  const options = { signal: new AbortController().signal }
  await expect(registry.execute('feishu.tasks.list', { cursor: 'prior-page', limit: 5 }, options)).resolves.toMatchObject({
    result: { items: [{ guid: 'fixture-task', summary: 'Agenda' }], has_more: true, next_cursor: 'next-page' },
  })
  const doc = await registry.execute('feishu.doc.read', { document: 'https://example.feishu.cn/docx/Document123?source=share' }, options)
  expect(doc).toMatchObject({ result: { document_id: 'Document123', truncated: true } })
  expect(JSON.stringify(doc)).toContain('Bearer [redacted]')
  expect(JSON.stringify(doc)).not.toContain('not-for-drafts')
  expect(JSON.stringify(doc)).not.toContain('private=hidden')
  expect(Buffer.byteLength(JSON.stringify(doc))).toBeLessThanOrEqual(65_536)
  const draft = sampleWorkflow('feishu-write', 'feishu.tasks.create', true)
  draft.nodes[2]!.paramsJson = '{"summary":"Fixture follow-up"}'
  const draftJson = serializeDraft(draft)
  await expect(host.service.testNode({ draftJson, nodeId: draft.nodes[2]!.id, sampleJson: '{}' }))
    .rejects.toThrow('WORKFLOW_NODE_TEST_WRITE_FORBIDDEN')
  const started = await host.service.start({ requestId: 'feishu-write-first', draftJson, inputJson: '{}' })
  const review = await gate(host.service, started.id, 'human')
  expect(runRegistered.mock.calls.filter(([, args]) => args[1] === '+create')).toHaveLength(0)
  await host.service.review(started.id, review.id, true)
  await expect.poll(async () => (await host.service.detail(started.id)).items[0]?.error).toBe('FEISHU_WORKFLOW_AUTH_REQUIRED')
  expect(runRegistered.mock.calls.filter(([, args]) => args[1] === '+create')).toHaveLength(0)
  verified = true
  const accepted = await host.service.start({ requestId: 'feishu-write-second', draftJson, inputJson: '{}' })
  await host.service.review(accepted.id, (await gate(host.service, accepted.id, 'human')).id, true)
  await expect.poll(async () => (await host.service.detail(accepted.id)).status).toBe('completed')
  expect(runRegistered.mock.calls.filter(([, args]) => args[1] === '+create')).toHaveLength(1)
  expect((await host.service.detail(accepted.id)).results.some(row => row.json.includes('fixture-created'))).toBe(true)
})

it('opens a V1 SQLite checkpoint, preserves the approval receipt, and stores its next outputs separately', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-workflow-v1-'))
  const path = join(dir, 'runs.sqlite')
  const owner = brandString<SessionId>('migration-owner')
  const legacy = checkpoint(250, { ownerSessionId: owner, nodeId: 'engine-check-2', state: 'waiting', revision: 7 })
  const completed = checkpoint(251, { nodeId: 'engine-check-5', state: 'completed', endedAt: timestamp(1) })
  const seed = new Context()
  await useSqlite(seed, path)
  const oldDomain = await seed.storageDomain.open({ name: workflowRuntimeDomain.name, version: 1,
    tables: { runs: workflowRuntimeDomain.tables.runs } })
  for (const row of [legacy, completed]) await oldDomain.table('runs').put(row.id, row)
  await oldDomain.close()
  await seed.fiber.dispose()
  const host = await openHost(path, {}, { owner })
  const start = new AbortController()
  onTestFinished(async () => {
    start.abort()
    await host.close()
    await rm(dir, { recursive: true, force: true })
  })
  const workbench = host.service.watchWorkbench(start.signal)[Symbol.asyncIterator]()
  const review = host.service.watchConversationReviews(owner, start.signal)[Symbol.asyncIterator]()
  expect((await workbench.next()).value).toMatchObject({ seq: 1, runIds: '*' })
  expect((await review.next()).value).toMatchObject({ total: 1, items: [{ taskId: gateId(legacy) }] })
  await expect(host.service.watchConversationReviews(brandString<SessionId>('unowned'), start.signal)[Symbol.asyncIterator]().next())
    .rejects.toThrow('WORKFLOW_LOCAL_CONVERSATION_REQUIRED')
  const id = brandString<ProcessId>(legacy.id)
  expect((await host.service.detail(brandString<ProcessId>(completed.id))).results).toEqual(completed.results)
  const frames = Promise.all([workbench.next(), review.next()])
  await host.service.review(id, brandString<WorkItemId>(gateId(legacy)), true)
  const [runChange, inboxChange] = await frames
  expect(runChange.value).toMatchObject({ seq: 2, scopes: ['runs'], runIds: [id] })
  expect(inboxChange.value).toMatchObject({ total: 0 })
  const waiting = await gate(host.service, id, 'wait')
  await host.service.arrive(id, waiting.id)
  await expect.poll(async () => (await host.service.detail(id)).status).toBe('completed')
  expect((await host.service.detail(id)).results).toContainEqual(legacy.results[0])
  start.abort()
  await Promise.all([workbench.return?.(), review.return?.()])
})

it('keeps thirty 100 KiB outputs while persisting a small run checkpoint', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-workflow-step-outputs-'))
  const path = join(dir, 'runs.sqlite')
  let host: Awaited<ReturnType<typeof openHost>> | undefined = await openHost(path)
  onTestFinished(async () => { await host?.close(); await rm(dir, { recursive: true, force: true }) })
  host.ctx.workflowActions.register({
    id: 'fixture.large.output', provider: 'fixture', category: 'connector', sideEffect: 'read', replayOnRestart: true,
    title: { en: 'Large row', zh: '大输出' }, description: { en: 'Return 100 KiB', zh: '返回 100 KiB' },
    inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    execute: () => ({ result: 'x'.repeat(100 * 1024) }),
  })
  const draft = createTemplate('large-steps', 'Large output fixture', 'Persists individual results', [
    { kind: 'start', name: 'Start' },
    ...Array.from({ length: 30 }, (_, i) => ({ kind: 'action' as const, name: 'Read ' + String(i), action: 'fixture.large.output' })),
    { kind: 'end', name: 'End' },
  ])
  for (const node of draft.nodes.filter(node => node.kind === 'action')) node.paramsJson = '{}'
  const service = host.service
  const run = await service.start({ requestId: randomUUID(), draftJson: serializeDraft(draft), inputJson: '{}' })
  await expect.poll(async () => (await service.detail(run.id)).status).toBe('completed')
  expect((await service.detail(run.id)).results).toHaveLength(31)
  await host.close()
  host = undefined
  const reader = new Context()
  try {
    await useSqlite(reader, path)
    const domain = await reader.storageDomain.open(workflowRuntimeDomain)
    try {
      const saved = domain.table('runs').get(run.id)!
      expect(saved.results).toEqual([])
      expect(saved.outputHistory).toHaveLength(31)
      expect(saved.totalOutputBytes).toBeGreaterThan(30 * 100 * 1024)
      expect(Buffer.byteLength(JSON.stringify(saved))).toBeLessThan(50 * 1024)
      expect(domain.table('step_outputs').size).toBe(31)
    } finally { await domain.close() }
  } finally { await reader.fiber.dispose() }
})

it('routes through the first matching condition group and preserves a V2 publication format for older drafts', async () => {
  await using host = await openSeededHost([])
  const draft = createTemplate('condition-groups', 'Condition groups', 'Select an eligible route', [
    { kind: 'start', name: 'Inputs' }, { kind: 'condition', name: 'Routing', instruction: 'Check risk' },
    { kind: 'action', name: 'First', action: 'core.echo' }, { kind: 'action', name: 'Second', action: 'core.echo' },
    { kind: 'action', name: 'Fallback', action: 'core.echo' }, { kind: 'end', name: 'End' },
  ])
  const [, condition, first, second, fallback, end] = draft.nodes
  const field = (name: string) => ({ from: 'inputs' as const, path: [name] })
  condition!.cases = [
    { id: 'first', label: 'First', match: 'all', next: first!.id, rules: [
      { input: field('score'), operator: 'gte', expected: 5 }, { input: field('tags'), operator: 'contains', expected: 'risk' },
    ] },
    { id: 'second', label: 'Second', match: 'any', next: second!.id, rules: [
      { input: field('score'), operator: 'in', expected: [3, 5] }, { input: field('empty'), operator: 'is_empty' },
    ] },
  ]
  condition!.otherwise = fallback!.id
  for (const route of [first!, second!, fallback!]) Object.assign(route, { next: end!.id, field: '', source: '' })
  end!.source = ''
  const published = (await publish(host.service, draft)).published!
  expect(published.definitionId).toMatch(/^ts-v3:/u)
  expect((await publish(host.service, sampleWorkflow('legacy-format', 'core.echo'))).published!.definitionId).toMatch(/^ts-v2:/u)
  for (const [inputs, target, expected] of [
    [{ score: 5, tags: ['risk'] }, first!, 'first'],
    [{ score: 3, tags: [], empty: 'set' }, second!, 'second'],
    [{ score: '5', tags: [], empty: 'set' }, fallback!, null],
  ] as const) {
    const inputJson = JSON.stringify(inputs)
    const started = await host.service.start({ requestId: randomUUID(), draftJson: serializeDraft(draft), inputJson })
    await expect.poll(async () => (await host.service.detail(started.id)).status).toBe('completed')
    const detail = await host.service.detail(started.id)
    expect(detail.completed).toContain(target.id)
    expect(detail.results.find(item => item.nodeId === condition!.id)?.json).toEqual(JSON.stringify({
      result: expected !== null, matchedCaseId: expected, matchedLabel: expected ? target.name : '',
    }))
  }
  expect(matchesConditionRule('eq', null, null)).toBe(true)
  expect(matchesConditionRule('neq', undefined, null)).toBe(false)
  expect(matchesConditionRule('exists', null, undefined)).toBe(true)
  expect(matchesConditionRule('not_exists', undefined, null)).toBe(true)
  expect(matchesConditionRule('is_empty', [], undefined)).toBe(true)
  expect(matchesConditionRule('not_empty', {}, undefined)).toBe(false)
  expect(matchesConditionRule('gt', '5', 3)).toBe(false)
  expect(matchesConditionRule('lt', 2, 5)).toBe(true)
  expect(matchesConditionRule('lte', 5, 5)).toBe(true)
  expect(matchesConditionRule('starts_with', 'risk-a', 'risk')).toBe(true)
  expect(matchesConditionRule('ends_with', 'risk-a', '-a')).toBe(true)
  expect(matchesConditionRule('not_contains', ['a', 'b'], 'z')).toBe(true)
  expect(matchesConditionRule('not_in', 2, [1, 3])).toBe(true)
})

it('keeps separate visits and receipts through a restart after rework, and validates approval fields before writing', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-rework-'))
  const path = join(dir, 'runs.sqlite')
  let host = await openHost(path)
  onTestFinished(async () => { await host.close(); await rm(dir, { recursive: true, force: true }) })
  const write = vi.fn(() => ({ result: 'written' }))
  const read = vi.fn((input: unknown) => ({ result: input }))
  const register = () => {
    host.ctx.workflowActions.register({ ...sampleAction, id: 'fixture.rework.read', sideEffect: 'read', replayOnRestart: true, execute: read })
    host.ctx.workflowActions.register({ ...sampleAction, id: 'fixture.rework.write', sideEffect: 'write', replayOnRestart: false, execute: write })
  }
  register()
  const draft = createTemplate('rework', 'Rework with a comment', '', [
    { kind: 'start', name: 'Start' }, { kind: 'action', name: 'Prepare', action: 'fixture.rework.read' },
    { kind: 'human', name: 'Review', role: 'Owner' }, { kind: 'action', name: 'Write', action: 'fixture.rework.write' },
    { kind: 'end', name: 'End' },
  ])
  const [, prep, review, , end] = draft.nodes
  prep!.bindingsJson = '{"note":"{{feedback.comment}}","count":"{{feedback.count}}"}'
  Object.assign(review!, { rejectAction: 'rework', rejectTargetNodeId: prep!.id, maxReworks: 1, requireCommentOnReject: true,
    reviewFields: [{ name: 'score', type: 'number', required: true, description: 'Final score' }] })
  end!.outputMappingJson = JSON.stringify({ score: '{{nodes.' + review!.id + '.fields.score}}', comment: '{{nodes.' + review!.id + '.comment}}' })
  const run = await host.service.start({ requestId: randomUUID(), draftJson: serializeDraft(draft), inputJson: '{}' })
  const first = await gate(host.service, run.id, 'human')
  await expect(host.service.review(run.id, first.id, false)).rejects.toThrow('WORKFLOW_REVIEW_COMMENT_REQUIRED')
  await host.service.review(run.id, first.id, false, { comment: 'Change the summary' })
  await expect.poll(async () => (await host.service.detail(run.id)).items[0]?.id).not.toBe(first.id)
  const second = await gate(host.service, run.id, 'human')
  expect(second).toMatchObject({ review: { targetName: prep!.name, reworkCount: 1, maxReworks: 1 } })
  expect(read.mock.calls).toEqual([[{ note: '', count: 0 }, expect.anything()], [{ note: 'Change the summary', count: 1 }, expect.anything()]])
  expect(write).not.toHaveBeenCalled()
  await host.close()
  host = await openHost(path)
  register()
  expect((await gate(host.service, run.id, 'human')).id).toBe(second.id)
  await expect(host.service.review(run.id, first.id, true, { fields: { score: 10 } })).rejects.toThrow('CURRENT_HUMAN_TASK_REQUIRED')
  await expect(host.service.review(run.id, second.id, true, { fields: { score: '10' } })).rejects.toThrow('WORKFLOW_REVIEW_FIELDS_INVALID')
  await host.service.review(run.id, second.id, true, { comment: 'Approved after review', fields: { score: 10 } })
  await expect.poll(async () => (await host.service.detail(run.id)).status).toBe('completed')
  const detail = await host.service.detail(run.id)
  expect(write).toHaveBeenCalledTimes(1)
  expect(detail.results.find(item => item.nodeId === end!.id)?.json).toBe('{"result":{"score":10,"comment":"Approved after review"}}')
  expect(detail.outputHistory).toContainEqual(expect.objectContaining({ nodeId: review!.id, visit: 1,
    json: '{"approved":false,"decision":"rework","comment":"Change the summary","reworkCount":1}' }))
  expect(detail.outputHistory).toContainEqual(expect.objectContaining({ nodeId: prep!.id, visit: 1 }))
  const capped = await host.service.start({ requestId: randomUUID(), draftJson: serializeDraft(draft), inputJson: '{}' })
  const cappedReview = await gate(host.service, capped.id, 'human')
  await host.service.review(capped.id, cappedReview.id, false, { comment: 'First rejection' })
  await expect.poll(async () => (await host.service.detail(capped.id)).items[0]?.id).not.toBe(cappedReview.id)
  await host.service.review(capped.id, (await gate(host.service, capped.id, 'human')).id, false, { comment: 'Cap exceeded' })
  expect((await host.service.detail(capped.id)).status).toBe('canceled')
  expect(write).toHaveBeenCalledTimes(1)
  const unsafe = createTemplate('unsafe-rework', 'Rework with a write in its path', '', [
    { kind: 'start', name: 'Start' }, { kind: 'action', name: 'Prepare', action: 'fixture.rework.read' },
    { kind: 'human', name: 'Authorize write', role: 'Owner' }, { kind: 'action', name: 'Write', action: 'fixture.rework.write' },
    { kind: 'human', name: 'Review after writing', role: 'Owner' }, { kind: 'end', name: 'End' },
  ])
  Object.assign(unsafe.nodes[4]!, { rejectAction: 'rework', rejectTargetNodeId: unsafe.nodes[1]!.id })
  await expect(host.service.start({ requestId: randomUUID(), draftJson: serializeDraft(unsafe), inputJson: '{}' }))
    .rejects.toThrow('WORKFLOW_REWORK_CROSSES_WRITE')
})

it('persists loop items across a restart and retries only the failed item', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-loop-'))
  const path = join(dir, 'runs.sqlite')
  let host = await openHost(path)
  onTestFinished(async () => { await host.close(); await rm(dir, { recursive: true, force: true }) })
  const steps: Array<{ index: number; key: string; attempt: number }> = []
  const register = () => host.ctx.workflowActions.register({ ...sampleAction, id: 'fixture.loop.read', sideEffect: 'read',
    replayOnRestart: true, execute: (input, context) => {
      const value = input as { item: { title: string }; index: number }
      if (!context.idempotencyKey || context.attempt === undefined) throw new Error('Missing attempt identity')
      steps.push({ index: value.index, key: context.idempotencyKey, attempt: context.attempt })
      if (value.index === 1 && context.attempt === 1) throw new Error('TEMP_LOOP_FAILURE')
      return { result: value.item.title }
    } })
  register()
  const draft = createTemplate('loop', 'Loop over items', '', [
    { kind: 'start', name: 'Start' }, { kind: 'foreach', name: 'Items', action: 'fixture.loop.read' }, { kind: 'end', name: 'End' },
  ])
  const loop = draft.nodes[1]!
  Object.assign(loop, { maxIterations: 3, bodyKind: 'action', itemsSource: { from: 'inputs', path: ['items'] },
    itemBindingsJson: '{"item":"{{item}}","index":"{{index}}"}' })
  const inputJson = '{"items":[{"title":"A"},{"title":"B"},{"title":"C"}]}'
  const started = await host.service.start({ requestId: randomUUID(), draftJson: serializeDraft(draft), inputJson })
  await expect.poll(async () => (await host.service.detail(started.id)).items[0]?.status).toBe('failed')
  const failure = (await host.service.detail(started.id)).items[0]!
  expect(steps.map(step => step.index)).toEqual([0, 1])
  await host.close()
  host = await openHost(path)
  register()
  await host.service.retryStep(started.id, failure.id, {})
  await expect.poll(async () => (await host.service.detail(started.id)).status).toBe('completed')
  const detail = await host.service.detail(started.id)
  expect(steps.map(({ index, attempt }) => [index, attempt])).toEqual([[0, 1], [1, 1], [1, 2], [2, 1]])
  expect(new Set(steps.map(step => step.key)).size).toBe(4)
  expect(JSON.parse(detail.results.find(item => item.nodeId === loop.id)!.json)).toMatchObject({
    result: [{ result: 'A' }, { result: 'B' }, { result: 'C' }], failures: [], total: 3, succeeded: 3, failed: 0,
  })
  loop.maxIterations = 2
  const start = (json: string) => host.service.start({ requestId: randomUUID(), draftJson: serializeDraft(draft), inputJson: json })
  const overflow = await start(inputJson)
  await expect.poll(async () => (await host.service.detail(overflow.id)).items[0]?.error).toBe('WORKFLOW_FOREACH_LIMIT_EXCEEDED')
  loop.overflowPolicy = 'truncate'
  loop.onItemError = 'skip'
  const truncated = await start(inputJson)
  await expect.poll(async () => (await host.service.detail(truncated.id)).status).toBe('completed')
  expect(JSON.parse((await host.service.detail(truncated.id)).results.find(item => item.nodeId === loop.id)!.json)).toMatchObject({
    result: [{ result: 'A' }, null], failures: [{ index: 1 }], total: 2, succeeded: 1, failed: 1,
  })
  const empty = await start('{"items":[]}')
  await expect.poll(async () => (await host.service.detail(empty.id)).status).toBe('completed')
  const emptyOutput = (await host.service.detail(empty.id)).results.find(item => item.nodeId === loop.id)!
  expect(JSON.parse(emptyOutput.json)).toMatchObject({ result: [], total: 0 })
})

function parallelFixture() {
  const draft = createTemplate('parallel-block', 'Two branches', 'Review each branch separately', [
    { kind: 'start', name: 'Start' }, { kind: 'parallel', name: 'Fork' },
    { kind: 'action', name: 'Left read', action: 'fixture.parallel' }, { kind: 'human', name: 'Review left', role: 'Owner' },
    { kind: 'action', name: 'Right read', action: 'fixture.parallel' }, { kind: 'human', name: 'Review right', role: 'Owner' },
    { kind: 'join', name: 'Join' }, { kind: 'end', name: 'End' },
  ])
  const [, fork, left, leftReview, right, rightReview, joinNode] = draft.nodes
  fork!.branches = [{ id: 'left', label: 'Left', next: left!.id }, { id: 'right', label: 'Right', next: right!.id }]
  fork!.joinNodeId = joinNode!.id
  joinNode!.parallelNodeId = fork!.id
  joinNode!.source = ''
  right!.source = ''
  left!.paramsJson = '{"branch":"left"}'
  right!.paramsJson = '{"branch":"right"}'
  leftReview!.next = joinNode!.id
  rightReview!.next = joinNode!.id
  return { draft, fork: fork!, left: left!, right: right!, leftReview: leftReview!, rightReview: rightReview!, joinNode: joinNode! }
}

it('executes both fork branches concurrently and resumes two independent approval receipts after Host restart', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-parallel-'))
  const path = join(dir, 'runs.sqlite')
  const owner = brandString<SessionId>('parallel-session')
  let host = await openHost(path, { maxConcurrentSteps: 2 }, { owner })
  const release = Promise.withResolvers<undefined>()
  onTestFinished(async () => {
    release.resolve(undefined)
    await host.close()
    await rm(dir, { recursive: true, force: true })
  })
  const arrived: string[] = []
  const register = () => host.ctx.workflowActions.register({ ...sampleAction, id: 'fixture.parallel', sideEffect: 'read',
    replayOnRestart: true, execute: async (input) => {
      const { branch } = input as { branch: string }
      arrived.push(branch)
      await release.promise
      return { result: branch }
    } })
  register()
  const { draft, leftReview, rightReview, joinNode } = parallelFixture()
  const publication = await publish(host.service, draft)
  await pluginPolicy(host.service, publication.id, { exposure: 'catalog' })
  const call = await executeOne(host.ctx, { agent: host.agent!, name: 'business_workflow_start',
    arguments: { workflowId: publication.id, version: 1, inputs: {} }, callId: brandString<ToolCallId>('parallel-fixture'),
    signal: new AbortController().signal })
  expect(call.isError).toBe(false)
  const started = (await host.service.list()).find(run => run.name === draft.name)!
  await expect.poll(() => arrived.slice().sort()).toEqual(['left', 'right'])
  release.resolve(undefined)
  await expect.poll(async () => (await host.service.conversationReviews(owner)).total).toBe(2)
  const leftGate = (await host.service.detail(started.id)).items.find(item => item.nodeId === leftReview.id)!
  const rightGate = (await host.service.detail(started.id)).items.find(item => item.nodeId === rightReview.id)!
  expect(leftGate.id).not.toBe(rightGate.id)
  expect([leftGate.branchId, rightGate.branchId]).toEqual(['left', 'right'])
  await host.service.reviewFromConversation(owner, started.id, leftGate.id, true, { comment: 'Left approved' })
  expect((await host.service.conversationReviews(owner)).items.map(item => item.taskId)).toEqual([rightGate.id])
  await host.close()
  host = await openHost(path, { maxConcurrentSteps: 2 }, { owner })
  register()
  expect((await host.service.conversationReviews(owner)).items.map(item => item.taskId)).toEqual([rightGate.id])
  await host.service.reviewFromConversation(owner, started.id, rightGate.id, true, { comment: 'Right approved' })
  await expect.poll(async () => (await host.service.detail(started.id)).status).toBe('completed')
  expect(JSON.parse((await host.service.detail(started.id)).results.find(item => item.nodeId === joinNode.id)!.json)).toMatchObject({
    result: { left: { approved: true, comment: 'Left approved' }, right: { approved: true, comment: 'Right approved' } },
  })
  expect(arrived).toHaveLength(2)
})

it('fails fast on one branch, interrupts a sibling read, and resumes both through a branch retry', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-parallel-retry-'))
  const host = await openHost(join(dir, 'runs.sqlite'), { maxConcurrentSteps: 2 })
  const rightStarted = Promise.withResolvers<undefined>()
  onTestFinished(async () => { rightStarted.resolve(undefined); await host.close(); await rm(dir, { recursive: true, force: true }) })
  let fail = true
  let aborted = 0
  const calls: string[] = []
  host.ctx.workflowActions.register({ ...sampleAction, id: 'fixture.parallel', sideEffect: 'read', replayOnRestart: true,
    execute: async (input, { signal }) => {
      const { branch } = input as { branch: string }
      calls.push(branch)
      if (branch === 'left' && fail) { await rightStarted.promise; fail = false; throw new Error('BRANCH_FAILED') }
      if (branch === 'right' && !aborted) {
        rightStarted.resolve(undefined)
        await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { aborted++; resolve() }, { once: true }) })
      }
      return { result: branch }
    } })
  const { draft, left, right, leftReview, joinNode } = parallelFixture()
  const start = () => host.service.start({ requestId: randomUUID(), draftJson: serializeDraft(draft), inputJson: '{}' })
  const running = await start()
  await expect.poll(() => aborted).toBe(1)
  const failure = (await host.service.detail(running.id)).items.find(item => item.nodeId === left.id)!
  expect(failure).toMatchObject({ status: 'failed', branchId: 'left' })
  await host.service.retryStep(running.id, failure.id, {})
  await expect.poll(async () => (await host.service.detail(running.id)).items.filter(item => item.kind === 'human')).toHaveLength(2)
  const gates = (await host.service.detail(running.id)).items
  await Promise.all(gates.map(item => host.service.review(running.id, item.id, true)))
  await expect.poll(async () => (await host.service.detail(running.id)).status).toBe('completed')
  expect(calls.sort()).toEqual(['left', 'left', 'right', 'right'])
  leftReview.rejectAction = 'rework'
  leftReview.rejectTargetNodeId = right.id
  await expect(start()).rejects.toThrow('WORKFLOW_REWORK_CROSSES_PARALLEL')
  leftReview.rejectAction = undefined
  right.next = leftReview.id
  left.source = ''
  leftReview.source = ''
  const end = draft.nodes.find(node => node.kind === 'end')!
  joinNode.next = end.id
  await expect(start()).rejects.toThrow(/WORKFLOW_PARALLEL_STRUCTURE_INVALID|INVALID_DRAFT/u)
})

it('pins loop children per item, requires parent and child approval for writes, and cascades cancellation', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-child-loop-'))
  const host = await openHost(join(dir, 'runs.sqlite'), { maxConcurrentSteps: 1 })
  onTestFinished(async () => { await host.close(); await rm(dir, { recursive: true, force: true }) })
  const write = vi.fn((input: unknown) => ({ result: input }))
  host.ctx.workflowActions.register({ ...sampleAction, id: 'fixture.loop.write', sideEffect: 'write',
    replayOnRestart: false, execute: write })
  const child = sampleWorkflow('per-item-child', 'fixture.loop.write', true)
  child.inputs = [{ name: 'title', description: '', type: 'string', required: true }]
  child.nodes[2]!.paramsJson = ''
  child.nodes[2]!.bindingsJson = '{"title":"{{inputs.title}}"}'
  const childPub = await publish(host.service, child)
  const config = await pluginPolicy(host.service, childPub.id, { allowSubworkflow: true })
  const draft = createTemplate('per-item-parent', 'Parent loop', 'Runs a reviewed child per item', [
    { kind: 'start', name: 'Start' }, { kind: 'human', name: 'Review parent', role: 'Owner' },
    { kind: 'action', name: 'Load test items', action: 'core.echo' },
    { kind: 'foreach', name: 'Each child', action: 'subworkflow.' + config.slug },
    { kind: 'end', name: 'End' },
  ])
  const [, parentReview, read, loop] = draft.nodes
  read!.paramsJson = '{"items":[{"title":"first"},{"title":"second"}]}'
  Object.assign(loop!, { bodyKind: 'action', itemsSource: { from: 'node', nodeId: read!.id, path: ['result', 'items'] },
    itemBindingsJson: '{"title":"{{item.title}}"}' })
  const request = { nodeId: loop!.id, sampleJson: '{}', draftJson: serializeDraft(draft) }
  await expect(host.service.testNode(request)).rejects.toThrow(/WORKFLOW_(NODE_TEST_UNSUPPORTED|NODE_TEST_WRITE_FORBIDDEN)/u)
  const withoutReview = parseDraft(serializeDraft(draft))
  withoutReview.nodes = withoutReview.nodes.filter(node => node.id !== parentReview!.id)
  withoutReview.nodes[0]!.next = read!.id
  withoutReview.nodes[1]!.source = ''
  await expect(host.service.start({ requestId: randomUUID(), draftJson: serializeDraft(withoutReview), inputJson: '{}' }))
    .rejects.toThrow('WORKFLOW_WRITE_APPROVAL_REQUIRED')
  const parent = await publish(host.service, draft)
  const start = () => host.service.startPublished({ id: parent.id, version: 1, requestId: randomUUID(), inputJson: '{}' })
  const activeChild = async (id: ProcessId, oldId?: ProcessId) => {
    await expect.poll(async () => {
      const childId = (await host.service.detail(id)).childRunId
      return !!childId && childId !== oldId
    }).toBe(true)
    return (await host.service.detail(id)).childRunId!
  }
  const first = await start()
  await host.service.review(first.id, (await gate(host.service, first.id, 'human')).id, true)
  const beforeCancel = await activeChild(first.id)
  await gate(host.service, beforeCancel, 'human')
  await host.service.cancel(first.id)
  expect((await host.service.detail(beforeCancel)).status).toBe('canceled')
  expect(write).not.toHaveBeenCalled()

  const run = await start()
  await host.service.review(run.id, (await gate(host.service, run.id, 'human')).id, true)
  const a = await activeChild(run.id)
  const aReview = await gate(host.service, a, 'human')
  expect(write).not.toHaveBeenCalled()
  await host.service.review(a, aReview.id, true)
  const nextId = await activeChild(run.id, a)
  await host.service.review(nextId, (await gate(host.service, nextId, 'human')).id, true)
  await expect.poll(async () => (await host.service.detail(run.id)).status).toBe('completed')
  const detail = await host.service.detail(run.id)
  expect(write.mock.calls.map(([input]) => input)).toEqual([{ title: 'first' }, { title: 'second' }])
  expect(JSON.parse(detail.results.find(row => row.nodeId === loop!.id)!.json)).toMatchObject({
    result: [{ result: { title: 'first' } }, { result: { title: 'second' } }], succeeded: 2, failed: 0,
  })
})

it('lets a wait-all sibling finish and stops a too-large join without looping', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-wait-all-'))
  const host = await openHost(join(dir, 'runs.sqlite'))
  onTestFinished(async () => { await host.close(); await rm(dir, { recursive: true, force: true }) })
  const { draft, left, right, leftReview, rightReview, joinNode } = parallelFixture()
  joinNode.onBranchError = 'wait_all'
  let fail = true
  let produceLarge = false
  const calls: string[] = []
  host.ctx.workflowActions.register({ ...sampleAction, id: 'fixture.parallel', sideEffect: 'read', replayOnRestart: true,
    execute: (input) => {
      const branch = (input as { branch: string }).branch
      calls.push(branch)
      if (branch === 'left' && fail) { fail = false; throw new Error('WAIT_ALL_BRANCH_FAILED') }
      return { result: produceLarge ? 'x'.repeat(160 * 1024) : branch }
    } })
  const start = () => host.service.start({ requestId: randomUUID(), draftJson: serializeDraft(draft), inputJson: '{}' })
  const run = await start()
  await expect.poll(async () => (await host.service.detail(run.id)).items.map(item => item.nodeId).sort())
    .toEqual([left.id, rightReview.id].sort())
  const items = (await host.service.detail(run.id)).items
  const failed = items.find(item => item.nodeId === left.id)!
  await host.service.review(run.id, items.find(item => item.nodeId === rightReview.id)!.id, true)
  await host.service.retryStep(run.id, failed.id, {})
  const next = await gate(host.service, run.id, 'human')
  expect(next.nodeId).toBe(leftReview.id)
  await host.service.review(run.id, next.id, true)
  await expect.poll(async () => (await host.service.detail(run.id)).status).toBe('completed')
  expect(calls.filter(branch => branch === 'right')).toHaveLength(1)

  produceLarge = true
  for (const branch of [left, right]) branch.next = joinNode.id
  draft.nodes = draft.nodes.filter(node => node.kind !== 'human')
  const large = await start()
  await expect.poll(async () => (await host.service.detail(large.id)).items[0]?.error).toBe('WORKFLOW_OUTPUT_TOO_LARGE')
  expect(await host.service.health()).toMatchObject({ connected: true })
  await host.service.cancel(large.id)
  expect((await host.service.detail(large.id)).status).toBe('canceled')
})


it('retains the latest 2,000 workflow origins in addition to active runs', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-origin-retention-'))
  const path = join(dir, 'runs.sqlite')
  const seed = new Context()
  try {
    await useSqlite(seed, path)
    const active = checkpoint(9999, { nodeId: 'engine-check-2', state: 'waiting' })
    await seedRuns(seed, [active])
    const domain = await seed.storageDomain.open(triggerDomain)
    try {
      const origins = domain.table('origins')
      await origins.put(active.id, { tenantId: 'test', triggerId: 'fixture', source: 'schedule' })
      for (let index = 0; index <= 2001; index++) {
        await origins.put('history-' + String(index), { tenantId: 'test', triggerId: 'fixture', source: 'schedule', createdAt: index + 1 })
      }
      await origins.put('other-tenant', { tenantId: 'other', triggerId: 'fixture', source: 'schedule', createdAt: 1 })
    } finally { await domain.close() }
  } finally { await seed.fiber.dispose() }
  onTestFinished(async () => { await rm(dir, { recursive: true, force: true }) })
  const host = await openHost(path)
  await host.close()
  const reader = new Context()
  try {
    await useSqlite(reader, path)
    const domain = await reader.storageDomain.open(triggerDomain)
    try {
      const origins = domain.table('origins')
      expect(origins.size).toBe(2002)
      expect(origins.get(checkpoint(9999).id)?.source).toBe('schedule')
      expect(origins.get('history-0')).toBeUndefined()
      expect(origins.get('history-1')).toBeUndefined()
      expect(origins.get('history-2')?.source).toBe('schedule')
      expect(origins.get('other-tenant')?.tenantId).toBe('other')
    } finally { await domain.close() }
  } finally { await reader.fiber.dispose() }
})
