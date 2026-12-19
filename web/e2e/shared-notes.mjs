// Browser check for a workspace's shared notes (D-020, T-168): the «Qeydlər»
// panel shows the active workspace's notes, newest first and live (an
// agent's entry appears without a reload); a person adds to a note under
// their name; search and a note's chip narrow the feed; another workspace
// shows only its own; the vault downloads as a zip. A server-mode page
// against a stub that keeps notes as the server does.
//
//   npm --prefix web run build && node web/e2e/shared-notes.mjs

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


let version = 1
let board = {
  nodes: [
    { id: 't-besir', type: 'text', text: 'işçi', x: 80, y: 80, width: 520, height: 320, orch: { kind: 'terminal', tab: 'ws-team', name: 'işçi', agent: 'claude', session: 's-besir', owner: 'besir' } },
  ],
  edges: [],
  orch: { version: 1, project: 'Team', active: 'ws-team', paused: [], tabs: [{ id: 'ws-team', name: 'Team', members: ['besir', 'omer', 'k4'] }, { id: 'ws-besir', name: 'Bəşir', members: ['besir'] }] },
}
const sessions = [
  { id: 's-besir', agent: 'claude', pid: 1001, status: 'idle', exit_code: null, started_ms: Date.now() - 60_000, quiet_ms: 5000, owner: 'besir', runner: 'besir/laptop', host: 'laptop', online: true, yolo: false },
]

// Notes as the server keeps them: per workspace, each note a list of entries, only added to.
const notes = { 'ws-team': new Map(), 'ws-besir': new Map() }
const posted = []
let minute = 0
const stamp = () => {
  const d = new Date(Date.UTC(2026, 11, 19, 6, minute++))
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`
}
const add = (ws, title, author, text) => {
  const list = notes[ws].get(title) ?? []
  list.push({ note: title, at: stamp(), author, text })
  notes[ws].set(title, list)
}
add('ws-besir', 'Şəxsi', 'claude@besir', 'yalnız Bəşirin workspace-i')
let zips = 0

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
    if (path === '/api/notes' && req.method === 'GET') {
      const ws = url.searchParams.get('workspace')
      if (!notes[ws]) return json(403, { error: `you are not in workspace ${ws}` })
      const q = (url.searchParams.get('query') ?? '').toLowerCase()
      const listed = [...notes[ws].entries()].map(([title, list]) => ({ title, file: `${title}.md`, updated_ms: 0, entries: list.length }))
      const all = [...notes[ws].values()].flat().filter((e) => !q || e.note.toLowerCase().includes(q) || e.text.toLowerCase().includes(q))
      all.sort((a, b) => b.at.localeCompare(a.at))
      return json(200, { workspace: ws, notes: listed, entries: all })
    }
    if (path === '/api/notes' && req.method === 'POST') {
      const asked = await body()
      posted.push(asked)
      if (!notes[asked.workspace]) return json(403, { error: 'not yours' })
      if (!asked.text.trim()) return json(400, { error: 'an entry is 1 to 20000 bytes' })
      add(asked.workspace, asked.title.trim(), me.name, asked.text.trim())
      return json(201, { workspace: asked.workspace, file: `${asked.title.trim()}.md` })
    }
    if (path === '/api/vault.zip') {
      zips += 1
      res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="pitwall-vault.zip"' })
      return res.end(Buffer.from('PK\x05\x06' + '\0'.repeat(18), 'binary'))
    }
    if (path === '/api/sessions' && req.method === 'GET') return json(200, sessions)
    if (path === '/api/projects') return json(200, { current: { path: '/home/besir/app', name: 'app' }, projects: [{ path: '/home/besir/app', name: 'app' }] })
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
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
  const page = await context.newPage()
  await page.goto(`http://127.0.0.1:${server.address().port}`)
  await until('the card', async () => (await page.locator('[data-testid="terminal-card"]').count()) === 1)

  // 1. The toolbar opens the active workspace's notes: none yet.
  await page.getByTestId('notes-toggle').click()
  const panel = page.getByTestId('notes')
  await panel.waitFor()
  await until('empty', async () => (await panel.getByTestId('notes-empty').count()) === 1)
  if ((await panel.locator('.mission-sub').innerText()) !== 'Team') fail('the panel names the workspace')
  if ((await panel.getByTestId('notes-zip').getAttribute('href')) !== '/api/vault.zip') fail('the zip link')
  if (!(await panel.getByTestId('notes-send').isDisabled())) fail('nothing to send yet')
  step('the toolbar opens the workspace’s notes; none yet, and nothing to send')

  // 2. A person adds to a note: it lands under their name on this workspace.
  await panel.getByTestId('notes-new-title').fill('API qərarları')
  await panel.getByTestId('notes-new-text').fill('POST /api/clone köhnə runner-ə **409** qaytarır.')
  await panel.getByTestId('notes-send').click()
  await until('posted', async () => posted.length === 1)
  if (posted[0].workspace !== 'ws-team' || posted[0].title !== 'API qərarları') fail(`posted ${JSON.stringify(posted[0])}`)
  const entries = panel.getByTestId('notes-entry')
  await until('the entry', async () => (await entries.count()) === 1)
  if ((await entries.first().getAttribute('data-author')) !== 'besir') fail('under my name')
  if ((await entries.first().locator('strong').innerText()) !== '409') fail('the text is Markdown')
  if (!(await panel.getByTestId('notes-status').innerText()).includes('API qərarları')) fail('says where it went')
  if ((await panel.getByTestId('notes-new-text').inputValue()) !== '') fail('the form empties')
  step('a person adds to «API qərarları» under their name; the entry shows as Markdown')

  // 3. An agent's entry arrives live, without a reload, marked as an agent's.
  add('ws-team', 'T-167 klon', 'claude@besir', 'Klon 10 dəqiqədən sonra dayanır.')
  await until('live entry', async () => (await entries.count()) === 2, 8000)
  const top = entries.first()
  if ((await top.getAttribute('data-author')) !== 'claude@besir') fail('newest first')
  if ((await top.locator('.notes-author.is-agent').count()) !== 1) fail('an agent is marked')
  step('an agent’s note appears by itself within seconds, newest first')

  // 4. Search, and a note's chip, narrow the feed; sending with no title adds to the chosen note.
  await panel.getByTestId('notes-search').fill('klon')
  await until('searched', async () => (await entries.count()) === 1 && (await entries.first().innerText()).includes('Klon 10'))
  await panel.getByTestId('notes-search').fill('')
  await until('all again', async () => (await entries.count()) === 2)
  await panel.locator('[data-testid="notes-title"][data-title="API qərarları"]').click()
  await until('one note', async () => (await entries.count()) === 1)
  await panel.getByTestId('notes-new-text').fill('Ön tərəf 409-u «yenilə» kimi göstərir.')
  await panel.getByTestId('notes-new-text').press('Control+Enter')
  await until('added to the chosen note', async () => posted.length === 2 && posted[1].title === 'API qərarları')
  await until('two in it', async () => (await entries.count()) === 2)
  const chip = panel.locator('[data-testid="notes-title"][data-title="API qərarları"] .notes-count')
  await until('the chip counts', async () => (await chip.innerText()) === '2')
  step('search and a note’s chip narrow the feed; Ctrl+Enter adds to the chosen note')

  // 5. Another workspace shows only its own notes.
  await page.getByTestId('tab').nth(1).click()
  await until('other workspace', async () => (await panel.locator('.mission-sub').innerText()) === 'Bəşir')
  await until('its notes', async () => (await entries.count()) === 1 && (await entries.first().innerText()).includes('yalnız Bəşirin'))
  if ((await panel.innerText()).includes('API qərarları')) fail('Team’s notes are not shown on another workspace')
  step('another workspace shows only its own notes')

  // 6. The vault downloads as a zip.
  const [download] = await Promise.all([page.waitForEvent('download'), panel.getByTestId('notes-zip').click()])
  if (download.suggestedFilename() !== 'pitwall-vault.zip') fail(`downloaded ${download.suggestedFilename()}`)
  if (zips !== 1) fail('one zip asked')
  step('the vault downloads as pitwall-vault.zip')

  await panel.getByTestId('notes-close').click()
  await until('closed', async () => (await page.getByTestId('notes').count()) === 0)
  console.log('ok')
} finally {
  await browser.close()
  server.close()
}
