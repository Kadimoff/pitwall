// Browser check for server mode (T-144): login, logout, member badges,
// read-only terminal cards for other members (and writable agent cards for root),
// directory picker, 409 runner prompt, and root/admin Members panel.
//
//   npm --prefix web run build && node web/e2e/members.mjs

import { createServer } from 'node:http'
import { mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { chromium } from 'playwright-core'
import { fail, root, until } from './harness.mjs'

const shots = join(process.env.ORCH_E2E_SHOTS ?? join(tmpdir(), 'orch-e2e-shots'), 'members')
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

let currentUser = null // null => 401 on /api/me
const SERVER_VERSION = '0.1.2'
const inputLog = []
const startedLog = []
const auditAsked = []
let openedProject = null
const members = [
  { name: 'k4', display: 'k4', role: 'root', admin_until: null, online: true, runners: [{ id: 'k4/desk', host: 'desk', os: 'linux', agents: ['claude', 'codex'], version: '0.1.2', features: ['clone', 'changes'] }] },
  { name: 'besir', display: 'Bəşir', role: 'member', admin_until: null, online: true, runners: [{ id: 'besir/laptop', host: 'laptop', os: 'linux', agents: ['claude'], version: '0.1.2', features: ['clone', 'changes'] }] },
  { name: 'omer', display: 'Ömər', role: 'member', admin_until: null, online: false, runners: [] },
]

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let boardVersion = 1
let boardDoc = {
  nodes: [
    { id: 't-besir', type: 'text', text: 'besir-claude', x: 80, y: 80, width: 520, height: 320, orch: { kind: 'terminal', tab: 'ws-team', name: 'besir-claude', agent: 'claude', session: 's-besir' } },
    { id: 't-omer', type: 'text', text: 'omer-codex', x: 640, y: 80, width: 520, height: 320, orch: { kind: 'terminal', tab: 'ws-team', name: 'omer-codex', agent: 'codex', session: 's-omer' } },
  ],
  edges: [],
  orch: {
    version: 1,
    project: 'TeamBoard',
    active: 'ws-team',
    paused: [],
    tabs: [{ id: 'ws-team', name: 'Team', members: ['besir', 'omer', 'k4'] }],
  },
}

const sessionsDoc = [
  { id: 's-besir', agent: 'claude', pid: 1001, status: 'idle', exit_code: null, started_ms: Date.now() - 60_000, quiet_ms: 5000, owner: 'besir', runner: 'besir/laptop', host: 'laptop', online: true },
  { id: 's-omer', agent: 'codex', pid: 1002, status: 'idle', exit_code: null, started_ms: Date.now() - 120_000, quiet_ms: 8000, owner: 'omer', runner: 'omer/pc', host: 'pc', online: false },
]

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const path = url.pathname
  const readBody = async () => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  }
  const json = (code, data, extraHeaders = {}) => {
    res.writeHead(code, { 'content-type': 'application/json', ...extraHeaders })
    res.end(JSON.stringify(data))
  }

  if (path === '/api/me') {
    if (!currentUser) return json(401, { error: 'unauthorized' })
    return json(200, { mode: 'server', name: currentUser.name, display: currentUser.display, role: currentUser.role, admin_until: currentUser.admin_until, version: SERVER_VERSION })
  }
  if (path === '/api/login' && req.method === 'POST') {
    const body = await readBody()
    if (body.token === 'tok-besir') {
      currentUser = members[1]
      return json(200, { name: currentUser.name, display: currentUser.display, role: currentUser.role })
    }
    if (body.token === 'tok-root') {
      currentUser = members[0]
      return json(200, { name: currentUser.name, display: currentUser.display, role: currentUser.role })
    }
    res.writeHead(401)
    res.end('invalid token')
    return
  }
  if (path === '/api/logout' && req.method === 'POST') {
    currentUser = null
    res.writeHead(204)
    res.end()
    return
  }
  if (path.startsWith('/api/')) {
    if (!currentUser) {
      res.writeHead(401)
      res.end('unauthorized')
      return
    }
    if (path === '/api/members' && req.method === 'GET') return json(200, members)
    if (path === '/api/audit') {
      auditAsked.push(url.searchParams.get('day'))
      if (currentUser.role === 'member') return json(403, { error: 'only root and admins read the audit log' })
      const now = Date.now()
      return json(200, {
        day: url.searchParams.get('day'),
        days: [url.searchParams.get('day'), '2026-12-18'],
        entries: [
          { at_ms: now - 30_000, who: 'k4', terminal: 's-omer', card: 'Ömər claude', owner: 'omer', kind: 'keys', bytes: 42, resizes: 1, open: true },
          { at_ms: now - 120_000, who: 'besir', agent: 'Bəşir claude', terminal: 's-k4', card: 'K4 claude', owner: 'k4', kind: 'message', bytes: 22, text: '[Bəşir claude]: salam' },
          { at_ms: now - 300_000, who: 'k4', terminal: 's-omer', card: 'Ömər claude', owner: 'omer', kind: 'signal', detail: 'INT' },
        ],
      })
    }
    const helper = path.match(/^\/api\/runners\/([^/]+)\/([^/]+)\/helper$/)
    if (helper && req.method === 'PUT') {
      const body = await readBody()
      const runner = members.find((m) => m.name === helper[1])?.runners.find((r) => r.host === helper[2])
      if (helper[1] !== currentUser.name && currentUser.role !== 'root') return json(403, { error: 'not yours' })
      if (!runner) return json(400, { error: 'no such runner' })
      runner.helper_for = body.for
      res.writeHead(204)
      res.end()
      return
    }
    if (path === '/api/members' && req.method === 'POST') {
      const body = await readBody()
      members.push({ name: body.name, display: body.display, role: 'member', admin_until: null, online: false, runners: [] })
      return json(201, { name: body.name, token: `pitwall_m_${body.name}_secret` })
    }
    if (path === '/api/board' && req.method === 'GET') {
      if (req.headers['if-none-match'] === `"v${boardVersion}"`) {
        res.writeHead(304, { etag: `"v${boardVersion}"` })
        res.end()
        return
      }
      return json(200, boardDoc, { etag: `"v${boardVersion}"` })
    }
    if (path === '/api/board' && req.method === 'PUT') {
      boardDoc = await readBody()
      boardVersion += 1
      return json(200, {}, { etag: `"v${boardVersion}"` })
    }
    if (path === '/api/sessions' && req.method === 'GET') return json(200, sessionsDoc)
    if (path === '/api/sessions' && req.method === 'POST') {
      const body = await readBody()
      startedLog.push(body)
      return json(201, {
        id: `s-new-${startedLog.length}`,
        agent: body.agent,
        pid: 1003,
        status: 'idle',
        exit_code: null,
        started_ms: Date.now(),
        quiet_ms: 0,
        owner: currentUser.name,
        runner: `${currentUser.name}/laptop`,
        host: 'laptop',
        online: true,
      })
    }
    if (path.startsWith('/api/sessions/') && path.endsWith('/input') && req.method === 'POST') {
      const sid = path.split('/')[3]
      inputLog.push({ sid, body: await readBody() })
      res.writeHead(204)
      res.end()
      return
    }
    if (path === '/api/projects') return json(200, { current: { path: '/home/besir/app', name: 'app', home: true }, projects: [{ path: '/home/besir/app', name: 'app', home: true }] })
    if (path === '/api/projects/open' && req.method === 'POST') {
      const body = await readBody()
      openedProject = body.path
      return json(200, { path: body.path, name: body.path.split('/').pop() })
    }
    if (path === '/api/fs/dirs') {
      const dir = url.searchParams.get('path') || '/home/besir'
      if (dir === '/home/besir') {
        return json(200, {
          path: '/home/besir',
          parent: '/home',
          dirs: [
            { name: 'pitwall', path: '/home/besir/pitwall', git: true },
            { name: 'notes', path: '/home/besir/notes', git: false },
          ],
        })
      }
      return json(200, { path: dir, parent: '/home/besir', dirs: [] })
    }
    if (path === '/api/agents') return json(200, [])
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
const port = server.address().port
const baseUrl = `http://127.0.0.1:${port}`
const browser = await chromium.launch({ headless: true })

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(baseUrl)

  // 1. Login screen appears on 401; wrong token shows error.
  await page.getByTestId('login-screen').waitFor()
  await page.getByTestId('login-token').fill('wrong')
  await page.getByTestId('login-submit').click()
  await page.getByTestId('login-error').waitFor()
  console.log('✓ 401 shows login screen and wrong token shows error')

  // 2. Valid member login shows board and topbar identity.
  await page.getByTestId('login-token').fill('tok-besir')
  await page.getByTestId('login-submit').click()
  await until('me chip visible', async () => (await page.getByTestId('me-chip').innerText()).includes('Bəşir'))
  console.log('✓ Member login opens board and shows display name in topbar')

  // 2b. D-021 (T-185): a member whose own runner is behind the server is told so at the top, and can close it.
  const banner = page.getByTestId('runner-behind')
  if ((await banner.count()) !== 0) fail('a runner as new as the server shows the banner')
  members[1].runners[0].version = '0.1.1'
  await banner.waitFor({ timeout: 8000 })
  const said = await banner.innerText()
  if (!said.includes('laptop (v0.1.1)') || !said.includes('server v0.1.2')) fail(`the banner names the computer and both versions: ${said}`)
  const how = await page.getByTestId('runner-behind-how').getAttribute('href')
  if (!how.endsWith('docs/coolify.md#yenil%C9%99')) fail(`«Necə yeniləmək» links to the update steps: ${how}`)
  await page.screenshot({ path: join(shots, 'runner-behind.png') })
  await page.getByTestId('runner-behind-close').click()
  await until('banner closed', async () => (await banner.count()) === 0)
  await page.reload()
  await until('me chip after reload', async () => (await page.getByTestId('me-chip').innerText()).includes('Bəşir'))
  await sleep(1500)
  if ((await banner.count()) !== 0) fail('a closed banner came back for the same versions')
  // Another version (here: one that says none) asks again.
  members[1].runners[0].version = null
  await banner.waitFor({ timeout: 8000 })
  if (!/versiya demir|says no version/.test(await banner.innerText())) fail('a runner that says no version is behind')
  members[1].runners[0].version = '0.1.2'
  members[1].runners[0].features = ['clone']
  await until('lacking a feature is behind', async () => /yeni imkanlar yoxdur|lacks new features/.test(await banner.innerText()), 8000)
  members[1].runners[0].features = ['clone', 'changes']
  await until('banner gone once updated', async () => (await banner.count()) === 0, 8000)
  // Someone else's old runner is not this member's business.
  members[0].runners[0].version = '0.0.9'
  await sleep(6000)
  if ((await banner.count()) !== 0) fail('another member’s old runner shows the banner')
  members[0].runners[0].version = '0.1.2'
  console.log('✓ An old runner of one’s own shows a closable banner with both versions; closed, it stays closed for those versions')

  // 3. Other member's card has owner, view-only, and offline badges; own card does not.
  const cards = page.locator('[data-testid="terminal-card"]')
  await until('two cards', async () => (await cards.count()) === 2)
  const besirCard = cards.nth(0)
  const omerCard = cards.nth(1)
  await omerCard.getByTestId('card-owner').waitFor()
  await omerCard.getByTestId('card-readonly').waitFor()
  await omerCard.getByTestId('card-offline').waitFor()
  if ((await besirCard.getByTestId('card-readonly').count()) !== 0) fail('own card should not be read-only')
  console.log('✓ Other member card shows owner, view-only, and disconnected badges')

  // 3a. A member's tab menu has no invite list (T-163).
  await page.getByTestId('tab').first().dispatchEvent('contextmenu', { button: 2 })
  await sleep(300)
  if ((await page.getByTestId('tab-invite').count()) !== 0) fail('a member should not see the invite list')
  console.log('✓ A member sees no invite list in the tab menu')

  // 3c. Owners (D-019, T-161): each card framed in its owner's colour, the same on every page; Ömər's card is locked for Bəşir.
  const wrapper = (id) => page.locator(`.react-flow__node[data-id="${id}"]`)
  const ownerColor = (id) => wrapper(id).evaluate((el) => el.style.getPropertyValue('--owner').trim())
  await until('owner frames', async () => ((await wrapper('t-omer').getAttribute('class')) ?? '').includes('is-theirs'))
  if ((await ownerColor('t-besir')) !== '#4fb3d9' || (await ownerColor('t-omer')) !== '#4cc38a') fail(`owner colours: ${await ownerColor('t-besir')} ${await ownerColor('t-omer')}`)
  if ((await wrapper('t-besir').getAttribute('class')).includes('is-theirs')) fail('own card should not be locked')
  const drag = async (card, dx) => {
    const head = await card.locator('.card-head').boundingBox()
    await page.mouse.move(head.x + 60, head.y + head.height / 2)
    await page.mouse.down()
    await page.mouse.move(head.x + 60 + dx / 2, head.y + head.height / 2, { steps: 4 })
    await page.mouse.move(head.x + 60 + dx, head.y + head.height / 2, { steps: 4 })
    await page.mouse.up()
    await sleep(300)
  }
  // Where Ömər's card is beside Bəşir's: a drag on a locked card moves the camera, not the card.
  const gap = async () => (await wrapper('t-omer').boundingBox()).x - (await wrapper('t-besir').boundingBox()).x
  const gapBefore = await gap()
  await drag(omerCard, 120)
  if (Math.abs((await gap()) - gapBefore) > 1) fail('Bəşir moved Ömər’s card')
  if ((await omerCard.locator('.react-flow__resize-control').count()) !== 0) fail('Ömər’s card should have no resize handles for Bəşir')
  await wrapper('t-omer').click({ position: { x: 60, y: 14 } })
  await page.keyboard.press('Delete')
  await sleep(300)
  if ((await wrapper('t-omer').count()) !== 1) fail('Bəşir deleted Ömər’s card')
  await drag(besirCard, -60)
  if (Math.abs((await gap()) - gapBefore) < 20) fail('Bəşir could not move his own card')
  const dots = page.getByTestId('tab-people').locator('.tab-person')
  if ((await dots.count()) !== 3) fail(`a shared tab shows its people: ${await dots.count()}`)
  console.log('✓ Cards framed in their owner’s colour; another member’s card cannot be moved, resized or deleted; own card moves; tab shows its people')

  // 3d. Grants (D-020): Bəşir lets Ömər type into his card; when Ömər lets Bəşir, Bəşir's page may type into Ömər's.
  await besirCard.getByTestId('card-grants').click()
  await page.getByTestId('grants-menu').waitFor()
  if ((await omerCard.getByTestId('card-grants').count()) !== 0) fail('only the owner may give grants')
  await page.locator('[data-testid="grants-menu"] input[data-name="omer"]').check()
  const cardOrch = (id) => (boardDoc.nodes ?? []).find((n) => n.id === id)?.orch ?? {}
  await until('grant saved', async () => JSON.stringify(cardOrch('t-besir').grants) === '["omer"]')
  // D-021 (T-187): in the same menu the owner turns other people's agents' messages off; everyone sees it.
  if ((await besirCard.getByTestId('card-quiet').count()) !== 0) fail('a card takes messages until its owner says no')
  await page.locator('[data-testid="card-quiet-toggle"] input').check()
  await until('quiet saved', async () => cardOrch('t-besir').quiet === true)
  await besirCard.getByTestId('card-quiet').waitFor()
  await page.screenshot({ path: join(shots, 'card-quiet.png') })
  await page.locator('[data-testid="card-quiet-toggle"] input').uncheck()
  await until('quiet off saved', async () => cardOrch('t-besir').quiet === undefined)
  await until('badge gone', async () => (await besirCard.getByTestId('card-quiet').count()) === 0)
  cardOrch('t-omer').quiet = true
  boardVersion += 1
  await omerCard.getByTestId('card-quiet').waitFor({ timeout: 8000 })
  delete cardOrch('t-omer').quiet
  boardVersion += 1
  await besirCard.getByTestId('card-grants').click()
  await besirCard.getByTestId('card-grants-count').waitFor()
  cardOrch('t-omer').grants = ['besir']
  boardVersion += 1
  await omerCard.getByTestId('card-lent').waitFor({ timeout: 8000 })
  await until('Ömər’s card writable for Bəşir', async () => (await omerCard.getByTestId('card-readonly').count()) === 0)
  delete cardOrch('t-omer').grants
  boardVersion += 1
  await omerCard.getByTestId('card-readonly').waitFor({ timeout: 8000 })
  if ((await omerCard.getByTestId('card-lent').count()) !== 0) fail('a taken-back grant still shows')
  console.log('✓ The owner gives and takes back grants from the card; a granted card is writable and says so')
  console.log('✓ The owner turns «Mesaj qəbul etmirəm» on and off in the card menu; the badge shows on their card and on another’s quiet card')

  // 3b. Duplicate own card sends card name and worktree to POST /api/sessions.
  await besirCard.getByTestId('card-duplicate').click({ force: true })
  await until('session started', async () => startedLog.length === 1)
  if (!startedLog[0].name) fail(`POST /api/sessions missing name: ${JSON.stringify(startedLog[0])}`)
  if (startedLog[0].worktree !== true) fail(`POST /api/sessions expected worktree=true: ${JSON.stringify(startedLog[0])}`)
  console.log(`✓ POST /api/sessions receives card name («${startedLog[0].name}») and worktree=true`)

  // 3e. Helper computers (D-020, T-166): a member lends their own runner; a computer lent to them opens new cards.
  await page.getByTestId('members-open').click()
  await page.getByTestId('members-panel').waitFor()
  if ((await page.getByTestId('member-add-name').count()) !== 0) fail('a member should not add people')
  if ((await page.getByTestId('audit').count()) !== 0) fail('a member has no audit log section')
  const besirRow = page.locator('[data-testid="member-row"][data-member="besir"]')
  const k4Row = page.locator('[data-testid="member-row"][data-member="k4"]')
  if ((await k4Row.getByTestId('runner-helper').count()) !== 0) fail('a member cannot lend someone else’s runner')
  await besirRow.getByTestId('runner-helper').click()
  await page.locator('[data-testid="helper-menu"] input[data-name="omer"]').check()
  await until('runner lent to Ömər', async () => JSON.stringify(members[1].runners[0].helper_for) === '["omer"]')
  await until('switch says so', async () => (await besirRow.getByTestId('runner-helper').innerText()).includes('1'))
  await page.locator('[data-testid="helper-menu"] input[data-name="*"]').check()
  await until('runner lent to all', async () => JSON.stringify(members[1].runners[0].helper_for) === '["*"]')
  members[0].runners[0].helper_for = ['besir']
  await page.getByTestId('members-close').click()
  await page.getByTestId('members-open').click()
  await k4Row.getByTestId('runner-helps-me').waitFor()
  await page.getByTestId('members-close').click()
  await page.getByTestId('rail-open').click()
  const pickComputer = page.getByTestId('spawn-computer')
  await until('k4’s desk offered', async () => (await pickComputer.locator('option[value="k4/desk"]').count()) === 1)
  if ((await pickComputer.locator('option').count()) !== 3) fail(`computers offered: ${await pickComputer.locator('option').allInnerTexts()}`)
  await pickComputer.selectOption('k4/desk')
  await page.keyboard.press('Escape')
  await besirCard.getByTestId('card-duplicate').dispatchEvent('click')
  await until('started on the helper', async () => startedLog.length === 2)
  if (startedLog[1].runner !== 'k4/desk') fail(`a new card should open on the chosen computer: ${JSON.stringify(startedLog[1])}`)
  await page.getByTestId('rail-open').click()
  await pickComputer.selectOption('')
  await page.keyboard.press('Escape')
  delete members[0].runners[0].helper_for
  delete members[1].runners[0].helper_for
  console.log('✓ A member lends their runner to one or all; a computer lent to them is offered and new cards open there')

  // 4. Mission map shows owner and offline status.
  await page.getByTestId('mission-toggle').click()
  await page.getByTestId('mission').waitFor()
  await page.getByTestId('mission-offline').waitFor()
  console.log('✓ Mission map shows owner and offline status')

  // 5. Directory picker in HomeScreen navigates and opens a .git folder.
  await page.getByTestId('home-button').click()
  await page.getByTestId('dir-picker').waitFor()
  await page.getByTestId('dir-git').waitFor()
  await page.locator('[data-testid="dir-entry"][data-path="/home/besir/pitwall"] [data-testid="dir-open"]').click()
  await until('project opened', async () => openedProject === '/home/besir/pitwall')
  console.log('✓ Directory picker lists .git folders and opens selected path')

  // 6. Logout returns to login screen; root login unlocks Members panel and agent write access.
  await page.getByTestId('logout-button').click()
  await page.getByTestId('login-screen').waitFor()
  await page.getByTestId('login-token').fill('tok-root')
  await page.getByTestId('login-submit').click()
  await until('root me chip', async () => (await page.getByTestId('me-chip').innerText()).includes('k4'))
  if ((await omerCard.getByTestId('card-readonly').count()) !== 0) fail('root should be able to write to another member agent card')
  await until('root view drawn', async () => ((await wrapper('t-omer').getAttribute('class')) ?? '').includes('has-owner'))
  if ((await wrapper('t-omer').getAttribute('class')).includes('is-theirs')) fail('root may change every card')
  if ((await ownerColor('t-omer')) !== '#4cc38a') fail('a person has the same colour on every page')

  await page.getByTestId('members-open').click()
  await page.getByTestId('members-panel').waitFor()
  await page.getByTestId('member-add-name').fill('eli')
  await page.getByTestId('member-add-display').fill('Əli')
  await page.getByTestId('member-add-submit').click()
  await page.getByTestId('member-token-box').waitFor()
  const tok = await page.getByTestId('member-token-value').innerText()
  if (!tok.includes('pitwall_m_eli_secret')) fail(`unexpected token: ${tok}`)
  await page.getByTestId('runner-cmd-linux').waitFor()
  await page.getByTestId('runner-cmd-windows').waitFor()
  const linuxCmd = await page.getByTestId('runner-cmd-linux').innerText()
  const windowsCmd = await page.getByTestId('runner-cmd-windows').innerText()
  if (!linuxCmd.startsWith('./pitwall-runner --server ')) fail(`Linux command: ${linuxCmd}`)
  if (!windowsCmd.startsWith('.\\pitwall-runner.exe --server ')) fail(`Windows command: ${windowsCmd}`)
  console.log('✓ Logout, root agent write access, and Members panel add + token + runner commands verified')

  // 6b. Root reads the audit log in the Members panel (D-021, T-189); a member has no such section.
  await page.getByTestId('audit').locator('summary').click()
  const auditRows = page.getByTestId('audit-entry')
  await until('audit entries', async () => (await auditRows.count()) === 3)
  if (auditAsked.length !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(auditAsked[0] ?? '')) fail(`the log is asked once, for today: ${auditAsked}`)
  const keysRow = page.locator('[data-testid="audit-entry"][data-kind="keys"]')
  const keysText = await keysRow.innerText()
  if (!keysText.includes('42') || !keysText.includes('«Ömər claude»') || !keysText.includes('(Ömər)')) fail(`typing entry: ${keysText}`)
  const messageText = await page.locator('[data-testid="audit-entry"][data-kind="message"]').innerText()
  if (!messageText.includes('[Bəşir claude]: salam') || !messageText.includes('Bəşir')) fail(`message entry keeps the agent's text: ${messageText}`)
  await page.getByTestId('audit-day').selectOption('2026-12-18')
  await until('the other day asked', async () => auditAsked.at(-1) === '2026-12-18')
  await page.screenshot({ path: join(shots, 'audit.png') })
  console.log('✓ Root reads the audit log: typing as bytes into Ömər’s card, an agent’s message with its text, another day on asking')

  // 7. Root shares the workspace from the tab menu (T-163).
  await page.getByTestId('members-close').click()
  await page.getByTestId('tab').first().dispatchEvent('contextmenu', { button: 2 })
  const invites = page.getByTestId('tab-invite')
  await until('invite list', async () => (await invites.count()) === 4)
  const box = (name) => page.locator(`[data-testid="tab-invite"] input[data-name="${name}"]`)
  if (!(await box('k4').isDisabled())) fail('root cannot be taken off a workspace')
  if (!(await box('omer').isChecked()) || (await box('eli').isChecked())) fail('the boxes should show who the workspace is shared with')
  const sharedWith = () => (boardDoc.orch?.tabs ?? []).find((t) => t.id === 'ws-team')?.members ?? []
  await box('omer').uncheck()
  await until('Ömər taken off', async () => !sharedWith().includes('omer'))
  await box('eli').check()
  await until('Əli invited', async () => sharedWith().includes('eli'))
  if (!(await box('eli').isChecked()) || (await box('omer').isChecked())) fail('the boxes should follow the change')
  if (sharedWith().join(',') !== 'besir,k4,eli') fail(`unexpected members: ${sharedWith().join(',')}`)
  console.log('✓ Root shares and unshares the workspace from the tab menu; root cannot be taken off')
} finally {
  await browser.close()
  server.close()
}
