/** Owns published workflow settings and the lifetime of each enabled publication's Cordis scope. */
import { createHash } from 'node:crypto'
import type { Context, Fiber } from '@deepseek-ai/cordis'
import type { Domain, DomainSpec } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { isNativeDefinitionId, subworkflowActionPrefix, workflowGraphSchema } from '@deepseek-ai/dsh-business-workflow-core'
import type { WorkflowSideEffect } from '@deepseek-ai/dsh-business-workflow-core'
import { parseDraft } from '../shared/draft.ts'
import { workflowPackagePolicy, type WorkflowPackageDefaults } from '../shared/workflow-packages.ts'
import type { ConfigureWorkflowSubPluginRequest, WorkflowPublication, WorkflowSubPluginView, WorkflowTemplate } from '../shared/runtime.ts'
import type { WorkflowDraft } from '../shared/types.ts'

const exposure = z.enum(['exclusive-session', 'catalog', 'direct-tool'])
const entry = z.object({
  workflowId: z.string().max(128), tenantId: z.string(),
  slug: z.string().regex(/^[a-z][a-z0-9_]{1,47}$/u),
  enabled: z.boolean(), exposure, allowSubworkflow: z.boolean(),
  revision: z.number().int().nonnegative(), updatedAt: z.string(),
}).strict()
type WorkflowSubPluginRecord = z.infer<typeof entry>

/** Keep subplugin settings independent of durable drafts and the publication history. */
export const subPluginSpec = {
  name: 'business_workflow_subplugins', version: 1, tables: { entries: { valueSchema: entry } },
} as const satisfies DomainSpec

export interface PublishedWorkflow {
  publication: WorkflowPublication
  draft: WorkflowDraft
  settings: WorkflowSubPluginRecord
  native: boolean
}

interface HostOptions {
  tenantId: string
  maxDirectTools: number
  nativeAvailable(): boolean
  templates(): WorkflowTemplate[]
  mount(scope: Context, definition: PublishedWorkflow, direct: boolean): void
  onReconcile?(): void
}

interface Mounted {
  fiber: Fiber
  version: number
  revision: number
  direct: boolean
}

function baseSlug(id: string): string {
  const normalized = id.toLowerCase().replace(/[^a-z0-9_]/gu, '_')
  const slug = /^[a-z]/u.test(normalized) ? normalized : 'workflow_' + normalized
  return slug.length < 2 ? slug + '_' : slug.slice(0, 48)
}

/** One independently disposable scope for each active TypeScript publication. */
export class WorkflowSubPluginHost {
  private readonly mounted = new Map<string, Mounted>()

  constructor(private readonly ctx: Context, private readonly domain: Domain<typeof subPluginSpec>,
    private readonly options: HostOptions) {}

  private get entries() { return this.domain.table('entries') }

  private settings(id: string, defaults?: WorkflowPackageDefaults): WorkflowSubPluginRecord {
    const saved = this.entries.get(id)
    if (saved?.tenantId === this.options.tenantId) return saved
    const occupied = [...this.entries.entries()].flatMap(([, value]) =>
      value.tenantId === this.options.tenantId ? [value.slug] : [])
    const base = baseSlug(id)
    const slug = occupied.includes(base) ? base.slice(0, 31) + '_' + createHash('sha256').update(id).digest('hex').slice(0, 16) : base
    return { workflowId: id, tenantId: this.options.tenantId, slug,
      enabled: true, exposure: workflowPackagePolicy(defaults?.exposureMode),
      allowSubworkflow: defaults?.allowSubworkflow ?? false, revision: 0, updatedAt: '' }
  }

  /** The authoritative current publications, including their saved or compatible default policy. */
  published(): PublishedWorkflow[] {
    return this.options.templates().flatMap(({ id, published, managedPackage }) => {
      if (!published) return []
      const native = isNativeDefinitionId(published.definitionId)
      const settings = this.settings(id, managedPackage?.defaults)
      return [{ publication: published, draft: parseDraft(published.draftJson), native,
        settings: native ? settings : { ...settings, exposure: 'exclusive-session', allowSubworkflow: false } }]
    })
  }

  /** Stable action slug after the first operator configuration. */
  slug(id: string): string { return this.settings(id).slug }

  /** Enabled and reusable publications, without consulting their transient connection status. */
  nestable(): Map<string, PublishedWorkflow> {
    return new Map(this.published().flatMap(definition => this.options.nativeAvailable() && definition.native
      && definition.settings.enabled && definition.settings.allowSubworkflow
      ? [[subworkflowActionPrefix + definition.settings.slug, definition] as const] : []))
  }

  private dependencies(definition: PublishedWorkflow): string[] {
    return definition.publication.requiredActions ?? definition.draft.nodes.flatMap(node => node.kind === 'action' ? [node.action] : [])
  }

  /** The published effects are authoritative. Old unknown actions are treated as writes. */
  effect(definition: PublishedWorkflow): WorkflowSideEffect {
    return definition.publication.maxSideEffect
      ?? (this.dependencies(definition).some(id => this.ctx.workflowActions.policy(id)?.sideEffect !== 'read') ? 'write' : 'read')
  }

  private issues(definition: PublishedWorkflow) {
    const missing = new Set<string>(), unavailable = new Set<string>(), seen = new Set<string>()
    const nested = this.nestable()
    const visit = (current: PublishedWorkflow): void => {
      if (seen.has(current.draft.id)) return
      seen.add(current.draft.id)
      for (const id of this.dependencies(current)) {
        if (id.startsWith(subworkflowActionPrefix)) {
          const child = nested.get(id)
          if (child) visit(child)
          else missing.add(id)
        } else {
          const action = this.ctx.workflowActions.get(id)
          if (!action) missing.add(id)
          else if (!action.available || (current.native && current.publication.executionGraphJson === undefined
            && action.sideEffect === 'write')) unavailable.add(id)
        }
      }
      if (current.publication.executionGraphJson !== undefined) {
        try {
          const graph = workflowGraphSchema.parse(JSON.parse(current.publication.executionGraphJson) as unknown)
          for (const node of graph.nodes) {
            if (node.kind !== 'action' && (node.kind !== 'foreach' || node.bodyKind !== 'action')) continue
            const action = node.action
            if (!action) continue
            const child = nested.get(action)
            const effect = child ? this.effect(child) : this.ctx.workflowActions.policy(action)?.sideEffect
            if (effect && effect !== (node.sideEffect ?? 'read')) unavailable.add(action)
          }
        } catch {
          unavailable.add(current.settings.workflowId)
        }
      }
    }
    visit(definition)
    return { missingActions: [...missing].sort(), unavailableActions: [...unavailable].sort() }
  }

  /** Dependencies use the saved publication identity instead of current draft edits. */
  view(definition: PublishedWorkflow): WorkflowSubPluginView {
    const { draft, publication, settings, native } = definition
    const { workflowId, slug, enabled, exposure: mode, allowSubworkflow, revision, updatedAt } = settings
    const { missingActions, unavailableActions } = this.issues(definition)
    return { workflowId, slug, enabled, exposure: mode, allowSubworkflow, revision, updatedAt,
      name: draft.name, version: publication.version, native,
      ...(this.mounted.get(workflowId)?.direct ? { directTool: 'wf_' + slug } : {}),
      ready: enabled && (!native || this.options.nativeAvailable()) && !missingActions.length && !unavailableActions.length,
      missingActions, unavailableActions, maxSideEffect: this.effect(definition) }
  }

  list(): WorkflowSubPluginView[] { return this.published().map(definition => this.view(definition)) }

  /** Ordinary chat can discover a publication only when the operator opted in. */
  canCollaborate(definition: PublishedWorkflow): boolean {
    return definition.native && this.options.nativeAvailable() && definition.settings.enabled
      && definition.settings.exposure !== 'exclusive-session'
  }

  /** Whether the public role can expose the catalog starter at all. */
  hasCollaborativePublications(): boolean { return this.published().some(definition => this.canCollaborate(definition)) }

  /** Apply one local operator's optimistic update. The owning workbench serializes catalog mutations. */
  async configure(request: ConfigureWorkflowSubPluginRequest): Promise<WorkflowSubPluginView> {
    const published = this.published()
    const definition = published.find(item => item.settings.workflowId === request.workflowId)
    if (!definition) throw new Error('WORKFLOW_PUBLICATION_NOT_CURRENT')
    const { settings } = definition
    if (settings.revision !== request.expectedRevision) throw new Error('WORKFLOW_SUBPLUGIN_REVISION_CONFLICT')
    const configured = entry.parse({ ...settings, enabled: request.enabled, exposure: request.exposure,
      allowSubworkflow: request.allowSubworkflow, revision: settings.revision + 1, updatedAt: new Date().toISOString() })
    this.assertSettings(configured, definition.native, published)
    await this.entries.put(configured.workflowId, configured)
    await this.reconcile()
    return this.view({ ...definition, settings: configured })
  }

  /**
   * Read the operator's package policy even when the workflow is unpublished.
   * @param template - owned managed template.
   * @returns saved or initial exposure settings.
   */
  packageSettings(template: WorkflowTemplate): Pick<WorkflowSubPluginRecord, 'enabled' | 'exposure' | 'allowSubworkflow'> {
    const { enabled, exposure, allowSubworkflow } = this.settings(template.id, template.managedPackage?.defaults)
    return { enabled, exposure, allowSubworkflow }
  }

  /**
   * Validate the effective policy before persisting a package's first publication.
   * @param template - candidate managed publication.
   */
  assertPackagePolicy(template: WorkflowTemplate): void {
    const settings = this.settings(template.id, template.managedPackage?.defaults)
    const native = !!template.published && isNativeDefinitionId(template.published.definitionId)
    this.assertSettings({ ...settings, enabled: true }, native, this.published())
  }

  private assertSettings(settings: WorkflowSubPluginRecord, native: boolean, published: PublishedWorkflow[]): void {
    if ((!native || !this.options.nativeAvailable()) && (settings.exposure !== 'exclusive-session' || settings.allowSubworkflow)) {
      throw new Error('WORKFLOW_ACTION_REQUIRES_TYPESCRIPT')
    }
    if (settings.enabled && settings.exposure === 'direct-tool') {
      const other = published.filter(item => item.native && item.settings.workflowId !== settings.workflowId
        && item.settings.enabled && item.settings.exposure === 'direct-tool').length
      if (other >= this.options.maxDirectTools) throw new Error('WORKFLOW_DIRECT_TOOL_LIMIT')
      if (this.mounted.get(settings.workflowId)?.direct !== true && this.ctx.tools.get('wf_' + settings.slug)) {
        throw new Error('WORKFLOW_DIRECT_TOOL_NAME_IN_USE')
      }
    }
    if ([...this.entries.entries()].some(([id, value]) => id !== settings.workflowId
        && value.tenantId === settings.tenantId && value.slug === settings.slug)) throw new Error('WORKFLOW_SUBPLUGIN_SLUG_CONFLICT')
  }

  /** Remove stored settings for a deleted template in this deployment. */
  async remove(id: string): Promise<void> {
    if (this.entries.get(id)?.tenantId === this.options.tenantId) await this.entries.delete(id)
  }

  /**
   * Replace only scopes whose version or policy changed. Durable running instances are owned by the executor.
   * @returns after the current publication scopes are mounted.
   */
  async reconcile(): Promise<void> {
    const enabled = this.options.nativeAvailable() ? this.published().filter(item => item.native && item.settings.enabled) : []
    const direct = new Set(enabled.filter(item => item.settings.exposure === 'direct-tool')
      .slice(0, this.options.maxDirectTools).map(item => item.settings.workflowId))
    const next = new Map(enabled.map(definition => [definition.settings.workflowId, definition]))
    for (const [id, previous] of this.mounted) {
      const definition = next.get(id)
      if (definition?.publication.version === previous.version && definition.settings.revision === previous.revision
        && direct.has(id) === previous.direct) continue
      await previous.fiber.dispose()
      this.mounted.delete(id)
    }
    for (const [id, definition] of next) {
      if (this.mounted.has(id)) continue
      const name = 'wf_' + definition.settings.slug
      const expose = direct.has(id) && !this.ctx.tools.get(name)
      const fiber = this.ctx.plugin({ name: 'business-workflow:' + definition.settings.slug,
        apply: (scope) => { this.options.mount(scope, definition, expose) } })
      try {
        await fiber.await()
        this.mounted.set(id, { fiber, version: definition.publication.version, revision: definition.settings.revision, direct: expose })
      } catch (error) {
        await fiber.dispose()
        throw error
      }
    }
    this.options.onReconcile?.()
  }

  /** Release scopes before closing their settings domain. */
  async close(): Promise<void> {
    try { await Promise.all([...this.mounted.values()].map(value => value.fiber.dispose())) }
    finally { this.mounted.clear(); await this.domain.close() }
  }
}
