// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState, useSyncExternalStore } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import * as Browser from '../src/client/index.ts'
import type { ConversationFollow, ProcessDetail, ProcessId, StartProcessRequest, SaveTemplateRequest,
  WorkflowTemplate, WorkItemId } from '../src/shared/runtime.ts'
import type { EngineState } from '../src/client/engine-controller.ts'
import { WorkbenchPage } from '../src/client/WorkbenchPage.tsx'
import { WorkflowPluginExportDialog } from '../src/client/WorkflowPluginExportDialog.tsx'
import { WORKFLOW_PLUGIN_REPOSITORY } from '../src/shared/workflow-plugin-export.ts'
import { SchemaParamForm } from '../src/client/SchemaParamForm.tsx'
import { ConversationProcessCard } from '../src/client/ConversationProcessCard.tsx'
import { ConversationProgress } from '../src/client/ConversationProgress.tsx'
import { createNode, createTemplate, serializeDraft } from '../src/shared/draft.ts'
import { createWorkbenchStore } from '../src/client/store.ts'
import { zh, en, NS } from '../src/client/locales.ts'
import { connectorParameterProperties } from '../src/shared/connector-parameters.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it.each([true, false])('owns only the Remote it mounts (pre-mounted: %s)', async (preMounted) => {
  const ctx = new Context()
  try {
    await ctx.plugin(SlotRegistry).await()
    const locale = new LocaleRuntime(ctx)
    ctx.provide('locale', locale)
    ctx.slots.installLocale(locale)
    const businessWorkflows = {
      templates: () => Promise.resolve({ ok: true, value: [] }),
      health: () => Promise.resolve({ ok: true, value: { connected: false, version: '', error: '', refreshIntervalMs: 60000 } }),
    }
    const disposeRemote = vi.fn()
    const mount = vi.fn(async () => {
      const release = ctx.provide('remote.businessWorkflows', businessWorkflows as never)
      return async () => { release(); disposeRemote() }
    })
    ctx.provide('remote', { $mount: mount, businessWorkflows,
      $stream: () => ({ async *[Symbol.asyncIterator]() {}, dispose: async () => {} }) } as never)
    if (preMounted) ctx.provide('remote.businessWorkflows', businessWorkflows as never)
    ctx.provide('sessions', {} as never)
    const fiber = ctx.plugin(Browser)
    await fiber.await()
    expect(mount).toHaveBeenCalledTimes(preMounted ? 0 : 1)
    if (!preMounted) expect(mount).toHaveBeenCalledWith(expect.objectContaining({ package: '@deepseek-ai/dsh-business-workflow-workbench' }))
    const declare = () => ctx.slots.register({ name: 'root', children: {
      main: { kind: 'keyed', scope: 'root' }, 'sidebar.panellist': { kind: 'list', scope: 'root' },
      'conversation.input.left': { kind: 'list', scope: 'session' },
      'conversation.input.dock': { kind: 'list', scope: 'session' },
    } }, ({ renderSlot }: PropsRenderSlots<'main' | 'sidebar.panellist'>) => <>
      {renderSlot('main', {}, { entryKey: 'business-workflow' })}
      {renderSlot('sidebar.panellist', { size: 18, active: false })}
    </>)
    const dispose = declare()
    await Promise.resolve()
    expect(ctx.slots.entries('main')[0]!.options.key).toBe('business-workflow')
    expect(ctx.slots.entries('sidebar.panellist')[0]!.options.id).toBe('business-workflow')
    expect(ctx.slots.entries('conversation.input.dock')[0]!.options.id).toBe('business-workflow-reviews')
    locale.setLocale('zh')
    expect(locale.bind(NS)('panel')).toBe(zh.panel)
    locale.setLocale('en')
    expect(locale.bind(NS)('panel')).toBe(en.panel)
    dispose()
    expect(ctx.slots.entries('main')).toEqual([])
    expect(ctx.slots.entries('conversation.input.dock')).toEqual([])
    declare()
    await Promise.resolve()
    expect(ctx.slots.entries('main')).toHaveLength(1)
    expect(ctx.slots.entries('conversation.input.dock')).toHaveLength(1)
    await fiber.dispose()
    expect(disposeRemote).toHaveBeenCalledTimes(preMounted ? 0 : 1)
    expect(ctx.get('remote.businessWorkflows')).toBe(preMounted ? businessWorkflows : undefined)
    expect(ctx.slots.entries('main')).toEqual([])
    expect(ctx.slots.entries('sidebar.panellist')).toEqual([])
    expect(ctx.slots.entries('conversation.input.dock')).toEqual([])
  } finally { await ctx.fiber.dispose() }
})

function stubCanvas() {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
}
function translator(messages: typeof zh | typeof en): Parameters<typeof WorkbenchPage>[0]['t'] {
  return (key, values) => {
    let value: string = Object.hasOwn(messages, key) ? messages[key as keyof typeof zh] : key
    for (const [name, replacement] of Object.entries(values ?? {})) value = value.replace('{' + name + '}', String(replacement))
    return value
  }
}

const t = translator(zh)

function mountWorkbench(
  overrides: Partial<Omit<Parameters<typeof WorkbenchPage>[0], 'actions' | 'useStore' | 't'>> = {},
  engineOverrides: Partial<EngineState> = {},
) {
  stubCanvas()
  const store = createWorkbenchStore(t).create()
  const engine: EngineState = { health: { engine: 'typescript', connected: true, version: '', error: '', refreshIntervalMs: 60000 },
    templates: [], actions: [], subPlugins: [], workflowPackages: [], runs: [], detail: null, busy: false, testingNodeId: null, error: '', ...engineOverrides }
  function Harness() {
    const value = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot(), () => store.getSnapshot())
    return <WorkbenchPage t={t} actions={store.actions} useStore={selector => selector(value)}
      download={() => {}} downloadPackage={() => {}}
      useEngine={selector => selector(engine)} saveTemplate={async () => undefined} publishTemplate={async () => undefined}
      unpublishTemplate={async () => undefined} deleteTemplate={async () => false}
      activateWorkflowPackage={async () => undefined} deactivateWorkflowPackage={async () => undefined}
      forkWorkflowPackage={async () => undefined}
      testNode={() => Promise.reject(new Error('Missing fixture result'))}
      listTriggers={() => Promise.resolve([])} saveTrigger={() => Promise.reject(new Error('Missing trigger fixture'))}
      deleteTrigger={() => Promise.resolve()} runTriggerNow={() => Promise.reject(new Error('Missing trigger run fixture'))}
      startPublishedProcess={async () => undefined} refreshEngine={() => {}} startProcess={async () => undefined}
      openProcess={() => {}} configureSubPlugin={() => {}} retryProcess={() => {}} reviewProcess={() => {}}
      arriveProcess={() => {}} cancelProcess={() => {}} {...overrides} />
  }
  render(<Harness />)
  return store
}

const progressId = brandString<ProcessId>('conversation-progress')
const progressTask = { processId: progressId, taskId: brandString<WorkItemId>('pending-approval'), name: 'Local approval' }
const progressRun: ProcessDetail = {
  id: progressId, name: 'Owned workflow', status: 'running', startedAt: '', endedAt: '',
  draftJson: serializeDraft(createTemplate('owned-workflow', 'Owned workflow', '', [
    { kind: 'start', name: 'Start' }, { kind: 'human', name: progressTask.name }, { kind: 'end', name: 'End' },
  ])),
  inputJson: '{}', ownerSessionId: 'progress-owner', workflowId: 'owned-workflow', workflowVersion: 1, completed: [], results: [],
  items: [{ id: brandString<WorkItemId>('blocked-step'), nodeId: 'owned-workflow-1', name: 'Blocked step',
    kind: 'action', status: 'failed', error: 'FIXTURE_ERROR', retryable: true }],
}

it('offers exact card actions and keeps the reminder action out of pending approvals', () => {
  const follow: ConversationFollow = { processId: progressId, name: progressRun.name, phase: 'blocked',
    step: 'Blocked step', previousStep: 'Start', stepKind: 'action', simulated: false }
  const events = { openReview: vi.fn(), openProgress: vi.fn(), followProcess: vi.fn(),
    refreshReviews: vi.fn(), unfollowProcess: vi.fn(), cancelProcess: vi.fn() }
  const props = { id: progressId, follow, name: progressRun.name, tasks: [], running: false, busy: false, t, ...events }
  const view = render(<ConversationProcessCard {...props} />)
  const openMenu = () => { fireEvent.click(screen.getByRole('button', { name: zh.progressMore })) }
  openMenu()
  expect(screen.getByRole('menuitem', { name: zh.progressRefresh })).toBeTruthy()
  expect(screen.getByRole('menuitem', { name: zh.followResume })).toBeTruthy()
  fireEvent.click(screen.getByRole('menuitem', { name: zh.progressUnfollow }))
  expect(events.unfollowProcess).toHaveBeenCalledWith(progressId)
  openMenu()
  fireEvent.click(screen.getByRole('menuitem', { name: zh.progressCancel }))
  expect(events.cancelProcess).toHaveBeenCalledWith(progressId)

  view.rerender(<ConversationProcessCard {...props} follow={{ ...follow, phase: 'human' }} tasks={[progressTask]} busy />)
  openMenu()
  expect(screen.queryByRole('menuitem', { name: zh.progressUnfollow })).toBeNull()
  expect(screen.getByRole('menuitem', { name: zh.progressCancel })).toHaveProperty('disabled', true)
})

it('shows retryable runs and localized action errors in progress, and keeps terminal runs read only', () => {
  const events = { closeProgress: vi.fn(), refreshReviews: vi.fn(), openReview: vi.fn(), openProgress: vi.fn(),
    retryProgress: vi.fn(), unfollowProcess: vi.fn(), cancelProcess: vi.fn() }
  const props = { progress: { id: progressId, detail: progressRun, error: '' }, busy: false, canUnfollow: true,
    actionError: zh['progressActionError.cancel'], t, ...events }
  const view = render(<ConversationProgress {...props} />)
  expect(screen.getByRole('alert').textContent).toBe(zh['progressActionError.cancel'])
  fireEvent.click(screen.getByRole('button', { name: zh.progressUnfollow }))
  fireEvent.click(screen.getByRole('button', { name: zh.progressCancel }))
  expect(events.unfollowProcess).toHaveBeenCalledWith(progressId)
  expect(events.cancelProcess).toHaveBeenCalledWith(progressId)

  const human: ProcessDetail = { ...progressRun, items: [{ id: progressTask.taskId, nodeId: 'owned-workflow-1',
    name: progressTask.name, kind: 'human', status: 'waiting', error: '' }] }
  view.rerender(<ConversationProgress {...props} progress={{ ...props.progress, detail: human }} />)
  expect(screen.queryByRole('button', { name: zh.progressUnfollow })).toBeNull()
  expect(screen.getByRole('button', { name: zh.progressCancel })).toBeTruthy()
  const terminal = { ...human, status: 'canceled' as const, items: [] }
  view.rerender(<ConversationProgress {...props} progress={{ ...props.progress, detail: terminal }} actionError="" />)
  expect(screen.queryByRole('button', { name: zh.progressUnfollow })).toBeNull()
  expect(screen.queryByRole('button', { name: zh.progressCancel })).toBeNull()
})

it('has four main destinations, edits an immersive draft, and restores a deleted node', () => {
  const store = mountWorkbench()
  const navigation = screen.getByRole('tablist', { name: zh.panel })
  expect(within(navigation).getAllByRole('tab').map(item => item.textContent))
    .toEqual([zh.flows, zh.instances, zh.inbox, zh.triggers])
  fireEvent.click(screen.getAllByRole('button', { name: zh.edit })[0]!)
  expect(screen.queryByRole('tablist')).toBeNull()
  fireEvent.change(screen.getByLabelText(zh.flowName), { target: { value: 'Order A review' } })
  fireEvent.click(screen.getByRole('button', { name: '添加系统动作节点' }))
  const added = store.getSnapshot().selectedNode
  fireEvent.click(screen.getByRole('button', { name: zh.delete }))
  expect(document.querySelector('[data-workflow-node="' + added + '"]')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: zh.undo }))
  expect(document.querySelector('[data-workflow-node="' + added + '"]')).not.toBeNull()
  fireEvent.keyDown(screen.getByLabelText(zh.nodeName), { key: 'z', ctrlKey: true })
  expect(document.querySelector('[data-workflow-node="' + added + '"]')).not.toBeNull()
  fireEvent.click(screen.getByRole('button', { name: zh.redo }))
  expect(document.querySelector('[data-workflow-node="' + added + '"]')).toBeNull()
})

it('confirms saved deletions at the shown revision and explains why published workflows cannot be deleted', async () => {
  const deleteTemplate = vi.fn(async () => true)
  const draftJson = (id: string, name: string) => serializeDraft(createTemplate(id, name, '', [
    { kind: 'start', name: 'Start' }, { kind: 'end', name: 'End' },
  ]))
  const saved = { id: 'saved-flow', tenantId: 'test', revision: 7, lastVersion: 0, updatedAt: '',
    draftJson: draftJson('saved-flow', 'Saved flow'), published: null }
  const publishedJson = draftJson('public-flow', 'Published flow')
  const published = { ...saved, id: 'public-flow', lastVersion: 1, draftJson: publishedJson,
    published: { version: 1, definitionId: 'fixture', draftJson: publishedJson, publishedAt: '' } }
  const store = mountWorkbench({ deleteTemplate }, { templates: [saved, published], error: 'WORKFLOW_DELETE_HAS_TRIGGERS' })
  const card = (name: string) => within(screen.getByRole('heading', { name }).closest('article')!)
  const publishedCard = card('Published flow')
  expect(publishedCard.getByRole<HTMLButtonElement>('button', { name: zh.deleteFlow }).disabled).toBe(true)
  expect(publishedCard.getByText(zh.deletePublishedFlowHint)).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toBe(zh.deleteFlowHasTriggers)
  fireEvent.click(card('Saved flow').getByRole('button', { name: zh.edit }))
  fireEvent.click(screen.getByRole('button', { name: zh.back }))
  expect(store.getSnapshot().saved[saved.id]?.revision).toBe(7)
  fireEvent.click(card('Saved flow').getByRole('button', { name: zh.deleteFlow }))
  fireEvent.click(card('Saved flow').getByRole('button', { name: zh.cancelDeleteFlow }))
  expect(card('Saved flow').queryByRole('button', { name: zh.confirmDeleteFlow })).toBeNull()
  expect(deleteTemplate).not.toHaveBeenCalled()
  fireEvent.click(card('Saved flow').getByRole('button', { name: zh.deleteFlow }))
  await act(async () => { fireEvent.click(card('Saved flow').getByRole('button', { name: zh.confirmDeleteFlow })) })
  expect(deleteTemplate).toHaveBeenCalledExactlyOnceWith(saved.id, 7)
  expect(store.getSnapshot().saved[saved.id]).toBeUndefined()
  expect(store.getSnapshot().drafts.some(item => item.id === saved.id)).toBe(false)
})

it('removes a confirmed unsaved draft and keeps all built-in examples', () => {
  const deleteTemplate = vi.fn(async () => true)
  const store = mountWorkbench({ deleteTemplate })
  const original = store.getSnapshot().drafts
  expect(screen.queryByRole('button', { name: zh.deleteFlow })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: zh.newFlow }))
  const id = store.getSnapshot().selectedId
  fireEvent.click(screen.getByRole('button', { name: zh.back }))
  fireEvent.click(screen.getByRole('button', { name: zh.deleteFlow }))
  expect(store.getSnapshot().drafts.some(item => item.id === id)).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: zh.confirmDeleteFlow }))
  expect(screen.queryByRole('button', { name: zh.deleteFlow })).toBeNull()
  expect(store.getSnapshot().drafts).toEqual(original)
  expect(store.getSnapshot()).toMatchObject({ selectedId: original[0]!.id, view: 'flows' })
  expect(deleteTemplate).not.toHaveBeenCalled()
})

it('passes boolean false as a startup field and reuses the same request if the run response is missing', async () => {
  const startProcess = vi.fn(async (_: StartProcessRequest) => undefined)
  mountWorkbench({ startProcess })
  const sample = screen.getAllByRole('article').find(card => card.textContent?.includes(zh.engineSample))!
  fireEvent.click(within(sample).getByRole('button', { name: zh.edit }))
  fireEvent.click(screen.getByRole('button', { name: zh.runWorkflow }))
  const dialog = screen.getByRole('dialog', { name: zh.runWorkflow })
  const submit = within(dialog).getByRole('button', { name: zh.runConfirm }) as HTMLButtonElement
  expect(submit.disabled).toBe(true)
  fireEvent.change(within(dialog).getByRole('combobox', { name: 'approved' }), { target: { value: 'false' } })
  expect(submit.disabled).toBe(false)
  await act(async () => { fireEvent.submit(dialog.querySelector('form')!) })
  await act(async () => { fireEvent.submit(dialog.querySelector('form')!) })
  expect(startProcess.mock.calls[0]?.[0].inputJson).toBe('{"approved":false}')
  expect(startProcess.mock.calls[1]?.[0].requestId).toBe(startProcess.mock.calls[0]?.[0].requestId)
})

it('publishes the saved revision and retains a later edit in the editor', async () => {
  let completeSave: ((record: WorkflowTemplate) => void) | undefined
  const saveTemplate = vi.fn((_request: SaveTemplateRequest) => new Promise<WorkflowTemplate>((resolve) => { completeSave = resolve }))
  const publishTemplate = vi.fn(async (_: string, _revision: number) => undefined)
  mountWorkbench({ saveTemplate, publishTemplate })
  fireEvent.click(screen.getAllByRole('button', { name: zh.edit })[0]!)
  const name = screen.getByLabelText(zh.flowName) as HTMLInputElement
  fireEvent.change(name, { target: { value: 'Saved snapshot' } })
  fireEvent.click(screen.getByRole('button', { name: zh.publish }))
  const input = saveTemplate.mock.calls[0]![0]
  fireEvent.change(name, { target: { value: 'Draft edited during save' } })
  await act(async () => {
    completeSave?.({ id: input.id, tenantId: 'fixture', revision: 1, draftJson: input.draftJson, lastVersion: 0, published: null,
      updatedAt: '2026-12-08T00:00:00.000Z' })
  })
  expect(publishTemplate).toHaveBeenCalledWith(input.id, 1)
  expect(name.value).toBe('Draft edited during save')
  expect(screen.getByText(zh.unsaved)).toBeTruthy()
})

it.each(['action', 'foreach'] as const)('resets parameter editing between %s nodes using the same action', (kind) => {
  const action = { id: 'tool.test', category: 'plugin', provider: 'fixture',
    title: { zh: '测试插件', en: 'Fixture plugin' }, description: { zh: '示例', en: 'Example' },
    sideEffect: 'read', available: true, replayOnRestart: false, outputSchema: {},
    inputSchema: { type: 'object', properties: { filters: { type: 'object' } } } } as const
  const store = mountWorkbench({}, { actions: [action] })
  fireEvent.click(screen.getByRole('button', { name: zh.newFlow }))
  const add = (): string => {
    act(() => {
      store.actions.add(kind)
      store.actions.editNode({ action: action.id, paramsJson: '{"filters":null}' })
    })
    return store.getSnapshot().selectedNode
  }
  const first = add(), second = add()
  act(() => { store.actions.selectNode(first) })
  const source = screen.getByText(zh.parameterSource).closest('details')
  if (!source) throw new Error('Expected parameter source controls')
  source.open = true
  fireEvent.change(screen.getByRole('textbox', { name: 'filters' }), { target: { value: '{"partial":' } })
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'filters' }).value).toBe('{"partial":')

  act(() => { store.actions.selectNode(second) })
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'filters' }).value).toBe('null')
  expect(screen.getByText(zh.parameterSource).closest('details')?.open).toBe(false)
})

it('keeps defaults out of draft parameters and unfolds saved optional fields when a node is reopened', () => {
  const action = { id: 'wecom.todos.list', category: 'connector', provider: 'wecom',
    title: { zh: '读取待办', en: 'Read todos' }, description: { zh: '读取未完成待办', en: 'Read pending todos' },
    sideEffect: 'read', available: true, replayOnRestart: true, outputSchema: {},
    inputSchema: { type: 'object', properties: connectorParameterProperties('wecom.todos.list') } } as const
  const store = mountWorkbench({}, { actions: [action] })
  fireEvent.click(screen.getByRole('button', { name: zh.newFlow }))
  act(() => {
    store.actions.add('action')
    store.actions.editNode({ action: action.id })
  })
  const optional = () => screen.getByText('可选参数（2 项）').closest('details')
  expect(optional()?.open).toBe(false)
  expect(screen.getByText(zh.parameterNoRequired)).toBeTruthy()
  const size = screen.getByPlaceholderText('默认 10')
  expect(size).toHaveProperty('value', '')
  const selected = store.getSnapshot().selectedNode
  act(() => {
    store.actions.add('action')
    store.actions.editNode({ action: action.id, paramsJson: '{"limit":5}' })
  })
  const configured = store.getSnapshot().selectedNode
  act(() => { store.actions.selectNode(selected) })
  expect(optional()?.open).toBe(false)
  act(() => { store.actions.selectNode(configured) })
  expect(optional()?.open).toBe(true)
  expect(screen.getByLabelText('每页条数')).toHaveProperty('value', '5')
  expect(screen.queryByRole('region', { name: zh.inspectorInput })).toBeNull()
  expect(screen.getByLabelText(zh.source)).toHaveProperty('value', selected)
  expect(screen.getByLabelText(zh.field)).toHaveProperty('value', 'result')

  act(() => { store.actions.editNode({ field: 'result.items' }) })
  act(() => { store.actions.selectNode(selected) })
  act(() => { store.actions.selectNode(configured) })
  const input = screen.getByRole('region', { name: zh.inspectorInput })
  expect(within(input).getByLabelText(zh.field)).toHaveProperty('value', 'result.items')
})

it.each([
  ['action', 'paramsJson', zh.actionParams],
  ['action', 'bindingsJson', zh.dataBindings],
  ['foreach', 'itemBindingsJson', zh.dataBindings],
] as const)('reopens invalid %s source in %s and keeps it open during repair', (kind, field, label) => {
  const store = mountWorkbench()
  fireEvent.click(screen.getByRole('button', { name: zh.newFlow }))
  const start = store.getSnapshot().selectedNode
  act(() => {
    store.actions.add(kind)
    store.actions.editNode({ [field]: '{"incomplete":' })
  })
  const selected = store.getSnapshot().selectedNode
  act(() => { store.actions.selectNode(start) })
  act(() => { store.actions.selectNode(selected) })

  const advanced = screen.getByText(zh.inspectorAdvanced).closest('details')
  const source = screen.getByText(zh.parameterSource).closest('details')
  expect(advanced?.open).toBe(true)
  expect(source?.open).toBe(true)
  const textarea = screen.getByRole('textbox', { name: label })
  expect(textarea.getAttribute('aria-invalid')).toBe('true')

  fireEvent.change(textarea, { target: { value: '{}' } })
  expect(textarea.getAttribute('aria-invalid')).toBe('false')
  expect(advanced?.open).toBe(true)
  expect(source?.open).toBe(true)
})

it.each([
  ['wecom.todos.create', 'title', zh, '待办标题', '例如：跟进抽检结果'],
  ['wecom.todos.create', 'title', en, 'Todo title', 'Example: Follow up on inspection'],
  ['feishu.tasks.create', 'summary', zh, '任务标题', '例如：核对车间日报'],
  ['feishu.tasks.create', 'summary', en, 'Task title', 'Example: Review daily report'],
] as const)('shows the %s example for %s in the form language', (action, field, messages, label, placeholder) => {
  const node = { ...createNode('connector', 'action', 'Test connector'), action }
  render(<SchemaParamForm node={node} schema={{ type: 'object', properties: connectorParameterProperties(action), required: [field] }}
    groups={[]} t={translator(messages)} onChange={() => {}} allowBindings />)
  const input = screen.getByRole('textbox', { name: label })
  expect(input.getAttribute('placeholder')).toBe(placeholder)
  expect(input).toHaveProperty('value', '')
})

const variableGroups = [{ key: 'inputs', name: '启动参数', fields: [
  { source: '', path: 'sample', expression: '{{inputs.sample}}', preview: '', valueType: 'string' },
  { source: '', path: 'other', expression: '{{inputs.other}}', preview: '', valueType: 'string' },
  { source: '', path: 'ids', expression: '{{inputs.ids}}', label: '待办编号', preview: '', valueType: 'array' },
] }] as const

function VariableEditorFixture({ property, bindingsJson = '' }: { property: Record<string, unknown>; bindingsJson?: string }) {
  const [node, setNode] = useState(() => ({ ...createNode('editor', 'action', 'Editor'), bindingsJson }))
  return <SchemaParamForm node={node} schema={{ type: 'object', properties: { value: property }, required: ['value'] }}
    groups={variableGroups} t={t} onChange={(patch) => { setNode(current => ({ ...current, ...patch })) }} allowBindings />
}

it.each(['integer', 'number', 'boolean', 'array', 'object', 'enum'] as const)('clears a whole %s binding back to its fixed editor', (type) => {
  const property = { title: '参数', ...(type === 'enum' ? { type: 'string', enum: ['one'] } : { type }) }
  render(<VariableEditorFixture property={property} bindingsJson='{"value":"{{inputs.sample}}"}' />)
  const binding = screen.getByRole('group', { name: '参数 的变量绑定' })
  expect(within(binding).getByText('启动参数 · sample')).toBeTruthy()
  fireEvent.click(within(binding).getByRole('button', { name: '清空 参数 的绑定' }))
  expect(screen.queryByRole('group', { name: '参数 的变量绑定' })).toBeNull()
  expect(screen.getByLabelText('参数')).toHaveProperty('value', '')
})

it('edits a single string reference as a mixed template and removes only the chosen occurrence', () => {
  render(<VariableEditorFixture property={{ type: 'string', title: '正文' }} bindingsJson='{"value":"{{inputs.sample}}"}' />)
  fireEvent.click(screen.getByRole('button', { name: zh.variableEditText }))
  const input = screen.getByRole('textbox', { name: '正文' })
  expect(input).toHaveProperty('value', '{{inputs.sample}}')
  fireEvent.change(input, { target: { value: '备注 {{inputs.sample}} · {{inputs.other}}' } })
  fireEvent.click(screen.getByRole('button', { name: '移除变量 启动参数 · sample' }))
  expect(input).toHaveProperty('value', '备注  · {{inputs.other}}')
  expect(screen.getByText('启动参数 · other')).toBeTruthy()
})

it('leaves composition keys alone and settles slash choices from a focused native field', async () => {
  render(<VariableEditorFixture property={{ type: 'string', title: '正文' }} />)
  const input = screen.getByRole('textbox', { name: '正文' })
  act(() => { input.focus() })
  fireEvent.compositionStart(input)
  fireEvent.change(input, { target: { value: '备注 /sa' } })
  for (const key of ['ArrowDown', 'ArrowUp', 'Enter', 'Escape', 'Tab']) {
    expect(fireEvent.keyDown(input, { key, isComposing: true })).toBe(true)
  }
  expect(screen.queryByRole('listbox')).toBeNull()
  fireEvent.compositionEnd(input)
  fireEvent.keyUp(input)
  fireEvent.change(input, { target: { value: '备注 /' } })
  const listbox = await screen.findByRole('listbox', { name: zh.variableSuggestions })
  expect(document.activeElement).toBe(input)
  expect(input.getAttribute('aria-controls')).toBe(listbox.id)
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  expect(input.getAttribute('aria-activedescendant')).toBe(within(listbox).getByRole('option', { name: /other/u }).id)
  fireEvent.keyDown(input, { key: 'Tab' })
  await waitFor(() => { expect(screen.queryByRole('listbox')).toBeNull() })
  expect(input).toHaveProperty('value', '备注 {{inputs.other}}')
  expect(document.activeElement).toBe(input)
})

it.each(['string', 'array'] as const)('filters %s slash choices when the Chinese change precedes composition end', (type) => {
  render(<VariableEditorFixture property={{ type, title: '参数' }} />)
  const input = screen.getByRole('textbox', { name: '参数' })
  act(() => { input.focus() })

  fireEvent.compositionStart(input)
  fireEvent.change(input, { target: { value: '/待办' } })
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(input.getAttribute('aria-invalid')).not.toBe('true')
  fireEvent.compositionEnd(input, { data: '待办' })

  const listbox = screen.getByRole('listbox', { name: zh.variableSuggestions })
  expect(within(listbox).getAllByRole('option')).toHaveLength(1)
  expect(within(listbox).getByRole('option', { name: /待办编号/u })).toBeTruthy()
  expect(input).toHaveProperty('value', '/待办')
  expect(document.activeElement).toBe(input)
})

it.each([
  ['Escape', 'array', '', ''],
  ['outside pointer', 'object', '', ''],
  ['blur', 'array', '{"value":["existing"]}', '["existing"]'],
] as const)('restores the compound parameter after dismissing a slash query by %s', (dismissal, type, paramsJson, original) => {
  const node = { ...createNode('editor', 'action', 'Editor'), paramsJson }
  const change = vi.fn()
  render(<>
    <SchemaParamForm node={node} schema={{ type: 'object', properties: { value: { type, title: '参数' } }, required: ['value'] }}
      groups={variableGroups} t={t} onChange={change} allowBindings />
    <button type="button">Outside</button>
  </>)
  const input = screen.getByRole('textbox', { name: '参数' })
  const outside = screen.getByRole('button', { name: 'Outside' })
  act(() => { input.focus() })
  fireEvent.change(input, { target: { value: '/ids' } })
  expect(within(screen.getByRole('listbox')).getByRole('option', { name: /待办编号/u })).toBeTruthy()
  expect(input).toHaveProperty('value', '/ids')

  if (dismissal === 'Escape') fireEvent.keyDown(input, { key: 'Escape' })
  else {
    if (dismissal === 'outside pointer') fireEvent.pointerDown(outside)
    act(() => { outside.focus() })
  }

  expect(screen.queryByRole('listbox')).toBeNull()
  expect(input).toHaveProperty('value', original)
  expect(input.getAttribute('aria-invalid')).toBe('false')
  expect(change).not.toHaveBeenCalled()
})

it('keeps an analysis binding visible after deleting its source and lets the operator remove it', () => {
  const store = mountWorkbench()
  fireEvent.click(screen.getByRole('button', { name: zh.newFlow }))
  act(() => {
    store.actions.add('action')
    store.actions.editNode({ name: '业务数据' })
  })
  const source = store.getSnapshot().selectedNode
  act(() => {
    store.actions.add('agent')
    store.actions.editNode({ instruction: '分析 input_items', bindingsJson: JSON.stringify({ input_items: '{{nodes.' + source + '.result.items}}' }) })
  })
  const agent = store.getSnapshot().selectedNode
  const remove = () => screen.getByRole('button', { name: '移除变量 input_items' })
  expect(remove().closest('[data-variable-status]')?.getAttribute('data-variable-status')).toBe('valid')
  act(() => { store.actions.selectNode(source); store.actions.remove(); store.actions.selectNode(agent) })
  expect(remove().closest('[data-variable-status]')?.getAttribute('data-variable-status')).toBe('missing-node')
  fireEvent.click(remove())
  expect(screen.queryByRole('group', { name: zh.inspectorReferenceData })).toBeNull()
  expect(screen.getByRole('textbox', { name: zh.inspectorAgentTask })).toHaveProperty('value', '分析 input_items')
})

it('validates the plugin repository field and remembers its last valid URL between export dialogs', () => {
  const draft = createTemplate('export-repo', 'Repository export', '', [])
  const download = vi.fn()
  const close = vi.fn()
  const open = () => render(<WorkflowPluginExportDialog t={t} draft={draft} download={download} close={close} />)
  localStorage.clear()
  const view = open()
  const address = screen.getByRole<HTMLInputElement>('textbox', { name: zh.packageExportRepository })
  const submit = screen.getByRole<HTMLButtonElement>('button', { name: zh.packageDownload })
  expect(address.value).toBe(WORKFLOW_PLUGIN_REPOSITORY)
  fireEvent.change(address, { target: { value: 'https://git.example/Quality/workflows.git' } })
  expect(submit.disabled).toBe(false)
  fireEvent.change(address, { target: { value: 'https://user:secret@git.example/Quality/workflows.git' } })
  expect(submit.disabled).toBe(true)
  expect(screen.getByRole('alert').textContent).toBe(zh.packageExportRepositoryInvalid)
  view.unmount()

  const reopened = open()
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: zh.packageExportRepository }).value)
    .toBe('https://git.example/Quality/workflows.git')
  expect(screen.getByRole<HTMLButtonElement>('button', { name: zh.packageDownload }).disabled).toBe(false)
  reopened.unmount()
  localStorage.clear()
})

it('uses the default export URL and still edits when browser storage is unavailable', () => {
  const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('Unavailable', 'SecurityError') })
  const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Unavailable', 'SecurityError') })
  try {
    const draft = createTemplate('no-storage', 'No storage', '', [])
    render(<WorkflowPluginExportDialog t={t} draft={draft} download={vi.fn()} close={vi.fn()} />)
    const address = screen.getByRole<HTMLInputElement>('textbox', { name: zh.packageExportRepository })
    expect(address.value).toBe(WORKFLOW_PLUGIN_REPOSITORY)
    fireEvent.change(address, { target: { value: 'https://git.example/team/export.git' } })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: zh.packageDownload }).disabled).toBe(false)
    expect(set).toHaveBeenCalled()
  } finally {
    get.mockRestore()
    set.mockRestore()
  }
})
