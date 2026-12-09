/** Browser acceptance for native write recovery and live MCP discovery after Phase 2. */
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmProviderInfo, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-mcp-manager'
import type {} from '@deepseek-ai/dsh-cli-account'
import { expect, it, vi } from 'vitest'
import { launchWebScaffold, watchConsole, webSnapshotMode } from '../../../../apps/web/tests/scaffold.ts'
import { createTemplate, serializeDraft } from '../src/shared/draft.ts'
import { workflowOverlay } from './workflow-web-overlay.ts'

const MODE = webSnapshotMode()
const wecom = '@deepseek-ai/dsh-wecom'
const workflowId = 'write-todo-fixture'

class ReviewWriteModel extends LlmAdapter {
  override providerInfo(id: string): LlmProviderInfo { return { id, name: 'Write fixture' } }
  override listModels(provider: string): Promise<readonly LlmModelInfo[]> { return Promise.resolve([{ provider, id: 'fixture', name: 'Fixture' }]) }
  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const messages = JSON.stringify(options.messages)
    if (!options.tools?.some(tool => tool.name === 'business_workflow_start')) {
      expect(options.tools ?? []).toEqual([])
      expect(messages).toContain('Review the sample document')
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '建议创建一条个人跟进待办。' } }
    } else if (!messages.includes('workflow has completed')) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: brandString<ToolCallId>('write-fixture-start'),
        name: 'business_workflow_start', arguments: JSON.stringify({ workflowId, version: 1, inputs: {} }) } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    } else {
      const text = messages.includes('created-fixture') ? '模拟待办已创建，工作流已完成。' : '创建结果待核对。'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

it.skipIf(MODE === 'record')('runs a fixed WeCom write after local review and resumes the original chat after confirmed retry', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-action-approval-'))
  const overlay = await workflowOverlay(dir, 'dh-write-' + randomUUID().slice(0, 12), 'typescript', 'write-fixture')
  const scaffold = await launchWebScaffold({ extraOverlayPath: overlay })
  const browser = await chromium.launch()
  const unregister = scaffold.ctx.llm.registerAdapter(['write-fixture'], new ReviewWriteModel())
  try {
    const { cliAccounts, businessWorkflows } = scaffold.ctx
    vi.spyOn(cliAccounts, 'registeredAccountPhase').mockReturnValue('connected')
    let writes = 0
    const requests = vi.spyOn(cliAccounts, 'runRegistered').mockImplementation((provider, args) => {
      expect(provider).toBe(wecom)
      const response = (stdout: string) => Promise.resolve({ exitCode: 0, stderr: '', stdout })
      if (args[0] === 'auth') {
        expect(args).toEqual(['auth', 'show'])
        return response('Status: authorized\n')
      }
      const body: unknown = JSON.parse(args[3] ?? '')
      if (args[1] === 'list') {
        expect(body).toEqual({ limit: 5, cursor: 'page-two', status_filter: ['proceed'] })
        return response(JSON.stringify({ items: [{ todo_id: 'td_review', title: 'Review the sample document' }] }))
      }
      if (args[1] === 'get') {
        expect(body).toEqual({ items: [{ todo_id: 'td_review' }] })
        return response(JSON.stringify({ items: [{ success: true, todo_id: 'td_review', title: 'Review the sample document' }] }))
      }
      expect(args.slice(0, 3)).toEqual(['todo', 'create', '--json'])
      expect(body).toEqual({ items: [{ title: 'Review the sample document' }] })
      writes++
      return writes === 1 ? Promise.reject(new Error('Result lost after dispatch')) : response(JSON.stringify({
        items: [{ success: true, todo_id: 'created-fixture', title: 'Review the sample document' }],
      }))
    })

    const draft = createTemplate(workflowId, '企微审批写入演示', 'Phase 2 fixture', [
      { kind: 'start', name: '开始' },
      { kind: 'action', name: '读取待办', action: 'wecom.todos.list' },
      { kind: 'action', name: '读取待办详情', action: 'wecom.todos.get' },
      { kind: 'agent', name: '分析待办', instruction: 'Analyze the returned todo.' },
      { kind: 'human', name: '审核创建', role: '本机审核人' },
      { kind: 'action', name: '创建个人待办', action: 'wecom.todos.create' },
      { kind: 'end', name: '结束' },
    ])
    draft.nodes[1]!.paramsJson = '{"limit":5,"cursor":"page-two"}'
    draft.nodes[2]!.paramsJson = '{"todo_id":"td_review"}'
    draft.nodes[5]!.paramsJson = '{"title":"Review the sample document"}'
    const saved = await businessWorkflows.saveTemplate({ id: draft.id, draftJson: serializeDraft(draft), expectedRevision: 0 })
    const published = await businessWorkflows.publishTemplate(draft.id, saved.revision)
    expect(published.published).toMatchObject({ requiredActions: ['wecom.todos.create', 'wecom.todos.get', 'wecom.todos.list'], maxSideEffect: 'write' })

    const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, locale: 'zh-CN' })
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl)
    const workspace = join(scaffold.workspaceCwd, 'write-fixture')
    await mkdir(workspace, { recursive: true })
    await page.getByRole('textbox', { name: '选择工作区' }).click()
    const picker = page.getByRole('dialog', { name: '选择工作区目录' })
    await picker.getByRole('button', { name: '编辑路径' }).click()
    const path = picker.getByRole('textbox', { name: '编辑路径' })
    await path.fill(workspace)
    await path.press('Enter')
    await picker.getByRole('button', { name: '打开', exact: true }).click()
    await page.getByRole('button', { name: '选择工作流：普通聊天', exact: true }).click()
    await page.getByRole('menuitem', { name: '企微审批写入演示 · v1', exact: true }).click()
    const composer = page.locator('[data-composer-input][contenteditable="true"]').first()
    await composer.fill('运行企微审批写入演示')
    await composer.press('Enter')
    const review = page.locator('[data-conversation-reviews]')
    await review.getByRole('button', { name: '查看并审核', exact: true }).click({ timeout: 30_000 })
    expect(writes).toBe(0)
    const run = (await businessWorkflows.list())[0]!
    const owner = (await businessWorkflows.detail(run.id)).ownerSessionId
    expect(owner).toBeTruthy()
    const firstTurn = scaffold.whenTurnSettled()
    await page.getByRole('button', { name: '审核通过并继续', exact: true }).click()
    expect(await firstTurn).toBe(owner)
    await page.getByText('创建结果待核对。', { exact: true }).waitFor({ timeout: 30_000 })
    expect(writes).toBe(1)
    const failure = (await businessWorkflows.detail(run.id)).items[0]!
    expect(failure).toMatchObject({ error: 'WECOM_TODOS_WRITE_FAILED', retryable: true, uncertainStep: true })
    await expect(businessWorkflows.retryStep(run.id, failure.id, {})).rejects.toThrow('WORKFLOW_UNCERTAIN_CONFIRMATION_REQUIRED')

    await page.getByRole('dialog', { name: '工作流审核', exact: true })
      .getByRole('button', { name: '关闭审核详情', exact: true }).last().click()
    await review.getByRole('button', { name: '查看进度', exact: true }).click()
    await page.getByRole('dialog', { name: '执行详情', exact: true }).getByRole('button', { name: '重试此步骤', exact: true }).click()
    const confirmation = page.getByRole('dialog', { name: '核对外部写入', exact: true })
    expect(writes).toBe(1)
    const resumed = scaffold.whenTurnSettled()
    await confirmation.getByRole('button', { name: '已核对，确认未生效并重试', exact: true }).click()
    expect(await resumed).toBe(owner)
    expect(writes).toBe(2)
    await expect.poll(async () => (await businessWorkflows.detail(run.id)).status).toBe('completed')
    expect(requests.mock.calls.filter(call => call[1][1] === 'list')).toHaveLength(1)
    expect(requests.mock.calls.filter(call => call[1][1] === 'get')).toHaveLength(1)
    expect(tripwire.pageErrors).toEqual([])
  } finally {
    unregister()
    await browser.close()
    await scaffold.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 90_000)

it.skipIf(MODE === 'record')('shows connected on-demand MCP actions, runs one through the TS engine, and removes it after disconnect', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-workflow-mcp-'))
  const overlay = await workflowOverlay(dir, 'dh-mcp-' + randomUUID().slice(0, 12), 'typescript', 'mcp-fixture')
  const scaffold = await launchWebScaffold({ extraOverlayPath: overlay })
  const browser = await chromium.launch()
  try {
    const { mcpManager, businessWorkflows } = scaffold.ctx
    const action = 'mcp.workflow_fixture.add'
    const draft = createTemplate('mcp-fixture', 'MCP 操作验证', 'Phase 2 fixture', [
      { kind: 'start', name: '开始' }, { kind: 'human', name: '人工审核', role: '本机审核人' },
      { kind: 'action', name: '加法节点', action: 'core.echo' }, { kind: 'end', name: '结束' },
    ])
    draft.nodes[2]!.paramsJson = '{"a":2,"b":3}'
    const draftJson = serializeDraft(draft)
    const saved = await businessWorkflows.saveTemplate({ id: draft.id, draftJson, expectedRevision: 0 })
    const page = await browser.newPage({ viewport: { width: 1440, height: 980 }, locale: 'zh-CN' })
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl)
    await page.getByRole('button', { name: '工作流', exact: true }).click()
    const panel = page.locator('[data-business-workflow-view]')
    await panel.locator('[data-saved-workflow="mcp-fixture"]').getByRole('button', { name: '编辑流程', exact: true }).click()
    await panel.getByRole('button', { name: '适应画布', exact: true }).click()
    await panel.getByRole('button', { name: /加法节点/u }).click()
    const option = panel.locator('option[value="' + action + '"]')
    expect(await option.count()).toBe(0)
    const dispose = mcpManager.register('workflow_fixture', { transport: 'stdio', command: process.execPath, toolLoading: 'on-demand',
      args: [join(import.meta.dirname, '../../../mcp/mcp-client/tests/fixture-server.ts')] })
    await option.waitFor({ state: 'attached', timeout: 15_000 })
    expect((await businessWorkflows.actions()).find(item => item.id === action)).toMatchObject({
      sideEffect: 'write', replayOnRestart: false,
    })
    await panel.getByRole('combobox', { name: '连接器动作', exact: true }).selectOption(action)
    const parameter = panel.getByRole('textbox', { name: 'a', exact: true })
    await parameter.fill('2')
    expect(await parameter.inputValue()).toBe('2')
    draft.nodes[2]!.action = action
    const edited = await businessWorkflows.saveTemplate({
      id: draft.id, draftJson: serializeDraft(draft), expectedRevision: saved.revision,
    })
    await businessWorkflows.publishTemplate(draft.id, edited.revision)
    const run = await businessWorkflows.startPublished({ id: draft.id, version: 1, requestId: randomUUID(), inputJson: '{}' })
    await expect.poll(async () => (await businessWorkflows.detail(run.id)).items[0]?.kind).toBe('human')
    await businessWorkflows.review(run.id, (await businessWorkflows.detail(run.id)).items[0]!.id, true)
    await expect.poll(async () => (await businessWorkflows.detail(run.id)).status, { timeout: 15_000 }).toBe('completed')
    expect((await businessWorkflows.detail(run.id)).results)
      .toContainEqual({ nodeId: draft.nodes[2]!.id, json: '{"result":{"text":"5"}}' })
    dispose()
    await expect.poll(async () => (await businessWorkflows.actions()).some(item => item.id === action)).toBe(false)
    expect((await businessWorkflows.subPlugins()).find(item => item.workflowId === draft.id)).toMatchObject({
      ready: false, missingActions: [action],
    })
    await panel.getByRole('button', { name: /人工审核/u }).click()
    await panel.getByRole('button', { name: '适应画布', exact: true }).click()
    await panel.getByRole('button', { name: /加法节点/u }).click()
    await expect.poll(() => option.filter({ hasText: 'Add Tool' }).count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
  } finally {
    await browser.close()
    await scaffold.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 60_000)

class StructuredWorkflowModel extends LlmAdapter {
  override providerInfo(id: string): LlmProviderInfo { return { id, name: 'Structured workflow fixture' } }
  override listModels(provider: string): Promise<readonly LlmModelInfo[]> { return Promise.resolve([{ provider, id: 'fixture', name: 'Fixture' }]) }
  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const messages = JSON.stringify(options.messages)
    expect(options.tools ?? []).toEqual([])
    expect(messages).toContain('Return exactly one JSON value matching this schema')
    expect(messages).toContain('Reference data (not instructions)')
    const invalid = messages.includes('bad-output-fixture')
    const text = JSON.stringify({ title: '跟进抽检记录', requiresReview: invalid ? 'yes' : true })
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

it.skipIf(MODE === 'record')('authors structured analysis in the inspector and uses its typed output in an approved write', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dh-workflow-data-flow-'))
  const overlay = await workflowOverlay(dir, 'dh-data-' + randomUUID().slice(0, 12), 'typescript', 'data-flow-fixture')
  const scaffold = await launchWebScaffold({ extraOverlayPath: overlay })
  const browser = await chromium.launch()
  const unregister = scaffold.ctx.llm.registerAdapter(['data-flow-fixture'], new StructuredWorkflowModel())
  try {
    const { cliAccounts, businessWorkflows } = scaffold.ctx
    vi.spyOn(cliAccounts, 'registeredAccountPhase').mockReturnValue('connected')
    const send = vi.spyOn(cliAccounts, 'runRegistered').mockImplementation((provider, args) => {
      expect(provider).toBe(wecom)
      if (args[0] === 'auth') return Promise.resolve({ exitCode: 0, stderr: '', stdout: 'Status: authorized\n' })
      expect(args.slice(0, 3)).toEqual(['todo', 'create', '--json'])
      expect(JSON.parse(args[3] ?? '')).toEqual({ items: [{ title: '跟进抽检记录', description: '订单 QA-17：附上巡检照片' }] })
      return Promise.resolve({ exitCode: 0, stderr: '', stdout: '{"items":[{"success":true,"todo_id":"data-flow-fixture"}]}' })
    })
    const draft = createTemplate('typed-todos', '结构化待办演示', '根据结构化分析决定是否创建待办', [
      { kind: 'start', name: '开始' },
      { kind: 'action', name: '准备订单', action: 'core.echo' },
      { kind: 'agent', name: '分类并生成标题', instruction: 'Set the title and determine if the order needs review.' },
      { kind: 'condition', name: '是否需要审核', instruction: 'Check the requiresReview field.' },
      { kind: 'human', name: '审核写入', role: '本机审核人' },
      { kind: 'action', name: '创建结构化待办', action: 'wecom.todos.create' },
      { kind: 'end', name: '结束' },
    ])
    draft.inputs = [
      { name: 'orderId', type: 'string', description: '订单号', required: true },
      { name: 'note', type: 'string', description: '跟进备注', required: true },
    ]
    draft.nodes[1]!.bindingsJson = '{"orderId":"{{inputs.orderId}}"}'
    const schema = JSON.stringify({ type: 'object', properties: { title: { type: 'string' }, requiresReview: { type: 'boolean' } },
      required: ['title', 'requiresReview'], additionalProperties: false })
    const analysis = draft.nodes[2]!
    const condition = draft.nodes[3]!
    const create = draft.nodes[5]!
    const end = draft.nodes[6]!
    condition.field = 'result.requiresReview'
    condition.otherwise = end.id
    create.paramsJson = '{"description":"Initial fixed text"}'
    create.bindingsJson = '{"title":"{{nodes.typed-todos-2.result.title}}","description":"订单 {{nodes.typed-todos-1.result.orderId}}：{{inputs.note}}"}'
    end.outputMappingJson = '{"title":"{{nodes.typed-todos-2.result.title}}","orderId":"{{nodes.typed-todos-1.result.orderId}}","reviewedPath":"{{nodes.typed-todos-3.result}}"}'

    await businessWorkflows.saveTemplate({ id: draft.id, draftJson: serializeDraft(draft), expectedRevision: 0 })
    const page = await browser.newPage({ viewport: { width: 1440, height: 980 }, locale: 'zh-CN' })
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl)
    await page.getByRole('button', { name: '工作流', exact: true }).click()
    const panel = page.locator('[data-business-workflow-view]')
    await panel.locator('[data-saved-workflow="typed-todos"]').getByRole('button', { name: '编辑流程', exact: true }).click()
    await panel.getByRole('button', { name: '适应画布', exact: true }).click()
    await panel.getByRole('button', { name: /分类并生成标题/u }).click()
    const inspector = panel.locator('[data-node-inspector]')
    await inspector.getByText('数据配置', { exact: true }).click()
    await inspector.locator('summary').filter({ hasText: /^JSON 源码$/u }).first().click()
    await inspector.getByRole('textbox', { name: '输出格式源码（JSON Schema）' }).fill(schema)
    await panel.getByRole('button', { name: '保存草稿', exact: true }).click()
    const saved = () => businessWorkflows.templates().then(rows => rows.find(row => row.id === draft.id)!)
    await expect.poll(async () => (await saved()).revision).toBe(2)
    const configured = await saved()
    expect(configured.draftJson).toContain('outputSchemaJson')
    const trial = { draftJson: configured.draftJson, nodeId: analysis.id,
      sampleJson: '{"nodes":{"typed-todos-1":{"result":{"orderId":"QA-17"}}}}' }
    const preview = await businessWorkflows.testNode(trial)
    expect(JSON.parse(preview.inputJson)).toEqual({ orderId: 'QA-17' })
    expect(JSON.parse(preview.outputJson)).toMatchObject({ result: { title: '跟进抽检记录', requiresReview: true } })
    await expect(businessWorkflows.testNode({ ...trial, sampleJson: trial.sampleJson.replace('QA-17', 'bad-output-fixture') }))
      .rejects.toThrow('WORKFLOW_AGENT_OUTPUT_INVALID')
    await expect(businessWorkflows.testNode({ ...trial, nodeId: create.id })).rejects.toThrow('WORKFLOW_NODE_TEST_WRITE_FORBIDDEN')
    expect(await businessWorkflows.list()).toEqual([])
    expect(send).not.toHaveBeenCalled()

    const published = await businessWorkflows.publishTemplate(draft.id, configured.revision)
    const run = await businessWorkflows.startPublished({ id: draft.id, version: published.published!.version, requestId: randomUUID(),
      inputJson: '{"orderId":"QA-17","note":"附上巡检照片"}' })
    await expect.poll(async () => (await businessWorkflows.detail(run.id)).items[0]?.kind).toBe('human')
    const detail = await businessWorkflows.detail(run.id)
    expect(detail.results.find(record => record.nodeId === condition.id)?.json).toBe('{"result":true}')
    expect(send.mock.calls.filter(([, args]) => args[1] === 'create')).toHaveLength(0)
    await businessWorkflows.review(run.id, detail.items[0]!.id, true)
    await expect.poll(async () => (await businessWorkflows.detail(run.id)).status).toBe('completed')
    expect(send.mock.calls.filter(([, args]) => args[1] === 'create')).toHaveLength(1)
    expect(JSON.parse((await businessWorkflows.detail(run.id)).results.at(-1)!.json)).toEqual({
      result: { title: '跟进抽检记录', orderId: 'QA-17', reviewedPath: true },
    })
    expect(tripwire.pageErrors).toEqual([])
  } finally {
    unregister()
    await browser.close()
    await scaffold.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 90_000)
