/** Normalize the official WeCom CLI page into the saved workflow action's result. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-cli-account'
import { object } from './flowable.ts'

const query = { page_size: 10, status_filter: ['proceed'] } as const
const maximumResultBytes = 64 * 1024
const fields = ['todo_id', 'title', 'description', 'status', 'user_status', 'success'] as const

function pick(row: Record<string, unknown>, keys: readonly string[]) {
  return Object.fromEntries(keys.flatMap((key) => {
    const value = row[key]
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? [[key, value]] : []
  }))
}

/**
 * Run the official connector's one-page pending-todo read.
 * @param ctx - workflow Host with the optional official WeCom plugin.
 * @param signal - current job lifetime.
 * @returns the existing action's bounded reference data and pagination fields.
 */
export async function readWecomTodos(ctx: Context, signal: AbortSignal) {
  const args = ['todo', 'list', '--json', JSON.stringify({ limit: query.page_size, status_filter: query.status_filter })]
  const command = ctx.get('cliAccounts')?.runRegistered('@deepseek-ai/dsh-wecom', args, signal)
  if (!command) throw new Error('WECOM_TODOS_UNAVAILABLE')
  const output = await command.catch(() => {
    signal.throwIfAborted()
    throw new Error('WECOM_TODOS_READ_FAILED')
  })
  signal.throwIfAborted()
  if (output.exitCode !== 0) throw new Error('WECOM_TODOS_READ_FAILED')
  try {
    const decoded: unknown = JSON.parse(output.stdout)
    const page = object(decoded)
    if ((page.errcode !== undefined && page.errcode !== 0) || page.error || !Array.isArray(page.items)) {
      throw new Error('WECOM_TODOS_INVALID_RESULT')
    }
    const rows = page.items as unknown[]
    const items = rows.slice(0, query.page_size).map((value) => {
      const row = object(value)
      if (typeof row.todo_id !== 'string' || row.todo_id === '') throw new Error('WECOM_TODOS_INVALID_RESULT')
      const deadline = row.deadline
      return { ...pick(row, fields), ...(deadline ? { deadline: pick(object(deadline), ['type', 'value']) } : {}) }
    })
    const result = { items, has_more: page.has_more === true, next_cursor: typeof page.next_cursor === 'string' ? page.next_cursor.slice(0, 1024) : '',
      truncated: rows.length > query.page_size, reference_only: true }
    while (Buffer.byteLength(JSON.stringify(result)) > maximumResultBytes) {
      result.items.pop()
      result.truncated = true
    }
    return { query, result }
  } catch {
    throw new Error('WECOM_TODOS_INVALID_RESULT')
  }
}
