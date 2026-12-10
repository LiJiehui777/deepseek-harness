/** Mounted sample package tested against the built DH workbench. */
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LlmAdapter, type GenerateOptions, type LlmModelInfo, type LlmProviderInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { chromium } from 'playwright'
import { expect, it, vi } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode } from '../../../../apps/web/tests/scaffold.ts'
import { parseDraft } from '../src/shared/draft.ts'
import { exampleId, mountWorkflowExample, readWorkflowZip, writeWorkflowExampleUpgrade } from './workflow-package-fixtures.ts'
import { workflowOverlay } from './workflow-web-overlay.ts'

const MODE = webSnapshotMode()
const modelId = 'package-triage-fixture'

class TriageModel extends LlmAdapter {
  override providerInfo(id: string): LlmProviderInfo { return { id, name: 'Triage fixture' } }
  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: 'fixture', name: 'Fixture' }])
  }
  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    expect(options.tools ?? []).toEqual([])
    expect(JSON.stringify(options.messages)).toContain('Review the sample document')
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text',
      text: '{"needsFollowUp":true,"title":"Follow up on inspection","description":"Review the sample document"}' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

it.skipIf(MODE === 'record')('activates, upgrades, previews, forks, exports and unloads an actual workflow package', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-workflow-packages-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const overlay = await workflowOverlay(dir, 'dh-package-browser', 'typescript', modelId)
  const scaffold = await launchWebScaffold({ extraOverlayPath: overlay })
  const browser = await chromium.launch()
  const unregister = scaffold.ctx.llm.registerAdapter([modelId], new TriageModel())
  try {
    const { businessWorkflows: service, cliAccounts } = scaffold.ctx
    const account = vi.spyOn(cliAccounts, 'registeredAccountPhase').mockReturnValue('disconnected')
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN', reducedMotion: 'reduce' })
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl)
    await page.getByRole('button', { name: '工作流', exact: true }).click()
    await page.getByRole('tab', { name: '我的流程', exact: true }).waitFor()
    const first = await mountWorkflowExample(scaffold.ctx)
    const panel = page.locator('[data-business-workflow-view]')
    const selector = '[data-workflow-package="' + exampleId + '"]'
    const card = panel.locator(selector)
    const enable = card.getByRole('button', { name: '一键启用', exact: true })
    const graph = card.getByRole('button', { name: '查看流程图', exact: true })
    await panel.getByRole('heading', { name: '插件市场工作流' }).waitFor()
    await card.getByText('依赖未就绪', { exact: true }).waitFor()
    expect(await card.getByText('企业微信连接器').count()).toBeGreaterThan(0)
    expect(await enable.isDisabled()).toBe(true)
    await expect(service.activateWorkflowPackage(exampleId)).rejects.toThrow('WORKFLOW_PACKAGE_DEPENDENCIES_MISSING')
    await graph.click()
    const preview = page.locator('[data-business-workflow-view="package-preview"]')
    await preview.getByText(/当前为只读模式/u).waitFor()
    await preview.locator('[data-workflow-canvas]').getByRole('button', { name: /人工审批跟进建议/u }).waitFor()
    expect(await preview.getByRole('button', { name: '保存草稿' }).count()).toBe(0)
    expect(await preview.getByRole('button', { name: '删除节点' }).count()).toBe(0)
    await preview.getByRole('button', { name: '返回', exact: true }).click()

    const initiator = vi.spyOn(scaffold.ctx.agents, 'currentInitiator').mockReturnValue({} as never)
    expect(() => service.workflowPackages()).toThrow('WORKFLOW_UI_ACTION_REQUIRED')
    await expect(service.activateWorkflowPackage(exampleId)).rejects.toThrow('WORKFLOW_UI_ACTION_REQUIRED')
    await expect(service.deactivateWorkflowPackage(exampleId)).rejects.toThrow('WORKFLOW_UI_ACTION_REQUIRED')
    await expect(service.forkWorkflowPackage(exampleId)).rejects.toThrow('WORKFLOW_UI_ACTION_REQUIRED')
    initiator.mockRestore()
    account.mockReturnValue('connected')
    let writes = 0
    vi.spyOn(cliAccounts, 'runRegistered').mockImplementation((_provider, args) => {
      if (args[0] === 'auth') return Promise.resolve({ exitCode: 0, stderr: '', stdout: 'Status: authorized\n' })
      const items = args[1] === 'list' ? [{ todo_id: 'sample', title: 'Review the sample document' }]
        : [{ success: true, todo_id: 'follow-up-fixture', title: 'Follow up on inspection' }]
      if (args[1] === 'create') writes++
      return Promise.resolve({ exitCode: 0, stderr: '', stdout: JSON.stringify({ items }) })
    })
    scaffold.ctx.emit('cli-account/phase-changed', '@deepseek-ai/dsh-wecom')
    await card.getByText('依赖就绪', { exact: true }).waitFor()
    await enable.click()
    await card.getByText('已启用 · v1', { exact: true }).waitFor()
    const managed = (await service.templates()).find(item => item.managedPackage?.id === exampleId)!
    expect(managed.published?.definitionId).toMatch(/^ts-v3:/u)
    await expect(service.saveTemplate({ id: managed.id, draftJson: managed.draftJson, expectedRevision: managed.revision }))
      .rejects.toThrow('WORKFLOW_PACKAGE_MANAGED_READONLY')
    await expect(service.deleteTemplate(managed.id, managed.revision)).rejects.toThrow('WORKFLOW_PACKAGE_MANAGED_READONLY')
    const policy = (await service.subPlugins()).find(item => item.workflowId === managed.id)!
    const configured = await service.configureSubPlugin({ workflowId: managed.id, expectedRevision: policy.revision, enabled: true,
      exposure: 'direct-tool', allowSubworkflow: true })
    const tool = configured.directTool
    if (!tool) throw new Error('Expected dedicated workflow tool')
    const start = { id: managed.id, version: 1, inputJson: '{}', requestId: randomUUID() }
    const old = await service.startPublished(start)
    await expect.poll(async () => (await service.detail(old.id)).items[0]?.kind, { timeout: 15_000 }).toBe('human')
    const gate = (await service.detail(old.id)).items[0]!
    expect(writes).toBe(0)

    const upgradePath = join(dir, 'upgrade-package')
    await writeWorkflowExampleUpgrade(upgradePath)
    await first.dispose()
    await card.waitFor({ state: 'detached' })
    await expect.poll(() => scaffold.ctx.tools.get(tool)).toBeUndefined()
    await expect(service.startPublished({ ...start, requestId: randomUUID() })).rejects.toThrow('WORKFLOW_PUBLICATION_NOT_CURRENT')
    const upgrade = await mountWorkflowExample(scaffold.ctx, upgradePath)
    await card.getByText('发现新版 v1.1.0', { exact: true }).waitFor()
    expect(service.workflowPackages()[0]).toMatchObject({ updateAvailable: true, workflowVersion: 1, publishedPackageVersion: '1.0.0' })
    await card.getByRole('button', { name: '应用更新 v1.1.0', exact: true }).click()
    await card.getByText('已启用 · v2', { exact: true }).waitFor()
    expect(service.workflowPackages()[0]).toMatchObject({ updateAvailable: false, publishedPackageVersion: '1.1.0', allowSubworkflow: true })
    expect((await service.detail(old.id)).items[0]?.id).toBe(gate.id)
    expect((await service.detail(old.id)).draftJson).not.toContain('（新版）')

    await graph.click()
    await preview.getByRole('button', { name: '复制为本地草稿以编辑' }).click()
    const title = panel.getByRole('textbox', { name: '流程名称', exact: true })
    try { await title.waitFor({ timeout: 8000 }) }
    catch (cause) { throw new Error(await panel.ariaSnapshot(), { cause }) }
    expect(await title.inputValue()).toContain('自定义副本')
    await title.fill('独立的巡检副本')
    await panel.getByRole('button', { name: '保存草稿', exact: true }).click()
    await panel.getByText('已保存草稿', { exact: true }).waitFor()
    await panel.getByRole('button', { name: '更多流程操作', exact: true }).click()
    await page.getByRole('menuitem', { name: '导出为插件包', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '导出为插件包', exact: true })
    await dialog.getByRole('textbox', { name: '插件包名' }).fill('@ztt/wf-exported')
    await dialog.getByRole('textbox', { name: '工作流包 ID' }).fill('ztt.exported')
    await dialog.getByRole('textbox', { name: '目录名' }).fill('wf-exported')
    const repository = dialog.getByRole('textbox', { name: '插件仓库地址', exact: true })
    await repository.fill('https://git.example/workflows/export.git#main')
    await dialog.getByRole('alert').getByText('请输入完整的 HTTP 或 HTTPS Git 仓库地址', { exact: false }).waitFor()
    expect(await dialog.getByRole('button', { name: '下载插件包' }).isDisabled()).toBe(true)
    await repository.fill('https://git.example/workflows/export.git')
    await dialog.getByRole('textbox', { name: '为 wecom.todos.list 填写插件提示' }).fill('企业微信连接器')
    const download = page.waitForEvent('download')
    await dialog.getByRole('button', { name: '下载插件包' }).click()
    const zip = await download
    expect(zip.suggestedFilename()).toBe('wf-exported-v1.0.0.zip')
    const files = readWorkflowZip(await readFile(await zip.path()))
    expect(parseDraft(files['wf-exported/workflow.json']!).name).toBe('独立的巡检副本')
    expect(files['wf-exported/index.js']).toContain('企业微信连接器')
    expect(JSON.parse(files['wf-exported/index-entry.json']!)).toMatchObject({
      repository: { url: 'https://git.example/workflows/export.git' },
      versions: [{ source: { url: 'https://git.example/workflows/export.git' } }],
    })
    await panel.getByRole('button', { name: '更多流程操作', exact: true }).click()
    await page.getByRole('menuitem', { name: '导出为插件包', exact: true }).click()
    expect(await repository.inputValue()).toBe('https://git.example/workflows/export.git')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })

    await panel.getByRole('button', { name: '返回', exact: true }).click()
    await card.getByRole('button', { name: '停用', exact: true }).click()
    await card.getByText('未启用', { exact: true }).waitFor()
    expect(service.workflowPackages()[0]).toMatchObject({ enabled: false, exposureMode: 'direct_tool', allowSubworkflow: true })
    await expect.poll(() => scaffold.ctx.tools.get(tool)).toBeUndefined()
    await enable.click()
    await card.getByText('已启用 · v3', { exact: true }).waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(true)
    const sidebar = page.getByRole('button', { name: '收起侧边栏', exact: true })
    if (await sidebar.isVisible()) await sidebar.click()
    expect(await card.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    await compareOrRefreshGolden(fileURLToPath(new URL('./expected/workflow-package.expected.md', import.meta.url)),
      await captureStableAria(page, selector, scaffold.workspaceCwd), MODE)
    await upgrade.dispose()
    await card.waitFor({ state: 'detached' })
    await expect.poll(() => scaffold.ctx.tools.get(tool)).toBeUndefined()
    expect((await service.templates()).map(item => parseDraft(item.draftJson).name)).toEqual(['独立的巡检副本'])
    await service.review(old.id, gate.id, true)
    await expect.poll(async () => (await service.detail(old.id)).status, { timeout: 15_000 }).toBe('completed')
    expect((await service.detail(old.id)).workflowVersion).toBe(1)
    expect(writes).toBe(1)
    expect(tripwire.pageErrors).toEqual([])
  } finally {
    unregister()
    await browser.close()
    await scaffold.close()
  }
}, 90_000)
