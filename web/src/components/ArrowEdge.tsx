import { BaseEdge, EdgeLabelRenderer, useInternalNode, type EdgeProps, type InternalNode } from '@xyflow/react'
import { X } from 'lucide-react'
import type { BoardNode, Wire } from '../board'
import { useBoardApi } from '../boardApi'
import { boxOf } from './WireEdge'

type Point = { x: number; y: number }
type Rect = { x: number; y: number; w: number; h: number }

const GAP = 6

type Outline = 'box' | 'ellipse' | 'diamond'

const outlineOf = (node: InternalNode<BoardNode>): Outline =>
  node.type === 'note' && node.data.kind === 'note' && (node.data.variant === 'ellipse' || node.data.variant === 'diamond') ? node.data.variant : 'box'

/** Where the line from a node's centre towards `to` crosses its outline, a little outside it. */
function edgePoint(r: Rect, outline: Outline, to: Point): Point {
  const cx = r.x + r.w / 2
  const cy = r.y + r.h / 2
  const dx = to.x - cx
  const dy = to.y - cy
  const length = Math.hypot(dx, dy)
  if (length === 0) return { x: cx, y: cy }
  const a = r.w / 2
  const b = r.h / 2
  // How far along (dx, dy) the outline is: 1 is at `to`.
  const t =
    outline === 'ellipse'
      ? 1 / Math.hypot(dx / a, dy / b)
      : outline === 'diamond'
        ? 1 / (Math.abs(dx) / a + Math.abs(dy) / b)
        : Math.min(dx === 0 ? Infinity : a / Math.abs(dx), dy === 0 ? Infinity : b / Math.abs(dy))
  const s = t + GAP / length
  return { x: cx + dx * s, y: cy + dy * s }
}

/**
 * An arrow drawn between two nodes: straight, from edge to edge along the
 * line between their centres, with a head at the target. Selected, it shows
 * a button that deletes it.
 */
export function ArrowEdge({ id, source, target, selected }: EdgeProps<Wire>) {
  const board = useBoardApi()
  const from = useInternalNode<BoardNode>(source)
  const to = useInternalNode<BoardNode>(target)
  if (!from || !to) return null
  const a = boxOf(from)
  const b = boxOf(to)
  const start = edgePoint(a, outlineOf(from), { x: b.x + b.w / 2, y: b.y + b.h / 2 })
  const end = edgePoint(b, outlineOf(to), { x: a.x + a.w / 2, y: a.y + a.h / 2 })
  const path = `M ${start.x},${start.y} L ${end.x},${end.y}`
  const marker = `orch-arrow-${id}`

  return (
    <>
      <defs>
        <marker id={marker} viewBox="0 0 12 12" refX="10" refY="6" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
          <path d="M 1 1.5 L 10.5 6 L 1 10.5 z" className={`arrow-head${selected ? ' is-selected' : ''}`} />
        </marker>
      </defs>
      <BaseEdge id={id} path={path} markerEnd={`url(#${marker})`} interactionWidth={18} className={`arrow-line${selected ? ' is-selected' : ''}`} />
      {selected && (
        <EdgeLabelRenderer>
          <button
            type="button"
            className="arrow-delete nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${(start.x + end.x) / 2}px, ${(start.y + end.y) / 2}px)` }}
            onClick={() => board.removeWire(id)}
            title="Oxu sil"
            aria-label="Oxu sil"
            data-testid="arrow-delete"
          >
            <X size={12} />
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  )
}
