import { workflowCliAccounts } from './cli-accounts.ts'
/** Constrained actions using the official Feishu plugin's authorized CLI account. */
import type { Context } from '@deepseek-ai/cordis'
import { WorkflowActionError } from './action-registry.ts'
import { connectorParameterProperties } from '../shared/connector-parameters.ts'

const provider = '@deepseek-ai/dsh-feishu'
const readonlyFailure = 'FEISHU_WORKFLOW_READ_FAILED'
const writeFailure = 'FEISHU_WORKFLOW_WRITE_FAILED'
const authRequired = 'FEISHU_WORKFLOW_AUTH_REQUIRED'
const maxOutputBytes = 64 * 1024
const text = { type: 'string' }

function record(value: unknown, error: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new WorkflowActionError(error)
  return Object.fromEntries(Object.entries(value))
}

function field(value: unknown, limit: number, error = 'WORKFLOW_ACTION_INPUT_INVALID'): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || value.includes('\u0000')) {
    throw new WorkflowActionError(error)
  }
  return value.trim()
}

function connection(ctx: Context) {
  const phase = workflowCliAccounts(ctx)?.registeredAccountPhase?.(provider)
  return phase === 'connected' ? { available: true } : {
    available: false, unavailableReason: phase === undefined ? 'FEISHU_WORKFLOW_UNAVAILABLE' : authRequired,
  }
}

async function cli(ctx: Context, args: readonly string[], signal: AbortSignal, error: string) {
  try {
    const pending = workflowCliAccounts(ctx)?.runRegistered?.(provider, args, signal)
    if (!pending) throw new WorkflowActionError('FEISHU_WORKFLOW_UNAVAILABLE')
    const reply = await pending
    signal.throwIfAborted()
    if (reply.exitCode !== 0 || Buffer.byteLength(reply.stdout, 'utf-8') > 2 * 1024 * 1024) throw new WorkflowActionError(error)
    const value: unknown = JSON.parse(reply.stdout)
    return record(value, error)
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof WorkflowActionError) throw cause
    throw new WorkflowActionError(error)
  }
}

async function data(ctx: Context, args: readonly string[], signal: AbortSignal, error: string) {
  const result = await cli(ctx, args, signal, error)
  if (result.ok !== true && (result.ok !== undefined || result.code !== 0)) throw new WorkflowActionError(error)
  return record(result.data, error)
}

function redact(text: string): string {
  return text.replace(/\b(Bearer|Basic)\s+[^\s"'<>]+/giu, '$1 [redacted]')
    .replace(/\b(access[_-]token|api[_-]key|password|client[_-]secret|refresh[_-]token|cookie)\s*["']?\s*[:=][^\r\n]*/giu,
      '[redacted]')
    .replace(/(https?:\/\/)[^/\s?#<>]+@/giu, '$1')
    .replace(/(https?:\/\/[^\s?#<>]+)\?[^\s)>]+/giu, '$1')
}

function projectTask(value: unknown, defaultTitle: string | undefined, error: string) {
  const task = record(value, error)
  return { guid: field(task.guid, 128, error),
    summary: redact(field(task.summary ?? defaultTitle, 512, error)),
    ...(typeof task.completed_at === 'string' && { completed_at: task.completed_at.slice(0, 32) }) }
}

async function listTasks(ctx: Context, input: unknown, signal: AbortSignal) {
  const { limit = 10, cursor } = record(input, 'WORKFLOW_ACTION_INPUT_INVALID')
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new WorkflowActionError('WORKFLOW_ACTION_INPUT_INVALID')
  }
  const params = { type: 'my_tasks', completed: false, page_size: limit,
    ...(cursor !== undefined && { page_token: field(cursor, 1024) }) }
  const page = await data(ctx, ['task', 'tasks', 'list', '--as', 'user', '--params', JSON.stringify(params), '--format', 'json'], signal,
    readonlyFailure)
  const { items = [], has_more: more, page_token: token } = page
  if (!Array.isArray(items) || typeof more !== 'boolean') throw new WorkflowActionError(readonlyFailure)
  const result = { items: items.slice(0, limit).map(item => projectTask(item, undefined, readonlyFailure)),
    has_more: more, next_cursor: more ? field(token, 1024, readonlyFailure) : '', truncated: items.length > limit }
  while (Buffer.byteLength(JSON.stringify({ result }), 'utf-8') > maxOutputBytes) {
    result.items.pop()
    result.truncated = true
  }
  return { result }
}

function documentTarget(input: unknown): string {
  const value = field(input, 1024)
  if (/^[A-Za-z0-9]{8,160}$/u.test(value)) return value
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port
      && /(^|\.)(feishu\.cn|larksuite\.com|larkoffice\.com)$/iu.test(url.hostname)
      && /^\/(docx|wiki)\/[A-Za-z0-9]{8,160}\/?$/u.test(url.pathname)) return url.origin + url.pathname
  } catch {
    throw new WorkflowActionError('WORKFLOW_ACTION_INPUT_INVALID')
  }
  throw new WorkflowActionError('WORKFLOW_ACTION_INPUT_INVALID')
}

async function readDocument(ctx: Context, input: unknown, signal: AbortSignal) {
  const target = documentTarget(record(input, 'WORKFLOW_ACTION_INPUT_INVALID').document)
  const response = await data(ctx, ['docs', '+fetch', '--doc=' + target, '--doc-format', 'markdown', '--as', 'user'], signal, readonlyFailure)
  const document = record(response.document, readonlyFailure)
  if (typeof document.content !== 'string') throw new WorkflowActionError(readonlyFailure)
  const clean = redact(document.content)
  const result = { document_id: field(document.document_id, 160, readonlyFailure), content: clean, truncated: false }
  const bytes = Buffer.byteLength(JSON.stringify({ result }), 'utf-8')
  if (bytes > maxOutputBytes) {
    const raw = Buffer.from(clean)
    const limit = Math.floor(raw.length * (maxOutputBytes - 512) / bytes)
    result.content = raw.subarray(0, limit).toString('utf-8').replace(/\uFFFD$/u, '')
    while (Buffer.byteLength(JSON.stringify({ result }), 'utf-8') > maxOutputBytes) {
      result.content = result.content.slice(0, Math.floor(result.content.length * 0.8))
    }
    result.truncated = true
  }
  return { result }
}

async function createTask(ctx: Context, input: unknown, signal: AbortSignal, stepKey?: string) {
  const settings = record(input, 'WORKFLOW_ACTION_INPUT_INVALID')
  const summary = field(settings.summary, 256)
  const description = settings.description === undefined ? undefined : field(settings.description, 4096)
  const status = await cli(ctx, ['auth', 'status', '--verify', '--json'], signal, authRequired)
  const user = record(record(status.identities, authRequired).user, authRequired)
  if (user.available !== true || user.verified !== true) throw new WorkflowActionError(authRequired)
  const result = await data(ctx, ['task', '+create', '--as', 'user', '--summary=' + summary,
    ...(description === undefined ? [] : ['--description=' + description]),
    ...(stepKey ? ['--idempotency-key=' + stepKey] : []), '--format', 'json'], signal, writeFailure)
  return { result: projectTask(result, summary, writeFailure) }
}

/**
 * Register a paginated read, a document read, and an approval-gated task create.
 * @param ctx - workbench scope owning action registration and CLI account access.
 */
export function registerFeishuActions(ctx: Context): void {
  const read = { provider, category: 'connector', sideEffect: 'read', replayOnRestart: true, availability: () => connection(ctx) } as const
  const task = { type: 'object', properties: { guid: text, summary: text, completed_at: text }, required: ['guid', 'summary'] }
  const result = (schema: object) => ({ type: 'object', properties: { result: schema }, required: ['result'] })
  ctx.workflowActions.register({ ...read, id: 'feishu.tasks.list', defaultParams: {},
    title: { zh: '飞书 · 读取未完成任务', en: 'Feishu · Read incomplete tasks' },
    description: { zh: '读取当前账号一页未完成任务，每页最多 20 条', en: 'Read up to 20 incomplete tasks for the authorized account' },
    inputSchema: { type: 'object', properties: connectorParameterProperties('feishu.tasks.list'), additionalProperties: false },
    outputSchema: result({ type: 'object', properties: { items: { type: 'array', items: task },
      next_cursor: text, has_more: { type: 'boolean' }, truncated: { type: 'boolean' } }, required: ['items', 'next_cursor', 'has_more'] }),
    execute: (input, { signal }) => listTasks(ctx, input, signal),
  })
  ctx.workflowActions.register({ ...read, id: 'feishu.doc.read',
    title: { zh: '飞书 · 读取文档', en: 'Feishu · Read a document' },
    description: { zh: '按文档编号或链接获取脱敏 Markdown 文本', en: 'Read redacted Markdown by document ID or link' },
    inputSchema: { type: 'object', properties: connectorParameterProperties('feishu.doc.read'), required: ['document'], additionalProperties: false },
    outputSchema: result({ type: 'object', properties: { document_id: text, content: text, truncated: { type: 'boolean' } },
      required: ['document_id', 'content', 'truncated'] }),
    execute: (input, { signal }) => readDocument(ctx, input, signal),
  })
  ctx.workflowActions.register({ ...read, id: 'feishu.tasks.create', sideEffect: 'write', replayOnRestart: false,
    title: { zh: '飞书 · 创建个人任务', en: 'Feishu · Create a personal task' },
    description: { zh: '用当前授权账号创建一条个人任务', en: 'Create a personal task with the authorized account' },
    inputSchema: { type: 'object', properties: connectorParameterProperties('feishu.tasks.create'), required: ['summary'], additionalProperties: false },
    outputSchema: result(task), execute: (input, { signal, stepKey }) => createTask(ctx, input, signal, stepKey),
  })
}
