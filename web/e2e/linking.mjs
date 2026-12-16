// Browser check of wiring made easy (T-017): the orchestrator's «Bağla» mode,
// dots that stay catchable when zoomed out, and wires dropped on a card. In
// a workspace with no consoles «Bağla» says so, in the board's one term (S-75).
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/linking.mjs

import { centre, drag, fail, hasLine, scenario, screenText, sleep, until, quickAdd } from './harness.mjs'

await scenario('linking', Number(process.env.ORCH_E2E_PORT ?? 7788), async ({ page, shot, step }) => {
  const cards = page.locator('[data-testid="terminal-card"]')
  const card = (name) => cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${name}$`) }) })
  const node = (locator) => locator.locator('xpath=ancestor::div[contains(@class, "react-flow__node")][1]')
  const orchestrators = page.getByTestId('orchestrator')
  const hub = orchestrators.first()
  const edges = page.locator('.react-flow__edge')
  const zoomValue = page.getByTestId('zoom-value')

  const quick = async (what) => {
    await quickAdd(page, what)
  }
  const fitAll = async () => {
    await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
    await sleep(400)
  }
  const zoomTo = async (most) => {
    for (let i = 0; i < 12 && parseInt(await zoomValue.innerText()) > most; i++) {
      await page.locator('.zoom').getByRole('button', { name: 'Kiçilt', exact: true }).click()
      await sleep(220)
    }
    return parseInt(await zoomValue.innerText())
  }

  // Three shells, two of them in a group, and an orchestrator.
  await page.getByTestId('empty').waitFor()
  for (let n = 1; n <= 3; n++) {
    await quick('shell')
    await until(`shell ${n}`, async () => (await cards.count()) === n)
  }
  await fitAll()
  await card('shell 2').locator('.card-name').click()
  await card('shell 3').locator('.card-name').click({ modifiers: ['Control'] })
  await page.locator('.pill', { hasText: 'Qrup' }).click()
  const group = page.getByTestId('group')
  await group.waitFor()
  await quick('orchestrator')
  await hub.waitFor()
  await fitAll()
  const zoom = await zoomTo(55)
  if (zoom > 55) fail(`could not zoom out (${zoom}%)`)

  await hub.getByTestId('orch-empty').waitFor()
  await shot('1-empty.png')
  step(`at ${zoom}%: the empty orchestrator offers «Agent yarat» and «Bağla»`)

  // «Bağla»: click cards and groups on the board.
  await hub.getByTestId('orch-link').click()
  await hub.getByTestId('orch-linking').waitFor()
  await until('a cover on every card', async () => (await page.getByTestId('link-cover').count()) === 3)
  await card('shell 1').getByTestId('link-cover').click()
  await group.getByTestId('group-link').click()
  await until('two wires', async () => (await edges.count()) === 2)
  await sleep(300)
  const wiredRows = await hub.locator('[data-testid="link-row"].is-wired').count()
  if (wiredRows !== 2) fail(`the list marks ${wiredRows} rows as wired, not 2`)
  await shot('2-linking.png')
  step('«Bağla»: a click on a card and on a group frame wires them; the list marks both')

  // The list in the card toggles too, and the cards' terminals never took the click.
  const row = hub.locator('[data-testid="link-row"]', { hasText: 'shell 1' })
  await row.click()
  await until('one wire', async () => (await edges.count()) === 1)
  await row.click()
  await until('two wires again', async () => (await edges.count()) === 2)
  const typed = await screenText(card('shell 1'))
  if (/Bağla|klik/.test(typed)) fail('a click in «Bağla» mode reached the terminal')
  step('rows in the list toggle the same wires')

  await hub.getByTestId('orch-link').click()
  await until('covers gone', async () => (await page.getByTestId('link-cover').count()) === 0)
  await hub.getByTestId('orch-input').click()
  await page.keyboard.type('echo baglandi')
  await page.keyboard.press('Enter')
  for (const name of ['shell 1', 'shell 2', 'shell 3']) {
    await until(`baglandi in ${name}`, async () => hasLine(await screenText(card(name)), 'baglandi'))
  }
  step('«Hazır» ends the mode; a command reaches the card and both group members')

  // Esc ends the mode too.
  await hub.getByTestId('orch-link').click()
  await page.getByTestId('link-cover').first().waitFor()
  await page.keyboard.press('Escape')
  await until('Esc ends the mode', async () => (await page.getByTestId('link-cover').count()) === 0)
  step('Esc leaves «Bağla» mode')

  // The dots stay big enough to catch when zoomed out.
  await fitAll()
  const small = await zoomTo(55)
  const dot = await node(card('shell 1')).locator('.react-flow__handle-right').first().boundingBox()
  if (!dot || dot.width < 13.5) fail(`at ${small}% the dot is ${dot?.width.toFixed(1)}px wide`)
  step(`at ${small}% the wire dot is ${dot.width.toFixed(1)}px on screen`)

  // A wire dropped anywhere on the orchestrator connects.
  await quick('shell')
  await until('shell 4', async () => (await cards.count()) === 4)
  await fitAll()
  await zoomTo(55)
  const from = await centre(node(card('shell 4')).locator('.react-flow__handle-right').first())
  const to = await centre(hub.locator('.orch-list'))
  await drag(page, from, to)
  await until('three wires', async () => (await edges.count()) === 3)
  await shot('3-dropped.png')
  step('a wire dropped on the middle of the orchestrator connects')

  // «Agent yarat» in an empty orchestrator starts a card and wires it.
  await quick('orchestrator')
  await until('second orchestrator', async () => (await orchestrators.count()) === 2)
  const second = orchestrators.nth(1)
  await second.getByTestId('orch-spawn').click()
  await until('a fifth card', async () => (await cards.count()) === 5)
  await until('wired to the new orchestrator', async () => (await second.getByTestId('orch-member').count()) === 1)
  await shot('4-spawned.png')
  step('«Agent yarat» in an empty orchestrator starts a card wired to it')

  // S-75 (T-117): a workspace with no consoles; «Bağla» says so as «workspace».
  await page.locator('.tab-add').click()
  await page.getByTestId('empty').waitFor()
  await quick('orchestrator')
  await until('an orchestrator alone', async () => (await orchestrators.count()) === 1 && (await cards.count()) === 0)
  await orchestrators.first().getByTestId('orch-link').click()
  const none = orchestrators.first().locator('.orch-link-none')
  await none.waitFor()
  if ((await none.innerText()) !== 'Bu workspace-də konsol yoxdur. «+» ilə yarat.') fail(`no consoles is said as «${await none.innerText()}»`)
  await sleep(200)
  await shot('5-no-consoles.png')
  step('in a workspace with no consoles «Bağla» says «Bu workspace-də konsol yoxdur», the board’s one term')
})
