/** Free placement and connection editing for a single workflow draft. */
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import type { DragEvent, ReactNode } from 'react'
import clsx from 'clsx'
import { Background, Handle, MarkerType, Position, ReactFlow, useUpdateNodeInternals } from '@xyflow/react'
import type { Edge, Node, NodeProps, NodeTypes, ReactFlowInstance, ReactFlowProps } from '@xyflow/react'
import '@xyflow/react/base.css'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkflowActionDescriptor } from '@deepseek-ai/dsh-business-workflow-core'
import { NODE_KINDS } from '../shared/draft.ts'
import { automaticLayout, canConnectWorkflow, canvasNodeWidth, workflowNodeHeight, workflowPositions } from '../shared/layout.ts'
import { outletsOf, type WorkflowOutlet } from '../shared/draft-controls.ts'
import type { DraftNode, NodeKind, WorkflowDraft, WorkflowPosition } from '../shared/types.ts'
import { actionLabel } from './locales.ts'
import { nodeIcons, nodeKindKey } from './node-appearance.ts'
import type { WorkbenchKey } from './locales.ts'
import css from './WorkflowCanvas.module.css'

type Translator = Translate<WorkbenchKey>
type FlowNode = Node<{
  draftNode: DraftNode
  t: Translator
  action?: WorkflowActionDescriptor | undefined
  status?: CanvasNodeStatus | undefined
  pinned: boolean
  choose: (id: string) => void
}, 'workflow'>
type FlowEdge = Edge<{ outlet: WorkflowOutlet | 'rework' }>
type FlowProps = ReactFlowProps<FlowNode, FlowEdge>

/** Execution state visible on a read-only workflow graph. */
export type CanvasNodeStatus = 'done' | 'running' | 'review' | 'failed' | 'waiting'

interface CanvasTrace {
  statuses: ReadonlyMap<string, CanvasNodeStatus>
  routes: ReadonlySet<string>
}

interface CanvasProps {
  draft: WorkflowDraft
  selected: string
  choose: (id: string) => void
  t: Translator
  actions: readonly WorkflowActionDescriptor[]
  pins?: Record<string, string>
  toolbar?: ReactNode
  trace?: CanvasTrace
  edit?: {
    move: (points: Record<string, WorkflowPosition>) => void
    connect: (source: string, outlet: WorkflowOutlet, target: string) => void
    add: (kind: NodeKind, point: WorkflowPosition) => void
  }
}

/** MIME type used by the workbench palette and canvas. */
export const workflowNodeDragType = 'application/x-dsh-workflow-node'

function WorkflowFlowNode({ data, selected }: NodeProps<FlowNode>) {
  const { draftNode: node, t, action, status, pinned, choose } = data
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
  const subtitle = node.kind === 'action' || node.kind === 'foreach' && node.bodyKind !== 'agent'
    ? actionLabel(t, node.action, action) : node.kind === 'human' ? node.role : ''
  return <div className={clsx(css.node, css.kind, selected && css.selected)}
    data-workflow-node={node.id} data-node-kind={node.kind} data-run-node-status={status} data-dynamic-ports={dynamic}>
    {node.kind !== 'start' && <Handle className={css.handle} type="target" position={Position.Left} id="input" />}
    {node.kind !== 'start' && <Handle type="target" position={Position.Bottom} id="return"
      isConnectable={false} className={css.returnHandle} />}
    {node.kind === 'human' && node.rejectAction === 'rework' && <Handle type="source" position={Position.Bottom}
      id="rework" isConnectable={false} className={css.returnHandle} />}
    <button type="button" className={css.card} aria-pressed={selected} onClick={() => { choose(node.id) }}>
      <span className={css.meta}><Glyph />{t(nodeKindKey(node.kind))}
        {status ? <span className={css.nodeStatus}>{t(`canvasState.${status}`)}</span>
          : action?.sideEffect === 'write' && <span className={css.write}>{t('actionWrite')}</span>}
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
const edgeComplete = 'var(--dsw-alias-state-success-primary)'
const edgeFocus = 'var(--dsw-alias-state-business-primary)'
const minimumZoom = 0.02

function toOutlet(handle: string | null | undefined): WorkflowOutlet {
  if (handle === 'otherwise' || handle?.startsWith('case:') || handle?.startsWith('branch:')) return handle as WorkflowOutlet
  return 'next'
}

/** Use the same identity for a route in the viewport and in recorded execution. */
export function canvasRouteId(nodeId: string, outlet: WorkflowOutlet | 'rework'): string {
  return JSON.stringify([nodeId, outlet])
}

function floatEdges(draft: WorkflowDraft, selectedEdge: string | null, t: Translator, trace?: CanvasTrace): FlowEdge[] {
  const names = new Map(draft.nodes.map(node => [node.id, node.name]))
  return draft.nodes.flatMap((node) => {
    if (node.kind === 'end') return []
    const edges: FlowEdge[] = outletsOf(node).flatMap(({ outlet, target, label: caption }) => {
      const name = names.get(target)
      if (name === undefined) return []
      const id = canvasRouteId(node.id, outlet)
      const selected = selectedEdge === id
      const traversed = trace?.routes.has(id)
      const color = traversed ? edgeComplete : selected ? edgeFocus : edgeStroke
      const label = caption ?? (node.kind === 'condition' ? t(outlet === 'next' ? 'branchYes' : node.cases?.length ? 'inspectorOtherwise' : 'branchNo') : undefined)
      return [{ id, source: node.id, target, sourceHandle: outlet, targetHandle: 'input', data: { outlet }, selected,
        type: 'smoothstep', reconnectable: false, selectable: !trace, deletable: !trace, focusable: !trace,
        ariaLabel: t('canvasLink', { from: node.name, to: name, branch: label ?? '' }),
        style: { stroke: color, strokeWidth: selected || traversed ? 2.5 : 1.5, opacity: trace && !traversed ? 0.5 : 1,
          ...(outlet === 'otherwise' && { strokeDasharray: '5 4' }) },
        markerEnd: { type: MarkerType.ArrowClosed, color } }]
    })
    const target = node.rejectTargetNodeId
    if (node.kind === 'human' && node.rejectAction === 'rework' && target && names.has(target)) {
      const id = canvasRouteId(node.id, 'rework')
      const traversed = trace?.routes.has(id)
      edges.push({ id, source: node.id, target, sourceHandle: 'rework', targetHandle: 'return', type: 'smoothstep',
        ariaLabel: t('reworkRoute'), label: t('reworkRoute'), selectable: false, deletable: false, reconnectable: false, focusable: !trace,
        labelStyle: { fill: 'var(--dsw-alias-label-secondary)', fontSize: 12 },
        labelBgStyle: { fill: 'var(--dsw-alias-bg-base)', stroke: 'var(--dsw-alias-border-l3)' },
        labelBgPadding: [5, 3], labelBgBorderRadius: 4,
        style: { stroke: edgeFocus, strokeDasharray: '6 5', opacity: trace && !traversed ? 0.5 : 1, strokeWidth: traversed ? 2.5 : 1.5 },
        data: { outlet: 'rework' },
        markerEnd: { type: MarkerType.ArrowClosed, color: edgeFocus } })
    }
    return edges
  })
}

function focusNearby(instance: ReactFlowInstance<FlowNode, FlowEdge>, positions: Record<string, WorkflowPosition>,
  selected: string, width: number): void {
  const anchor = positions[selected]
  if (!anchor) return
  const count = width < 460 ? 1 : width < 900 ? 2 : 3
  const nodes = Object.entries(positions).map(([id, { x, y }]) => ({
    id, distance: Math.hypot(x - anchor.x, y - anchor.y),
  })).sort((a, b) => a.distance - b.distance).slice(0, count)
  void instance.fitView({ padding: '10%', maxZoom: 1, nodes })
}

/**
 * Render node placement and directed routes in a bounded viewport.
 * @param props - current draft, editor callbacks, and trial or run indicators.
 * @returns the canvas and viewport controls.
 */
export function WorkflowCanvas({ draft, selected, choose, t, actions, pins, edit, toolbar, trace }: CanvasProps) {
  const viewport = useRef<HTMLDivElement>(null)
  const [flow, setFlow] = useState<ReactFlowInstance<FlowNode, FlowEdge>>()
  const [dragged, setDragged] = useState<Record<string, WorkflowPosition>>({})
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null)
  const [connectionRejected, setConnectionRejected] = useState(false)
  const editable = !!edit
  const positions = useMemo(() => workflowPositions(draft), [draft])
  const nodes = useMemo((): FlowNode[] => draft.nodes.map(node => ({
    id: node.id, type: 'workflow', position: (Object.hasOwn(dragged, node.id) ? dragged[node.id] : positions[node.id]) ?? { x: 0, y: 0 },
    width: canvasNodeWidth, height: workflowNodeHeight(node), zIndex: 1, draggable: editable,
    deletable: false, selected: selected === node.id,
    data: { draftNode: node, t, action: actions.find(action => action.id === node.action), status: trace?.statuses.get(node.id),
      pinned: !!pins && Object.hasOwn(pins, node.id), choose },
  })), [draft.nodes, dragged, positions, selected, t, actions, trace, pins, choose, editable])
  const edges = useMemo(() => floatEdges(draft, selectedEdge, t, trace), [draft, selectedEdge, t, trace])
  const updatePositions: NonNullable<FlowProps['onNodesChange']> = (changes) => {
    const moving = changes.toArray().flatMap(change => change.type === 'position' && change.position
      ? [[change.id, change.position] as const] : [])
    if (moving.length) setDragged(current => ({ ...current, ...Object.fromEntries(moving) }))
  }
  const receiveNode = (event: DragEvent): void => {
    const kind = NODE_KINDS.find(value => value === event.dataTransfer.getData(workflowNodeDragType))
    if (!edit || !flow || !kind || kind === 'start' || kind === 'end') return
    event.preventDefault()
    edit.add(kind, flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }))
  }
  const fit = (): void => { void flow?.fitView({ padding: '10%' }) }
  const focusCurrent = useEffectEvent((instance: ReactFlowInstance<FlowNode, FlowEdge>, width: number) => {
    focusNearby(instance, positions, selected, width)
  })
  useEffect(() => {
    const element = viewport.current
    if (!flow || !element) return
    let width = element.clientWidth
    focusCurrent(flow, width)
    const observer = new ResizeObserver(() => {
      if (width === element.clientWidth) return
      width = element.clientWidth
      focusCurrent(flow, width)
    })
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [flow])
  return <section className={css.shell} aria-label={t('graph')} data-workflow-canvas data-readonly={!editable}>
    <div className={css.bar}>
      <div className={css.controls}>
        <Button variant="outline" size="sm" type="button" aria-label={t('canvasZoomOut')} title={t('canvasZoomOut')}
          disabled={!flow} onClick={() => { void flow?.zoomOut() }}>−</Button>
        <Button variant="outline" size="sm" type="button" aria-label={t('canvasZoomIn')} title={t('canvasZoomIn')}
          disabled={!flow} onClick={() => { void flow?.zoomIn() }}>+</Button>
        <Button variant="outline" size="sm" disabled={!flow} onClick={fit}>{t('canvasFit')}</Button>
      </div>
      {edit && <div className={css.controls}>{toolbar}
        <Button variant="outline" size="sm" onClick={() => {
          edit.move(automaticLayout(draft))
          requestAnimationFrame(fit)
        }}>{t('canvasOrganize')}</Button>
      </div>}
    </div>
    <div ref={viewport} className={css.flow} role="group" aria-label={t('graph')} onDragOver={(event) => {
      if (!editable || !event.dataTransfer.types.includes(workflowNodeDragType)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    }} onDrop={receiveNode}>
      <ReactFlow<FlowNode, FlowEdge> nodes={nodes} edges={edges} nodeTypes={nodeTypes} onInit={setFlow}
        minZoom={minimumZoom} maxZoom={2} nodesFocusable={false} elevateEdgesOnSelect={false}
        nodesConnectable={editable} selectionOnDrag={false} zoomOnScroll={false}
        deleteKeyCode={editable ? ['Delete', 'Backspace'] : null} onNodesChange={updatePositions}
        onNodeDragStop={(_event, node) => { edit?.move({ ...dragged, [node.id]: node.position }); setDragged({}) }}
        onEdgesChange={(changes) => {
          const selection = changes.toArray().filter(change => change.type === 'select')
          if (selection.length) setSelectedEdge(selection.find(change => change.selected)?.id ?? null)
        }} onEdgeClick={(_event, edge) => { if (editable) setSelectedEdge(edge.id) }} onPaneClick={() => { setSelectedEdge(null) }}
        onEdgesDelete={(removed) => {
          for (const edge of removed) if (edge.data?.outlet !== 'rework') edit?.connect(edge.source, toOutlet(edge.sourceHandle), '')
          setSelectedEdge(null)
        }}
        isValidConnection={edge => editable && canConnectWorkflow(draft, edge.source, toOutlet(edge.sourceHandle), edge.target)}
        onConnectStart={() => { setConnectionRejected(false) }}
        onConnect={(edge) => { edit?.connect(edge.source, toOutlet(edge.sourceHandle), edge.target) }}
        onConnectEnd={(_event, state) => { if (!state.isValid && state.toHandle) setConnectionRejected(true) }}
        ariaLabelConfig={{ 'edge.a11yDescription.default': editable ? t('canvasEdgeHelp') : t('canvasReadOnly'), 'handle.ariaLabel': t('canvasHandle') }}
        proOptions={{ hideAttribution: true }}>
        <Background color="var(--dsw-alias-border-l3)" gap={18} size={1} />
      </ReactFlow>
      {connectionRejected && <p className={css.connectionError} role="status">{t('canvasConnectionRejected')}</p>}
    </div>
  </section>
}
