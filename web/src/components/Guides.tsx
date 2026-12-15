import { useSyncExternalStore } from 'react'
import { ViewportPortal } from '@xyflow/react'
import type { Rect } from '../board'

/**
 * Alignment guides while dragging (T-070): where the moving box's edges or
 * centre meet another node's, a thin line runs across both. They only show;
 * nothing is pulled into line.
 */
export type Guide = {
  /** `x`: a vertical line at x = `at`; `y`: a horizontal one at y = `at`. */
  axis: 'x' | 'y'
  at: number
  /** Where the line starts and ends along the other axis. */
  from: number
  to: number
  kind: 'edge' | 'centre'
}

/** How far past the two boxes a line runs, in flow pixels. */
const OVERHANG = 12

/**
 * The guides for `box` against `others`. Edges meet edges (left or right with
 * left or right), centres meet centres; `tol` is in flow pixels.
 */
export function guidesFor(box: Rect, others: readonly Rect[], tol: number): Guide[] {
  const found = new Map<string, Guide>()
  const lines = (r: Rect, axis: 'x' | 'y') =>
    axis === 'x'
      ? { edges: [r.x, r.x + r.w], centre: r.x + r.w / 2, span: [r.y, r.y + r.h] }
      : { edges: [r.y, r.y + r.h], centre: r.y + r.h / 2, span: [r.x, r.x + r.w] }
  const add = (axis: 'x' | 'y', at: number, kind: Guide['kind'], a: number[], b: number[]) => {
    const key = `${axis}:${Math.round(at * 2)}`
    const from = Math.min(a[0], b[0]) - OVERHANG
    const to = Math.max(a[1], b[1]) + OVERHANG
    const had = found.get(key)
    found.set(key, had ? { ...had, from: Math.min(had.from, from), to: Math.max(had.to, to) } : { axis, at, from, to, kind })
  }
  for (const other of others) {
    for (const axis of ['x', 'y'] as const) {
      const mine = lines(box, axis)
      const theirs = lines(other, axis)
      for (const edge of mine.edges) for (const there of theirs.edges) if (Math.abs(edge - there) <= tol) add(axis, there, 'edge', mine.span, theirs.span)
      if (Math.abs(mine.centre - theirs.centre) <= tol) add(axis, theirs.centre, 'centre', mine.span, theirs.span)
    }
  }
  return [...found.values()]
}

/** The smallest box around `rects`. */
export function boxOf(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null
  const x = Math.min(...rects.map((r) => r.x))
  const y = Math.min(...rects.map((r) => r.y))
  const right = Math.max(...rects.map((r) => r.x + r.w))
  const bottom = Math.max(...rects.map((r) => r.y + r.h))
  return { x, y, w: right - x, h: bottom - y }
}

// A small store, so a drag repaints only the guides and not the whole board.
let current: { guides: Guide[]; zoom: number } = { guides: [], zoom: 1 }
const listeners = new Set<() => void>()
const same = (a: Guide[], b: Guide[]) =>
  a.length === b.length && a.every((g, i) => g.axis === b[i].axis && g.at === b[i].at && g.from === b[i].from && g.to === b[i].to)

/** Shows `next` (none: hides them); `zoom` keeps the lines one screen pixel thick. */
export function setGuides(next: Guide[], zoom = current.zoom): void {
  if (zoom === current.zoom && same(current.guides, next)) return
  current = { guides: next, zoom }
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The lines, drawn in flow coordinates; one screen pixel thick at any zoom. */
export function AlignGuides() {
  const { guides, zoom } = useSyncExternalStore(subscribe, () => current)
  if (guides.length === 0) return null
  const thick = 1 / zoom
  return (
    <ViewportPortal>
      {guides.map((g) => (
        <div
          key={`${g.axis}:${g.at}`}
          className={`guide guide-${g.axis} guide-${g.kind}`}
          data-testid="guide"
          data-axis={g.axis}
          data-at={Math.round(g.at)}
          style={
            g.axis === 'x'
              ? { transform: `translate(${g.at - thick / 2}px, ${g.from}px)`, width: thick, height: g.to - g.from }
              : { transform: `translate(${g.from}px, ${g.at - thick / 2}px)`, width: g.to - g.from, height: thick }
          }
        />
      ))}
    </ViewportPortal>
  )
}
