/** Node-specific draft controls with an independently scrolling body and persistent actions. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Button, Input, IconSettingsOutlineRegular, IconThinkOutlineRegular, IconBranchOutlineRegular, IconUserOutlineRegular,
  IconLoadingOutlineRegular, IconPlayOutlineRegular, IconStopFillRegular, IconTrashOutlineRegular, IconCodeOutlineRegular,
  IconLinkOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { conditionOperators } from '@deepseek-ai/dsh-business-workflow-core/control-wire'
import type { WorkflowActionDescriptor } from '@deepseek-ai/dsh-business-workflow-core'
import { upstreamNodeIds, validActionParams } from '../shared/draft.ts'
import { ActionPicker, InspectorSelect as Select } from './ActionPicker.tsx'
import type { DraftNode, NodeKind, WorkflowDraft } from '../shared/types.ts'
import { canConnectWorkflow } from '../shared/layout.ts'
import { outletsOf, patchOutlet, type WorkflowOutlet } from '../shared/draft-controls.ts'
import { MappingFields, SchemaParamForm } from './SchemaParamForm.tsx'
import { VariablePicker, workflowVariables } from './VariablePicker.tsx'
import { ConditionGroups, ForeachSettings, ParallelSettings, ReviewSettings } from './ExtendedNodeControls.tsx'
import { NodeTestSection } from './NodeTestSection.tsx'
import type { NodeDebugControls } from './NodeTestSection.tsx'
import type { WorkbenchKey } from './locales.ts'
import css from './NodeInspector.module.css'

type Props = {
  node: DraftNode
  draft: WorkflowDraft
  debugControls: NodeDebugControls
  actionCatalog: readonly WorkflowActionDescriptor[]
  nativeDataConfig: boolean
  step: number
  t: Translate<WorkbenchKey>
  className?: string | undefined
  onChange: (patch: Partial<Omit<DraftNode, 'id' | 'kind'>>) => void
  onDelete: () => void
}
const icons: Record<NodeKind, ReactNode> = {
  start: <IconPlayOutlineRegular />, action: <IconSettingsOutlineRegular />, agent: <IconThinkOutlineRegular />,
  condition: <IconBranchOutlineRegular />, human: <IconUserOutlineRegular />, wait: <IconLoadingOutlineRegular />,
  end: <IconStopFillRegular />, foreach: <IconSettingsOutlineRegular />,
  parallel: <IconBranchOutlineRegular />, join: <IconLinkOutlineRegular />,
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
  return <details className={css.hint}><summary>{label}</summary>{fields.length
    ? <ul>{fields.map(({ path, type }) => <li key={path}><code>{path}</code>{type && ` · ${type}`}</li>)}</ul>
    : <code>{String(schema.type)}</code>}</details>
}

/** Edit the selected node without publishing or changing accepted instances.
 * @param props - node snapshot, localized labels, and draft-edit callbacks.
 * @returns grouped fields with a deletion control visible independently of body scrolling.
 */
export function NodeInspector({ node, draft, actionCatalog, step, t, className,
  nativeDataConfig, debugControls, onChange, onDelete }: Props) {
  const protectedNode = node.kind === 'start' || node.kind === 'end'
  const upstream = upstreamNodeIds(draft, node.id)
  const sources = draft.nodes.filter(item => upstream.has(item.id))
  const targetOptions = (outlet: WorkflowOutlet) => <><option value="">{t('none')}</option>
    {draft.nodes.filter(item => canConnectWorkflow(draft, node.id, outlet, item.id))
      .map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</>
  const selectedAction = actionCatalog.find(action => action.id === node.action)
  const allowBindings = nativeDataConfig || !!node.bindingsJson?.trim()
  const variables = nativeDataConfig ? workflowVariables(draft, node.id, actionCatalog, debugControls.debug, t) : []
  const advancedBranch = !!node.cases?.length
  const loop = node.kind === 'foreach'
  const paired = node.kind === 'parallel' || node.kind === 'join'
  const templateVariables = nativeDataConfig && (node.kind === 'agent' || node.kind === 'end' || node.kind === 'action' || loop)
    ? [...variables, { key: 'feedback', name: t('feedbackVariables'), fields: [
      { source: '', path: 'comment', expression: '{{feedback.comment}}', preview: t('feedbackComment') },
      { source: '', path: 'count', expression: '{{feedback.count}}', preview: t('feedbackCount') },
    ] }] : variables
  const mapped = node.bindingsJson?.trim() || node.outputMappingJson?.trim()
  const kind = t(node.kind === 'action' ? 'kind.action' : node.kind)
  return <aside className={clsx(css.inspector, className)} aria-label={t('properties')} data-node-inspector data-kind={node.kind}>
    <header className={css.header}>
      <span className={css.icon} aria-hidden>{icons[node.kind]}</span>
      <div className={css.heading}><span>{t('properties')}</span><h3>{kind}</h3></div>
      <span className={css.step}>{t('inspectorStep', { index: String(step).padStart(2, '0') })}</span>
    </header>
    <div className={css.body} data-inspector-body>
      <section className={css.section} aria-label={t('inspectorBasic')}>
        <h4>{t('inspectorBasic')}</h4>
        <label className={css.field}><span>{t('nodeName')}</span><Input className={clsx(css.control)} value={node.name}
          onChange={(event) => { onChange({ name: event.target.value }) }} /></label>
      </section>
      {(node.kind === 'action' || node.kind === 'agent' || node.kind === 'human' || node.kind === 'wait') &&
        <section className={css.section} aria-label={t('inspectorTask')}>
          <h4>{t('inspectorTask')}</h4>
          {node.kind === 'action' && <>
            <ActionPicker value={node.action} catalog={actionCatalog} t={t}
              onChange={(action) => { onChange({ action, paramsJson: '', bindingsJson: '' }) }} />
            {selectedAction && <SchemaFields label={t('actionOutputs')} schema={selectedAction.outputSchema} />}
            <SchemaParamForm key={node.action} node={node} schema={selectedAction?.inputSchema ?? {}} groups={templateVariables}
              t={t} onChange={onChange} allowBindings={allowBindings} />
          </>}
          {(node.kind === 'agent' || node.kind === 'wait') && <label className={css.field}>
            <span>{t('instruction')}</span><textarea className={clsx(css.control)} rows={node.kind === 'agent' ? 7 : 4}
              value={node.instruction} onChange={(event) => { onChange({ instruction: event.target.value }) }} />
          </label>}
          {node.kind === 'agent' && <p className={css.hint}>{t('inspectorAgentHint')}</p>}
          {node.kind === 'wait' && (nativeDataConfig || node.callbackCredentialRef) && <>
            <label className={css.field}><span>{t('waitCallbackRef')}</span>
              <Input className={clsx(css.control, css.code)} value={node.callbackCredentialRef ?? ''} maxLength={128}
                onChange={(event) => { onChange({ callbackCredentialRef: event.target.value }) }} />
            </label>
            <p className={css.hint}>{t('waitCallbackHint')}</p>
          </>}
          {node.kind === 'human' && <><label className={css.field}><span>{t('role')}</span>
            <Input className={clsx(css.control)} value={node.role} onChange={(event) => { onChange({ role: event.target.value }) }} />
          </label><p className={css.hint}>{t('inspectorHumanHint')}</p>
          {nativeDataConfig && <ReviewSettings node={node} sources={sources} t={t} update={onChange} />}
          </>}
        </section>}
      {node.kind !== 'start' && !mapped && !paired && !advancedBranch && <section className={css.section} aria-label={t('inspectorInput')}>
        <h4><IconLinkOutlineRegular />{t('inspectorInput')}</h4>
        <Select label={t('source')} value={node.source} onChange={(source) => { onChange(loop ? { source, itemsSource: undefined } : { source }) }}>
          <option value="">{t('startup')}</option>{sources.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select>
        <label className={css.field}><span>{t('field')}</span><Input className={clsx(css.control, css.code)} icon={<IconCodeOutlineRegular />}
          value={node.field} onChange={(event) => {
            const field = event.target.value
            onChange(loop ? { field, itemsSource: undefined } : { field })
          }} /></label>
        {(node.kind === 'condition' || loop) && <VariablePicker groups={variables} t={t}
          onPick={(field) => { onChange({ source: field.source, field: field.path, ...(loop && { itemsSource: undefined }) }) }} />}
        <p className={css.hint}>{t(node.source ? 'inspectorUpstreamHint' : 'inspectorStartupHint')}</p>
      </section>}
      {node.kind === 'agent' && (allowBindings || node.outputSchemaJson?.trim()) &&
        <details className={clsx(css.section, css.dataConfig)} open={mapped || node.outputSchemaJson?.trim() ? true : undefined}>
          <summary>{t('dataConfig')}</summary>
          <label className={css.field}><span>{t('dataOutputSchema')}</span>
            <textarea className={clsx(css.control, css.code)} rows={4} value={node.outputSchemaJson ?? ''} spellCheck={false}
              aria-invalid={!validActionParams(node.outputSchemaJson)}
              onChange={(event) => { onChange({ outputSchemaJson: event.target.value }) }} />
          </label>
          <p className={css.hint}>{t(validActionParams(node.outputSchemaJson) ? 'dataOutputSchemaHint' : 'issue.dataConfig')}</p>
          <h4 className={css.mappingTitle}>{t('dataBindingsAgent')}</h4>
          <MappingFields value={node.bindingsJson ?? ''} label={t('dataBindings')} groups={templateVariables} t={t}
            onChange={(bindingsJson) => { onChange({ bindingsJson }) }} />
        </details>}
      {node.kind === 'end' && (nativeDataConfig || mapped) &&
        <details className={clsx(css.section, css.dataConfig)} open={mapped ? true : undefined}>
          <summary>{t('dataOutputMapping')}</summary>
          <MappingFields value={node.outputMappingJson ?? ''} label={t('dataOutputMapping')} groups={templateVariables} t={t}
            onChange={(outputMappingJson) => { onChange({ outputMappingJson }) }} />
        </details>}
      {nativeDataConfig && (loop || paired) && <section className={css.section} aria-label={t('inspectorTask')}>
        <h4>{t('inspectorTask')}</h4>
        {loop ? <ForeachSettings node={node} actions={actionCatalog} groups={templateVariables} t={t} update={onChange} />
          : <ParallelSettings node={node} draft={draft} t={t} update={onChange} />}
      </section>}
      {nativeDataConfig && <NodeTestSection node={node} action={selectedAction} controls={debugControls} t={t} />}
      {node.kind === 'condition' && <section className={css.section} aria-label={t('inspectorCondition')}>
        <h4><IconBranchOutlineRegular />{t('inspectorCondition')}</h4>
        {!advancedBranch && <div className={css.rule}>
          <Select label={t('operator')} value={node.operator} onChange={(operator) => { onChange({ operator: operator as DraftNode['operator'] }) }}>
            {(nativeDataConfig ? conditionOperators : ['eq', 'neq', 'exists'] as const).map(value => <option key={value} value={value}>{t(`operator.${value}`)}</option>)}
          </Select>
          {!['exists', 'not_exists', 'is_empty', 'not_empty'].includes(node.operator) && <label className={css.field}><span>{t('inspectorExpected')}</span>
            <Input className={clsx(css.control, css.code)} value={node.expected}
              onChange={(event) => { onChange({ expected: event.target.value }) }} />
          </label>}
        </div>}
        {nativeDataConfig && <ConditionGroups node={node} groups={variables} t={t} update={onChange} />}
        {!advancedBranch && <p className={css.hint}>{t('expected')}</p>}
        <label className={css.field}><span>{t('inspectorRuleNote')}</span><textarea className={clsx(css.control)} rows={3}
          value={node.instruction} onChange={(event) => { onChange({ instruction: event.target.value }) }} /></label>
      </section>}
      {node.kind !== 'end' && <section className={css.section} aria-label={t('inspectorRouting')}>
        <h4>{t('inspectorRouting')}</h4>
        {outletsOf(node).map(({ outlet, target, label }) => <div key={outlet}
          className={clsx(css.route, node.kind === 'condition' && (outlet === 'otherwise' ? css.routeNo : css.routeYes))}>
          <Select label={label ?? t(node.kind !== 'condition' ? 'inspectorNext'
            : outlet === 'otherwise' ? advancedBranch ? 'inspectorOtherwise' : 'inspectorFalse' : 'inspectorTrue')}
          value={target} onChange={(selected) => { onChange(patchOutlet(node, outlet, selected)) }}>{targetOptions(outlet)}</Select>
        </div>)}
      </section>}
      {node.kind === 'end' && <p className={css.hint}>{t('inspectorEndHint')}</p>}
    </div>
    <footer className={css.footer}>
      <span>{t(protectedNode ? 'inspectorProtected' : 'inspectorDraftHint')}</span>
      <Button size="sm" variant="ghost" className={css.delete} icon={<IconTrashOutlineRegular />} disabled={protectedNode}
        title={protectedNode ? t('inspectorProtected') : undefined} onClick={onDelete}>{t('delete')}</Button>
    </footer>
  </aside>
}
