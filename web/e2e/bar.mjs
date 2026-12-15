// Browser check of the command bar (T-021): the orb, the pills' coloured
// borders, the «Sına» hint, command history, the thread and the handle that folds the pills.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/bar.mjs

import { fail, scenario, sleep, until } from './harness.mjs'

await scenario('bar', Number(process.env.ORCH_E2E_PORT ?? 7783), async ({ page, shot, step }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const input = page.getByTestId('command-bar')
  const hint = page.getByTestId('hint')
  const cards = page.locator('[data-testid="terminal-card"]')

  await page.getByTestId('empty').waitFor()
  const orb = await page.getByTestId('orb').evaluate((el) => ({
    self: getComputedStyle(el).animationName,
    spin: getComputedStyle(el, '::before').animationName,
  }))
  if (orb.self !== 'orb-pulse' || orb.spin !== 'orb-spin') fail(`the orb does not move: ${JSON.stringify(orb)}`)
  const borders = await page.locator('.pill').evaluateAll((all) => all.map((p) => getComputedStyle(p).backgroundImage))
  if (borders.length !== 7 || !borders.every((b) => (b.match(/linear-gradient/g) ?? []).length === 2)) fail(`pills lack a gradient border: ${borders[0]}`)
  const pairs = new Set(borders)
  if (pairs.size < 5) fail('the pills share one border colour')
  step(`the orb turns and breathes; ${borders.length} pills with ${pairs.size} different gradient borders`)

  // The hint follows the board: empty → spawn; a click puts it in the field.
  await until('hint', async () => (await hint.innerText()).includes('spawn 2 claude'))
  await shot('1-bar.png')
  await hint.locator('.hint-try').click()
  if ((await input.inputValue()) !== 'spawn 2 claude') fail(`the hint wrote «${await input.inputValue()}»`)
  await input.fill('spawn 1 shell')
  await input.press('Enter')
  await until('a shell', async () => (await cards.count()) === 1)
  await until('hint names the card', async () => (await hint.innerText().catch(() => '')).includes('@shell-1 git status'))
  step('the hint says «spawn 2 claude» on an empty board, fills the field on click, then names the new card')

  // History: ↑ brings back what was sent; the «^» list too.
  await input.fill('@shell-1 echo tarixce')
  await input.press('Enter')
  await until('echo ran', async () => (await cards.first().locator('.xterm-rows').innerText()).includes('tarixce'))
  // The terminal echoes the text before the send has finished: wait for the field to clear.
  await until('sent', async () => (await input.inputValue()) === '')
  await input.press('ArrowUp')
  if ((await input.inputValue()) !== '@shell-1 echo tarixce') fail(`↑ gave «${await input.inputValue()}»`)
  await input.press('ArrowUp')
  if ((await input.inputValue()) !== 'spawn 1 shell') fail(`↑↑ gave «${await input.inputValue()}»`)
  await input.press('ArrowDown')
  await input.press('ArrowDown')
  if ((await input.inputValue()) !== '') fail('↓ past the newest does not clear the field')
  step('↑/↓ walk the sent commands')

  // What is typed while a command is being sent stays in the field.
  await page.route('**/api/sessions/*/input', async (route) => {
    await new Promise((done) => setTimeout(done, 600))
    await route.continue()
  })
  await input.fill('@shell-1 echo yavas')
  await input.press('Enter')
  await sleep(100)
  await input.fill('növbəti əmr')
  await until('the slow send ends', async () => (await page.getByTestId('orb').getAttribute('class')).includes('is-busy') === false)
  await sleep(100)
  if ((await input.inputValue()) !== 'növbəti əmr') fail(`what was typed during a send became «${await input.inputValue()}»`)
  await page.unroute('**/api/sessions/*/input')
  await input.fill('')
  step('text typed while a command is being sent stays in the field')

  // «^» opens the thread: the commands, oldest first, and the report that shell 1 finished.
  await page.getByTestId('history-button').click()
  const thread = page.getByTestId('thread')
  await thread.waitFor()
  const commands = await thread.getByTestId('thread-command').allInnerTexts()
  const said = commands.map((c) => c.split('\n')[1])
  if (said[0] !== 'spawn 1 shell' || said[1] !== '@shell-1 echo tarixce' || said[2] !== '@shell-1 echo yavas') fail(`thread commands: ${JSON.stringify(commands)}`)
  if (!commands[0].startsWith('Sən')) fail('a command does not say who sent it')
  await until('the report', async () => (await thread.getByTestId('thread-report').allInnerTexts()).some((r) => r.includes('shell 1 bitirdi')), 6000)
  await thread.getByTestId('thread-filter-report').click()
  if (await thread.getByTestId('thread-command').count()) fail('the «Hesabatlar» filter shows commands')
  await thread.getByTestId('thread-filter-all').click()
  await sleep(250)
  await shot('2-thread.png')
  await thread.getByTestId('thread-command').first().locator('button').click()
  if ((await input.inputValue()) !== 'spawn 1 shell') fail('a pick from the thread did not fill the field')
  if (await thread.count()) fail('the thread stayed open after a pick')
  await input.fill('')
  step('«^» opens the thread: «Sən» and the commands, the report «shell 1 bitirdi», filters; a pick fills the field')

  // × hides the hint, and it stays hidden after a reload; so does a folded pill row.
  await page.getByTestId('hint-close').click()
  await until('hint hidden', async () => (await hint.count()) === 0)
  await page.getByTestId('bar-handle').click()
  await until('pills folded', async () => (await page.getByTestId('pills').count()) === 0)
  await page.reload()
  await cards.first().waitFor()
  await sleep(500)
  if (await hint.count()) fail('the hint came back after a reload')
  if (await page.getByTestId('pills').count()) fail('the pills came back after a reload')
  await page.getByTestId('bar-handle').click()
  await page.getByTestId('pills').waitFor()
  const history = await page.evaluate(() => JSON.parse(localStorage.getItem('orch.history') ?? '[]'))
  if (history.length !== 3) fail(`history after reload: ${history}`)
  await page.getByTestId('history-button').click()
  if ((await page.getByTestId('thread-command').count()) !== 3) fail('the thread is lost after a reload')
  await page.getByTestId('thread-clear').click()
  if ((await page.getByTestId('thread-command').count()) !== 3) fail('one click cleared the thread')
  await page.getByTestId('thread-clear').click()
  await page.getByTestId('thread-empty').waitFor()
  await page.keyboard.press('Escape')
  step('× and the handle are remembered across a reload; the history and the thread too; clearing takes two clicks')

  // Reduced motion: the orb stands still.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await sleep(100)
  const running = await page.getByTestId('orb').evaluate((el) =>
    document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.target === el && a.effect.getTiming().iterations === Infinity).length,
  )
  if (running) fail('the orb still moves under reduced motion')
  step('reduced motion: the orb stands still')
})
