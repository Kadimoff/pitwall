// @ts-nocheck: run by Node itself, outside the page's build.
//   node --test web/src/thread.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addToThread, collapseRepeats, groupThread, isChatter, isTalk, openThread, threadNow } from './thread.ts'

test('the same report again counts up on the last line', () => {
  openThread('repeats')
  addToThread({ kind: 'command', who: 'Sən', text: 'spawn 2 claude', at: 1000 })
  for (const at of [2000, 3000, 4000, 5000, 6000]) addToThread({ kind: 'report', who: 'Main', text: 'Main finished', tone: 'done', at })
  addToThread({ kind: 'report', who: 'Main', text: 'Main is waiting for you', tone: 'waiting', at: 7000 })
  addToThread({ kind: 'report', who: 'Main', text: 'Main finished', tone: 'done', at: 8000 })
  const list = threadNow()
  assert.equal(list.length, 4, 'a command, five finishes as one, a wait, a finish after it')
  assert.deepEqual({ text: list[1].text, count: list[1].count, first: list[1].first, at: list[1].at }, { text: 'Main finished', count: 5, first: 2000, at: 6000 })
  assert.equal(list[3].count, undefined, 'a finish after something else is a line of its own')
})

test('a command said twice stays twice', () => {
  openThread('commands')
  addToThread({ kind: 'command', who: 'Sən', text: 'git status', at: 1 })
  addToThread({ kind: 'command', who: 'Sən', text: 'git status', at: 2 })
  assert.equal(threadNow().length, 2)
})

test('a thread saved before is shown with its runs joined', () => {
  const saved = [1, 2, 3, 4, 5].map((n) => ({ id: n, at: n * 1000, kind: 'report', who: 'Main', text: 'Main finished', tone: 'done' }))
  saved.push({ id: 6, at: 6000, kind: 'report', who: 'claude 1', text: 'claude 1 finished', tone: 'done' })
  const shown = collapseRepeats(saved)
  assert.equal(shown.length, 2)
  assert.deepEqual({ id: shown[0].id, count: shown[0].count, first: shown[0].first, at: shown[0].at }, { id: 1, count: 5, first: 1000, at: 5000 })
  assert.equal(collapseRepeats([]).length, 0)
})

test('a reply stands between the reports, and the talk is yours and the replies', () => {
  openThread('replies')
  addToThread({ kind: 'command', who: 'Sən', text: 'testləri yoxla', at: 1 })
  addToThread({ kind: 'report', who: 'Test', text: 'Test finished', tone: 'done', at: 2 })
  addToThread({ kind: 'reply', who: 'Main', text: 'Hamısı keçir', suggestions: ['Commit et'], card: 'c1', at: 3 })
  addToThread({ kind: 'reply', who: 'Main', text: 'Hamısı keçir', card: 'c1', at: 4 })
  addToThread({ kind: 'report', who: 'Main', text: 'Main finished', tone: 'done', at: 5 })
  addToThread({ kind: 'command', who: 'Main', text: 'spawn: Backend', at: 6 })
  const list = threadNow()
  assert.equal(list.length, 6, 'a reply said twice stays twice')
  const groups = groupThread(list)
  assert.deepEqual(groups.map((g) => [g.command?.text ?? g.reply?.text, g.reports.length]), [
    ['testləri yoxla', 1],
    ['Hamısı keçir', 0],
    ['Hamısı keçir', 1],
    ['spawn: Backend', 0],
  ])
  assert.deepEqual(list.filter(isTalk).map((e) => e.at), [1, 3, 4])
})

test('one card saying its steps is one line with the last; «Danışıq» is the agents alone', () => {
  openThread('says')
  addToThread({ kind: 'command', who: 'Sən', text: '→ Backend: başla', at: 1 })
  addToThread({ kind: 'say', who: 'Backend', text: 'faylı oxuyuram', card: 'b', at: 2 })
  addToThread({ kind: 'say', who: 'Backend', text: 'testlər keçdi', card: 'b', at: 3 })
  addToThread({ kind: 'say', who: 'Backend', text: 'başqa kart, eyni ad', card: 'c', at: 4 })
  addToThread({ kind: 'report', who: 'Backend', text: 'Backend finished', tone: 'done', at: 5 })
  addToThread({ kind: 'say', who: 'Backend', text: 'yenə mən', card: 'c', at: 6 })
  addToThread({ kind: 'command', who: 'Backend', text: '→ Main: hazırdır', at: 7 })
  addToThread({ kind: 'command', who: 'Main', text: 'spawn: Test', at: 8 })
  addToThread({ kind: 'reply', who: 'Main', text: 'Bitdi', card: 'm', at: 9 })
  const list = threadNow()
  assert.equal(list.length, 8)
  assert.deepEqual({ text: list[1].text, count: list[1].count, first: list[1].first, at: list[1].at }, { text: 'testlər keçdi', count: 2, first: 2, at: 3 })
  assert.equal(groupThread(list)[0].reports.length, 4)
  const chatter = collapseRepeats(list.filter(isChatter))
  assert.deepEqual(chatter.map((e) => [e.text, e.count]), [['testlər keçdi', 2], ['yenə mən', 2], ['→ Main: hazırdır', undefined]])
  assert.deepEqual(list.filter(isTalk).map((e) => e.at), [1, 9])
})
