// Shared by the browser checks: a throwaway `orch serve` and a Chromium page.
//
// Each check runs its own server on a spare port with its own board file, so
// the board you use is left alone. Needs a Chromium for Playwright
// (`npx playwright install chromium`). Screenshots go to $ORCH_E2E_SHOTS.

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

export const root = new URL('../..', import.meta.url).pathname
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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
 * `claude`, whose throwaway token `mcp(tool, args)` uses.
 * With `{ boardText }` the board file starts with that text. `body` also gets
 * `consoleErrors`, every error the page logged.
 */
/**
 * Runs `body` against a fresh `orch serve` on `port`. `fakeAgents` names
 * agents to stand in for with a script that prints its arguments and then
 * runs a shell, so a test sees how the server starts them without a real CLI.
 */
export async function scenario(name, port, body, { tasks = false, boardText = null, fakeAgents = [], cwd = root, env: extraEnv = {} } = {}) {
  const url = `http://127.0.0.1:${port}`
  const work = mkdtempSync(join(tmpdir(), `orch-e2e-${name}-`))
  const shots = join(process.env.ORCH_E2E_SHOTS ?? join(tmpdir(), 'orch-e2e-shots'), name)
  mkdirSync(shots, { recursive: true })
  const board = join(work, 'board.canvas')
  if (boardText) writeFileSync(board, boardText)
  const taskArgs = ['--tasks', join(work, 'no-tasks')]
  let token = ''
  if (tasks) {
    token = randomBytes(24).toString('hex')
    mkdirSync(join(work, 'tasks'))
    mkdirSync(join(work, 'journal'))
    writeFileSync(join(work, 'agents.yaml'), `agents:\n  claude: {roles: [planner, reviewer, backend, frontend], token: ${token}}\n`, { mode: 0o600 })
    taskArgs.splice(0, 2, '--tasks', join(work, 'tasks'), '--journal', join(work, 'journal'), '--agents', join(work, 'agents.yaml'))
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
  env = { ...env, ORCH_USAGE_HOME: usageHome, ...extraEnv }

  const server = spawn(
    join(root, 'target/debug/pitwall'),
    ['serve', '--local', '--port', String(port), '--board', board, ...taskArgs, '--web-dir', join(root, 'web/dist')],
    { cwd, env, stdio: ['ignore', 'ignore', 'pipe'] },
  )
  let log = ''
  server.stderr.on('data', (chunk) => (log += chunk))

  const browser = await chromium.launch()
  console.log(`${name}:`)
  try {
    await until('server', () => fetch(`${url}/api/sessions`).then((r) => r.ok, () => false))
    const page = await browser.newPage({ viewport: { width: 1600, height: 960 } })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    // Everything the page logs as an error, network failures included.
    const consoleErrors = []
    page.on('console', (message) => message.type() === 'error' && consoleErrors.push(message.text()))
    const shot = (file) => page.screenshot({ path: join(shots, file) })
    const step = (text) => console.log(`  · ${text}`)
    await page.goto(url)
    const mcp = (tool, args, options) => mcpCall(url, token, tool, args, options)
    await body({ page, url, board, shot, step, mcp, consoleErrors })
    if (errors.length) fail(`page errors: ${errors.join('; ')}`)
    console.log(`  ok — screenshots in ${shots}`)
  } catch (error) {
    console.error(`  FAILED: ${error.message}`)
    if (log) console.error(log.split('\n').slice(-12).join('\n'))
    process.exitCode = 1
  } finally {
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

/**
 * Puts the cursor in a terminal card. An unpicked card's screen is covered
 * (a drag there moves the card); the first click picks it and focuses it.
 */
export async function intoTerminal(card, options = {}) {
  const shield = card.locator('.card-shield')
  if (await shield.count()) await shield.click(options)
  else await card.locator('.card-body').click(options)
}
