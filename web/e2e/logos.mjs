// Browser check of the agents' own marks and of terminal type that grows with
// its card (T-078, the person's request of 2026-12-15 19:40): the rail, the
// rail panel and a card's header show Claude's, Antigravity's and Codex's own
// marks, centred in their buttons; a terminal keeps 13 px type at its usual
// size, and a card stretched wide gets bigger type instead of hundreds of tiny
// columns.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/logos.mjs

import { fail, scenario, sleep, until } from './harness.mjs'

// A terminal at its usual size and one stretched wide (as the person's Main was: 2112 × 1508).
const term = (id, x, y, width, height, name) => ({
  id,
  type: 'text',
  text: `Shell: ${name}`,
  x,
  y,
  width,
  height,
  orch: { kind: 'terminal', tab: 'w1', agent: 'shell', name, session: null },
})
const boardText = JSON.stringify({
  nodes: [term('t-1', 0, 0, 560, 340, 'adi'), term('t-2', 0, 420, 2112, 1508, 'enli')],
  edges: [],
  orch: { version: 1, project: 'Orch', active: 'w1', paused: [], tabs: [{ id: 'w1', name: 'Workspace 1', viewport: { x: 120, y: 80, zoom: 0.4 } }] },
})

await scenario(
  'logos',
  Number(process.env.ORCH_E2E_PORT ?? 7801),
  async ({ page, shot, step }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const rail = (id) => page.getByTestId(`spawn-${id}`)

    // The rail: each agent's own mark, centred in its button.
    for (const id of ['claude', 'agy', 'codex']) {
      const mark = rail(id).locator(`svg[data-logo="${id}"]`)
      await mark.waitFor({ timeout: 10_000 }).catch(() => undefined)
      if ((await mark.count()) !== 1) fail(`the rail's ${id} button has no ${id} mark`)
      const outer = await rail(id).boundingBox()
      const inner = await mark.boundingBox()
      const dx = Math.abs(outer.x + outer.width / 2 - (inner.x + inner.width / 2))
      const dy = Math.abs(outer.y + outer.height / 2 - (inner.y + inner.height / 2))
      if (dx > 1 || dy > 1) fail(`the ${id} mark sits ${dx.toFixed(1)},${dy.toFixed(1)} px off the centre of its button`)
      if (inner.width < 14 || inner.width > 18) fail(`the ${id} mark is ${inner.width} px wide`)
    }
    const claudeFill = await rail('claude').locator('svg path').first().getAttribute('fill')
    if (claudeFill?.toUpperCase() !== '#D97757') fail(`Claude's mark is ${claudeFill}, not Claude orange`)
    if ((await rail('shell').locator('svg[data-logo]').count()) !== 0) fail('the shell got a brand mark')
    await rail('claude').hover()
    await sleep(250)
    await shot('1-rail.png')
    step('the rail shows Claude’s spark (in Claude orange), Antigravity’s arch and Codex’s mark, each centred in its button; the shell keeps its plain icon')

    await page.getByTestId('rail-open').click()
    for (const id of ['claude', 'agy', 'codex']) {
      await page.getByTestId(`pick-${id}`).waitFor()
      if ((await page.getByTestId(`pick-${id}`).locator(`svg[data-logo="${id}"]`).count()) !== 1) fail(`the rail panel has no ${id} mark`)
    }
    await page.getByTestId('rail-open').click()
    step('the rail panel lists them with the same marks')

    const cards = page.getByTestId('terminal-card')
    const card = (name) => cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${name}$`) }) })
    const fontOf = (name) => card(name).locator('.xterm-rows').evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
    await until('both terminals drawn', async () => (await page.locator('.xterm-rows').count()) === 2)
    await until('type set', async () => (await fontOf('enli')) > 13, 5000).catch(() => undefined)
    if ((await fontOf('adi')) !== 13) fail(`a usual card has ${await fontOf('adi')} px type`)
    step('a terminal at its usual size keeps 13 px type')

    const wide = await fontOf('enli')
    const width = await card('enli').locator('.card-body').evaluate((el) => el.clientWidth)
    const cols = Math.floor(width / (wide * 0.6))
    if (wide < 18) fail(`a 2112 px wide card has ${wide} px type`)
    const headZoom = (name) => card(name).locator('.card-head').evaluate((el) => Number(getComputedStyle(el).zoom))
    if ((await headZoom('adi')) !== 1) fail(`a usual card's header is zoomed ${await headZoom('adi')}×`)
    if (Math.abs((await headZoom('enli')) - wide / 13) > 0.01) fail(`the wide card's header is zoomed ${await headZoom('enli')}×, not ${wide / 13}×`)
    if (cols > 140) fail(`a 2112 px wide card shows ${cols} columns`)
    await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
    await sleep(600)
    await shot('2-wide.png')
    step(`a card stretched wide (2112 px) gets ${wide} px type, about ${cols} columns, not hundreds of tiny ones; its header grows ${(wide / 13).toFixed(2)}× with it`)
  },
  { boardText },
)
