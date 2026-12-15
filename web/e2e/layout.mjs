// Browser check of sizes and the rail (T-018): the camera goes to a new card
// instead of shrinking the board, the rail stays narrow, nothing hides under it.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/layout.mjs

import { fail, quickAdd, scenario, sleep, until } from './harness.mjs'

await scenario('layout', Number(process.env.ORCH_E2E_PORT ?? 7787), async ({ page, shot, step }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const cards = page.locator('[data-testid="terminal-card"]')
  const zoom = async () => parseInt(await page.getByTestId('zoom-value').innerText())
  const rail = page.locator('.spawn-rail')

  await page.getByTestId('empty').waitFor()
  const railBox = await rail.boundingBox()
  if (!railBox || railBox.width > 64) fail(`the rail is ${railBox?.width}px wide`)
  step(`the rail is ${Math.round(railBox.width)}px wide`)

  // The full list opens beside the rail and closes after a choice.
  await page.getByTestId('rail-open').click()
  await page.getByTestId('spawn-list').waitFor()
  await shot('1-list.png')
  await page.getByTestId('quick-shell').click()
  await until('list closed', async () => (await page.getByTestId('spawn-list').count()) === 0)
  await page.getByTestId('rail-open').click()
  await page.getByTestId('spawn-list').waitFor()
  await page.keyboard.press('Escape')
  await until('Esc closes the list', async () => (await page.getByTestId('spawn-list').count()) === 0)
  step('«Bütün agentlər» opens the list; a choice or Esc closes it')

  for (let n = 2; n <= 6; n++) {
    await quickAdd(page, 'shell')
    await until(`${n} cards`, async () => (await cards.count()) === n)
    await sleep(600)
    const z = await zoom()
    if (z < 60) fail(`after card ${n} the zoom is ${z}%`)
  }
  const last = cards.nth(5)
  const box = await last.boundingBox()
  const view = page.viewportSize()
  if (!box || box.x < railBox.x + railBox.width || box.x + box.width > view.width - 50 || box.y < 44 || box.y + box.height > view.height - 120) {
    fail(`the sixth card is not in the free area: ${JSON.stringify(box)}`)
  }
  await shot('2-sixth.png')
  step(`after six cards the zoom is ${await zoom()}% and the newest card is on screen`)

  // Fit everything: no card hides under the rail.
  await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
  await sleep(500)
  const boxes = await cards.evaluateAll((all) => all.map((c) => c.getBoundingClientRect().toJSON()))
  const right = railBox.x + railBox.width
  const under = boxes.filter((b) => b.x < right && b.y < railBox.y + railBox.height)
  if (under.length) fail(`${under.length} card(s) under the rail`)
  await shot('3-fit.png')
  step(`«Hamısını göstər» at ${await zoom()}%: no card under the rail`)

  // Text sizes.
  const sizes = await page.evaluate(() => {
    const px = (sel) => parseFloat(getComputedStyle(document.querySelector(sel)).fontSize)
    return { name: px('.card-name'), phase: px('.phase'), agent: px('.card-agent') }
  })
  if (sizes.name < 13 || sizes.phase < 11 || sizes.agent < 11) fail(`small text: ${JSON.stringify(sizes)}`)
  step(`card title ${sizes.name}px, labels ${sizes.phase}/${sizes.agent}px`)
})
