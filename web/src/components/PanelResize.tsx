import { useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'
import { L } from '../i18n'

/** How far one ← or → moves a panel's edge. */
const STEP = 32
/** What a side panel leaves of the screen: the tool rail, the toolbar and a strip of board. */
const LEAVE = 360

/**
 * A side panel whose left edge can be dragged (S-109, S-122): wider to the
 * left, never narrower than `min` (its usual width) nor wider than the screen
 * allows. The width is remembered under `key`; ← → move it, a double click
 * puts the usual width back.
 *
 * `usual`: the width the panel has before it is dragged, for the handle's
 * aria-valuenow. `testId`: the handle's, e.g. «tasks-resize».
 */
export function usePanelWidth<T extends HTMLElement>(key: string, min: number, usual: () => number, testId: string): {
  panelRef: RefObject<T | null>
  style: CSSProperties | undefined
  handle: ReactNode
} {
  const [width, setWidth] = useState<number | null>(() => {
    const saved = Number(window.localStorage.getItem(key))
    return saved >= min ? saved : null
  })
  const panelRef = useRef<T>(null)
  const widest = () => Math.max(min, window.innerWidth - LEAVE)
  const resize = (next: number | null, keep = true) => {
    const fitted = next === null ? null : Math.round(Math.min(widest(), Math.max(min, next)))
    setWidth(fitted)
    if (!keep) return
    if (fitted === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, String(fitted))
  }
  const shown = () => panelRef.current?.getBoundingClientRect().width ?? width ?? min
  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const grip = event.currentTarget
    grip.setPointerCapture(event.pointerId)
    const fromX = event.clientX
    const fromW = shown()
    let last = fromW
    // The panel sits on the right: dragging left makes it wider.
    const move = (e: PointerEvent) => {
      last = fromW + (fromX - e.clientX)
      resize(last, false)
    }
    const up = () => {
      grip.removeEventListener('pointermove', move)
      grip.removeEventListener('pointerup', up)
      grip.removeEventListener('pointercancel', up)
      resize(last)
    }
    grip.addEventListener('pointermove', move)
    grip.addEventListener('pointerup', up)
    grip.addEventListener('pointercancel', up)
  }

  const handle = (
    <div
      className="panel-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={L('Panelin eni', 'Panel width')}
      aria-valuemin={min}
      aria-valuemax={widest()}
      aria-valuenow={Math.round(width ?? usual())}
      tabIndex={0}
      title={L('Sürüklə: eni dəyiş · ← →: 32 px · iki klik: əvvəlki en', 'Drag: change the width · ← →: 32 px · double click: the usual width')}
      onPointerDown={startDrag}
      onDoubleClick={() => resize(null)}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        event.stopPropagation()
        resize(shown() + (event.key === 'ArrowLeft' ? STEP : -STEP))
      }}
      data-testid={testId}
    />
  )
  // A width dragged on a wide screen still fits a narrower one; until then the panel's own CSS rules.
  const style = width === null ? undefined : { width, maxWidth: `calc(100% - ${LEAVE}px)` }
  return { panelRef, style, handle }
}
