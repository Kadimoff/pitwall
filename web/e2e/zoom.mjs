// Browser check for zooming the board (T-194): a touchpad pinch (ctrl+wheel)
// over a terminal card zooms the board about the pointer instead of the page,
// the empty board zooms by the same step (not twice), a plain wheel still
// scrolls, and three fingers on a touch screen zoom and move the board. A
// server-mode page against a stub.
//
//   npm --prefix web run build && node web/e2e/zoom.mjs

import { createServer } from 'node:http'
import { mkdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { chromium } from 'playwright-core'
import { fail, root, sleep, until } from './harness.mjs'

const dist = join(root, 'web/dist')
const shots = '/tmp/orch-e2e-shots/zoom'
mkdirSync(shots, { recursive: true })
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' }

const me = { name: 'k4', display: 'k4', role: 'root', admin_until: null }
const members = [{ name: 'k4', display: 'k4', role: 'root', admin_until: null, online: true, runners: [{ id: 'k4/desk', host: 'desk', os: 'linux', agents: ['claude'] }] }]
const catalog = [
  { id: 'shell', label: 'Shell', command: 'bash', found: true, yolo: false, resume: false, custom: false },
  { id: 'claude', label: 'Claude Code', command: 'claude', found: true, yolo: true, resume: true, custom: false },
]
const sessions = [{ id: 's-one', agent: 'claude', pid: 1001, status: 'idle', exit_code: null, started_ms: Date.now() - 60_000, quiet_ms: 5000, owner: 'k4', runner: 'k4/desk', host: 'desk', online: true, yolo: false }]
let version = 1
let board = {
  nodes: [{ id: 't-one', type: 'text', text: 'işçi', x: 0, y: 0, width: 720, height: 460, orch: { kind: 'terminal', tab: 'ws', name: 'işçi', agent: 'claude', session: 's-one', owner: 'k4' } }],
  edges: [],
  orch: { version: 1, project: 'Zoom', active: 'ws', paused: [], tabs: [{ id: 'ws', name: 'Zoom', members: ['k4'], viewport: { x: 80, y: 120, zoom: 0.8 } }] },
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const path = url.pathname
  const json = (code, data, headers = {}) => {
    res.writeHead(code, { 'content-type': 'application/json', ...headers })
    res.end(JSON.stringify(data))
  }
  if (path.startsWith('/api/')) {
    if (path === '/api/me') return json(200, { mode: 'server', ...me })
    if (path === '/api/members') return json(200, members)
    if (path === '/api/agents') return json(200, catalog)
    if (path === '/api/board' && req.method === 'GET') {
      if (req.headers['if-none-match'] === `"v${version}"`) {
        res.writeHead(304, { etag: `"v${version}"` })
        return res.end()
      }
      return json(200, board, { etag: `"v${version}"` })
    }
    if (path === '/api/board' && req.method === 'PUT') {
      const chunks = []
      for await (const c of req) chunks.push(c)
      board = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      version += 1
      return json(200, {}, { etag: `"v${version}"` })
    }
    if (path === '/api/sessions' && req.method === 'GET') return json(200, sessions)
    if (path === '/api/projects') return json(200, { current: { path: '/home/k4/app', name: 'app' }, projects: [{ path: '/home/k4/app', name: 'app' }] })
    if (path === '/api/tasks') return json(200, { tasks: [], problems: [], off: true })
    if (path === '/api/docs') return json(200, { notes: [], off: true })
    if (path === '/api/loops') return json(200, { loops: [] })
    if (path === '/api/usage') return json(200, { since_ms: 0, now_ms: Date.now(), agents: [] })
    if (path === '/api/desk') return json(200, { asks: [] })
    return json(404, { error: 'not found' })
  }
  const file = path === '/' ? join(dist, 'index.html') : join(dist, path.slice(1))
  try {
    const content = readFileSync(file)
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' })
    res.end(content)
  } catch {
    res.writeHead(404)
    res.end('not found')
  }
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch({ headless: true, args: ['--disable-gpu', '--disable-dev-shm-usage'] })
const step = (text) => console.log(`  ✓ ${text}`)

/** The board's view, read from React Flow's transform. */
async function view(page) {
  return page.evaluate(() => {
    const m = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.react-flow__viewport')).transform)
    const pane = document.querySelector('.react-flow').getBoundingClientRect()
    return { x: m.e, y: m.f, zoom: m.a, left: pane.left, top: pane.top }
  })
}
/** The board point under a screen point. */
const under = (v, p) => ({ x: (p.x - v.left - v.x) / v.zoom, y: (p.y - v.top - v.y) / v.zoom })
const close = (a, b, eps, what) => {
  if (Math.abs(a - b) > eps) fail(`${what}: ${a} ≠ ${b}`)
}
/** One pinch step of deltaY -10, as React Flow and d3-zoom scale it. */
const STEP = 2 ** (10 * 0.002 * 10)

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: true })
  const page = await context.newPage()
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const card = page.locator('[data-testid="terminal-card"]')
  await until('the card', async () => (await card.count()) === 1)
  await until('the saved view', async () => Math.abs((await view(page)).zoom - 0.8) < 0.001)
  const body = card.locator('.card-body')
  const box = await body.boundingBox()
  const over = { x: box.x + box.width * 0.7, y: box.y + box.height * 0.6 }

  // 1. A pinch over the terminal zooms the board about the pointer, not the page.
  const before = await view(page)
  const prevented = await page.evaluate(({ x, y }) => {
    const target = document.elementFromPoint(x, y)
    return !target.dispatchEvent(new WheelEvent('wheel', { deltaY: 0, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true }))
  }, over)
  if (!prevented) fail('a pinch over a terminal should not reach the browser (page zoom)')
  await page.mouse.move(over.x, over.y)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -10)
  await page.keyboard.up('Control')
  await until('zoomed in', async () => (await view(page)).zoom > before.zoom + 0.01, 3000)
  const after = await view(page)
  close(after.zoom / before.zoom, STEP, 0.01, 'one pinch step over a card')
  const a = under(before, over)
  const b = under(after, over)
  close(a.x, b.x, 0.5, 'the board point under the pointer (x)')
  close(a.y, b.y, 0.5, 'the board point under the pointer (y)')
  const pageZoom = await page.evaluate(() => window.visualViewport?.scale ?? 1)
  if (pageZoom !== 1) fail(`the page zoomed: ${pageZoom}`)
  step(`a pinch over the terminal zooms the board ×${(after.zoom / before.zoom).toFixed(3)} about the pointer; the page does not zoom`)

  // 2. The empty board zooms by the same one step, not twice.
  const empty = { x: 1300, y: 820 }
  const hit = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.react-flow__pane'), empty)
  if (!hit) fail('the test point should be on the empty board')
  await page.mouse.move(empty.x, empty.y)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, 10)
  await page.keyboard.up('Control')
  await until('zoomed out', async () => (await view(page)).zoom < after.zoom - 0.01, 3000)
  await sleep(300)
  const out = await view(page)
  close(after.zoom / out.zoom, STEP, 0.01, 'one pinch step over the empty board')
  step('on the empty board one pinch step zooms by the same step, once')

  // 3. A plain wheel over the terminal does not zoom the board.
  await page.mouse.move(over.x, over.y)
  await page.mouse.wheel(0, 120)
  await sleep(400)
  close((await view(page)).zoom, out.zoom, 1e-6, 'a plain wheel over the terminal')
  step('a plain wheel over the terminal leaves the board’s zoom alone')

  // 4. Three fingers on a touch screen, over the card: spread zooms in, the centre moves the board.
  const cdp = await context.newCDPSession(page)
  const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  const fingers = (r, dx = 0) => [0, 1, 2].map((i) => ({ x: c.x + dx + r * Math.cos((i * 2 * Math.PI) / 3), y: c.y + r * Math.sin((i * 2 * Math.PI) / 3), id: i }))
  const start = await view(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(60) })
  for (let r = 70; r <= 120; r += 10) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(r, (r - 60) / 2) })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await until('three fingers zoomed', async () => (await view(page)).zoom > start.zoom * 1.5, 3000)
  const touched = await view(page)
  close(touched.zoom / start.zoom, 2, 0.05, 'three fingers twice as far apart')
  const s0 = under(start, c)
  const s1 = under(touched, { x: c.x + 30, y: c.y })
  close(s0.x, s1.x, 1, 'the board follows the fingers (x)')
  close(s0.y, s1.y, 1, 'the board follows the fingers (y)')
  step(`three fingers over the card: spread twice as far zooms ×${(touched.zoom / start.zoom).toFixed(2)}, and the board moves with them`)

  // 5. It stays between the limits and the view is kept.
  await page.mouse.move(over.x, over.y)
  await page.keyboard.down('Control')
  for (let i = 0; i < 12; i += 1) await page.mouse.wheel(0, -40)
  await page.keyboard.up('Control')
  await until('at the top', async () => Math.abs((await view(page)).zoom - 2) < 1e-6, 3000)
  await until('the view is saved', async () => Math.abs((board.orch.tabs[0].viewport?.zoom ?? 0) - 2) < 1e-6, 4000)
  await page.screenshot({ path: join(shots, 'zoomed.png') })
  step('zooming in stops at 2× and the board keeps the view')
  console.log('ok')
} finally {
  await browser.close()
  server.close()
}
