/** Registration and live dependency health for content plugins. */
import { Context, Service } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { normalizeWorkflowPackage, type WorkflowPackageContent, type WorkflowPackageRegistration } from '../shared/workflow-packages.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Installed business workflow content supplied by plugins. */
    workflowPackages: WorkflowPackageRegistry
  }
  interface Events {
    /**
     * A workflow package entered or left the catalog.
     * @mode emit
     */
    'workflow-packages/changed'(): void
  }
}

/** Coded rejection of an invalid or inaccessible workflow package operation. */
export class WorkflowPackageError extends HarnessError {
  constructor(code: string, options?: ErrorOptions) { super(code, code, options) }
}

type Definition = ReturnType<typeof normalizeWorkflowPackage>

/** Tracks installed workflow content for the lifetime of its registering Cordis scope. */
export class WorkflowPackageRegistry extends Service {
  static inject = ['workflowActions']
  private readonly entries = new Map<string, Definition>()

  constructor(ctx: Context) { super(ctx, 'workflowPackages') }

  /**
   * Register content and remove it when the calling plugin unloads.
   * @param pkg - package identity and draft supplied by the caller.
   * @returns disposer for this registration.
   * @throws for invalid content or an id held by another live registration.
   */
  register(pkg: WorkflowPackageRegistration): () => void {
    let definition: Definition
    try { definition = normalizeWorkflowPackage(pkg) }
    catch (cause) { throw new WorkflowPackageError('WORKFLOW_PACKAGE_INVALID', { cause }) }
    const { id } = definition
    const release = this.ctx.effect(() => {
      if (this.entries.has(id)) throw new WorkflowPackageError('WORKFLOW_PACKAGE_ID_IN_USE')
      this.entries.set(id, definition)
      this.ctx.emit('workflow-packages/changed')
      return () => {
        this.entries.delete(id)
        this.ctx.emit('workflow-packages/changed')
      }
    }, 'workflow package: ' + id)
    return () => { void release() }
  }

  /**
   * Check the registered package identity for a managed definition.
   * @param id - registered workflow package id.
   * @param packageName - owner saved on the workflow template.
   * @returns true when the corresponding content is currently mounted.
   */
  has(id: string, packageName: string): boolean {
    return this.entries.get(id)?.packageName === packageName
  }

  /**
   * Read one installed package with current action availability.
   * @param id - registered package workflow id.
   * @returns its detached metadata when installed.
   */
  get(id: string): WorkflowPackageContent | undefined {
    const definition = this.entries.get(id)
    return definition && this.view(definition)
  }

  /**
   * List the current contents of the package registry.
   * @returns installed packages and their current dependency health.
   */
  list(): WorkflowPackageContent[] {
    return [...this.entries.values()].map(definition => this.view(definition))
  }

  private view(definition: Definition): WorkflowPackageContent {
    const missingDependencies = definition.dependencies.flatMap<WorkflowPackageContent['missingDependencies'][number]>((dependency) => {
      const action = this.ctx.workflowActions.get(dependency.actionId)
      if (!action) return [{ ...dependency, status: 'missing' }]
      return action.available ? [] : [{ ...dependency, status: 'unavailable', unavailableReason: action.unavailableReason }]
    })
    return { ...structuredClone(definition), ready: missingDependencies.length === 0, missingDependencies }
  }
}
