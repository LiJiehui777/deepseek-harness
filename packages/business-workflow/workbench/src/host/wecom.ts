/** Maps bounded workflow actions to official WeCom CLI commands using the registered account. */
import type { Context } from '@deepseek-ai/cordis'
import { workflowCliAccounts } from './cli-accounts.ts'
import { object } from './flowable.ts'
import { WorkflowActionError } from './action-registry.ts'
import { connectorParameterProperties } from '../shared/connector-parameters.ts'

const provider = '@deepseek-ai/dsh-wecom'
const pending = ['proceed'] as const
const maximumResultBytes = 64 * 1024
const fields = ['todo_id', 'title', 'description', 'status', 'user_status', 'success'] as const

const text = { type: 'string' }
const flag = { type: 'boolean' }
const todoSchema = { type: 'object', properties: {
  todo_id: text, title: text, description: text, status: text, user_status: text, success: flag,
  deadline: { type: 'object', properties: { type: text, value: text } },
} }

function pick(row: Record<string, unknown>, keys: readonly string[]) {
  return Object.fromEntries(keys.flatMap((key) => {
    const value = row[key]
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? [[key, value]] : []
  }))
}

function checkedTodo(value: unknown) {
  const row = object(value)
  if (typeof row.todo_id !== 'string' || row.todo_id === '') throw new WorkflowActionError('WECOM_TODOS_INVALID_RESULT')
  return { ...pick(row, fields), ...(row.deadline ? { deadline: pick(object(row.deadline), ['type', 'value']) } : {}) }
}

async function runCli(ctx: Context, args: readonly string[], signal: AbortSignal, errorCode: string) {
  const command = workflowCliAccounts(ctx)?.runRegistered?.(provider, args, signal)
  if (!command) throw new WorkflowActionError('WECOM_TODOS_UNAVAILABLE')
  const output = await command.catch(() => {
    signal.throwIfAborted()
    throw new WorkflowActionError(errorCode)
  })
  signal.throwIfAborted()
  if (output.exitCode !== 0) throw new WorkflowActionError(errorCode)
  return output.stdout
}

async function request(ctx: Context, verb: 'list' | 'get' | 'create', parameters: object, signal: AbortSignal) {
  const error = verb === 'create' ? 'WECOM_TODOS_WRITE_FAILED' : 'WECOM_TODOS_READ_FAILED'
  const output = await runCli(ctx, ['todo', verb, '--json', JSON.stringify(parameters)], signal, error)
  try {
    const page = object(JSON.parse(output) as unknown)
    if ((page.errcode !== undefined && page.errcode !== 0) || page.error) throw new Error()
    const emptyList = verb === 'list' && page.items_count === 0 && page.has_more === false
    const items: unknown = page.items === undefined && emptyList ? [] : page.items
    if (!Array.isArray(items)) throw new Error()
    return { items: items as unknown[], has_more: page.has_more === true,
      next_cursor: typeof page.next_cursor === 'string' ? page.next_cursor.slice(0, 1024) : '' }
  } catch {
    throw new WorkflowActionError('WECOM_TODOS_INVALID_RESULT')
  }
}

function parameter(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) {
    throw new WorkflowActionError('WORKFLOW_ACTION_INPUT_INVALID')
  }
  return value
}

async function readTodos(ctx: Context, input: unknown, signal: AbortSignal) {
  const { cursor, limit = 10 } = object(input)
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new WorkflowActionError('WORKFLOW_ACTION_INPUT_INVALID')
  }
  const query = { page_size: limit, status_filter: pending, ...(cursor === undefined ? {} : { cursor: parameter(cursor, 1024) }) }
  const page = await request(ctx, 'list', { limit, status_filter: pending, ...(query.cursor === undefined ? {} : { cursor: query.cursor }) }, signal)
  const result = { items: page.items.slice(0, limit).map(checkedTodo), has_more: page.has_more, next_cursor: page.next_cursor,
    truncated: page.items.length > limit, reference_only: true }
  while (Buffer.byteLength(JSON.stringify(result)) > maximumResultBytes) {
    result.items.pop()
    result.truncated = true
  }
  return { query, result }
}

async function readTodo(ctx: Context, input: unknown, signal: AbortSignal) {
  const { todo_id } = object(input)
  const id = parameter(todo_id, 256)
  const page = await request(ctx, 'get', { items: [{ todo_id: id }] }, signal)
  const row = object(page.items[0])
  if (row.success !== true || row.todo_id !== id) throw new WorkflowActionError('WECOM_TODOS_READ_FAILED')
  return { result: checkedTodo(row) }
}

async function createTodo(ctx: Context, input: unknown, signal: AbortSignal) {
  const { title, description } = object(input)
  const item = { title: parameter(title, 256), ...(description === undefined ? {} : { description: parameter(description, 4096) }) }
  const status = await runCli(ctx, ['auth', 'show'], signal, 'WECOM_TODOS_UNAVAILABLE')
  if (!/^Status:[ \t]*authorized[ \t]*$/mu.test(status)) throw new WorkflowActionError('WECOM_TODOS_AUTH_REQUIRED')
  const page = await request(ctx, 'create', { items: [item] }, signal)
  const row = object(page.items[0])
  if (row.success !== true || typeof row.todo_id !== 'string' || row.todo_id === '') {
    throw new WorkflowActionError('WECOM_TODOS_WRITE_FAILED')
  }
  return { result: { success: true, todo_id: row.todo_id, title: typeof row.title === 'string' ? row.title : item.title } }
}

/** Register the official connector actions and expose the current account phase to the editor. */
export function registerWecomActions(ctx: Context): void {
  const availability = () => {
    const phase = workflowCliAccounts(ctx)?.registeredAccountPhase?.(provider)
    if (phase === undefined) return { available: false, unavailableReason: 'WECOM_TODOS_UNAVAILABLE' }
    if (phase === 'disconnected' || phase === 'unavailable') return { available: false, unavailableReason: 'WECOM_TODOS_AUTH_REQUIRED' }
    return { available: true }
  }
  const read = { category: 'connector', provider, sideEffect: 'read', replayOnRestart: true, availability } as const
  const result = (fields: object) => ({ type: 'object', properties: { result: fields }, required: ['result'] })
  ctx.workflowActions.register({ ...read, id: 'wecom.todos.list', legacyFlowable: true, defaultParams: {},
    title: { zh: '企业微信 · 读取未完成待办', en: 'WeCom · Read pending todos' },
    description: { zh: '读取一页未完成待办，默认 10 条，最多 20 条，支持分页游标', en: 'Read a page of pending todos. The default is 10 and the maximum is 20.' },
    inputSchema: { type: 'object', properties: connectorParameterProperties('wecom.todos.list'), additionalProperties: false },
    outputSchema: result({ type: 'object', properties: {
      items: { type: 'array', items: todoSchema }, has_more: flag, next_cursor: text, truncated: flag, reference_only: flag,
    } }),
    execute: (input, { signal }) => readTodos(ctx, input, signal),
  })
  ctx.workflowActions.register({ ...read, id: 'wecom.todos.get',
    title: { zh: '企业微信 · 查询待办详情', en: 'WeCom · Read todo details' },
    description: { zh: '按待办 ID 读取详情和当前状态', en: 'Read details and current status by todo ID' },
    inputSchema: { type: 'object', properties: connectorParameterProperties('wecom.todos.get'), required: ['todo_id'], additionalProperties: false },
    outputSchema: result(todoSchema),
    execute: (input, { signal }) => readTodo(ctx, input, signal),
  })
  ctx.workflowActions.register({ ...read, id: 'wecom.todos.create', sideEffect: 'write', replayOnRestart: false,
    title: { zh: '企业微信 · 创建个人待办', en: 'WeCom · Create a personal todo' },
    description: { zh: '以已授权的企微账号创建一条个人待办', en: 'Create one personal todo for the authorized account' },
    inputSchema: { type: 'object', properties: connectorParameterProperties('wecom.todos.create'), required: ['title'], additionalProperties: false },
    outputSchema: result({ type: 'object', properties: { success: flag, todo_id: text, title: text }, required: ['success', 'todo_id', 'title'] }),
    execute: (input, { signal }) => createTodo(ctx, input, signal),
  })
}
