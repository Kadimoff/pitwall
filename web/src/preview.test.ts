// @ts-nocheck: run by Node itself, outside the page's build.
//   node --test web/src/preview.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addressesIn, devUrls, devUrlsOf, isLoopback, normalUrl, portUrl, publishDevUrls, samePage, shortUrl } from './preview.ts'

const board = 'https://board.nervis.study'

test('what vite and next print gives their address', () => {
  const vite = '  VITE v6.0.1  ready in 312 ms\n\n  ➜  Local:   http://localhost:5173/\n  ➜  Network: http://192.168.1.5:5173/\n  ➜  press h + enter to show help'
  assert.deepEqual(devUrls(vite, board), ['http://localhost:5173/'])
  const next = '   ▲ Next.js 15.1.0\n   - Local:        http://localhost:3000\n   - Network:      http://0.0.0.0:3000\n ✓ Ready in 1.2s'
  assert.deepEqual(devUrls(next, board), ['http://localhost:3000/'], '0.0.0.0 is localhost, and named once')
})

test('the latest first, each once, at most four', () => {
  const text = 'http://localhost:3000 then http://127.0.0.1:8080/app, again http://localhost:3000/.'
  assert.deepEqual(devUrls(text, board), ['http://localhost:3000/', 'http://127.0.0.1:8080/app'])
  const many = [1, 2, 3, 4, 5, 6].map((n) => `http://localhost:300${n}`).join(' ')
  assert.deepEqual(devUrls(many, board), ['http://localhost:3006/', 'http://localhost:3005/', 'http://localhost:3004/', 'http://localhost:3003/'])
})

test('other hosts and the board itself are left out', () => {
  assert.deepEqual(devUrls('see https://github.com/x and http://example.com:3000', board), [])
  assert.deepEqual(devUrls('Pitwall: http://127.0.0.1:7777 · web: http://localhost:5173', 'http://127.0.0.1:7777'), ['http://localhost:5173/'], 'a local board on 7777 is not offered')
  assert.deepEqual(devUrls('no address here', board), [])
})

test('loopback, one spelling, short names', () => {
  assert.ok(isLoopback('http://[::1]:4000'))
  assert.ok(!isLoopback('http://10.0.0.2:4000'))
  assert.ok(!isLoopback('javascript:alert(1)'))
  assert.equal(normalUrl('http://0.0.0.0:8000/docs,'), 'http://localhost:8000/docs')
  assert.equal(normalUrl('ftp://localhost'), null)
  assert.ok(samePage('http://localhost:5173', 'http://localhost:5173/'))
  assert.ok(!samePage('http://localhost:5173', 'http://localhost:5174'))
  assert.equal(shortUrl('http://localhost:5173/'), 'localhost:5173')
  assert.equal(shortUrl('http://localhost:5173/admin'), 'localhost:5173/admin')
  assert.equal(portUrl('http://localhost:5173/'), ':5173')
  assert.equal(portUrl('http://127.0.0.1:8080/admin'), ':8080/admin')
  assert.equal(portUrl('http://localhost/'), 'localhost')
})

test('what a terminal named last is kept for a web card wired to it later', () => {
  assert.deepEqual(devUrlsOf('t-1'), [])
  publishDevUrls('t-1', ['http://localhost:8765/', 'http://localhost:3000/'])
  assert.equal(devUrlsOf('t-1')[0], 'http://localhost:8765/')
  publishDevUrls('t-1', [])
  assert.deepEqual(devUrlsOf('t-1'), [], 'a cleared screen names nothing')
})

test('where an address sits in a line, for clicking it', () => {
  assert.deepEqual(addressesIn('  ➜  Local:   http://localhost:5173/'), [{ url: 'http://localhost:5173/', start: 15, end: 36 }])
  assert.deepEqual(addressesIn('open (http://localhost:3000).'), [{ url: 'http://localhost:3000', start: 7, end: 27 }])
})
