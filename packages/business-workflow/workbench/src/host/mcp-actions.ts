/** Makes currently connected managed MCP tools available to the TS workflow engine. */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { McpWorkflowTool } from '@deepseek-ai/dsh-mcp-manager'
import { workflowActionId } from '../shared/action-params.ts'

/** Stable workflow action ID for the exact upstream server and tool names. */
export function mcpWorkflowActionId(server: string, name: string): string {
  const part = /^[a-z0-9][a-z0-9_-]*$/u
  const plain = 'mcp.' + server + '.' + name
  if (part.test(server) && part.test(name) && workflowActionId.test(plain)) return plain
  const key = createHash('sha256').update(JSON.stringify([server, name])).digest('hex').slice(0, 24)
  const label = (server + '.' + name).toLowerCase().replace(/[^a-z0-9._-]/gu, '_').slice(0, 90)
  return 'mcp.qualified.' + label + '.' + key
}

/**
 * Register and withdraw the current MCP generations with the optional manager's lifetime.
 * @param ctx - workbench context.
 * @param readOnlyActions - exact IDs that can be read-only when the server also declares readOnlyHint.
 */
export function bridgeMcpActions(ctx: Context, readOnlyActions: readonly string[]): void {
  const reads = new Set(readOnlyActions)
  ctx.inject(['mcpManager', 'workflowActions'], (scope) => {
    // The official manager can serve MCP without exposing workflow-specific bindings.
    if (typeof scope.mcpManager.workflowTools !== 'function') return
    const active = new Map<string, { tool: McpWorkflowTool; dispose: () => void }>()
    const refresh = () => {
      const current = new Map(scope.mcpManager.workflowTools()
        .map(({ server, tool }) => [mcpWorkflowActionId(server, tool.name), { server, tool }]))
      for (const [id, previous] of active) {
        if (current.get(id)?.tool === previous.tool) continue
        previous.dispose()
        active.delete(id)
      }
      for (const [id, { server, tool }] of current) {
        if (active.has(id)) continue
        const sideEffect = tool.readOnlyHint && reads.has(id) ? 'read' : 'write'
        const title = 'MCP · ' + server + ' · ' + tool.title
        const description = tool.description || title
        const resultSchema = { type: 'object', properties: { result: tool.outputSchema }, required: ['result'] }
        try {
          const dispose = scope.workflowActions.register({
            id, category: 'mcp', provider: server, title: { zh: title, en: title },
            description: { zh: description, en: description }, sideEffect, replayOnRestart: false,
            inputSchema: tool.inputSchema, outputSchema: resultSchema, validateInput: input => tool.acceptsInput(input),
            validateOutput: output => typeof output === 'object' && output !== null && Object.hasOwn(output, 'result'),
            execute: async (input, { signal }) => ({ result: await tool.invoke(input as Record<string, unknown>, signal) }),
          })
          active.set(id, { tool, dispose })
        } catch {
          scope.logger.warn('Workflow action registration failed for %s', id)
        }
      }
    }
    scope.on('mcp-manager/tools-changed', refresh)
    refresh()
  })
}
