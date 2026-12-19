// @ts-nocheck: run by Node itself, outside the page's build.
//   node --test web/src/versions.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { behindKey, compareVersions, runnerBehind, updatesItself } from './versions.ts'

test('versions compare number by number', () => {
  assert.equal(compareVersions('0.1.10', '0.1.9'), 1)
  assert.equal(compareVersions('0.1.9', '0.1.10'), -1)
  assert.equal(compareVersions('0.1.2', '0.1.2'), 0)
  assert.equal(compareVersions('v0.2.0', '0.1.99'), 1)
  assert.equal(compareVersions('1.0', '1.0.0'), 0)
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0'), -1, 'a pre-release comes first')
  assert.equal(compareVersions('1.0.0', '1.0.0-rc.1'), 1)
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0-rc.2'), -1)
  assert.equal(compareVersions('0.1.2+abc', '0.1.2'), 0, 'build metadata does not count')
})

test('a runner is behind when it is older, says no version, or lacks a feature', () => {
  const full = ['clone', 'changes']
  assert.equal(runnerBehind({ version: '0.1.2', features: full }, '0.1.2'), null)
  assert.equal(runnerBehind({ version: '0.1.3', features: full }, '0.1.2'), null, 'newer is fine')
  assert.equal(runnerBehind({ version: '0.1.9', features: full }, '0.1.10'), 'older')
  assert.equal(runnerBehind({ version: null, features: full }, '0.1.2'), 'no-version')
  assert.equal(runnerBehind({ version: undefined }, '0.1.2'), 'no-version')
  assert.equal(runnerBehind({ version: '0.1.2', features: ['clone'] }, '0.1.2'), 'features')
})

test('the closed banner is remembered for the same runners and versions', () => {
  const a = behindKey([{ id: 'k4/b', version: '0.1.1' }, { id: 'k4/a', version: null }], '0.1.2')
  assert.equal(a, 'k4/a@?,k4/b@0.1.1|0.1.2')
  assert.equal(a, behindKey([{ id: 'k4/a', version: null }, { id: 'k4/b', version: '0.1.1' }], '0.1.2'), 'order does not matter')
  assert.notEqual(a, behindKey([{ id: 'k4/a', version: null }, { id: 'k4/b', version: '0.1.1' }], '0.1.3'), 'a newer server asks again')
})

test('a runner updates itself from 0.1.3', () => {
  assert.equal(updatesItself('0.1.3'), true)
  assert.equal(updatesItself('0.2.0'), true)
  assert.equal(updatesItself('0.1.2'), false)
  assert.equal(updatesItself('0.1.3-rc.1'), false)
  assert.equal(updatesItself(null), false)
})
