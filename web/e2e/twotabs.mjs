// Browser check of one board open twice (T-083, S-67): two tabs of the same
// browser hear each other's saves, so a change in one shows in the other; a
// page in another browser that saves over a board saved since is refused and
// asks: «Yenilə» takes the server's board, «Mənimkini saxla» writes its own.
// A change kept from before a reload is not taken back once another page has
// saved since.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/twotabs.mjs

import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fail, scenario, sleep, until } from './harness.mjs'

await scenario('twotabs', Number(process.env.ORCH_E2E_PORT ?? 7806), async ({ page, url, board, shot, step }) => {
  const onDisk = () => (existsSync(board) ? readFileSync(board, 'utf8') : '')
  const tabName = (p) => p.getByTestId('tab').first().locator('.tab-name').innerText()
  const rename = async (p, name) => {
    await p.getByTestId('tab').first().locator('.tab-name').dblclick()
    await p.keyboard.press('Control+A')
    await p.keyboard.type(name)
    await p.keyboard.press('Enter')
    await p.getByTestId('tab').filter({ hasText: name }).waitFor()
  }
  await page.getByTestId('empty').waitFor()
  await rename(page, 'Birinci')
  await until('saved', async () => onDisk().includes('Birinci'))

  // A and B: two tabs of one browser (one context). The harness's own page is C, another browser.
  const browser = page.context().browser()
  const same = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'az-AZ' })
  const a = await same.newPage()
  await a.goto(url)
  const b = await same.newPage()
  await b.goto(url)
  await until('A and B show it', async () => (await tabName(a)) === 'Birinci' && (await tabName(b)) === 'Birinci')
  await rename(a, 'Canlı')
  await until('B follows A without a reload', async () => (await tabName(b)) === 'Canlı', 10_000)
  if ((await b.getByTestId('board-conflict').count()) > 0) fail('B asks although it had nothing unsent')
  await b.screenshot({ path: join(process.env.ORCH_E2E_SHOTS ?? join(tmpdir(), 'orch-e2e-shots'), 'twotabs', '0-followed.png') })
  step('two tabs of one browser: a change in A shows in B by itself, B asks nothing')
  await b.close()

  // C still has the first board: its change goes over a board A saved since.
  await rename(page, 'C-nin adı')
  const banner = page.getByTestId('board-conflict')
  await banner.waitFor({ timeout: 10_000 })
  await sleep(300)
  if (!onDisk().includes('Canlı') || onDisk().includes('C-nin adı')) fail('C wrote over the newer board')
  await shot('1-conflict.png')
  await banner.getByTestId('conflict-reload').click()
  await until('C took the server board', async () => (await tabName(page)) === 'Canlı' && (await banner.count()) === 0)
  step('C saves over a board A saved since: refused (412), the file keeps A’s, C asks; «Yenilə» shows A’s board')

  await rename(a, 'A2')
  await until('A2 saved', async () => onDisk().includes('A2'))
  await rename(page, 'C2')
  await banner.waitFor({ timeout: 10_000 })
  await banner.getByTestId('conflict-mine').click()
  await until('C2 written', async () => onDisk().includes('C2') && (await banner.count()) === 0)
  // A is now the stale one: its next change asks too.
  await rename(a, 'A3')
  await a.getByTestId('board-conflict').waitFor({ timeout: 10_000 })
  if (!onDisk().includes('C2')) fail('A wrote over C’s board')
  await a.getByTestId('conflict-reload').click()
  await until('A took C2', async () => (await tabName(a)) === 'C2')
  step('«Mənimkini saxla» writes C’s board; then A is the stale one, asks, and «Yenilə» takes C2')

  // C's change is cut and kept for after a reload; A saves meanwhile; C's reload does not write it back.
  let cutting = true
  await page.route('**/api/board**', (route) => (route.request().method() === 'PUT' && cutting ? route.abort() : route.continue()))
  await rename(page, 'Kəsilmiş')
  await sleep(700)
  await rename(a, 'A4')
  await until('A4 saved', async () => onDisk().includes('A4'))
  await page.reload()
  cutting = false
  await until('C shows A4', async () => (await tabName(page)) === 'A4', 10_000)
  await sleep(800)
  if (onDisk().includes('Kəsilmiş')) fail('the change kept from before the reload wrote over A4')
  if ((await page.getByTestId('toast').allInnerTexts()).some((t) => t.includes('bərpa olundu'))) fail('C took back its old change')
  await page.unroute('**/api/board**')
  step('a change kept across a reload is not taken back once A has saved since: C shows A4, the file keeps it')
  await same.close()
})
