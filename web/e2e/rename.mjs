// Browser check of the rename (T-082, D-012): `orch`, the old name, still
// starts the board; in a folder that only has the old `.orch/board.canvas` the
// board comes back, copied to `.pitwall/`, with `.orch/` left as it was; the
// page is called Pitwall and says «Orch» nowhere; a change is saved to the new
// folder only.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/rename.mjs

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { fail, root, sleep, until } from './harness.mjs'

const port = Number(process.env.ORCH_E2E_PORT ?? 7805)
const url = `http://127.0.0.1:${port}`
const work = mkdtempSync(join(tmpdir(), 'pitwall-e2e-rename-'))
const shots = join(process.env.ORCH_E2E_SHOTS ?? join(tmpdir(), 'orch-e2e-shots'), 'rename')
mkdirSync(shots, { recursive: true })
const step = (text) => console.log(`  · ${text}`)

const oldBoard = join(work, '.orch/board.canvas')
const newBoard = join(work, '.pitwall/board.canvas')
const before = JSON.stringify({
  nodes: [],
  edges: [],
  orch: { version: 1, project: 'Köhnə', active: 'w1', paused: [], tabs: [{ id: 'w1', name: 'Köhnə iş sahəsi' }] },
})
mkdirSync(join(work, '.orch'))
writeFileSync(oldBoard, before)
mkdirSync(join(work, 'usage-home'))

console.log('rename:')
// No --board: the default, which is where the old folder is carried over.
const server = spawn(
  join(root, 'target/debug/orch'),
  ['serve', '--local', '--port', String(port), '--tasks', join(work, 'no-tasks'), '--web-dir', join(root, 'web/dist')],
  { cwd: work, env: { ...process.env, ORCH_USAGE_HOME: join(work, 'usage-home') }, stdio: ['ignore', 'ignore', 'pipe'] },
)
let log = ''
server.stderr.on('data', (chunk) => (log += chunk))
const browser = await chromium.launch()
try {
  await until('server', () => fetch(`${url}/api/sessions`).then((r) => r.ok, () => false))
  if (!log.includes('orch is now called pitwall')) fail(`the old name does not say the new one: ${log.slice(0, 400)}`)
  if (!existsSync(newBoard) || readFileSync(newBoard, 'utf8') !== before) fail('.orch/board.canvas was not copied to .pitwall/')
  if (readFileSync(oldBoard, 'utf8') !== before) fail('.orch/ was changed')
  step('`orch serve` (the old name) starts and says it is now pitwall; .orch/ copied to .pitwall/, .orch/ left as it was')

  if (!(await fetch(url).then((r) => r.text())).includes('<title>Pitwall</title>')) fail('index.html is not titled Pitwall')
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'az-AZ' })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(url)
  const tab = page.getByTestId('tab').filter({ hasText: 'Köhnə iş sahəsi' })
  await tab.waitFor()
  await until('the title', async () => (await page.title()) === 'Köhnə · Pitwall')
  const text = await page.locator('body').innerText()
  if (/\bOrch\b/.test(text)) fail(`the page still says «Orch»: …${text.slice(Math.max(0, text.search(/\bOrch\b/) - 60), text.search(/\bOrch\b/) + 60)}…`)
  await page.getByRole('button', { name: 'Qısayollar' }).click()
  if (/\bOrch\b/.test(await page.locator('body').innerText())) fail('the shortcuts say «Orch»')
  await page.keyboard.press('Escape')
  step('the old board is back (its workspace «Köhnə iş sahəsi»); the tab is «Köhnə · Pitwall»; no «Orch» on the page')

  await tab.locator('.tab-name').dblclick()
  await page.keyboard.press('Control+A')
  await page.keyboard.type('Yeni ad')
  await page.keyboard.press('Enter')
  await until('saved to .pitwall/', async () => readFileSync(newBoard, 'utf8').includes('Yeni ad'))
  await sleep(300)
  if (readFileSync(oldBoard, 'utf8') !== before) fail('a save went to .orch/ too')
  await page.screenshot({ path: join(shots, '1-renamed.png') })
  step('a change is saved to .pitwall/board.canvas; .orch/board.canvas stays as it was')
  if (errors.length) fail(`page errors: ${errors.join('; ')}`)
  console.log(`  ok — screenshots in ${shots}`)
} catch (error) {
  console.log(`  FAILED: ${error.message}`)
  if (log) console.log(log.slice(-1500))
  process.exitCode = 1
} finally {
  await browser.close()
  server.kill()
  rmSync(work, { recursive: true, force: true })
}
