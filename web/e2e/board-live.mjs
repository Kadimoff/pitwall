// Browser check of the live board (T-208): a real `pitwall serve` in server
// mode, root (k4) and Bəşir in two browsers on a workspace they share.
// - A card root adds shows on Bəşir's page in under a second (the save comes
//   over `/ws/board`, not at the next 2 s ask).
// - While root drags a card, it moves on Bəşir's page before the mouse is let
//   go; let go, it rests where root put it, on both pages.
// - A page whose socket cannot open still gets the change by asking.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/board-live.mjs
//   LIVE_DEBUG=1 node web/e2e/board-live.mjs     # prints what goes over the sockets

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { centre, fail, quickAdd, root, sleep, staleBuild, until } from './harness.mjs'

const port = Number(process.env.ORCH_E2E_PORT ?? 7767)
const url = `http://127.0.0.1:${port}`
const pitwall = join(root, 'target/debug/pitwall')
if (!existsSync(pitwall)) fail(`${pitwall} is missing: cargo build -p pitwall-cli`)
const stale = staleBuild()
if (stale) fail(stale)

const work = mkdtempSync(join(tmpdir(), 'orch-e2e-board-live-'))
const rootToken = randomBytes(32).toString('hex')
const step = (what) => console.log(`  ✓ ${what}`)

let log = ''
const serverHome = join(work, "home")
mkdirSync(serverHome)
const server = spawn(pitwall, ['serve', '--public-url', url, '--data', join(work, 'data'), '--listen', `127.0.0.1:${port}`], {
  cwd: root,
  env: { ...process.env, PITWALL_ROOT: 'k4', PITWALL_ROOT_TOKEN: rootToken, HOME: serverHome, RUST_LOG: 'info' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
server.stdout.on('data', (b) => (log += b))
server.stderr.on('data', (b) => (log += b))

async function call(token, method, path, body, headers = {}) {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  if (response.status >= 300) fail(`${method} ${path}: ${response.status} ${text}`)
  return { body: text ? JSON.parse(text) : null, etag: response.headers.get('etag') }
}

/** Where a card is on the board: React Flow's translate, the same on every page whatever its camera. */
const placeOf = (page, id) =>
  page.locator(`.react-flow__node[data-id="${id}"]`).evaluate((el) => {
    const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(el.style.transform)
    return m ? { x: Number(m[1]), y: Number(m[2]) } : null
  })

async function signIn(browser, token, name) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  if (process.env.LIVE_DEBUG) {
    page.on('websocket', (ws) => {
      if (!ws.url().includes('/ws/board')) return
      console.log(`    [${name}] socket ${ws.url()}`)
      ws.on('framereceived', (f) => console.log(`    ${Date.now() % 100000} [${name}] <- ${String(f.payload).slice(0, 60)}`))
      ws.on('framesent', (f) => console.log(`    ${Date.now() % 100000} [${name}] -> ${String(f.payload).slice(0, 60)}`))
      ws.on('close', () => console.log(`    [${name}] socket closed`))
    })
  }
  await page.goto(url)
  await page.getByTestId('login-screen').waitFor()
  await page.getByTestId('login-token').fill(token)
  await page.getByTestId('login-submit').click()
  await until(`the board opens for ${name}`, async () => (await page.getByTestId('login-screen').count()) === 0, 20000)
  await home(page)
  await page.getByTestId('tab').filter({ hasText: 'Ortaq' }).click()
  await page.locator('.react-flow__node[data-id="card"]').waitFor()
  return page
}

/** A member with no project open first sees the projects screen: back to the board. */
async function home(page) {
  await sleep(400)
  const screen = page.getByTestId('home')
  if (!(await screen.isVisible().catch(() => false))) return
  const back = page.getByTestId('home-back')
  if (await back.count()) await back.click()
  else await page.keyboard.press('Escape')
  await until('back on the board', async () => !(await screen.isVisible().catch(() => false)), 5000)
}

console.log('board-live:')
const browser = await chromium.launch()
try {
  await until('the server answers', async () => (await fetch(`${url}/api/me`, { headers: { authorization: `Bearer ${rootToken}` } }).catch(() => ({ status: 0 }))).status === 200, 30000)
  const besir = (await call(rootToken, 'POST', '/api/members', { name: 'besir', display: 'Bəşir' })).body.token
  await call(besir, 'GET', '/api/board')

  // Root shares his workspace with Bəşir, as «Ortaq», with one card on it.
  const { body: board, etag } = await call(rootToken, 'GET', '/api/board')
  const shared = board.orch.tabs.find((t) => t.id === 'ws-k4') ?? fail('root has no workspace')
  Object.assign(shared, { name: 'Ortaq', members: ['k4', 'besir'] })
  board.orch.active = 'ws-k4'
  board.nodes.push({ id: 'card', type: 'text', text: 'Kart', x: 560, y: 220, width: 220, height: 140, orch: { kind: 'note', variant: 'rect', tab: 'ws-k4' } })
  await call(rootToken, 'PUT', '/api/board', board, { 'if-match': etag })

  const k4 = await signIn(browser, rootToken, 'root')
  const b = await signIn(browser, besir, 'Bəşir')
  // Both pages have their socket open (a save after this reaches them).
  await sleep(500)
  step('root and Bəşir open the shared workspace in two browsers')

  // A card root adds is on Bəşir's page in under a second.
  const notes = (page) => page.locator('[data-testid="note"]').count()
  const before = await notes(b)
  const had = await notes(k4)
  await quickAdd(k4, 'sticky')
  await until('the new card on root’s page', async () => (await notes(k4)) > had, 5000)
  const added = Date.now()
  await until('the new card on Bəşir’s page', async () => (await notes(b)) > before, 5000)
  const took = Date.now() - added
  if (took > 1000) fail(`the card took ${took} ms to reach Bəşir; asking every 2 s would, the socket should not`)
  step(`a card root adds shows on Bəşir's page ${took} ms after it shows on root's`)
  await k4.keyboard.press('Escape')
  await k4.mouse.click(1000, 700)

  // Root drags the card slowly and holds it: it moves on Bəşir's page meanwhile.
  await k4.getByRole('button', { name: /Show everything|Hamısını göstər/ }).last().click()
  await sleep(500)
  const start = await placeOf(b, 'card')
  const from = await centre(k4.locator('.react-flow__node[data-id="card"]'))
  await k4.mouse.move(from.x, from.y)
  await k4.mouse.down()
  for (let i = 1; i <= 15; i++) {
    await k4.mouse.move(from.x + i * 16, from.y + i * 6)
    await sleep(30)
  }
  await until(
    'the card moving on Bəşir’s page while root still holds it',
    async () => {
      const now = await placeOf(b, 'card')
      return now && now.x - start.x > 150
    },
    3000,
  )
  step('while root drags the card (mouse still down), it moves on Bəşir’s page')
  await k4.mouse.up()
  const rest = await until('root’s card at rest', async () => {
    const one = await placeOf(k4, 'card')
    await sleep(200)
    const two = await placeOf(k4, 'card')
    return one && two && one.x === two.x && one.y === two.y ? two : null
  })
  await until('the card rests at the same place on Bəşir’s page', async () => {
    const there = await placeOf(b, 'card')
    return there && Math.abs(there.x - rest.x) < 0.5 && Math.abs(there.y - rest.y) < 0.5
  })
  const stored = (await call(rootToken, 'GET', '/api/board')).body.nodes.find((n) => n.id === 'card')
  if (Math.abs(stored.x - rest.x) > 1 || Math.abs(stored.y - rest.y) > 1) fail(`saved at ${stored.x},${stored.y}, shown at ${rest.x},${rest.y}`)
  step('let go, the card rests where root put it, on both pages and in the saved board')

  // A page whose socket cannot open asks instead (every 2 s).
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await context.routeWebSocket(/\/ws\/board/, (ws) => ws.close())
  const page = await context.newPage()
  await page.goto(url)
  await page.getByTestId('login-token').fill(besir)
  await page.getByTestId('login-submit').click()
  await until('the board opens without its socket', async () => (await page.getByTestId('login-screen').count()) === 0, 20000)
  await home(page)
  await page.getByTestId('tab').filter({ hasText: 'Ortaq' }).click()
  const seen = await notes(page)
  await quickAdd(k4, 'sticky')
  await until('the card reaches the page without a socket', async () => (await notes(page)) > seen, 6000)
  step('without its socket a page still gets the change, by asking')
  console.log('  ok')
} catch (err) {
  console.error(`  FAILED: ${err.message}`)
  console.error(`--- server (last lines)\n${log.split('\n').slice(-25).join('\n')}`)
  process.exitCode = 1
} finally {
  await browser.close()
  server.kill('SIGINT')
  await new Promise((resolve) => server.once('exit', resolve))
  if (!process.exitCode) rmSync(work, { recursive: true, force: true })
  else console.error(`  left for a look: ${work}`)
}
