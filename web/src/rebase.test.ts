// @ts-nocheck: run by Node itself, outside the page's build.
//   node --test web/src/rebase.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rebase } from './rebase.ts'

const note = (id: string, text = id, more = {}) => ({ id, type: 'text', text, x: 0, y: 0, width: 200, height: 80, orch: { kind: 'note', tab: 't1' }, ...more })
const wire = (id: string, from: string, to: string) => ({ id, fromNode: from, toNode: to, orch: { kind: 'wire' } })
const board = (nodes, edges = [], orch = {}) => ({ nodes, edges, orch: { tabs: [{ id: 't1', name: 'One' }], active: 't1', ...orch } })
const ids = (list) => list.map((item) => item.id)

test('changes to different nodes on the two sides both stay', () => {
  const base = board([note('a'), note('b')])
  const mine = board([note('a', 'mine'), note('b'), note('m')])
  const theirs = board([note('a'), note('b', 'theirs'), note('t')])
  const out = rebase(base, mine, theirs)
  assert.deepEqual(ids(out.nodes), ['a', 'b', 't', 'm'])
  assert.equal(out.nodes[0].text, 'mine')
  assert.equal(out.nodes[1].text, 'theirs')
})

test('a node changed on both sides is as this page has it', () => {
  const out = rebase(board([note('a')]), board([note('a', 'mine')]), board([note('a', 'theirs')]))
  assert.equal(out.nodes[0].text, 'mine')
})

test('a removal on either side holds, unless the other side changed the node', () => {
  const base = board([note('a'), note('b'), note('c')])
  const mine = board([note('b'), note('c', 'mine')])
  const theirs = board([note('a'), note('b')])
  const out = rebase(base, mine, theirs)
  assert.deepEqual(ids(out.nodes), ['b', 'c'], 'a: removed here; c: removed there but changed here')
  assert.equal(out.nodes[1].text, 'mine')
})

test('wires go the same way, and one whose end is gone is dropped', () => {
  const base = board([note('a'), note('b'), note('c')], [wire('w1', 'a', 'b')])
  const mine = board([note('a'), note('b'), note('c')], [wire('w1', 'a', 'b'), wire('w2', 'b', 'c')])
  const theirs = board([note('a'), note('b')], [wire('w1', 'a', 'b'), wire('w3', 'b', 'a')])
  const out = rebase(base, mine, theirs)
  assert.deepEqual(ids(out.nodes), ['a', 'b'])
  assert.deepEqual(ids(out.edges), ['w1', 'w3'], 'w2 went with c')
  const removed = rebase(base, board([note('a'), note('b'), note('c')]), theirs)
  assert.deepEqual(ids(removed.edges), ['w3'], 'this page took w1 away')
})

test('workspaces: a rename here and members there both stay; the camera is this page’s', () => {
  const base = board([], [], { tabs: [{ id: 't1', name: 'One', viewport: { x: 0, y: 0, zoom: 1 } }, { id: 't2', name: 'Two' }] })
  const mine = board([], [], { tabs: [{ id: 't1', name: 'One', viewport: { x: 50, y: 0, zoom: 2 } }, { id: 't2', name: 'Mine' }, { id: 't3', name: 'New' }] })
  const theirs = board([], [], { tabs: [{ id: 't1', name: 'One', members: ['a', 'b'], viewport: { x: 9, y: 9, zoom: 1 } }, { id: 't2', name: 'Two' }] })
  const out = rebase(base, mine, theirs)
  assert.deepEqual(out.orch.tabs, [
    { id: 't1', name: 'One', members: ['a', 'b'], viewport: { x: 50, y: 0, zoom: 2 } },
    { id: 't2', name: 'Mine' },
    { id: 't3', name: 'New' },
  ])
})

test('other fields: this page’s when it changed them, else the server’s', () => {
  const base = board([], [], { active: 't1', paused: [] })
  const mine = board([], [], { active: 't2', paused: [] })
  const theirs = { ...board([], [], { active: 't1', paused: ['s1'], project: 'p' }), extra: 1 }
  const out = rebase(base, mine, theirs)
  assert.equal(out.orch.active, 't2')
  assert.deepEqual(out.orch.paused, ['s1'])
  assert.equal(out.orch.project, 'p')
  assert.equal(out.extra, 1)
})

test('nothing changed here: the server’s board as it is', () => {
  const base = board([note('a')], [], { tabs: [{ id: 't1', name: 'One', viewport: { x: 1, y: 1, zoom: 1 } }] })
  const theirs = board([note('a', 'theirs'), note('t')], [wire('w', 'a', 't')], { tabs: [{ id: 't1', name: 'Renamed', viewport: { x: 1, y: 1, zoom: 1 } }] })
  assert.deepEqual(rebase(base, base, theirs), theirs)
})
