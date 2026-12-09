/** Localized annotations for the official connector action fields. */
import type { WorkflowActionText } from '@deepseek-ai/dsh-business-workflow-core'

interface ParameterAnnotation {
  type: 'integer' | 'string'
  title: WorkflowActionText
  description: WorkflowActionText
  default?: number
  examples?: readonly (string | WorkflowActionText)[]
}

const pagination = {
  limit: {
    type: 'integer', default: 10,
    title: { zh: '每页条数', en: 'Page size' },
    description: { zh: '每次读取 1–20 条，留空时读取 10 条', en: 'Read 1–20 items per request. Leave blank to read 10.' },
  },
  cursor: {
    type: 'string',
    title: { zh: '分页游标', en: 'Page cursor' },
    description: { zh: '首页留空。读取下一页时使用上次返回的 next_cursor', en: 'Leave blank for the first page. Use the previous next_cursor for the next page.' },
  },
} satisfies Record<string, ParameterAnnotation>

/** Parameter annotations indexed by action ID and the exact wire field name. */
export const connectorParameters: Readonly<Record<string, Readonly<Record<string, ParameterAnnotation>> | undefined>> = {
  'wecom.todos.list': pagination,
  'wecom.todos.get': {
    todo_id: { type: 'string', title: { zh: '待办 ID', en: 'Todo ID' }, examples: ['todo_001'],
      description: { zh: '填写待办 ID，或引用上游待办列表中的 todo_id', en: 'Enter the todo ID or reference todo_id from an earlier list.' } },
  },
  'wecom.todos.create': {
    title: { type: 'string', title: { zh: '待办标题', en: 'Todo title' },
      examples: [{ zh: '跟进抽检结果', en: 'Follow up on inspection' }],
      description: { zh: '个人待办中显示的标题，最多 256 个字符', en: 'The title shown in the personal todo, up to 256 characters.' } },
    description: { type: 'string', title: { zh: '待办说明', en: 'Todo description' },
      description: { zh: '补充处理要求或参考信息，最多 4096 个字符', en: 'Add instructions or reference information, up to 4096 characters.' } },
  },
  'feishu.tasks.list': pagination,
  'feishu.doc.read': {
    document: { type: 'string', title: { zh: '文档 ID 或链接', en: 'Document ID or link' }, examples: ['DocExample123'],
      description: { zh: '填写可访问的飞书文档 ID，或粘贴文档链接', en: 'Enter an accessible Feishu document ID or link.' } },
  },
  'feishu.tasks.create': {
    summary: { type: 'string', title: { zh: '任务标题', en: 'Task title' },
      examples: [{ zh: '核对车间日报', en: 'Review daily report' }],
      description: { zh: '飞书个人任务中显示的标题', en: 'The title shown in the personal Feishu task.' } },
    description: { type: 'string', title: { zh: '任务说明', en: 'Task description' },
      description: { zh: '补充任务背景和处理要求', en: 'Add task context and instructions.' } },
  },
}

/**
 * Project the connector fields into standard JSON Schema properties.
 * @param action - action ID in the workflow action catalog.
 * @returns editable properties with their default locale annotations.
 */
export function connectorParameterProperties(action: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(connectorParameters[action] ?? {}).map(([name, { title, description, examples, ...field }]) => [
    name, { ...field, title: title.zh, description: description.zh,
      ...(examples && { examples: examples.map(example => typeof example === 'string' ? example : example.zh) }) },
  ]))
}
