// @ts-nocheck: run by Node itself, outside the page's build.
//   node --test web/src/boardGestures.test.ts
import assert from 'node:assert/strict'
import test from 'node:test'
import { pinchView, spread, wheelScale, zoomAbout } from './boardGestures.ts'

const limits = { min: 0.15, max: 2 }
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`)

test('a pinch zooms about the pointer: the board point under it stays under it', () => {
  const view = { x: 100, y: 50, zoom: 0.5 }
  const at = { x: 400, y: 300 }
  const under = { x: (at.x - view.x) / view.zoom, y: (at.y - view.y) / view.zoom }
  const next = zoomAbout(view, at, 1, limits)
  assert.equal(next.zoom, 1)
  near(under.x * next.zoom + next.x, at.x)
  near(under.y * next.zoom + next.y, at.y)
})

test('the zoom stays between the board limits', () => {
  assert.equal(zoomAbout({ x: 0, y: 0, zoom: 1 }, { x: 0, y: 0 }, 9, limits).zoom, 2)
  assert.equal(zoomAbout({ x: 0, y: 0, zoom: 1 }, { x: 0, y: 0 }, 0.01, limits).zoom, 0.15)
})

test('pinching out zooms in, pinching in zooms out, as React Flow does', () => {
  assert.ok(wheelScale(-10, 0) > 1)
  assert.ok(wheelScale(10, 0) < 1)
  near(wheelScale(0, 0), 1)
  near(wheelScale(-10, 0) * wheelScale(10, 0), 1)
})

test('three fingers: spreading zooms, moving together moves the board with them', () => {
  const start = { x: 0, y: 0, zoom: 1 }
  const from = spread([{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 150, y: 200 }])
  near(from.center.x, 150)
  // Twice as far apart, about the same centre: twice the zoom, the centre's board point stays.
  const wide = spread([{ x: 50, y: 66.666666666666667 }, { x: 250, y: 66.666666666666667 }, { x: 150, y: 266.66666666666667 }])
  const zoomed = pinchView(start, from, wide, limits)
  near(zoomed.zoom, 2)
  near(from.center.x * zoomed.zoom + zoomed.x, wide.center.x)
  // The same spread, 40 px to the right: the board moves 40 px.
  const moved = pinchView(start, from, { center: { x: from.center.x + 40, y: from.center.y }, size: from.size }, limits)
  near(moved.zoom, 1)
  near(moved.x, 40)
  near(moved.y, 0)
})
