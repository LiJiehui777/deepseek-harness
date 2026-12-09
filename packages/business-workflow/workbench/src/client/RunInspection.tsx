/** Display recorded execution on the pinned workflow layout and inspect individual steps. */
import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, IconCopyOutlineRegular, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkflowActionDescriptor } from '@deepseek-ai/dsh-business-workflow-core'
import { parseDraft } from '../shared/draft.ts'
import type { EngineWorkItem, ProcessDetail } from '../shared/runtime.ts'
import { WorkflowCanvas, type CanvasNodeStatus } from './WorkflowCanvas.tsx'
import { projectRun, selectedStepInput, shortRunId } from './run-evidence.ts'
import type { WorkbenchKey } from './locales.ts'
import css from './Workbench.module.css'

type Translator = Translate<WorkbenchKey>
const statusLegend = ['done', 'running', 'review', 'failed', 'waiting'] as const satisfies readonly CanvasNodeStatus[]

/** Copy the original run identity with a short label for the display. */
export function RunReference({ id, t }: { id: string; t: Translator }) {
  const [copied, setCopied] = useState<'success' | 'failed' | null>(null)
  return <span className={css.runReference}>
    <Button variant="ghost" size="sm" title={t('copyRunId')} aria-label={t('copyRunId')} icon={<IconCopyOutlineRegular />}
      onClick={() => {
        void Promise.resolve().then(() => navigator.clipboard.writeText(id))
          .then(() => { setCopied('success') }, () => { setCopied('failed') })
      }}>{shortRunId(id)}</Button>
    {copied && <small role="status">{t(copied === 'success' ? 'reviewCopied' : 'triggerCopyFailed')}</small>}
  </span>
}

function evidence(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

function ReadableData({ value, t }: { value: unknown; t: Translator }) {
  const entries = value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : []
  if (!entries.length || entries.length > 12) return <pre className={css.result}>{evidence(value)}</pre>
  if (entries.length === 1 && entries[0]?.[0] === 'result' && typeof entries[0][1] === 'string') {
    return <pre className={css.result}>{entries[0][1]}</pre>
  }
  return <dl className={css.evidence}>{entries.map(([name, field]) => <div key={name}>
    <dt>{name}</dt><dd>{field !== null && typeof field === 'object'
      ? <details><summary>{t('runExpandValue')}</summary><pre className={css.result}>{evidence(field)}</pre></details>
      : typeof field === 'boolean' ? t(field ? 'optionTrue' : 'optionFalse') : evidence(field)}</dd>
  </div>)}</dl>
}

/** Select evidence from the settings and data pinned to this run. */
export function RunInspection({ run, actions, t, preferReview, renderWork }: {
  run: ProcessDetail
  actions: readonly WorkflowActionDescriptor[]
  t: Translator
  preferReview?: boolean
  renderWork: (item: EngineWorkItem) => ReactNode
}) {
  const [selected, choose] = useState<string | null>(null)
  const draft = useMemo(() => parseDraft(run.draftJson), [run.draftJson])
  const view = useMemo(() => projectRun(run, draft), [run, draft])
  const firstReview = preferReview ? run.items.find(item => item.kind === 'human' && item.status === 'waiting') : undefined
  const active = firstReview ?? run.items[0]
  const fallback = draft.nodes.find(node => node.id === (active?.nodeId ?? run.completed.at(-1))) ?? draft.nodes[0]
  const node = draft.nodes.find(item => item.id === selected) ?? fallback
  if (!node) return null
  const current = run.items.filter(item => item.nodeId === node.id)
  const status = view.statuses.get(node.id)
  const input = selectedStepInput(node, view)
  const output = view.results.get(node.id)
  const earlier = run.outputHistory?.filter(item => item.nodeId === node.id
    && (item.visit > 1 || item.itemIndex !== undefined || item.json !== output)) ?? []
  return <>
    <ul className={css.runLegend} aria-label={t('canvasLegend')}>
      {statusLegend.map(key => <li key={key} data-legend-status={key}>{t(`canvasState.${key}`)}</li>)}
    </ul>
    <div className={css.runVisualization}>
      <WorkflowCanvas draft={draft} selected={node.id} choose={choose} t={t} actions={actions} trace={view}
      />
      <aside className={css.runInspector} aria-label={t('runStepDetails')} data-run-step={node.id}>
        <header className={css.stepHeader}><h4>{node.name}</h4>
          {status && <Tag tone={status === 'done' ? 'success' : status === 'review' ? 'warning' : status === 'failed' ? 'danger' : 'info'}>
            {t(`canvasState.${status}`)}
          </Tag>}
        </header>
        {current.map(renderWork)}
        {status && <>
          <section className={css.runData}>
            <h5>{t('runStepInput')}</h5>
            {input === undefined ? <p className={css.caption}>{t('runInputMissing')}</p> : <>
              {node.kind !== 'start' && <small className={css.caption}>{t('runInputReconstructed')}</small>}
              <div data-run-input><ReadableData value={input} t={t} /></div>
            </>}
          </section>
          <section className={css.runData}>
            <h5>{t('runStepOutput')}</h5>
            {output === undefined ? <p className={css.caption}>{t('runOutputMissing')}</p>
              : <div data-run-output><ReadableData value={JSON.parse(output)} t={t} /></div>}
          </section>
        </>}
        {!status && <p className={css.caption}>{t('runStepUnvisited')}</p>}
        {!!earlier.length && <details className={css.runData}><summary>{t('engineOutputHistory')}</summary>
          {earlier.map(output => <details key={[output.nodeId, output.visit, output.itemIndex, output.branchId].join(':')}>
            <summary>{t('engineOutputVisit', { visit: output.visit })}{output.itemIndex === undefined
              ? '' : ' · ' + t('engineOutputItem', { item: output.itemIndex + 1 })}</summary>
            <pre className={css.result}>{evidence(JSON.parse(output.json))}</pre>
          </details>)}
        </details>}
      </aside>
    </div>
  </>
}
