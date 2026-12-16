import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Eraser, PenLine } from 'lucide-react'
import { useReactFlow } from '@xyflow/react'
import { GROUP_TINTS } from '../board'
import { inkColor } from '../theme'
import { L } from '../i18n'

export type Pen = { tint: string; stroke: number }

const INKS = ['#ececf0', ...GROUP_TINTS]
const STROKES = [2, 4, 8]

/** The pen as it was last set, kept in the browser. */
export function storedPen(): Pen {
  try {
    const saved = JSON.parse(window.localStorage.getItem('orch.pen') ?? 'null') as Partial<Pen> | null
    return { tint: INKS.includes(saved?.tint ?? '') ? saved!.tint! : INKS[0], stroke: STROKES.includes(saved?.stroke ?? 0) ? saved!.stroke! : 4 }
  } catch {
    return { tint: INKS[0], stroke: 4 }
  }
}

/**
 * While the pen or the eraser is on, this sheet over the board takes the
 * pointer: the pen draws a stroke and hands it over in board coordinates;
 * the eraser removes every stroke it passes over.
 */
export function InkLayer({ tool, pen, onPen, onTool, onStroke, onErase }: {
  tool: 'pen' | 'eraser'
  pen: Pen
  onPen: (pen: Pen) => void
  /** The bar's pen | eraser pair switches between the two. */
  onTool: (tool: 'pen' | 'eraser') => void
  onStroke: (points: { x: number; y: number }[], pen: Pen) => void
  onErase: (nodeId: string) => void
}) {
  const flow = useReactFlow()
  const [live, setLive] = useState<{ x: number; y: number }[] | null>(null)
  const points = useRef<{ x: number; y: number }[]>([])
  const erased = useRef(new Set<string>())
  const sheet = useRef<HTMLDivElement>(null)
  const zoom = flow.getZoom()

  useEffect(() => window.localStorage.setItem('orch.pen', JSON.stringify(pen)), [pen])

  const local = (event: ReactPointerEvent) => {
    const r = sheet.current!.getBoundingClientRect()
    return { x: event.clientX - r.left, y: event.clientY - r.top }
  }
  const eraseAt = (event: ReactPointerEvent) => {
    for (const el of document.elementsFromPoint(event.clientX, event.clientY)) {
      const node = el.closest('.react-flow__node-ink')?.getAttribute('data-id')
      if (el.classList.contains('ink-hit') && node && !erased.current.has(node)) {
        erased.current.add(node)
        onErase(node)
      }
    }
  }

  const down = (event: ReactPointerEvent) => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    if (tool === 'eraser') {
      erased.current = new Set()
      eraseAt(event)
      return
    }
    points.current = [{ x: event.clientX, y: event.clientY }]
    setLive([local(event)])
  }
  const move = (event: ReactPointerEvent) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    if (tool === 'eraser') {
      eraseAt(event)
      return
    }
    const last = points.current[points.current.length - 1]
    if (Math.hypot(event.clientX - last.x, event.clientY - last.y) < 2) return
    points.current.push({ x: event.clientX, y: event.clientY })
    setLive((now) => [...(now ?? []), local(event)])
  }
  const up = (event: ReactPointerEvent) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    event.currentTarget.releasePointerCapture(event.pointerId)
    if (tool === 'pen' && points.current.length > 0) {
      onStroke(points.current.map((p) => flow.screenToFlowPosition(p)), pen)
    }
    points.current = []
    setLive(null)
  }

  return (
    <>
      <div
        ref={sheet}
        className={`ink-sheet is-${tool}`}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        data-testid="ink-sheet"
      >
        {live && live.length > 0 && (
          <svg className="ink-live">
            <polyline
              points={live.map((p) => `${p.x},${p.y}`).join(' ')}
              stroke={pen.tint}
              style={{ stroke: inkColor(pen.tint) }}
              strokeWidth={pen.stroke * zoom}
            />
          </svg>
        )}
      </div>
      <div className="pen-tools" data-testid="pen-tools">
        {/* Pen or eraser, side by side. The eraser had only a line of text
            here, the hint above said the same (S-115). */}
        <div className="pen-tool-pair" role="group" aria-label={L('Alət', 'Tool')}>
          {(
            [
              ['pen', PenLine, L('Qələm (P)', 'Pen (P)')],
              ['eraser', Eraser, L('Pozan (E)', 'Eraser (E)')],
            ] as const
          ).map(([id, Icon, name]) => (
            <button
              key={id}
              type="button"
              className={`pen-tool${tool === id ? ' is-on' : ''}`}
              aria-pressed={tool === id}
              aria-label={name}
              title={name}
              onClick={() => onTool(id)}
              data-testid={`pen-tool-${id}`}
            >
              <Icon size={14} />
            </button>
          ))}
        </div>
        {tool === 'pen' && (
          <>
            <span className="note-tools-sep" />
            {INKS.map((tint) => (
              <button
                key={tint}
                type="button"
                className={`note-swatch${pen.tint === tint ? ' is-on' : ''}`}
                style={{ '--swatch': inkColor(tint) } as React.CSSProperties}
                onClick={() => onPen({ ...pen, tint })}
                aria-label={L(`Rəng ${tint}`, `Colour ${tint}`)}
                data-testid={`pen-tint-${tint}`}
              />
            ))}
            <span className="note-tools-sep" />
            {STROKES.map((stroke) => (
              <button
                key={stroke}
                type="button"
                className={`pen-stroke${pen.stroke === stroke ? ' is-on' : ''}`}
                onClick={() => onPen({ ...pen, stroke })}
                aria-label={L(`Qalınlıq ${stroke}`, `Width ${stroke}`)}
                data-testid={`pen-stroke-${stroke}`}
              >
                <span style={{ height: stroke, background: inkColor(pen.tint) }} />
              </button>
            ))}
          </>
        )}
      </div>
    </>
  )
}
