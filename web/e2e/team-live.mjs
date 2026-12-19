// End-to-end check of server mode (T-154): a real `pitwall serve` in server
// mode, two real `pitwall-runner`s (members besir and omer) and the root, all
// on this computer. It checks who sees and who may type into which terminal,
// a merged workspace, a runner that drops and comes back, a server restart
// that the terminals outlive, a card in its own git worktree, and the agent's
// identity on the task tools (`claude@besir`), what a card changed in its
// worktree (T-171). The «claude» here is a script
// that runs a shell, so no real CLI or account is used.
//
//   cargo build -p pitwall-cli -p pitwall-runner && npm --prefix web run build && node web/e2e/team-live.mjs

import { spawn, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { fail, root, sleep, until } from './harness.mjs'

const port = Number(process.env.ORCH_E2E_PORT ?? 7796)
const url = `http://127.0.0.1:${port}`
const pitwall = join(root, 'target/debug/pitwall')
const runnerBin = join(root, 'target/debug/pitwall-runner')
for (const bin of [pitwall, runnerBin]) if (!existsSync(bin)) fail(`${bin} is missing: cargo build -p pitwall-cli -p pitwall-runner`)

const work = mkdtempSync(join(tmpdir(), 'orch-e2e-team-live-'))
const data = join(work, 'data')
const rootToken = randomBytes(32).toString('hex')
const children = new Set()
const step = (what) => console.log(`  ✓ ${what}`)

/** A git repo with one commit, as a member's project. */
function repo(name) {
  const dir = join(work, name)
  mkdirSync(dir, { recursive: true })
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 'e2e', GIT_AUTHOR_EMAIL: 'e2e@example.invalid', GIT_COMMITTER_NAME: 'e2e', GIT_COMMITTER_EMAIL: 'e2e@example.invalid' } })
  git('init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'README.md'), `# ${name}\n`)
  git('add', '.')
  git('commit', '-q', '-m', 'start')
  return dir
}

// The stand-in for the claude CLI: a plain shell, found first on the runners' PATH.
const bin = join(work, 'bin')
mkdirSync(bin)
writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexec /bin/bash --noprofile --norc -i\n')
chmodSync(join(bin, 'claude'), 0o755)

function start(cmd, args, env, label) {
  const child = spawn(cmd, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  child.stdout.on('data', (b) => (log += b))
  child.stderr.on('data', (b) => (log += b))
  child.log = () => log
  child.label = label
  children.add(child)
  child.on('exit', () => children.delete(child))
  return child
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise((resolve) => child.once('exit', resolve))
  child.kill('SIGINT')
  await Promise.race([gone, sleep(5000)])
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL')
    await gone
  }
}

const serverEnv = { PITWALL_ROOT: 'k4', PITWALL_ROOT_TOKEN: rootToken, HOME: join(work, 'home-server'), RUST_LOG: 'info' }
mkdirSync(serverEnv.HOME)
const serve = () => start(pitwall, ['serve', '--public-url', url, '--data', data, '--listen', `127.0.0.1:${port}`], serverEnv, 'server')

/** One request with a member's token; resolves to `{status, body}`. */
async function call(token, method, path, body, headers = {}) {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  let parsed = text
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {}
  return { status: response.status, body: parsed, headers: response.headers }
}

async function ok(token, method, path, body) {
  const reply = await call(token, method, path, body)
  if (reply.status >= 300) fail(`${method} ${path}: ${reply.status} ${JSON.stringify(reply.body)}`)
  return reply.body
}

async function expectStatus(want, token, method, path, body) {
  const reply = await call(token, method, path, body)
  if (reply.status !== want) fail(`${method} ${path}: wanted ${want}, got ${reply.status} ${JSON.stringify(reply.body)}`)
}

const screen = async (token, id) => (await ok(token, 'GET', `/api/sessions/${encodeURIComponent(id)}/screen?lines=60`)).text ?? ''
const type = (token, id, text) => ok(token, 'POST', `/api/sessions/${encodeURIComponent(id)}/input`, { text, enter: true })
const sees = async (token) => (await ok(token, 'GET', '/api/sessions')).map((s) => s.id)

/** Calls one MCP tool with a session token, as an agent in that terminal would. */
async function mcp(token, tool, args) {
  const post = async (message, session) => {
    const response = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, ...(session ? { 'mcp-session-id': session } : {}) },
      body: JSON.stringify(message),
    })
    const text = await response.text()
    if (!response.ok) fail(`mcp ${tool}: ${response.status} ${text}`)
    const messages = text.split('\n').filter((l) => l.startsWith('data:') && l.slice(5).trim()).map((l) => JSON.parse(l.slice(5)))
    if (messages.length === 0 && text.trim().startsWith('{')) messages.push(JSON.parse(text))
    return { session: response.headers.get('mcp-session-id') ?? session, messages }
  }
  const { session } = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'team-live', version: '0' } } })
  await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, session)
  const { messages } = await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args } }, session)
  const reply = messages.find((m) => m.id === 2)
  const text = reply?.result?.content?.map((c) => c.text).join('\n') ?? ''
  if (!reply || reply.error || reply.result?.isError) fail(`mcp ${tool}: ${JSON.stringify(reply?.error) ?? text}`)
  return text
}

function runner(token, host) {
  const home = join(work, `home-${host}`)
  mkdirSync(home, { recursive: true })
  return start(runnerBin, ['--server', url, '--host', host], { HOME: home, PATH: `${bin}:${process.env.PATH}`, SHELL: '/bin/bash', PITWALL_RUNNER_TOKEN: token }, `runner ${host}`)
}

const online = async (name) => {
  const members = await ok(rootToken, 'GET', '/api/members')
  const member = members.find((m) => m.name === name)
  return member?.online && member.runners.length > 0
}

console.log('team-live:')
let server
try {
  server = serve()
  await until('the server answers', async () => (await call(rootToken, 'GET', '/api/me').catch(() => ({ status: 0 }))).status === 200, 30000)
  const me = await ok(rootToken, 'GET', '/api/me')
  if (me.mode !== 'server' || me.role !== 'root' || me.name !== 'k4') fail(`root is ${JSON.stringify(me)}`)
  await expectStatus(401, 'pitwall_m_wrong', 'GET', '/api/sessions')
  const foreign = await call(rootToken, 'GET', '/api/sessions', undefined, { origin: 'https://evil.example' })
  if (foreign.status !== 403) fail(`a foreign Origin got ${foreign.status}`)
  step('server mode: root signs in, a wrong token gets 401, a foreign Origin 403')

  const besir = (await ok(rootToken, 'POST', '/api/members', { name: 'besir', display: 'Bəşir' })).token
  const omer = (await ok(rootToken, 'POST', '/api/members', { name: 'omer', display: 'Ömər' })).token
  if (!besir?.startsWith('pitwall_m_') || !omer?.startsWith('pitwall_m_')) fail('member tokens are not pitwall_m_…')
  const team = readFileSync(join(data, 'team.json'), 'utf8')
  if (team.includes(besir) || team.includes(omer) || team.includes(rootToken)) fail('team.json holds a token in clear')
  step('root adds Bəşir and Ömər; team.json keeps hashes only')

  await expectStatus(409, besir, 'POST', '/api/sessions', { agent: 'shell', cols: 100, rows: 30 })
  let besirRunner = runner(besir, 'besir-pc')
  let omerRunner = runner(omer, 'omer-pc')
  await until('both runners online', async () => (await online('besir')) && (await online('omer')), 20000)
  step('without a runner a terminal gets 409; both runners connect')

  const besirRepo = repo('besir-app')
  const omerRepo = repo('omer-app')
  const b1 = await ok(besir, 'POST', '/api/sessions', { agent: 'shell', cols: 100, rows: 30, cwd: besirRepo, name: 'shell 1', worktree: false })
  const o1 = await ok(omer, 'POST', '/api/sessions', { agent: 'shell', cols: 100, rows: 30, cwd: omerRepo, name: 'shell 1', worktree: false })
  if (b1.owner !== 'besir' || o1.owner !== 'omer') fail(`owners: ${b1.owner}, ${o1.owner}`)
  if (!b1.runner?.startsWith('besir/')) fail(`Bəşir's terminal is on ${b1.runner}`)
  await type(besir, b1.id, 'echo hi-$((40+2)) in $(pwd)')
  await until('Bəşir sees the output', async () => (await screen(besir, b1.id)).includes(`hi-42 in ${besirRepo}`))
  step('each member opens a shell on their own computer, in their folder')

  const bSees = await sees(besir)
  const oSees = await sees(omer)
  const rSees = await sees(rootToken)
  if (!bSees.includes(b1.id) || bSees.includes(o1.id)) fail(`Bəşir sees ${bSees}`)
  if (!oSees.includes(o1.id) || oSees.includes(b1.id)) fail(`Ömər sees ${oSees}`)
  if (!rSees.includes(b1.id) || !rSees.includes(o1.id)) fail(`root sees ${rSees}`)
  // A terminal Bəşir cannot see does not exist for that member: 404, not 403.
  await expectStatus(404, besir, 'POST', `/api/sessions/${o1.id}/input`, { text: 'echo no', enter: true })
  await expectStatus(403, rootToken, 'POST', `/api/sessions/${o1.id}/input`, { text: 'echo no', enter: true })
  step('each member sees only their own terminals (another\'s is 404), root sees all; root cannot type into a member\'s shell (403)')

  const c1 = await ok(besir, 'POST', '/api/sessions', { agent: 'claude', cols: 100, rows: 30, cwd: besirRepo, name: 'claude 1', worktree: true })
  const tokenFile = join(work, 'session-token')
  await type(besir, c1.id, `printf %s "$PITWALL_TOKEN" > ${tokenFile}; echo at=$(pwd) on=$(git branch --show-current) url=$PITWALL_URL`)
  const shown = await until('the agent card reports its folder', async () => {
    const text = await screen(besir, c1.id)
    return /at=\S+ on=\S+ url=\S+/.exec(text)?.[0]
  })
  if (!shown.includes(`at=${besirRepo}/.pitwall/worktrees/`)) fail(`the agent is not in its own worktree: ${shown}`)
  if (!shown.includes('on=pitwall/besir/')) fail(`the agent's branch: ${shown}`)
  if (!shown.includes(`url=${url}/mcp`)) fail(`PITWALL_URL: ${shown}`)
  const branchHere = execFileSync('git', ['branch', '--show-current'], { cwd: besirRepo }).toString().trim()
  if (branchHere !== 'main') fail(`the member's own checkout moved to ${branchHere}`)
  await type(rootToken, c1.id, 'echo root-was-here')
  await until('root typed into Bəşir\'s agent', async () => (await screen(besir, c1.id)).includes('\nroot-was-here'))
  step('an agent card runs in its own worktree on pitwall/besir/…; root may type into an agent card')

  // What the card changed (T-171): its runner reads the worktree with git.
  const changesOf = (token) => call(token, 'GET', `/api/sessions/${encodeURIComponent(c1.id)}/changes`)
  const fresh = await changesOf(besir)
  if (fresh.status !== 200) fail(`changes: ${fresh.status} ${JSON.stringify(fresh.body)}`)
  if (!fresh.body.branch?.startsWith('pitwall/besir/') || fresh.body.base?.name !== 'main' || fresh.body.base.ahead !== 0 || fresh.body.files.length !== 0) fail(`a fresh card's changes: ${JSON.stringify(fresh.body)}`)
  await type(besir, c1.id, 'echo salam > qeyd.md && git add qeyd.md && git -c user.name=e2e -c user.email=e2e@example.invalid commit -qm "Kart: qeyd" && echo deyisdi >> README.md && echo committed-$((40+2))')
  await until('the card committed', async () => (await screen(besir, c1.id)).includes('\ncommitted-42'))
  const worked = (await changesOf(besir)).body
  const readme = worked.files?.find((f) => f.path === 'README.md')
  if (worked.base?.ahead !== 1 || worked.commits?.[0]?.subject !== 'Kart: qeyd' || !worked.commits_own || readme?.status !== 'modified' || readme.added !== 1) fail(`the card's changes after work: ${JSON.stringify(worked)}`)
  if ((await changesOf(rootToken)).status !== 200) fail('root does not see the card\'s changes')
  await expectStatus(404, omer, 'GET', `/api/sessions/${encodeURIComponent(c1.id)}/changes`)
  step('the card\'s changes: its branch is 1 ahead of main with its own commit and README.md +1; root sees them, Ömər (another workspace) gets 404')

  const sessionToken = await until('the session token file', async () => existsSync(tokenFile) && readFileSync(tokenFile, 'utf8'))
  if (!sessionToken.startsWith('pitwall_s_')) fail('the agent got no session token')
  await expectStatus(401, sessionToken, 'GET', '/api/sessions')
  const created = await mcp(sessionToken, 'create_task', {
    title: 'team-live check',
    role: 'backend',
    files: ['README.md'],
    task: 'nothing',
    criteria: ['nothing'],
    context: 'e2e',
  })
  const id = /T-\d{3}/.exec(created)?.[0] ?? fail(`create_task said: ${created}`)
  const claimed = await mcp(sessionToken, 'claim_task', { id })
  if (!claimed.includes('claimed_by: claude@besir')) fail(`claim_task: ${claimed.slice(0, 400)}`)
  step(`the agent is claude@besir on the task tools (${id}); its token does not open /api`)

  const board = await call(rootToken, 'GET', '/api/board')
  const tabs = board.body?.orch?.tabs ?? fail('the board has no tabs')
  const tabOf = (name) => tabs.find((t) => t.members?.length === 1 && t.members[0] === name) ?? fail(`no workspace of ${name}: ${JSON.stringify(tabs)}`)
  const merged = structuredClone(board.body)
  merged.orch.tabs = merged.orch.tabs.map((t) => (t.id === tabOf('besir').id ? { ...t, members: ['besir', 'omer'] } : t))
  const put = await call(rootToken, 'PUT', '/api/board', merged, { 'if-match': board.headers.get('etag') })
  if (put.status >= 300) fail(`root's merge: ${put.status} ${JSON.stringify(put.body)}`)
  await until('Bəşir sees Ömər\'s terminal after the merge', async () => (await sees(besir)).includes(o1.id))
  await expectStatus(403, besir, 'POST', `/api/sessions/${o1.id}/input`, { text: 'echo no', enter: true })
  step('root merges the workspaces: Bəşir now sees Ömər\'s terminal, and still cannot type into it')

  await stop(omerRunner)
  await until('Ömər is offline and the terminal is not shown as running', async () => {
    const o = (await ok(rootToken, 'GET', '/api/sessions')).find((s) => s.id === o1.id)
    return !(await online('omer')) && (!o || o.online === false || o.status === 'exited')
  }, 20000)
  const dropped = await call(omer, 'POST', `/api/sessions/${o1.id}/input`, { text: 'echo no', enter: true })
  if (dropped.status < 400) fail(`typing into a terminal whose runner is gone answered ${dropped.status}`)
  omerRunner = runner(omer, 'omer-pc')
  await until('Ömər online again', () => online('omer'), 20000)
  step(`a runner that stops: its terminal is no longer shown running, input gets ${dropped.status}; the member comes back online`)

  await stop(server)
  await sleep(1500)
  server = serve()
  await until('the server is back', async () => (await call(rootToken, 'GET', '/api/me').catch(() => ({ status: 0 }))).status === 200, 30000)
  await until('Bəşir\'s runner reconnects', () => online('besir'), 40000)
  await until('Bəşir\'s shell is known again', async () => (await sees(besir)).includes(b1.id), 20000)
  await until('its screen is replayed', async () => (await screen(besir, b1.id)).includes(`hi-42 in ${besirRepo}`), 20000)
  await type(besir, b1.id, 'echo again-$((3+4))')
  await until('the shell still runs after the restart', async () => (await screen(besir, b1.id)).includes('\nagain-7'), 20000)
  const after = await mcp(sessionToken, 'get_task', { id })
  if (!after.includes('claude@besir')) fail('the session token stopped working after the restart')
  step('the server restarts: the runner reconnects, the terminal keeps its screen and runs on, the agent keeps its tools')

  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.goto(url)
    await page.getByTestId('login-screen').waitFor()
    await page.getByTestId('login-token').fill('pitwall_m_wrong')
    await page.getByTestId('login-submit').click()
    await page.getByTestId('login-error').waitFor()
    await page.getByTestId('login-token').fill(besir)
    await page.getByTestId('login-submit').click()
    await until('the board opens for Bəşir', async () => (await page.getByTestId('login-screen').count()) === 0, 20000)
    const cookies = await page.context().cookies()
    const cookie = cookies.find((c) => c.name === 'pitwall') ?? fail('no pitwall cookie')
    if (!cookie.httpOnly || cookie.sameSite !== 'Strict') fail(`cookie flags: ${JSON.stringify(cookie)}`)
    step('in a browser: the login screen refuses a wrong token, Bəşir signs in with an HttpOnly cookie')
  } finally {
    await browser.close()
  }
  console.log('  ok')
} catch (err) {
  console.error(`  FAILED: ${err.message}`)
  for (const child of children) console.error(`--- ${child.label} (last lines)\n${child.log().split('\n').slice(-25).join('\n')}`)
  process.exitCode = 1
} finally {
  for (const child of [...children]) await stop(child)
  if (!process.exitCode) rmSync(work, { recursive: true, force: true })
  else console.error(`  left for a look: ${work}`)
}
