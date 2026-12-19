// @ts-nocheck: run by Node itself, outside the page's build.
//   node --test web/src/fold.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { foldName } from './fold.ts'

test('İ and i are one letter, and case and the ends do not count', () => {
  assert.equal(foldName('İşçi 1'), foldName(' işçi 1 '))
  assert.equal(foldName('İşçi 1'), 'işçi 1')
  assert.equal(foldName('BACKEND'), 'backend')
  assert.notEqual(foldName('ışıq'), foldName('işiq'), 'dotless ı stays its own letter')
})

test('anything that is not a string folds to text', () => {
  assert.equal(foldName(undefined), '')
  assert.equal(foldName(null), '')
  assert.equal(foldName(42), '42')
})
