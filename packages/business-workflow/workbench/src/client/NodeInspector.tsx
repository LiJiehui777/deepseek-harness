/** Node-specific draft controls with an independently scrolling body and persistent actions. */
import { useId, useState } from 'react'
import clsx from 'clsx'
import { Button, Input, IconBranchOutlineRegular, IconTrashOutlineRegular, IconCodeOutlineRegular,
  IconLinkOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { conditionOperators } from '@deepseek-ai/dsh-business-workflow-core/control-wire'
import type { WorkflowActionDescriptor } from '@deepseek-ai/dsh-business-workflow-core'
import { upstreamNodeIds, validActionParams } from '../shared/draft.ts'
import { parseActionParams } from '../shared/action-params.ts'
import { ActionPicker, ActionReference, InspectorSelect as Select } from './ActionPicker.tsx'
import type { DraftNode, WorkflowDraft } from '../shared/types.ts'
import { canConnectWorkflow } from '../shared/layout.ts'
import { outletsOf, patchOutlet, type WorkflowOutlet } from '../shared/draft-controls.ts'
import { hasSchemaParameters, MappingFields, SchemaParamForm, SchemaParamSource } from './SchemaParamForm.tsx'
import { VariablePicker, workflowVariables, type VariableGroup, type WorkflowVariable } from './VariablePicker.tsx'
import { VariablePill } from './VariablePill.tsx'
import { applySlashSelection, parseTemplateTokens, type ResolvedVariable } from './variable-tokens.ts'
import { useSlashVariables } from './SlashVariablePopover.tsx'
import { ConditionGroups, ForeachSettings, ParallelSettings, ReviewSettings } from './ExtendedNodeControls.tsx'
import { NodeTestSection } from './NodeTestSection.tsx'
import { OutputSchemaForm } from './OutputSchemaForm.tsx'
import { nodeIcons, nodeKindKey } from './node-appearance.ts'
import canvasCss from './WorkflowCanvas.module.css'
import type { NodeDebugControls } from './NodeTestSection.tsx'
import type { WorkbenchKey } from './locales.ts'
import css from './NodeInspector.module.css'

type Props = {
  node: DraftNode
  draft: WorkflowDraft
  debugControls: NodeDebugControls
  actionCatalog: readonly WorkflowActionDescriptor[]
  nativeDataConfig: boolean
  t: Translate<WorkbenchKey>
  className?: string | undefined
  onChange: (patch: Partial<Omit<DraftNode, 'id' | 'kind'>>) => void
  onDelete: () => void
}
function schemaFields(schema: unknown, prefix = '', depth = 0): Array<{ path: string; type: string }> {
  if (!schema || typeof schema !== 'object' || depth > 3) return []
  const { properties, items, type } = schema as Record<string, unknown>
  if (items && prefix) return schemaFields(items, prefix + '[]', depth + 1)
  if (properties && typeof properties === 'object') return Object.entries(properties as Record<string, unknown>)
    .flatMap(([name, child]) => schemaFields(child, prefix ? prefix + '.' + name : name, depth + 1))
  return prefix ? [{ path: prefix, type: typeof type === 'string' ? type : '' }] : []
}

function SchemaFields({ label, schema }: { label: string; schema: Record<string, unknown> }) {
  const fields = schemaFields(schema).slice(0, 40)
  if (!fields.length && typeof schema.type !== 'string') return null
  return <details className={css.dataConfig}><summary>{label}</summary>{fields.length
    ? <ul>{fields.map(({ path, type }) => <li key={path}><code>{path}</code>{type && ` · ${type}`}</li>)}</ul>
    : <code>{String(schema.type)}</code>}</details>
}

function analysisReference(input: unknown, groups: readonly VariableGroup[], knownNodes: ReadonlyMap<string, string>,
  t: Props['t']): ResolvedVariable {
  const pending = [input]
  const references: ResolvedVariable[] = []
  while (pending.length) {
    const value = pending.pop()
    if (typeof value === 'string') {
      for (const token of parseTemplateTokens(value, groups, knownNodes)) {
        if (token.kind !== 'var') continue
        if (token.variable.status !== 'valid') return token.variable
        references.push(token.variable)
      }
    } else if (value !== null && typeof value === 'object') {
      const children: unknown[] = Object.values(value)
      pending.push(...children)
    }
  }
  const first = references[0]
  if (first && references.length === 1) return first
  const fieldLabel = t(first ? 'variableCombined' : 'variableLiteral')
  return { expression: references.map(variable => variable.expression).join(' · ').slice(0, 256) || fieldLabel,
    groupName: '', fieldLabel, path: '', status: 'valid' }
}

function AgentInstruction({ node, groups, knownNodes, t, onChange }: {
  node: DraftNode
  groups: readonly VariableGroup[]
  knownNodes: ReadonlyMap<string, string>
  t: Props['t']
  onChange: Props['onChange']
}) {
  const id = useId()
  const [bindingError, setBindingError] = useState(false)
  const valid = validActionParams(node.bindingsJson)
  const inputs = valid ? parseActionParams(node.bindingsJson ?? '') ?? {} : {}
  const entries = Object.entries(inputs)
  const reference = (variable: WorkflowVariable): { name: string; bindingsJson: string } | undefined => {
    const existing = entries.find(([, value]) => value === variable.expression)
    if (existing) return { name: existing[0], bindingsJson: node.bindingsJson ?? '' }
    const base = 'input_' + (variable.path.split('.').at(-1) || 'value').slice(0, 48)
    let name = base
    for (let index = 2; Object.hasOwn(inputs, name); index++) name = base + '_' + String(index)
    const bindingsJson = JSON.stringify({ ...inputs, [name]: variable.expression }, null, 2)
    const admitted = validActionParams(bindingsJson)
    setBindingError(!admitted)
    return admitted ? { name, bindingsJson } : undefined
  }
  const slash = useSlashVariables({ groups: valid ? groups : [], t, onPick: (field, text, range) => {
    const binding = reference(field)
    if (!binding) return undefined
    const { nextText, nextCaret } = applySlashSelection(text, range, binding.name)
    onChange({ instruction: nextText, bindingsJson: binding.bindingsJson })
    return nextCaret
  } })
  return <div className={css.parameter}>
    <div className={css.fieldHeading}>
      <label htmlFor={id}>{t('inspectorAgentTask')}</label>
      {valid && <VariablePicker groups={groups} label={t('inspectorAgentTask')} compact t={t} onPick={(field) => {
        const binding = reference(field)
        if (binding) onChange({ bindingsJson: binding.bindingsJson })
      }} />}
    </div>
    <div className={css.variableInputAnchor} ref={slash.anchor}>
      <textarea id={id} className={css.control} rows={5} value={node.instruction} placeholder={t('inspectorAgentExample')}
        {...slash.inputProps} onChange={(event) => { slash.onChange(event); onChange({ instruction: event.currentTarget.value }) }} />
      {slash.popover}
    </div>
    {entries.length > 0 && <div role="group" aria-label={t('inspectorReferenceData')} className={css.variablePills}>
      {entries.map(([name, input]) => <VariablePill key={name} alias={name} variable={analysisReference(input, groups, knownNodes, t)}
        t={t} onRemove={() => {
          const remaining = entries.filter(([key]) => key !== name)
          onChange({ bindingsJson: remaining.length ? JSON.stringify(Object.fromEntries(remaining), null, 2) : '' })
        }} />)}
    </div>}
    {groups.some(group => group.fields.length) && !node.bindingsJson?.trim() && (node.source || node.field) &&
      <p className={css.hint}>{t('inspectorAnalysisSourceHint')}</p>}
    {(!valid || bindingError) && <p className={css.hint} role="status">{t('inspectorAnalysisBindingInvalid')}</p>}
  </div>
}

/** Edit the selected node without publishing or changing accepted instances.
 * @param props - node snapshot, localized labels, and draft-edit callbacks.
 * @returns grouped fields with a deletion control visible independently of body scrolling.
 */
export function NodeInspector({ node, draft, actionCatalog, t, className,
  nativeDataConfig, debugControls, onChange, onDelete }: Props) {
  const protectedNode = node.kind === 'start' || node.kind === 'end'
  const upstream = upstreamNodeIds(draft, node.id)
  const knownNodes = new Map(draft.nodes.map(item => [item.id, item.name]))
  const sources = draft.nodes.filter(item => upstream.has(item.id))
  const targetOptions = (outlet: WorkflowOutlet) => <><option value="">{t('none')}</option>
    {draft.nodes.filter(item => canConnectWorkflow(draft, node.id, outlet, item.id))
      .map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</>
  const loop = node.kind === 'foreach'
  const paired = node.kind === 'parallel' || node.kind === 'join'
  const actionNode = node.kind === 'action' || (loop && node.bodyKind !== 'agent')
  const actionSource = loop ? { ...node, bindingsJson: node.itemBindingsJson ?? '' } : node
  const sourceInvalid = actionNode && (!validActionParams(actionSource.paramsJson) || !validActionParams(actionSource.bindingsJson))
  const [advancedOpen, setAdvancedOpen] = useState(sourceInvalid)
  const [jsonSourceOpen, setJsonSourceOpen] = useState(sourceInvalid)
  const selectedAction = actionNode ? actionCatalog.find(action => action.id === node.action) : undefined
  const allowBindings = nativeDataConfig || !!node.bindingsJson?.trim()
  const variables = nativeDataConfig ? workflowVariables(draft, node.id, actionCatalog, debugControls.debug, t) : []
  const condition = node.kind === 'condition'
  const advancedBranch = !!node.cases?.length
  const templateVariables: readonly VariableGroup[] = nativeDataConfig && (node.kind === 'agent' || node.kind === 'end' || node.kind === 'action' || loop)
    ? [...variables, { key: 'feedback', name: t('feedbackVariables'), fields: [
      { source: '', path: 'comment', expression: '{{feedback.comment}}', label: t('feedbackComment'), preview: '', valueType: 'string' },
      { source: '', path: 'count', expression: '{{feedback.count}}', label: t('feedbackCount'), preview: '', valueType: 'integer' },
    ] }] : variables
  const mapped = node.bindingsJson?.trim() || node.outputMappingJson?.trim()
  const legacyInput = node.kind !== 'start' && !mapped && !paired && !advancedBranch
  const [customFieldAtOpen] = useState(() => node.field !== '' && node.field !== 'result')
  const advancedInput = node.kind === 'human' ||
    (node.kind === 'action' && !customFieldAtOpen && !!selectedAction && hasSchemaParameters(selectedAction.inputSchema))
  const inputFields = <>
    <Select label={t('source')} value={node.source} onChange={(source) => { onChange(loop ? { source, itemsSource: undefined } : { source }) }}>
      <option value="">{t('startup')}</option>{sources.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </Select>
    <label className={css.field}><span>{t('field')}</span><Input className={clsx(css.control, css.code)} icon={<IconCodeOutlineRegular />}
      value={node.field} placeholder={t('inspectorFieldExample')} onChange={(event) => {
        const field = event.target.value
        onChange(loop ? { field, itemsSource: undefined } : { field })
      }} /></label>
    {(condition || loop) && <VariablePicker groups={variables} t={t} compact
      onPick={(field) => { onChange({ source: field.source, field: field.path, ...(loop && { itemsSource: undefined }) }) }} />}
    {!condition && <p className={css.hint}>{t(node.source ? 'inspectorUpstreamHint' : 'inspectorStartupHint')}</p>}
  </>
  const multiRoute = condition || node.kind === 'parallel'
  const singleRoute = node.kind !== 'end' && !multiRoute
  const routes = outletsOf(node).map(({ outlet, target, label }) => <div key={outlet}
    className={clsx(css.route, condition && (outlet === 'otherwise' ? css.routeNo : css.routeYes))}>
    <Select label={label ?? t(!condition ? 'inspectorNext'
      : outlet === 'otherwise' ? advancedBranch ? 'inspectorOtherwise' : 'inspectorFalse' : 'inspectorTrue')}
    value={target} onChange={(selected) => { onChange(patchOutlet(node, outlet, selected)) }}>{targetOptions(outlet)}</Select>
  </div>)
  const Glyph = nodeIcons[node.kind]
  return <aside className={clsx(css.inspector, canvasCss.kind, className)} aria-label={t('properties')} data-node-inspector data-kind={node.kind} data-node-kind={node.kind}>
    <header className={css.header}>
      <span className={css.icon} aria-hidden><Glyph /></span>
      <div className={css.heading}>
        <Input className={clsx(css.control, css.nodeTitle)} aria-label={t('nodeName')} value={node.name}
          onChange={(event) => { onChange({ name: event.target.value }) }} />
        <span className={css.nodeSubtitle}>{t(nodeKindKey(node.kind))}
          {selectedAction && <> · {t(selectedAction.sideEffect === 'read' ? 'actionRead' : 'actionWrite')}</>}
        </span>
      </div>
    </header>
    <div className={css.body} data-inspector-body>
      {(node.kind === 'action' || node.kind === 'agent' || node.kind === 'human' || node.kind === 'wait' ||
        (nativeDataConfig && (loop || paired))) && <section className={css.section} aria-label={t('inspectorTask')}>
        {node.kind === 'action' && <>
          <ActionPicker value={node.action} catalog={actionCatalog} t={t}
            onChange={(action) => { onChange({ action, paramsJson: '', bindingsJson: '' }) }} />
          <SchemaParamForm key={node.id + ':' + node.action} node={node} schema={selectedAction?.inputSchema ?? {}}
            groups={templateVariables} knownNodes={knownNodes} t={t} onChange={onChange} allowBindings={allowBindings} />
        </>}
        {node.kind === 'agent' && <AgentInstruction node={node} groups={templateVariables} knownNodes={knownNodes} t={t} onChange={onChange} />}
        {node.kind === 'wait' && <>
          <label className={css.field}><span>{t('instruction')}</span>
            <textarea className={css.control} rows={4} value={node.instruction}
              onChange={(event) => { onChange({ instruction: event.target.value }) }} />
          </label>
          {(nativeDataConfig || node.callbackCredentialRef) && <>
            <label className={css.field}><span>{t('waitCallbackRef')}</span>
              <Input className={clsx(css.control, css.code)} value={node.callbackCredentialRef ?? ''} maxLength={128}
                onChange={(event) => { onChange({ callbackCredentialRef: event.target.value }) }} />
            </label>
            <p className={css.hint}>{t('waitCallbackHint')}</p>
          </>}
        </>}
        {node.kind === 'human' && <>
          <label className={css.field}><span>{t('role')}</span>
            <Input className={clsx(css.control)} value={node.role} placeholder={t('inspectorRoleExample')}
              onChange={(event) => { onChange({ role: event.target.value }) }} />
          </label>
          <p className={css.hint}>{t('inspectorHumanHint')}</p>
          {nativeDataConfig && <ReviewSettings node={node} sources={sources} t={t} update={onChange} />}
        </>}
        {nativeDataConfig && loop && <ForeachSettings node={node} actions={actionCatalog} groups={templateVariables}
          knownNodes={knownNodes} t={t} update={onChange} />}
        {nativeDataConfig && paired && <ParallelSettings node={node} draft={draft} t={t} update={onChange} />}
      </section>}
      {legacyInput && !advancedInput && node.kind !== 'agent' && !condition &&
        <section className={css.section} aria-label={t('inspectorInput')}>
          <h4><IconLinkOutlineRegular />{t('inspectorInput')}</h4>{inputFields}
        </section>}
      {condition && <section className={css.section} aria-label={t('inspectorCondition')}>
        <h4><IconBranchOutlineRegular />{t('inspectorCondition')}</h4>
        {!advancedBranch && <>
          <div className={css.conditionInput}>{inputFields}</div>
          <div className={css.rule}>
            <Select label={t('operator')} value={node.operator} onChange={(operator) => { onChange({ operator: operator as DraftNode['operator'] }) }}>
              {(nativeDataConfig ? conditionOperators : ['eq', 'neq', 'exists'] as const).map(value => <option key={value} value={value}>{t(`operator.${value}`)}</option>)}
            </Select>
            {!['exists', 'not_exists', 'is_empty', 'not_empty'].includes(node.operator) &&
              <label className={css.field}><span>{t('inspectorExpected')}</span>
                <Input className={clsx(css.control, css.code)} value={node.expected} placeholder={t('inspectorValueExample')}
                  onChange={(event) => { onChange({ expected: event.target.value }) }} />
              </label>}
          </div>
          <p className={css.hint}>{t('expected')}</p>
        </>}
        {nativeDataConfig && <ConditionGroups node={node} groups={variables} knownNodes={knownNodes} t={t} update={onChange} />}
      </section>}
      {multiRoute && <section className={css.section} aria-label={t('inspectorRouting')}>
        <h4>{t('inspectorRouting')}</h4>{routes}
      </section>}
      <div className={css.inspectorTools}>
        {node.kind === 'agent' && (legacyInput || allowBindings || node.outputSchemaJson?.trim()) &&
          <details className={css.dataConfig}>
            <summary>{t('dataConfig')}</summary>
            {legacyInput && <div className={css.toolGroup}>{inputFields}</div>}
            {(allowBindings || node.outputSchemaJson?.trim()) && <>
              <OutputSchemaForm value={node.outputSchemaJson ?? ''} t={t}
                update={(outputSchemaJson) => { onChange({ outputSchemaJson }) }} />
              <h4 className={css.mappingTitle}>{t('dataBindingsAgent')}</h4>
              <MappingFields value={node.bindingsJson ?? ''} label={t('dataBindings')} groups={templateVariables} knownNodes={knownNodes}
                t={t} onChange={(bindingsJson) => { onChange({ bindingsJson }) }} />
            </>}
          </details>}
        {node.kind === 'end' && (nativeDataConfig || mapped) &&
          <details className={css.dataConfig}>
            <summary>{t('dataOutputMapping')}</summary>
            <MappingFields value={node.outputMappingJson ?? ''} label={t('dataOutputMapping')} groups={templateVariables} knownNodes={knownNodes}
              t={t} onChange={(outputMappingJson) => { onChange({ outputMappingJson }) }} />
          </details>}
        {selectedAction && <SchemaFields label={t('actionOutputs')} schema={selectedAction.outputSchema} />}
        {nativeDataConfig && <NodeTestSection node={node} action={selectedAction} controls={debugControls} t={t} />}
        {(actionNode || singleRoute || condition) && <details className={css.dataConfig} open={advancedOpen || sourceInvalid}
          onToggle={(event) => { setAdvancedOpen(event.currentTarget.open) }}>
          <summary>{t('inspectorAdvanced')}</summary>
          {actionNode && node.action && <ActionReference id={node.action} t={t} />}
          {singleRoute && routes}
          {legacyInput && advancedInput && <div className={css.toolGroup}><h4>{t('inspectorInput')}</h4>{inputFields}</div>}
          {condition && <label className={css.field}><span>{t('inspectorRuleNote')}</span>
            <Input className={clsx(css.control)} value={node.instruction}
              onChange={(event) => { onChange({ instruction: event.target.value }) }} />
          </label>}
          {actionNode && <details className={css.source} open={jsonSourceOpen || sourceInvalid}
            onToggle={(event) => { setJsonSourceOpen(event.currentTarget.open) }}>
            <summary>{t('parameterSource')}</summary>
            <SchemaParamSource node={actionSource}
              t={t} allowBindings={loop || allowBindings} onChange={({ paramsJson, bindingsJson }) => {
                if (paramsJson !== undefined) onChange({ paramsJson })
                if (bindingsJson !== undefined) onChange(loop ? { itemBindingsJson: bindingsJson } : { bindingsJson })
              }} />
          </details>}
        </details>}
      </div>
      {node.kind === 'end' && <p className={css.hint}>{t('inspectorEndHint')}</p>}
    </div>
    <footer className={css.footer}>
      <span>{t(protectedNode ? 'inspectorProtected' : 'inspectorDraftHint')}</span>
      <Button size="sm" variant="ghost" className={css.delete} icon={<IconTrashOutlineRegular />} disabled={protectedNode}
        title={protectedNode ? t('inspectorProtected') : undefined} onClick={onDelete}>{t('delete')}</Button>
    </footer>
  </aside>
}
