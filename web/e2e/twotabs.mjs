// Browser check of one board open twice (T-083, S-67, T-162): two tabs of the
// same browser hear each other's saves, so a change in one shows in the
// other. A page in another browser that saves over a board saved since is
// refused (412) and puts its own change onto the server's board, then saves
// again: both changes stay, and on the same item its own. Refused twice more,
// it asks: «Yenilə» takes the server's board, «Mənimkini saxla» writes its
// own. A change kept from before a reload is not taken back once another page
// has saved since.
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

  // C still has the first board: its change goes over a board A saved since, and both stay.
  const banner = page.getByTestId('board-conflict')
  const tabsOnDisk = () => (onDisk() ? JSON.parse(onDisk()).orch.tabs.map((t) => t.name) : [])
  await page.locator('.tab-add').click()
  await until('C’s workspace beside A’s name', async () => tabsOnDisk().length === 2 && tabsOnDisk()[0] === 'Canlı', 10_000)
  await until('C shows A’s name', async () => (await tabName(page)) === 'Canlı', 10_000)
  if ((await banner.count()) > 0) fail('C asked although its change was on another item')
  await shot('1-rebased.png')
  step('C adds a workspace over a board A saved since: refused (412), put onto A’s board and saved again; both stay, C asks nothing')

  // A has not seen C's workspace: its rename goes onto it. C, stale again, renames the same workspace: its own name stays.
  await rename(a, 'A2')
  await until('A2 with C’s workspace', async () => tabsOnDisk().join() === `A2,${tabsOnDisk()[1]}` && tabsOnDisk().length === 2, 10_000)
  await until('A shows both workspaces', async () => (await a.getByTestId('tab').count()) === 2, 10_000)
  await rename(page, 'C2')
  await until('C2 over A2', async () => tabsOnDisk()[0] === 'C2', 10_000)
  if ((await banner.count()) > 0 || (await a.getByTestId('board-conflict').count()) > 0) fail('a page asked although it could put its change on')
  step('A’s rename goes onto C’s workspace; C’s rename of the same workspace afterwards keeps C’s name (this page’s change stays)')

  // Refused three times: C asks. «Yenilə» takes the server's board; «Mənimkini saxla» writes C's.
  let refused = 0
  const refuse = (route) => {
    if (route.request().method() !== 'PUT') return route.continue()
    refused += 1
    return route.fulfill({ status: 412, contentType: 'application/json', body: '{"error":"the board changed"}' })
  }
  await page.route('**/api/board**', refuse)
  await rename(page, 'C3')
  await banner.waitFor({ timeout: 10_000 })
  if (refused !== 3) fail(`C should try three times before asking, tried ${refused}`)
  if (onDisk().includes('C3')) fail('a refused save reached the file')
  await shot('2-conflict.png')
  await page.unroute('**/api/board**', refuse)
  await banner.getByTestId('conflict-reload').click()
  await until('C took the server board', async () => (await tabName(page)) === 'C2' && (await banner.count()) === 0)
  refused = 0
  await page.route('**/api/board**', refuse)
  await rename(page, 'C4')
  await banner.waitFor({ timeout: 10_000 })
  await page.unroute('**/api/board**', refuse)
  await banner.getByTestId('conflict-mine').click()
  await until('C4 written', async () => tabsOnDisk()[0] === 'C4' && (await banner.count()) === 0)
  step('refused three times, C asks: «Yenilə» shows the server’s board, «Mənimkini saxla» writes C’s')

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
