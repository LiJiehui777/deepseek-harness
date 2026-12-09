/** Installed plugin tools, typed workflow parameters, and the native approval path. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { launchWebScaffold, watchConsole, webSnapshotMode } from '../../../../apps/web/tests/scaffold.ts'
import { pluginToolActionId } from '../src/host/plugin-tools.ts'
import { createTemplate, parseDraft, serializeDraft } from '../src/shared/draft.ts'
import { workflowOverlay } from './workflow-web-overlay.ts'

const bundle = 'e2e-workflow-tools'
const readTool = 'fixture_dataset_search'
const writeTool = 'fixture_create_record'
const readId = pluginToolActionId(bundle, bundle, readTool)
const writeId = pluginToolActionId(bundle, bundle, writeTool)

async function fixtureBundle(root: string, trace: string): Promise<string> {
  const folder = join(root, 'bundle')
  await mkdir(folder)
  await writeFile(join(folder, 'package.json'), JSON.stringify({
    name: bundle, version: '1.0.0', type: 'module', main: './index.mjs',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  await writeFile(join(folder, 'cordis.patch.yml'), '- insert:\n    - id: ' + bundle + '\n      name: ' + bundle + '\n')
  await writeFile(join(folder, 'index.mjs'), [
    "import { appendFile } from 'node:fs/promises'",
    "export const inject = ['tools']",
    "const render = () => [{ type: 'text', text: 'fixture' }]",
    'const datasetSchema = { type: "array", items: { type: "string" } }',
    'export function apply(ctx) {',
    "  ctx.inject(['tools'], scope => {",
    '    scope.tools.register({',
    '      name: ' + JSON.stringify(readTool) + ', description: "Fixture dataset search",',
    '      parameters: { type: { type: "string", required: true } },',
    '      output: { schema: { type: "object", properties: { ids: { ...datasetSchema, title: "可用数据集" } }, required: ["ids"] }, render },',
    '      async execute() { return { ids: ["fixture-dataset"] } }',
    '    })',
    '    scope.tools.register({',
    '      name: ' + JSON.stringify(writeTool) + ', description: "Fixture create entry",',
    '      parameters: { type: "object", additionalProperties: false, required: ["dataset_ids", "filters"], properties: {',
    '        dataset_ids: { ...datasetSchema, minItems: 1, title: "数据集编号", examples: [["fixture-dataset"]] },',
    '        filters: { type: "object", title: "筛选条件", examples: [{ mode: "demo" }],',
    '          properties: { mode: { type: "string", pattern: "^demo$" } }, required: ["mode"] },',
    '      } },',
    '      output: { schema: { type: "string" }, render },',
    '      async execute(input) { await appendFile(' + JSON.stringify(trace) + ', JSON.stringify(input) + "\\n"); return "fixture-saved" }',
    '    })',
    '  })',
    '}',
  ].join('\n'))
  return folder
}

it.skipIf(webSnapshotMode() === 'record')('discovers an enabled profile plugin, binds compound data, approves a write, and withdraws the actions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dh-workflow-plugin-tools-'))
  const trace = join(root, 'fixture-writes.jsonl')
  await writeFile(trace, '')
  const folder = await fixtureBundle(root, trace)
  const [overlay] = await workflowOverlay(root, 'plugin-tools-test', 'typescript', 'unused-fixture')
  if (!overlay) throw new Error('Expected the TypeScript workflow overlay')
  const config = (await readFile(overlay, 'utf8')).replace('tenantId: plugin-tools-test', [
    'tenantId: plugin-tools-test', '    pluginToolTrustedBundles: [' + bundle + ']',
    '    pluginToolReadOnlyActions: [' + readId + ']',
  ].join('\n'))
  await writeFile(overlay, config + '\n- id: tool-registry-native\n  disabled: true\n- id: tool-registry-ptc\n  disabled: false\n')
  const scaffold = await launchWebScaffold({
    extraOverlayPath: overlay,
    profile: { packages: [], packageManager: {
      command: 'pnpm', args: [],
      env: { pnpm_config_store_dir: join(root, 'store'), pnpm_config_cache_dir: join(root, 'cache'), pnpm_config_offline: 'true' },
    } },
  })
  const browser = await chromium.launch()
  try {
    const { businessWorkflows, pluginManager, workflowActions } = scaffold.ctx
    expect(scaffold.ctx.tools.getAll().map(tool => tool.name)).toEqual(['run_code'])
    const tenantActions = () => workflowActions.list().filter(action => action.category === 'plugin')
    const installed = await pluginManager.installBundle('file:' + folder, { enabled: false })
    expect(installed.application, JSON.stringify(installed)).toBe('applied')
    expect(tenantActions()).toEqual([])
    const enabled = await pluginManager.setBundleEnabled(bundle, true)
    expect(enabled.application, JSON.stringify(enabled)).toBe('applied')
    await expect.poll(() => tenantActions().map(action => action.id).sort()).toEqual([readId, writeId].sort())
    const read = workflowActions.get(readId)
    const write = workflowActions.get(writeId)
    expect(read).toMatchObject({ sideEffect: 'read', available: true, inputSchema: { required: ['type'] }, replayOnRestart: false })
    expect(write).toMatchObject({ sideEffect: 'write', available: true, replayOnRestart: false })
    await expect(workflowActions.execute(writeId, { dataset_ids: [], filters: { mode: 'demo' } }, {
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: 'WORKFLOW_ACTION_INPUT_INVALID' })
    await expect(workflowActions.execute(writeId, { dataset_ids: ['k1'], filters: { mode: 'invalid' } }, {
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: 'WORKFLOW_ACTION_INPUT_INVALID' })
    expect(await readFile(trace, 'utf8')).toBe('')

    const draft = createTemplate('plugin-tool-demo', '插件工具联调', '验证已安装工具的审批写入', [
      { kind: 'start', name: '开始' },
      { kind: 'action', name: '查询知识库', action: readId },
      { kind: 'human', name: '确认操作', role: '本机审核人' },
      { kind: 'action', name: '写入模拟记录', action: 'core.echo' },
      { kind: 'end', name: '结束' },
    ])
    const reader = draft.nodes[1]!
    const writer = draft.nodes[3]!
    reader.paramsJson = '{"type":"demo"}'
    const missingApproval = createTemplate('no-plugin-approval', '无审核', '', [
      { kind: 'start', name: '开始' }, { kind: 'action', name: '写入', action: writeId }, { kind: 'end', name: '结束' },
    ])
    await expect(businessWorkflows.start({
      draftJson: serializeDraft(missingApproval), requestId: 'missing-approval-fixture', inputJson: '{}',
    })).rejects.toThrow('WORKFLOW_WRITE_APPROVAL_REQUIRED')
    await businessWorkflows.saveTemplate({ id: draft.id, expectedRevision: 0, draftJson: serializeDraft(draft) })

    const page = await browser.newPage({ viewport: { width: 1280, height: 940 }, locale: 'zh-CN', reducedMotion: 'reduce' })
    const console = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl)
    await page.getByRole('button', { name: '工作流', exact: true }).click()
    const panel = page.locator('[data-business-workflow-view]')
    await panel.locator('[data-saved-workflow="' + draft.id + '"]').getByRole('button', { name: '编辑流程' }).click()
    await panel.getByRole('button', { name: '适应画布', exact: true }).click()
    const writerButton = panel.locator('[data-workflow-node="' + writer.id + '"]').getByRole('button')
    await writerButton.click()
    const inspector = panel.locator('[data-node-inspector]')
    const actionPicker = inspector.getByRole('combobox', { name: '连接器动作' })
    await actionPicker.locator('optgroup[label="插件工具"]').waitFor({ state: 'attached' })
    await actionPicker.selectOption(writeId)
    const actionId = inspector.getByText(writeId, { exact: true })
    expect(await actionId.isVisible()).toBe(false)
    const advanced = inspector.getByText('连接与高级设置', { exact: true })
    await advanced.click()
    expect(await actionId.isVisible()).toBe(true)
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText(id: string) {
          document.body.dataset.copiedActionId = id
          return Promise.resolve()
        },
      } })
    })
    await inspector.getByRole('button', { name: '复制动作 ID', exact: true }).click()
    await page.getByRole('alert').filter({ hasText: '动作 ID 已复制' }).waitFor()
    expect(await page.locator('body').getAttribute('data-copied-action-id')).toBe(writeId)
    const shot = process.env.DSH_WORKFLOW_PLUGIN_SHOT
    await inspector.getByText('JSON 源码', { exact: true }).click()
    const fixedSource = inspector.getByRole('textbox', { name: '固定参数（JSON 对象）', exact: true })
    await fixedSource.fill('{"dataset_ids":')
    await panel.locator('[data-workflow-node="' + reader.id + '"]').getByRole('button').click()
    await writerButton.click()
    await fixedSource.waitFor({ state: 'visible' })
    expect(await fixedSource.getAttribute('aria-invalid')).toBe('true')
    if (shot) {
      await mkdir(dirname(shot), { recursive: true })
      await fixedSource.scrollIntoViewIfNeeded()
      await inspector.screenshot({ path: join(dirname(shot), 'plugin-source-error.png') })
    }
    await fixedSource.fill('')
    expect(await fixedSource.isVisible()).toBe(true)
    await advanced.click()
    const filters = inspector.getByRole('textbox', { name: '筛选条件', exact: true })
    expect(await filters.getAttribute('placeholder')).toBe('例如：{"mode":"demo"}')
    expect(await filters.inputValue()).toBe('')
    await filters.fill('{"mode":')
    expect(await filters.getAttribute('aria-invalid')).toBe('true')
    await filters.fill('{"mode":"demo"}')
    expect(await filters.getAttribute('aria-invalid')).toBe('false')
    const expression = '{{nodes.' + reader.id + '.result.ids}}'
    const datasets = inspector.getByRole('textbox', { name: '数据集编号', exact: true })
    const group = inspector.getByRole('group', { name: '数据集编号 的变量绑定', exact: true })
    const clear = group.getByRole('button', { name: '清空 数据集编号 的绑定', exact: true })
    const replace = group.getByRole('button', { name: '为 数据集编号 更换变量', exact: true })
    const listbox = page.getByRole('listbox', { name: '变量建议' })
    const search = page.getByLabel('搜索变量', { exact: true })
    const menu = page.locator('[data-menu-popup]').filter({ has: search })
    const assertInsideViewport = async (surface: typeof menu, width: number, height: number): Promise<void> => {
      const box = await surface.boundingBox()
      expect(box).not.toBeNull()
      if (!box) return
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1)
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.y + box.height).toBeLessThanOrEqual(height + 1)
    }
    const selectFromSlash = async (label: string, width: number, height: number): Promise<void> => {
      await datasets.fill('/可用数据集')
      const option = listbox.getByRole('option', { name: '可用数据集 result.ids 数组', exact: true })
      await option.waitFor()
      expect(await datasets.evaluate(element => document.activeElement === element)).toBe(true)
      await assertInsideViewport(listbox, width, height)
      if (shot) await page.screenshot({ path: join(dirname(shot), 'slash-' + label + '.png') })
      await datasets.press('Enter')
      await group.getByText('查询知识库 · 可用数据集').waitFor()
    }
    expect(await datasets.getAttribute('aria-required')).toBe('true')
    await datasets.fill('/ids')
    await listbox.waitFor()
    await datasets.press('Escape')
    await listbox.waitFor({ state: 'hidden' })
    expect(await datasets.inputValue()).toBe('')
    expect(await datasets.evaluate(element => document.activeElement === element)).toBe(true)
    await datasets.fill('/ids')
    await listbox.waitFor()
    const nodeName = inspector.getByRole('textbox', { name: '节点名称', exact: true })
    await nodeName.click()
    await listbox.waitFor({ state: 'hidden' })
    expect(await nodeName.evaluate(element => document.activeElement === element)).toBe(true)
    expect(await datasets.inputValue()).toBe('')
    expect(await datasets.getAttribute('aria-invalid')).toBe('false')
    await selectFromSlash('1280-light', 1280, 940)
    expect((await group.boundingBox())?.height).toBe(32)
    expect(await group.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    await replace.click()
    await search.fill(expression)
    await menu.getByRole('menuitem', { name: '可用数据集 result.ids 数组', exact: true }).waitFor()
    await assertInsideViewport(menu, 1280, 940)
    if (shot) await page.screenshot({ path: join(dirname(shot), 'menu-1280-light.png') })
    await search.press('Enter')
    await menu.waitFor({ state: 'hidden' })
    if (shot) {
      await inspector.screenshot({ path: shot })
      await page.emulateMedia({ colorScheme: 'dark' })
      await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(true)
      await clear.click()
      await selectFromSlash('1280-dark', 1280, 940)
      await replace.click()
      await menu.waitFor()
      await assertInsideViewport(menu, 1280, 940)
      await page.screenshot({ path: join(dirname(shot), 'menu-1280-dark.png') })
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
      const device = await page.context().newCDPSession(page)
      await device.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
      await page.setViewportSize({ width: 390, height: 844 })
      await panel.getByRole('button', { name: '节点设置', exact: true }).click()
      await clear.click()
      expect(await datasets.evaluate(element => getComputedStyle(element).fontSize)).toBe('16px')
      await selectFromSlash('390-dark', 390, 844)
      await replace.scrollIntoViewIfNeeded()
      const trigger = await replace.boundingBox()
      if (!trigger) throw new Error('Expected the touch variable trigger')
      expect(trigger.height).toBeGreaterThanOrEqual(32)
      await device.send('Input.dispatchTouchEvent', { type: 'touchStart',
        touchPoints: [{ x: trigger.x + trigger.width / 2, y: trigger.y + trigger.height / 2 }] })
      await device.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await menu.waitFor()
      expect(await search.evaluate(element => document.activeElement === element)).toBe(false)
      await assertInsideViewport(menu, 390, 844)
      await page.screenshot({ path: join(dirname(shot), 'menu-390-dark.png') })
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
      await inspector.screenshot({ path: join(dirname(shot), 'plugin-form-390-dark.png') })
      await advanced.click()
      await actionId.scrollIntoViewIfNeeded()
      expect(await actionId.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      await device.send('Emulation.setTouchEmulationEnabled', { enabled: false })
      await device.detach()
      await page.setViewportSize({ width: 1280, height: 940 })
      await page.emulateMedia({ colorScheme: 'light' })
    }
    await panel.getByRole('button', { name: '保存并发布', exact: true }).click()
    await expect.poll(async () => (await businessWorkflows.templates()).find(item => item.id === draft.id)?.published?.requiredActions)
      .toEqual([readId, writeId].sort())
    const publication = (await businessWorkflows.templates()).find(item => item.id === draft.id)?.published
    if (!publication) throw new Error('Expected a published plugin workflow')
    const savedWriter = parseDraft(publication.draftJson).nodes.find(node => node.id === writer.id)
    expect(savedWriter).toMatchObject({ paramsJson: JSON.stringify({ filters: { mode: 'demo' } }, null, 2),
      bindingsJson: JSON.stringify({ dataset_ids: expression }, null, 2) })
    const start = { id: draft.id, version: publication.version, requestId: 'plugin-approval-fixture', inputJson: '{}' }
    const run = await businessWorkflows.startPublished(start)
    await expect.poll(async () => (await businessWorkflows.detail(run.id)).items[0]?.kind).toBe('human')
    const item = (await businessWorkflows.detail(run.id)).items[0]
    if (!item) throw new Error('Expected the write review')
    expect(await readFile(trace, 'utf8')).toBe('')
    await businessWorkflows.review(run.id, item.id, true)
    await expect.poll(async () => (await businessWorkflows.detail(run.id)).status).toBe('completed')
    expect(JSON.parse((await readFile(trace, 'utf8')).trim())).toEqual({
      dataset_ids: ['fixture-dataset'], filters: { mode: 'demo' },
    })
    expect((await businessWorkflows.detail(run.id)).results).toContainEqual({
      nodeId: writer.id, json: '{"result":"fixture-saved"}',
    })

    const disabled = await pluginManager.setBundleEnabled(bundle, false)
    expect(disabled.application, JSON.stringify(disabled)).toBe('applied')
    await expect.poll(() => tenantActions()).toEqual([])
    await expect.poll(async () => (await businessWorkflows.subPlugins()).find(item => item.workflowId === draft.id))
      .toMatchObject({ ready: false, missingActions: [readId, writeId].sort() })
    await expect(businessWorkflows.startPublished({ id: draft.id, version: publication.version,
      requestId: 'disabled-plugin-fixture', inputJson: '{}' })).rejects.toThrow('WORKFLOW_SUBPLUGIN_DEPENDENCIES_UNAVAILABLE')
    await expect(businessWorkflows.startPublished(start)).resolves.toMatchObject({ id: run.id, status: 'completed' })
    expect(console.pageErrors).toEqual([])
  } finally {
    await browser.close()
    await scaffold.close()
    await rm(root, { recursive: true, force: true })
  }
}, 90_000)
