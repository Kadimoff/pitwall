// Browser check for a card's changes (D-020, T-171): the agent badge offers
// «Dəyişikliklər» on every card on a runner, one's own and one only watched;
// the panel over the card shows the branch, how far it is from main, the
// files not committed and the card's own commits, asks again while open, and
// says what the server answers when the runner cannot tell. A server-mode
// page against a stub.
//
//   npm --prefix web run build && node web/e2e/changes.mjs

import { createServer } from 'node:http'
import { mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { chromium } from 'playwright-core'
import { fail, root, until } from './harness.mjs'

const shots = join(process.env.ORCH_E2E_SHOTS ?? join(tmpdir(), 'orch-e2e-shots'), 'changes')
mkdirSync(shots, { recursive: true })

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

const me = { name: 'besir', display: 'Bəşir', role: 'member', admin_until: null }
const members = [
  { name: 'k4', display: 'k4', role: 'root', admin_until: null, online: true, runners: [{ id: 'k4/gpu', host: 'gpu', os: 'linux', agents: ['claude', 'codex', 'agy'], helper_for: ['besir'] }] },
  { name: 'besir', display: 'Bəşir', role: 'member', admin_until: null, online: true, runners: [{ id: 'besir/laptop', host: 'laptop', os: 'linux', agents: ['claude', 'codex'] }] },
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
        owner: 'besir',
        runner,
        host: runner.split('/')[1],
        online: true,
        yolo: !!asked.yolo,
        resumed: !!asked.resume,
      }
      sessions.push(info)
      return json(201, info)
    }
    const changes = /^\/api\/sessions\/([^/]+)\/changes$/.exec(path)
    if (changes) {
      asked.push(changes[1])
      if (changes[1] === 's-omer') return json(409, { error: 'omer/pc köhnədir və dəyişiklikləri göstərə bilmir: pitwall-runner-i yenilə' })
      return json(200, answers[Math.min(asked.filter((s) => s === 's-besir').length, answers.length) - 1])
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


const now = Date.now()
const answers = [
  {
    path: '/home/besir/app/.pitwall/worktrees/isci',
    branch: 'pitwall/besir/isci',
    head: 'abc1234',
    base: { name: 'main', ahead: 2, behind: 1 },
    files: [
      { path: 'src/app.rs', status: 'modified', staged: false, added: 12, removed: 3 },
      { path: 'src/new.rs', status: 'added', staged: true, added: 40, removed: 0 },
      { path: 'docs/qeyd.md', status: 'untracked', staged: false, added: null, removed: null },
    ],
    files_truncated: false,
    commits: [
      { hash: 'abc1234', subject: 'Kart: yeni modul', author: 'Bəşir', at_ms: now - 5 * 60_000 },
      { hash: 'def5678', subject: 'Kart: testlər', author: 'Bəşir', at_ms: now - 50 * 60_000 },
    ],
    commits_own: true,
    branch_files: ['src/app.rs', 'src/lib.rs'],
    repo: 'kadimoff/app',
    // Ömər's Frontend card changes src/app.rs too, and src/lib.rs that this card committed (D-021, T-188).
    overlaps: [
      { path: 'src/app.rs', others: [{ card: 'Frontend', owner: 'omer' }] },
      { path: 'src/lib.rs', others: [{ card: 'Frontend', owner: 'omer' }] },
    ],
  },
  {
    path: '/home/besir/app/.pitwall/worktrees/isci',
    branch: 'pitwall/besir/isci',
    head: 'fff0000',
    base: { name: 'main', ahead: 3, behind: 1 },
    files: [],
    files_truncated: false,
    commits: [{ hash: 'fff0000', subject: 'Kart: hamısı commit', author: 'Bəşir', at_ms: now - 10_000 }],
    commits_own: true,
  },
]
const asked = []

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch({ headless: true, args: ['--disable-gpu', '--disable-dev-shm-usage'] })
const step = (text) => console.log(`  ✓ ${text}`)
console.log('changes:')
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const cards = page.locator('[data-testid="terminal-card"]')
  await until('two cards', async () => (await cards.count()) === 2)
  const mine = cards.filter({ has: page.locator('.card-name', { hasText: /^işçi$/ }) })
  const theirs = cards.filter({ has: page.locator('.card-name', { hasText: /^Ömərin$/ }) })

  // 1. One's own card: the badge offers the changes; the panel shows them.
  await mine.getByTestId('agent-switch').click()
  await mine.getByTestId('agent-act-changes').click()
  const panel = mine.getByTestId('changes')
  await panel.waitFor()
  if ((await mine.getByTestId('agent-pop').count()) !== 0) fail('the menu closes once the panel opens')
  await until('the branch', async () => (await panel.getByTestId('changes-branch').innerText()) === 'pitwall/besir/isci')
  const base = await panel.getByTestId('changes-base').innerText()
  if (!/2/.test(base) || !/1/.test(base) || !base.includes('main')) fail(`ahead/behind: ${base}`)
  const files = panel.getByTestId('changes-file')
  if ((await files.count()) !== 3) fail(`three files, not ${await files.count()}`)
  const appRow = panel.locator('[data-testid="changes-file"][data-path="src/app.rs"]')
  if ((await appRow.getAttribute('data-status')) !== 'modified' || !(await appRow.innerText()).includes('+12') || !(await appRow.innerText()).includes('−3')) fail(`src/app.rs: ${await appRow.innerText()}`)
  if (!(await panel.locator('[data-path="src/new.rs"]').innerText()).match(/staged|hazır/)) fail('a staged file says so')
  const commits = panel.getByTestId('changes-commit')
  if ((await commits.count()) !== 2 || !(await commits.first().innerText()).includes('Kart: yeni modul')) fail('the card’s own commits')
  if (!(await panel.innerText()).match(/Commits since main|main-dan sonrakı/)) fail('the commits are said to be since main')
  step('own card: badge → «Changes» shows the branch, 2 ahead / 1 behind main, three files with lines and staged, and its own commits')
  const overlap = panel.getByTestId('changes-overlap')
  await overlap.waitFor()
  if ((await panel.getByTestId('changes-overlap-file').count()) !== 2) fail('both shared files are listed, the committed one too')
  if (!(await overlap.innerText()).includes('Ömər · Frontend')) fail(`the other card and its person: ${await overlap.innerText()}`)
  if (!(await appRow.getByTestId('changes-also').innerText()).includes('Ömər · Frontend')) fail('the file row says who else changes it')
  if ((await panel.locator('[data-path="src/new.rs"]').getByTestId('changes-also').count()) !== 0) fail('a file nobody else changes is not marked')
  await page.screenshot({ path: join(shots, 'overlap.png') })
  step('files another card of the workspace changes are named: «Ömər · Frontend də dəyişir», on the row and above the list (T-188)')

  // 2. It asks again while open; refresh asks at once; Escape closes it.
  await panel.getByTestId('changes-refresh').click()
  await panel.getByTestId('changes-clean').waitFor({ timeout: 3000 })
  if ((await commits.count()) !== 1) fail('the refreshed answer is shown')
  const before = asked.length
  await sleep(5600)
  if (asked.length <= before) fail('an open panel asks again every few seconds')
  await page.keyboard.press('Escape')
  await until('closed', async () => (await panel.count()) === 0, 2000)
  const closedAt = asked.length
  await sleep(5600)
  if (asked.length !== closedAt) fail('a closed panel asks no more')
  step('refresh shows the new state (clean, 1 commit); an open panel asks again every 5 s, a closed one stops')

  // 3. A card one only watches has it too; an old runner's refusal is shown.
  await theirs.getByTestId('agent-switch').dispatchEvent('click')
  await theirs.getByTestId('agent-pop-readonly').waitFor()
  await theirs.getByTestId('agent-act-changes').click()
  const error = theirs.getByTestId('changes-error')
  await error.waitFor()
  if (!(await error.innerText()).includes('pitwall-runner-i yenilə')) fail(`the refusal: ${await error.innerText()}`)
  await theirs.getByTestId('changes-close').click()
  await until('closed', async () => (await theirs.getByTestId('changes').count()) === 0, 2000)
  step('a card one only watches offers it too; the old runner’s 409 is shown in the panel; × closes it')
  console.log('  ok')
} catch (err) {
  console.error(`  FAILED: ${err.message}`)
  process.exitCode = 1
} finally {
  await browser.close()
  server.close()
}
