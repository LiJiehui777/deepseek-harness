import { projectToolSchema } from '@deepseek-ai/dsh-tools'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-registry-native'
import { executeOne } from './execute.ts'
/** Fixed tool schemas, executor validation, and registration ownership. */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { registerWorkflowTools } from '../src/host/tools.ts'
import { bridgePluginTools, pluginToolActionId } from '../src/host/plugin-tools.ts'
import { WorkflowActionRegistry } from '../src/host/action-registry.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ProcessDetail, ProcessId, WorkflowChoice } from '../src/shared/runtime.ts'

it('pins model-visible schemas, rejects missing identity and unknown fields, and unregisters on unload', async () => {
  const ctx = new Context()
  const invoked = vi.fn(() => Promise.reject(new Error('operation must not be reached')))
  try {
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(Tools)
    await ctx.plugin(NativeExecutor)
    const fiber = ctx.plugin({ name: 'workflow-tools-test', inject: ['tools'], apply(scope: Context) {
      registerWorkflowTools(scope, { publications: () => [], selection: () => null, start: invoked, detail: invoked, cancel: invoked })
    } })
    await fiber.await()
    await expect(JSON.stringify(ctx.tools.getAll().map(tool => projectToolSchema(tool, false)), null, 2)).toMatchFileSnapshot(join(import.meta.dirname, 'expected/workflow-tools.expected.json'))
    for (const [name, args] of [
      ['business_workflow_list', {}],
      ['business_workflow_start', { workflowId: 'x', version: 1, inputs: {} }],
      ['business_workflow_start', { workflowId: 'x', version: 1, inputs: {}, sessionId: 'forged' }],
      ['business_workflow_status', { runId: 'foreign' }],
      ['business_workflow_cancel', { runId: 'foreign' }],
    ] as const) {
      const result = await executeOne(ctx, { name, arguments: args,
        callId: brandString<ToolCallId>(name), signal: new AbortController().signal })
      expect(result.isError).toBe(true)
    }
    expect(invoked).not.toHaveBeenCalled()
    await fiber.dispose()
    expect(ctx.tools.getAll().map(tool => projectToolSchema(tool, false))).toEqual([])
  } finally { await ctx.fiber.dispose() }
})

it('requires the manually selected version at the executor even without the prompt policy', async () => {
  const ctx = new Context()
  const owner = brandString<SessionId>('ordinary')
  const agent = { id: owner, ctx, session: { header: { id: owner } } } as Agent
  let selection: WorkflowChoice | null = null
  const run: ProcessDetail = { id: brandString<ProcessId>('accepted'), name: 'Review', status: 'running', ownerSessionId: owner,
    startedAt: '', endedAt: '', draftJson: '', inputJson: '{}', workflowId: 'published', workflowVersion: 1,
    completed: [], results: [], items: [] }
  const start = vi.fn(() => Promise.resolve(run))
  try {
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(Tools)
    await ctx.plugin(NativeExecutor)
    registerWorkflowTools(ctx, { publications: () => [], selection: () => selection, start,
      detail: () => Promise.resolve(run), cancel: () => Promise.resolve(run) })
    const request = { agent, name: 'business_workflow_start', arguments: { workflowId: 'published', version: 1, inputs: {} },
      callId: brandString<ToolCallId>('start'), signal: new AbortController().signal }
    const unbound = await executeOne(ctx, request)
    expect(unbound.isError).toBe(true)
    expect(JSON.stringify(unbound)).toContain('WORKFLOW_SELECTION_REQUIRED')
    selection = { id: 'published', version: 2, name: 'Review' }
    const stale = await executeOne(ctx, request)
    expect(stale.isError).toBe(true)
    expect(JSON.stringify(stale)).toContain('WORKFLOW_SELECTION_MISMATCH')
    expect(start).not.toHaveBeenCalled()
    selection = { ...selection, version: 1 }
    const accepted = await executeOne(ctx, request)
    expect(accepted.isError).toBe(false)
    expect(accepted.concludesTurn).toBe(true)
    expect(start).toHaveBeenCalledTimes(1)
  } finally { await ctx.fiber.dispose() }
})

it('requires explicit admission without a plugin inventory and refuses unsafe tool schemas', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(Tools)
    await ctx.plugin(NativeExecutor)
    const registry = new WorkflowActionRegistry(ctx)
    const origin = 'offline-fixture'
    const plugin = ctx.extend({ [Symbol.for('cordis.entry')]: { id: 'fixture:offline', options: { name: origin } } })
    const toolId = (name: string) => pluginToolActionId(origin, origin, name)
    const execute = vi.fn(() => Promise.resolve('fixture result'))
    const register = (name: string, parameters: Record<string, unknown> = {}) => plugin.tools.register({
      name, description: 'Configured fixture tool', parameters, execute,
      output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'fixture result' }] },
    })
    register('fixture_flat', { type: 'object', properties: {
      count: { type: 'integer', minimum: 2, title: 'Row count', default: 3, examples: [2, 4] },
      filter: { type: 'object', default: { access_token: 'fixture-secret' }, examples: [{ value: 'x'.repeat(2048) }, { mode: 'demo' }] },
    }, required: ['count'] })
    register('fixture_unsupported', { type: 'object', unsupportedConstraint: true })
    register('fixture_map', { additionalProperties: { type: 'string' } })
    register('fixture_future', { unevaluatedProperties: { type: 'string' } })
    register('fixture_shorthand', {
      type: { type: 'string', required: true },
      format: { type: 'string', enum: ['summary'], required: true },
      default: { type: 'boolean' },
      properties: { type: 'string' },
      additionalProperties: { type: 'string', required: true },
    })
    register('bash')
    register('mcp__fixture__query')
    register('wf_other')
    register('fixture_hidden')
    bridgePluginTools(ctx, {})
    await Promise.resolve()
    expect(registry.list()).toEqual([])
    bridgePluginTools(ctx, { pluginToolInclude: ['module:' + origin], pluginToolExclude: ['fixture_hidden'],
      pluginToolReadOnlyActions: [toolId('fixture_flat')] })
    await expect.poll(() => registry.list().map(item => item.id))
      .toEqual(['fixture_flat', 'fixture_unsupported', 'fixture_map', 'fixture_future', 'fixture_shorthand'].map(toolId))
    for (const name of ['fixture_unsupported', 'fixture_future']) {
      expect(registry.get(toolId(name))).toMatchObject({
        available: false, sideEffect: 'write', unavailableReason: 'WORKFLOW_PLUGIN_TOOL_SCHEMA_UNSUPPORTED',
      })
    }
    expect(registry.get(toolId('fixture_shorthand'))).toMatchObject({
      available: true, inputSchema: { required: ['type', 'format', 'additionalProperties'],
        properties: { type: { type: 'string' }, properties: { type: 'string' } } },
    })
    expect(registry.get(toolId('fixture_flat'))?.outputSchema).toEqual({
      type: 'object', properties: { result: { type: 'string' } }, required: ['result'],
    })
    expect(registry.get(toolId('fixture_flat'))?.inputSchema.properties).toEqual({
      count: { type: 'integer', title: 'Row count', default: 3, examples: [2, 4] },
      filter: { type: 'object', examples: [{ mode: 'demo' }] },
    })
    const options = { signal: new AbortController().signal }
    await expect(registry.execute(toolId('fixture_unsupported'), {}, options)).rejects.toMatchObject({
      code: 'WORKFLOW_PLUGIN_TOOL_SCHEMA_UNSUPPORTED',
    })
    await expect(registry.execute(toolId('fixture_flat'), { count: 1 }, options)).rejects.toMatchObject({
      code: 'WORKFLOW_ACTION_INPUT_INVALID',
    })
    await expect(registry.execute(toolId('fixture_map'), { unexpected: 1 }, options)).rejects.toMatchObject({
      code: 'WORKFLOW_ACTION_INPUT_INVALID',
    })
    expect(execute).not.toHaveBeenCalled()
    const guard = ctx.tools.guard(() => 'Configured denial')
    await expect(registry.execute(toolId('fixture_flat'), { count: 3 }, options)).rejects.toMatchObject({
      code: 'WORKFLOW_TOOL_DENIED_BY_GUARD',
    })
    expect(execute).not.toHaveBeenCalled()
    guard()
    await expect(registry.execute(toolId('fixture_flat'), { count: 3 }, options)).resolves.toEqual({ result: 'fixture result' })
    await expect(registry.execute(toolId('fixture_shorthand'), { type: 'report', format: 'detail', additionalProperties: 'meta' }, options))
      .rejects.toMatchObject({ code: 'WORKFLOW_ACTION_INPUT_INVALID' })
    await expect(registry.execute(toolId('fixture_shorthand'), { type: 'report', format: 'summary', additionalProperties: 'meta' }, options))
      .resolves.toEqual({ result: 'fixture result' })
    expect(execute).toHaveBeenCalledTimes(2)
  } finally { await ctx.fiber.dispose() }
})

it('projects only eligible tools through the official unscoped root and withdraws stale definitions', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(Tools)
    await ctx.plugin(NativeExecutor)
    for (const name of ['listGlobalRegistrations', 'executeGlobalRegistration']) {
      Object.defineProperty(ctx.tools, name, { value: undefined })
    }
    const registry = new WorkflowActionRegistry(ctx)
    const actionId = (name: string) => pluginToolActionId('host-tools', 'host-tools', name)
    const execute = vi.fn(async () => 'fixture result')
    const read = actionId('factory_status')
    const register = (name: string) => ctx.tools.register({
      name, description: 'Fixture tool', parameters: {}, execute,
      output: { schema: { type: 'string' }, render: () => [] },
    })
    bridgePluginTools(ctx, { pluginToolExclude: ['excluded_fixture'], pluginToolReadOnlyActions: [read] })
    const remove = register('factory_status')
    register('factory_update')
    register('excluded_fixture')
    register('pwsh')
    register('apply_patch')
    register('session_send_message')
    register('mcp__fixture__query')
    await expect.poll(() => registry.list().map(({ id, sideEffect }) => [id, sideEffect])).toEqual([
      [read, 'read'], [actionId('factory_update'), 'write'],
    ])

    const signal = new AbortController().signal
    const guard = ctx.tools.guard(exec => exec.name === 'factory_status' ? 'Deployment policy' : undefined)
    await expect(registry.execute(read, {}, { signal })).rejects.toMatchObject({ code: 'WORKFLOW_PLUGIN_TOOL_FAILED' })
    expect(execute).not.toHaveBeenCalled()
    guard()
    await expect(registry.execute(read, {}, { signal })).resolves.toEqual({ result: 'fixture result' })
    remove()
    await expect(registry.execute(read, {}, { signal })).rejects.toMatchObject({ code: 'CONNECTOR_NOT_CONFIGURED' })
    await expect.poll(() => registry.get(read)).toBeUndefined()
    expect(execute).toHaveBeenCalledTimes(1)
  } finally { await ctx.fiber.dispose() }
})
