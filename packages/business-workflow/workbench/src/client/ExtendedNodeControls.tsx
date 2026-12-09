/** Inspector fields for V3 routing, review policy, loops, and paired blocks. */
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { conditionOperators } from '@deepseek-ai/dsh-business-workflow-core/control-wire'
import type { WorkflowActionDescriptor, WorkflowBinding, WorkflowConditionCase } from '@deepseek-ai/dsh-business-workflow-core'
import type { DraftNode, WorkflowDraft } from '../shared/types.ts'
import { MappingFields, SchemaParamForm } from './SchemaParamForm.tsx'
import { OutputSchemaForm } from './OutputSchemaForm.tsx'
import { VariablePicker, type VariableGroup, type WorkflowVariable } from './VariablePicker.tsx'
import { ActionPicker } from './ActionPicker.tsx'
import { VariablePill } from './VariablePill.tsx'
import { describeVariableBinding } from './variable-tokens.ts'
import type { WorkbenchKey } from './locales.ts'
import css from './NodeInspector.module.css'

type Translator = Translate<WorkbenchKey>
type Update = (patch: Partial<DraftNode>) => void
type Option = { value: string; label: string }
type Rule = WorkflowConditionCase['rules'][number]

function Dropdown({ title, value, options, onChange }: {
  title: string
  value: string
  options: readonly Option[]
  onChange: (value: string) => void
}) {
  return <label className={css.field}><span>{title}</span><select className={css.control} aria-label={title}
    value={value} onChange={(event) => { onChange(event.target.value) }}>
    {options.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
  </select></label>
}

function binding(variable: WorkflowVariable): WorkflowBinding {
  return variable.source ? { from: 'node', nodeId: variable.source, path: variable.path.split('.') }
    : { from: 'inputs', path: variable.path.split('.') }
}

const operatorsWithoutValue = ['exists', 'not_exists', 'is_empty', 'not_empty']

type Scalar = string | number | boolean
type Expected = Rule['expected']

const scalarTypes = ['string', 'number', 'boolean'] as const

function ScalarValue({ value, t, change, types = scalarTypes }: {
  value: Scalar
  t: Translator
  change: (value: Scalar) => void
  types?: ReadonlyArray<typeof scalarTypes[number]>
}) {
  return <div className={css.mappingRow}>
    {types.length > 1 && <Dropdown title={t('conditionValueType')} value={typeof value}
      options={types.map(type => ({ value: type, label: t(`input.${type}`) }))}
      onChange={(type) => { change(type === 'number' ? 0 : type === 'boolean' ? true : '') }} />}
    {typeof value === 'boolean' ? <Dropdown title={t('conditionValue')} value={String(value)}
      options={[{ value: 'true', label: t('optionTrue') }, { value: 'false', label: t('optionFalse') }]}
      onChange={(selected) => { change(selected === 'true') }} /> : <label className={css.field}><span>{t('conditionValue')}</span>
      <Input value={value} type={typeof value === 'number' ? 'number' : 'text'} step="any" maxLength={1024}
        placeholder={t(typeof value === 'number' ? 'conditionNumberExample' : 'conditionTextExample')}
        onChange={(event) => {
          const next = typeof value === 'number' ? event.target.valueAsNumber : event.target.value
          if (typeof next !== 'number' || Number.isFinite(next)) change(next)
        }} /></label>}
  </div>
}

function RuleValue({ expected, operator, t, change }: {
  expected: Expected
  operator: Rule['operator']
  t: Translator
  change: (value: Expected) => void
}) {
  if (operatorsWithoutValue.includes(operator)) return null
  if (operator === 'in' || operator === 'not_in') {
    const values = Array.isArray(expected) ? expected : []
    return <div className={css.mappingRow}>
      {values.map((value, index) => <div key={index} className={css.mappingActions}>
        <ScalarValue value={value} t={t} change={(next) => { change(values.map((item, at) => at === index ? next : item)) }} />
        <Button size="sm" variant="ghost" onClick={() => { change(values.filter((_item, at) => at !== index)) }}>{t('conditionRemoveValue')}</Button>
      </div>)}
      <Button size="sm" variant="outline" disabled={values.length >= 64} onClick={() => { change([...values, '']) }}>{t('conditionAddValue')}</Button>
    </div>
  }
  if (['gt', 'gte', 'lt', 'lte'].includes(operator)) {
    return <ScalarValue value={typeof expected === 'number' ? expected : 0} types={['number']} t={t} change={change} />
  }
  if (operator === 'starts_with' || operator === 'ends_with') {
    return <ScalarValue value={typeof expected === 'string' ? expected : ''} types={['string']} t={t} change={change} />
  }
  if (expected === null || expected === undefined) return <Dropdown title={t('conditionValueType')} value="null"
    options={[{ value: 'null', label: t('conditionOptionNull') }, ...scalarTypes.map(type => ({ value: type, label: t(`input.${type}`) }))]}
    onChange={(type) => { change(type === 'number' ? 0 : type === 'boolean' ? true : type === 'null' ? null : '') }} />
  return <div className={css.mappingRow}>
    <ScalarValue value={Array.isArray(expected) ? '' : expected} t={t} change={change} />
    <Button size="sm" variant="ghost" onClick={() => { change(null) }}>{t('conditionOptionNull')}</Button>
  </div>
}

function defaultExpected(operator: Rule['operator']): Expected {
  if (operator === 'in' || operator === 'not_in') return []
  if (['gt', 'gte', 'lt', 'lte'].includes(operator)) return 0
  if (operator === 'eq' || operator === 'neq') return true
  if (operatorsWithoutValue.includes(operator)) return undefined
  return ''
}

function ConditionRule({ rule, groups, knownNodes, t, change }: {
  rule: Rule
  groups: readonly VariableGroup[]
  knownNodes: ReadonlyMap<string, string>
  t: Translator
  change: (rule: Rule) => void
}) {
  const variable = describeVariableBinding(rule.input, groups, t('variableWhole'), knownNodes)
  return <div className={css.mappingRow}>
    <div className={css.fieldHeading}>
      <VariablePill variable={variable} t={t} />
      <VariablePicker groups={groups} selectedExpression={variable.expression} triggerText={t('variableReplace')}
        t={t} compact onPick={(field) => { change({ ...rule, input: binding(field) }) }} />
    </div>
    <Dropdown title={t('operator')} value={rule.operator}
      options={conditionOperators.map(value => ({ value, label: t(`operator.${value}`) }))}
      onChange={(value) => {
        const operator = conditionOperators.find(item => item === value)
        if (operator) change({ ...rule, operator, expected: defaultExpected(operator) })
      }} />
    <RuleValue expected={rule.expected} operator={rule.operator} t={t} change={(expected) => { change({ ...rule, expected }) }} />
  </div>
}

/** Ordered AND/OR groups sharing the condition's fallback route. */
export function ConditionGroups({ node, groups, knownNodes, t, update }: {
  node: DraftNode
  groups: readonly VariableGroup[]
  knownNodes: ReadonlyMap<string, string>
  t: Translator
  update: Update
}) {
  const cases = node.cases ?? []
  const defaultRule: Rule = { input: node.source
    ? { from: 'node', nodeId: node.source, path: node.field ? node.field.split('.') : [] }
    : { from: 'inputs', path: node.field ? node.field.split('.') : [] }, operator: 'eq', expected: true }
  return <div className={css.advancedControls}>
    {cases.map((branch, position) => {
      const replace = (patch: Partial<typeof branch>): void => {
        update({ cases: cases.map(row => row.id === branch.id ? { ...row, ...patch } : row) })
      }
      const move = (destination: number): void => {
        const next = [...cases]
        const [item] = next.splice(position, 1)
        if (!item) return
        next.splice(destination, 0, item)
        update({ cases: next })
      }
      return <fieldset key={branch.id} className={css.ruleGroup}>
        <legend>{branch.label}</legend>
        <label className={css.field}><span>{t('branchLabel')}</span>
          <Input value={branch.label} maxLength={64} onChange={(event) => { replace({ label: event.target.value }) }} /></label>
        <Dropdown title={t('conditionMatch')} value={branch.match} options={[
          { value: 'all', label: t('conditionAll') }, { value: 'any', label: t('conditionAny') },
        ]} onChange={(value) => { replace({ match: value === 'any' ? 'any' : 'all' }) }} />
        {branch.rules.map((rule, index) => <div key={index}>
          <ConditionRule rule={rule} groups={groups} knownNodes={knownNodes} t={t}
            change={(value) => { replace({ rules: branch.rules.map((row, at) => at === index ? value : row) }) }} />
          {branch.rules.length > 1 && <Button size="sm" variant="ghost" onClick={() => {
            replace({ rules: branch.rules.filter((_row, at) => at !== index) })
          }}>{t('removeRule')}</Button>}
        </div>)}
        <div className={css.mappingActions}>
          <Button size="sm" variant="outline" disabled={branch.rules.length >= 8}
            onClick={() => { replace({ rules: [...branch.rules, defaultRule] }) }}>{t('addRule')}</Button>
          <Button size="sm" variant="ghost" disabled={position === 0} onClick={() => { move(position - 1) }}>{t('branchUp')}</Button>
          <Button size="sm" variant="ghost" disabled={position === cases.length - 1}
            onClick={() => { move(position + 1) }}>{t('branchDown')}</Button>
          <Button size="sm" variant="ghost" onClick={() => { update({ cases: cases.filter(row => row.id !== branch.id),
            ...(cases.length === 1 ? { next: branch.next } : {}) }) }}>{t('removeBranch')}</Button>
        </div>
      </fieldset>
    })}
    <Button size="sm" variant="outline" disabled={cases.length >= 8} onClick={() => { update({ cases: [...cases, {
      id: randomUUID().slice(0, 8), label: t('parallelBranchName', { count: cases.length + 1 }), match: 'all',
      rules: [defaultRule], next: cases.length === 0 ? node.next : '',
    }] }) }}>{t('addBranch')}</Button>
  </div>
}

/** Configure what rejection does and which additional values an operator may submit. */
export function ReviewSettings({ node, sources, t, update }: {
  node: DraftNode
  sources: readonly DraftNode[]
  t: Translator
  update: Update
}) {
  const fields = node.reviewFields ?? []
  return <div className={css.reviewControls}>
    <Dropdown title={t('reviewRejectionBehavior')} value={node.rejectAction ?? 'cancel'} options={[
      { value: 'cancel', label: t('engineReject') }, { value: 'rework', label: t('reviewReturn') },
    ]} onChange={(value) => { update({ rejectAction: value === 'rework' ? 'rework' : 'cancel',
      rejectTargetNodeId: value === 'rework' ? node.rejectTargetNodeId : undefined }) }} />
    {node.rejectAction === 'rework' && <>
      <Dropdown title={t('reviewTarget')} value={node.rejectTargetNodeId ?? ''} options={[
        { value: '', label: t('none') }, ...sources.filter(record => record.kind !== 'start' && record.kind !== 'join').map(item => ({ value: item.id, label: item.name })),
      ]} onChange={(value) => { update({ rejectTargetNodeId: value || undefined }) }} />
      <label className={css.field}><span>{t('reviewMaxReworks')}</span><Input type="number" min={1} max={10} value={node.maxReworks ?? 3}
        onChange={(event) => { update({ maxReworks: Number(event.target.value) || 3 }) }} /></label>
    </>}
    <details className={css.advancedControls}>
      <summary>{t('reviewExtraFields')}</summary>
      <label className={css.check}><input type="checkbox" checked={node.requireCommentOnReject === true}
        onChange={(event) => { update({ requireCommentOnReject: event.target.checked }) }} />{t('reviewCommentRequired')}</label>
      {fields.map((field, index) => {
        const patch = (changes: Partial<typeof field>): void =>
        { update({ reviewFields: fields.map((row, at) => at === index ? { ...row, ...changes } : row) }) }
        return <fieldset key={index} className={css.ruleGroup}>
          <label className={css.field}><span>{t('inputName')}</span><Input value={field.name} maxLength={64}
            onChange={(event) => { patch({ name: event.target.value }) }} /></label>
          <label className={css.field}><span>{t('reviewFieldLabel')}</span><Input value={field.description} maxLength={240}
            onChange={(event) => { patch({ description: event.target.value }) }} /></label>
          <Dropdown title={t('reviewFieldType')} value={field.type} options={[
            { value: 'string', label: t('input.string') }, { value: 'number', label: t('input.number') }, { value: 'boolean', label: t('input.boolean') },
          ]} onChange={(value) => { patch({ type: value === 'number' || value === 'boolean' ? value : 'string' }) }} />
          <label className={css.check}><input type="checkbox" checked={field.required}
            onChange={(event) => { patch({ required: event.target.checked }) }} />{t('reviewFieldRequired')}</label>
          <Button variant="ghost" size="sm" onClick={() => { update({ reviewFields: fields.filter((_row, at) => at !== index) }) }}>
            {t('removeReviewField')}</Button>
        </fieldset>
      })}
      <Button variant="outline" size="sm" disabled={fields.length >= 8} onClick={() => { update({ reviewFields: [...fields, {
        name: 'field_' + randomUUID().slice(0, 6), description: '', type: 'string', required: false,
      }] }) }}>{t('addReviewField')}</Button>
    </details>
  </div>
}

/** Edit a bounded collection and its item-level body. */
export function ForeachSettings({ node, actions, groups, knownNodes, t, update }: {
  node: DraftNode
  actions: readonly WorkflowActionDescriptor[]
  groups: readonly VariableGroup[]
  knownNodes: ReadonlyMap<string, string>
  t: Translator
  update: Update
}) {
  const selected = actions.find(item => item.id === node.action)
  const loopGroups: VariableGroup[] = [...groups, {
    key: 'item', name: t('loopVariables'), openPaths: [''], fields: [
      { source: '', path: '', expression: '{{item}}', label: t('loopCurrentItem'), preview: '' },
      { source: '', path: 'index', expression: '{{index}}', label: t('loopCurrentIndex'), preview: '', valueType: 'integer' },
    ],
  }]
  return <div className={css.advancedControls}>
    <label className={css.field}><span>{t('loopMaximum')}</span><Input type="number" value={node.maxIterations ?? 20} min={1} max={50}
      onChange={(event) => { update({ maxIterations: Number(event.target.value) || 20 }) }} /></label>
    <Dropdown title={t('loopOverflow')} value={node.overflowPolicy ?? 'fail'} options={[
      { value: 'fail', label: t('loopStop') }, { value: 'truncate', label: t('loopTruncate') },
    ]} onChange={(value) => { update({ overflowPolicy: value === 'truncate' ? 'truncate' : 'fail' }) }} />
    <Dropdown title={t('loopItemError')} value={node.onItemError ?? 'stop'} options={[
      { value: 'stop', label: t('loopStop') }, { value: 'skip', label: t('loopSkip') },
    ]} onChange={(value) => { update({ onItemError: value === 'skip' ? 'skip' : 'stop' }) }} />
    <Dropdown title={t('loopBody')} value={node.bodyKind ?? 'action'} options={[
      { value: 'action', label: t('kind.action') }, { value: 'agent', label: t('agent') },
    ]} onChange={(value) => { update({ bodyKind: value === 'agent' ? 'agent' : 'action', paramsJson: '' }) }} />
    {node.bodyKind === 'agent' ? <>
      <label className={css.field}><span>{t('instruction')}</span><textarea className={css.control} rows={3} value={node.instruction}
        onChange={(event) => { update({ instruction: event.target.value }) }} /></label>
      <OutputSchemaForm value={node.outputSchemaJson ?? ''} t={t}
        update={(outputSchemaJson) => { update({ outputSchemaJson }) }} />
      <MappingFields label={t('dataBindings')} value={node.itemBindingsJson ?? ''} groups={loopGroups} knownNodes={knownNodes} t={t}
        onChange={(itemBindingsJson) => { update({ itemBindingsJson }) }} />
    </> : <>
      <ActionPicker value={node.action} catalog={actions} t={t} onChange={(action) => { update({ action, paramsJson: '' }) }} />
      <SchemaParamForm key={node.id + ':' + node.action} node={{ ...node, bindingsJson: node.itemBindingsJson ?? '' }}
        schema={selected?.inputSchema ?? {}}
        groups={loopGroups} knownNodes={knownNodes} t={t} allowBindings onChange={({ paramsJson, bindingsJson }) => {
          update({ ...(paramsJson !== undefined && { paramsJson }), ...(bindingsJson !== undefined && { itemBindingsJson: bindingsJson }) })
        }} />
    </>}
    <p className={css.hint}>{t('loopBindingHint')}</p>
  </div>
}

/** Pair a fork and join while keeping each branch's connection address stable. */
export function ParallelSettings({ node, draft, t, update }: { node: DraftNode; draft: WorkflowDraft; t: Translator; update: Update }) {
  const choices = (kind: 'join' | 'parallel') => [{ value: '', label: t('none') },
    ...draft.nodes.filter(other => other.kind === kind).map(other => ({ value: other.id, label: other.name }))]
  if (node.kind === 'join') return <div className={css.advancedControls}>
    <Dropdown title={t('parallelPair')} value={node.parallelNodeId ?? ''} options={choices('parallel')}
      onChange={(parallelNodeId) => { update({ parallelNodeId }) }} />
    <Dropdown title={t('parallelError')} value={node.onBranchError ?? 'fail_fast'} options={[
      { value: 'fail_fast', label: t('parallelFailFast') }, { value: 'wait_all', label: t('parallelWaitAll') },
    ]} onChange={(value) => { update({ onBranchError: value === 'wait_all' ? 'wait_all' : 'fail_fast' }) }} />
  </div>
  const branches = node.branches ?? []
  return <div className={css.advancedControls}>
    <Dropdown title={t('parallelPair')} value={node.joinNodeId ?? ''} options={choices('join')}
      onChange={(joinNodeId) => { update({ joinNodeId }) }} />
    {branches.map(branch => <div key={branch.id} className={css.mappingActions}>
      <label className={css.field}><span>{t('branchLabel')}</span><Input value={branch.label} maxLength={64}
        onChange={(event) => {
          update({ branches: branches.map(row => row.id === branch.id ? { ...row, label: event.target.value } : row) })
        }} />
      </label>
      <Button size="sm" variant="ghost" disabled={branches.length <= 2}
        onClick={() => { update({ branches: branches.filter(row => row.id !== branch.id) }) }}>{t('removeBranch')}</Button>
    </div>)}
    <Button size="sm" variant="outline" disabled={branches.length >= 6} onClick={() => { update({ branches: [...branches,
      { id: randomUUID().slice(0, 8), label: t('parallelBranchName', { count: branches.length + 1 }), next: node.joinNodeId ?? '' }] }) }}>
      {t('addBranch')}</Button>
  </div>
}
