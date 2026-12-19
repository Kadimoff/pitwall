import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react'
import { brainKey, layout, neighbours, type Brain, type BrainNode } from '../brain'
import { L } from '../i18n'

const KIND_NAME: Record<BrainNode['kind'], () => string> = {
  note: () => L('Qeyd', 'Note'),
  task: () => L('Tapşırıq', 'Task'),
  author: () => L('Yazan', 'Writer'),
  missing: () => L('Hələ yazılmayıb', 'Not written yet'),
}

const short = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 1)}…` : text)

/**
 * A workspace's brain as a graph (T-205): notes, the tasks they name, the
 * ones who wrote them, and the lines between. The most linked note is the
 * largest. Hovering a node lights what it meets; a click opens it. The
 * wheel zooms, a drag on the empty field moves it, a double click puts it
 * back. `compact`: fewer names, for a card on the board (T-206).
 */
export function BrainGraph({
  brain,
  onOpen,
  highlight = '',
  compact = false,
}: {
  brain: Brain
  onOpen: (node: BrainNode) => void
  highlight?: string
  compact?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [hover, setHover] = useState<string | null>(null)
  const [view, setView] = useState({ k: 1, x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null)

  useEffect(() => {
    const el = box.current
    if (!el) return
    const seen = new ResizeObserver(([entry]) => {
      // To the nearest 20px: a panel dragged a little wider does not lay it out again.
      const w = Math.round(entry.contentRect.width / 20) * 20
      const h = Math.round(entry.contentRect.height / 20) * 20
      setSize((now) => (now.w === w && now.h === h ? now : { w, h }))
    })
    seen.observe(el)
    return () => seen.disconnect()
  }, [])

  const key = brainKey(brain)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the key says when the brain changes
  const placed = useMemo(() => (size.w && size.h ? layout(brain, size.w, size.h) : []), [key, size.w, size.h])
  const at = useMemo(() => new Map(placed.map((p) => [p.id, p])), [placed])
  const near = useMemo(() => (hover ? neighbours(brain, hover) : null), [brain, hover])
  const wanted = highlight.trim().toLowerCase()
  const labelled = useMemo(() => {
    if (!compact) return null
    return new Set([...placed].filter((p) => p.kind === 'note').sort((a, b) => b.degree - a.degree).slice(0, 6).map((p) => p.id))
  }, [compact, placed])

  const zoom = (event: ReactWheelEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const px = event.clientX - rect.left
    const py = event.clientY - rect.top
    setView((v) => {
      const k = Math.min(4, Math.max(0.4, v.k * (event.deltaY < 0 ? 1.15 : 1 / 1.15)))
      return { k, x: px - ((px - v.x) * k) / v.k, y: py - ((py - v.y) * k) / v.k }
    })
  }
  const down = (event: ReactPointerEvent<SVGSVGElement>) => {
    if ((event.target as Element).closest('[data-testid=brain-node]')) return
    drag.current = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const move = (event: ReactPointerEvent<SVGSVGElement>) => {
    const d = drag.current
    if (d) setView((v) => ({ ...v, x: d.vx + event.clientX - d.x, y: d.vy + event.clientY - d.y }))
  }

  return (
    <div className={`brain${compact ? ' is-compact' : ''}`} ref={box} data-testid="brain">
      {brain.nodes.length === 0 ? (
        <p className="brain-empty" data-testid="brain-empty">
          {L('Beyin hələ boşdur. Agentlər qeyd yazdıqca burada düyünlər və aralarında xətlər görünəcək.', 'The brain is empty. As agents write notes, they show here, with the lines between them.')}
        </p>
      ) : (
        <svg
          className="brain-svg"
          width={size.w}
          height={size.h}
          onWheel={zoom}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={() => (drag.current = null)}
          onDoubleClick={(e) => {
            if (!(e.target as Element).closest('[data-testid=brain-node]')) setView({ k: 1, x: 0, y: 0 })
          }}
          role="img"
          aria-label={L(`Beyin: ${brain.nodes.length} düyün, ${brain.edges.length} xətt`, `Brain: ${brain.nodes.length} nodes, ${brain.edges.length} lines`)}
        >
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            {brain.edges.map((e) => {
              const a = at.get(e.from)
              const b = at.get(e.to)
              if (!a || !b) return null
              const lit = near ? near.has(e.from) && near.has(e.to) && (e.from === hover || e.to === hover) : false
              return (
                <line
                  key={`${e.from}>${e.to}`}
                  className={`brain-edge is-${e.kind}${lit ? ' is-lit' : ''}${near && !lit ? ' is-dim' : ''}`}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  data-testid="brain-edge"
                />
              )
            })}
            {placed.map((p) => {
              const dim = near ? !near.has(p.id) : wanted ? !p.label.toLowerCase().includes(wanted) : false
              const found = !!wanted && p.label.toLowerCase().includes(wanted)
              const named = p.id === hover || (labelled ? labelled.has(p.id) : p.kind !== 'author' || p.degree > 1)
              return (
                <g
                  key={p.id}
                  className={`brain-node is-${p.kind}${dim ? ' is-dim' : ''}${found ? ' is-found' : ''}${p.id === hover ? ' is-hover' : ''}`}
                  transform={`translate(${p.x} ${p.y})`}
                  role="button"
                  tabIndex={0}
                  aria-label={`${KIND_NAME[p.kind]()}: ${p.label}`}
                  onPointerEnter={() => setHover(p.id)}
                  onPointerLeave={() => setHover((h) => (h === p.id ? null : h))}
                  onFocus={() => setHover(p.id)}
                  onBlur={() => setHover((h) => (h === p.id ? null : h))}
                  onClick={() => onOpen(p)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      onOpen(p)
                    }
                  }}
                  data-testid="brain-node"
                  data-kind={p.kind}
                  data-label={p.label}
                  data-degree={p.degree}
                >
                  <title>{`${KIND_NAME[p.kind]()}: ${p.label}${p.kind === 'note' ? ` · ${p.entries} ${L('yazı', p.entries === 1 ? 'entry' : 'entries')} · ${p.degree} ${L('bağlantı', 'links')}` : ''}`}</title>
                  <circle r={p.r} />
                  {named && (
                    <text className="brain-label" y={p.r + 11}>
                      {short(p.label, compact ? 16 : 24)}
                    </text>
                  )}
                </g>
              )
            })}
          </g>
        </svg>
      )}
      {!compact && brain.nodes.length > 0 && (
        <div className="brain-legend" aria-hidden="true">
          {(['note', 'task', 'author', 'missing'] as const).map((kind) => (
            <span key={kind} className={`brain-key is-${kind}`}>
              <i />
              {KIND_NAME[kind]()}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
