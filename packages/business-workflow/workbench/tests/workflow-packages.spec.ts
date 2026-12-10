/** Live package discovery and reproducible workflow export. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import { WorkflowActionRegistry } from '../src/host/action-registry.ts'
import { WorkflowPackageRegistry } from '../src/host/workflow-package-registry.ts'
import { parseDraft } from '../src/shared/draft.ts'
import { buildWorkflowPlugin, WORKFLOW_PLUGIN_REPOSITORY, workflowPluginExportDefaults, workflowPluginExportSchema } from '../src/shared/workflow-plugin-export.ts'
import { zipWorkflowPlugin } from '../src/shared/workflow-plugin-zip.ts'
import { exampleDirectory, exampleId, mountWorkflowExample, readWorkflowZip } from './workflow-package-fixtures.ts'

it('tracks missing and unavailable actions, rejects invalid ownership and releases the Cordis scope', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(WorkflowActionRegistry).await()
    await ctx.plugin(WorkflowPackageRegistry).await()
    const fiber = await mountWorkflowExample(ctx)
    expect(ctx.workflowPackages.get(exampleId)?.missingDependencies.map(row => [row.actionId, row.status, row.pluginHint])).toEqual([
      ['wecom.todos.create', 'missing', '企业微信连接器'], ['wecom.todos.list', 'missing', '企业微信连接器'],
    ])
    let authorized = false
    const definition = {
      category: 'connector', provider: 'fixture', title: { en: 'Fixture', zh: '夹具' },
      description: { en: 'Fixture', zh: '夹具' }, inputSchema: {}, outputSchema: {}, replayOnRestart: false,
      availability: () => ({ available: authorized, unavailableReason: authorized ? '' : 'FIXTURE_AUTH_REQUIRED' }),
      execute: () => ({}),
    } as const
    ctx.workflowActions.register({ ...definition, sideEffect: 'read', id: 'wecom.todos.list' })
    expect(ctx.workflowPackages.get(exampleId)?.missingDependencies[1]).toEqual({
      status: 'unavailable', actionId: 'wecom.todos.list', pluginHint: '企业微信连接器', unavailableReason: 'FIXTURE_AUTH_REQUIRED',
    })
    ctx.workflowActions.register({ ...definition, sideEffect: 'write', id: 'wecom.todos.create' })
    authorized = true
    const content = ctx.workflowPackages.get(exampleId)!
    expect(content.ready).toBe(true)
    const draft = parseDraft(content.draftJson)
    expect(() => ctx.workflowPackages.register({ ...content, draft })).toThrow('WORKFLOW_PACKAGE_ID_IN_USE')
    expect(() => ctx.workflowPackages.register({ ...content, id: '../escape', draft })).toThrow('WORKFLOW_PACKAGE_INVALID')
    expect(() => ctx.workflowPackages.register({ ...content, version: 'latest', draft })).toThrow('WORKFLOW_PACKAGE_INVALID')
    expect(() => ctx.workflowPackages.register({ ...content, packageName: 'x@main', draft })).toThrow('WORKFLOW_PACKAGE_INVALID')
    expect(() => ctx.workflowPackages.register({ ...content, draft: { ...draft, nodes: [] } })).toThrow('WORKFLOW_PACKAGE_INVALID')
    await fiber.dispose()
    expect(ctx.workflowPackages.list()).toEqual([])
  } finally { await ctx.fiber.dispose() }
})

it('reproduces the sample and round-trips all six files and their checksums', async () => {
  const draft = parseDraft(await readFile(join(exampleDirectory, 'workflow.json'), 'utf8'))
  const defaults = workflowPluginExportDefaults(draft)
  const bundle = buildWorkflowPlugin(draft, { ...defaults, id: exampleId, packageName: '@ztt/wf-wecom-triage',
    directory: 'wf-wecom-triage', tags: ['企业微信', '待办', '人工审批'],
    dependencies: defaults.dependencies.map(dep => ({ ...dep, pluginHint: '企业微信连接器' })) })
  expect(Object.keys(bundle.files)).toEqual(['package.json', 'cordis.patch.yml', 'index.js', 'workflow.json', 'README.zh.md', 'index-entry.json'])
  const restored = readWorkflowZip(zipWorkflowPlugin(bundle))
  for (const [filename, content] of Object.entries(bundle.files)) {
    expect(content).toBe(await readFile(join(exampleDirectory, filename), 'utf8'))
    expect(restored['wf-wecom-triage/' + filename]).toBe(content)
  }
  expect(() => buildWorkflowPlugin(draft, { ...defaults, directory: '../outside' })).toThrow()
  expect(() => buildWorkflowPlugin(draft, { ...defaults, commit: 'main' })).toThrow()
  const pinned = buildWorkflowPlugin(draft, { ...defaults, commit: '1'.repeat(40) })
  expect(JSON.parse(pinned.files['index-entry.json']!)).toMatchObject({
    metadata: { category: 'workflow' },
    versions: [{ version: '1.0.0', source: { type: 'git', commit: '1'.repeat(40) } }],
  })
})

it('writes the normalized custom Git location to both index fields and preserves the package directory', async () => {
  const draft = parseDraft(await readFile(join(exampleDirectory, 'workflow.json'), 'utf8'))
  const options = workflowPluginExportDefaults(draft)
  const canonical = 'https://github.com/example/workflows.git'
  const bundle = buildWorkflowPlugin(draft, { ...options, repositoryUrl: '  HTTPS://GitHub.COM/example/workflows.git/  ' })
  expect(JSON.parse(bundle.files['index-entry.json']!)).toMatchObject({
    repository: { url: canonical, directory: options.directory },
    versions: [{ source: { type: 'git', url: canonical, path: options.directory } }],
  })
  for (const input of [undefined, '  ']) {
    expect(workflowPluginExportSchema.shape.repositoryUrl.parse(input)).toBe(WORKFLOW_PLUGIN_REPOSITORY)
  }
  expect(workflowPluginExportSchema.shape.repositoryUrl.parse('http://git.example:8080/org/plugins')).toBe('http://git.example:8080/org/plugins')
})

it.each([
  'relative/repository', 'https:/git.example/org/plugins.git', 'ssh://git@git.example/org/plugins.git',
  'https://user:secret@git.example/org/plugins.git', 'https://git.example/org/plugins.git#branch',
  'https://git.example/org/plugins.git#', 'https://git.example/org/plugins.git?token=secret', 'https://git.example',
])('rejects a repository the market index cannot use (%s)', (repositoryUrl) => {
  expect(workflowPluginExportSchema.shape.repositoryUrl.safeParse(repositoryUrl).success).toBe(false)
})
