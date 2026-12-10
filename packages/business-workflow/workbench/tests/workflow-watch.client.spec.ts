/** Native streams replace idle polling and recover each controller after carrier failure. */
import { brandString } from '@deepseek-ai/dsh-brand'
import { afterEach, expect, it, vi } from 'vitest'
import { EngineController } from '../src/client/engine-controller.ts'
import { ReviewController } from '../src/client/review-controller.ts'
import type { WatchFactory } from '../src/client/remote-watch.ts'
import type { ConversationReviews, ProcessId, WorkbenchChangeFrame } from '../src/shared/runtime.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

const id = brandString<ProcessId>('fixture-run')
const other = brandString<ProcessId>('unrelated-run')
const owner = brandString<SessionId>('fixture-owner')
const ok = <T>(value: T) => ({ ok: true as const, value })

function fakeStream<T>() {
  let receive: (frame: T) => Promise<void>
  let fail: () => void
  const dispose = vi.fn(() => Promise.resolve())
  const watch: WatchFactory<T> = (consume, disconnected) => {
    receive = consume
    fail = disconnected
    return { dispose }
  }
  return { watch, emit: (frame: T) => receive(frame), drop: () => { fail() }, dispose }
}

afterEach(() => { vi.useRealTimers() })

it('refreshes changed run slices and only polls during transport interruption or legacy execution', async () => {
  vi.useFakeTimers()
  const stream = fakeStream<WorkbenchChangeFrame>()
  let engine = 'typescript'
  const api = {
    templates: vi.fn(async () => ok([])), actions: vi.fn(async () => ok([])), subPlugins: vi.fn(async () => ok([])),
    workflowPackages: vi.fn(async () => ok([])),
    health: vi.fn(async () => ok({ connected: true, engine, error: '', version: '', refreshIntervalMs: 1000 })),
    list: vi.fn(async () => ok([{ id }])), detail: vi.fn(async () => ok({ id })),
  }
  const controller = new EngineController(api as never, stream.watch)
  try {
    const initial: WorkbenchChangeFrame = { seq: 1, scopes: ['catalog', 'actions', 'subPlugins', 'workflowPackages', 'runs'], runIds: '*' }
    await stream.emit(initial)
    await vi.advanceTimersByTimeAsync(3000)
    expect(api.list).toHaveBeenCalledTimes(1)
    await stream.emit({ seq: 2, scopes: ['runs'], runIds: [other] })
    expect(api.detail).toHaveBeenCalledTimes(1)
    await stream.emit({ seq: 3, scopes: ['runs'], runIds: [id] })
    expect(api.detail).toHaveBeenCalledTimes(2)
    expect(api.list).toHaveBeenCalledTimes(3)
    expect(api.templates).toHaveBeenCalledTimes(1)
    await stream.emit({ seq: 4, scopes: ['workflowPackages'], runIds: [] })
    expect(api.workflowPackages).toHaveBeenCalledTimes(2)
    expect(api.list).toHaveBeenCalledTimes(3)
    stream.drop()
    await vi.advanceTimersByTimeAsync(2000)
    expect(api.list).toHaveBeenCalledTimes(5)
    await stream.emit(initial)
    await vi.advanceTimersByTimeAsync(3000)
    expect(api.list).toHaveBeenCalledTimes(6)
    engine = 'flowable'
    await stream.emit(initial)
    await vi.advanceTimersByTimeAsync(2000)
    expect(api.list).toHaveBeenCalledTimes(9)
  } finally { await controller.dispose() }
  expect(stream.dispose).toHaveBeenCalledOnce()
})

it('adopts review snapshots without idle reads and suspends its observation as the session closes', async () => {
  vi.useFakeTimers()
  const stream = fakeStream<ConversationReviews>()
  const snapshot = { items: [], following: [], total: 0, refreshIntervalMs: 1000, error: '' }
  const read = vi.fn(async () => ok(snapshot))
  let ready = false
  const controller = new ReviewController({ conversationReviews: read } as never, owner, () => {}, () => ready, stream.watch)
  try {
    controller.syncReadiness()
    await vi.advanceTimersByTimeAsync(3000)
    expect(read).not.toHaveBeenCalled()
    ready = true
    controller.syncReadiness()
    await stream.emit(snapshot)
    await vi.advanceTimersByTimeAsync(3000)
    expect(read).not.toHaveBeenCalled()
    stream.drop()
    await vi.advanceTimersByTimeAsync(1000)
    expect(read).toHaveBeenCalledOnce()
    await stream.emit(snapshot)
    await vi.advanceTimersByTimeAsync(3000)
    expect(read).toHaveBeenCalledOnce()
    ready = false
    controller.syncReadiness()
    await vi.advanceTimersByTimeAsync(2000)
    expect(read).toHaveBeenCalledOnce()
    expect(stream.dispose).toHaveBeenCalledOnce()
  } finally { await controller.dispose() }
})
