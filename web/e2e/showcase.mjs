// The pictures in the README (docs/media/*.png), taken from a staged board:
// a lead orchestrator wired to three agents, a live web tile with the demo
// game, a sticky note, and a task board. The agents are stand-in scripts that
// print a work log (no real CLI runs, no tokens are spent), so the pictures
// can be taken again at any time.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/showcase.mjs
//
// Not part of the e2e chain: it writes into docs/media.

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { root, scenario, sleep, until } from './harness.mjs'

const media = join(root, 'docs/media')
mkdirSync(media, { recursive: true })
// The server runs in a folder called pitwall: the board's project picker shows its name.
const home = join(mkdtempSync(join(tmpdir(), 'pitwall-showcase-')), 'pitwall')
mkdirSync(home)

// The demo game, served for the web tile.
const GAME = Number(process.env.SHOWCASE_GAME_PORT ?? 8199)
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' }
const game = createServer((req, res) => {
  const name = (req.url ?? '/').split('?')[0].replace(/^\/+/, '') || 'index.html'
  if (name.includes('..')) return res.writeHead(400).end()
  try {
    const body = readFileSync(join(root, 'demo/ilan', name))
    res.writeHead(200, { 'content-type': types[extname(name)] ?? 'application/octet-stream' }).end(body)
  } catch {
    res.writeHead(404).end()
  }
}).listen(GAME, '127.0.0.1')

// Stand-in agents: each prints the kind of log an agent on the board leaves.
const bin = mkdtempSync(join(tmpdir(), 'pitwall-showcase-bin-'))
const esc = (s) => s.replaceAll("'", "'\\''")
const say = (line) => `printf '%b\\n' '${esc(line)}'`
const B = '\\033[1m'
const D = '\\033[2m'
const C = '\\033[36m'
const G = '\\033[32m'
const Y = '\\033[33m'
const R = '\\033[31m'
const M = '\\033[35m'
const O = '\\033[0m'
const agents = {
  // Backend: still working, a test run in progress.
  codex: [
    say(`${C}●${O} ${B}claim_task${O} T-004 ${D}— Token refresh for the auth API${O}`),
    'sleep 0.2',
    say(`  ${D}read${O}   crates/api/src/auth.rs`),
    say(`  ${D}read${O}   crates/api/src/session.rs`),
    say(`  ${Y}edit${O}   crates/api/src/auth.rs        ${G}+38${O} ${R}-6${O}`),
    say(`  ${Y}edit${O}   crates/api/tests/auth.rs      ${G}+52${O}`),
    say(`  ${D}run${O}    cargo test -p api`),
    say(`  ${G}✓${O} refresh_rotates_the_token`),
    say(`  ${G}✓${O} an_expired_token_is_refused`),
    `i=0; while :; do for s in ⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏; do printf '\\r  \\033[36m%s\\033[0m running tests  %d/24 ' "$s" $((i % 24 + 1)); i=$((i+1)); sleep 0.12; done; done`,
  ],
  // Reviewer: asks the person before it approves.
  claude: [
    say(`${M}●${O} ${B}review_task${O} T-003 ${D}— Login form validation${O}`),
    'sleep 0.2',
    say(`  ${D}diff${O}   web/src/Login.tsx             ${G}+64${O} ${R}-12${O}`),
    say(`  ${G}✓${O} criteria: 3 of 3 met`),
    say(`  ${G}✓${O} npm run build`),
    say(`  ${G}✓${O} playwright login.spec.ts      6 passed`),
    say(''),
    say(`${B}Approve T-003 and close it?${O}`),
    `printf '  waiting for your approval  [y/N] '`,
    'sleep 100000',
  ],
  // Frontend: done, its work is in review, the game shows on the board.
  agy: [
    say(`${Y}●${O} ${B}claim_task${O} T-005 ${D}— Snake: HUD and game-over screen${O}`),
    'sleep 0.2',
    say(`  ${Y}edit${O}   demo/ilan/ui.js               ${G}+121${O} ${R}-8${O}`),
    say(`  ${Y}edit${O}   demo/ilan/style.css           ${G}+46${O}`),
    say(`  ${G}✓${O} node --test                   18 passed`),
    say(`  ${D}open_web${O} http://127.0.0.1:${GAME}`),
    say(`${Y}●${O} ${B}finish_task${O} T-005 ${D}→ review${O}`),
    'sleep 100000',
  ],
}
for (const [name, lines] of Object.entries(agents)) writeFileSync(join(bin, name), `#!/bin/sh\n${lines.join('\n')}\n`, { mode: 0o755 })

const term = (id, agent, name, x, y) => ({
  id,
  type: 'text',
  text: name,
  x,
  y,
  width: 640,
  height: 340,
  orch: { kind: 'terminal', agent, name, session: `dead-${id}`, tab: 'w1' },
})
const boardText = JSON.stringify({
  nodes: [
    { id: 'o-1', type: 'text', text: 'Lead', x: 760, y: 220, width: 360, height: 420, orch: { kind: 'orchestrator', name: 'Lead', tab: 'w1' } },
    term('t-codex', 'codex', 'Backend', 0, 0),
    term('t-claude', 'claude', 'Reviewer', 0, 400),
    term('t-agy', 'agy', 'Frontend', 1240, 0),
    { id: 'w-1', type: 'link', url: `http://127.0.0.1:${GAME}/`, x: 1240, y: 400, width: 640, height: 340, orch: { kind: 'web', tab: 'w1', name: 'Snake demo' } },
    {
      id: 'n-1',
      type: 'text',
      text: 'Sprint 3\n- auth: token refresh, rate limit\n- snake: HUD, game over\n- release notes',
      x: 760,
      y: 0,
      width: 360,
      height: 176,
      orch: { kind: 'note', tab: 'w1', variant: 'sticky' },
    },
  ],
  edges: [
    { id: 'e-1', fromNode: 'o-1', fromSide: 'left', toNode: 't-codex', toSide: 'right', orch: { kind: 'wire' } },
    { id: 'e-2', fromNode: 'o-1', fromSide: 'left', toNode: 't-claude', toSide: 'right', orch: { kind: 'wire' } },
    { id: 'e-3', fromNode: 'o-1', fromSide: 'right', toNode: 't-agy', toSide: 'left', orch: { kind: 'wire' } },
  ],
  orch: { version: 1, project: 'Pitwall', active: 'w1', paused: [], tabs: [{ id: 'w1', name: 'Auth + Snake', viewport: { x: 0, y: 0, zoom: 1 } }] },
})

const tasks = [
  ['Session store in Redis', 'backend', 'codex', 'done'],
  ['Snake: smooth movement and particles', 'frontend', 'agy', 'done'],
  ['Login form validation', 'frontend', 'agy', 'review'],
  ['Token refresh for the auth API', 'backend', 'codex', 'in_progress'],
  ['Snake: HUD and game-over screen', 'frontend', 'agy', 'review'],
  ['Rate-limit the login endpoint', 'backend', 'codex', 'todo'],
  ['E2E: login happy path and lockout', 'reviewer', 'claude', 'todo'],
  ['Release notes for v0.2', 'planner', 'claude', 'todo'],
]

try {
  await scenario(
    'showcase',
    Number(process.env.ORCH_E2E_PORT ?? 7808),
    async ({ page, url, board, mcp, step }) => {
      // The task board: made with the tools, then moved along in the files (a throwaway vault).
      for (const [title, role, owner] of tasks) {
        await mcp('create_task', { title, role, owner, files: [role === 'backend' ? 'crates/api/**' : 'web/**'], task: title, criteria: ['works', 'tests pass'], context: 'Showcase.' })
      }
      const vault = join(board, '..', 'tasks')
      for (const file of readdirSync(vault)) {
        const n = Number(file.slice(2, 5)) - 1
        const [, , owner, status] = tasks[n] ?? []
        if (!status) continue
        const path = join(vault, file)
        const claimed = status === 'todo' ? '' : ` ${owner}`
        writeFileSync(path, readFileSync(path, 'utf8').replace(/^status: .*$/m, `status: ${status}`).replace(/^claimed_by:.*$/m, `claimed_by:${claimed}`))
      }

      // Sharp pictures: a page of its own at twice the pixels.
      // An English browser: the interface follows it (S-81).
      const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'en-US' })
      const p = await context.newPage()
      await page.close()
      await p.goto(url)
      const cards = p.locator('[data-testid="terminal-card"]')
      await until('cards', async () => (await cards.count()) === 3)
      await until('sessions gone', async () => (await p.locator('[data-testid="terminal-card"][data-phase="gone"]').count()) === 3)
      await p.locator('.zoom').getByRole('button', { name: 'Show everything' }).click()
      await sleep(600)
      for (let i = 0; i < 3; i++) await cards.nth(i).locator('.card-overlay button').first().click()
      await until('agents running', async () => (await p.locator('[data-testid="terminal-card"][data-phase="gone"]').count()) === 0)
      await until('the reviewer waits', async () => (await p.locator('[data-testid="terminal-card"][data-phase="waiting"]').count()) === 1, 20_000)
      await p.locator('.zoom').getByRole('button', { name: 'Show everything' }).click()
      await sleep(2500)
      // Nothing picked: a click on empty board above the cards.
      await p.mouse.click(720, 130)
      await sleep(400)
      if ((await p.locator('.react-flow__node.selected').count()) > 0) throw new Error('a node is still picked')
      // The game in the web card follows the browser too (T-102): English, no Azerbaijani letters.
      const game = p.frameLocator('[data-testid="web"] iframe')
      const words = [await game.locator('h1.title').textContent(), await game.locator('body').innerText()]
      if (words[0]?.trim() !== 'Snake' || /[əğıöüşçƏĞİÖÜŞÇ]/.test(words[1])) throw new Error(`the game is not in English: ${words[1]}`)
      await p.screenshot({ path: join(media, 'board.png') })
      step('docs/media/board.png: the lead, three agents (one waits for the person), the game tile (in English: «Snake»), the note')

      await p.getByTestId('tasks-toggle').click()
      await p.getByTestId('tasks-panel').waitFor()
      await p.getByTestId('tasks-scope-all').click().catch(() => undefined)
      await sleep(1200)
      await p.screenshot({ path: join(media, 'tasks.png') })
      step('docs/media/tasks.png: the task board')
      await p.getByTestId('tasks-toggle').click()
      await sleep(400)

      await p.keyboard.press('x')
      await p.getByTestId('mission').waitFor()
      await p.getByTestId('mission').getByText('Backend', { exact: true }).first().click()
      await p.getByTestId('inspector').waitFor()
      await sleep(2500)
      await p.screenshot({ path: join(media, 'mission.png') })
      step('docs/media/mission.png: the mission map with the inspector on Backend')
      await context.close()
    },
    { tasks: true, boardText, cwd: home, env: { PATH: `${bin}:${process.env.PATH}` } },
  )
} finally {
  game.close()
}
