/** Runs under the official repository's own Web scaffold and module resolver. */
import { randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, type GenerateOptions, type LlmModelInfo, type LlmProviderInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { launchWebScaffold, watchConsole, type WebScaffold } from '../../../../../apps/web/tests/scaffold.ts'
import type { BusinessWorkflows } from '../../src/index.ts'
import type { ProcessId } from '../../src/shared/runtime.ts'
import type { WorkflowDraft } from '../../src/shared/types.ts'

const packageName = '@ztt/dsh-business-workflow'
const sampleName = '@ztt/wf-wecom-triage'
const sampleId = 'ztt.wecom-triage'
const endpoint = 'businessWorkflows/health'
const modelProvider = 'test-workflow-analysis'
const modes = { timeout: 12_000 }

class ReviewModel extends LlmAdapter {
  override providerInfo(id: string): LlmProviderInfo { return { id, name: 'Workflow fixture' } }
  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: 'fixture', name: 'Fixture' }])
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    expect(options.tools ?? []).toEqual([])
    expect(JSON.stringify(options.messages)).toContain('Inspect the fixture report')
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text',
      text: '{"needsFollowUp":true,"title":"Fixture follow-up","description":"Review the test report"}' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function workflowService(ctx: Context): BusinessWorkflows {
  const service = ctx.get('businessWorkflows')
  if (!service) throw new Error('The platform service is not mounted')
  return service
}

async function enable(scaffold: WebScaffold, name: string, enabled: boolean): Promise<void> {
  const result = await scaffold.ctx.pluginManager.setBundleEnabled(name, enabled)
  expect(result.application, JSON.stringify(result)).toBe('applied')
}

async function health(scaffold: WebScaffold): Promise<unknown> {
  const response = await scaffold.hostFetch('/api/' + endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: endpoint, payload: { args: {} } }),
  })
  expect(response.ok).toBe(true)
  return (await response.json() as { result: unknown }).result
}

function toolDraft(draft: WorkflowDraft, action: string): WorkflowDraft {
  const start = draft.nodes.find(node => node.kind === 'start')
  const human = draft.nodes.find(node => node.kind === 'human')
  const tool = draft.nodes.find(node => node.kind === 'action')
  const end = draft.nodes.find(node => node.kind === 'end')
  if (!start || !human || !tool || !end) throw new Error('Invalid fixture graph')
  const node = (value: typeof start) => ({ ...value, expected: '', instruction: '', otherwise: '', source: '', field: '' })
  return {
    ...draft, id: 'official-tool-check', name: 'Official registry execution', layout: undefined,
    nodes: [
      { ...node(start), next: human.id },
      { ...node(human), source: start.id, field: 'result', next: tool.id },
      { ...node(tool), action, paramsJson: '{}', source: human.id, field: 'result', next: end.id },
      { ...node(end), next: '' },
    ],
  }
}

async function reviewGate(service: BusinessWorkflows, id: ProcessId) {
  await expect.poll(async () => (await service.detail(id)).items[0]?.kind, modes).toBe('human')
  const [current] = (await service.detail(id)).items
  if (!current) throw new Error('The review gate is missing')
  return current.id
}

it('hot-loads both workflow layers, persists a review across a Host restart and releases the Remotes', async () => {
  const platform = process.env.DSH_WORKFLOW_PLATFORM_FIXTURE
  const sample = process.env.DSH_WORKFLOW_SAMPLE_FIXTURE
  if (!platform || !sample) throw new Error('The built platform and sample fixture paths are required')
  const scratch = await mkdtemp(join(tmpdir(), 'official-workflow-run-'))
  const overlay = join(scratch, 'test-model.patch.yml')
  const profiles = { packages: [{ dir: platform }, { dir: sample }] }
  const boot = () => launchWebScaffold({ extraOverlayPath: overlay, profile: profiles })
  const browser = await chromium.launch()
  let scaffold: WebScaffold | undefined
  let wecomWrites = 0
  function simulateWeCom(target: WebScaffold): void {
    const accounts = target.ctx.get('cliAccounts')
    if (!accounts) throw new Error('Official CLI accounts service could not start')
    Object.assign(accounts, {
      registeredAccountPhase: () => 'connected',
      runRegistered: (_provider: string, args: string[]) => {
        if (args[0] === 'auth') return Promise.resolve({ exitCode: 0, stderr: '', stdout: 'Status: authorized\n' })
        const creating = args[1] === 'create'
        if (creating) wecomWrites++
        const items = creating
          ? [{ success: true, todo_id: 'fixture-follow-up', title: 'Fixture follow-up' }]
          : [{ todo_id: 'fixture-pending', title: 'Inspect the fixture report' }]
        return Promise.resolve({ exitCode: 0, stderr: '', stdout: JSON.stringify({ items }) })
      },
    })
    target.ctx.emit('workflow-actions/changed')
  }
  try {
    await writeFile(overlay, '- id: agent-default-model\n  config:\n    provider: ' + modelProvider + '\n    model: fixture\n')
    scaffold = await boot()
    const ctx = scaffold.ctx
    expect(ctx.get('businessWorkflows')).toBeUndefined()
    expect(ctx.typert.local.get(endpoint)).toBeUndefined()
    expect(ctx.typert.remotes.get(endpoint)).toBeUndefined()
    expect(Reflect.get(ctx.tools, 'listGlobalRegistrations')).toBeUndefined()
    expect(Reflect.get(ctx.tools, 'executeGlobalRegistration')).toBeUndefined()
    expect(Reflect.get(ctx.get('cliAccounts') ?? {}, 'runRegistered')).toBeUndefined()
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
    const console = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl)
    const panelButton = page.getByRole('button', { name: '工作流', exact: true })
    await page.getByRole('navigation', { name: '全局面板' }).waitFor()
    expect(await panelButton.count()).toBe(0)

    await enable(scaffold, packageName, true)
    await expect.poll(() => ctx.typert.local.get(endpoint)?.method, modes).toBe('health')
    await panelButton.click()
    await page.getByRole('tab', { name: '我的流程' }).waitFor()
    expect(await health(scaffold)).toMatchObject({ ok: true, value: { connected: true, engine: 'typescript' } })
    const service = workflowService(ctx)

    let toolCalls = 0
    const dropTool = ctx.tools.register({
      name: 'factory_fixture_status', description: 'Read a fixture status', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] },
      execute: async () => { toolCalls++; return 'fixture completed' },
    })
    await expect.poll(async () => (await service.actions()).some(action => action.provider === 'host-tools'
      && action.title.en === 'factory_fixture_status'), modes).toBe(true)
    const actions = await service.actions()
    const action = actions.find(item => item.provider === 'host-tools' && item.title.en === 'factory_fixture_status')
    if (!action) throw new Error('The tool did not reach the platform catalog')
    expect(action).toMatchObject({ sideEffect: 'write', replayOnRestart: false })
    const exposedNames = actions.filter(item => item.provider === 'host-tools').map(item => item.title.en)
    expect(exposedNames).toEqual(['factory_fixture_status'])
    const source = JSON.parse(await readFile(join(sample, 'workflow.json'), 'utf8')) as { draft: WorkflowDraft }
    const draft = toolDraft(source.draft, action.id)
    const saved = await service.saveTemplate({ id: draft.id, draftJson: JSON.stringify({ version: 1, draft }), expectedRevision: 0 })
    const published = await service.publishTemplate(saved.id, saved.revision)
    const run = await service.startPublished({ id: saved.id, version: published.published?.version ?? 0, inputJson: '{}', requestId: randomUUID() })
    await service.review(run.id, await reviewGate(service, run.id), true)
    await expect.poll(async () => (await service.detail(run.id)).status, modes).toBe('completed')
    expect((await service.detail(run.id)).results.map(row => row.json)).toContain('{"result":"fixture completed"}')
    expect(toolCalls).toBe(1)
    dropTool()
    await expect.poll(async () => (await service.actions()).some(item => item.id === action.id), modes).toBe(false)

    await enable(scaffold, sampleName, true)
    const card = page.locator('[data-workflow-package="' + sampleId + '"]')
    const activate = card.getByRole('button', { name: '一键启用' })
    await card.getByText('依赖未就绪', { exact: true }).waitFor()
    expect(await activate.isDisabled()).toBe(true)
    await expect(service.activateWorkflowPackage(sampleId)).rejects.toThrow('WORKFLOW_PACKAGE_DEPENDENCIES_MISSING')
    simulateWeCom(scaffold)
    ctx.llm.registerAdapter([modelProvider], new ReviewModel())
    await card.getByText('依赖就绪', { exact: true }).waitFor()
    await activate.click()
    await card.getByText('已启用 · v1', { exact: true }).waitFor()
    const managed = (await service.templates()).find(item => item.managedPackage?.id === sampleId)
    if (!managed) throw new Error('The content package did not publish')
    const triage = await service.startPublished({ id: managed.id, version: 1, inputJson: '{}', requestId: randomUUID() })
    const receipt = await reviewGate(service, triage.id)
    expect(wecomWrites).toBe(0)
    const beforeRestart = await service.detail(triage.id)
    const storage = join(scaffold.workspaceCwd, '.dsh-storages')
    const journal = join(scratch, 'journal')
    await mkdir(journal)
    for (const file of await readdir(storage)) {
      if (file.startsWith('business_workflow')) await cp(join(storage, file), join(journal, file), { recursive: true })
    }
    expect(await readdir(journal)).toContain('business_workflow_runtime.json')

    await enable(scaffold, sampleName, false)
    await card.waitFor({ state: 'detached' })
    await enable(scaffold, packageName, false)
    await panelButton.waitFor({ state: 'detached' })
    expect(ctx.get('businessWorkflows')).toBeUndefined()
    expect(ctx.typert.local.get(endpoint)).toBeUndefined()
    expect(ctx.typert.remotes.get(endpoint)).toBeUndefined()
    await enable(scaffold, packageName, true)
    await panelButton.click()
    await page.getByRole('tab', { name: '我的流程' }).waitFor()
    expect(console.warnings).toEqual([])
    expect(console.pageErrors).toEqual([])
    await page.close()
    const firstHost = scaffold
    scaffold = undefined
    await firstHost.close()

    scaffold = await boot()
    await cp(journal, join(scaffold.workspaceCwd, '.dsh-storages'), { recursive: true })
    simulateWeCom(scaffold)
    await enable(scaffold, packageName, true)
    const restarted = workflowService(scaffold.ctx)
    const restored = await restarted.detail(triage.id)
    expect(restored.results).toEqual(beforeRestart.results)
    expect(restored.items[0]?.id).toBe(receipt)
    expect((await restarted.detail(run.id)).status).toBe('completed')
    await restarted.review(triage.id, receipt, true)
    await expect.poll(async () => (await restarted.detail(triage.id)).status, modes).toBe('completed')
    expect(wecomWrites).toBe(1)
    expect((await restarted.detail(triage.id)).results.map(row => row.json).join('\n')).toContain('fixture-follow-up')

    await enable(scaffold, packageName, false)
    expect(scaffold.ctx.typert.local.get(endpoint)).toBeUndefined()
  } finally {
    await browser.close()
    await scaffold?.close()
    await rm(scratch, { recursive: true, force: true })
  }
}, 100_000)
