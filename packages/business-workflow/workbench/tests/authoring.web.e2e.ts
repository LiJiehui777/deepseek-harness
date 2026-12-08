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

async function mapField(inspector: Locator, name: string, expression: string): Promise<void> {
  await inspector.getByRole('button', { name: '添加字段', exact: true }).click()
  const input = inspector.getByRole('textbox', { name: '字段名称', exact: true }).last()
  await input.fill(name)
  await input.press('Tab')
  await inspector.getByRole('combobox', { name: '为 ' + name + ' 插入变量', exact: true }).selectOption(expression)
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
    const save = () => panel.getByRole('button', { name: '保存到服务端', exact: true }).click()
    const reviewCount = () => actions.mock.calls.filter(([id]) => id === 'demo.wecom.todos').length
    await panel.getByLabel('流程名称', { exact: true }).fill(workspaceTitle)
    await panel.getByLabel('流程说明', { exact: true }).fill('编辑器端到端模拟审批')
    await openDetails(panel, '高级设置')
    await panel.getByRole('button', { name: '添加参数', exact: true }).click()
    await panel.getByLabel('字段名（英文）', { exact: true }).fill('scenario')

    await add('系统动作').click()
    await inspector.getByLabel('节点名称', { exact: true }).fill('读取模拟待办')
    const reader = nodeNamed(canvas, '读取模拟待办')
    const end = nodeNamed(canvas, '结束')
    const readId = await nodeId(reader)
    await inspector.getByRole('combobox', { name: '连接器动作', exact: true }).selectOption('demo.wecom.todos')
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
    await inspector.getByRole('textbox', { name: '结构化输出（JSON Schema）', exact: true })
      .fill('{"type":"object","required":["title","needsReview"],"properties":{"title":{"type":"string"},"needsReview":{"type":"boolean"}}}')
    await mapField(inspector, 'todos', '{{nodes.' + readId + '.result.items}}')
    await mapField(inspector, 'scenario', '{{inputs.scenario}}')
    await openDetails(inspector, '单步试跑与样本')
    await inspector.getByRole('button', { name: '试跑此节点', exact: true }).click()
    await expect.poll(() => inspector.getByLabel('试跑输出', { exact: true }).textContent()).toContain(modelTitle)
    await inspector.getByRole('button', { name: '固定为测试样本', exact: true }).click()
    expect(reviewCount()).toBe(1)
    expect(model.calls).toBe(1)

    await add('人工确认').click()
    await add('系统动作').click()
    await inspector.getByLabel('节点名称', { exact: true }).fill('创建审批待办')
    const writer = nodeNamed(canvas, '创建审批待办')
    const writerId = await nodeId(writer)
    await inspector.getByRole('combobox', { name: '连接器动作', exact: true }).selectOption('wecom.todos.create')
    await inspector.getByRole('combobox', { name: '为 title 插入变量', exact: true }).selectOption('{{nodes.' + analysisId + '.result.title}}')
    expect(await inspector.getByRole('textbox', { name: 'title', exact: true }).inputValue()).toBe('{{nodes.' + analysisId + '.result.title}}')
    await inspector.getByRole('textbox', { name: 'description', exact: true }).fill('来自模拟工作流验收')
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
    expect(parseDraft(first.draftJson).nodes.find(value => value.id === writerId)?.next).toBe(await nodeId(end))
    const savedDraft = panel.locator('[data-saved-workflow="' + first.id + '"]')
    await panel.getByRole('button', { name: '我的流程', exact: true }).click()
    await savedDraft.getByRole('button', { name: '编辑流程', exact: true }).click()
    await save()
    await expect.poll(async () => (await saved())?.revision).toBe(2)
    expect(parseDraft((await saved())!.draftJson).layout).toEqual(moves)

    await panel.getByRole('button', { name: '发布给 DH 使用', exact: true }).click()
    await expect.poll(async () => (await saved())?.published?.version).toBe(1)
    const run = await businessWorkflows.startPublished({ id: first.id, version: 1, requestId: randomUUID(),
      inputJson: '{"scenario":"risk"}' })
    await expect.poll(async () => (await businessWorkflows.detail(run.id)).items[0]?.kind).toBe('human')
    expect(writes).not.toHaveBeenCalled()
    const review = (await businessWorkflows.detail(run.id)).items[0]!
    await businessWorkflows.review(run.id, review.id, true)
    await expect.poll(async () => (await businessWorkflows.detail(run.id)).status).toBe('completed')
    expect(writes.mock.calls.filter(([, argv]) => argv[1] === 'create')).toHaveLength(1)
    const result = (await businessWorkflows.detail(run.id)).results.at(-1)
    expect(JSON.parse(result!.json)).toEqual({ result: { title: modelTitle } })

    const shotRoot = process.env.DSH_WORKFLOW_AUTHORING_SHOTS
    if (shotRoot) { await mkdir(shotRoot, { recursive: true }); await canvas.screenshot({ path: join(shotRoot, 'canvas-light.png') }) }
    await page.evaluate(() => { document.body.toggleAttribute('data-ds-dark-theme', true) })
    if (shotRoot) await canvas.screenshot({ path: join(shotRoot, 'canvas-dark.png') })
    await page.setViewportSize({ width: 390, height: 844 })
    await panel.getByRole('button', { name: '我的流程', exact: true }).click()
    await savedDraft.getByRole('button', { name: '编辑流程', exact: true }).click()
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
    await inspector.getByRole('combobox', { name: '下一节点', exact: true }).selectOption(analysis!.id)
    await select(condition!.id)
    await inspector.getByRole('combobox', { name: '分支 1', exact: true }).selectOption(loop)
    await select(loop)
    await inspector.getByRole('combobox', { name: '插入变量', exact: true }).first().selectOption('{{nodes.' + read!.id + '.result.items}}')
    await mapField(inspector, 'item', '{{item}}')
    await openDetails(inspector, '单步试跑与样本')
    await inspector.getByRole('button', { name: '试跑此节点', exact: true }).click()
    const outcome = inspector.locator('[data-node-tests]')
    try { await expect.poll(async () => (await outcome.locator('pre[aria-label="试跑输出"]').allTextContents()).join()).toContain('样本丙') }
    catch (error) { throw new Error(await outcome.innerText(), { cause: error }) }
    expect(await inspector.locator('pre[aria-label="试跑输出"]').textContent()).not.toContain('仅运行时处理')
    await inspector.getByRole('button', { name: '固定为测试样本', exact: true }).click()

    await select(analysis!.id)
    await inspector.getByRole('combobox', { name: '输入来源节点', exact: true }).selectOption(loop)
    await select(approve!.id)
    await openDetails(inspector, '审批选项')
    await inspector.getByRole('combobox', { name: '退回后的处理', exact: true }).selectOption('rework')
    await inspector.getByRole('combobox', { name: '退回目标', exact: true }).selectOption(analysis!.id)
    await inspector.getByLabel('退回时必须填写意见', { exact: true }).check()
    await inspector.getByRole('button', { name: '添加审批字段', exact: true }).click()
    await inspector.getByLabel('字段名（英文）', { exact: true }).fill('reviewScore')
    await inspector.getByLabel('字段说明', { exact: true }).fill('复核分数')
    await inspector.getByRole('combobox', { name: '字段类型', exact: true }).selectOption('number')
    await inspector.getByLabel('审批通过时必填', { exact: true }).check()
    await canvas.getByLabel('退回重跑', { exact: true }).waitFor({ state: 'attached' })
    await panel.getByRole('button', { name: '保存到服务端', exact: true }).click()
    const stored = () => workflows.templates().then(rows => rows.find(row => row.id === draft.id))
    await expect.poll(async () => (await stored())?.revision).toBe(saved.revision + 1)
    await panel.getByRole('button', { name: '发布给 DH 使用', exact: true }).click()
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
        className: String(child.className), clientWidth: child.clientWidth, scrollWidth: child.scrollWidth,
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
    await panel.getByRole('button', { name: '引擎实例', exact: true }).click()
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
    if (shots) await inspector.screenshot({ path: join(shots, 'loop-action-selected.png') })
    await panel.getByRole('button', { name: '保存到服务端', exact: true }).click()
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
