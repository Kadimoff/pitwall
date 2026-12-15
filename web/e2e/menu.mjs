// Browser check of the right-click menus (T-074, P-41): on empty board a ring
// of seven buttons opens around the pointer (paste and group off until there
// is something to paste or group); a note, a shape, an agent and a paste land
// where the board was clicked; on a node a list opens: Dublikat, Kopyala, Önə
// gətir, and Sil, which a running terminal does not offer; «Main et» marks an
// agent card as the main agent; inside a terminal the board's menus stay shut;
// Escape closes them.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/menu.mjs

import { fail, quickAdd, scenario, sleep, until } from './harness.mjs'

await scenario(
  'menu',
  Number(process.env.ORCH_E2E_PORT ?? 7797),
  async ({ page, shot, step }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const ring = page.getByTestId('radial-menu')
    const list = page.getByTestId('node-menu')
    const item = (action) => ring.locator(`[data-testid="radial-item"][data-action="${action}"]`)
    const entry = (action) => list.locator(`[data-testid="node-menu-item"][data-action="${action}"]`)
    const notes = page.locator('[data-testid="note"][data-variant="sticky"]')
    const cards = page.getByTestId('terminal-card')
    const card = (name) => cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${name}$`) }) })
    const right = async (x, y) => {
      await page.mouse.click(x, y, { button: 'right' })
      await sleep(80)
    }
    /** The node under the point, by its box. */
    const holds = async (locator, x, y) => {
      const box = await locator.boundingBox()
      return !!box && box.x <= x && x <= box.x + box.width && box.y <= y && y <= box.y + box.height
    }
    // The ring itself is a point; its buttons stand around it.
    const ringOpen = () => ring.getByTestId('radial-item').first().waitFor()
    const order = () => page.locator('.react-flow__node').evaluateAll((els) => els.map((el) => el.getAttribute('data-id')))

    await page.getByTestId('empty').waitFor()
    await right(700, 420)
    await ringOpen()
    if ((await ring.getByTestId('radial-item').count()) !== 7) fail(`the ring has ${await ring.getByTestId('radial-item').count()} buttons`)
    if (!(await item('paste').isDisabled()) || !(await item('group').isDisabled())) fail('paste or group is on with nothing to paste or group')
    const box = await ring.boundingBox()
    if (Math.abs(box.x - 700) > 2 || Math.abs(box.y - 420) > 2) fail(`the ring is centred at ${box.x},${box.y}, not on the pointer`)
    await item('note').hover()
    await sleep(350)
    if (!(await ring.innerText()).includes('Qeyd')) fail('the middle does not name the button under the pointer')
    await shot('1-ring.png')
    await item('note').click()
    await until('a note', async () => (await notes.count()) === 1)
    if (await ring.count()) fail('the ring stayed open after a pick')
    if (!(await holds(notes.first(), 700, 420))) fail('the note is not where the board was clicked')
    step('right click on empty board: a ring of 7 around the pointer (paste, group off), the middle names the hovered one; «Qeyd» puts a note there and closes it')

    await right(300, 300)
    await ringOpen()
    await page.keyboard.press('Escape')
    await until('closed by Escape', async () => (await ring.count()) === 0)
    await right(300, 300)
    await ringOpen()
    await page.mouse.click(1200, 160)
    await until('closed by a click elsewhere', async () => (await ring.count()) === 0)
    await right(1000, 300)
    await item('shape').click()
    const shape = page.locator('[data-testid="note"][data-variant="rect"]')
    await until('a shape', async () => (await shape.count()) === 1)
    if (!(await holds(shape, 1000, 300))) fail('the shape is not where the board was clicked')
    step('Escape and a click elsewhere close it; «Fiqur» puts a rectangle where the board was clicked')

    const first = await notes.first().evaluate((el) => el.closest('.react-flow__node')?.getAttribute('data-id') ?? '')
    const noteBox = await notes.first().boundingBox()
    await right(noteBox.x + 30, noteBox.y + 60)
    await list.waitFor()
    const actions = await list.getByTestId('node-menu-item').evaluateAll((els) => els.map((el) => el.getAttribute('data-action')))
    if (JSON.stringify(actions) !== '["duplicate","copy","front","delete"]') fail(`a note's menu: ${actions}`)
    await sleep(250)
    await shot('2-node.png')
    await entry('duplicate').click()
    await until('duplicated', async () => (await notes.count()) === 2)
    step('right click on a note: Dublikat, Kopyala, Önə gətir, Sil; «Dublikat» makes a second note')

    await right(noteBox.x + 30, noteBox.y + 60)
    await entry('copy').click()
    await right(420, 660)
    if (await item('paste').isDisabled()) fail('paste is off after «Kopyala»')
    await item('paste').click()
    await until('pasted', async () => (await notes.count()) === 3)
    const pasted = (await order()).at(-1)
    if (!(await holds(page.locator(`.react-flow__node[data-id="${pasted}"]`), 420, 660))) fail('the paste is not where the board was clicked')
    step('«Kopyala», then «Yapışdır» on the ring puts the copy where the board was clicked')

    if ((await order()).at(-1) === first) fail('the first note is already in front')
    await right(noteBox.x + 30, noteBox.y + 60)
    await entry('front').click()
    await until('in front', async () => (await order()).at(-1) === first)
    step('«Önə gətir» puts the note over the others (last in the board’s order)')

    await right(1000, 640)
    await item('agent').click()
    await until('a shell', async () => (await cards.count()) === 1)
    await until('running', async () => (await cards.first().getAttribute('data-phase')) === 'ready')
    if (!(await holds(cards.first(), 1000, 640))) fail('the agent is not where the board was clicked')
    const head = await cards.first().locator('.card-head').boundingBox()
    await right(head.x + head.width / 2, head.y + head.height / 2)
    await list.waitFor()
    const live = await list.getByTestId('node-menu-item').evaluateAll((els) => els.map((el) => el.getAttribute('data-action')))
    if (live.includes('delete') || live.includes('main')) fail(`a running shell offers ${live}`)
    await page.keyboard.press('Escape')
    await until('list closed', async () => (await list.count()) === 0)
    const screen = await cards.first().locator('.xterm-screen').boundingBox()
    await cards.first().locator('.card-name').click()
    await right(screen.x + 60, screen.y + 40)
    await sleep(200)
    if ((await list.count()) || (await ring.count())) fail('a right click inside the terminal opened a board menu')
    step('«Agent» starts one where the board was clicked; a running terminal has no «Sil»; inside it, a right click is the terminal’s')

    await quickAdd(page, 'claude')
    await until('claude', async () => (await card('claude 1').count()) === 1)
    // The camera glides to the new card: measure once it is still.
    await sleep(900)
    const top = await card('claude 1').locator('.card-head').boundingBox()
    await right(top.x + top.width / 2, top.y + top.height / 2)
    await entry('main').click()
    await card('claude 1').getByTestId('card-main').waitFor()
    await right(top.x + top.width / 2, top.y + top.height / 2)
    await list.waitFor()
    if (await entry('main').count()) fail('«Main et» is still offered on the main agent')
    await page.keyboard.press('Escape')
    step('«Main et» on an agent card gives it the MAIN mark, and is not offered again')

    await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
    await sleep(500)
    await card('shell 1').locator('.card-name').click()
    await card('claude 1').locator('.card-name').click({ modifiers: ['Control'] })
    // An empty spot of board to right-click.
    const spot = await page.evaluate(() => {
      for (let y = 120; y < 800; y += 40) for (let x = 120; x < 1300; x += 40) if (document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y }
      return null
    })
    if (!spot) fail('no empty spot of board on screen')
    await right(spot.x, spot.y)
    if (await item('group').isDisabled()) fail('group is off with two cards picked')
    await item('group').click()
    await until('a group', async () => (await page.locator('.react-flow__node-group').count()) === 1)
    step('with two cards picked, «Qrup» on the ring groups them')
  },
  { fakeAgents: ['claude'] },
)
