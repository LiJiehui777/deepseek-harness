/** Free placement and connection editing for a single workflow draft. */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import clsx from 'clsx'
import { Background, Handle, MarkerType, Position, ReactFlow, useUpdateNodeInternals } from '@xyflow/react'
import type { Edge, Node, NodeProps, NodeTypes, ReactFlowInstance, ReactFlowProps } from '@xyflow/react'
import '@xyflow/react/base.css'
import { Button, IconBranchOutlineRegular, IconLinkOutlineRegular, IconPlayOutlineRegular, IconSettingsOutlineRegular,
  IconStopFillRegular, IconThinkOutlineRegular, IconUserOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkflowActionDescriptor } from '@deepseek-ai/dsh-business-workflow-core'
import { NODE_KINDS } from '../shared/draft.ts'
import { automaticLayout, canConnectWorkflow, canvasNodeWidth, workflowNodeHeight, workflowPositions } from '../shared/layout.ts'
import { outletsOf, type WorkflowOutlet } from '../shared/draft-controls.ts'
import type { DraftNode, NodeKind, WorkflowDraft, WorkflowPosition } from '../shared/types.ts'
import { actionLabel } from './locales.ts'
import type { WorkbenchKey } from './locales.ts'
import css from './WorkflowCanvas.module.css'

type Translator = Translate<WorkbenchKey>
type FlowNode = Node<{
  draftNode: DraftNode
  t: Translator
  action?: WorkflowActionDescriptor | undefined
  active: boolean
  pinned: boolean
  choose: (id: string) => void
}, 'workflow'>
type FlowEdge = Edge<{ outlet: WorkflowOutlet | 'rework' }>
type FlowProps = ReactFlowProps<FlowNode, FlowEdge>

interface CanvasProps {
  draft: WorkflowDraft
  selected: string
  choose: (id: string) => void
  t: Translator
  actions: readonly WorkflowActionDescriptor[]
  pins: Record<string, string>
  activeNodeIds: ReadonlySet<string>
  move: (points: Record<string, WorkflowPosition>) => void
  connect: (source: string, outlet: WorkflowOutlet, target: string) => void
  add: (kind: NodeKind, point: WorkflowPosition) => void
}

/** MIME type used by the workbench palette and canvas. */
export const workflowNodeDragType = 'application/x-dsh-workflow-node'

const nodeIcons = { start: IconPlayOutlineRegular, action: IconSettingsOutlineRegular, agent: IconThinkOutlineRegular,
  condition: IconBranchOutlineRegular, human: IconUserOutlineRegular, wait: IconLinkOutlineRegular, end: IconStopFillRegular,
  foreach: IconSettingsOutlineRegular, parallel: IconBranchOutlineRegular, join: IconLinkOutlineRegular }

function WorkflowFlowNode({ data, selected }: NodeProps<FlowNode>) {
  const { draftNode: node, t, action, active, pinned, choose } = data
  const Glyph = nodeIcons[node.kind]
  const dynamic = !!node.cases?.length || node.kind === 'parallel'
  const ports = outletsOf(node)
  const portSignature = JSON.stringify([node.rejectAction, ports.map(port => port.outlet)])
  const lastPortSignature = useRef(portSignature)
  const updatePorts = useUpdateNodeInternals()
  useEffect(() => {
    if (lastPortSignature.current === portSignature) return
    lastPortSignature.current = portSignature
    updatePorts(node.id)
  }, [node.id, portSignature, updatePorts])
  const subtitle = node.kind === 'action' ? actionLabel(t, node.action, action) : node.kind === 'human' ? node.role : ''
  return <div className={clsx(css.node, selected && css.selected, active && css.active)}
    data-workflow-node={node.id} data-active={active} data-dynamic-ports={dynamic}>
    {node.kind !== 'start' && <Handle className={css.handle} type="target" position={Position.Left} id="input" />}
    {node.kind !== 'start' && <Handle type="target" position={Position.Bottom} id="return"
      isConnectable={false} className={css.returnHandle} />}
    {node.kind === 'human' && node.rejectAction === 'rework' && <Handle type="source" position={Position.Bottom}
      id="rework" isConnectable={false} className={css.returnHandle} />}
    <button type="button" className={css.card} aria-pressed={selected} onClick={() => { choose(node.id) }}>
      <span className={css.meta}><Glyph />{t(node.kind === 'action' ? 'kind.action' : node.kind)}
        {action?.sideEffect === 'write' && <span className={css.write}>{t('actionWrite')}</span>}
      </span>
      <span className={css.name} title={node.name}>{node.name}</span>
      <span className={css.footer}>{subtitle && <small title={subtitle}>{subtitle}</small>}
        {pinned && <span className={css.pin} data-pinned-node={node.id}>{t('pinBadge')}</span>}
      </span>
    </button>
    {dynamic && ports.map(({ outlet, label }, index) => <div key={outlet}>
      <Handle className={css.handle} type="source" position={Position.Right} id={outlet} style={{ top: 100 + index * 24 }} />
      <span className={css.casePort} style={{ top: 90 + index * 24 }} title={label}>{label ?? t('inspectorOtherwise')}</span>
    </div>)}
    {!dynamic && node.kind !== 'end' && <Handle className={clsx(css.handle, node.kind === 'condition' && css.yes)} type="source"
      position={Position.Right} id="next" />}
    {!dynamic && node.kind === 'condition' && <>
      <Handle className={clsx(css.handle, css.no)} type="source" position={Position.Right} id="otherwise" />
      <span className={clsx(css.outletLabel, css.yes)}>{t('branchYes')}</span>
      <span className={clsx(css.outletLabel, css.no)}>{t('branchNo')}</span>
    </>}
  </div>
}

const nodeTypes = { workflow: WorkflowFlowNode } satisfies NodeTypes
const edgeStroke = 'var(--dsw-alias-label-tertiary)'
const edgeFocus = 'var(--dsw-alias-state-business-primary)'
const minimumZoom = 0.02

function toOutlet(handle: string | null | undefined): WorkflowOutlet {
  if (handle === 'otherwise' || handle?.startsWith('case:') || handle?.startsWith('branch:')) return handle as WorkflowOutlet
  return 'next'
}

function floatEdges(draft: WorkflowDraft, selectedEdge: string | null, t: Translator): FlowEdge[] {
  const names = new Map(draft.nodes.map(node => [node.id, node.name]))
  return draft.nodes.flatMap((node) => {
    if (node.kind === 'end') return []
    const edges: FlowEdge[] = outletsOf(node).flatMap(({ outlet, target, label: caption }) => {
      const name = names.get(target)
      if (name === undefined) return []
      const id = JSON.stringify([node.id, outlet])
      const selected = selectedEdge === id
      const color = selected ? edgeFocus : edgeStroke
      const label = caption ?? (node.kind === 'condition' ? t(outlet === 'next' ? 'branchYes' : node.cases?.length ? 'inspectorOtherwise' : 'branchNo') : undefined)
      return [{ id, source: node.id, target, sourceHandle: outlet, targetHandle: 'input', data: { outlet }, selected,
        type: 'smoothstep', reconnectable: false,
        ariaLabel: t('canvasLink', { from: node.name, to: name, branch: label ?? '' }),
        style: { stroke: color, strokeWidth: selected ? 2.5 : 1.5, ...(outlet === 'otherwise' && { strokeDasharray: '5 4' }) },
        markerEnd: { type: MarkerType.ArrowClosed, color } }]
    })
    const target = node.rejectTargetNodeId
    if (node.kind === 'human' && node.rejectAction === 'rework' && target && names.has(target)) {
      edges.push({ id: node.id + '/rework', source: node.id, target, sourceHandle: 'rework', targetHandle: 'return', type: 'smoothstep',
        ariaLabel: t('reworkRoute'), label: t('reworkRoute'), selectable: false, deletable: false, reconnectable: false,
        labelStyle: { fill: 'var(--dsw-alias-label-secondary)', fontSize: 12 },
        labelBgStyle: { fill: 'var(--dsw-alias-bg-base)', stroke: 'var(--dsw-alias-border-l3)' },
        labelBgPadding: [5, 3], labelBgBorderRadius: 4,
        style: { stroke: edgeFocus, strokeDasharray: '6 5' }, data: { outlet: 'rework' },
        markerEnd: { type: MarkerType.ArrowClosed, color: edgeFocus } })
    }
    return edges
  })
}

/**
 * Render editable node placement and directed routes in a bounded viewport.
 * @param props - current draft, editor callbacks, and trial or run indicators.
 * @returns the canvas and viewport controls.
 */
export function WorkflowCanvas({ draft, selected, choose, t, actions, pins, activeNodeIds, move, connect, add }: CanvasProps) {
  const viewport = useRef<HTMLDivElement>(null)
  const [flow, setFlow] = useState<ReactFlowInstance<FlowNode, FlowEdge>>()
  const [dragged, setDragged] = useState<Record<string, WorkflowPosition>>({})
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null)
  const [connectionRejected, setConnectionRejected] = useState(false)
  const positions = useMemo(() => workflowPositions(draft), [draft])
  const nodes = useMemo((): FlowNode[] => draft.nodes.map(node => ({
    id: node.id, type: 'workflow', position: (Object.hasOwn(dragged, node.id) ? dragged[node.id] : positions[node.id]) ?? { x: 0, y: 0 },
    width: canvasNodeWidth, height: workflowNodeHeight(node), zIndex: 1, draggable: true, deletable: false, selected: selected === node.id,
    data: { draftNode: node, t, action: actions.find(action => action.id === node.action), active: activeNodeIds.has(node.id),
      pinned: Object.hasOwn(pins, node.id), choose },
  })), [draft.nodes, dragged, positions, selected, t, actions, activeNodeIds, pins, choose])
  const edges = useMemo(() => floatEdges(draft, selectedEdge, t), [draft, selectedEdge, t])
  const updatePositions: NonNullable<FlowProps['onNodesChange']> = (changes) => {
    const moving = changes.toArray().flatMap(change => change.type === 'position' && change.position
      ? [[change.id, change.position] as const] : [])
    if (moving.length) setDragged(current => ({ ...current, ...Object.fromEntries(moving) }))
  }
  const receiveNode = (event: DragEvent): void => {
    const kind = NODE_KINDS.find(value => value === event.dataTransfer.getData(workflowNodeDragType))
    if (!flow || !kind || kind === 'start' || kind === 'end') return
    event.preventDefault()
    add(kind, flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }))
  }
  const fit = (): void => { void flow?.fitView({ padding: '10%' }) }
  const initialize: NonNullable<FlowProps['onInit']> = (instance) => {
    setFlow(instance)
    const width = viewport.current?.clientWidth ?? 0
    const count = width < 460 ? 1 : width < 800 ? 2 : 3
    const index = Math.max(0, draft.nodes.findIndex(node => node.id === selected))
    void instance.fitView({ padding: '12%', maxZoom: 1, nodes: draft.nodes.slice(index, index + count) })
  }
  return <section className={css.shell} aria-label={t('graph')} data-workflow-canvas>
    <div className={css.bar}>
      <div className={css.controls}>
        <Button variant="outline" size="sm" type="button" aria-label={t('canvasZoomOut')} title={t('canvasZoomOut')}
          disabled={!flow} onClick={() => { void flow?.zoomOut() }}>−</Button>
        <Button variant="outline" size="sm" type="button" aria-label={t('canvasZoomIn')} title={t('canvasZoomIn')}
          disabled={!flow} onClick={() => { void flow?.zoomIn() }}>+</Button>
        <Button variant="outline" size="sm" disabled={!flow} onClick={fit}>{t('canvasFit')}</Button>
      </div>
      <Button variant="outline" size="sm" onClick={() => {
        move(automaticLayout(draft))
        requestAnimationFrame(fit)
      }}>{t('canvasOrganize')}</Button>
    </div>
    <div ref={viewport} className={css.flow} role="group" aria-label={t('graph')} onDragOver={(event) => {
      if (!event.dataTransfer.types.includes(workflowNodeDragType)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    }} onDrop={receiveNode}>
      <ReactFlow<FlowNode, FlowEdge> nodes={nodes} edges={edges} nodeTypes={nodeTypes} onInit={initialize}
        minZoom={minimumZoom} maxZoom={2} nodesFocusable={false} elevateEdgesOnSelect={false}
        nodesConnectable selectionOnDrag={false} zoomOnScroll={false}
        deleteKeyCode={['Delete', 'Backspace']} onNodesChange={updatePositions}
        onNodeDragStop={(_event, node) => { move({ ...dragged, [node.id]: node.position }); setDragged({}) }}
        onEdgesChange={(changes) => {
          const selection = changes.toArray().filter(change => change.type === 'select')
          if (selection.length) setSelectedEdge(selection.find(change => change.selected)?.id ?? null)
        }} onEdgeClick={(_event, edge) => { setSelectedEdge(edge.id) }} onPaneClick={() => { setSelectedEdge(null) }}
        onEdgesDelete={(removed) => {
          for (const edge of removed) if (edge.data?.outlet !== 'rework') connect(edge.source, toOutlet(edge.sourceHandle), '')
          setSelectedEdge(null)
        }}
        isValidConnection={edge => canConnectWorkflow(draft, edge.source, toOutlet(edge.sourceHandle), edge.target)}
        onConnectStart={() => { setConnectionRejected(false) }}
        onConnect={(edge) => { connect(edge.source, toOutlet(edge.sourceHandle), edge.target) }}
        onConnectEnd={(_event, state) => { if (!state.isValid && state.toHandle) setConnectionRejected(true) }}
        ariaLabelConfig={{ 'edge.a11yDescription.default': t('canvasEdgeHelp'), 'handle.ariaLabel': t('canvasHandle') }}
        proOptions={{ hideAttribution: true }}>
        <Background color="var(--dsw-alias-border-l3)" gap={18} size={1} />
      </ReactFlow>
      {connectionRejected && <p className={css.connectionError} role="status">{t('canvasConnectionRejected')}</p>}
    </div>
  </section>
}
