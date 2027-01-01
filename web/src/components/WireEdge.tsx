import { EdgeLabelRenderer, Position, getBezierPath, useEdge, useInternalNode, type EdgeProps, type InternalNode } from '@xyflow/react'
import { X } from 'lucide-react'
import type { BoardNode, Wire } from '../board'
import { useBoardApi, type BoardApi } from '../boardApi'
import { useActive, usePulse } from '../motion'
import { useTravel } from '../chat'
import { TravellingBubble } from './SpeechBubble'
import { L } from '../i18n'
import '../kitty-agent.css'

/** `side` is the height where a wire meets the left or right edge. */
type Box = { x: number; y: number; w: number; h: number; side: number }

/** A group's dots sit on its title row, clear of its cards' own dots (styles.css). */
export const GROUP_PORT_Y = 17

export function boxOf(node: InternalNode<BoardNode>): Box {
  const { x, y } = node.internals.positionAbsolute
  const h = node.measured.height ?? node.height ?? 0
  return { x, y, w: node.measured.width ?? node.width ?? 0, h, side: y + (node.type === 'group' ? GROUP_PORT_Y : h / 2) }
}

/**
 * Where a wire leaves and enters: the sides that face each other, so it
 * never loops round behind a card. Side by side → left/right; stacked → top/bottom.
 */
function facingSides(a: Box, b: Box) {
  const apart = a.x + a.w < b.x || b.x + b.w < a.x
  if (apart) {
    const rightwards = b.x > a.x
    return {
      sourceX: rightwards ? a.x + a.w : a.x,
      sourceY: a.side,
      sourcePosition: rightwards ? Position.Right : Position.Left,
      targetX: rightwards ? b.x : b.x + b.w,
      targetY: b.side,
      targetPosition: rightwards ? Position.Left : Position.Right,
    }
  }
  const downwards = b.y > a.y
  return {
    sourceX: a.x + a.w / 2,
    sourceY: downwards ? a.y + a.h : a.y,
    sourcePosition: downwards ? Position.Bottom : Position.Top,
    targetX: b.x + b.w / 2,
    targetY: downwards ? b.y : b.y + b.h,
    targetPosition: downwards ? Position.Top : Position.Bottom,
  }
}

/** The sessions at a wire's far end: one card's, or every card's in a group. */
function sessionsAt(node: InternalNode<BoardNode> | undefined, board: BoardApi): (string | null)[] {
  if (!node) return []
  if (node.type === 'terminal' && node.data.kind === 'terminal') return [node.data.session]
  if (node.type === 'group') return (board.shape.members.get(node.id) ?? []).map((card) => card.data.session)
  return []
}

export function WireEdge({ id, source, target, selected }: EdgeProps<Wire>) {
  const board = useBoardApi()
  const from = useInternalNode<BoardNode>(source)
  const to = useInternalNode<BoardNode>(target)
  // The hub is the orchestrator end; light and flow run from it.
  const hubIsTarget = to?.type === 'orchestrator' && from?.type !== 'orchestrator'
  const live = useActive(sessionsAt(hubIsTarget ? from : to, board))
  const light = usePulse(id)
  const travel = useTravel(id)
  const leaving = useEdge<Wire>(id)?.className === 'is-leaving'
  if (!from || !to) return null
  const ends = facingSides(boxOf(from), boxOf(to))
  const [path, labelX, labelY] = getBezierPath(ends)
  return (
    <>
      {/* pathLength 1: the drawing-in animation is the same length on any wire. */}
      <path d={path} fill="none" pathLength={1} className="wire-glow" />
      <path id={id} d={path} fill="none" pathLength={1} className={`react-flow__edge-path wire${selected ? ' is-selected' : ''}`} />
      <path d={path} fill="none" strokeOpacity={0} strokeWidth={18} className="react-flow__edge-interaction" />
      {live && <path d={path} fill="none" className={`wire-flow${hubIsTarget ? ' is-reverse' : ''}`} data-testid="wire-flow" />}
      <EdgeLabelRenderer>
        {/*
          React Flow draws wires under the cards, so a card between the two
          ends hid the wire. This copy lies above the cards, dashed and faint:
          where the wire is in the open the solid one shows through, behind a
          card only the dashes do. It takes no clicks, so the terminal under
          it still gets them; clicks on the wire go to the solid one below.
        */}
        <svg className={`wire-over${leaving ? ' is-leaving' : ''}`} aria-hidden="true">
          <path d={path} className="wire-over-line" />
          <path
            d={path}
            fill="none"
            pathLength={1}
            className={`wire-born-surge${hubIsTarget ? ' is-reverse' : ''}`}
          />
          {live && (
            <path
              d={path}
              fill="none"
              className={`wire-data${hubIsTarget ? ' is-reverse' : ''}`}
            />
          )}
          {light && (
            <path
              key={light.at}
              d={path}
              fill="none"
              pathLength={1}
              className={`wire-pulse${hubIsTarget ? ' is-reverse' : ''}`}
              data-testid="wire-pulse"
            />
          )}
        </svg>
        {travel && <TravellingBubble key={travel.id} travel={travel} path={path} />}
      </EdgeLabelRenderer>
      <circle className={`wire-end${live ? ' is-live' : ''}`} cx={ends.sourceX} cy={ends.sourceY} r={3.5} />
      <circle className={`wire-end${live ? ' is-live' : ''}`} cx={ends.targetX} cy={ends.targetY} r={3.5} />
      {selected && (
        <EdgeLabelRenderer>
          <button
            type="button"
            className="wire-delete nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
            title={L('Xətti sil (Delete)', 'Delete the wire (Delete)')}
            aria-label={L('Xətti sil', 'Delete the wire')}
            onClick={() => board.removeWire(id)}
          >
            <X size={12} strokeWidth={2.6} />
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  )
}
