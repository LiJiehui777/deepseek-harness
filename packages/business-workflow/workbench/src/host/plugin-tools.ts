/** Projects admitted Host tool registrations into the native workflow action catalog. */
import { createHash, randomUUID } from 'node:crypto'
import { Ajv } from 'ajv'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { WorkflowGraph } from '@deepseek-ai/dsh-business-workflow-core'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { BundleInfo } from '@deepseek-ai/dsh-plugin-manager/types'
import type {} from '@deepseek-ai/dsh-plugin-manager'
import { parameterSchemaSpecToJsonSchema, ToolNotFoundError } from '@deepseek-ai/dsh-tools'
import type { GlobalToolRegistration, ParameterSchemaSpec, ToolDefinition, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'
import { parseActionParams } from '../shared/action-params.ts'
import { WorkflowActionError, type WorkflowActionExecution, type WorkflowActionRegistry } from './action-registry.ts'

/** Deployable admission and side-effect policies for installed tool registrations. */
export interface PluginToolConfig {
  /** Discovery mode. Installed bundles use the active profile inventory when available. */
  pluginToolsMode?: 'installed-bundles' | 'explicit' | 'off'
  /** Exact bundle names admitted from the inventory. An empty list accepts the profile's eligible bundles. */
  pluginToolTrustedBundles?: string[]
  /** Exact tool names, action IDs, and module selectors used for explicit admission. */
  pluginToolInclude?: string[]
  /** Exact tool names, action IDs, and module selectors excluded from discovery. */
  pluginToolExclude?: string[]
  /** Exact action IDs verified as read-only by the deployment operator. */
  pluginToolReadOnlyActions?: string[]
}

interface Candidate {
  registration: GlobalToolRegistration | ToolDefinition
  definition: ToolDefinition
  provider: string
  title: { zh: string; en: string }
  invoke: (input: unknown, execution: WorkflowActionExecution) => Promise<{ result: unknown }>
}

const systemTools = new Set(['bash', 'shell', 'read', 'write', 'edit', 'glob', 'grep',
  'web_fetch', 'web_search', 'plugin_manager', 'run_code'])
// The official unscoped registry carries no registration origin. Keep its
// system tools out of the workflow catalog even in explicit mode.
const officialSystemTools = new Set(['pwsh', 'apply_patch', 'read_image', 'str_replace_editor', 'lsp',
  'cordis_inspect', 'plugin_market', 'load_workspace_dependencies', 'skill', 'present', 'ask_user_question',
  'get_goal', 'create_goal', 'update_goal', 'list_workspace', 'list_session', 'list_subagent_models',
  'list_agents', 'send_message', 'interrupt_agent', 'wait_agent', 'spawn_agent', 'fork_agent', 'ralph',
  'enter_worktree', 'exit_worktree', 'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'])
const systemPrefix = /^(?:agent|session|subagent|schedule|job|todo|workflow|terminal|user_terminal|timeline|team_task|im|browser)_/iu
const officialProvider = 'host-tools'
const reservedToolPrefix = /^(?:business_workflow_|wf_|mcp__)/iu
const schemaValidator = new Ajv({
  strictSchema: true, strictTypes: false, strictRequired: false, ownProperties: true, addUsedSchema: false,
})
const pluginToolPrefix = 'tool.'
const schemaValuedAssertions = ['additionalItems', 'additionalProperties', 'contains', 'contentSchema', 'if', 'then', 'else',
  'items', 'not', 'propertyNames', 'unevaluatedItems', 'unevaluatedProperties'] as const
const schemaUnsupported = 'WORKFLOW_PLUGIN_TOOL_SCHEMA_UNSUPPORTED'
const timeoutCode = 'WORKFLOW_STEP_TIMED_OUT'
const textField = (text: string): string => (text.split(/\r?\n/u, 1)[0] ?? '').trim().slice(0, 200)

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Derive the action ID from the provider, registering module, and exact tool name.
 * @param provider - the admitted bundle or explicit module name.
 * @param moduleName - Loader module specifier.
 * @param name - exact registered tool name.
 * @returns one bounded, stable workflow action ID.
 */
export function pluginToolActionId(provider: string, moduleName: string, name: string): string {
  const key = createHash('sha256').update(JSON.stringify([provider, moduleName, name])).digest('hex').slice(0, 24)
  const label = (provider + '.' + name).toLowerCase().replace(/[^a-z0-9._-]/gu, '_').slice(0, 98)
  return pluginToolPrefix + label + '.' + key
}

function hasJsonSchemaRoot(raw: Record<string, unknown>): boolean {
  if (typeof raw.type === 'string' || Array.isArray(raw.type) || typeof raw.$schema === 'string' || typeof raw.$ref === 'string'
    || Array.isArray(raw.oneOf) || Array.isArray(raw.anyOf) || Array.isArray(raw.allOf)) return true
  if ([raw.properties, raw.patternProperties, raw.dependentSchemas].some(map =>
    record(map) && Object.values(map).every(value => record(value) || typeof value === 'boolean'))) return true
  // A bare schema-valued assertion has its JSON Schema meaning. A boolean
  // required flag is a per-parameter declaration in the author format.
  return Object.hasOwn(raw, 'const') || schemaValuedAssertions.some((keyword) => {
    const value = raw[keyword]
    return typeof value === 'boolean' || (record(value) && typeof value.required !== 'boolean')
  })
}

function parametersOf(raw: Record<string, unknown>): Record<string, unknown> {
  const fields = Object.values(raw)
  if (!fields.length) return { type: 'object', properties: {}, additionalProperties: false }
  if (hasJsonSchemaRoot(raw)) return structuredClone(raw)
  const shorthand = fields.every(value => record(value) && (typeof value.type === 'string' || Array.isArray(value.oneOf)))
  return shorthand ? { ...parameterSchemaSpecToJsonSchema(raw as ParameterSchemaSpec) } : structuredClone(raw)
}

function parameterAnnotation(name: string, value: unknown): unknown {
  if (value === undefined) return undefined
  try {
    const encoded = JSON.stringify({ [name]: value })
    if (Buffer.byteLength(encoded) <= 1024) return parseActionParams(encoded)?.[name]
  } catch (_unsafeAnnotation) {
    // An invalid display annotation does not invalidate the action's input contract.
    return undefined
  }
  return undefined
}

function parameterFormSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const properties = record(schema.properties) ? schema.properties : {}
  return {
    type: 'object',
    properties: Object.fromEntries(Object.entries(properties).flatMap(([name, field]) => {
      if (!record(field)) return []
      const { type, title, description } = field
      const defaultValue = parameterAnnotation(name, field.default)
      const examples = Array.isArray(field.examples)
        ? field.examples.slice(0, 3).flatMap((value) => {
          const example = parameterAnnotation(name, value)
          return example === undefined ? [] : [example]
        }) : []
      const options: readonly unknown[] = Array.isArray(field.enum) ? field.enum : []
      const choices = options.filter(value => value === null
        || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
      return [[name, {
        ...(typeof type === 'string' && { type }),
        ...(choices.length && choices.length === options.length && { enum: choices }),
        ...(typeof title === 'string' && { title: textField(title) }),
        ...(typeof description === 'string' && { description: textField(description) }),
        ...(defaultValue !== undefined && { default: defaultValue }),
        ...(examples.length > 0 && { examples }),
      }]]
    })),
    required: Array.isArray(schema.required) ? schema.required.filter(name => typeof name === 'string') : [],
  }
}

function inputContract(raw: Record<string, unknown>) {
  const schema = parametersOf(raw)
  const validate = schemaValidator.compile(schema)
  if ('$async' in validate) throw new WorkflowActionError(schemaUnsupported)
  return { inputSchema: parameterFormSchema(schema), validateInput: (input: unknown) => record(input) && validate(input) }
}

function canBridge(name: string): boolean {
  return !systemTools.has(name.toLowerCase()) && !reservedToolPrefix.test(name)
}

function admits(bundle: BundleInfo, trusted: ReadonlySet<string>): boolean {
  return bundle.availability === 'profile' && bundle.installed && bundle.enabled && !bundle.official && !bundle.error
    && (trusted.size === 0 || trusted.has(bundle.name))
}

function matchingBundles(bundles: readonly BundleInfo[], entryId: string, moduleName: string): BundleInfo[] {
  return bundles.filter(bundle => bundle.rows.some(row => row.entryId === entryId && row.moduleName === moduleName))
}

function matches(selected: ReadonlySet<string>, id: string, name: string, moduleName: string): boolean {
  return selected.has(id) || selected.has(name) || selected.has('module:' + moduleName)
}

async function invokeRegistration(ctx: Context, registration: GlobalToolRegistration, input: unknown, execution: WorkflowActionExecution) {
  using limit = deadline(execution.signal, registration.definition.timeoutMs ?? 0, timeoutCode)
  const { result, dispatched } = await ctx.tools.executeGlobalRegistration(registration, {
    callId: brandString<ToolCallId>(execution.stepKey ?? randomUUID()), arguments: input, signal: limit.signal,
  }).catch((error: unknown) => {
    if (error instanceof ToolNotFoundError) throw new WorkflowActionError('CONNECTOR_NOT_CONFIGURED')
    throw new WorkflowActionError('WORKFLOW_PLUGIN_TOOL_FAILED')
  })
  if (timeoutOf(limit.signal, timeoutCode)) throw new WorkflowActionError(timeoutCode)
  execution.signal.throwIfAborted()
  return outcome(result, dispatched)
}

async function invokeHostTool(ctx: Context, definition: ToolDefinition, input: unknown, execution: WorkflowActionExecution) {
  execution.signal.throwIfAborted()
  using limit = deadline(execution.signal, definition.timeoutMs ?? 0, timeoutCode)
  const call = {
    type: 'tool-call' as const, id: brandString<ToolCallId>(execution.stepKey ?? randomUUID()),
    name: definition.name, arguments: JSON.stringify(input),
  }
  // The public executor captures the current definition synchronously before
  // running async policies and verifies it again before dispatch.
  if (ctx.tools.get(definition.name) !== definition) throw new WorkflowActionError('CONNECTOR_NOT_CONFIGURED')
  const batch = await ctx.tools.execute({ calls: [call], signal: limit.signal }).catch((error: unknown) => {
    if (timeoutOf(limit.signal, timeoutCode)) throw new WorkflowActionError(timeoutCode)
    execution.signal.throwIfAborted()
    if (error instanceof ToolNotFoundError) throw new WorkflowActionError('CONNECTOR_NOT_CONFIGURED')
    throw new WorkflowActionError('WORKFLOW_PLUGIN_TOOL_FAILED')
  })
  if (timeoutOf(limit.signal, timeoutCode)) throw new WorkflowActionError(timeoutCode)
  execution.signal.throwIfAborted()
  if (batch.concluded || batch.additionalContexts.length) throw new WorkflowActionError('WORKFLOW_TOOL_REQUIRES_CONVERSATION')
  const result = batch.results[0]?.result
  if (!result) throw new WorkflowActionError('WORKFLOW_PLUGIN_TOOL_FAILED')
  return outcome(result, true)
}

function outcome(result: ToolExecutionResult, dispatched: boolean): { result: unknown } {
  if (!result.isError) {
    if (result.concludesTurn || result.additionalContexts?.length) throw new WorkflowActionError('WORKFLOW_TOOL_REQUIRES_CONVERSATION')
    return { result: result.value }
  }
  const code = result.error.info?.code
  switch (code) {
    case 'UNKNOWN_TOOL': throw new WorkflowActionError('CONNECTOR_NOT_CONFIGURED')
    case 'INVALID_ARGS': throw new WorkflowActionError('WORKFLOW_ACTION_INPUT_INVALID')
    case 'INVALID_TOOL_OUTPUT': throw new WorkflowActionError('WORKFLOW_ACTION_OUTPUT_INVALID')
    case 'TOOL_TIMEOUT': throw new WorkflowActionError(timeoutCode)
    case 'TOOL_CONTEXT_UNAVAILABLE': throw new WorkflowActionError('WORKFLOW_TOOL_REQUIRES_CONVERSATION')
    case 'APPROVAL_UNAVAILABLE': throw new WorkflowActionError('WORKFLOW_TOOL_APPROVAL_UNAVAILABLE')
    default: throw new WorkflowActionError(dispatched ? 'WORKFLOW_PLUGIN_TOOL_FAILED' : 'WORKFLOW_TOOL_DENIED_BY_GUARD')
  }
}

/**
 * Identify a plugin dependency that prevents a new run from starting.
 * @param registry - the current Host action catalog.
 * @param graphs - the top-level and pinned nested execution graphs.
 * @returns the rejection code, or undefined when the plugin dependencies are ready.
 */
export function pluginToolStartIssue(registry: WorkflowActionRegistry, graphs: readonly WorkflowGraph[]): string | undefined {
  for (const graph of graphs) {
    for (const node of graph.nodes) {
      if (node.kind !== 'action' && (node.kind !== 'foreach' || node.bodyKind !== 'action')) continue
      if (!node.action?.startsWith(pluginToolPrefix)) continue
      const action = registry.get(node.action)
      if (!action?.available) return 'WORKFLOW_SUBPLUGIN_DEPENDENCIES_UNAVAILABLE'
      if (action.sideEffect !== node.sideEffect) return 'WORKFLOW_ACTION_POLICY_CHANGED'
    }
  }
  return undefined
}

/**
 * Mirror eligible registrations, withdrawing each action with its registration or bundle.
 * @param ctx - the workbench Host context.
 * @param config - validated deployment policies.
 */
export function bridgePluginTools(ctx: Context, config: PluginToolConfig): void {
  if (config.pluginToolsMode === 'off') return
  const included = new Set(config.pluginToolInclude)
  const excluded = new Set(config.pluginToolExclude)
  const trusted = new Set(config.pluginToolTrustedBundles)
  const reads = new Set(config.pluginToolReadOnlyActions)
  const explicitMode = config.pluginToolsMode === 'explicit'

  ctx.inject(['tools', 'workflowActions'], (scope) => {
    const active = new Map<string, { registration: Candidate['registration']; dispose: () => void }>()
    const hasRegistrationApi = typeof scope.tools.listGlobalRegistrations === 'function'
      && typeof scope.tools.executeGlobalRegistration === 'function'
    let stopped = false
    let dirty = false
    let pending = false
    let registrations: readonly GlobalToolRegistration[] = []

    const candidatesWithOrigins = (bundles: readonly BundleInfo[] | undefined) => {
      const current = new Map<string, Candidate>()
      for (const registration of registrations) {
        const { definition, origin } = registration
        if (!origin || !canBridge(definition.name)) continue
        const owners = bundles === undefined ? [] : matchingBundles(bundles, origin.entryId, origin.moduleName)
        const owner = owners[0]
        if (owners.length > 1 || (owner && !admits(owner, trusted))) continue
        const provider = owner?.name ?? origin.moduleName
        const id = pluginToolActionId(provider, origin.moduleName, definition.name)
        if (matches(excluded, id, definition.name, origin.moduleName)) continue
        if (explicitMode || !owner) {
          if ((!explicitMode && bundles !== undefined) || (!owner && trusted.size > 0)
            || !matches(included, id, definition.name, origin.moduleName)) continue
        }
        const title = owner?.meta?.title ?? provider
        const titleEn = typeof title === 'string' ? title : title.en
        const titleZh = typeof title === 'string' ? title : title.zh ?? title.en
        current.set(id, { registration, definition, provider, title: {
          zh: textField(titleZh) + ' · ' + definition.name, en: textField(titleEn) + ' · ' + definition.name,
        }, invoke: (input, execution) => invokeRegistration(scope, registration, input, execution) })
      }
      return current
    }
    const candidatesFromRoot = () => {
      const current = new Map<string, Candidate>()
      // Bundle trust cannot be established from an originless registry.
      if (trusted.size > 0) return current
      let definitions: readonly ToolDefinition[]
      try {
        definitions = scope.tools.getAll()
      } catch {
        // The root may be absent during startup, reconfiguration, or teardown.
        return current
      }
      for (const definition of definitions) {
        const { name } = definition
        if (!canBridge(name) || officialSystemTools.has(name.toLowerCase()) || systemPrefix.test(name)) continue
        const id = pluginToolActionId(officialProvider, officialProvider, name)
        if (matches(excluded, id, name, officialProvider) || (explicitMode && !matches(included, id, name, officialProvider))) continue
        current.set(id, { registration: definition, definition, provider: officialProvider, title: { zh: name, en: name },
          invoke: (input, execution) => invokeHostTool(scope, definition, input, execution) })
      }
      return current
    }
    const reconcile = (current: ReadonlyMap<string, Candidate>) => {
      for (const [id, old] of active) {
        if (current.get(id)?.registration === old.registration) continue
        active.delete(id)
        old.dispose()
      }
      for (const [id, { registration, definition, provider, title, invoke }] of current) {
        if (active.has(id)) continue
        let validation: ReturnType<typeof inputContract> | undefined
        try { validation = inputContract(definition.parameters) } catch (_unsupportedSchema) {
          // Keep the action visible with a configuration diagnosis and block execution.
        }
        const summary = textField(definition.description)
        try {
          const dispose = scope.workflowActions.register({
            id, category: 'plugin', provider, title, description: { zh: summary || title.zh, en: summary || title.en },
            sideEffect: reads.has(id) ? 'read' : 'write', replayOnRestart: false,
            inputSchema: validation?.inputSchema ?? { type: 'object' },
            ...(validation === undefined
              ? { availability: () => ({ available: false, unavailableReason: schemaUnsupported }) }
              : { validateInput: validation.validateInput }),
            outputSchema: { type: 'object', properties: { result: definition.output.schema }, required: ['result'] },
            execute: invoke,
          })
          active.set(id, { registration, dispose })
        } catch (_registrationRejected) {
          scope.logger.warn('Could not register workflow plugin action %s', id)
        }
      }
    }

    const inventoryIsCurrent = (): boolean => !dirty && !stopped
    const readInventory = async (): Promise<void> => {
      while (dirty && !stopped) {
        dirty = false
        if (!hasRegistrationApi) {
          reconcile(candidatesFromRoot())
          continue
        }
        const manager = scope.get('pluginManager')
        // An unreadable inventory cannot grant access to the default catalog.
        const bundles = await manager?.listBundles().catch(() => {
          scope.logger.warn('Could not read the plugin inventory for workflow actions')
          return []
        })
        if (inventoryIsCurrent()) reconcile(candidatesWithOrigins(bundles))
      }
    }
    const refresh = () => {
      if (stopped) return
      dirty = true
      if (pending) return
      pending = true
      void Promise.resolve().then(readInventory).catch(() => {
        for (const { dispose } of active.values()) dispose()
        active.clear()
        scope.logger.warn('Could not refresh workflow plugin actions')
      }).finally(() => {
        pending = false
        if (dirty) refresh()
      })
    }
    const toolChange = () => {
      if (!hasRegistrationApi) {
        refresh()
        return
      }
      const next = scope.tools.listGlobalRegistrations().filter(registration =>
        registration.origin !== undefined && canBridge(registration.definition.name))
      if (next.length === registrations.length && next.every((registration, index) => registration === registrations[index])) return
      registrations = next
      refresh()
    }
    scope.on('tools/change', toolChange)
    scope.on('plugin-manager/changed', refresh)
    scope.inject(['pluginManager'], () => {
      refresh()
      return refresh
    })
    toolChange()
    return () => {
      stopped = true
      for (const { dispose } of active.values()) dispose()
      active.clear()
    }
  })
}
