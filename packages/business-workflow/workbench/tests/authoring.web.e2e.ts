/** Browser authoring from a blank draft through a gated connector fixture. */
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Locator, Page } from 'playwright'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmProviderInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { expect, it, vi } from 'vitest'
import { launchWebScaffold, watchConsole, webSnapshotMode } from '../../../../apps/web/tests/scaffold.ts'
import { parseDraft } from '../src/shared/draft.ts'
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
