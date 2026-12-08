/** Browser-local test samples and packaging for the selected node trial. */
import { assertWorkflowDataFields } from './action-params.ts'
import { upstreamNodeIds } from './draft.ts'
import type { TestWorkflowNodeRequest } from './runtime.ts'
import type { DraftNode, WorkflowDraft } from './types.ts'

/** Browser copy of a completed trial or its operator-visible failure. */
export interface NodeTestRecord {
  inputJson: string
  outputJson: string
  error: string
  testedAt: string
}

/** Samples and observations owned by the current editor, outside saved drafts. */
export interface DraftDebugState {
  inputsJson: string
  pinnedOutputs: Record<string, string>
  lastTests: Record<string, NodeTestRecord>
}

/** Initial test data shared by drafts until the first local edit. */
export const emptyDebugState: DraftDebugState = { inputsJson: '{}', pinnedOutputs: {}, lastTests: {} }
const maximumSampleBytes = 256 * 1024

function assertSize(json: string): void {
  if (new TextEncoder().encode(json).byteLength > maximumSampleBytes) throw new Error('WORKFLOW_NODE_TEST_SAMPLE_TOO_LARGE')
}

/**
 * Parse local sample JSON under the same data rules used by the Host.
 * @param json - input or output sample.
 * @returns parsed JSON after credential, path, and size checks.
 */
export function readDebugSample(json: string): unknown {
  assertSize(json)
  try {
    const value: unknown = JSON.parse(json)
    assertWorkflowDataFields(value)
    return value
  } catch {
    throw new Error('WORKFLOW_NODE_TEST_SAMPLE_INVALID')
  }
}

/**
 * Read the available preview data for an upstream node, preferring the pinned sample.
 * @param debug - this draft's debug state.
 * @param nodeId - the output-producing node id.
 * @returns a validated JSON value, or undefined when no sample exists.
 */
export function outputSample(debug: DraftDebugState, nodeId: string): unknown {
  const pinned = Object.hasOwn(debug.pinnedOutputs, nodeId) ? debug.pinnedOutputs[nodeId] : undefined
  const recent = Object.hasOwn(debug.lastTests, nodeId) ? debug.lastTests[nodeId]?.outputJson : undefined
  const json = pinned ?? recent
  return json ? readDebugSample(json) : undefined
}

/**
 * Assemble data for an isolated trial from the pinned ancestors and local inputs.
 * @param draft - the graph being edited.
 * @param node - the selected trial node.
 * @param debug - browser-local test inputs and outputs.
 * @returns the wire payload, excluding candidate settings from other nodes.
 */
export function makeTrialRequest(draft: WorkflowDraft, node: DraftNode, debug: DraftDebugState): TestWorkflowNodeRequest {
  const inputs = readDebugSample(debug.inputsJson.trim() || '{}')
  if (typeof inputs !== 'object' || inputs === null || Array.isArray(inputs)) throw new Error('WORKFLOW_NODE_TEST_SAMPLE_INVALID')
  const upstream = upstreamNodeIds(draft, node.id)
  const nodes = Object.fromEntries(Object.entries(debug.pinnedOutputs)
    .filter(([id]) => upstream.has(id)).map(([id, json]) => [id, readDebugSample(json)]))
  const sampleJson = JSON.stringify({ inputs, nodes })
  readDebugSample(sampleJson)
  return { nodeId: node.id, sampleJson, draftJson: JSON.stringify({ version: 1, draft: {
    id: draft.id, name: draft.name, description: draft.description,
    nodes: draft.nodes.map(value => value.id === node.id ? value : {
      id: value.id, kind: value.kind, action: value.action, name: '', instruction: '', field: '', role: '', source: '',
      next: value.next, otherwise: value.otherwise,
    }),
  } }) }
}

/** Preview-only JSON formatting for already validated test data. */
export function formatTestJson(json: string): string {
  return JSON.stringify(readDebugSample(json), null, 2)
}
