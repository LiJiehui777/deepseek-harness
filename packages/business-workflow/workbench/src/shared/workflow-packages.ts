/** Workflow content supplied by an installed Cordis plugin. */
import semver from 'semver'
import { z } from 'zod'
import { workflowActionId } from './action-params.ts'
import { parseDraft, serializeDraft, workflowActionIds } from './draft.ts'
import type { WorkflowDraft } from './types.ts'
import type { WorkflowExposureMode } from './runtime.ts'

/** Initial conversation policy for a package's first publication. */
export type WorkflowPackageExposure = 'manual' | 'auto' | 'direct_tool'

/** Operator settings suggested by the plugin at first activation. */
export interface WorkflowPackageDefaults {
  exposureMode?: WorkflowPackageExposure | undefined
  allowSubworkflow?: boolean | undefined
}

/** An action required by the package and an optional installation hint. */
export interface WorkflowPackageDependency {
  actionId: string
  pluginHint?: string | undefined
}

/** Parsed metadata accepted from a content plugin's Cordis scope. */
export interface WorkflowPackageRegistration {
  id: string
  version: string
  packageName: string
  title?: string
  description?: string
  tags?: string[]
  draft: WorkflowDraft
  dependencies?: WorkflowPackageDependency[]
  defaults?: WorkflowPackageDefaults
}

/** An absent action or one whose provider is currently unable to execute it. */
export interface WorkflowPackageDependencyIssue extends WorkflowPackageDependency {
  status: 'missing' | 'unavailable'
  unavailableReason?: string | undefined
}

/** Installed content and its current action availability. */
export interface WorkflowPackageContent {
  id: string
  version: string
  packageName: string
  title: string
  description: string
  tags: string[]
  draftJson: string
  dependencies: WorkflowPackageDependency[]
  defaults: WorkflowPackageDefaults
  ready: boolean
  missingDependencies: WorkflowPackageDependencyIssue[]
}

/** Stable owner and last applied package release stored with a managed template. */
export interface ManagedWorkflowPackage {
  id: string
  packageName: string
  version: string
  defaults: WorkflowPackageDefaults
}

/** Installed workflow and the local operator's publication state. */
export interface WorkflowPackageView extends WorkflowPackageContent {
  managedTemplateId: string
  workflowVersion: number | null
  publishedPackageVersion: string | null
  updateAvailable: boolean
  enabled: boolean
  exposureMode: WorkflowPackageExposure
  allowSubworkflow: boolean
}

/** Valid id, npm name, and exact SemVer accepted by the package registry and exporter. */
export const workflowPackageIdentitySchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{1,79}$/u),
  packageName: z.string().max(214).regex(/^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/u),
  version: z.string().max(128).regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)*$/u).refine(value => semver.valid(value) !== null),
})

/** Shared metadata validation for first activation settings. */
export const workflowPackageDefaultsSchema = z.object({
  exposureMode: z.enum(['manual', 'auto', 'direct_tool']).optional(),
  allowSubworkflow: z.boolean().optional(),
}).strict()

/** Durable metadata schema for an optional managed template owner. */
export const managedWorkflowPackageSchema = workflowPackageIdentitySchema.extend({
  defaults: workflowPackageDefaultsSchema,
}).strict()

const metadataSchema = workflowPackageIdentitySchema.extend({
  title: z.string().trim().min(1).max(256).optional(),
  description: z.string().trim().max(4096).optional(),
  tags: z.array(z.string().trim().min(1).max(48)).max(16).default([]),
  dependencies: z.array(z.object({
    actionId: z.string().regex(workflowActionId),
    pluginHint: z.string().trim().max(256).optional(),
  }).strict()).max(100).default([]),
  defaults: workflowPackageDefaultsSchema.default({}),
})

/**
 * Canonicalize a package manifest and merge declared hints with graph dependencies.
 * @param registration - Cordis content registration to validate.
 * @returns normalized metadata and a detached versioned draft document.
 */
export function normalizeWorkflowPackage(registration: WorkflowPackageRegistration): Omit<WorkflowPackageContent, 'ready' | 'missingDependencies'> {
  const { draft: input, ...config } = registration
  const metadata = metadataSchema.parse(config)
  const draft = parseDraft(serializeDraft(input))
  const dependencies = new Map(workflowActionIds(draft).map(actionId => [actionId, { actionId }]))
  for (const { actionId, pluginHint } of metadata.dependencies) {
    dependencies.set(actionId, { ...dependencies.get(actionId), actionId, ...(pluginHint ? { pluginHint } : {}) })
  }
  const { title = draft.name, description = draft.description, defaults, ...identity } = metadata
  return { ...identity, title, description, defaults: {
    ...(defaults.exposureMode === undefined ? {} : { exposureMode: defaults.exposureMode }),
    ...(defaults.allowSubworkflow === undefined ? {} : { allowSubworkflow: defaults.allowSubworkflow }),
  }, dependencies: [...dependencies.values()], draftJson: serializeDraft(draft) }
}

const exposure: Record<WorkflowPackageExposure, WorkflowExposureMode> = {
  manual: 'exclusive-session', auto: 'catalog', direct_tool: 'direct-tool',
}
const packageExposure: Record<WorkflowExposureMode, WorkflowPackageExposure> = {
  'exclusive-session': 'manual', catalog: 'auto', 'direct-tool': 'direct_tool',
}

/**
 * Translate the package setting to the workbench's publication policy.
 * @param mode - suggested package exposure, defaulting to manual selection.
 * @returns matching workbench exposure mode.
 */
export function workflowPackagePolicy(mode: WorkflowPackageExposure = 'manual'): WorkflowExposureMode {
  return exposure[mode]
}

/**
 * Translate a published workflow's current policy to the package view.
 * @param mode - effective workbench policy.
 * @returns package exposure mode.
 */
export function workflowPackageExposure(mode: WorkflowExposureMode): WorkflowPackageExposure {
  return packageExposure[mode]
}
