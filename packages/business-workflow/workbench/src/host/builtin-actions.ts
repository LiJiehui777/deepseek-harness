/** Existing business actions registered with the workbench Host. */
import type { Context } from '@deepseek-ai/cordis'
import { createDemoTodos } from './demo-todos.ts'

/**
 * Publish the actions that older TS and Flowable templates already use.
 * @param ctx - owning context with the action registry.
 */
export function registerBuiltinActions(ctx: Context): void {
  const local = { category: 'builtin', provider: '@deepseek-ai/dsh-business-workflow-workbench',
    sideEffect: 'read', replayOnRestart: true, legacyFlowable: true } as const
  const result = { type: 'object', properties: { result: {} }, required: ['result'] }
  ctx.workflowActions.register({ ...local, id: 'core.echo', title: { zh: '内置 · 传递输入数据', en: 'Built-in · Pass input data' },
    description: { zh: '返回输入内容', en: 'Return the input unchanged' }, inputSchema: {}, outputSchema: result,
    execute: input => ({ result: input ?? null }),
  })
  ctx.workflowActions.register({ ...local, id: 'demo.wecom.todos', title: { zh: '演示 · 生成模拟企微待办', en: 'Demo · Generate simulated WeCom todos' },
    description: { zh: '生成用于风控演示的模拟待办', en: 'Generate risk-review test data' }, inputSchema: { type: 'string' }, outputSchema: result,
    execute: input => createDemoTodos(input),
  })
}
