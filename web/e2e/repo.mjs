// Browser check for the repo card (D-024, T-198): a workspace's repo on the
// board, each person seeing their own clone. From the project panel and from
// the GitHub panel («Kanvaya qoy»); the card shows the clone's branch, how
// far it is from origin, what is changed, its last commits, root's CI and
// pull requests, and its files, a click pinning one as a code card read from
// that clone. A repo with no folder of one's own offers to clone it; an old
// runner says to update. The main agent is wired to the card: board_status
// tells it the repo and its folder, and spawn_agent starts a worker there.
// The board keeps the card and the code card's repo.
//
// T-199: the card reads git and files on the computer the person picked
// and says which; it reads again only on screen, less often while nothing
// changes; «Yenilə» skips the server's kept state; with several repos wired
// spawn_agent needs one named; tidying the board leaves repo cards where
// they are.
//
//   npm --prefix web run build && node web/e2e/repo.mjs

import { createServer } from 'node:http'
import { mkdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { chromium } from 'playwright-core'
import { centre, drag, fail, root, sleep, until } from './harness.mjs'

const dist = join(root, 'web/dist')
const shots = '/tmp/orch-e2e-shots/repo'
mkdirSync(shots, { recursive: true })
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' }

const me = { name: 'k4', display: 'k4', role: 'root', admin_until: null }
const members = [{ name: 'k4', display: 'k4', role: 'root', admin_until: null, online: true, runners: [{ id: 'k4/desk', host: 'desk', os: 'linux', home: '/home/k4', agents: ['claude'], features: ['clone', 'changes', 'repo', 'github'] }] }]
const catalog = [
  { id: 'shell', label: 'Shell', command: 'bash', found: true, yolo: false, resume: false, custom: false },
  { id: 'claude', label: 'Claude Code', command: 'claude', found: true, yolo: true, resume: true, custom: false },
]
const sessions = [{ id: 's-main', agent: 'claude', pid: 1001, status: 'idle', exit_code: null, started_ms: Date.now() - 60_000, quiet_ms: 5000, owner: 'k4', runner: 'k4/desk', host: 'desk', online: true, yolo: true }]
let version = 1
let board = {
  nodes: [{ id: 't-main', type: 'text', text: 'Main', x: 0, y: 0, width: 640, height: 420, orch: { kind: 'terminal', tab: 'ws', name: 'Main', agent: 'claude', session: 's-main', owner: 'k4', main: true } }],
  edges: [],
  orch: {
    version: 1,
    project: 'Nervis',
    active: 'ws',
    paused: [],
    tabs: [
      {
        id: 'ws',
        name: 'Nervis',
        members: ['k4'],
        project: { repo: 'git@github.com:Kadimoff/nervis.git', branch: 'main' },
        folders: { k4: '/home/k4/nervis' },
        repos: [{ name: 'nervis-api', repo: 'git@github.com:Kadimoff/nervis-api.git', folders: { k4: '/home/k4/nervis-api' } }],
      },
    ],
  },
}

const iso = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString()
const ago = (minutes) => Date.now() - minutes * 60_000
const status = {
  path: '/home/k4/nervis',
  branch: 'main',
  head: 'abc1234',
  base: { name: 'origin/main', ahead: 1, behind: 2 },
  files: [{ path: 'src/main.ts', status: 'modified', staged: false, added: 3, removed: 1 }],
  files_truncated: false,
  commits: [{ hash: 'abc1234', subject: 'Login form', author: 'k4', at_ms: ago(5) }],
  commits_own: true,
  repo: 'kadimoff/nervis',
  runner: 'k4/desk',
  recent: [
    { hash: 'abc1234', subject: 'Login form', author: 'k4', at_ms: ago(5) },
    { hash: 'def5678', subject: 'Header', author: 'omer', at_ms: ago(60) },
  ],
}
const listings = {
  '|': [{ name: 'src', dir: true }, { name: '.env', dir: false, size: 10, secret: true }, { name: 'README.md', dir: false, size: 20 }],
  '|src': [{ name: 'main.ts', dir: false, size: 40 }],
  'nervis-api|': [{ name: 'Cargo.toml', dir: false, size: 5 }],
}
const gh = {
  repo: { full_name: 'Kadimoff/nervis', private: true, archived: false, fork: false, description: null, default_branch: 'main', pushed_at: iso(5), html_url: 'https://github.com/Kadimoff/nervis' },
  commits: [],
  pulls: [{ number: 7, title: 'Login page', author: 'omer', branch: 'pitwall/omer/login', draft: false, updated_at: iso(10), html_url: 'https://github.com/Kadimoff/nervis/pull/7' }],
  runs: [{ name: 'Deploy', status: 'completed', conclusion: 'failure', branch: 'main', event: 'push', created_at: iso(2), html_url: 'https://github.com/Kadimoff/nervis/actions/runs/2' }],
  missing: [],
}
const statusAsked = []
// Clones asked for; the first is refused, as git would.
const cloned = []
const statusQueries = []
const fsAsked = []
const started = []
const desk = []
const answers = new Map()

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const path = url.pathname
  const q = (name) => url.searchParams.get(name)
  const json = (code, data, headers = {}) => {
    res.writeHead(code, { 'content-type': 'application/json', ...headers })
    res.end(JSON.stringify(data))
  }
  // The server refuses with plain text (`reject` in lib.rs), as the page shows it.
  const refuse = (code, reason) => {
    res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(reason)
  }
  const body = async () => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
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
    if (path === '/api/repo/status') {
      statusAsked.push(`${q('tab')}|${q('repo')}`)
      statusQueries.push({ tab: q('tab'), repo: q('repo'), runner: q('runner'), fresh: q('fresh') })
      if (q('tab') !== 'ws') return refuse(403, 'bu workspace-i görmürsən')
      if (q('repo') === '') return json(200, status)
      if (q('repo') === 'nervis-web' && tab().repos.find((r) => r.name === 'nervis-web')?.folders?.k4) return json(200, { ...status, path: '/home/k4/nervis-web', files: [], repo: 'kadimoff/nervis-web' })
      if (q('repo') === 'nervis-api') return refuse(409, 'k4/desk köhnədir: repo kartının git hissəsi pitwall-runner 0.1.5 tələb edir; `pitwall-runner update` et')
      return refuse(404, `bu workspace-də «${q('repo')}» üçün qovluğun yoxdur: layihə panelində onu klonla`)
    }
    if (path === '/api/clone' && req.method === 'POST') {
      cloned.push(await body())
      if (cloned.length === 1) return refuse(400, 'Repository not found · GitHub panelində «GitHub-a qoşul» düyməsini bas')
      return json(200, { path: cloned.at(-1).path, cloned: true })
    }
    if (path === '/api/fs/list') {
      fsAsked.push(`${q('tab')}|${q('repo')}|${q('path')}`)
      if (q('tab') && q('runner') !== 'k4/desk') fsAsked.push(`runner:${q('runner')}`)
      const entries = listings[`${q('repo') ?? ''}|${q('path') ?? ''}`]
      if (q('repo') === 'nervis-web' && tab().repos.find((r) => r.name === 'nervis-web')?.folders?.k4) return json(200, { path: q('path'), entries: [{ name: 'index.html', dir: false, size: 5 }], truncated: false })
      if (q('tab') && q('repo') && !entries) return refuse(404, `bu workspace-də «${q('repo')}» üçün qovluğun yoxdur: layihə panelində onu klonla`)
      return json(200, { path: q('path'), entries: entries ?? [], truncated: false })
    }
    if (path === '/api/fs/read') {
      fsAsked.push(`read:${q('tab')}|${q('repo')}|${q('path')}`)
      if (q('tab') === 'ws' && q('repo') === '' && q('path') === 'src/main.ts') return json(200, { path: 'src/main.ts', size: 23, text: 'export const hello = 1\n', truncated: false, binary: false })
      return refuse(404, 'no such file')
    }
    if (path === '/api/github' && req.method === 'GET') return json(200, { watch: ['Kadimoff/nervis-web'] })
    if (path === '/api/github/repos') return json(200, { login: 'Kadimoff', name: null, missing: [], repos: [gh.repo] })
    if (path === '/api/github/repo') {
      const name = (q('name') ?? '').toLowerCase()
      if (name === 'kadimoff/nervis') return json(200, gh)
      if (name === 'kadimoff/nervis-web') return json(200, { ...gh, repo: { ...gh.repo, full_name: 'Kadimoff/nervis-web', html_url: 'https://github.com/Kadimoff/nervis-web' }, pulls: [], runs: [] })
      return refuse(422, 'GitHub bunu tapmadı')
    }
    if (path === '/api/sessions' && req.method === 'GET') return json(200, sessions)
    if (path === '/api/sessions' && req.method === 'POST') {
      const asked = await body()
      started.push(asked)
      const info = { id: `s-new-${started.length}`, agent: asked.agent, pid: 2000 + started.length, status: 'idle', exit_code: null, started_ms: Date.now(), quiet_ms: 0, owner: 'k4', runner: 'k4/desk', host: 'desk', online: true, yolo: !!asked.yolo, resumed: false }
      sessions.push(info)
      return json(201, info)
    }
    if (path === '/api/desk' && req.method === 'GET') {
      if (desk.length) return json(200, { asks: desk.splice(0) })
      await sleep(300)
      return json(200, { asks: [] })
    }
    if (path.startsWith('/api/desk/') && req.method === 'POST') {
      answers.set(Number(path.split('/')[3]), await body())
      res.writeHead(204)
      return res.end()
    }
    if (path === '/api/projects') return json(200, { current: { path: '/home/k4/nervis', name: 'nervis' }, projects: [] })
    if (path === '/api/tasks') return json(200, { tasks: [], problems: [], off: true })
    if (path === '/api/docs') return json(200, { notes: [], off: true })
    if (path === '/api/loops') return json(200, { loops: [] })
    if (path === '/api/usage') return json(200, { since_ms: 0, now_ms: Date.now(), agents: [] })
    return refuse(404, 'not found')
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
const repoNodes = () => board.nodes.filter((n) => n.orch?.kind === 'repo')
const tab = () => board.orch.tabs[0]
let nextAsk = 1
const ask = async (tool, args) => {
  const id = nextAsk++
  desk.push({ id, tool, agent: 'claude', session: 's-main', args })
  await until(`the page answers ${tool}`, async () => answers.has(id))
  return answers.get(id)
}

try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  // Time the page's timers can be moved on, to see the card's reads spread out (T-199).
  await page.clock.install()
  // The computer new cards open on: the card reads git and files there.
  await page.addInitScript(() => window.localStorage.setItem('pitwall.computer', 'k4/desk'))
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await until('the main card', async () => (await page.locator('[data-testid="terminal-card"]').count()) === 1)

  // 1. From the project panel: the project's card, with this person's clone in it.
  await page.getByTestId('tab-project').click()
  const panel = page.getByTestId('project-panel')
  await panel.waitFor({ timeout: 3000 })
  await panel.getByTestId('project-card-add').click()
  const card = page.locator('[data-testid="repo-card"][data-repo=""]')
  await card.waitFor({ timeout: 3000 })
  if ((await panel.count()) !== 0) fail('the panel closes once the card is placed')
  await until('its git state', async () => (await card.getByTestId('repo-sync').count()) === 1)
  const sync = (await card.getByTestId('repo-sync').innerText()).replace(/\s+/g, '')
  if (sync !== '12') fail(`one ahead, two behind: ${sync}`)
  if (!(await card.getByTestId('repo-dirty').innerText()).includes('1')) fail('one file changed')
  if (!(await card.getByTestId('repo-files').innerText()).includes('src/main.ts')) fail('the changed file is listed')
  if ((await card.getByTestId('repo-runner').innerText()).trim() !== 'desk') fail('the card says which computer its clone is on')
  if (statusQueries.at(-1).runner !== 'k4/desk') fail(`git is read on the computer picked: ${JSON.stringify(statusQueries.at(-1))}`)
  const commits = await card.getByTestId('repo-commits').innerText()
  if (!commits.includes('Login form') || !commits.includes('Header')) fail(`its last commits: ${commits}`)
  if ((await card.getByTestId('repo-branch').innerText()).trim() !== 'main') fail('its branch')
  await until('root sees CI and PRs', async () => (await card.getByTestId('repo-ci').count()) === 1)
  if ((await card.getByTestId('repo-ci').getAttribute('data-state')) !== 'failed') fail('the failed deploy is red')
  if ((await card.getByTestId('repo-pulls').innerText()).trim() !== '1') fail('one open pull request')
  if ((await card.getByTestId('repo-github').getAttribute('href')) !== 'https://github.com/Kadimoff/nervis') fail('its GitHub link')
  if (!statusAsked.includes('ws|')) fail(`the status of the project's clone was asked: ${statusAsked}`)
  await page.screenshot({ path: join(shots, 'card.png') })
  step('«Kanvaya qoy» in the project panel: the nervis card shows main, ↑1 ↓2, src/main.ts changed, its commits, a red deploy and 1 PR')

  // 1b. Reads again every 30 s while nothing changes, then every minute, then two; off screen, never; back on screen, at once (T-199).
  const reads = () => statusQueries.filter((x) => x.tab === 'ws' && x.repo === '').length
  const r0 = reads()
  await page.clock.fastForward(30_000)
  await until('a read after 30 s', async () => reads() === r0 + 1)
  await page.clock.fastForward(30_000)
  await sleep(700)
  if (reads() !== r0 + 1) fail(`nothing changed: the next read waits a minute, not 30 s (${reads() - r0} reads)`)
  await page.clock.fastForward(31_000)
  await until('a read after a minute', async () => reads() === r0 + 2)
  // A spot of empty board to scroll on.
  const pane = await page.evaluate(() => {
    for (let y = 120; y < 960; y += 40)
      for (let x = 80; x < 1520; x += 40) {
        const el = document.elementFromPoint(x, y)
        if (el?.classList.contains('react-flow__pane')) return { x, y }
      }
    return null
  })
  if (!pane) fail('no empty board to scroll on')
  await page.mouse.move(pane.x, pane.y)
  for (let i = 0; i < 6; i += 1) await page.mouse.wheel(0, 1500)
  await sleep(400)
  const away = await card.boundingBox()
  if (away && away.y + away.height > 0 && away.y < 1000) fail(`the card is still on screen: ${JSON.stringify(away)}`)
  await page.clock.fastForward(125_000)
  await sleep(700)
  await page.clock.fastForward(125_000)
  await sleep(700)
  if (reads() !== r0 + 2) fail(`a card off screen reads nothing (${reads() - r0 - 2} more reads)`)
  for (let i = 0; i < 6; i += 1) await page.mouse.wheel(0, -1500)
  await until('a read as soon as it is back on screen', async () => reads() === r0 + 3)
  // «Yenilə» reads git again, not the state the server kept.
  await card.getByTestId('repo-reload').click()
  await until('a fresh read', async () => statusQueries.at(-1)?.fresh === 'true')
  if (fsAsked.some((x) => x.startsWith('runner:'))) fail(`files come from the computer picked too: ${fsAsked.filter((x) => x.startsWith('runner:'))}`)
  step('it reads again after 30 s, then waits a minute while nothing changes; off screen it reads nothing, back on screen at once; «Yenilə» asks fresh; git and files from k4/desk')

  // 2. Its files: folders open, a secret stays shut, a file becomes a code card read from that clone.
  await until('the tree', async () => (await card.getByTestId('repo-dir').count()) === 1)
  if (!(await card.locator('[data-testid="repo-file"][data-path=".env"]').isDisabled())) fail('a secret-looking file is not opened')
  await card.locator('[data-testid="repo-dir"][data-path="src"]').click()
  await card.locator('[data-testid="repo-file"][data-path="src/main.ts"]').click()
  const code = page.locator('[data-testid="code-card"][data-file="src/main.ts"]')
  await code.waitFor({ timeout: 3000 })
  await until('its text', async () => (await code.innerText()).includes('hello'))
  if ((await code.getAttribute('data-repo')) !== '') fail('the code card keeps the repo it came from')
  if (!fsAsked.includes('ws||src') || !fsAsked.includes('read:ws||src/main.ts')) fail(`the clone was read: ${fsAsked.join(', ')}`)
  if ((await code.getByTestId('code-open').count()) !== 0) fail('«Fayllar panelində aç» is for the open project only')
  await card.screenshot({ path: join(shots, 'card-close.png') })
  await until('the code card is kept with its repo', async () => board.nodes.some((n) => n.type === 'file' && n.file === 'src/main.ts' && n.orch?.repo === ''))
  step('src opens, .env stays shut, src/main.ts becomes a code card read from the clone (tab ws, project) and is kept with it')

  // 3. Another repo whose runner is too old: the files still show, git says to update.
  await page.getByTestId('tab-project').click()
  await panel.locator('[data-testid="repo"][data-name="nervis-api"]').getByTestId('repo-card-add').click()
  const api = page.locator('[data-testid="repo-card"][data-repo="nervis-api"]')
  await api.waitFor({ timeout: 3000 })
  await until('the update note', async () => (await api.getByTestId('repo-git-problem').count()) === 1)
  const note = await api.getByTestId('repo-git-problem').innerText()
  if (!note.startsWith('k4/desk köhnədir') || !note.includes('0.1.5')) fail(`it says which runner to update to, in plain words: ${note}`)
  await until('its files', async () => (await api.locator('[data-testid="repo-file"][data-path="Cargo.toml"]').count()) === 1)
  step('the nervis-api card on an old runner lists Cargo.toml and says to update to 0.1.5')

  // 4. The board keeps both cards, as JSON Canvas text with their repo.
  await until('kept', async () => repoNodes().length === 2)
  const kept = repoNodes().map((n) => `${n.type}:${n.orch.tab}:${n.orch.repo}:${n.text}`).sort()
  if (JSON.stringify(kept) !== JSON.stringify(['text:ws::# nervis', 'text:ws:nervis-api:# nervis-api'])) fail(`kept: ${JSON.stringify(kept)}`)
  await page.getByTestId('tab-project').click()
  await panel.getByTestId('project-card-add').click()
  await sleep(500)
  if (repoNodes().length !== 2) fail('a second card for the same repo is not made')
  step('both cards are kept as JSON Canvas text nodes with their repo; placing one again shows the one there')

  // 5. GitHub panel: «Kanvaya qoy» links a new repo, puts its card and clones it (D-025); a failed clone says why on the card and can be tried again.
  await page.getByTestId('github-toggle').click()
  const github = page.getByTestId('github')
  await github.waitFor({ timeout: 3000 })
  await github.locator('[data-testid="gh-repo"][data-repo="Kadimoff/nervis-web"]').getByTestId('gh-place').click()
  await until('linked', async () => tab().repos?.some((r) => r.name === 'nervis-web' && r.repo === 'git@github.com:Kadimoff/nervis-web.git'))
  const web = page.locator('[data-testid="repo-card"][data-repo="nervis-web"]')
  await web.waitFor({ timeout: 3000 })
  await web.getByTestId('repo-no-folder').waitFor({ timeout: 5000 })
  await page.getByTestId('gh-close').click()
  await until('why it failed', async () => (await web.getByTestId('repo-clone-error').count()) === 1)
  if (!(await web.getByTestId('repo-clone-error').innerText()).includes('GitHub-a qoşul')) fail('the card says what to do')
  await page.screenshot({ path: join(shots, 'clone-failed.png') })
  await web.getByTestId('repo-choose').click()
  await panel.waitFor({ timeout: 3000 })
  await panel.getByTestId('project-close').click()
  await web.getByTestId('repo-clone').click()
  await until('the folder is kept', async () => tab().repos.find((r) => r.name === 'nervis-web')?.folders?.k4 === '/home/k4/nervis-web')
  if (cloned.length !== 2 || cloned.some((c) => c.repo !== 'git@github.com:Kadimoff/nervis-web.git' || c.path !== '/home/k4/nervis-web' || c.runner !== 'k4/desk')) fail(`clones: ${JSON.stringify(cloned)}`)
  await page.clock.fastForward(3000)
  await until('its git state', async () => (await web.getByTestId('repo-sync').count()) === 1)
  step('«Kanvaya qoy» on Kadimoff/nervis-web links it, puts its card and clones it; a refused clone says why on the card, and «Klonla» there clones it to /home/k4/nervis-web and shows its git state')

  // 6. The main agent is wired to the nervis card: the wire is kept, board_status tells it the repo.
  await page.getByRole('button', { name: /^(Hamısını göstər|Show everything)$/ }).first().click()
  await sleep(400)
  const main = page.locator('.react-flow__node').filter({ has: page.locator('[data-testid="terminal-card"]') })
  const from = await centre(main.locator('.react-flow__handle-right').first())
  const to = await centre(page.locator('.react-flow__node').filter({ has: card }).locator('.react-flow__handle-left').first())
  await drag(page, from, to)
  const cardId = repoNodes().find((n) => n.orch.repo === '').id
  await until('the wire is kept', async () => board.edges.some((e) => e.orch?.kind === 'wire' && e.fromNode === 't-main' && e.toNode === cardId))
  const said = await ask('board_status', {})
  if (!said.ok || !said.text.includes('Repo wired to you') || !said.text.includes('«nervis»: git@github.com:Kadimoff/nervis.git, branch main, folder /home/k4/nervis'))
    fail(`board_status: ${JSON.stringify(said)}`)
  // And the nervis-api card: two repos wired.
  const apiCard = page.locator('.react-flow__node').filter({ has: page.locator('[data-testid="repo-card"][data-repo="nervis-api"]') })
  await drag(page, await centre(main.locator('.react-flow__handle-right').first()), await centre(apiCard.locator('.react-flow__handle-left').first()))
  const apiId = repoNodes().find((n) => n.orch.repo === 'nervis-api').id
  await until('the second wire is kept', async () => board.edges.some((e) => e.orch?.kind === 'wire' && e.fromNode === 't-main' && e.toNode === apiId))
  const both = await ask('board_status', {})
  if (!both.ok || !both.text.includes('Repos wired to you') || !both.text.includes('«nervis-api»: git@github.com:Kadimoff/nervis-api.git') || !both.text.includes('folder /home/k4/nervis-api'))
    fail(`board_status with two: ${JSON.stringify(both)}`)
  step('wires from Main to the nervis and nervis-api cards are kept; board_status tells Main each repo, its branch and its folder')

  // 7. spawn_agent: a repo not wired is refused; with two wired, one must be named; the named one's folder is where the worker starts.
  const where = () => Object.fromEntries(repoNodes().map((n) => [n.id, `${n.x},${n.y}`]))
  const placed = where()
  const refused = await ask('spawn_agent', { agent: 'claude', name: 'Web', repo: 'nervis-web' })
  if (refused.ok || !refused.text.includes('no repo card «nervis-web» is wired to you') || !refused.text.includes('«nervis-api»')) fail(`refused: ${JSON.stringify(refused)}`)
  const unnamed = await ask('spawn_agent', { agent: 'claude', name: 'Frontend' })
  if (unnamed.ok || !unnamed.text.includes('several repo cards are wired to you') || !unnamed.text.includes('pass repo')) fail(`unnamed: ${JSON.stringify(unnamed)}`)
  if (started.length) fail('nothing starts while the repo is unclear')
  const spawned = await ask('spawn_agent', { agent: 'claude', name: 'Frontend', repo: 'nervis' })
  if (!spawned.ok || !spawned.text.includes('in «nervis» (/home/k4/nervis)')) fail(`spawned: ${JSON.stringify(spawned)}`)
  const last = started.at(-1)
  if (last?.cwd !== '/home/k4/nervis') fail(`the worker starts in the repo's folder: ${JSON.stringify(last)}`)
  await until('the worker card', async () => (await page.locator('[data-testid="terminal-card"]').count()) === 2)
  const inApi = await ask('spawn_agent', { agent: 'claude', name: 'API', repo: 'nervis-api' })
  if (!inApi.ok || started.at(-1)?.cwd !== '/home/k4/nervis-api') fail(`API in nervis-api: ${JSON.stringify(inApi)} ${JSON.stringify(started.at(-1))}`)
  await until('the second worker card', async () => (await page.locator('[data-testid="terminal-card"]').count()) === 3)
  await page.screenshot({ path: join(shots, 'wired.png') })
  if (JSON.stringify(where()) !== JSON.stringify(placed)) fail(`laying out Main's team moved repo cards: ${JSON.stringify({ placed, now: where() })}`)
  step('spawn_agent refuses a repo not wired, and an unnamed one with two wired; «Frontend» starts in /home/k4/nervis, «API» in /home/k4/nervis-api; the team layout leaves the repo cards')

  // 8. «Səliqəyə sal» lays out the team, and leaves the repo cards where they are: one wired to the orchestrator too.
  await page.getByRole('button', { name: /^(Hamısını göstər|Show everything)$/ }).first().click()
  await sleep(500)
  const hubNode = page.locator('.react-flow__node').filter({ has: page.getByTestId('orchestrator') })
  const webCard = page.locator('.react-flow__node').filter({ has: page.locator('[data-testid="repo-card"][data-repo="nervis-web"]') })
  await drag(page, await centre(hubNode.locator('.react-flow__handle-right').first()), await centre(webCard.locator('.react-flow__handle-left').first()))
  const webId = repoNodes().find((n) => n.orch.repo === 'nervis-web').id
  const hubId = board.nodes.find((n) => n.orch?.kind === 'orchestrator').id
  await until('the orchestrator wired to nervis-web', async () => board.edges.some((e) => e.orch?.kind === 'wire' && e.fromNode === hubId && e.toNode === webId))
  // Frontend dragged off its place, for the tidy to have something to do.
  const frontend = page.locator('.react-flow__node').filter({ has: page.locator('[data-testid="terminal-card"]') }).filter({ hasText: 'Frontend' })
  const grip = await frontend.locator('.card-head').boundingBox()
  await page.mouse.move(grip.x + grip.width * 0.4, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x + grip.width * 0.4 - 60, grip.y + grip.height / 2 + 90, { steps: 8 })
  await page.mouse.up()
  const frontendAt = () => board.nodes.find((n) => n.orch?.name === 'Frontend')
  const draggedTo = await until('the drag is saved', async () => {
    const n = frontendAt()
    return n && n.y !== 40 ? `${n.x},${n.y}` : null
  })
  await sleep(900)
  await page.getByTestId('tidy').click()
  await until('the tidy puts Frontend back in its column', async () => `${frontendAt().x},${frontendAt().y}` !== draggedTo)
  await sleep(600)
  if (JSON.stringify(where()) !== JSON.stringify(placed)) fail(`the tidy moved repo cards: ${JSON.stringify({ placed, now: where() })}`)
  step('«Səliqəyə sal» lays out the team again, and leaves the repo cards where they were, one of them wired to the orchestrator')

  console.log('repo card: all steps passed')
} finally {
  await browser.close()
  server.close()
}
