// Browser check of the card header (T-023): switch a card's agent from its
// icon, maximize and restore, duplicate beside it, and the focused card glows.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/header.mjs

import { fail, intoTerminal, quickAdd, scenario, sleep, until } from './harness.mjs'

await scenario('header', Number(process.env.ORCH_E2E_PORT ?? 7781), async ({ page, shot, step }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const cards = page.locator('[data-testid="terminal-card"]')
  const first = cards.first()
  const zoom = async () => parseInt(await page.getByTestId('zoom-value').innerText())
  const name = () => first.locator('.card-name').innerText()

  await page.getByTestId('empty').waitFor()
  await quickAdd(page, 'shell')
  await until('shell ready', async () => (await first.getAttribute('data-phase')) === 'ready')

  // The icon's menu restarts the card with another CLI; a default name follows.
  await first.getByTestId('agent-switch').click()
  const list = first.getByTestId('agent-list')
  await list.waitFor()
  if ((await list.locator('[role="menuitem"]').count()) !== 5) fail('the menu does not list the shell and four agents')
  if (!(await list.getByTestId('agent-pick-shell').getAttribute('class'))?.includes('is-current')) fail('the current agent is not marked')
  await sleep(200)
  await shot('1-menu.png')
  const before = await first.getAttribute('data-session')
  await list.getByTestId('agent-pick-claude').click()
  await until('now claude', async () => (await first.getAttribute('data-agent')) === 'claude')
  await until('new session', async () => (await first.getAttribute('data-session')) !== before)
  if ((await name()) !== 'claude 1') fail(`the default name became «${await name()}»`)
  await first.locator('.card-name').dblclick()
  await first.locator('.card-name-input').fill('Planlayıcı')
  await first.locator('.card-name-input').press('Enter')
  await first.getByTestId('agent-switch').click()
  await first.getByTestId('agent-pick-shell').click()
  await until('back to shell', async () => (await first.getAttribute('data-agent')) === 'shell')
  if ((await name()) !== 'Planlayıcı') fail(`a chosen name changed to «${await name()}»`)
  step('the icon menu restarts the card as claude («shell 1» → «claude 1»), and back; a chosen name stays')

  // Duplicate: same agent, right beside, not on top of anything.
  await until('shell ready again', async () => (await first.getAttribute('data-phase')) === 'ready')
  await first.getByTestId('card-duplicate').click()
  await until('two cards', async () => (await cards.count()) === 2)
  const second = cards.nth(1)
  if ((await second.getAttribute('data-agent')) !== 'shell') fail('the duplicate runs another agent')
  await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
  await sleep(400)
  const [a, b] = [await first.boundingBox(), await second.boundingBox()]
  if (!(b.x > a.x + a.width && Math.abs(b.y - a.y) < 3)) fail(`the duplicate is not beside: ${JSON.stringify([a, b])}`)
  step('«Dublikat» put a second shell right beside the first')

  // Maximize, then restore.
  const z0 = await zoom()
  await first.getByTestId('card-maximize').click()
  await sleep(450)
  const big = await first.boundingBox()
  if (big.width < 1440 * 0.7 && big.height < 900 * 0.6) fail(`not maximized: ${JSON.stringify(big)}`)
  if ((await first.getByTestId('card-maximize').getAttribute('aria-label')) !== 'Kiçilt') fail('the button does not offer to restore')
  await shot('2-maximized.png')
  await first.getByTestId('card-maximize').click()
  await sleep(450)
  if ((await zoom()) !== z0) fail(`restore went to ${await zoom()}%, not ${z0}%`)
  step(`«Böyüt» filled the screen (${Math.round(big.width)}×${Math.round(big.height)}); «Kiçilt» went back to ${z0}%`)

  // Moving the board by hand forgets the maximized view.
  await first.getByTestId('card-maximize').click()
  await sleep(450)
  await page.mouse.move(1300, 120)
  await page.mouse.wheel(0, 300)
  await until('forgotten', async () => (await first.getByTestId('card-maximize').getAttribute('aria-label')) === 'Böyüt', 3000)
  step('moving the board by hand forgets the maximized view')

  // The card you type in glows.
  await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
  await sleep(400)
  await intoTerminal(second)
  await sleep(350)
  const glow = await second.evaluate((el) => getComputedStyle(el).boxShadow)
  if (!glow.includes('255, 122, 69')) fail(`the focused card does not glow: ${glow}`)
  const other = await first.evaluate((el) => getComputedStyle(el).boxShadow)
  if (other.includes('255, 122, 69')) fail('the other card glows too')
  await shot('3-focus.png')
  step('the focused card glows; the other does not')

  // S-108 (T-124): a name field says when it is full, instead of dropping letters without a word.
  const long = 'Ödəniş və hesab-faktura xidmətinin yenidən qurulması'
  await page.evaluate(() => {
    window.bumps = 0
    new MutationObserver((list) => list.forEach((m) => m.target.hasAttribute('data-bump') && window.bumps++)).observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-bump'],
    })
  })
  const overfill = async (input, what) => {
    await input.press('Control+A')
    await page.keyboard.type(long.slice(0, 30))
    if ((await input.getAttribute('data-full')) !== null) fail(`${what}: full at 30 letters`)
    await page.evaluate(() => (window.bumps = 0))
    await page.keyboard.type(long.slice(30))
    const value = await input.inputValue()
    if (value !== long.slice(0, 40)) fail(`${what}: holds «${value}»`)
    if ((await input.getAttribute('data-full')) === null) fail(`${what}: not marked full at 40`)
    if ((await input.getAttribute('title')) !== 'Ən çox 40 hərf') fail(`${what}: its title is «${await input.getAttribute('title')}»`)
    const bumps = await page.evaluate(() => window.bumps)
    if (bumps < 1) fail(`${what}: the letters past the cap did not shake it`)
    const ring = await input.evaluate((el) => getComputedStyle(el).borderTopColor)
    return { bumps, ring }
  }
  await first.locator('.card-name').dblclick()
  const cardField = first.locator('.card-name-input')
  const onCard = await overfill(cardField, 'the card name')
  await shot('4-name-full.png')
  await page.keyboard.press('Backspace')
  if ((await cardField.getAttribute('data-full')) !== null || (await cardField.getAttribute('title')) !== null) fail('one letter under the cap it still says full')
  await page.keyboard.press('Escape')
  await page.getByTestId('tab').first().locator('.tab-name').dblclick()
  const tabField = page.getByTestId('tab').first().locator('input')
  const onTab = await overfill(tabField, 'the tab name')
  await shot('5-tab-full.png')
  await page.keyboard.press('Escape')
  step(`a name field at 40 letters says so: card (${onCard.bumps} shakes, border ${onCard.ring}), tab (${onTab.bumps} shakes); one letter less and it is plain again`)
})
