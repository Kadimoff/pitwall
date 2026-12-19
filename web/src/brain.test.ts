// @ts-nocheck
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { brainKey, layout, neighbours, radiusOf } from './brain.ts'

const node = (id, kind = 'note', degree = 1) => ({ id, kind, label: id.split(':')[1], entries: 1, updated_ms: 0, degree })
const brain = {
  nodes: [node('note:A', 'note', 3), node('note:B', 'note', 2), node('note:C', 'note', 1), node('task:T-012', 'task', 2), node('author:claude', 'author', 3), node('note:Far', 'note', 0)],
  edges: [
    { from: 'note:A', to: 'note:B', kind: 'link' },
    { from: 'note:A', to: 'task:T-012', kind: 'task' },
    { from: 'note:B', to: 'task:T-012', kind: 'task' },
    { from: 'note:A', to: 'author:claude', kind: 'author' },
    { from: 'note:B', to: 'author:claude', kind: 'author' },
    { from: 'note:C', to: 'author:claude', kind: 'author' },
  ],
}

test('the same brain is laid out the same way, inside the box', () => {
  const one = layout(brain, 400, 300)
  const two = layout(structuredClone(brain), 400, 300)
  assert.deepEqual(one, two)
  for (const p of one) {
    // Room for names at the sides (64px) and for the key below (48px).
    assert.ok(p.x >= 64 && p.x <= 336 && p.y >= 28 && p.y <= 252, `${p.id} at ${p.x},${p.y}`)
  }
  assert.deepEqual(layout({ nodes: [], edges: [] }, 400, 300), [])
})

test('linked notes sit closer than a note linked to nothing', () => {
  const at = Object.fromEntries(layout(brain, 400, 300).map((p) => [p.id, p]))
  const dist = (a, b) => Math.hypot(at[a].x - at[b].x, at[a].y - at[b].y)
  assert.ok(dist('note:A', 'note:B') < dist('note:A', 'note:Far'), `${dist('note:A', 'note:B')} vs ${dist('note:A', 'note:Far')}`)
})

test('the most linked note is the largest; a note not written is small', () => {
  assert.ok(radiusOf({ kind: 'note', degree: 9 }) > radiusOf({ kind: 'note', degree: 1 }))
  assert.ok(radiusOf({ kind: 'note', degree: 400 }) <= 20)
  assert.ok(radiusOf({ kind: 'missing', degree: 3 }) < radiusOf({ kind: 'note', degree: 0 }))
})

test('a node\'s neighbours, and a key that changes only with the brain', () => {
  assert.deepEqual([...neighbours(brain, 'note:C')].sort(), ['author:claude', 'note:C'])
  assert.equal(brainKey(brain), brainKey(structuredClone(brain)))
  assert.notEqual(brainKey(brain), brainKey({ ...brain, edges: brain.edges.slice(1) }))
})
