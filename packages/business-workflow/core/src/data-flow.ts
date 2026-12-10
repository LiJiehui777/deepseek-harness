/** Deterministic data binding over admitted inputs and completed node output. */
import type { WorkflowBinding, WorkflowNode, WorkflowNodeV2 } from './index.ts'

type InputNode = Extract<WorkflowNode, { input: WorkflowBinding }>
type ConditionNode = Extract<WorkflowNodeV2, { kind: 'condition' }>
type JsonObject = Record<string, unknown>

const maximumMappingBytes = 16 * 1024
const maximumValueBytes = 256 * 1024
const markers = /\{\{([^{}]+)\}\}/gu
const segment = /^[A-Za-z0-9_-]{1,128}$/u
const protectedKeys = new Set(['__proto__', 'constructor', 'prototype'])

/** The input and saved node results available to one execution or isolated test. */
export interface WorkflowValues {
  inputs: unknown
  output(nodeId: string): unknown
  loop?: { item: unknown; index: number } | undefined
  feedback?: { comment: string; count: number } | undefined
}

type MappingRoot = 'item' | 'index' | 'feedback'
type MappingReference = WorkflowBinding | { from: MappingRoot; path: string[] }

/**
 * Resolve a reference through own data fields, including numeric array positions.
 * @param ref - exact source and path.
 * @param inputs - admitted workflow inputs.
 * @param result - accessor for an upstream node's saved output.
 * @returns the selected value or undefined for a missing field.
 */
export function resolveBinding(ref: WorkflowBinding, inputs: unknown, result: (nodeId: string) => unknown): unknown {
  return readPath(ref.from === 'inputs' ? inputs : result(ref.nodeId), ref.path)
}

function readPath(value: unknown, path: readonly string[]): unknown {
  for (const part of path) {
    if (protectedKeys.has(part)) throw new Error('WORKFLOW_INPUT_FIELD_INVALID')
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, part)) return undefined
    value = (value as JsonObject)[part]
  }
  return value
}

function reference(expression: string, roots: readonly MappingRoot[]): MappingReference {
  const [root, ...path] = expression.trim().split('.')
  if (path.some(part => !segment.test(part) || protectedKeys.has(part))) {
    throw new Error('WORKFLOW_BINDING_EXPRESSION_INVALID')
  }
  if (root === 'inputs' && path.length) return { from: 'inputs', path }
  const [nodeId, ...fields] = path
  if (root === 'nodes' && nodeId !== undefined && fields.length) return { from: 'node', nodeId, path: fields }
  const dynamic = roots.find(value => value === root)
  if (dynamic && (dynamic !== 'index' || path.length === 0) && (dynamic !== 'feedback' || path.length > 0)) {
    return { from: dynamic, path }
  }
  throw new Error('WORKFLOW_BINDING_EXPRESSION_INVALID')
}

function mappingObject(text: string): JsonObject {
  if (text.length > maximumMappingBytes) throw new Error('WORKFLOW_BINDING_EXPRESSION_INVALID')
  let value: unknown
  try { value = JSON.parse(text) }
  catch { throw new Error('WORKFLOW_BINDING_EXPRESSION_INVALID') }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('WORKFLOW_BINDING_EXPRESSION_INVALID')
  return value as JsonObject
}

function fragments(text: string, roots: readonly MappingRoot[]): Array<{ start: number; end: number; ref: MappingReference }> {
  const matches: Array<{ start: number; end: number; ref: MappingReference }> = []
  let cursor = 0
  function literal(start: number, end: number): void {
    if (/\{\{|\}\}/u.test(text.slice(start, end))) throw new Error('WORKFLOW_BINDING_EXPRESSION_INVALID')
  }
  for (const match of text.matchAll(markers)) {
    literal(cursor, match.index)
    cursor = match.index + match[0].length
    matches.push({ start: match.index, end: cursor, ref: reference(match[1] ?? '', roots) })
  }
  literal(cursor, text.length)
  return matches
}

function transform(value: unknown, read: (text: string) => unknown, depth = 0): unknown {
  if (depth > 40) throw new Error('WORKFLOW_BINDING_EXPRESSION_INVALID')
  if (typeof value === 'string') return read(value)
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('WORKFLOW_BINDING_EXPRESSION_INVALID')
  if (Array.isArray(value)) return value.map(item => transform(item, read, depth + 1))
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    if (protectedKeys.has(key)) throw new Error('WORKFLOW_INPUT_FIELD_INVALID')
    return [key, transform(item, read, depth + 1)]
  }))
}

/**
 * Validate a mapping and collect its referenced ancestors.
 * @param text - JSON mapping from the draft.
 * @param roots - additional namespaces available to this node.
 * @returns referenced predecessor ids.
 */
export function mappingDependencies(text: string, roots: readonly MappingRoot[] = []): ReadonlySet<string> {
  const ids = new Set<string>()
  transform(mappingObject(text), (item) => {
    for (const { ref } of fragments(item, roots)) if (ref.from === 'node') ids.add(ref.nodeId)
    return item
  })
  return ids
}

/**
 * Evaluate typed whole references and text interpolation from a JSON mapping.
 * @param text - declared JSON mapping.
 * @param values - workflow inputs and committed outputs.
 * @param roots - additional namespaces available to this node.
 * @returns resolved JSON parameters.
 */
export function evaluateMapping(text: string, values: WorkflowValues, roots: readonly MappingRoot[] = []): JsonObject {
  const encoder = new TextEncoder()
  let remaining = maximumValueBytes
  const read = (ref: MappingReference): { value: unknown; text: string } => {
    let value: unknown
    switch (ref.from) {
      case 'inputs': case 'node': value = resolveBinding(ref, values.inputs, id => values.output(id)); break
      case 'item': value = readPath(values.loop?.item, ref.path); break
      case 'index': value = values.loop?.index; break
      case 'feedback': value = readPath(values.feedback ?? { comment: '', count: 0 }, ref.path); break
    }
    if (value === undefined) throw new Error('WORKFLOW_BINDING_VALUE_MISSING')
    const encoded = JSON.stringify(value)
    remaining -= encoder.encode(encoded).byteLength
    if (remaining < 0) throw new Error('WORKFLOW_BINDING_VALUE_TOO_LARGE')
    return { value, text: typeof value === 'string' ? value : encoded }
  }
  const output = transform(mappingObject(text), (item) => {
    const found = fragments(item, roots)
    const first = found[0]
    if (!first) return item
    if (found.length === 1 && !item.slice(0, first.start).trim() && !item.slice(first.end).trim()) {
      return read(first.ref).value
    }
    let result = '', cursor = 0
    for (const { start, end, ref } of found) {
      result += item.slice(cursor, start) + read(ref).text
      cursor = end
    }
    return result + item.slice(cursor)
  }) as JsonObject
  return boundedObject(output)
}

function boundedObject(value: JsonObject): JsonObject {
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > maximumValueBytes) {
    throw new Error('WORKFLOW_BINDING_VALUE_TOO_LARGE')
  }
  return value
}

/**
 * Merge configured parameters with the resolved bindings for one action.
 * @param fixedJson - bounded JSON object from the workflow configuration.
 * @param dynamic - optional bindings that replace matching fields.
 * @returns the merged object within the UTF-8 input limit.
 */
export function mergeWorkflowParams(fixedJson: string, dynamic?: JsonObject): JsonObject {
  const fixed = mappingObject(fixedJson)
  return dynamic === undefined ? fixed : boundedObject({ ...fixed, ...dynamic })
}

/**
 * Resolve the input of an executable node, including its configured parameters.
 * @param node - node with an input reference or explicit parameters.
 * @param values - workflow inputs and available ancestor outputs.
 * @returns the payload supplied to the node.
 */
export function resolveNodeInput(node: InputNode, values: WorkflowValues): unknown {
  if ((node.kind === 'action' || node.kind === 'agent') && node.bindingsJson !== undefined) {
    const dynamic = evaluateMapping(node.bindingsJson, values, ['feedback'])
    if (node.kind === 'agent' || node.paramsJson === undefined) return dynamic
    return mergeWorkflowParams(node.paramsJson, dynamic)
  }
  if (node.kind === 'action' && node.paramsJson !== undefined) return JSON.parse(node.paramsJson) as unknown
  return resolveBinding(node.input, values.inputs, id => values.output(id))
}

/**
 * Evaluate the same scalar condition in the scheduler and in a single-node test.
 * @param node - configured operator and comparison value.
 * @param input - resolved value supplied by the workflow.
 * @returns whether the input matches.
 */
export function matchesWorkflowCondition(node: ConditionNode, input: unknown): boolean {
  if (node.operator === 'exists') return input !== undefined
  if (input === undefined) throw new Error('WORKFLOW_INPUT_NOT_AVAILABLE')
  return node.operator === 'eq' ? input === node.expected : input !== node.expected
}
