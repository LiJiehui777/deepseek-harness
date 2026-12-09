/** Variable diagnostics preserve the original text and the engine's template paths. */
import { expect, it } from 'vitest'
import { applySlashSelection, describeVariableBinding, findSlashTrigger, isSingleVariableExpression,
  parseTemplateTokens, rankVariableGroups, resolveVariable, type VariableGroup } from '../src/client/variable-tokens.ts'

const groups: VariableGroup[] = [
  { key: 'inputs', name: '启动参数', fields: [
    { source: '', path: 'orderId', expression: '{{inputs.orderId}}', label: '订单号', valueType: 'string', preview: 'SO-17' },
    { source: '', path: 'count', expression: '{{inputs.count}}', valueType: 'integer', preview: '' },
  ] },
  { key: 'nodes.known', name: '读取待办', fields: [
    { source: 'known', path: 'result.title', expression: '{{nodes.known.result.title}}', valueType: 'string', preview: '' },
    { source: 'known', path: 'result.items', expression: '{{nodes.known.result.items}}', label: '待办列表', valueType: 'array', preview: '' },
    { source: 'known', path: 'result.items.0.done', expression: '{{nodes.known.result.items.0.done}}', valueType: 'boolean', preview: '' },
  ] },
  { key: 'nodes.open', name: '开放输出', fields: [], openPaths: ['result'] },
  { key: 'item', name: '循环变量', openPaths: [''], fields: [
    { source: '', path: '', expression: '{{item}}', label: '当前项', preview: '' },
    { source: '', path: 'index', expression: '{{index}}', label: '当前序号', valueType: 'integer', preview: '' },
  ] },
  { key: 'feedback', name: '审批意见', fields: [
    { source: '', path: 'comment', expression: '{{feedback.comment}}', label: '退回意见', valueType: 'string', preview: '' },
  ] },
]

it('keeps literal fragments and exact offsets around multiple references', () => {
  const text = '订单 {{ inputs.orderId }} · {{nodes.known.result.items}}待办'
  const tokens = parseTemplateTokens(text, groups)
  expect(tokens.map(token => token.kind === 'text' ? token.text : text.slice(token.start, token.end)).join('')).toBe(text)
  expect(tokens.filter(token => token.kind === 'var').map(token => token.variable)).toMatchObject([
    { expression: '{{ inputs.orderId }}', groupName: '启动参数', fieldLabel: '订单号', status: 'valid', valueType: 'string' },
    { expression: '{{nodes.known.result.items}}', groupName: '读取待办', fieldLabel: '待办列表', status: 'valid', valueType: 'array' },
  ])
  expect(isSingleVariableExpression('  {{ inputs.orderId }}\n')).toBe('{{ inputs.orderId }}')
  expect(isSingleVariableExpression(text)).toBeUndefined()
})

it('distinguishes deleted and disconnected sources from closed and open outputs', () => {
  const knownNodes = new Map([['offline', '未连线节点']])
  expect(resolveVariable('{{nodes.offline.result.x}}', groups, knownNodes)).toMatchObject({
    groupName: '未连线节点', status: 'missing-node',
  })
  expect(resolveVariable('{{nodes.deleted.result.x}}', groups)).toMatchObject({ groupName: 'deleted', status: 'missing-node' })
  expect(resolveVariable('{{nodes.known.result.missing}}', groups).status).toBe('unknown-field')
  expect(resolveVariable('{{inputs.missing}}', groups).status).toBe('unknown-field')
  expect(resolveVariable('{{nodes.open.result.duty.lead}}', groups)).toMatchObject({ fieldLabel: 'lead', status: 'valid' })
  expect(resolveVariable('{{nodes.known.result.items.24.done}}', groups)).toMatchObject({ valueType: 'boolean', status: 'valid' })
  expect(resolveVariable('{{item.index}}', groups)).toMatchObject({ fieldLabel: 'index', status: 'valid' })
  expect(resolveVariable('{{index}}', groups)).toMatchObject({ fieldLabel: '当前序号', valueType: 'integer', status: 'valid' })
  expect(resolveVariable('{{feedback.comment}}', groups)).toMatchObject({ fieldLabel: '退回意见', status: 'valid' })
})

it.each(['{{}}', '{{unknown.foo}}', '{{nodes.known}}', '{{inputs}}', '{{feedback}}', '{{index.id}}',
  '{{nodes.known.__proto__}}', '{{inputs.a.b c}}', '{{nodes.known.result.}}'])('marks malformed %s without interpreting it', (text) => {
  expect(resolveVariable(text, groups).status).toBe('invalid-syntax')
  expect(parseTemplateTokens('prefix ' + text + ' suffix', groups).filter(token => token.kind === 'var')
    .map(token => token.variable.status)).toEqual(['invalid-syntax'])
})

it('represents condition bindings to whole values without changing their path', () => {
  expect(describeVariableBinding({ from: 'inputs', path: [] }, [], '全部输入')).toMatchObject({
    expression: 'inputs', fieldLabel: '全部输入', status: 'valid',
  })
  expect(describeVariableBinding({ from: 'node', nodeId: 'known', path: [] }, groups, '整个输出')).toMatchObject({
    expression: 'nodes.known', fieldLabel: '整个输出', status: 'valid',
  })
  expect(describeVariableBinding({ from: 'node', nodeId: 'missing', path: ['result'] }, groups, '整个输出').status)
    .toBe('missing-node')
})

it.each(['https://host/path', 'http:/host', 'a/b', '{{inputs./a', '{{outer {{inner}} /term', 'word /no query',
  '/nested/path', '/xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'])('ignores slashes in %s', (text) => {
  expect(findSlashTrigger(text, text.length)).toBeUndefined()
})

it('finds a slash at a caret after punctuation and replaces only its query', () => {
  const prefix = '汇总：'
  const text = prefix + '/待办 并排序'
  const trigger = findSlashTrigger(text, prefix.length + 3)
  expect(trigger).toEqual({ start: prefix.length, end: prefix.length + 3, query: '待办' })
  if (!trigger) throw new Error('Expected a slash query')
  const insertion = '{{nodes.known.result.items}}'
  expect(applySlashSelection(text, trigger, insertion)).toEqual({
    nextText: prefix + insertion + ' 并排序', nextCaret: prefix.length + insertion.length,
  })
  expect(findSlashTrigger('/', 1)?.query).toBe('')
  expect(findSlashTrigger('note\n/', 6)?.query).toBe('')
  expect(findSlashTrigger('/a', 10)).toBeUndefined()
})

it('matches metadata and ranks suitable types before other selectable fields', () => {
  expect(rankVariableGroups(groups, '待办列表').map(group => group.fields.map(field => field.path))).toEqual([['result.items']])
  expect(rankVariableGroups(groups, 'so-17').map(group => group.key)).toEqual(['inputs'])
  expect(rankVariableGroups(groups, '{{nodes.known.result.title}}')[0]?.fields).toHaveLength(1)
  const ranked = rankVariableGroups(groups, '', 'array')
  expect(ranked[0]?.key).toBe('nodes.known')
  expect(ranked[0]?.fields.map(field => field.path)).toEqual(['result.items', 'result.title', 'result.items.0.done'])
  expect(rankVariableGroups(groups, '', 'number')[0]?.fields[0]?.path).toBe('count')
  expect(groups[1]?.fields[0]?.path).toBe('result.title')
})
