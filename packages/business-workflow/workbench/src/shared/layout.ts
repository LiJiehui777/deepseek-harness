/** Canvas geometry for imported drafts and explicit connection edits. */
import { outletsOf, type WorkflowOutlet } from './draft-controls.ts'
import { upstreamNodeIds } from './draft.ts'
import type { DraftNode, WorkflowDraft, WorkflowPosition } from './types.ts'

export const canvasNodeWidth = 216
export const canvasNodeHeight = 94
const columnGap = 90
const rowGap = 44
const unsafeIds = new Set(['__proto__', 'prototype', 'constructor'])

/** The property backing a canvas output handle. */
export type { WorkflowOutlet } from './draft-controls.ts'

/** Increase node height only for visually listed dynamic ports. */
export function workflowNodeHeight(node: DraftNode): number {
  return canvasNodeHeight + ((node.cases?.length || node.kind === 'parallel') ? outletsOf(node).length * 24 : 0)
}

/**
 * Compute left-to-right positions for the reachable graph and unconnected nodes.
 * @param draft - editor graph. Cycles can exist in an imported draft.
 * @returns positions keyed by editor node id.
 */
export function automaticLayout(draft: WorkflowDraft): Record<string, WorkflowPosition> {
  const nodes = new Map(draft.nodes.map(node => [node.id, node]))
  const ids = new Set(nodes.keys())
  const order: DraftNode[] = []
  const visited = new Set<string>()
  const incoming = new Map(draft.nodes.map(node => [node.id, 0]))
  const depths = new Map<string, number>()
  function targets(node: DraftNode): string[] {
    return outletsOf(node).map(outlet => outlet.target).filter(id => ids.has(id))
  }
  function visit(node: DraftNode): void {
    if (visited.has(node.id)) return
    visited.add(node.id)
    order.push(node)
    for (const id of targets(node)) {
      incoming.set(id, (incoming.get(id) ?? 0) + 1)
      const successor = nodes.get(id)
      if (successor) visit(successor)
    }
  }
  const start = draft.nodes.find(node => node.kind === 'start')
  if (start) visit(start)
  for (const node of draft.nodes) visit(node)
  const pending = order.filter(node => incoming.get(node.id) === 0)
  for (const node of pending) {
    const depth = depths.get(node.id) ?? 0
    for (const id of targets(node)) {
      depths.set(id, Math.max(depths.get(id) ?? 0, depth + 1))
      const count = (incoming.get(id) ?? 0) - 1
      incoming.set(id, count)
      const successor = nodes.get(id)
      if (count === 0 && successor) pending.push(successor)
    }
  }
  const rows = new Map<number, number>()
  return Object.fromEntries(order.map((node) => {
    const column = depths.get(node.id) ?? 0
    const top = rows.get(column) ?? 0
    rows.set(column, top + workflowNodeHeight(node) + rowGap)
    return [node.id, { x: column * (canvasNodeWidth + columnGap), y: top }]
  }))
}

/**
 * Use stored positions and place each new node in a free spot near its default layer.
 * @param draft - editor graph and saved positions.
 * @returns the visible position of each editor node.
 */
export function workflowPositions(draft: WorkflowDraft): Record<string, WorkflowPosition> {
  const defaults = automaticLayout(draft)
  if (!draft.layout) return defaults
  const layout = draft.layout
  const used = Object.values(layout).slice()
  const positions = draft.nodes.map((node) => {
    const saved = Object.hasOwn(layout, node.id) ? layout[node.id] : undefined
    if (saved) return [node.id, saved] as const
    const base = defaults[node.id]
    const position = base ? { ...base } : { x: 0, y: 0 }
    while (used.some(point => Math.abs(point.x - position.x) < canvasNodeWidth
      && Math.abs(point.y - position.y) < canvasNodeHeight)) position.y += canvasNodeHeight + rowGap
    used.push(position)
    return [node.id, position] as const
  })
  return Object.fromEntries(positions)
}

/**
 * Apply finite positions supplied by the local canvas.
 * @param draft - current editor graph.
 * @param moved - coordinates of moved nodes or an automatic layout.
 * @returns the draft with an independent layout object.
 */
export function setWorkflowPositions(draft: WorkflowDraft, moved: Record<string, WorkflowPosition>): WorkflowDraft {
  const layout = new Map(Object.entries(workflowPositions(draft)).filter(([id]) => !unsafeIds.has(id)))
  for (const node of draft.nodes) {
    if (unsafeIds.has(node.id)) continue
    const point = Object.hasOwn(moved, node.id) ? moved[node.id] : undefined
    if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) layout.set(node.id, { ...point })
  }
  return { ...draft, layout: Object.fromEntries(layout) }
}

/**
 * Determine whether an outlet can connect to a destination without creating a loop.
 * @param draft - currently displayed graph.
 * @param source - output node id.
 * @param outlet - output handle represented by a draft field.
 * @param target - destination id, or empty when disconnecting the outlet.
 * @returns whether the edit can be applied to the graph.
 */
export function canConnectWorkflow(draft: WorkflowDraft, source: string, outlet: WorkflowOutlet, target: string): boolean {
  const node = draft.nodes.find(item => item.id === source)
  if (!node || !outletsOf(node).some(item => item.outlet === outlet)) return false
  if (!target) return true
  const destination = draft.nodes.find(item => item.id === target)
  return !!destination && destination.kind !== 'start' && source !== target && !upstreamNodeIds(draft, source).has(target)
}
