// @ts-nocheck: run by Node itself, outside the page's build.
//   node --test web/src/live.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backoff, boardSocketUrl, expire, GHOST_MS, NO_GHOSTS, parseLive, placeGhosts, settled, withMove } from './live.ts'

test('only the four messages of /ws/board are taken, in their shape', () => {
  assert.deepEqual(parseLive('{"t":"hello","version":"\\"ab\\""}'), { t: 'hello', version: '"ab"' })
  assert.deepEqual(parseLive('{"t":"board","version":"v","board":{"nodes":[]}}'), { t: 'board', version: 'v', board: { nodes: [] } })
  assert.deepEqual(parseLive('{"t":"behind"}'), { t: 'behind' })
  // A place that is not a number is left out of a move, the rest stays.
  assert.deepEqual(parseLive('{"t":"move","by":"k4","tab":"ws-k4","nodes":[{"id":"a","x":1,"y":2},{"id":"b","x":"no","y":0}]}'), {
    t: 'move',
    by: 'k4',
    tab: 'ws-k4',
    nodes: [{ id: 'a', x: 1, y: 2 }],
  })
  assert.equal(parseLive('{"t":"board","version":"v"}'), null)
  assert.equal(parseLive('{"t":"other"}'), null)
  assert.equal(parseLive('not json'), null)
})

test('a move ghosts its cards for a while, but not the ones this page drags itself', () => {
  const ghosts = withMove(NO_GHOSTS, [{ id: 'a', x: 10, y: 20 }, { id: 'mine', x: 0, y: 0 }], 1000, new Set(['mine']))
  assert.deepEqual([...ghosts.keys()], ['a'])
  assert.deepEqual(ghosts.get('a'), { x: 10, y: 20, until: 1000 + GHOST_MS })
  // Nothing new: the same map, so React does not draw again.
  assert.equal(withMove(ghosts, [{ id: 'mine', x: 5, y: 5 }], 1100, new Set(['mine'])), ghosts)
  assert.equal(expire(ghosts, 1000 + GHOST_MS - 1), ghosts)
  assert.equal(expire(ghosts, 1000 + GHOST_MS).size, 0)
})

test('a ghosted card shows at its ghost and glides; the others are untouched', () => {
  const nodes = [
    { id: 'a', position: { x: 0, y: 0 }, style: { width: 100 } },
    { id: 'b', position: { x: 5, y: 5 } },
  ]
  assert.equal(placeGhosts(nodes, NO_GHOSTS), nodes)
  const shown = placeGhosts(nodes, withMove(NO_GHOSTS, [{ id: 'a', x: 40, y: 60 }], 0))
  assert.deepEqual(shown[0].position, { x: 40, y: 60 })
  assert.equal(shown[0].style.width, 100)
  assert.match(shown[0].style.transition, /transform/)
  assert.equal(shown[1], nodes[1])
  assert.equal(placeGhosts(nodes, withMove(NO_GHOSTS, [{ id: 'gone', x: 1, y: 1 }], 0)), nodes)
})

test('the socket is the page server’s, and reconnects wait longer each time up to 10 s', () => {
  assert.equal(boardSocketUrl({ protocol: 'https:', host: 'board.nervis.study' }), 'wss://board.nervis.study/ws/board')
  assert.equal(boardSocketUrl({ protocol: 'http:', host: '127.0.0.1:7777' }), 'ws://127.0.0.1:7777/ws/board')
  assert.deepEqual([0, 1, 2, 3, 10].map(backoff), [500, 1000, 2000, 4000, 10000])
})

test('a save with a dragged card at its ghost ends the ghost; one with the card elsewhere keeps it', () => {
  const ghosts = withMove(NO_GHOSTS, [{ id: 'a', x: 40, y: 60 }, { id: 'b', x: 1, y: 1 }], 0)
  const after = settled(ghosts, [{ id: 'a', position: { x: 40.2, y: 60 } }, { id: 'b', position: { x: 300, y: 1 } }])
  assert.deepEqual([...after.keys()], ['b'])
  assert.equal(settled(ghosts, [{ id: 'b', position: { x: 300, y: 1 } }]), ghosts)
})
