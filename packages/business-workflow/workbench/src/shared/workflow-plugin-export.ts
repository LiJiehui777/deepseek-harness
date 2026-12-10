/** Deterministic content-plugin scaffold shared by the browser and CLI. */
import { z } from 'zod'
import { normalizeWorkflowPackage, workflowPackageDefaultsSchema, workflowPackageIdentitySchema,
  type WorkflowPackageDependency, type WorkflowPackageExposure } from './workflow-packages.ts'
import type { WorkflowDraft } from './types.ts'
import { workflowActionIds } from './draft.ts'

/** Published platform dependency for external workflow content. */
export const WORKFLOW_PLATFORM_PACKAGE = '@ztt/dsh-business-workflow'

/** Default Git repository for the intranet plug-in index. */
export const WORKFLOW_PLUGIN_REPOSITORY = 'http://10.1.51.33/ZT-061433/ds-plugin'
const unpinnedCommit = '0'.repeat(40)
const repositoryUrlSchema = z.string().trim().max(2048).transform((text, ctx) => {
  if (text === '') return WORKFLOW_PLUGIN_REPOSITORY
  const url = URL.parse(text)
  if (url && /^https?:\/\/[^/\\]/iu.test(text) && !/[\s\\]/u.test(text)
    && url.username === '' && url.password === '' && !/[?#]/u.test(url.href)) {
    // Format-1 Git sources name a repository with at least two path segments.
    url.pathname = url.pathname.replace(/\/+$/u, '')
    if (/^(?:\/[^/]+){2,}$/u.test(url.pathname) && !/\.(?:tgz|tar\.gz)$/iu.test(url.pathname)) return url.href
  }
  ctx.addIssue({ code: 'custom', message: 'Expected an HTTP or HTTPS Git repository URL without credentials, query or fragment' })
  return z.NEVER
}).default(WORKFLOW_PLUGIN_REPOSITORY)

/** Editable metadata for one exported workflow package. */
export interface WorkflowPluginExportOptions {
  id: string
  packageName: string
  version: string
  directory: string
  dependencies: WorkflowPackageDependency[]
  exposureMode: WorkflowPackageExposure
  allowSubworkflow?: boolean
  tags?: string[]
  commit?: string
  repositoryUrl?: string
}

/** Six text files and their single archive directory. */
export interface WorkflowPluginFiles {
  directory: string
  version: string
  files: Record<string, string>
}

/** Safe identifiers and version fields presented by the export dialog. */
export const workflowPluginExportSchema = workflowPackageIdentitySchema.extend({
  directory: z.string().max(80).regex(/^[a-z0-9][a-z0-9-]*$/u),
  exposureMode: workflowPackageDefaultsSchema.shape.exposureMode,
  commit: z.string().regex(/^(?:[a-f0-9]{40})?$/u).optional(),
  repositoryUrl: repositoryUrlSchema,
})

/**
 * Suggest identifiers, the first release, and required actions from a draft.
 * @param draft - current editor graph.
 * @returns editable package options with a manual exposure default.
 */
export function workflowPluginExportDefaults(draft: WorkflowDraft): WorkflowPluginExportOptions {
  const slugify = (text: string) => text.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/gu, '-')
    .slice(0, 48).replace(/^-+|-+$/gu, '')
  const slug = slugify(draft.name) || slugify(draft.id) || 'workflow'
  return { id: 'ztt.' + slug, packageName: '@ztt/wf-' + slug, version: '1.0.0', directory: 'wf-' + slug,
    dependencies: workflowActionIds(draft).map(actionId => ({ actionId })), exposureMode: 'manual' }
}

function json(value: object): string { return JSON.stringify(value, null, 2) + '\n' }

function readme(
  name: string, description: string, packageName: string, version: string, dependencies: WorkflowPackageDependency[],
): string {
  const requirements = dependencies.map(dep => '- ' + dep.actionId + (dep.pluginHint ? ' · ' + dep.pluginHint : '')).join('\n')
  return [
    '# ' + name, '',
    description, '',
    '请在 DH 中启用工作流平台 ' + WORKFLOW_PLATFORM_PACKAGE + ' 或增强版内置工作台，再安装并启用 ' + packageName + ' v' + version + '。在「工作流 → 我的流程 → 插件市场工作流」查看流程图和依赖，然后启用或复制。', '',
    '## 动作依赖', '',
    requirements || '此流程没有动作依赖。', '',
    '## 上架内网插件广场', '',
    '将此目录提交到插件仓库。在 index-entry.json 的 versions[0].source.commit 填入包含本目录的实际提交号，再复制到索引的 plugins 数组。版本发布时间可填写发布时的 Unix 秒数。', '',
  ].join('\n')
}

/**
 * Generate a complete Cordis workflow bundle and a format-1 market index entry.
 * @param draft - editor graph to package.
 * @param options - package identity, activation defaults and optional Git pin.
 * @returns exactly six validated files without accessing the filesystem.
 */
export function buildWorkflowPlugin(draft: WorkflowDraft, options: WorkflowPluginExportOptions): WorkflowPluginFiles {
  const { id, packageName, version, directory, commit, repositoryUrl } = workflowPluginExportSchema.parse(options)
  const content = normalizeWorkflowPackage({ id, packageName, version, draft,
    ...(options.tags === undefined ? {} : { tags: options.tags }), dependencies: options.dependencies,
    defaults: { exposureMode: options.exposureMode, allowSubworkflow: options.allowSubworkflow },
  })
  const description = content.description || content.title
  const manifest = {
    name: packageName, version, description, type: 'module', main: './index.js',
    exports: { '.': './index.js', './cordis.patch.yml': './cordis.patch.yml', './workflow.json': './workflow.json', './package.json': './package.json' },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    peerDependencies: { '@deepseek-ai/cordis': '>=4.0.4', [WORKFLOW_PLATFORM_PACKAGE]: '>=1.0.0' },
    peerDependenciesMeta: { [WORKFLOW_PLATFORM_PACKAGE]: { optional: true } },
  }
  const settings = JSON.stringify({ id, tags: content.tags, dependencies: content.dependencies, defaults: content.defaults }, null, 2)
  const js = [
    "import { readFileSync } from 'node:fs'", '',
    'export const name = ' + JSON.stringify(directory),
    "export const inject = ['workflowPackages']", '',
    "const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))",
    "const { draft } = JSON.parse(readFileSync(new URL('./workflow.json', import.meta.url), 'utf8'))",
    'const settings = ' + settings, '',
    '/** Register the draft for the lifetime of this plugin. */',
    'export function apply(ctx) {',
    '  ctx.workflowPackages.register({ ...settings, version: pkg.version, packageName: pkg.name, draft })',
    '}', '',
  ].join('\n')
  const market = {
    name: packageName, title: { en: content.title, 'zh-cn': content.title },
    description: { en: description + '\n\nWorkflow platform: ' + WORKFLOW_PLATFORM_PACKAGE,
      'zh-cn': description + '\n\n工作流平台：' + WORKFLOW_PLATFORM_PACKAGE },
    repository: { url: repositoryUrl, directory },
    metadata: { category: 'workflow', keywords: content.tags, labels: [] },
    versions: [{ version, publishTimestamp: 0, source: { type: 'git', url: repositoryUrl, path: directory, commit: commit || unpinnedCommit },
      engines: { dsh: '>=0.2.3-alpha.3' } }],
  }
  return { directory, version, files: {
    'package.json': json(manifest),
    'cordis.patch.yml': '- insert:\n    - id: ' + JSON.stringify(directory) + '\n      name: ' + JSON.stringify(packageName) + '\n',
    'index.js': js,
    'workflow.json': content.draftJson + '\n',
    'README.zh.md': readme(content.title, description, packageName, version, content.dependencies),
    'index-entry.json': json(market),
  } }
}
