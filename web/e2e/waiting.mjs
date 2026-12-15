// Browser check of «Səni gözləyir» (T-068, P-38): consoles that ask the
// person are counted in the top bar, across workspaces (those not shown are
// read from the server's screen); the chip and N go to the next one, switch
// workspace if need be and put the cursor in it; an answer takes it off.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/waiting.mjs

import { fail, intoTerminal, quickAdd, scenario, sleep, until } from './harness.mjs'

await scenario('waiting', Number(process.env.ORCH_E2E_PORT ?? 7793), async ({ page, shot, step }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const cards = page.locator('[data-testid="terminal-card"]:visible')
  const chip = page.getByTestId('waiting-chip')
  const count = async () => Number((await chip.getAttribute('data-count').catch(() => null)) ?? 0)
  /** The name of the card that has the cursor. */
  const focused = () =>
    page.evaluate(() => document.activeElement?.closest('.react-flow__node')?.querySelector('.card-name')?.textContent?.trim() ?? null)
  const activeTab = () => page.locator('.tab.is-active').innerText()
  const ask = async (card, what) => {
    await intoTerminal(card)
    await page.keyboard.type(`printf '${what}? (y/n) '; read yn; echo answered-$yn\n`)
  }
  const blur = () => page.locator('.react-flow__pane').click({ position: { x: 700, y: 120 } })

  await quickAdd(page, 'shell')
  await quickAdd(page, 'shell')
  await until('two shells', async () => (await cards.count()) === 2)
  for (let i = 0; i < 2; i++) await until('live', async () => (await cards.nth(i).getAttribute('data-phase')) !== 'connecting')
  if (await chip.count()) fail('the chip shows with nobody waiting')
  await ask(cards.nth(0), 'Overwrite one')
  await ask(cards.nth(1), 'Overwrite two')
  await until('two waiting', async () => (await count()) === 2, 8000)
  if (!(await chip.innerText()).includes('2 səni gözləyir')) fail(`chip: ${await chip.innerText()}`)
  step('two shells ask (y/n): the top bar says «2 səni gözləyir»')

  await page.locator('.tab-add').click()
  await until('workspace 2', async () => (await activeTab()).includes('Workspace 2'))
  await quickAdd(page, 'shell')
  await until('a shell in workspace 2', async () => (await cards.count()) === 1)
  await until('live', async () => (await cards.nth(0).getAttribute('data-phase')) !== 'connecting')
  const third = (await cards.nth(0).locator('.card-name').innerText()).trim()
  await ask(cards.nth(0), 'Overwrite three')
  await until('three waiting', async () => (await count()) === 3, 12000)
  if ((await page.getByTestId('tab-waiting').count()) !== 2) fail('a workspace with waiting consoles is not marked')
  await blur()
  await page.locator('.topbar').screenshot({ path: `${process.env.ORCH_E2E_SHOTS ?? '/tmp/orch-e2e-shots'}/waiting/1-chip.png` })
  step('in Workspace 2, the two of Workspace 1 (not shown) are counted too: «3 səni gözləyir», both tabs marked')

  await blur()
  await page.keyboard.press('n')
  await until('to workspace 1', async () => (await activeTab()).includes('Workspace 1'))
  await until('cursor in shell 1', async () => (await focused()) === 'shell 1')
  await sleep(400)
  await shot('2-first.png')
  step('N goes to the first waiting console: Workspace 1, «shell 1», the cursor in it')

  await chip.click()
  await until('cursor in shell 2', async () => (await focused()) === 'shell 2')
  await chip.click()
  await until('to workspace 2', async () => (await activeTab()).includes('Workspace 2'))
  await until(`cursor in ${third}`, async () => (await focused()) === third)
  await chip.click()
  await until('round to workspace 1', async () => (await activeTab()).includes('Workspace 1'))
  // Under load the focus comes a moment after the tab: wait for it before typing.
  await until('cursor back in shell 1', async () => (await focused()) === 'shell 1')
  step('the chip goes on to the next, across workspaces, and round again')

  // The cursor is in shell 1 of Workspace 1: N is the terminal's, not the board's.
  await page.keyboard.type('y\n')
  await until('one answered', async () => (await count()) === 2, 8000)
  step('answering a console takes it off the count')

  const bar = page.locator('input[data-testid="command-bar"]')
  await bar.click()
  await page.keyboard.press('n')
  await sleep(300)
  if ((await bar.inputValue()) !== 'n') fail('N did not go into the field')
  if (!(await activeTab()).includes('Workspace 1')) fail('N in a field moved the board')
  await bar.fill('')
  await page.locator('[aria-label="Qısayollar"]').first().click()
  if (!(await page.locator('.shortcuts').innerText()).includes('növbəti səni gözləyən konsola keç')) fail('N is not in the shortcuts')
  step('N typed in a field stays there; the shortcuts list has N')
})
