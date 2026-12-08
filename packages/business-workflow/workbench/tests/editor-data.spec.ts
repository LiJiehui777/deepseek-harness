/** Editor data assembly for structural output and local sample reuse. */
import { expect, it } from 'vitest'
import { resolveNodeInput } from '@deepseek-ai/dsh-business-workflow-core'
import { analysisResult, analysisOutputSchema } from '../src/host/agent.ts'
import { compileTrialNode } from '../src/host/typescript-graph.ts'
import { createTemplate, parseDraft } from '../src/shared/draft.ts'
import { automaticLayout, canConnectWorkflow, setWorkflowPositions } from '../src/shared/layout.ts'
import { emptyDebugState, makeTrialRequest, readDebugSample } from '../src/shared/debug-samples.ts'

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
  agent.bindingsJson = '{"a":"{{nodes.data-input-1.result.a}}","b":"{{nodes.data-input-2.result.b}}","case":"{{inputs.case}}"}'
  const debug = { ...emptyDebugState, inputsJson: '{"case":42}',
    pinnedOutputs: { 'data-input-1': '{"result":{"a":"one"}}', 'data-input-2': '{"result":{"b":[true]}}',
      'data-input-4': '{"result":"Downstream"}' } }
  const request = makeTrialRequest(draft, agent, debug)
  const { node } = compileTrialNode(parseDraft(request.draftJson, request.nodeId), request.nodeId)
  expect(node.kind).toBe('agent')
  if (node.kind !== 'agent') throw new Error('Expected analysis node')
  const values = { inputs: readDebugSample(debug.inputsJson),
    output: (id: keyof typeof debug.pinnedOutputs) => readDebugSample(debug.pinnedOutputs[id]) }
  expect(resolveNodeInput(node, { inputs: values.inputs, output: id => id === 'data-input-1' || id === 'data-input-2'
    ? values.output(id) : undefined })).toEqual({ a: 'one', b: [true], case: 42 })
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
