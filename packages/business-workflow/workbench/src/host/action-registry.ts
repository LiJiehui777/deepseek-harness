/** Registers workflow actions owned by Host plugins and keeps handler functions off the browser API. */
import { Service, type Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { assertSupportedJsonSchema, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { assertWorkflowDataFields, workflowActionId } from '../shared/action-params.ts'
import type { WorkflowActionDescriptor, WorkflowSideEffect } from '@deepseek-ai/dsh-business-workflow-core'

/** Facts supplied by the executor, independent of model and user input parameters. */
export interface WorkflowActionExecution {
  signal: AbortSignal
  runId?: string
  nodeId?: string
  attempt?: number
  stepKey?: string
  idempotencyKey?: string
  sideEffect?: WorkflowSideEffect
  fixedParams?: boolean
  feedback?: { comment: string; count: number } | undefined
}

type Availability = Pick<WorkflowActionDescriptor, 'available' | 'unavailableReason'>
/** Host action descriptor with availability, validators and an execution handler. */
export interface WorkflowActionDefinition extends Omit<WorkflowActionDescriptor, keyof Availability> {
  legacyFlowable?: true
  /** Preserve the default for published templates that did not configure action parameters. */
  defaultParams?: Record<string, unknown>
  /** External providers can reuse their protocol's schema validator. */
  validateInput?: (input: unknown) => boolean
  validateOutput?: (output: unknown) => boolean
  availability?(): Availability
  execute(input: unknown, execution: WorkflowActionExecution): unknown
}

interface Registered {
  readonly definition: WorkflowActionDefinition
  readonly validateInput: (input: unknown) => boolean
  readonly validateOutput: (output: unknown) => boolean
  readonly lifetime: AbortController
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * A workflow action entered or left the Host catalog.
     * @mode emit
     */
    'workflow-actions/changed'(): void
  }
  interface Context {
    /** The live Host action registry of the business workflow workbench. */
    workflowActions: WorkflowActionRegistry
  }
}

/** A public failure safe to store on the instance or show to the operator. */
export class WorkflowActionError extends HarnessError {
  constructor(code: string, options?: ErrorOptions) { super(code, code, options) }
}

function validator(schema: unknown): (value: unknown) => boolean {
  assertSupportedJsonSchema(schema)
  return value => validateJsonSchemaValue(schema, value).length === 0
}

/** Owns action resolution for the workbench and withdraws registrations with their caller. */
export class WorkflowActionRegistry extends Service {
  private readonly entries = new Map<string, Registered>()

  constructor(ctx: Context) { super(ctx, 'workflowActions') }

  /**
   * Register one validated definition for the current caller's effect lifetime.
   * @param definition - schema, execution and recovery declaration.
   * @returns the disposer for this registration.
   */
  register(definition: WorkflowActionDefinition): () => void {
    const { id, sideEffect, replayOnRestart, legacyFlowable } = definition
    if (!workflowActionId.test(id) || (sideEffect === 'write' && (replayOnRestart || legacyFlowable))) {
      throw new WorkflowActionError('WORKFLOW_ACTION_DEFINITION_INVALID')
    }
    const inputSchema = structuredClone(definition.inputSchema)
    const outputSchema = structuredClone(definition.outputSchema)
    const entry: Registered = { definition: { ...definition, inputSchema, outputSchema },
      validateInput: definition.validateInput ?? validator(inputSchema),
      validateOutput: definition.validateOutput ?? validator(outputSchema), lifetime: new AbortController() }
    const dispose = this.ctx.effect(() => {
      if (this.entries.has(id)) throw new WorkflowActionError('WORKFLOW_ACTION_ID_IN_USE')
      this.entries.set(id, entry)
      this.ctx.emit('workflow-actions/changed')
      return () => {
        this.entries.delete(id)
        entry.lifetime.abort()
        this.ctx.emit('workflow-actions/changed')
      }
    }, `workflow action: ${id}`)
    return () => { void dispose() }
  }

  /**
   * Read the execution policy without resolving connector status or copying schemas.
   * @param id - registered action id.
   * @returns the declared effect and restart policy when registered.
   */
  policy(id: string): Pick<WorkflowActionDescriptor, 'sideEffect' | 'replayOnRestart'> | undefined {
    const definition = this.entries.get(id)?.definition
    return definition && { sideEffect: definition.sideEffect, replayOnRestart: definition.replayOnRestart }
  }

  /**
   * Read an action's descriptor and current connector availability.
   * @param id - registered action id.
   * @returns a detached descriptor when the action is registered.
   */
  get(id: string): WorkflowActionDescriptor | undefined {
    const value = this.entries.get(id)?.definition
    if (!value) return undefined
    const { id: key, category, provider, title, description, sideEffect, replayOnRestart, inputSchema, outputSchema } = value
    return structuredClone({ id: key, category, provider, title, description, sideEffect, replayOnRestart,
      inputSchema, outputSchema, ...(value.availability?.() ?? { available: true }) })
  }

  /**
   * List all registered browser descriptors.
   * @returns current action metadata and availability.
   */
  list(): WorkflowActionDescriptor[] {
    return [...this.entries.keys()].flatMap((id) => {
      const action = this.get(id)
      return action ? [action] : []
    })
  }

  /**
   * List the read-only topics of previously published Flowable definitions.
   * @returns ids that support legacy execution.
   */
  legacyIds(): string[] {
    return [...this.entries.values()].filter(entry => entry.definition.legacyFlowable).map(entry => entry.definition.id)
  }

  /**
   * Execute a registered action with input, output and provider lifetime checks.
   * @param id - registered action id.
   * @param input - resolved node parameters.
   * @param execution - caller cancellation and pinned effect.
   * @param legacy - whether to require support for legacy execution.
   * @returns validated provider output.
   */
  async execute(id: string, input: unknown, execution: WorkflowActionExecution, legacy: boolean = false): Promise<unknown> {
    const entry = this.entries.get(id)
    if (!entry || (legacy && !entry.definition.legacyFlowable)) throw new WorkflowActionError('CONNECTOR_NOT_CONFIGURED')
    if (execution.sideEffect !== undefined && entry.definition.sideEffect !== execution.sideEffect) {
      throw new WorkflowActionError('WORKFLOW_ACTION_POLICY_CHANGED')
    }
    const availability = entry.definition.availability?.()
    if (availability?.available === false) {
      throw new WorkflowActionError(availability.unavailableReason ?? 'WORKFLOW_ACTION_UNAVAILABLE')
    }
    const signal = AbortSignal.any([execution.signal, entry.lifetime.signal])
    signal.throwIfAborted()
    const fallback = execution.fixedParams ? undefined : entry.definition.defaultParams
    const parameters = fallback !== undefined && !entry.validateInput(input) ? fallback : input
    assertWorkflowDataFields(parameters)
    if (!entry.validateInput(parameters)) throw new WorkflowActionError('WORKFLOW_ACTION_INPUT_INVALID')
    const output = await entry.definition.execute(parameters, { ...execution, signal })
    signal.throwIfAborted()
    const encoded = JSON.stringify(output) as string | undefined
    if (encoded === undefined) throw new WorkflowActionError('WORKFLOW_ACTION_OUTPUT_INVALID')
    if (Buffer.byteLength(encoded) > 256 * 1024) throw new WorkflowActionError('WORKFLOW_OUTPUT_TOO_LARGE')
    const value: unknown = JSON.parse(encoded)
    assertWorkflowDataFields(value)
    if (!entry.validateOutput(value)) throw new WorkflowActionError('WORKFLOW_ACTION_OUTPUT_INVALID')
    return value
  }
}
