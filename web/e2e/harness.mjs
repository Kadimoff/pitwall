// Shared by the browser checks: a throwaway `orch serve` and a Chromium page.
//
// Each check runs its own server on a spare port with its own board file, so
// the board you use is left alone. Needs a Chromium for Playwright
// (`npx playwright install chromium`). Screenshots go to $ORCH_E2E_SHOTS.

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

export const root = new URL('../..', import.meta.url).pathname

/** Whether something listens on 127.0.0.1:`port` already (S-104). */
function portTaken(port) {
  return new Promise((resolve) => {
    const probe = createServer()
    probe.once('error', (error) => resolve(error.code === 'EADDRINUSE'))
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(false)))
  })
}
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** The newest modification time under `dir` (files whose path passes `keep`), 0 if none. */
function newest(dir, keep = () => true) {
  let latest = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'target' || entry.name.startsWith('.')) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) latest = Math.max(latest, newest(path, keep))
    else if (keep(path)) latest = Math.max(latest, statSync(path).mtimeMs)
  }
  return latest
}

/**
 * Why the build under test is older than its source, or null (S-121): a check
 * run on a stale `web/dist` or `pitwall` binary tests code that is not there
 * any more, and a negative check «passes» for the wrong reason.
 * `ORCH_E2E_STALE_OK=1` skips it.
 */
export function staleBuild({ web = true } = {}) {
  if (process.env.ORCH_E2E_STALE_OK === '1') return null
  if (web) {
    const page = join(root, 'web/dist/index.html')
    if (!existsSync(page)) return 'web/dist is missing: run «npm --prefix web run build»'
    const built = statSync(page).mtimeMs
    const changed = Math.max(newest(join(root, 'web/src')), statSync(join(root, 'web/index.html')).mtimeMs)
    if (changed > built) return 'web/dist is older than web/src: run «npm --prefix web run build» (ORCH_E2E_STALE_OK=1 to run anyway)'
  }
  const binary = join(root, 'target/debug/pitwall')
  if (!existsSync(binary)) return 'target/debug/pitwall is missing: run «cargo build -p pitwall-cli»'
  const rust = Math.max(
    newest(join(root, 'crates'), (path) => path.endsWith('.rs') || path.endsWith('Cargo.toml')),
    statSync(join(root, 'Cargo.toml')).mtimeMs,
  )
  if (rust > statSync(binary).mtimeMs) return 'target/debug/pitwall is older than crates/: run «cargo build -p pitwall-cli» (ORCH_E2E_STALE_OK=1 to run anyway)'
  return null
}

export function fail(message) {
  throw new Error(message)
}

export async function until(what, check, timeout = 15000) {
  const end = Date.now() + timeout
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) fail(`timed out: ${what}`)
    await sleep(150)
  }
}

/**
 * Calls one tool on the server's `/mcp`, as an agent would. `session`: the
 * terminal it says it runs in (`X-Pitwall-Session`); `refused`: the tool is
 * expected to fail, and its text is returned instead of failing the test.
 */
async function mcpCall(url, token, tool, args, { session: terminal = null, refused = false } = {}) {
  const post = async (message, session) => {
    const response = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
        ...(session ? { 'mcp-session-id': session } : {}),
        ...(terminal ? { 'x-pitwall-session': terminal } : {}),
      },
      body: JSON.stringify(message),
    })
    const text = await response.text()
    if (!response.ok) fail(`mcp ${tool}: ${response.status} ${text}`)
    const messages = text
      .split('\n')
      .filter((line) => line.startsWith('data:') && line.slice(5).trim())
      .map((line) => JSON.parse(line.slice(5)))
    if (messages.length === 0 && text.trim().startsWith('{')) messages.push(JSON.parse(text))
    return { session: response.headers.get('mcp-session-id') ?? session, messages }
  }
  const client = { name: 'orch-e2e', version: '0' }
  const { session } = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: client } })
  await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, session)
  const { messages } = await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args } }, session)
  const reply = messages.find((m) => m.id === 2)
  const text = reply?.result?.content?.map((c) => c.text).join('\n') ?? ''
  const failed = !reply || reply.error || reply.result?.isError
  if (refused) {
    if (!failed) fail(`mcp ${tool} was expected to be refused, but answered: ${text}`)
    return text || JSON.stringify(reply?.error)
  }
  if (failed) fail(`mcp ${tool}: ${JSON.stringify(reply?.error) ?? text}`)
  return text
}

/**
 * Runs `body` against a fresh server and page; exits non-zero if it throws.
 * With `{ tasks: true }` the server gets an empty task folder and one agent,
 * `claude`, whose throwaway token `mcp(tool, args)` uses; `taskDir` is that folder.
 * With `{ boardText }` the board file starts with that text. `body` also gets
 * `consoleErrors`, every error the page logged.
 */
/**
 * Runs `body` against a fresh `orch serve` on `port`. `fakeAgents` names
 * agents to stand in for with a script that prints its arguments and then
 * runs a shell, so a test sees how the server starts them without a real CLI.
 * `webDir: null` passes no `--web-dir`: run in a `cwd` without `web/dist`,
 * the server serves the board built into the binary. `vault`: with `tasks`,
 * a project folder `pitwall init` made, whose task and journal folders are used.
 */
export async function scenario(
  name,
  port,
  body,
  { tasks = false, boardText = null, fakeAgents = [], cwd = root, env: extraEnv = {}, webDir = join(root, 'web/dist'), vault = null } = {},
) {
  const url = `http://127.0.0.1:${port}`
  // Another server there would answer for ours, and the scenario would fail far
  // from the cause (S-104: board ran against a hand-started server on 7790).
  if (await portTaken(port)) {
    console.log(`${name}:`)
    console.error(`  FAILED: port ${port} is taken: something else listens there (stop it or set ORCH_E2E_PORT)`)
    process.exitCode = 1
    return
  }
  const stale = staleBuild({ web: webDir === join(root, 'web/dist') })
  if (stale) {
    console.log(`${name}:`)
    console.error(`  FAILED: ${stale}`)
    process.exitCode = 1
    return
  }
  const work = mkdtempSync(join(tmpdir(), `orch-e2e-${name}-`))
  // Emptied first: a shot from an earlier run must not pass for one of this run (S-119).
  const shots = join(process.env.ORCH_E2E_SHOTS ?? join(tmpdir(), 'orch-e2e-shots'), name)
  rmSync(shots, { recursive: true, force: true })
  mkdirSync(shots, { recursive: true })
  const board = join(work, 'board.canvas')
  if (boardText) writeFileSync(board, boardText)
  const taskArgs = ['--tasks', join(work, 'no-tasks')]
  let token = ''
  let taskDir = null
  if (tasks) {
    token = randomBytes(24).toString('hex')
    taskDir = vault ? join(vault, 'obsidian/Tapşırıqlar') : join(work, 'tasks')
    const journalDir = vault ? join(vault, 'obsidian/Jurnal') : join(work, 'journal')
    if (!vault) {
      mkdirSync(taskDir)
      mkdirSync(journalDir)
    }
    writeFileSync(join(work, 'agents.yaml'), `agents:\n  claude: {roles: [planner, reviewer, backend, frontend], token: ${token}}\n`, { mode: 0o600 })
    taskArgs.splice(0, 2, '--tasks', taskDir, '--journal', journalDir, '--agents', join(work, 'agents.yaml'))
  }

  let env = process.env
  if (fakeAgents.length) {
    const bin = join(work, 'bin')
    mkdirSync(bin)
    for (const agent of fakeAgents) {
      writeFileSync(join(bin, agent), `#!/bin/sh\necho "fake ${agent} args:[$*]"\nexec sh\n`, { mode: 0o755 })
    }
    env = { ...process.env, PATH: `${bin}:${process.env.PATH}` }
  }
  // The CLIs' usage logs come from an empty folder, never the real home's
  // (they are large and private); a scenario may give its own.
  const usageHome = join(work, 'usage-home')
  mkdirSync(usageHome)
  // No Whisper unless a scenario brings its own (T-107): the server would find
  // one installed on this machine (~/.local/share/pitwall/whisper) otherwise.
  const noWhisper = join(work, 'no-whisper')
  mkdirSync(noWhisper)
  env = { ...env, ORCH_USAGE_HOME: usageHome, PITWALL_WHISPER_DIR: noWhisper, ...extraEnv }

  const server = spawn(
    join(root, 'target/debug/pitwall'),
    ['serve', '--local', '--port', String(port), '--board', board, ...taskArgs, ...(webDir ? ['--web-dir', webDir] : [])],
    { cwd, env, stdio: ['ignore', 'ignore', 'pipe'] },
  )
  let log = ''
  server.stderr.on('data', (chunk) => (log += chunk))
  let gone = null
  server.once('exit', (code, signal) => (gone = signal ?? `code ${code}`))

  const browser = await chromium.launch()
  // run.mjs ends a scenario that runs too long with SIGTERM (S-100): close the
  // browser and the server, as the end of a scenario does, then leave.
  const ended = async () => {
    console.error(`  FAILED: ended from outside (time limit?)`)
    if (log) console.error(log.split('\n').slice(-12).join('\n'))
    await browser.close().catch(() => {})
    server.kill('SIGINT')
    rmSync(work, { recursive: true, force: true })
    process.exit(1)
  }
  process.once('SIGTERM', ended)
  console.log(`${name}:`)
  try {
    await until('server', () => {
      if (gone) fail(`the server stopped (${gone})`)
      return fetch(`${url}/api/sessions`).then((r) => r.ok, () => false)
    })
    // The interface follows the browser's language once it is all translated (S-81): these checks read the Azerbaijani.
    const page = await browser.newPage({ viewport: { width: 1600, height: 960 }, locale: 'az-AZ' })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    // Everything the page logs as an error, network failures included.
    const consoleErrors = []
    page.on('console', (message) => message.type() === 'error' && consoleErrors.push(message.text()))
    const shot = (file) => page.screenshot({ path: join(shots, file) })
    const step = (text) => console.log(`  · ${text}`)
    await page.goto(url)
    const mcp = (tool, args, options) => mcpCall(url, token, tool, args, options)
    await body({ page, url, board, shot, step, mcp, consoleErrors, taskDir })
    if (errors.length) fail(`page errors: ${errors.join('; ')}`)
    console.log(`  ok — screenshots in ${shots}`)
  } catch (error) {
    console.error(`  FAILED: ${error.message}`)
    if (log) console.error(log.split('\n').slice(-12).join('\n'))
    process.exitCode = 1
  } finally {
    process.off('SIGTERM', ended)
    await browser.close()
    server.kill('SIGINT')
    await sleep(300)
    rmSync(work, { recursive: true, force: true })
  }
}

/** The text on a terminal card's screen. */
export const screenText = (card) => card.locator('.xterm-rows').innerText()

/** True if `word` is on a line of its own: program output, not the typed command. */
export const hasLine = (text, word) => new RegExp(`(^|\\n)\\s*${word}\\s*(\\n|$)`).test(text)

/** Drags from one point to another in small steps, as a hand would. */
export async function drag(page, from, to) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 12 })
  await page.mouse.up()
}

export async function centre(locator) {
  const box = await locator.boundingBox()
  if (!box) fail('element is not on screen')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** Adds a card of `what` in the next free spot, through the rail's agent list. */
export async function quickAdd(page, what) {
  const button = page.getByTestId(`quick-${what}`)
  if (!(await button.isVisible().catch(() => false))) await page.getByTestId('rail-open').click()
  await button.click()
}

/** An agent's card opens with its chat (D-026): shows its terminal instead, if it does not already. */
export async function showTerminal(card) {
  if ((await card.getAttribute('data-face')) !== 'chat') return
  await card.getByTestId('card-face').click()
  await until('the terminal face', async () => (await card.getAttribute('data-face')) === 'terminal')
}

/**
 * Puts the cursor in a terminal card. An unpicked card's screen is covered
 * (a drag there moves the card); the first click picks it and focuses it.
 */
export async function intoTerminal(card, options = {}) {
  await showTerminal(card)
  const shield = card.locator('.card-shield')
  if (await shield.count()) await shield.click(options)
  else await card.locator('.card-body').click(options)
}

/**
 * Types into a card's terminal: picks the card first, then waits until the
 * terminal shows the last line typed. Typed on the board instead, the letters
 * are tool keys and nothing reaches the shell, while a check that does not
 * read the shell still passes (S-117: theme.mjs typed «echo» and got the eraser).
 */
export async function typeIn(card, text) {
  await intoTerminal(card)
  await card.page().keyboard.type(text)
  const line = text.split('\n').map((l) => l.trim()).filter(Boolean).pop()
  if (line) await until(`«${line}» in the terminal`, async () => (await screenText(card)).includes(line), 5000)
}

/**
 * The WCAG contrast (1–21, one decimal) of what `locator` draws against what
 * is under it (S-123): its `icon` (a selector inside it, `null` for its own
 * text) in its computed colour, over its own and its ancestors' backgrounds
 * blended down to the first opaque one. Reads `rgb()` and the `color(srgb …)`
 * (0–1 channels) Chrome gives for `color-mix`; reading the latter as 0–255
 * once made every icon look black (T-132).
 */
export function contrastOf(locator, { icon = 'svg' } = {}) {
  return locator.evaluate((el, icon) => {
    const rgba = (c) => {
      const m = c.match(/[\d.]+/g).map(Number)
      const scale = c.startsWith('color(srgb') ? 255 : 1
      return [m[0] * scale, m[1] * scale, m[2] * scale, m.length > 3 ? m[3] : 1]
    }
    const lum = ([r, g, b]) => {
      const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    const layers = []
    for (let e = el; e; e = e.parentElement) {
      const c = rgba(getComputedStyle(e).backgroundColor)
      if (c[3] > 0) layers.unshift(c)
      if (c[3] === 1) break
    }
    let under = [255, 255, 255]
    for (const [r, g, b, a] of layers) under = [r * a + under[0] * (1 - a), g * a + under[1] * (1 - a), b * a + under[2] * (1 - a)]
    const drawn = (icon && el.querySelector(icon)) || el
    const [hi, lo] = [lum(rgba(getComputedStyle(drawn).color)), lum(under)].sort((a, b) => b - a)
    return Math.round(((hi + 0.05) / (lo + 0.05)) * 10) / 10
  }, icon)
}
