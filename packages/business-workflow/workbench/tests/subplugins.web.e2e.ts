/** Built Web acceptance for workflow plugin controls and opt-in ordinary conversation execution. */
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-cli-account'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmProviderInfo, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import { expect, it, vi } from 'vitest'
import { launchWebScaffold, watchConsole, webSnapshotMode } from '../../../../apps/web/tests/scaffold.ts'
import { createTemplate, serializeDraft } from '../src/shared/draft.ts'
import { workflowOverlay } from './workflow-web-overlay.ts'
import { executeOne } from './execute.ts'

const id = 'wecom-collaboration'
const named = 'wf_wecom_collaboration'
const title = '企微协作整理'

class CollaborationModel extends LlmAdapter {
  override providerInfo(provider: string): LlmProviderInfo { return { id: provider, name: 'Collaboration fixture' } }
  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: 'fixture', name: 'Fixture' }])
  }
  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const workflowNames = (options.tools ?? []).map(tool => tool.name)
    const text = JSON.stringify(options.messages)
    expect(workflowNames).toContain('ordinary_probe')
    if (!text.includes('workflow has completed')) {
      expect(workflowNames).toContain('business_workflow_start')
      expect(workflowNames).toContain(named)
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: brandString<ToolCallId>('direct-workflow'),
        name: named, arguments: '{"limit":3}' } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    expect(workflowNames).not.toContain(named)
    expect(text).toContain('td_collaboration')
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '企微流程已完成。' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

it.skipIf(webSnapshotMode() === 'record')('shares plugin settings across both pages and completes an accepted run after its tool is disabled', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-workflow-plugins-'))
  const overlay = await workflowOverlay(dir, 'dh-plugin-' + randomUUID().slice(0, 12), 'typescript', 'collaboration-fixture')
  const scaffold = await launchWebScaffold({ extraOverlayPath: overlay })
  const browser = await chromium.launch()
  const unregister = scaffold.ctx.llm.registerAdapter(['collaboration-fixture'], new CollaborationModel())
  const probe = scaffold.ctx.tools.register({ name: 'ordinary_probe', description: 'An ordinary capability remains available',
    parameters: { type: 'object' },
    output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'ordinary' }] },
    execute: () => Promise.resolve('ordinary') })
  try {
    const { businessWorkflows, cliAccounts } = scaffold.ctx
    vi.spyOn(cliAccounts, 'registeredAccountPhase').mockReturnValue('connected')
    const read = vi.spyOn(cliAccounts, 'runRegistered').mockResolvedValue({ exitCode: 0, stderr: '',
      stdout: '{"items":[{"todo_id":"td_collaboration","title":"整理检验记录"}]}' })
    const draft = createTemplate(id, title, '测试普通会话中的企微动作', [
      { kind: 'start', name: '开始' }, { kind: 'action', name: '读取企微待办', action: 'wecom.todos.list' },
      { kind: 'human', name: '确认整理结果', role: '本机操作人' }, { kind: 'end', name: '结束' },
    ])
    draft.inputs = [{ name: 'limit', type: 'number', description: '每页条数', required: true }]
    Object.assign(draft.nodes[1]!, { source: '', field: '' })
    const saved = await businessWorkflows.saveTemplate({ id, expectedRevision: 0, draftJson: serializeDraft(draft) })
    await businessWorkflows.publishTemplate(id, saved.revision)
    const longDescription = '汇总当天的检验资料，依照批次、风险等级和供应商整理证据，再交给质量人员复核与归档。'.repeat(5)
    for (const [workflowId, name, description] of [
      ['polish-long', '生产批次检验报告自动分拣与多级抽检条件复核流程', longDescription],
      ['polish-short', '归档复核', '归档已复核的检验报告。'],
    ] as const) {
      const sample = createTemplate(workflowId, name, description, [
        { kind: 'start', name: '开始' }, { kind: 'end', name: '结束' },
      ])
      const record = await businessWorkflows.saveTemplate({ id: workflowId, expectedRevision: 0, draftJson: serializeDraft(sample) })
      await businessWorkflows.publishTemplate(workflowId, record.revision)
    }

    const shots = process.env.DSH_WORKFLOW_POLISH_SHOTS
    if (shots) await mkdir(shots, { recursive: true })
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN', reducedMotion: 'reduce' })
    const console = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl)
    const workspace = join(scaffold.workspaceCwd, 'plugin-fixture')
    await mkdir(workspace, { recursive: true })
    await page.getByRole('textbox', { name: '选择工作区' }).click()
    const picker = page.getByRole('dialog', { name: '选择工作区目录' })
    await picker.getByRole('button', { name: '编辑路径' }).click()
    const path = picker.getByRole('textbox', { name: '编辑路径' })
    await path.fill(workspace)
    await path.press('Enter')
    await picker.getByRole('button', { name: '打开', exact: true }).click()

    await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '插件', exact: true }).click()
    const manager = page.locator('[data-plugin-panel]')
    await manager.locator('[data-plugin-item="workflow-subplugins"]').getByRole('button').first().click()
    const settings = manager.locator('[data-workflow-plugin-settings]')
    const card = settings.getByRole('article', { name: title, exact: true })
    const mode = card.getByRole('combobox', { name: '对话调用方式' })
    expect(await mode.inputValue()).toBe('exclusive-session')
    await mode.selectOption('direct-tool')
    await card.getByText(named, { exact: true }).waitFor()
    expect(scaffold.ctx.tools.get(named)?.parameters).toMatchObject({ required: ['limit'], additionalProperties: false })
    expect(await mode.evaluate(element => [getComputedStyle(element).fontSize, element.getBoundingClientRect().height])).toEqual(['12px', 28])
    if (shots) {
      await settings.screenshot({ path: join(shots, 'plugin-settings-light.png') })
      await page.emulateMedia({ colorScheme: 'dark' })
      await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(true)
      await settings.screenshot({ path: join(shots, 'plugin-settings-dark.png') })
      await page.emulateMedia({ colorScheme: 'light' })
    }

    await page.getByRole('button', { name: '工作流', exact: true }).click()
    const workflow = page.locator('[data-business-workflow-view]')
    const listing = workflow.locator('[data-saved-workflow="' + id + '"]')
    await listing.getByText(named, { exact: true }).waitFor()
    const desktop = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN', reducedMotion: 'reduce' })
    await desktop.goto(scaffold.authenticatedUrl)
    await desktop.getByRole('button', { name: '工作流', exact: true }).click()
    const desktopWorkflows = desktop.locator('[data-business-workflow-view]')
    const desktopListing = desktopWorkflows.locator('[data-saved-workflow="' + id + '"]')
    await desktopListing.getByText(named, { exact: true }).waitFor()
    await desktop.locator('[data-sidebar-toggle]').click()
    await desktop.locator('[data-sidebar-collapsed="true"]').waitFor({ state: 'attached' })
    const publishedCards = desktopWorkflows.locator('[data-saved-workflow]')
    const editButtons = publishedCards.getByRole('button', { name: '编辑流程' })
    await expect.poll(() => editButtons.evaluateAll((buttons) => {
      const boxes = buttons.map(button => button.getBoundingClientRect())
      return boxes.length === 3 && new Set(boxes.map(box => Math.round(box.x))).size === 3
        && Math.max(...boxes.map(box => box.bottom)) - Math.min(...boxes.map(box => box.bottom)) <= 1
    })).toBe(true)
    const long = desktopWorkflows.locator('[data-saved-workflow="polish-long"]').getByText(longDescription, { exact: true })
    expect(await long.evaluate(element => [getComputedStyle(element).fontSize, element.getBoundingClientRect().height])).toEqual(['13px', 40])
    expect(await long.getAttribute('title')).toBe(longDescription)
    const listMode = desktopListing.getByRole('combobox', { name: '对话调用方式' })
    expect(await listMode.evaluate(element => getComputedStyle(element).fontSize)).toBe('12px')
    expect(await desktopWorkflows.getByRole('heading', { name: '工作流', exact: true }).evaluate((element) => {
      const style = getComputedStyle(element)
      return [style.fontSize, style.fontWeight, style.lineHeight]
    })).toEqual(['20px', '500', '28px'])
    if (shots) {
      await desktopWorkflows.screenshot({ path: join(shots, 'published-flows-light.png') })
      await desktop.emulateMedia({ colorScheme: 'dark' })
      await expect.poll(() => desktop.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(true)
      await desktopWorkflows.screenshot({ path: join(shots, 'published-flows-dark.png') })
      await desktop.emulateMedia({ colorScheme: 'light' })
    }
    await desktop.close()

    const touch = await browser.newPage({
      viewport: { width: 390, height: 844 }, locale: 'zh-CN', hasTouch: true, isMobile: true, reducedMotion: 'reduce',
    })
    await touch.goto(scaffold.authenticatedUrl)
    await touch.locator('[data-sidebar-drawer]').waitFor({ state: 'attached' })
    const sidebar = touch.locator('[data-sidebar-opener]')
    if (await sidebar.isVisible()) await sidebar.click()
    await touch.getByRole('button', { name: '工作流', exact: true }).click()
    const collapse = touch.locator('[data-sidebar-toggle]')
    if (await collapse.isVisible()) await collapse.click()
    const narrow = touch.locator('[data-business-workflow-view]')
    const narrowMode = narrow.locator('[data-saved-workflow="' + id + '"]').getByRole('combobox', { name: '对话调用方式' })
    await narrowMode.waitFor()
    expect(await touch.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
    expect(await narrowMode.evaluate(element => getComputedStyle(element).fontSize)).toBe('16px')
    expect(await narrow.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    if (shots) await narrow.screenshot({ path: join(shots, 'published-flows-390.png') })
    await touch.close()

    await page.getByRole('button', { name: '新建会话', exact: true }).first().click()
    const composer = page.locator('[data-composer-input][contenteditable="true"]').first()
    await composer.fill('请执行企微协作整理工作流')
    await composer.press('Enter')
    const reviews = page.locator('[data-conversation-reviews]')
    await reviews.getByRole('button', { name: '查看并审核', exact: true }).waitFor()
    const accepted = (await businessWorkflows.list())[0]!
    const owner = (await businessWorkflows.detail(accepted.id)).ownerSessionId
    const agent = scaffold.ctx.agents.list().find(value => value.id === owner)!
    expect((await businessWorkflows.conversationWorkflow(agent.id)).selection).toBeNull()
    expect(read).toHaveBeenCalledExactlyOnceWith('@deepseek-ai/dsh-wecom',
      ['todo', 'list', '--json', '{"limit":3,"status_filter":["proceed"]}'], expect.any(AbortSignal))

    await page.getByRole('button', { name: '工作流', exact: true }).click()
    await listing.getByRole('switch', { name: '启用工作流' }).click()
    await listing.getByText('已停用', { exact: true }).waitFor()
    expect(scaffold.ctx.tools.get(named)).toBeUndefined()
    await page.getByRole('treeitem').filter({ hasText: '请执行企微协作整理工作流' }).first().click()
    await reviews.getByRole('button', { name: '查看并审核', exact: true }).click()
    await page.getByRole('dialog', { name: '工作流审核', exact: true }).getByRole('button', { name: '审核通过并继续', exact: true }).click()
    await page.getByText('企微流程已完成。', { exact: true }).waitFor()
    expect((await businessWorkflows.detail(accepted.id)).status).toBe('completed')

    const later = await executeOne(scaffold.ctx, { agent, name: 'business_workflow_start',
      arguments: { workflowId: id, version: 1, inputs: { limit: 3 } },
      callId: brandString<ToolCallId>('disabled-workflow'), signal: new AbortController().signal })
    expect(later.isError).toBe(true)
    expect(console.pageErrors).toEqual([])
  } finally {
    probe()
    unregister()
    await browser.close()
    await scaffold.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 90_000)
