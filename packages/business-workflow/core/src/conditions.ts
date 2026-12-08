/** Deterministic comparisons for two-way and multi-way conditions. */
import type { WorkflowConditionOperator, WorkflowNodeV3 } from './index.ts'
import { resolveBinding, type WorkflowValues } from './data-flow.ts'

type Condition = Extract<WorkflowNodeV3, { kind: 'condition' }>
type Outcome = { edge: 'true' | 'false' | `case:${string}`; output: { result: boolean; matchedCaseId: string | null; matchedLabel: string } }

function compareNumber(input: unknown, expected: unknown, operator: 'gt' | 'gte' | 'lt' | 'lte'): boolean {
  if (typeof input !== 'number' || typeof expected !== 'number' || !Number.isFinite(input) || !Number.isFinite(expected)) return false
  switch (operator) {
    case 'gt': return input > expected
    case 'gte': return input >= expected
    case 'lt': return input < expected
    case 'lte': return input <= expected
  }
}

function isEmpty(input: unknown): boolean {
  if (input === undefined || input === null || input === '') return true
  return typeof input === 'object' && (Array.isArray(input) ? input.length === 0 : Object.keys(input).length === 0)
}

/**
 * Compare validated JSON data without coercion or regular expressions.
 * @param operator - declared comparison.
 * @param input - resolved left operand, possibly missing.
 * @param expected - declared right operand.
 * @returns whether the predicate matches.
 */
export function matchesConditionRule(operator: WorkflowConditionOperator, input: unknown, expected: unknown): boolean {
  switch (operator) {
    case 'exists': return input !== undefined
    case 'not_exists': return input === undefined
    case 'is_empty': return isEmpty(input)
    case 'not_empty': return !isEmpty(input)
    case 'eq': return input !== undefined && input === expected
    case 'neq': return input !== undefined && input !== expected
    case 'gt': case 'gte': case 'lt': case 'lte': return compareNumber(input, expected, operator)
    case 'starts_with': return typeof input === 'string' && typeof expected === 'string' && input.startsWith(expected)
    case 'ends_with': return typeof input === 'string' && typeof expected === 'string' && input.endsWith(expected)
    case 'contains': case 'not_contains': {
      if (typeof input === 'string' && typeof expected === 'string') return input.includes(expected) === (operator === 'contains')
      return Array.isArray(input) && input.includes(expected) === (operator === 'contains')
    }
    case 'in': case 'not_in':
      return input !== undefined && Array.isArray(expected) && expected.includes(input) === (operator === 'in')
  }
}

/**
 * Select the first matching branch, or the configured fallback.
 * @param node - the pinned condition.
 * @param values - the current run's admitted inputs and prior outputs.
 * @returns the exact edge label and branch result visible to later steps.
 */
export function evaluateCondition(node: Condition, values: WorkflowValues): Outcome {
  const read = (binding: Condition['input']) => resolveBinding(binding, values.inputs, id => values.output(id))
  if (!node.cases?.length) {
    const result = matchesConditionRule(node.operator, read(node.input), node.expected)
    return { edge: result ? 'true' : 'false', output: { result, matchedCaseId: null, matchedLabel: '' } }
  }
  for (const branch of node.cases) {
    const match = (rule: typeof branch.rules[number]) => matchesConditionRule(rule.operator, read(rule.input), rule.expected)
    if (branch.match === 'all' ? branch.rules.every(match) : branch.rules.some(match)) {
      return { edge: `case:${branch.id}`, output: { result: true, matchedCaseId: branch.id, matchedLabel: branch.label } }
    }
  }
  return { edge: 'false', output: { result: false, matchedCaseId: null, matchedLabel: '' } }
}
