/** Local, isolated evaluation of one draft node using operator-supplied samples. */
import { evaluateCondition, evaluateMapping, foreachBody, foreachInput, foreachItems, matchesWorkflowCondition, resolveNodeInput, subworkflowActionPrefix } from '@deepseek-ai/dsh-business-workflow-core'
import type { ExecutableWorkflowNode, WorkflowSideEffect, WorkflowValues } from '@deepseek-ai/dsh-business-workflow-core'
import { assertWorkflowDataFields } from '../shared/action-params.ts'
import { parseDraft } from '../shared/draft.ts'
import type { TestWorkflowNodeRequest, TestWorkflowNodeResult } from '../shared/runtime.ts'
import { compileTrialNode } from './typescript-graph.ts'

interface TestOptions {
  signal: AbortSignal
  actionEffect(id: string): WorkflowSideEffect | undefined
  execute(node: ExecutableWorkflowNode, input: unknown, signal: AbortSignal): Promise<unknown>
}

const maximumSampleBytes = 256 * 1024

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('WORKFLOW_NODE_TEST_SAMPLE_INVALID')
  return value as Record<string, unknown>
}

function samples(text: string, upstream: ReadonlySet<string>): WorkflowValues {
  if (Buffer.byteLength(text, 'utf8') > maximumSampleBytes) throw new Error('WORKFLOW_NODE_TEST_SAMPLE_TOO_LARGE')
  let value: unknown
  try { value = JSON.parse(text) }
  catch { throw new Error('WORKFLOW_NODE_TEST_SAMPLE_INVALID') }
  const root = record(value)
  if (Object.keys(root).some(key => key !== 'inputs' && key !== 'nodes')) throw new Error('WORKFLOW_NODE_TEST_SAMPLE_INVALID')
  assertWorkflowDataFields(root)
  const inputs = root.inputs === undefined ? {} : record(root.inputs)
  const nodes = root.nodes === undefined ? {} : record(root.nodes)
  if (Object.keys(nodes).some(id => !upstream.has(id))) throw new Error('WORKFLOW_BINDING_NOT_UPSTREAM')
  return { inputs, output: id => Object.hasOwn(nodes, id) ? nodes[id] : undefined }
}

function encode(value: unknown): string {
  assertWorkflowDataFields(value)
  const json = JSON.stringify(value ?? null)
  if (Buffer.byteLength(json, 'utf8') > maximumSampleBytes) throw new Error('WORKFLOW_OUTPUT_TOO_LARGE')
  return json
}

/**
 * Resolve and execute one permitted draft node without creating a workflow instance.
 * @param request - draft, selected node, and optional input and upstream samples.
 * @param options - current action policy, cancellation, and execution seam.
 * @returns the resolved input and the compatible node output.
 */
export async function testWorkflowNode(request: TestWorkflowNodeRequest, options: TestOptions): Promise<TestWorkflowNodeResult> {
  const { signal } = options
  signal.throwIfAborted()
  const { node, upstream, extended } = compileTrialNode(parseDraft(request.draftJson, request.nodeId), request.nodeId)
  if (node.kind === 'start' || node.kind === 'human' || node.kind === 'wait' || node.kind === 'parallel' || node.kind === 'join') throw new Error('WORKFLOW_NODE_TEST_UNSUPPORTED')
  const values = samples(request.sampleJson ?? '{}', upstream)
  if (node.kind === 'end') {
    if (node.outputMappingJson === undefined) throw new Error('WORKFLOW_NODE_TEST_UNSUPPORTED')
    return { nodeId: node.id, inputJson: 'null', outputJson: encode({ result: evaluateMapping(node.outputMappingJson, values, extended ? ['feedback'] : []) }) }
  }
  const checkRead = (action: string): void => {
    if (action.startsWith(subworkflowActionPrefix)) throw new Error('WORKFLOW_NODE_TEST_UNSUPPORTED')
    const effect = options.actionEffect(action)
    if (effect === undefined) throw new Error('CONNECTOR_NOT_CONFIGURED')
    if (effect !== 'read') throw new Error('WORKFLOW_NODE_TEST_WRITE_FORBIDDEN')
  }
  if (node.kind === 'foreach') {
    const body = foreachBody(node)
    if (body.kind === 'action') checkRead(body.action)
    const items = foreachItems(node, values)
    const inputs = items.slice(0, 3).map((item, index) => foreachInput(node, values, item, index))
    const results: unknown[] = []
    for (const input of inputs) { signal.throwIfAborted(); results.push(await options.execute(body, input, signal)) }
    signal.throwIfAborted()
    return { nodeId: node.id, inputJson: encode(inputs), outputJson: encode({ result: results, failures: [], total: items.length,
      succeeded: results.length, failed: 0, sampleSize: inputs.length }) }
  }
  if (node.kind === 'action') checkRead(node.action)
  const input = resolveNodeInput(node, values)
  const inputJson = encode(input)
  if (node.kind === 'condition') {
    if (extended) return { nodeId: node.id, inputJson, outputJson: encode(evaluateCondition(node, values).output) }
    if (node.operator !== 'eq' && node.operator !== 'neq' && node.operator !== 'exists') throw new Error('WORKFLOW_CONDITION_INVALID')
    if (node.expected === undefined || Array.isArray(node.expected)) throw new Error('WORKFLOW_CONDITION_INVALID')
    return { nodeId: node.id, inputJson, outputJson: encode({ result: matchesWorkflowCondition({
      ...node, operator: node.operator, expected: node.expected,
    }, input) }) }
  }
  if (input === undefined) throw new Error('WORKFLOW_INPUT_NOT_AVAILABLE')
  const output = await options.execute(node, input, signal)
  signal.throwIfAborted()
  return { nodeId: node.id, inputJson, outputJson: encode(output) }
}
