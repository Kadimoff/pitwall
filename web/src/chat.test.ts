// @ts-nocheck: run by Node itself, outside the page's build.
//   node --test web/src/chat.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addToChat, BUBBLE_MS, bubbleOf, CHAT_MAX, chatOf, LEG_MS, legsBetween, openChats, sendBubble, showBubble, tailLines } from './chat.ts'

test('a card keeps its last 50 lines, apart from the others', () => {
  openChats('keep')
  for (let n = 1; n <= CHAT_MAX + 5; n++) addToChat('a', { kind: 'say', text: `addım ${n}`, at: n })
  addToChat('b', { kind: 'in', who: 'Main', text: 'salam' })
  assert.equal(chatOf('a').length, CHAT_MAX)
  assert.equal(chatOf('a')[0].text, 'addım 6')
  assert.equal(new Set(chatOf('a').map((l) => l.id)).size, CHAT_MAX)
  assert.equal(chatOf('b').length, 1)
  openChats('other')
  assert.equal(chatOf('a').length, 0)
})

test('a newer bubble takes the place of the old one and has its own time', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  showBubble('a', 'bir')
  t.mock.timers.tick(BUBBLE_MS - 1000)
  showBubble('a', 'iki\n  sətir')
  t.mock.timers.tick(1000)
  assert.equal(bubbleOf('a')?.text, 'iki sətir')
  t.mock.timers.tick(BUBBLE_MS - 1000)
  assert.equal(bubbleOf('a'), undefined)
})

test('a message goes to the hub, then to the receiver, and ends over it', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const wires = [
    { id: 'w1', source: 'hub', target: 'main' },
    { id: 'w2', source: 'hub', target: 'group' },
  ]
  const legs = legsBetween(['main'], ['back', 'group'], ['hub'], wires)
  assert.deepEqual(legs, [{ wire: 'w1', reverse: true }, { wire: 'w2', reverse: false }])
  assert.deepEqual(legsBetween(['x', 'group'], ['y', 'group'], ['hub'], wires), [])
  assert.deepEqual(legsBetween(['main'], ['z'], ['hub'], wires), [])
  sendBubble(legs, 'back', 'salam', 'Main')
  t.mock.timers.tick(LEG_MS)
  assert.equal(bubbleOf('back'), undefined)
  t.mock.timers.tick(LEG_MS)
  assert.deepEqual({ text: bubbleOf('back')?.text, from: bubbleOf('back')?.from }, { text: 'salam', from: 'Main' })
})

test('the last lines that say something, without frames and the empty prompt', () => {
  assert.deepEqual(tailLines(['köhnə', '│ Testlər keçir │', '', 'build bitdi', '────────', '❯ ', '']), ['Testlər keçir', 'build bitdi'])
  assert.deepEqual(tailLines(['', '$ ']), [])
})
