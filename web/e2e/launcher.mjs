// Browser check for the launcher (D-020, T-164): resting on an agent's logo
// (or a right click) opens every agent with all the choices; «Dərhal aç»
// opens N cards with them and «Lövhəyə qoy» lines them up where the board
// is clicked; the card's agent badge opens every thing a card does with its
// agent. Only root is offered a GitHub terminal (D-022, T-192). A
// server-mode page against a stub, so the bodies the page sends can be
// checked.
//
//   npm --prefix web run build && node web/e2e/launcher.mjs

import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { chromium } from 'playwright-core'
import { fail, root, until } from './harness.mjs'

const dist = join(root, 'web/dist')
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let me = { name: 'besir', display: 'Bəşir', role: 'member', admin_until: null }
const members = [
  { name: 'k4', display: 'k4', role: 'root', admin_until: null, online: true, runners: [{ id: 'k4/gpu', host: 'gpu', os: 'linux', agents: ['claude', 'codex', 'agy'], helper_for: ['besir'] }] },
  { name: 'besir', display: 'Bəşir', role: 'member', admin_until: null, online: true, runners: [{ id: 'besir/laptop', host: 'laptop', os: 'linux', agents: ['claude', 'codex'], helper_for: ['k4'] }] },
  { name: 'omer', display: 'Ömər', role: 'member', admin_until: null, online: true, runners: [{ id: 'omer/pc', host: 'pc', os: 'linux', agents: ['claude'] }] },
]
const catalog = [
  { id: 'shell', label: 'Shell', command: 'bash', found: true, yolo: false, resume: false, custom: false },
  { id: 'claude', label: 'Claude Code', command: 'claude', found: true, yolo: true, resume: true, custom: false },
  { id: 'agy', label: 'Antigravity', command: 'agy', found: true, yolo: true, resume: true, custom: false },
  { id: 'codex', label: 'Codex', command: 'codex', found: true, yolo: true, resume: true, custom: false },
  { id: 'gemini', label: 'Gemini', command: 'gemini', found: false, yolo: true, resume: true, custom: false },
]

const started = []
const closed = []
const sessions = [
  { id: 's-besir', agent: 'claude', pid: 1001, status: 'idle', exit_code: null, started_ms: Date.now() - 60_000, quiet_ms: 5000, owner: 'besir', runner: 'besir/laptop', host: 'laptop', online: true, yolo: false },
  { id: 's-omer', agent: 'claude', pid: 1002, status: 'idle', exit_code: null, started_ms: Date.now() - 60_000, quiet_ms: 5000, owner: 'omer', runner: 'omer/pc', host: 'pc', online: true, yolo: false },
]
let version = 1
let board = {
  nodes: [
    { id: 't-besir', type: 'text', text: 'işçi', x: 80, y: 80, width: 520, height: 320, orch: { kind: 'terminal', tab: 'ws-team', name: 'işçi', agent: 'claude', session: 's-besir', owner: 'besir' } },
    { id: 't-omer', type: 'text', text: 'Ömərin', x: 640, y: 80, width: 520, height: 320, orch: { kind: 'terminal', tab: 'ws-team', name: 'Ömərin', agent: 'claude', session: 's-omer', owner: 'omer' } },
  ],
  edges: [],
  orch: { version: 1, project: 'Team', active: 'ws-team', paused: [], tabs: [{ id: 'ws-team', name: 'Team', members: ['besir', 'omer', 'k4'] }] },
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const path = url.pathname
  const body = async () => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  }
  const json = (code, data, headers = {}) => {
    res.writeHead(code, { 'content-type': 'application/json', ...headers })
    res.end(JSON.stringify(data))
  }
  const none = () => {
    res.writeHead(204)
    res.end()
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
      board = await body()
      version += 1
      return json(200, {}, { etag: `"v${version}"` })
    }
    if (path === '/api/sessions' && req.method === 'GET') return json(200, sessions)
    if (path === '/api/sessions' && req.method === 'POST') {
      const asked = await body()
      started.push(asked)
      const runner = asked.runner ?? 'besir/laptop'
      const info = {
        id: `s-new-${started.length}`,
        agent: asked.agent,
        pid: 2000 + started.length,
        status: 'idle',
        exit_code: null,
        started_ms: Date.now(),
        quiet_ms: 0,
        owner: me.name,
        runner,
        host: runner.split('/')[1],
        online: true,
        yolo: !!asked.yolo,
        resumed: !!asked.resume,
        ...(asked.github ? { github: true } : {}),
      }
      sessions.push(info)
      return json(201, info)
    }
    if (path.startsWith('/api/sessions/') && req.method === 'DELETE') {
      closed.push(path.split('/')[3])
      return none()
    }
    if (path === '/api/projects') return json(200, { current: { path: '/home/besir/app', name: 'app' }, projects: [{ path: '/home/besir/app', name: 'app' }, { path: '/home/besir/ml', name: 'ml' }] })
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

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const cards = page.locator('[data-testid="terminal-card"]')
  await until('two cards', async () => (await cards.count()) === 2)
  await until('members known', async () => (await page.evaluate(() => document.querySelectorAll('[data-testid="card-owner"]').length)) > 0)
  const launcher = page.getByTestId('launcher')

  // 1. Resting on a logo opens the launcher beside it; leaving closes it.
  await page.getByTestId('spawn-claude').hover()
  await launcher.waitFor({ timeout: 3000 })
  if ((await launcher.getByTestId('launcher-agent-claude').getAttribute('aria-selected')) !== 'true') fail('the hovered agent should be picked')
  for (const id of ['shell', 'claude', 'agy', 'codex', 'gemini']) {
    if ((await launcher.getByTestId(`launcher-agent-${id}`).count()) !== 1) fail(`the launcher should list ${id}`)
  }
  if ((await launcher.getByTestId('launcher-agent-gemini').getAttribute('data-missing')) !== 'true') fail('gemini is on no computer: grey')
  if ((await launcher.getByTestId('launcher-agent-agy').getAttribute('data-missing')) !== 'true') fail('agy is not on the laptop: grey')
  if (!(await launcher.getByTestId('launcher-agent-agy').innerText()).includes('laptop')) fail('a grey agent says why')
  if ((await launcher.getByTestId('launcher-github').count()) !== 1) fail('a member is offered a GitHub terminal of their own (D-025)')
  await page.mouse.move(900, 700)
  await until('closed on leaving', async () => (await launcher.count()) === 0, 3000)
  step('resting on the claude logo opens the launcher with every agent; ones not on the computer are grey with the reason; leaving closes it')

  // 2. A right click opens it at once; every choice reaches POST /api/sessions, N times.
  await page.getByTestId('spawn-codex').click({ button: 'right' })
  await launcher.waitFor({ timeout: 1000 })
  if ((await launcher.getByTestId('launcher-agent-codex').getAttribute('aria-selected')) !== 'true') fail('right click picks that agent')
  await launcher.getByTestId('launcher-computer').selectOption('k4/gpu')
  if ((await launcher.getByTestId('launcher-agent-agy').getAttribute('data-missing')) !== null) fail('agy is on k4’s gpu: it should not be grey there')
  await launcher.getByTestId('launcher-agent-claude').click()
  await launcher.getByTestId('launcher-count-3').click()
  await launcher.getByTestId('launcher-folder').fill('/home/k4/ml')
  await launcher.getByTestId('launcher-name').fill('gpu')
  await launcher.getByTestId('launcher-yolo').check()
  await launcher.getByTestId('launcher-worktree').uncheck()
  await page.mouse.move(900, 700)
  await sleep(600)
  if ((await launcher.count()) !== 1) fail('once used, the launcher stays open until closed')
  if (!(await launcher.getByTestId('launcher-now').innerText()).includes('3')) fail('the button says how many')
  await launcher.getByTestId('launcher-now').click()
  await until('three started', async () => started.length === 3)
  for (const [i, body] of started.entries()) {
    const want = { agent: 'claude', runner: 'k4/gpu', cwd: '/home/k4/ml', name: `gpu ${i + 1}`, yolo: true, worktree: false }
    for (const [key, value] of Object.entries(want)) {
      if (body[key] !== value) fail(`card ${i + 1}: ${key} = ${JSON.stringify(body[key])}, expected ${JSON.stringify(value)} (${JSON.stringify(body)})`)
    }
  }
  await until('three new cards', async () => (await cards.count()) === 5)
  for (const n of ['gpu 1', 'gpu 2', 'gpu 3']) {
    if ((await cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${n}$`) }) }).count()) !== 1) fail(`no card named ${n}`)
  }
  step('a right click opens it; claude ×3 on k4’s gpu, in /home/k4/ml, named gpu, yolo, no worktree: three POSTs carry every choice and three cards appear')

  // 3. An agent missing on the chosen computer cannot be opened.
  await page.getByTestId('spawn-agy').click({ button: 'right' })
  await launcher.waitFor({ timeout: 1000 })
  await launcher.getByTestId('launcher-reason').waitFor()
  if (!(await launcher.getByTestId('launcher-now').isDisabled()) || !(await launcher.getByTestId('launcher-place').isDisabled())) fail('a missing agent should not open')
  step('agy, not on the laptop: the launcher says so and does not open it')

  // 4. «Lövhəyə qoy»: a click on the board lines up N cards from there.
  await launcher.getByTestId('launcher-agent-shell').click()
  await launcher.getByTestId('launcher-count-2').click()
  await launcher.getByTestId('launcher-place').click()
  if ((await launcher.count()) !== 0) fail('the launcher closes once placing starts')
  // An empty spot at the top right, then another above the cards.
  await page.locator('.react-flow__pane').click({ position: { x: 1080, y: 110 } })
  await until('two shells', async () => started.length === 5)
  if (started.slice(3).some((b) => b.agent !== 'shell' || b.runner)) fail(`placed shells: ${JSON.stringify(started.slice(3))}`)
  await until('seven cards', async () => (await cards.count()) === 7)
  const tops = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="terminal-card"]')]
      .filter((el) => el.getAttribute('data-agent') === 'shell')
      .map((el) => Math.round(el.getBoundingClientRect().top)),
  )
  if (tops.length !== 2 || Math.abs(tops[0] - tops[1]) > 2) fail(`the placed cards should stand in a row: ${tops}`)
  await page.locator('.react-flow__pane').click({ position: { x: 640, y: 150 } })
  await sleep(500)
  if (started.length !== 5) fail('after placing, a click on the board places nothing more')
  step('shell ×2 «Lövhəyə qoy»: one click on the board puts two shells side by side, and the next click puts nothing')

  // 5. The card's badge: resting on it opens every action.
  const showAll = () => page.getByRole('button', { name: /Hamısını göstər|Show everything/ }).first().click()
  await showAll()
  await sleep(500)
  const mine = cards.filter({ has: page.locator('.card-name', { hasText: /^işçi$/ }) })
  await mine.getByTestId('agent-switch').hover()
  const pop = mine.getByTestId('agent-pop')
  await pop.waitFor({ timeout: 2000 })
  for (const act of ['agent-act-restart', 'agent-act-yolo', 'agent-act-resume', 'agent-act-duplicate', 'agent-computer-k4/gpu', 'agent-computer-besir/laptop']) {
    if ((await pop.getByTestId(act).count()) !== 1) fail(`the card menu should offer ${act}`)
  }
  if (!(await pop.getByTestId('agent-computer-besir/laptop').isDisabled())) fail('the computer it runs on is marked, not offered')
  if ((await pop.getByTestId('agent-list').locator('[role="menuitem"]').count()) !== 3) fail('another agent: shell, claude, codex are on the laptop')
  if (!(await pop.getByTestId('agent-missing-list').innerText()).includes('Gemini')) fail('agents not on the laptop are listed grey')
  await pop.getByTestId('agent-act-yolo').click()
  await until('restarted in yolo', async () => started.length === 6)
  if (started[5].yolo !== true || started[5].runner !== 'besir/laptop' || started[5].agent !== 'claude') fail(`yolo restart: ${JSON.stringify(started[5])}`)
  if (!closed.includes('s-besir')) fail('the old session should be closed on restart')
  await until('new session on the card', async () => (await mine.getAttribute('data-session')) === 's-new-6')
  step('resting on the card’s badge opens restart, yolo, resume, duplicate, the computers and the agents (missing ones grey); «YOLO ilə» restarts it in yolo on its computer')

  await mine.getByTestId('agent-switch').click()
  await pop.getByTestId('agent-computer-k4/gpu').click()
  await until('moved to the gpu', async () => started.length === 7)
  if (started[6].runner !== 'k4/gpu') fail(`restart on another computer: ${JSON.stringify(started[6])}`)
  await mine.getByTestId('agent-switch').click()
  await pop.getByTestId('agent-act-resume').click()
  await until('resumed', async () => started.length === 8)
  if (started[7].resume !== true || started[7].runner !== 'k4/gpu') fail(`resume stays on its computer: ${JSON.stringify(started[7])}`)
  await mine.getByTestId('agent-switch').click()
  await pop.getByTestId('agent-act-duplicate').click()
  await until('duplicated', async () => started.length === 9)
  step('the card moves to k4’s gpu, continues its conversation there, and duplicates')

  // 6. Someone else's card: the badge only says whose it is.
  await showAll()
  await sleep(500)
  const theirs = cards.filter({ has: page.locator('.card-name', { hasText: /^Ömərin$/ }) })
  // At this zoom another card's loop anchor lies over the badge: the click goes to the badge itself.
  await theirs.getByTestId('agent-switch').dispatchEvent('click')
  await theirs.getByTestId('agent-pop-readonly').waitFor()
  if ((await theirs.getByTestId('agent-act-restart').count()) !== 0) fail('another member’s card offers no actions')
  step('on Ömər’s card the badge says it is his and offers nothing')

  // 7. Root (D-022): a GitHub terminal opens on root's own computer, without a worktree, marked, and restarts as one.
  me = { name: 'k4', display: 'k4', role: 'root', admin_until: null }
  await page.reload()
  await until('cards again', async () => (await cards.count()) >= 2)
  await page.getByTestId('spawn-claude').click({ button: 'right' })
  await launcher.waitFor({ timeout: 2000 })
  await launcher.getByTestId('launcher-computer').selectOption('besir/laptop')
  await launcher.getByTestId('launcher-github').check()
  if ((await launcher.getByTestId('launcher-computer').inputValue()) !== '') fail('GitHub leaves the helper computer: root’s GitHub sign-in is not there')
  const offered = await launcher.getByTestId('launcher-computer').locator('option').allInnerTexts()
  if (offered.some((o) => o.includes('laptop'))) fail(`a GitHub terminal offers only root’s own computers: ${offered}`)
  if (!(await launcher.getByTestId('launcher-worktree').isDisabled())) fail('a GitHub terminal works in the checkout, not a worktree')
  await launcher.getByTestId('launcher-name').fill('deploy')
  const before = started.length
  await launcher.getByTestId('launcher-now').click()
  await until('GitHub card started', async () => started.length === before + 1)
  const asked = started[before]
  if (asked.github !== true || asked.worktree !== false || asked.runner || asked.agent !== 'claude') fail(`GitHub start: ${JSON.stringify(asked)}`)
  await showAll()
  await sleep(500)
  const deploy = cards.filter({ has: page.locator('.card-name', { hasText: /^deploy$/ }) })
  await deploy.getByTestId('card-github').waitFor({ timeout: 3000 })
  await until('saved as a GitHub card', async () => board.nodes.some((n) => n.orch?.name === 'deploy' && n.orch.github === true))
  await deploy.getByTestId('card-grants').click()
  await deploy.getByTestId('grants-warn-github').waitFor({ timeout: 2000 })
  await deploy.getByTestId('card-grants').click()
  if ((await cards.filter({ has: page.locator('.card-name', { hasText: /^gpu 1$/ }) }).getByTestId('card-github').count()) !== 0) fail('other cards are not marked GitHub')
  await deploy.getByTestId('agent-switch').click()
  await deploy.getByTestId('agent-act-restart').click()
  await until('GitHub card restarted', async () => started.length === before + 2)
  if (started[before + 1].github !== true || started[before + 1].worktree !== false) fail(`a GitHub card restarts as one: ${JSON.stringify(started[before + 1])}`)
  await page.screenshot({ path: '/tmp/orch-e2e-shots/launcher/github-card.png' }).catch(() => undefined)
  step('root: GitHub drops the helper computer and the worktree; the card opens with github: true, shows GitHub, warns in the allow menu, and restarts as a GitHub card')
  console.log('ok')
} finally {
  await browser.close()
  server.close()
}
