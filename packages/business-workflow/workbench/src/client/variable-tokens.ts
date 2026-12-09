/** Variable reference diagnostics and editor operations over the persisted template syntax. */
import type { WorkflowBinding } from '@deepseek-ai/dsh-business-workflow-core'

/** JSON value types shown in variable choices. */
export type VariableValueType = 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object'

/** Type used to prioritize, but never exclude, variable choices. */
export type VariableExpectedType = VariableValueType | 'enum'

/** An addressable variable with optional display metadata. */
export interface WorkflowVariable {
  source: string
  path: string
  expression: string
  preview: string
  label?: string | undefined
  valueType?: VariableValueType | undefined
}

/** Variables from one namespace or upstream node. An empty open path covers the whole output. */
export interface VariableGroup {
  key: string
  name: string
  fields: readonly WorkflowVariable[]
  openPaths?: readonly string[] | undefined
}

/** Availability of a reference in the current editor graph. */
export type VariableResolutionStatus = 'valid' | 'missing-node' | 'unknown-field' | 'invalid-syntax'

/** An exact stored reference with labels derived from the current graph. */
export interface ResolvedVariable {
  readonly expression: string
  readonly groupName: string
  readonly fieldLabel: string
  readonly path: string
  readonly valueType?: VariableValueType | undefined
  readonly status: VariableResolutionStatus
}

/** A literal or a reference with its UTF-16 offsets in the source string. */
export type TemplateToken =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'var'; readonly start: number; readonly end: number; readonly variable: ResolvedVariable }

/** Replacement range and search query for the slash at the caret. */
export interface SlashTrigger {
  readonly start: number
  readonly end: number
  readonly query: string
}

const markers = /\{\{([^{}]+)\}\}/gu
const wholeMarker = /^\{\{([^{}]+)\}\}$/u
const segment = /^[A-Za-z0-9_-]{1,128}$/u
const protectedKeys = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * Determine if a component can be named in an expression path.
 * @param value - key from a schema, runtime sample, or draft.
 * @returns whether the runtime template grammar accepts the key.
 */
export function validVariableSegment(value: string): boolean {
  return segment.test(value) && !protectedKeys.has(value)
}

function malformed(expression: string): ResolvedVariable {
  return { expression, groupName: '', path: '', fieldLabel: expression, status: 'invalid-syntax' }
}

function schemaPath(path: string, fields: readonly WorkflowVariable[]): string {
  if (!/(?:^|\.)\d/u.test(path)) return path
  const arrays = new Set(fields.filter(field => field.valueType === 'array').map(field => field.path))
  const parts: string[] = []
  for (const part of path.split('.')) {
    parts.push(/^\d+$/u.test(part) && arrays.has(parts.join('.')) ? '0' : part)
  }
  return parts.join('.')
}

function describePath(groupKey: string, path: string, expression: string, groups: readonly VariableGroup[],
  knownNodes?: ReadonlyMap<string, string>, wholeLabel?: string): ResolvedVariable {
  const group = groups.find(item => item.key === (groupKey === 'index' ? 'item' : groupKey))
  const nodeId = groupKey.startsWith('nodes.') ? groupKey.slice('nodes.'.length) : undefined
  const fields = group?.fields.filter(field => groupKey === 'item' ? field.expression !== '{{index}}'
    : groupKey !== 'index' || field.expression === '{{index}}') ?? []
  const candidate = schemaPath(path, fields)
  const field = fields.find(item => item.path === path) ?? fields.find(item => item.path === candidate)
  const open = groupKey !== 'index' &&
    group?.openPaths?.some(prefix => prefix === '' || candidate === prefix || candidate.startsWith(prefix + '.'))
  const status = field || open || (group && wholeLabel !== undefined) ? 'valid' : nodeId && !group ? 'missing-node' : 'unknown-field'
  const groupName = group?.name ?? (nodeId === undefined ? groupKey : knownNodes?.get(nodeId) ?? nodeId)
  return { expression, path, groupName, status, valueType: field?.valueType,
    fieldLabel: field?.label || path.split('.').at(-1) || wholeLabel || groupKey }
}

/**
 * Diagnose one full template expression without evaluating its data.
 * @param expression - reference including delimiters and any original spaces.
 * @param groups - variables visible to the consuming node.
 * @param knownNodes - optional labels for disconnected nodes.
 * @returns a display value or a description of the invalid reference.
 */
export function resolveVariable(expression: string, groups: readonly VariableGroup[],
  knownNodes?: ReadonlyMap<string, string>): ResolvedVariable {
  const match = wholeMarker.exec(expression.trim())
  if (!match?.[1]) return malformed(expression)
  const [root, ...parts] = match[1].trim().split('.')
  if (!parts.every(validVariableSegment)) return malformed(expression)
  switch (root) {
    case 'nodes': {
      const [nodeId, ...path] = parts
      return nodeId !== undefined && path.length
        ? describePath('nodes.' + nodeId, path.join('.'), expression, groups, knownNodes)
        : malformed(expression)
    }
    case 'inputs': case 'feedback':
      return parts.length ? describePath(root, parts.join('.'), expression, groups) : malformed(expression)
    case 'item':
      return describePath(root, parts.join('.'), expression, groups)
    case 'index':
      return parts.length ? malformed(expression) : describePath('index', 'index', expression, groups)
    default:
      return malformed(expression)
  }
}

/**
 * Resolve condition fields, including direct bindings to entire inputs or outputs.
 * @param binding - saved condition rule input.
 * @param groups - current workflow input and ancestor groups.
 * @param wholeLabel - localized label for an empty direct path.
 * @param knownNodes - optional labels for disconnected nodes.
 * @returns field metadata without changing the direct binding.
 */
export function describeVariableBinding(binding: WorkflowBinding, groups: readonly VariableGroup[], wholeLabel: string,
  knownNodes?: ReadonlyMap<string, string>): ResolvedVariable {
  const group = binding.from === 'node' ? 'nodes.' + binding.nodeId : 'inputs'
  const path = binding.path.join('.')
  const expression = path ? '{{' + group + '.' + path + '}}' : group
  if (!path && group === 'inputs' && !groups.some(item => item.key === group)) {
    return { expression, groupName: '', fieldLabel: wholeLabel, path, status: 'valid' }
  }
  return describePath(group, path, expression, groups, knownNodes, path ? undefined : wholeLabel)
}

/**
 * Parse template references and any malformed delimiters while retaining exact offsets.
 * @param text - the editor value, in stored template syntax.
 * @param groups - variables available in this context.
 * @param knownNodes - optional labels for disconnected nodes.
 * @returns ordered literal and reference tokens.
 */
export function parseTemplateTokens(text: string, groups: readonly VariableGroup[],
  knownNodes?: ReadonlyMap<string, string>): readonly TemplateToken[] {
  const tokens: TemplateToken[] = []
  let cursor = 0
  const literal = (end: number): void => {
    const offset = cursor
    for (const match of text.slice(offset, end).matchAll(/\{\{\}\}|\{\{|\}\}/gu)) {
      const start = offset + match.index
      if (cursor < start) tokens.push({ kind: 'text', text: text.slice(cursor, start) })
      cursor = start + match[0].length
      tokens.push({ kind: 'var', start, end: cursor, variable: malformed(match[0]) })
    }
    if (cursor < end) tokens.push({ kind: 'text', text: text.slice(cursor, end) })
    cursor = end
  }
  for (const match of text.matchAll(markers)) {
    literal(match.index)
    const start = cursor
    cursor += match[0].length
    tokens.push({ kind: 'var', start, end: cursor, variable: resolveVariable(match[0], groups, knownNodes) })
  }
  literal(text.length)
  return tokens
}

/**
 * Check whether a whole value is occupied by one reference.
 * @param text - potentially mixed template text.
 * @returns the trimmed reference, or undefined for literals and mixed text.
 */
export function isSingleVariableExpression(text: string): string | undefined {
  const trimmed = text.trim()
  return wholeMarker.test(trimmed) ? trimmed : undefined
}

/**
 * Find the eligible slash whose query ends at the current caret.
 * @param text - current native input value.
 * @param caret - caret offset, in UTF-16 code units.
 * @returns a range if the slash begins a query rather than a URL, path, or existing reference.
 */
export function findSlashTrigger(text: string, caret: number): SlashTrigger | undefined {
  if (!Number.isInteger(caret) || caret < 1 || caret > text.length) return undefined
  const queryStart = Math.max(0, caret - 48)
  const suffix = /\/([^\s/{}]*)$/u.exec(text.slice(queryStart, caret))
  if (!suffix) return undefined
  const start = queryStart + suffix.index
  if (start > 0 && !/[\s([（【"'“‘:=,，。！？；：、!?;]/u.test(text.charAt(start - 1))) return undefined
  if (/https?:$/iu.test(text.slice(Math.max(0, start - 6), start))) return undefined
  let depth = 0
  for (const marker of text.slice(0, start).matchAll(/\{\{|\}\}/gu)) {
    depth = marker[0] === '{{' ? depth + 1 : Math.max(0, depth - 1)
  }
  return depth === 0 ? { start, end: caret, query: suffix[1] ?? '' } : undefined
}

/**
 * Replace one slash query, preserving the suffix and its caret position.
 * @param text - current editor text.
 * @param trigger - current slash range.
 * @param insertion - expression or analysis reference key to insert.
 * @returns the new text and the caret immediately after the insertion.
 */
export function applySlashSelection(text: string, trigger: SlashTrigger, insertion: string): { nextText: string; nextCaret: number } {
  return { nextText: text.slice(0, trigger.start) + insertion + text.slice(trigger.end), nextCaret: trigger.start + insertion.length }
}

function relevance(type: VariableValueType | undefined, expected: VariableExpectedType | undefined): number {
  if (!type || !expected) return 0
  if (type === expected || (expected === 'number' && type === 'integer')) return 2
  return (expected === 'string' || expected === 'enum') && type !== 'array' && type !== 'object' ? 1 : 0
}

/**
 * Match searchable metadata and prioritize fields suitable for the receiving control.
 * @param groups - current variable catalog.
 * @param query - case-insensitive search text.
 * @param expectedType - optional type preference; other types stay selectable.
 * @returns nonempty sections ordered by their strongest matching field.
 */
export function rankVariableGroups(groups: readonly VariableGroup[], query: string, expectedType?: VariableExpectedType): VariableGroup[] {
  const needle = query.trim().toLowerCase()
  const score = (field: WorkflowVariable): number => relevance(field.valueType, expectedType)
  return groups.flatMap((group) => {
    const fields = group.fields.filter(field => [group.name, field.label, field.path, field.expression, field.preview]
      .some(value => value?.toLowerCase().includes(needle))).sort((left, right) => score(right) - score(left))
    const first = fields[0]
    return first ? [{ ...group, fields, score: score(first) }] : []
  }).sort((left, right) => right.score - left.score).map(({ score: _score, ...group }) => group)
}
