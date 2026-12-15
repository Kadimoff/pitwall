// Browser check of the tools' single keys (T-081, P-46): P picks the pen, E
// the eraser, V goes back to picking (the rail's «Seçim» lights up), T starts
// placing the last agent used and X opens and closes the mission map. In the
// command bar and in a terminal the same letters are typed, and no tool
// changes. The tooltips and the shortcuts list name the keys.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/singlekeys.mjs

import { fail, hasLine, intoTerminal, scenario, screenText, sleep, until } from './harness.mjs'

await scenario(
  'singlekeys',
  Number(process.env.ORCH_E2E_PORT ?? 7804),
  async ({ page, shot, step }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const bar = page.getByTestId('command-bar')
    const picked = async () => {
      const ids = []
      for (const id of ['claude', 'shell', 'pen', 'eraser']) {
        if ((await page.getByTestId(`spawn-${id}`).getAttribute('class'))?.includes('is-picked')) ids.push(id)
      }
      return ids.join(',')
    }
    const select = page.getByTestId('rail-select')
    const board = page.locator('.react-flow__pane')
    await page.getByTestId('empty').waitFor()
    await board.click({ position: { x: 900, y: 150 } })

    await page.keyboard.press('p')
    await until('P picks the pen', async () => (await picked()) === 'pen')
    if ((await select.getAttribute('aria-pressed')) !== 'false') fail('«Seçim» stays on while the pen is picked')
    await page.keyboard.press('e')
    await until('E picks the eraser', async () => (await picked()) === 'eraser')
    await page.keyboard.press('v')
    await until('V drops the tool', async () => (await picked()) === '')
    if ((await select.getAttribute('aria-pressed')) !== 'true') fail('«Seçim» is not on after V')
    step('P → pen, E → eraser, V → no tool («Seçim» on)')

    if (!(await page.getByTestId('spawn-pen').getAttribute('title'))?.endsWith('· P')) fail('the pen tooltip has no P')
    if (!(await page.getByTestId('spawn-eraser').getAttribute('title'))?.endsWith('· E')) fail('the eraser tooltip has no E')
    if (!(await select.getAttribute('title'))?.endsWith('· V')) fail('«Seçim» tooltip has no V')
    await bar.fill('spawn 1 claude')
    await bar.press('Enter')
    await until('claude 1 ready', async () => (await page.locator('[data-testid="terminal-card"][data-phase="ready"]').count()) === 1, 20_000)
    await board.click({ position: { x: 1100, y: 600 } })
    if (!(await page.getByTestId('spawn-claude').getAttribute('title'))?.endsWith('· T')) fail('the last agent tooltip has no T')
    await page.keyboard.press('t')
    await until('T starts placing claude', async () => (await picked()) === 'claude')
    await board.click({ position: { x: 1000, y: 560 } })
    await until('a second claude card', async () => (await page.getByTestId('terminal-card').count()) === 2, 20_000)
    step('T starts placing the last agent (Claude Code, its tooltip says «· T»); a click puts the card down')

    await page.keyboard.press('x')
    await page.getByTestId('mission').waitFor()
    await page.keyboard.press('x')
    await until('X closes the map', async () => (await page.getByTestId('mission').count()) === 0)
    step('X opens the mission map, X again closes it')

    await bar.click()
    await bar.pressSequentially('pevxt')
    await sleep(200)
    if ((await bar.inputValue()) !== 'pevxt') fail(`the bar holds «${await bar.inputValue()}»`)
    if ((await picked()) !== '' || (await page.getByTestId('mission').count()) > 0) fail('a letter in the command bar changed a tool')
    await bar.fill('')
    const card = page.getByTestId('terminal-card').first()
    await intoTerminal(card)
    await page.keyboard.type('echo tek-$((2+3))-pevx')
    await page.keyboard.press('Enter')
    await until('the terminal got the letters', async () => hasLine(await screenText(card), 'tek-5-pevx'))
    if ((await picked()) !== '' || (await page.getByTestId('mission').count()) > 0) fail('a letter in a terminal changed a tool')
    step('in the command bar and in a terminal the letters are typed; no tool changes, the map stays shut')

    await board.click({ position: { x: 900, y: 150 } })
    await page.keyboard.press('p')
    await page.getByRole('button', { name: 'Qısayollar' }).click()
    const help = page.locator('.popover.shortcuts')
    await help.waitFor()
    const text = await help.innerText()
    if (!text.includes('V · T · P · E') || !text.includes('Missiya xəritəsini aç / bağla')) fail('the shortcuts list does not name the keys')
    // The list stays between the top bar and the command bar; a long one scrolls.
    const box = await help.boundingBox()
    const barBox = await bar.boundingBox()
    if (!box || !barBox || box.y < 44 || box.y + box.height > barBox.y - 40) fail(`the shortcuts list runs off: ${JSON.stringify(box)} bar ${JSON.stringify(barBox)}`)
    await sleep(200)
    await shot('1-keys.png')
    step('the shortcuts list names V · T · P · E and X, and stays between the top bar and the command bar')
  },
  { fakeAgents: ['claude'] },
)
