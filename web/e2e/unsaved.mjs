// Browser check that a board change made right before a reload is not lost
// (T-080, S-66): every save to the server is cut, the workspace is renamed and
// the page reloads; the new page takes the change back from this tab, says so
// and saves it. A reload right after a change, three times over, keeps every
// change. A kept board that is stale, or of another project, is not applied.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/unsaved.mjs

import { existsSync, readFileSync } from 'node:fs'
import { fail, scenario, sleep, until } from './harness.mjs'

await scenario('unsaved', Number(process.env.ORCH_E2E_PORT ?? 7803), async ({ page, board, shot, step }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const tabs = page.getByTestId('tab')
  const onDisk = () => (existsSync(board) ? readFileSync(board, 'utf8') : '')
  const rename = async (index, name) => {
    await tabs.nth(index).locator('.tab-name').dblclick()
    await page.keyboard.press('Control+A')
    await page.keyboard.type(name)
    await page.keyboard.press('Enter')
    await tabs.filter({ hasText: name }).waitFor()
  }
  await page.getByTestId('empty').waitFor()
  await rename(0, 'Əsas')
  await until('the first name saved', async () => onDisk().includes('Əsas'))

  // Every save is cut until the next page asks for the board.
  let cutting = true
  let cut = 0
  await page.route('**/api/board**', async (route) => {
    const method = route.request().method()
    if (method === 'PUT' && cutting) {
      cut += 1
      return route.abort()
    }
    if (method === 'GET' && cut > 0) cutting = false
    return route.continue()
  })
  await rename(0, 'Bərpa')
  await sleep(700)
  if (onDisk().includes('Bərpa')) fail('the save was not cut: the test proves nothing')
  await page.reload()
  await tabs.filter({ hasText: 'Bərpa' }).waitFor({ timeout: 10_000 })
  await until('the toast says it came back', async () => (await page.getByTestId('toast').allInnerTexts()).some((t) => t.includes('Son dəyişiklik bərpa olundu')))
  await until('saved to board.canvas', async () => onDisk().includes('Bərpa'))
  if (cut < 1) fail('no save was cut')
  await page.unroute('**/api/board**')
  await shot('1-restored.png')
  step(`every save cut (${cut}), reload: «Bərpa» is back, the toast says so, board.canvas holds it`)

  for (const name of ['Bir', 'İki', 'Üç']) {
    await rename(0, name)
    await page.reload()
    await tabs.filter({ hasText: name }).waitFor({ timeout: 10_000 })
    await until(`«${name}» on disk`, async () => onDisk().includes(name))
  }
  step('a reload right after each change, three times: Bir, İki, Üç all kept')

  // A kept board too old, or of another project, does not overwrite the server's.
  const plant = (project, ageMs) =>
    page.evaluate(
      ([project, ageMs]) => {
        const text = JSON.stringify({ nodes: [], edges: [], orch: { tabs: [{ id: 'x', name: 'Köhnə' }], active: 'x' } })
        sessionStorage.setItem('orch.unsaved', JSON.stringify({ project, text, at: Date.now() - ageMs }))
      },
      [project, ageMs],
    )
  const project = await page.evaluate(() => fetch('/api/projects').then((r) => r.json()).then((l) => l.current.path))
  await plant(project, 60_000)
  await page.reload()
  await tabs.filter({ hasText: 'Üç' }).waitFor()
  if ((await tabs.filter({ hasText: 'Köhnə' }).count()) > 0) fail('a stale kept board was applied')
  await plant('/somewhere/else', 0)
  await page.reload()
  await tabs.filter({ hasText: 'Üç' }).waitFor()
  if ((await tabs.filter({ hasText: 'Köhnə' }).count()) > 0) fail("another project's kept board was applied")
  await sleep(600)
  if (!onDisk().includes('Üç') || onDisk().includes('Köhnə')) fail('board.canvas changed')
  await shot('2-ignored.png')
  // The control: the same board, fresh and of this project, is taken back.
  await plant(project, 0)
  await page.reload()
  await tabs.filter({ hasText: 'Köhnə' }).waitFor({ timeout: 10_000 })
  await until('the planted board saved', async () => onDisk().includes('Köhnə'))
  step('a kept board 60 s old, or of another project, is ignored; the same board fresh and of this project is taken back')
})
