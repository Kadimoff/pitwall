// @ts-nocheck: run by Node itself, outside the page's build.
//   node --test web/src/fresh.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bundleIn } from './fresh.ts'

test('the bundle an index.html loads', () => {
  assert.equal(bundleIn('<script type="module" crossorigin src="/assets/index-CHBTOP0r.js"></script>'), 'index-CHBTOP0r.js')
  assert.equal(bundleIn('/assets/index-a_b-9.js'), 'index-a_b-9.js')
  assert.equal(bundleIn('<script src="/src/main.tsx"></script>'), null, 'a dev server has none')
  assert.equal(bundleIn(''), null)
})
