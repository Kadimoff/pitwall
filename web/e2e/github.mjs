// Browser check for the GitHub panel (D-023, D-025, T-195, T-209): everyone
// has it, with their own sign-in: a computer without gh says how to install
// it, one signed out shows the one-time code and opens the repos once it is
// allowed. The panel lists the person's repos, watches one typed as owner/name once GitHub knows it,
// shows its CI, open pull requests and last commits, links it to the open
// workspace (its project first, then another repo), and stops watching it.
// A server-mode page against a stub that answers as the person's runner would.
//
//   npm --prefix web run build && node web/e2e/github.mjs

import { createServer } from 'node:http'
import { mkdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { chromium } from 'playwright-core'
import { fail, root, sleep, until } from './harness.mjs'

const dist = join(root, 'web/dist')
const shots = '/tmp/orch-e2e-shots/github'
mkdirSync(shots, { recursive: true })
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' }

let me = { name: 'k4', display: 'k4', role: 'root', admin_until: null }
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
  orch: { version: 1, project: 'Nervis', active: 'ws', paused: [], tabs: [{ id: 'ws', name: 'Nervis', members: ['k4'] }] },
}

const iso = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString()
const detail = (full, extra = {}) => ({
  repo: { full_name: full, private: true, archived: false, fork: false, description: `${full} repo`, default_branch: 'main', pushed_at: iso(5), html_url: `https://github.com/${full}` },
  commits: [
    { sha: 'be61c79', message: 'Version 0.1.3', author: 'Kadimoff', date: iso(30), html_url: `https://github.com/${full}/commit/be61c79` },
    { sha: 'bb22182', message: 'pitwall-runner update', author: 'Kadimoff', date: iso(90), html_url: `https://github.com/${full}/commit/bb22182` },
  ],
  pulls: [{ number: 7, title: 'Login page', author: 'omer', branch: 'pitwall/omer/login', draft: false, updated_at: iso(10), html_url: `https://github.com/${full}/pull/7` }],
  runs: [{ name: 'CI', status: 'completed', conclusion: 'success', branch: 'main', event: 'push', created_at: iso(4), html_url: `https://github.com/${full}/actions/runs/1` }],
  missing: [],
  ...extra,
})
const repos = {
  'kadimoff/pitwall': detail('Kadimoff/pitwall'),
  'kadimoff/nervis': detail('Kadimoff/nervis', { runs: [{ name: 'Deploy', status: 'completed', conclusion: 'failure', branch: 'main', event: 'push', created_at: iso(2), html_url: 'https://github.com/Kadimoff/nervis/actions/runs/2' }], pulls: [] }),
  'kadimoff/nervis-api': detail('Kadimoff/nervis-api', { pulls: [] }),
}
let watch = []
// What the person's computer says of gh: none, signed out, waiting, in.
let gh = 'in'
let logins = 0
const puts = []
const asked = []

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
    if (path === '/api/github' && req.method === 'GET') return json(200, { watch })
    if (path === '/api/github/watch' && req.method === 'PUT') {
      const chunks = []
      for await (const c of req) chunks.push(c)
      watch = JSON.parse(Buffer.concat(chunks).toString('utf8')).watch
      puts.push(watch)
      return json(200, { watch })
    }
    if (path === '/api/github/login') {
      if (req.method === 'POST') {
        logins += 1
        gh = 'waiting'
      }
      return json(200, gh === 'waiting' ? { state: 'waiting', code: 'AB12-9XYZ', url: 'https://github.com/login/device' } : { state: gh === 'in' ? 'done' : 'idle' })
    }
    if (path === '/api/github/repos' && gh !== 'in') return json(200, { login: null, name: null, repos: [], missing: [], ...(gh === 'none' ? { no_gh: true, os: 'windows' } : { signed_out: true }) })
    if (path === '/api/github/repos') return json(200, { login: 'Kadimoff', name: null, missing: [], repos: Object.values(repos).map((d) => d.repo) })
    if (path === '/api/github/repo') {
      const name = url.searchParams.get('name') ?? ''
      asked.push(name)
      const found = repos[name.toLowerCase()]
      return found ? json(200, found) : json(422, { error: 'GitHub bunu tapmadı: repo yoxdur və ya girişin ona çatmır' })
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
const tab = () => board.orch.tabs[0]

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await until('the card', async () => (await page.locator('[data-testid="terminal-card"]').count()) === 1)
  const panel = page.getByTestId('github')

  // 1. Root opens it: the login, nothing watched yet, root's repos on request.
  await page.getByTestId('github-toggle').click()
  await panel.waitFor({ timeout: 3000 })
  await panel.getByTestId('gh-watch-empty').waitFor()
  await until('the login', async () => (await panel.getByTestId('gh-login').innerText()) === '@Kadimoff')
  // Nothing watched yet: the list is open by itself.
  await until('three repos', async () => (await panel.getByTestId('gh-mine-row').count()) === 3)
  await panel.getByTestId('gh-filter').fill('api')
  await until('filtered', async () => (await panel.getByTestId('gh-mine-row').count()) === 1)
  await panel.getByTestId('gh-filter').fill('')
  step('root opens GitHub: @Kadimoff, nothing watched yet, three repos that the filter narrows')

  // 2. A repo GitHub does not know is not watched; one it knows is, spelled as GitHub spells it.
  await panel.getByTestId('gh-add-name').fill('Kadimoff/missing')
  await panel.getByTestId('gh-add').click()
  await until('refused', async () => (await panel.getByTestId('gh-add-error').innerText()).includes('tapmadı'))
  if (puts.length !== 0) fail('a repo GitHub does not know is not saved')
  await panel.getByTestId('gh-add-name').fill('https://github.com/kadimoff/pitwall.git')
  await panel.getByTestId('gh-add').click()
  await until('watched', async () => puts.length === 1)
  if (JSON.stringify(puts[0]) !== JSON.stringify(['Kadimoff/pitwall'])) fail(`saved: ${JSON.stringify(puts[0])}`)
  const pitwall = panel.locator('[data-testid="gh-repo"][data-repo="Kadimoff/pitwall"]')
  await pitwall.waitFor()
  if ((await pitwall.getByTestId('gh-run').first().getAttribute('data-state')) !== 'ok') fail('its CI passed: a green mark')
  if ((await pitwall.getByTestId('gh-pulls').innerText()).trim() !== '1') fail('one open pull request')
  await pitwall.getByTestId('gh-commits').waitFor()
  if (!(await pitwall.getByTestId('gh-commits').innerText()).includes('Version 0.1.3')) fail('its last commits are shown')
  if (!(await pitwall.getByTestId('gh-pull-list').innerText()).includes('#7 Login page')) fail('its pull requests are listed')
  step('an unknown repo says GitHub did not find it; a pasted link watches Kadimoff/pitwall, opened, with green CI, 1 PR and its commits')

  // 3. From the list: the failing deploy shows red; a watched repo cannot be added twice.
  await panel.locator('[data-testid="gh-mine-row"][data-repo="Kadimoff/nervis"]').getByTestId('gh-mine-watch').click()
  await until('two watched', async () => puts.length === 2)
  const nervis = panel.locator('[data-testid="gh-repo"][data-repo="Kadimoff/nervis"]')
  await until('red mark', async () => (await nervis.getByTestId('gh-run').first().getAttribute('data-state')) === 'failed')
  if (!(await panel.locator('[data-testid="gh-mine-row"][data-repo="Kadimoff/pitwall"]').getByTestId('gh-mine-watch').isDisabled())) fail('a watched repo is not offered again')
  step('Kadimoff/nervis from the list: its failed deploy is red; a watched repo is not offered again')

  // 4. Linking: the workspace with no project takes it as its project; the next one as another repo.
  await pitwall.getByTestId('gh-link').click()
  await until('project set', async () => tab().project?.repo === 'git@github.com:Kadimoff/pitwall.git')
  await nervis.getByTestId('gh-link').click()
  await until('another repo', async () => tab().repos?.some((r) => r.name === 'nervis' && r.repo === 'git@github.com:Kadimoff/nervis.git'))
  await pitwall.getByTestId('gh-link').click()
  await sleep(600)
  if (tab().repos.length !== 1) fail(`linking twice adds nothing: ${JSON.stringify(tab().repos)}`)
  step('«Workspace-ə bağla»: pitwall becomes Nervis’s project, nervis another repo of it, and linking again adds nothing')

  // 5. Stop watching.
  await nervis.getByTestId('gh-remove').click()
  await until('one watched', async () => JSON.stringify(watch) === JSON.stringify(['Kadimoff/pitwall']))
  await page.screenshot({ path: join(shots, 'panel.png') })
  step('stop watching nervis: only pitwall is left')

  // 6. A member connects their own account (D-025): no gh, then signed out, then the code, then their repos.
  me = { name: 'besir', display: 'Bəşir', role: 'member', admin_until: null }
  members.push({ name: 'besir', display: 'Bəşir', role: 'member', admin_until: null, online: true, runners: [{ id: 'besir/pc', host: 'pc', os: 'windows', agents: [], features: ['clone', 'github_login'] }] })
  watch = []
  gh = 'none'
  await page.reload()
  await until('the card again', async () => (await page.locator('[data-testid="terminal-card"]').count()) === 1)
  if ((await panel.count()) === 0) await page.getByTestId('github-toggle').click()
  const cli = panel.getByTestId('gh-missing-cli')
  await cli.waitFor({ timeout: 3000 })
  if (!(await cli.innerText()).includes('winget install --id GitHub.cli')) fail('a Windows computer is told the Windows command')
  if (await panel.getByTestId('gh-add').isVisible()) fail('nothing to watch before signing in')
  gh = 'out'
  await cli.getByTestId('gh-check').click()
  await panel.getByTestId('gh-login-start').click()
  await until('the code', async () => (await panel.getByTestId('gh-code').innerText()) === 'AB12-9XYZ')
  if ((await panel.getByTestId('gh-open-login').getAttribute('href')) !== 'https://github.com/login/device') fail('the link opens GitHub’s own page')
  if (logins !== 1) fail(`one sign-in: ${logins}`)
  await page.screenshot({ path: join(shots, 'connect.png') })
  gh = 'in'
  await until('the repos by themselves', async () => (await panel.getByTestId('gh-mine-row').count()) === 3)
  if ((await panel.getByTestId('gh-connect').count()) !== 0) fail('the sign-in is gone once done')
  step('a member without gh is told how to install it; «GitHub-a qoşul» shows AB12-9XYZ and github.com/login/device, and the repos open by themselves')
  console.log('ok')
} finally {
  await browser.close()
  server.close()
}
