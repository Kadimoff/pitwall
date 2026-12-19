// Browser check for a workspace's shared project (D-020, T-167): the tab's
// menu sets the repo; «Klonla» has the person's runner clone it under their
// home and keeps the folder as theirs; the tab shows how many have one; new
// agent cards on the tab open in that folder (in their own worktree), but
// not on someone else's computer. A server-mode page against a stub.
//
//   npm --prefix web run build && node web/e2e/project.mjs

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

const me = { name: 'besir', display: 'Bəşir', role: 'member', admin_until: null }
const members = [
  { name: 'k4', display: 'k4', role: 'root', admin_until: null, online: true, runners: [{ id: 'k4/gpu', host: 'gpu', os: 'linux', agents: ['claude', 'codex', 'agy'], helper_for: ['besir'] }] },
  { name: 'besir', display: 'Bəşir', role: 'member', admin_until: null, online: true, runners: [{ id: 'besir/laptop', host: 'laptop', os: 'linux', home: '/home/besir', agents: ['claude', 'codex'], features: ['clone'] }] },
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
const clones = []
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
    if (path === '/api/clone' && req.method === 'POST') {
      const asked = await body()
      clones.push(asked)
      if (!asked.path.startsWith('/home/besir/')) return json(400, { error: `${asked.path}: clones go under the home folder /home/besir` })
      return json(200, { path: asked.path, cloned: clones.length === 2 })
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
const teamTab = () => board.orch.tabs.find((t) => t.id === 'ws-team')

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  const cards = page.locator('[data-testid="terminal-card"]')
  await until('two cards', async () => (await cards.count()) === 2)
  await until('members known', async () => (await page.locator('[data-testid="card-owner"]').count()) > 0)

  // 1. The tab's menu sets the workspace's repo.
  if ((await page.getByTestId('tab-project').count()) !== 0) fail('no project yet: no chip')
  await page.getByTestId('tab').first().dispatchEvent('contextmenu', { button: 2 })
  await page.getByTestId('tab-project-open').click()
  const panel = page.getByTestId('project-panel')
  await panel.waitFor()
  await panel.getByTestId('project-repo').fill('git@github.com:team/app.git')
  await panel.getByTestId('project-branch').fill('main')
  if (!(await panel.getByTestId('project-clone').isDisabled())) fail('cloning waits for the repo to be saved')
  await panel.getByTestId('project-save').click()
  await until('project saved', async () => teamTab()?.project?.repo === 'git@github.com:team/app.git' && teamTab()?.project?.branch === 'main')
  step('the tab’s menu opens the project; the repo and branch are saved on the workspace')

  // 2. «Klonla»: the runner clones under home, and the folder becomes the person's.
  await until('folder suggested', async () => (await panel.getByTestId('project-folder').inputValue()) === '/home/besir/app')
  await panel.getByTestId('project-folder').fill('/tmp/app')
  await panel.getByTestId('project-clone').click()
  await until('refused', async () => (await panel.getByTestId('project-note').innerText()).includes('under the home folder'))
  if (teamTab()?.folders?.besir) fail('a refused clone keeps no folder')
  await panel.getByTestId('project-folder').fill('/home/besir/app')
  await panel.getByTestId('project-clone').click()
  await until('cloned', async () => (await panel.getByTestId('project-note').innerText()).includes('/home/besir/app'))
  const asked = clones[1]
  if (asked.repo !== 'git@github.com:team/app.git' || asked.branch !== 'main' || asked.path !== '/home/besir/app') fail(`clone asked: ${JSON.stringify(asked)}`)
  await until('folder kept', async () => teamTab()?.folders?.besir === '/home/besir/app')
  if (!(await panel.locator('[data-testid="project-person"][data-name="besir"]').innerText()).includes('/home/besir/app')) fail('the list shows the folder')
  if (!(await panel.locator('[data-testid="project-person"][data-name="omer"]').innerText()).match(/no folder|seçilməyib/)) fail('Ömər has none yet')
  await panel.getByTestId('project-close').click()
  await until('chip', async () => (await page.getByTestId('tab-project').count()) === 1)
  const chip = (await page.getByTestId('tab-project').innerText()).replace(/\s+/g, ' ')
  if (!chip.includes('app') || !chip.includes('1/3')) fail(`the tab says the repo and who is ready: «${chip}»`)
  step('«Klonla» outside home is refused; under home the runner clones it, the folder is Bəşir’s, the tab says «app 1/3»')

  // 3. New cards on the tab open in that folder, each in its own worktree.
  await page.getByTestId('spawn-claude').click({ button: 'right' })
  await page.getByTestId('launcher-now').click()
  await until('started', async () => started.length === 1)
  if (started[0].cwd !== '/home/besir/app' || started[0].worktree !== true) fail(`a new card: ${JSON.stringify(started[0])}`)
  // On someone else's computer the folder is not there: no cwd.
  await page.getByTestId('spawn-claude').click({ button: 'right' })
  await page.getByTestId('launcher-computer').selectOption('k4/gpu')
  await page.getByTestId('launcher-now').click()
  await until('started on the helper', async () => started.length === 2)
  if (started[1].cwd || started[1].runner !== 'k4/gpu') fail(`on a helper: ${JSON.stringify(started[1])}`)
  // A folder typed in the launcher wins.
  await page.getByTestId('spawn-shell').click({ button: 'right' })
  await page.getByTestId('launcher-folder').fill('/home/besir/other')
  await page.getByTestId('launcher-now').click()
  await until('started elsewhere', async () => started.length === 3)
  if (started[2].cwd !== '/home/besir/other') fail(`an own folder: ${JSON.stringify(started[2])}`)
  step('a new claude card opens in /home/besir/app in its own worktree; on k4’s gpu without it; a folder typed in the launcher wins')

  // 4. Forget the folder and remove the project.
  await page.getByTestId('tab-project').click()
  await panel.getByTestId('project-folder-forget').click()
  await until('forgotten', async () => !teamTab()?.folders?.besir)
  await panel.getByTestId('project-clear').click()
  await until('removed', async () => teamTab()?.project === null || teamTab()?.project === undefined)
  await panel.getByTestId('project-close').click()
  await until('no chip', async () => (await page.getByTestId('tab-project').count()) === 0)
  step('«Unut» forgets the folder, «Layihəni sil» clears the project, and the chip goes')
  console.log('ok')
} finally {
  await browser.close()
  server.close()
}
