// Zooming the board from anywhere on it (T-194). A touchpad pinch reaches
// the page as a wheel event with ctrlKey set (KDE passes a three-finger
// pinch on the same way); React Flow zooms on it only over the empty board,
// and over a terminal card (`nowheel`) the browser zoomed the whole page.
// Here every ctrl+wheel on the board zooms the board about the pointer, and
// three fingers on a touch screen zoom and move it, over cards too.

import { useEffect, type RefObject } from 'react'

export type Point = { x: number; y: number }
export type View = { x: number; y: number; zoom: number }
export type Limits = { min: number; max: number }

export const clamp = (value: number, { min, max }: Limits) => Math.min(max, Math.max(min, value))

/** How much one wheel event scales the board: d3-zoom's step, as React Flow's own pinch. */
export function wheelScale(deltaY: number, deltaMode: number): number {
  const unit = deltaMode === 1 ? 0.05 : deltaMode ? 1 : 0.002
  return 2 ** (-deltaY * unit * 10)
}

/** `view` zoomed to `zoom` about `at` (on the pane): the board point under `at` stays there. */
export function zoomAbout(view: View, at: Point, zoom: number, limits: Limits): View {
  const k = clamp(zoom, limits)
  const fx = (at.x - view.x) / view.zoom
  const fy = (at.y - view.y) / view.zoom
  return { x: at.x - fx * k, y: at.y - fy * k, zoom: k }
}

/** The centre of some fingers, and how far apart they are (mean distance from it). */
export function spread(points: readonly Point[]): { center: Point; size: number } {
  const n = Math.max(1, points.length)
  const center = { x: points.reduce((s, p) => s + p.x, 0) / n, y: points.reduce((s, p) => s + p.y, 0) / n }
  const size = points.reduce((s, p) => s + Math.hypot(p.x - center.x, p.y - center.y), 0) / n
  return { center, size }
}

/**
 * The view while fingers move: from `start` (when they came down at `from`)
 * scaled by how much they spread, with the board point under their first
 * centre following their centre now.
 */
export function pinchView(start: View, from: { center: Point; size: number }, now: { center: Point; size: number }, limits: Limits): View {
  const k = clamp(from.size > 0 ? start.zoom * (now.size / from.size) : start.zoom, limits)
  const fx = (from.center.x - start.x) / start.zoom
  const fy = (from.center.y - start.y) / start.zoom
  return { x: now.center.x - fx * k, y: now.center.y - fy * k, zoom: k }
}

/** Fingers that zoom and move the board on a touch screen. */
export const PINCH_FINGERS = 3

// zoomFix rewrites a wheel event's clientX over a terminal to its unscaled
// cell; the pointer's real place is read from MouseEvent itself.
const mouse = typeof MouseEvent === 'undefined' ? undefined : MouseEvent.prototype
const clientX = mouse && Object.getOwnPropertyDescriptor(mouse, 'clientX')?.get
const clientY = mouse && Object.getOwnPropertyDescriptor(mouse, 'clientY')?.get
const realPoint = (event: MouseEvent): Point => ({
  x: (clientX?.call(event) as number | undefined) ?? event.clientX,
  y: (clientY?.call(event) as number | undefined) ?? event.clientY,
})

type Flow = { getViewport: () => View; setViewport: (view: View) => unknown }

/**
 * Board zoom from anywhere on `ref`'s React Flow: ctrl+wheel (a touchpad
 * pinch) about the pointer, and three fingers on a touch screen. `onZoom`
 * hears every change, `onSettle` the view once a gesture ends.
 */
export function useBoardGestures(ref: RefObject<HTMLElement | null>, flow: Flow, limits: Limits, onZoom: (view: View) => void, onSettle: (view: View) => void): void {
  useEffect(() => {
    const host = ref.current
    if (!host) return
    const paneOf = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>('.react-flow') : null)
    let settle = 0
    const show = (view: View, settleIn: number) => {
      void flow.setViewport(view)
      onZoom(view)
      window.clearTimeout(settle)
      settle = window.setTimeout(() => onSettle(flow.getViewport()), settleIn)
    }

    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return
      const pane = paneOf(event.target)
      if (!pane || (event.target as Element).closest('.react-flow__panel')) return
      // The board zooms, not the page; and React Flow, which zooms only over the empty board, does not zoom it twice.
      event.preventDefault()
      event.stopPropagation()
      const rect = pane.getBoundingClientRect()
      const pointer = realPoint(event)
      const view = flow.getViewport()
      show(zoomAbout(view, { x: pointer.x - rect.left, y: pointer.y - rect.top }, view.zoom * wheelScale(event.deltaY, event.deltaMode), limits), 200)
    }

    let pinch: { pane: HTMLElement; start: View; from: { center: Point; size: number } } | null = null
    const fingers = (event: TouchEvent, pane: HTMLElement) => {
      const rect = pane.getBoundingClientRect()
      return spread([...event.touches].map((t) => ({ x: t.clientX - rect.left, y: t.clientY - rect.top })))
    }
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length < PINCH_FINGERS) return
      const pane = pinch?.pane ?? paneOf(event.target)
      if (!pane) return
      event.preventDefault()
      event.stopPropagation()
      // Each finger that comes or goes starts again from where the board is.
      pinch = { pane, start: flow.getViewport(), from: fingers(event, pane) }
    }
    const onTouchMove = (event: TouchEvent) => {
      if (!pinch || event.touches.length < PINCH_FINGERS) return
      event.preventDefault()
      event.stopPropagation()
      show(pinchView(pinch.start, pinch.from, fingers(event, pinch.pane), limits), 250)
    }
    const onTouchEnd = (event: TouchEvent) => {
      if (!pinch) return
      event.stopPropagation()
      if (event.touches.length >= PINCH_FINGERS) pinch = { ...pinch, start: flow.getViewport(), from: fingers(event, pinch.pane) }
      else pinch = null
    }

    const active = { capture: true, passive: false } as const
    host.addEventListener('wheel', onWheel, active)
    host.addEventListener('touchstart', onTouchStart, active)
    host.addEventListener('touchmove', onTouchMove, active)
    host.addEventListener('touchend', onTouchEnd, { capture: true })
    host.addEventListener('touchcancel', onTouchEnd, { capture: true })
    return () => {
      window.clearTimeout(settle)
      host.removeEventListener('wheel', onWheel, active)
      host.removeEventListener('touchstart', onTouchStart, active)
      host.removeEventListener('touchmove', onTouchMove, active)
      host.removeEventListener('touchend', onTouchEnd, { capture: true })
      host.removeEventListener('touchcancel', onTouchEnd, { capture: true })
    }
  }, [ref, flow, limits, onZoom, onSettle])
}
