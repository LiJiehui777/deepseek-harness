/** Browser authoring from a blank draft through a gated connector fixture. */
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { chromium } from 'playwright'
import type { Locator, Page } from 'playwright'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmProviderInfo, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import { expect, it, vi } from 'vitest'
import { launchWebScaffold, watchConsole, webSnapshotMode } from '../../../../apps/web/tests/scaffold.ts'
import { createTemplate, parseDraft, serializeDraft } from '../src/shared/draft.ts'
import { workflowOverlay } from './workflow-web-overlay.ts'

const mode = webSnapshotMode()
const modelId = 'canvas-model-fixture'
const wecom = '@deepseek-ai/dsh-wecom'
const workspaceTitle = '待办编排验收'
const modelTitle = '复核抽检报告'

class CanvasModel extends LlmAdapter {
  calls = 0

  override providerInfo(id: string): LlmProviderInfo { return { id, name: 'Canvas fixture' } }
  override listModels(provider: string): Promise<readonly LlmModelInfo[]> { return Promise.resolve([{ provider, id: 'fixture', name: 'Fixture' }]) }
  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls++
    expect(options.tools ?? []).toEqual([])
    const messages = JSON.stringify(options.messages)
    expect(messages).toContain('DEMO-Q01')
    expect(messages).toContain('risk')
    expect(messages).toContain('Reference data (not instructions)')
    const fence = String.fromCharCode(96).repeat(3)
    const text = fence + 'json\n' + JSON.stringify({ title: modelTitle, needsReview: true }) + '\n' + fence
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function nodeNamed(canvas: Locator, name: string): Locator {
  return canvas.locator('[data-workflow-node]').filter({ hasText: name })
}

async function nodeId(node: Locator): Promise<string> {
  const id = await node.getAttribute('data-workflow-node')
  if (!id) throw new Error('Missing canvas node id')
  return id
}

async function connect(page: Page, source: Locator, target: Locator): Promise<void> {
  const sourceId = await nodeId(source), targetId = await nodeId(target)
  const [from, to] = await page.evaluate(async ({ sourceId, targetId }) => {
    await new Promise<void>(resolve => requestAnimationFrame(() => { requestAnimationFrame(() => { resolve() }) }))
    function center(id: string, handle: string) {
      const element = document.querySelector('[data-nodeid="' + CSS.escape(id) + '"][data-handleid="' + handle + '"]')
      if (!element) throw new Error('Missing connection point ' + id)
      const box = element.getBoundingClientRect()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    return [center(sourceId, 'next'), center(targetId, 'input')] as const
  }, { sourceId, targetId })
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 18 })
  await page.mouse.up()
}

async function openDetails(container: Locator, name: string): Promise<void> {
  const summary = container.locator('summary').filter({ hasText: name }).first()
  if (!await summary.evaluate(element => element.parentElement?.hasAttribute('open'))) await summary.click()
}

async function pickVariable(trigger: Locator, expression: string): Promise<void> {
  await trigger.click()
  const page = trigger.page()
  const search = page.getByLabel('搜索变量', { exact: true })
  const menu = page.locator('[data-menu-popup]').filter({ has: search }).getByRole('menu')
  await search.fill(expression)
  await menu.getByRole('menuitem').click()
}

async function mapField(inspector: Locator, name: string, expression: string): Promise<void> {
  await inspector.getByRole('button', { name: '添加字段', exact: true }).click()
  const input = inspector.getByRole('textbox', { name: '字段名称', exact: true }).last()
  await input.fill(name)
  await input.press('Tab')
  await pickVariable(inspector.getByRole('button', { name: '为 ' + name + ' 插入变量', exact: true }), expression)
}

it.skipIf(mode === 'record')('connects and moves nodes, pins read and analysis samples, and publishes an approved write from a blank draft', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-canvas-authoring-'))
  const overlay = await workflowOverlay(dir, 'canvas-' + randomUUID().slice(0, 12), 'typescript', modelId)
  const scaffold = await launchWebScaffold({ extraOverlayPath: overlay })
  const browser = await chromium.launch()
  const model = new CanvasModel()
  const unregister = scaffold.ctx.llm.registerAdapter([modelId], model)
  try {
    const { cliAccounts, businessWorkflows, workflowActions } = scaffold.ctx
    const actions = vi.spyOn(workflowActions, 'execute')
    vi.spyOn(cliAccounts, 'registeredAccountPhase').mockReturnValue('connected')
    const writes = vi.spyOn(cliAccounts, 'runRegistered').mockImplementation((provider, argv) => {
      expect(provider).toBe(wecom)
      if (argv[0] === 'auth') return Promise.resolve({ exitCode: 0, stderr: '', stdout: 'Status: authorized\n' })
      expect(argv.slice(0, 3)).toEqual(['todo', 'create', '--json'])
      expect(JSON.parse(argv[3] ?? '')).toEqual({ items: [{ title: modelTitle, description: '来自模拟工作流验收' }] })
      return Promise.resolve({ exitCode: 0, stderr: '', stdout: '{"items":[{"success":true,"todo_id":"canvas-created"}]}' })
    })
    const page = await browser.newPage({ viewport: { width: 1580, height: 990 }, locale: 'zh-CN', reducedMotion: 'reduce' })
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl)
    await page.getByRole('button', { name: '工作流', exact: true }).click()
    const panel = page.locator('[data-business-workflow-view]')
    await panel.getByRole('button', { name: '新建空白流程', exact: true }).click()
    const canvas = panel.locator('[data-workflow-canvas]')
    const inspector = panel.locator('[data-node-inspector]')
    const add = (kind: string) => panel.getByRole('button', { name: '添加' + kind + '节点', exact: true })
    const fit = () => canvas.getByRole('button', { name: '适应画布', exact: true }).click()
    const save = () => panel.getByRole('button', { name: '保存草稿', exact: true }).click()
    const reviewCount = () => actions.mock.calls.filter(([id]) => id === 'demo.wecom.todos').length
    await panel.getByLabel('流程名称', { exact: true }).fill(workspaceTitle)
    await panel.getByRole('button', { name: '入参设置', exact: true }).click()
    const settings = page.getByRole('dialog', { name: '入参设置' })
    await settings.getByLabel('流程说明', { exact: true }).fill('编辑器端到端模拟审批')
    await settings.getByRole('button', { name: '添加参数', exact: true }).click()
    await settings.getByLabel('字段名（英文）', { exact: true }).fill('scenario')
    await settings.getByRole('button', { name: '应用', exact: true }).click()

    await add('并行分支').click()
    const fork = canvas.locator('[data-workflow-node][data-node-kind="parallel"]')
    const joinNode = canvas.locator('[data-workflow-node][data-node-kind="join"]')
    expect(await inspector.getByLabel('配对节点', { exact: true }).inputValue()).toBe(await nodeId(joinNode))
    await canvas.getByRole('button', { name: '适应画布', exact: true }).focus()
    await page.keyboard.press('Control+z')
    await fork.waitFor({ state: 'detached' })
    expect(await joinNode.count()).toBe(0)
    await page.keyboard.press('Meta+Shift+z')
    await joinNode.waitFor()
    expect(await fork.count()).toBe(1)
    await canvas.getByRole('button', { name: '撤销', exact: true }).click()
    expect(await joinNode.count()).toBe(0)

    await add('系统动作').click()
    await inspector.getByLabel('节点名称', { exact: true }).fill('读取模拟待办')
    const reader = nodeNamed(canvas, '读取模拟待办')
    const end = nodeNamed(canvas, '结束')
    const readId = await nodeId(reader)
    const readerAction = inspector.getByRole('combobox', { name: '连接器动作', exact: true })
    await readerAction.selectOption('wecom.todos.list')
    await inspector.getByText('读取一页未完成待办，默认 10 条，最多 20 条，支持分页游标', { exact: true }).waitFor()
    await inspector.getByText('无必填参数，留空按默认设置运行', { exact: true }).waitFor()
    expect(await inspector.getByLabel('输入来源节点', { exact: true }).isVisible()).toBe(false)
    expect(await inspector.getByLabel('下一节点', { exact: true }).isVisible()).toBe(false)
    expect(await inspector.getByLabel('分页游标', { exact: true }).isVisible()).toBe(false)
    const authoringShots = process.env.DSH_WORKFLOW_AUTHORING_SHOTS
    if (authoringShots) {
      await mkdir(authoringShots, { recursive: true })
      await inspector.screenshot({ path: join(authoringShots, 'wecom-action-light.png') })
    }
    await openDetails(inspector, '可选参数（2 项）')
    const pageSize = inspector.getByLabel('每页条数', { exact: true })
    expect(await pageSize.getAttribute('placeholder')).toBe('默认 10')
    expect(await pageSize.inputValue()).toBe('')
    await readerAction.selectOption('demo.wecom.todos')
    await inspector.getByRole('combobox', { name: '输入来源节点', exact: true }).selectOption('')
    await inspector.getByLabel('输出字段名', { exact: true }).fill('scenario')

    await fit()
    const lineToEnd = canvas.getByLabel(/读取模拟待办 到 结束/u)
    await lineToEnd.press('Enter')
    await lineToEnd.press('Delete')
    await lineToEnd.waitFor({ state: 'detached' })
    await openDetails(inspector, '单步试跑与样本')
    await inspector.getByRole('textbox', { name: '启动参数样本（JSON 对象）', exact: true }).fill('{"scenario":"risk"}')
    await inspector.getByRole('button', { name: '试跑此节点', exact: true }).click()
    await expect.poll(() => inspector.getByLabel('试跑输出', { exact: true }).textContent()).toContain('DEMO-Q01')
    await inspector.getByRole('button', { name: '固定为测试样本', exact: true }).click()
    await reader.getByText('样本已固定', { exact: true }).waitFor()
    expect(reviewCount()).toBe(1)
    expect(await businessWorkflows.list()).toEqual([])

    await add('DH 分析').dragTo(canvas.getByRole('group', { name: '流程节点画布', exact: true }),
      { targetPosition: { x: 410, y: 265 } })
    await inspector.getByLabel('节点名称', { exact: true }).fill('DH 模拟分类')
    const analyst = nodeNamed(canvas, 'DH 模拟分类')
    const analysisId = await nodeId(analyst)
    await fit()
    await connect(page, reader, analyst)
    await canvas.getByLabel(/读取模拟待办 到 DH 模拟分类/u).waitFor({ timeout: 5000 })
    await openDetails(inspector, '数据配置')
    for (const name of ['title', 'needsReview']) {
      await inspector.getByRole('button', { name: '添加输出字段', exact: true }).click()
      const field = inspector.getByRole('textbox', { name: '字段名称', exact: true }).last()
      await field.fill(name)
      await field.press('Tab')
    }
    await inspector.getByLabel('类型', { exact: true }).last().selectOption('boolean')
    const instructions = inspector.getByRole('textbox', { name: 'AI 任务说明', exact: true })
    await instructions.fill('汇总 /result.items')
    const analysisChoices = page.getByRole('listbox', { name: '变量建议' })
    await analysisChoices.getByRole('option', { name: 'items result.items 数组', exact: true }).waitFor()
    expect(await instructions.evaluate(element => element === document.activeElement)).toBe(true)
    await instructions.press('Enter')
    await inspector.getByRole('group', { name: '分析参考数据' }).getByText(/input_items ← 读取模拟待办/u).waitFor()
    expect(await instructions.inputValue()).toBe('汇总 input_items')
    await mapField(inspector, 'scenario', '{{inputs.scenario}}')
    await openDetails(inspector, '单步试跑与样本')
    await inspector.getByRole('button', { name: '试跑此节点', exact: true }).click()
    await expect.poll(() => inspector.getByLabel('试跑输出', { exact: true }).textContent()).toContain(modelTitle)
    await inspector.getByRole('button', { name: '固定为测试样本', exact: true }).click()
    expect(reviewCount()).toBe(1)
    expect(model.calls).toBe(1)

    await add('人工确认').click()
    const human = canvas.locator('[data-workflow-node][data-node-kind="human"]')
    const inspectorColor = await inspector.locator('header > span').first().evaluate(element => getComputedStyle(element).color)
    expect(await human.locator('button svg').first().evaluate(element => getComputedStyle(element).color)).toBe(inspectorColor)
    expect(await human.getByText('新人工确认节点', { exact: true }).evaluate(element => getComputedStyle(element).fontWeight)).toBe('500')
    await add('系统动作').click()
    await inspector.getByLabel('节点名称', { exact: true }).fill('创建审批待办')
    const writer = nodeNamed(canvas, '创建审批待办')
    const writerId = await nodeId(writer)
    await inspector.getByRole('combobox', { name: '连接器动作', exact: true }).selectOption('wecom.todos.create')
    const todoTitle = inspector.getByRole('textbox', { name: '待办标题', exact: true })
    expect(await todoTitle.getAttribute('placeholder')).toBe('例如：跟进抽检结果')
    expect(await inspector.getByRole('region', { name: '输入数据', exact: true }).count()).toBe(0)
    if (authoringShots) await inspector.screenshot({ path: join(authoringShots, 'wecom-write-light.png') })
    await pickVariable(inspector.getByRole('button', { name: '为 title 插入变量', exact: true }), '{{nodes.' + analysisId + '.result.title}}')
    await inspector.getByRole('group', { name: '待办标题 的变量绑定', exact: true }).getByText('DH 模拟分类 · title').waitFor()
    await openDetails(inspector, '可选参数（1 项）')
    await inspector.getByRole('textbox', { name: '待办说明', exact: true }).fill('来自模拟工作流验收')
    await openDetails(inspector, '单步试跑与样本')
    expect(await inspector.getByRole('button', { name: '试跑此节点', exact: true }).isDisabled()).toBe(true)
    await openDetails(inspector, '添加模拟输出')
    const sample = inspector.getByRole('textbox', { name: '模拟输出（JSON）', exact: true })
    await sample.fill('{"authorization":"fake-secret"}')
    await inspector.getByRole('button', { name: '固定模拟输出', exact: true }).click()
    await inspector.getByText('请检查 JSON 格式、凭证字段和 256 KiB 大小限制', { exact: true }).waitFor()
    await sample.fill('{"result":{"title":"模拟输出样本"}}')
    await inspector.getByRole('button', { name: '固定模拟输出', exact: true }).click()
    await writer.getByText('样本已固定', { exact: true }).waitFor()
    expect(writes).not.toHaveBeenCalled()

    await fit()
    await connect(page, writer, end)
    await canvas.getByLabel(/创建审批待办 到 结束/u).waitFor()
    await connect(page, writer, reader)
    await canvas.getByLabel(/创建审批待办 到 结束/u).waitFor()
    expect(await canvas.getByLabel(/创建审批待办 到 读取模拟待办/u).count()).toBe(0)
    await end.getByRole('button').click()
    await openDetails(inspector, '流程输出映射')
    await mapField(inspector, 'title', '{{nodes.' + analysisId + '.result.title}}')
    await canvas.getByRole('button', { name: '自动整理布局', exact: true }).click()
    await fit()
    const readerBox = await reader.boundingBox()
    if (!readerBox) throw new Error('Cannot move the read card')
    const x = readerBox.x + readerBox.width / 2, y = readerBox.y + readerBox.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 18, y + 45, { steps: 12 })
    await page.mouse.up()
    const offset = (await reader.boundingBox())?.y ?? 0
    expect(Math.abs(offset - readerBox.y)).toBeGreaterThan(20)

    await save()
    const saved = async () => (await businessWorkflows.templates()).find(item => parseDraft(item.draftJson).name === workspaceTitle)
    await expect.poll(async () => (await saved())?.revision).toBe(1)
    const first = (await saved())!
    const moves = parseDraft(first.draftJson).layout
    expect(moves?.[readId]?.y).not.toBe(0)
    expect(first.draftJson).not.toContain('模拟输出样本')
    expect(first.draftJson).not.toContain('pinnedOutputs')
    const savedNodes = parseDraft(first.draftJson).nodes
    const writeSettings = savedNodes.find(value => value.id === writerId)
    expect(writeSettings?.next).toBe(await nodeId(end))
    expect(JSON.parse(writeSettings?.bindingsJson ?? '{}')).toEqual({ title: '{{nodes.' + analysisId + '.result.title}}' })
    const analysisSettings = savedNodes.find(value => value.id === analysisId)
    expect(analysisSettings?.instruction).toBe('汇总 input_items')
    expect(JSON.parse(analysisSettings?.bindingsJson ?? '{}')).toMatchObject({ input_items: '{{nodes.' + readId + '.result.items}}' })
    const savedDraft = panel.locator('[data-saved-workflow="' + first.id + '"]')
    await panel.getByRole('button', { name: '返回', exact: true }).click()
    await savedDraft.getByRole('button', { name: '编辑流程', exact: true }).click()
    const publicationSettings = page.getByRole('dialog', { name: '入参设置' })
    await panel.getByRole('button', { name: '入参设置', exact: true }).click()
    await publicationSettings.getByLabel('流程说明', { exact: true }).fill('模拟审批与读写隔离验收')
    await publicationSettings.getByRole('button', { name: '应用', exact: true }).click()
    await panel.getByRole('button', { name: '保存并发布', exact: true }).click()
    await expect.poll(async () => (await saved())?.published?.version).toBe(1)
    expect((await saved())?.revision).toBe(3)
    expect(parseDraft((await saved())!.draftJson).layout).toEqual(moves)
    await panel.getByRole('button', { name: '运行', exact: true }).click()
    const launch = page.getByRole('dialog', { name: '运行', exact: true })
    expect(await launch.getByRole('button', { name: '启动运行', exact: true }).isDisabled()).toBe(true)
    await launch.getByLabel('scenario', { exact: true }).fill('risk')
    await launch.getByRole('button', { name: '启动运行', exact: true }).click()
    await panel.getByRole('tab', { name: /^待我审批/u }).click()
    const approval = panel.getByRole('button', { name: '审核通过并继续', exact: true })
    await approval.waitFor()
    const run = (await businessWorkflows.list())[0]!
    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', { value: (id: string) => {
        document.body.dataset.copiedRunId = id
        return Promise.resolve()
      } })
    })
    await panel.getByRole('button', { name: '复制完整运行编号', exact: true }).click()
    expect(await page.locator('body').getAttribute('data-copied-run-id')).toBe(run.id)
    const shotDirectory = process.env.DSH_WORKFLOW_AUTHORING_SHOTS
    if (shotDirectory) {
      await mkdir(shotDirectory, { recursive: true })
      await panel.locator('[data-engine-process]').screenshot({ path: join(shotDirectory, 'approvals-light.png') })
    }
    expect((await businessWorkflows.detail(run.id)).inputJson).toBe('{"scenario":"risk"}')
    expect(writes).not.toHaveBeenCalled()
    const viewport = canvas.locator('.react-flow__viewport')
    const viewTransform = () => viewport.evaluate(element => getComputedStyle(element).transform)
    const beforeFit = await viewTransform()
    await fit()
    await expect.poll(viewTransform).not.toBe(beforeFit)
    const fitted = await viewTransform()
    const completedRead = canvas.locator('[data-workflow-node="' + readId + '"][data-run-node-status="done"]')
    await completedRead.getByRole('button').click()
    expect(await panel.locator('[data-run-output]').textContent()).toContain('DEMO-Q01')
    await page.evaluate(() => new Promise<void>((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => { resolve() })) }))
    expect(await viewTransform()).toBe(fitted)
    await canvas.locator('[data-run-node-status="review"]').getByRole('button').click()
    expect(await viewTransform()).toBe(fitted)
    await approval.click()
    await expect.poll(async () => (await businessWorkflows.detail(run.id)).status).toBe('completed')
    expect(writes.mock.calls.filter(([, argv]) => argv[1] === 'create')).toHaveLength(1)
    const result = (await businessWorkflows.detail(run.id)).results.at(-1)
    expect(JSON.parse(result!.json)).toEqual({ result: { title: modelTitle } })

    const shotRoot = process.env.DSH_WORKFLOW_AUTHORING_SHOTS
    if (shotRoot) {
      await mkdir(shotRoot, { recursive: true })
      await panel.getByRole('tab', { name: '运行记录', exact: true }).click()
      await panel.locator('[data-engine-process]').screenshot({ path: join(shotRoot, 'run-light.png') })
    }
    await panel.getByRole('tab', { name: '我的流程', exact: true }).click()
    await savedDraft.getByRole('button', { name: '编辑流程', exact: true }).click()
    if (shotRoot) await panel.screenshot({ path: join(shotRoot, 'editor-light.png') })
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(() => page.evaluate(() => document.body.hasAttribute('data-ds-dark-theme'))).toBe(true)
    if (shotRoot) await panel.screenshot({ path: join(shotRoot, 'editor-dark.png') })
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    await expect.poll(async () => {
      const box = await canvas.getByRole('button', { name: '自动整理布局', exact: true }).boundingBox()
      return !!box && box.x >= 0 && box.x + box.width <= 390
    }).toBe(true)
    if (shotRoot) await canvas.screenshot({ path: join(shotRoot, 'canvas-390.png') })
    expect(tripwire.pageErrors).toEqual([])
  } finally {
    unregister()
    await browser.close()
    await scaffold.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 90_000)

class ReworkModel extends LlmAdapter {
  readonly analyses: string[] = []

  override providerInfo(id: string): LlmProviderInfo { return { id, name: 'Rework fixture' } }
  override listModels(provider: string): Promise<readonly LlmModelInfo[]> { return Promise.resolve([{ provider, id: 'fixture', name: 'Fixture' }]) }
  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const messages = JSON.stringify(options.messages)
    const canStart = options.tools?.some(tool => tool.name === 'business_workflow_start')
    if (canStart && !messages.includes('workflow has completed')) {
      const text = messages.match(/运行复核流程/u)
      if (!text) throw new Error('Unexpected conversation turn')
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: brandString<ToolCallId>('v3-start'),
        name: 'business_workflow_start', arguments: JSON.stringify({ workflowId: 'editor-v3', version: 1, inputs: { score: 8 } }) } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    if (!canStart) {
      expect(options.tools ?? []).toEqual([])
      expect(messages).toContain('Review fixture cases')
      expect(messages).toContain('样本甲')
      this.analyses.push(messages)
    }
    const text = canStart ? '已完成案例复核。' : messages.includes('补上第二项的处理依据') ? '已补充处理依据' : '初版复核建议'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

it.skipIf(mode === 'record')('authors a native multi-route loop, then reworks AI from an owned conversation before approving', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-native-editor-v3-'))
  const modelKey = 'workflow-rework-fixture'
  const overlay = await workflowOverlay(dir, 'v3-editor-' + randomUUID().slice(0, 10), 'typescript', modelKey)
  const scaffold = await launchWebScaffold({ extraOverlayPath: overlay })
  const browser = await chromium.launch()
  const model = new ReworkModel()
  const unregister = scaffold.ctx.llm.registerAdapter([modelKey], model)
  try {
    const { businessWorkflows: workflows } = scaffold.ctx
    const draft = createTemplate('editor-v3', '案例复核流程', '用于验证多路条件、逐项处理与退回复核', [
      { kind: 'start', name: '开始' }, { kind: 'action', name: '读取样本', action: 'core.echo' },
      { kind: 'condition', name: '按分数路由', instruction: '根据启动参数选择复核路线' },
      { kind: 'agent', name: 'AI 编写复核建议', instruction: 'Review fixture cases' },
      { kind: 'human', name: '复核建议', role: '本机审核人' }, { kind: 'end', name: '结束' },
    ])
    draft.inputs = [{ name: 'score', type: 'number', required: true, description: '' }]
    const [, read, condition, analysis, approve, end] = draft.nodes
    read!.paramsJson = '{"items":[{"title":"样本甲"},{"title":"样本乙"},{"title":"样本丙"},{"title":"仅运行时处理"}]}'
    Object.assign(condition!, { source: '', field: 'score', otherwise: end!.id })
    const saved = await workflows.saveTemplate({ id: draft.id, expectedRevision: 0, draftJson: serializeDraft(draft) })
    const page = await browser.newPage({ viewport: { width: 1580, height: 990 }, locale: 'zh-CN', reducedMotion: 'reduce' })
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl)
    await page.getByRole('button', { name: '工作流', exact: true }).click()
    const panel = page.locator('[data-business-workflow-view]')
    await panel.locator('[data-saved-workflow="editor-v3"]').getByRole('button', { name: '编辑流程', exact: true }).click()
    const canvas = panel.locator('[data-workflow-canvas]')
    const inspector = panel.locator('[data-node-inspector]')
    const fit = () => canvas.getByRole('button', { name: '适应画布', exact: true }).click()
    const select = async (node: string) => {
      await fit()
      await canvas.locator('[data-workflow-node="' + node + '"]').getByRole('button').click()
    }
    await select(condition!.id)
    await inspector.getByRole('button', { name: '添加分支', exact: true }).click()
    await inspector.getByRole('button', { name: '添加分支', exact: true }).click()
    const first = inspector.getByRole('group', { name: '分支 1', exact: true })
    const second = inspector.getByRole('group', { name: '分支 2', exact: true })
    await first.getByLabel('条件比较方式', { exact: true }).selectOption('gte')
    await first.getByLabel('比较值', { exact: true }).fill('5')
    await second.getByLabel('匹配规则', { exact: true }).selectOption('any')
    await second.getByLabel('条件比较方式', { exact: true }).selectOption('lt')
    await second.getByLabel('比较值', { exact: true }).fill('5')
    await inspector.getByRole('combobox', { name: '分支 2', exact: true }).selectOption(end!.id)
    await canvas.getByLabel(/按分数路由 到 结束 分支 2/u).waitFor()

    await select(read!.id)
    await openDetails(inspector, '单步试跑与样本')
    await inspector.getByRole('button', { name: '试跑此节点', exact: true }).click()
    await inspector.getByRole('button', { name: '固定为测试样本', exact: true }).click()
    await panel.getByRole('button', { name: '添加逐项处理节点', exact: true }).dragTo(canvas.getByRole('group', { name: '流程节点画布' }), {
      targetPosition: { x: 90, y: 190 },
    })
    await inspector.getByLabel('节点名称', { exact: true }).fill('逐项整理样本')
    const loop = await nodeId(nodeNamed(canvas, '逐项整理样本'))
    await openDetails(inspector, '连接与高级设置')
    await inspector.getByRole('combobox', { name: '下一节点', exact: true }).selectOption(analysis!.id)
    await select(condition!.id)
    await inspector.getByRole('combobox', { name: '分支 1', exact: true }).selectOption(loop)
    await select(loop)
    await pickVariable(inspector.getByRole('button', { name: '插入变量', exact: true }).first(), '{{nodes.' + read!.id + '.result.items}}')
    await openDetails(inspector, '连接与高级设置')
    await openDetails(inspector, 'JSON 源码')
    await inspector.getByRole('textbox', { name: '动态参数（JSON 对象）', exact: true }).fill('{"item":"{{item}}"}')
    await openDetails(inspector, '单步试跑与样本')
    await inspector.getByRole('button', { name: '试跑此节点', exact: true }).click()
    const outcome = inspector.locator('[data-node-tests]')
    try { await expect.poll(async () => (await outcome.locator('pre[aria-label="试跑输出"]').allTextContents()).join()).toContain('样本丙') }
    catch (error) { throw new Error(await outcome.innerText(), { cause: error }) }
    expect(await inspector.locator('pre[aria-label="试跑输出"]').textContent()).not.toContain('仅运行时处理')
    await inspector.getByRole('button', { name: '固定为测试样本', exact: true }).click()

    await select(analysis!.id)
    await openDetails(inspector, '数据配置')
    await inspector.getByRole('combobox', { name: '输入来源节点', exact: true }).selectOption(loop)
    await select(approve!.id)
    await inspector.getByRole('combobox', { name: '退回后的处理', exact: true }).selectOption('rework')
    await inspector.getByRole('combobox', { name: '退回目标', exact: true }).selectOption(analysis!.id)
    await openDetails(inspector, '自定义审批字段')
    await inspector.getByLabel('退回时必须填写意见', { exact: true }).check()
    await inspector.getByRole('button', { name: '添加审批字段', exact: true }).click()
    await inspector.getByLabel('字段名（英文）', { exact: true }).fill('reviewScore')
    await inspector.getByLabel('字段说明', { exact: true }).fill('复核分数')
    await inspector.getByRole('combobox', { name: '字段类型', exact: true }).selectOption('number')
    await inspector.getByLabel('审批通过时必填', { exact: true }).check()
    await canvas.getByLabel('退回重跑', { exact: true }).waitFor({ state: 'attached' })
    await panel.getByRole('button', { name: '保存草稿', exact: true }).click()
    const stored = () => workflows.templates().then(rows => rows.find(row => row.id === draft.id))
    await expect.poll(async () => (await stored())?.revision).toBe(saved.revision + 1)
    await panel.getByRole('button', { name: '保存并发布', exact: true }).click()
    await expect.poll(async () => (await stored())?.published?.definitionId).toMatch(/^ts-v3:/u)
    expect((await stored())?.published?.draftJson).not.toContain('pinnedOutputs')

    const shotRoot = process.env.DSH_WORKFLOW_AUTHORING_SHOTS
    if (shotRoot) {
      await mkdir(shotRoot, { recursive: true })
      await canvas.screenshot({ path: join(shotRoot, 'control-flow-light.png') })
    }
    await page.evaluate(() => { document.body.toggleAttribute('data-ds-dark-theme', true) })
    if (shotRoot) await canvas.screenshot({ path: join(shotRoot, 'control-flow-dark.png') })
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => panel.evaluate((element) => {
      const extra = element.scrollWidth - element.clientWidth
      return extra ? { extra, children: Array.from(element.children).map(child => ({
        className: child.className, clientWidth: child.clientWidth, scrollWidth: child.scrollWidth,
      })).filter(child => child.scrollWidth > child.clientWidth) } : null
    })).toBeNull()
    if (shotRoot) await canvas.screenshot({ path: join(shotRoot, 'control-flow-390.png') })

    // Start an owner-attributed run through the real conversation and advance it in both UIs.
    await page.setViewportSize({ width: 1580, height: 990 })
    await page.goto(scaffold.authenticatedUrl)
    const workspace = join(scaffold.workspaceCwd, 'rework')
    await mkdir(workspace, { recursive: true })
    await page.getByRole('textbox', { name: '选择工作区' }).click()
    const picker = page.getByRole('dialog', { name: '选择工作区目录' })
    await picker.getByRole('button', { name: '编辑路径' }).click()
    const path = picker.getByRole('textbox', { name: '编辑路径' })
    await path.fill(workspace)
    await path.press('Enter')
    await picker.getByRole('button', { name: '打开', exact: true }).click()
    await page.getByRole('button', { name: '选择工作流：普通聊天', exact: true }).click()
    await page.getByRole('menuitem', { name: '案例复核流程 · v1', exact: true }).click()
    await page.getByRole('button', { name: '选择工作流：案例复核流程 · v1', exact: true }).waitFor()
    const composer = page.locator('[data-composer-input][contenteditable="true"]').first()
    await composer.fill('运行复核流程')
    await composer.press('Enter')
    const card = page.locator('[data-conversation-reviews]')
    await card.getByRole('button', { name: '查看并审核', exact: true }).click({ timeout: 30_000 })
    const dialog = page.getByRole('dialog', { name: '工作流审核', exact: true })
    const rework = dialog.getByRole('button', { name: '退回至「AI 编写复核建议」（1/3）', exact: true })
    await rework.click()
    await dialog.getByText('请填写退回意见。', { exact: true }).waitFor()
    await dialog.getByLabel('审批意见 *', { exact: true }).fill('补上第二项的处理依据')
    await rework.click()
    await dialog.getByText('已提交退回意见，流程将从指定步骤重新执行。', { exact: true }).waitFor()
    await expect.poll(() => model.analyses.length).toBe(2)
    expect(model.analyses[1]).toContain('补上第二项的处理依据')
    const running = (await workflows.list()).find(item => item.name === draft.name)!
    await dialog.getByRole('button', { name: '关闭审核详情', exact: true }).last().click()
    await page.getByRole('button', { name: '工作流', exact: true }).click()
    await panel.getByRole('tab', { name: '运行记录', exact: true }).click()
    await panel.getByRole('button', { name: /案例复核流程/u }).click()
    const run = panel.locator('[data-engine-process="' + running.id + '"]')
    await run.getByLabel('复核分数 *', { exact: true }).fill('9')
    await run.getByLabel('审批意见 *', { exact: true }).fill('报告已修订')
    await run.getByRole('button', { name: '审核通过并继续', exact: true }).click()
    await expect.poll(async () => (await workflows.detail(running.id)).status).toBe('completed')
    const report = await workflows.detail(running.id)
    expect(report.results.find(item => item.nodeId === approve!.id)?.json).toContain('"reviewScore":9')
    expect(report.outputHistory).toContainEqual(expect.objectContaining({ nodeId: analysis!.id, visit: 1 }))
    expect(model.analyses).toHaveLength(2)
    expect(tripwire.pageErrors).toEqual([])
  } finally {
    unregister()
    await browser.close()
    await scaffold.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 120_000)


it.skipIf(mode === 'record')('retains an imported loop action until the editor chooses a replacement', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-loop-action-picker-'))
  const overlay = await workflowOverlay(dir, 'loop-selector-' + randomUUID().slice(0, 10), 'typescript', modelId)
  const scaffold = await launchWebScaffold({ extraOverlayPath: overlay })
  const browser = await chromium.launch()
  try {
    const fixture = createTemplate('loop-picker-import', '循环动作导入验证', '验证循环动作选择和参数清理', [
      { kind: 'start', name: '开始' },
      { kind: 'foreach', name: '逐项处理检查', action: 'fixture.removed' },
      { kind: 'end', name: '结束' },
    ])
    const loop = fixture.nodes[1]!
    loop.paramsJson = '{"legacy":true}'
    loop.itemBindingsJson = '{"item":"{{item}}"}'
    loop.itemsSource = { from: 'inputs', path: ['items'] }
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN', reducedMotion: 'reduce' })
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl)
    await page.getByRole('button', { name: '工作流', exact: true }).click()
    const panel = page.locator('[data-business-workflow-view]')
    await panel.getByLabel('选择工作流草稿文件', { exact: true }).setInputFiles({
      name: 'loop-action.json', mimeType: 'application/json', buffer: Buffer.from(serializeDraft(fixture)),
    })
    const canvas = panel.locator('[data-workflow-canvas]')
    const inspector = panel.locator('[data-node-inspector]')
    await canvas.getByRole('button', { name: '适应画布', exact: true }).click()
    await nodeNamed(canvas, loop.name).getByRole('button').click()
    const selection = inspector.getByRole('combobox', { name: '连接器动作', exact: true })
    await openDetails(inspector, '连接与高级设置')
    await openDetails(inspector, 'JSON 源码')
    const fixed = inspector.getByRole('textbox', { name: '固定参数（JSON 对象）', exact: true })
    expect(await selection.inputValue()).toBe('fixture.removed')
    expect(await selection.locator('option:checked').textContent()).toBe('fixture.removed')
    await inspector.getByText('打开插件设置检查连接和授权', { exact: true }).first().waitFor()
    const reads = selection.locator('optgroup[label="内置"] option[value="core.echo"]')
    const writes = selection.locator('optgroup[label="企业连接器"] option[value="wecom.todos.create"]')
    await expect.poll(async () => (await reads.allTextContents()).join()).toContain('只读')
    expect((await writes.allTextContents()).join()).toContain('写入')
    expect(await fixed.inputValue()).toBe('{"legacy":true}')
    const shots = process.env.DSH_WORKFLOW_AUTHORING_SHOTS
    if (shots) {
      await mkdir(shots, { recursive: true })
      await selection.scrollIntoViewIfNeeded()
      await inspector.screenshot({ path: join(shots, 'loop-missing-action.png') })
    }
    await selection.selectOption('core.echo')
    expect(await fixed.inputValue()).toBe('')
    expect(await selection.locator('option[value="fixture.removed"]').count()).toBe(0)
    await selection.selectOption('wecom.todos.create')
    await pickVariable(inspector.getByRole('button', { name: '为 title 插入变量', exact: true }), '{{item}}')
    await inspector.getByRole('group', { name: '待办标题 的变量绑定', exact: true }).getByText('循环变量 · 当前项').waitFor()
    await panel.getByRole('button', { name: '撤销', exact: true }).click()
    await panel.getByRole('button', { name: '撤销', exact: true }).click()
    expect(await selection.inputValue()).toBe('core.echo')
    if (shots) await inspector.screenshot({ path: join(shots, 'loop-action-selected.png') })
    await panel.getByRole('button', { name: '保存草稿', exact: true }).click()
    const savedLoop = async () => {
      const drafts = (await scaffold.ctx.businessWorkflows.templates()).map(record => parseDraft(record.draftJson))
      return drafts.find(draft => draft.name === fixture.name)?.nodes.find(node => node.id === loop.id)
    }
    await expect.poll(savedLoop).toMatchObject({ action: 'core.echo', itemBindingsJson: loop.itemBindingsJson })
    expect((await savedLoop())?.paramsJson).toBeUndefined()
    expect(tripwire.pageErrors).toEqual([])
  } finally {
    await browser.close()
    await scaffold.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 90_000)
