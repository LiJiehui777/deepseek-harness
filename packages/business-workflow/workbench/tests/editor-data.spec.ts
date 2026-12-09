/** Editor data assembly for structural output and local sample reuse. */
import { expect, it } from 'vitest'
import { conditionValueSchema, foreachInput, resolveNodeInput, workflowReviewDecisionSchema,
  type ForeachNode } from '@deepseek-ai/dsh-business-workflow-core'
import { analysisResult, analysisOutputSchema } from '../src/host/agent.ts'
import { compileTrialNode } from '../src/host/typescript-graph.ts'
import { createTemplate, parseDraft, removeNode, serializeDraft } from '../src/shared/draft.ts'
import { automaticLayout, canConnectWorkflow, setWorkflowPositions } from '../src/shared/layout.ts'
import { emptyDebugState, makeTrialRequest, readDebugSample } from '../src/shared/debug-samples.ts'
import { applySlashSelection, findSlashTrigger } from '../src/client/variable-tokens.ts'

it('accepts an entire JSON fence and rejects commentary, multiple blocks, and wrong types', () => {
  const schema = analysisOutputSchema('{"type":"object","properties":{"risk":{"type":"boolean"}},"required":["risk"]}')
  const fenced = String.fromCharCode(96).repeat(3) + 'json\n{"risk":true}\n' + String.fromCharCode(96).repeat(3)
  expect(analysisResult('  ' + fenced + '\n', schema)).toEqual({ risk: true })
  expect(() => analysisResult('Here is the result:\n' + fenced, schema)).toThrow('WORKFLOW_AGENT_OUTPUT_INVALID')
  expect(() => analysisResult(fenced + '\n' + fenced, schema)).toThrow('WORKFLOW_AGENT_OUTPUT_INVALID')
  expect(() => analysisResult(fenced.replace('true', '"true"'), schema)).toThrow('WORKFLOW_AGENT_OUTPUT_INVALID')
})

const sample = () => createTemplate('data-input', 'Data inputs', 'Read two sources', [
  { kind: 'start', name: 'Start' }, { kind: 'action', name: 'Read A', action: 'core.echo' },
  { kind: 'action', name: 'Read B', action: 'core.echo' }, { kind: 'agent', name: 'Combine', instruction: 'Analyze sample' },
  { kind: 'end', name: 'End' },
])

it('builds typed analysis inputs from the pinned ancestors and startup values', () => {
  const draft = sample(), agent = draft.nodes[3]!
  const text = 'Summarize /items before sending'
  const trigger = findSlashTrigger(text, 'Summarize /items'.length)
  if (!trigger) throw new Error('Expected the analysis reference query')
  agent.instruction = applySlashSelection(text, trigger, 'input_items').nextText
  agent.bindingsJson = '{"a":"{{nodes.data-input-1.result.a}}","input_items":"{{nodes.data-input-2.result.b}}","case":"{{inputs.case}}"}'
  const debug = { ...emptyDebugState, inputsJson: '{"case":42}',
    pinnedOutputs: { 'data-input-1': '{"result":{"a":"one"}}', 'data-input-2': '{"result":{"b":[true]}}',
      'data-input-4': '{"result":"Downstream"}' } }
  const request = makeTrialRequest(draft, agent, debug)
  const { node } = compileTrialNode(parseDraft(request.draftJson, request.nodeId), request.nodeId)
  expect(node.kind).toBe('agent')
  if (node.kind !== 'agent') throw new Error('Expected analysis node')
  expect(node.instruction).toBe('Summarize input_items before sending')
  const values = { inputs: readDebugSample(debug.inputsJson),
    output: (id: keyof typeof debug.pinnedOutputs) => readDebugSample(debug.pinnedOutputs[id]) }
  expect(resolveNodeInput(node, { inputs: values.inputs, output: id => id === 'data-input-1' || id === 'data-input-2'
    ? values.output(id) : undefined })).toEqual({ a: 'one', input_items: [true], case: 42 })
  expect(JSON.parse(request.sampleJson!)).toEqual({
    inputs: { case: 42 }, nodes: { 'data-input-1': { result: { a: 'one' } }, 'data-input-2': { result: { b: [true] } } },
  })
  expect(() => readDebugSample('{"authorization":"test"}')).toThrow('WORKFLOW_NODE_TEST_SAMPLE_INVALID')
})

it('lays a branch out by depth, moves only the selected node and rejects reverse links', () => {
  const draft = createTemplate('fork', 'Fork test', 'A split with two routes', [
    { kind: 'start', name: 'Start' }, { kind: 'condition', name: 'Branch', instruction: 'Branch on input' },
    { kind: 'action', name: 'Yes', action: 'core.echo' }, { kind: 'action', name: 'No', action: 'core.echo' },
    { kind: 'end', name: 'End' },
  ])
  draft.nodes[1]!.otherwise = 'fork-3'
  draft.nodes[2]!.next = 'fork-4'
  const initial = automaticLayout(draft)
  expect(initial['fork-2']?.x).toBe(initial['fork-3']?.x)
  expect(initial['fork-2']?.y).not.toBe(initial['fork-3']?.y)
  expect(initial['fork-4']!.x).toBeGreaterThan(initial['fork-3']!.x)
  const moved = setWorkflowPositions(draft, { 'fork-2': { x: 155, y: -68 } })
  expect(moved.layout).toEqual({ ...initial, 'fork-2': { x: 155, y: -68 } })
  expect(moved.nodes).toBe(draft.nodes)
  expect(canConnectWorkflow(draft, 'fork-2', 'next', 'fork-1')).toBe(false)
  expect(canConnectWorkflow(draft, 'fork-1', 'otherwise', 'fork-3')).toBe(true)
})


it('follows case and parallel outlets when an adjacent node has unfinished settings', () => {
  const draft = createTemplate('partial', 'Partial draft', '', [
    { kind: 'start', name: 'Start' }, { kind: 'action', name: 'Read', action: 'core.echo' },
    { kind: 'condition', name: 'Split', instruction: 'Check the input' },
    { kind: 'parallel', name: 'Fork' }, { kind: 'action', name: 'Trial', action: 'core.echo' },
    { kind: 'human', name: 'Review', role: 'Owner' }, { kind: 'end', name: 'End' },
  ])
  const [start, reader, condition, fork, selected, review, end] = draft.nodes
  condition!.next = end!.id
  condition!.otherwise = end!.id
  condition!.cases = [{ id: 'route', label: '', next: fork!.id, match: 'all',
    rules: [{ input: { from: 'inputs', path: ['selected'] }, operator: 'exists' }] }]
  fork!.branches = [{ id: 'route-a', label: '', next: selected!.id }, { id: 'route-b', label: 'B', next: '' }]
  review!.reviewFields = [{ name: '', type: 'string', description: '', required: false }]
  selected!.bindingsJson = '{"value":"{{nodes.partial-1.result}}"}'
  const original = JSON.stringify({ version: 1, draft })
  expect(() => parseDraft(original)).toThrow('WORKFLOW_NODE_DATA_INVALID')
  expect(() => parseDraft(original, condition!.id)).toThrow('WORKFLOW_NODE_DATA_INVALID')
  const compiled = compileTrialNode(parseDraft(original, selected!.id), selected!.id)
  expect(compiled.upstream).toEqual(new Set([start!.id, reader!.id, condition!.id, fork!.id]))
  const request = makeTrialRequest(draft, selected!, { ...emptyDebugState,
    pinnedOutputs: { [reader!.id]: '{"result":"sample"}', [review!.id]: '{"result":"unrelated"}' } })
  const packaged = compileTrialNode(parseDraft(request.draftJson, request.nodeId), request.nodeId)
  expect(packaged.upstream).toEqual(compiled.upstream)
  expect(JSON.parse(request.sampleJson!)).toEqual({ inputs: {}, nodes: { [reader!.id]: { result: 'sample' } } })
  selected!.paramsJson = '[]'
  expect(() => parseDraft(JSON.stringify({ version: 1, draft }), selected!.id)).toThrow('WORKFLOW_ACTION_PARAMS_INVALID')
})

it('clears paired and rework references when the referenced node is deleted', () => {
  const draft = createTemplate('remove-control', 'Remove control node', '', [
    { kind: 'start', name: 'Start' }, { kind: 'action', name: 'Prepare', action: 'core.echo' },
    { kind: 'parallel', name: 'Fork' }, { kind: 'join', name: 'Join' },
    { kind: 'human', name: 'Review', role: 'Owner' }, { kind: 'end', name: 'End' },
  ])
  const [, prep, fork, join, review] = draft.nodes
  fork!.joinNodeId = join!.id
  join!.parallelNodeId = fork!.id
  review!.rejectAction = 'rework'
  review!.rejectTargetNodeId = prep!.id
  const withoutJoin = removeNode(draft, join!.id)
  const withoutFork = removeNode(draft, fork!.id)
  const withoutPrep = removeNode(draft, prep!.id)
  expect(parseDraft(serializeDraft(withoutJoin)).nodes.find(node => node.id === fork!.id)?.joinNodeId).toBeUndefined()
  expect(parseDraft(serializeDraft(withoutFork)).nodes.find(node => node.id === join!.id)?.parallelNodeId).toBeUndefined()
  expect(parseDraft(serializeDraft(withoutPrep)).nodes.find(node => node.id === review!.id)).toMatchObject({ rejectAction: 'rework' })
  expect(withoutPrep.nodes.find(node => node.id === review!.id)?.rejectTargetNodeId).toBeUndefined()
  expect(withoutJoin.nodes.find(node => node.id === review!.id)?.rejectTargetNodeId).toBe(prep!.id)
  expect([fork!.joinNodeId, join!.parallelNodeId, review!.rejectTargetNodeId]).toEqual([join!.id, fork!.id, prep!.id])
})

it('applies the byte limit to the complete per-item parameters', () => {
  const loop: ForeachNode = { id: 'loop', kind: 'foreach', name: 'Loop', maxIterations: 10, bodyKind: 'action', action: 'core.echo',
    itemsSource: { from: 'inputs', path: ['items'] }, itemBindingsJson: '{"payload":"{{item}}"}' }
  const values = { inputs: {}, output: () => undefined }
  const maximum = 256 * 1024
  const envelope = Buffer.byteLength('{"payload":"","prefix":"x"}')
  const payload = '验'.repeat(Math.floor((maximum - envelope) / 3)) + 'x'.repeat((maximum - envelope) % 3)
  expect(foreachInput({ ...loop, paramsJson: '{"prefix":"x"}' }, values, payload, 0)).toEqual({ prefix: 'x', payload })
  expect(() => foreachInput({ ...loop, paramsJson: '{"prefix":"xx"}' }, values, payload, 0)).toThrow('WORKFLOW_BINDING_VALUE_TOO_LARGE')
  expect(() => foreachInput({ ...loop, paramsJson: '["not an object"]' }, values, 'sample', 0)).toThrow('WORKFLOW_BINDING_EXPRESSION_INVALID')
  expect(() => foreachInput({ ...loop, paramsJson: 'null', itemBindingsJson: undefined }, values, 'sample', 0)).toThrow('WORKFLOW_BINDING_EXPRESSION_INVALID')
  expect(foreachInput({ ...loop, paramsJson: '{"payload":"default","prefix":"x"}' }, values, 42, 0)).toEqual({ payload: 42, prefix: 'x' })
  expect(foreachInput({ ...loop, itemBindingsJson: undefined }, values, 42, 0)).toBe(42)
})

it('accepts only finite condition operands and numeric approval fields', () => {
  expect(conditionValueSchema.safeParse([1, 2.5]).success).toBe(true)
  expect(workflowReviewDecisionSchema.safeParse({ fields: { quantity: 0 } }).success).toBe(true)
  for (const value of [NaN, Infinity, -Infinity]) {
    expect(conditionValueSchema.safeParse(value).success).toBe(false)
    expect(conditionValueSchema.safeParse([value]).success).toBe(false)
    expect(workflowReviewDecisionSchema.safeParse({ fields: { quantity: value } }).success).toBe(false)
  }
})
