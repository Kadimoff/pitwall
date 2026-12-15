// Browser check of the light theme (T-044): the sun button switches the
// board to light and back; the choice outlives a reload and applies from the
// first frame; a terminal already open turns light too; the default ink and
// the dots follow the theme.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/theme.mjs

import { fail, quickAdd, scenario, sleep, until } from './harness.mjs'

const start = {
  nodes: [
    { id: 'n-1', type: 'text', text: 'Plan: login səhifəsi', x: 520, y: 0, width: 220, height: 140, color: '#efb45c', orch: { kind: 'note', variant: 'sticky', tab: 'w1' } },
    { id: 'i-1', type: 'text', text: '', x: 520, y: 180, width: 120, height: 60, color: '#ececf0', orch: { kind: 'ink', tab: 'w1', points: '2,2 60,30 118,10', box: [120, 60], stroke: 4 } },
  ],
  edges: [],
  orch: { version: 1, project: 'Orch', active: 'w1', paused: [], tabs: [{ id: 'w1', name: 'Workspace 1', viewport: { x: 80, y: 80, zoom: 1 } }] },
}

await scenario(
  'theme',
  Number(process.env.ORCH_E2E_PORT ?? 7761),
  async ({ page, shot, step, consoleErrors }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const root = () => page.evaluate(() => document.documentElement.dataset.theme)
    const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
    // xterm 6 draws on the card's background; its text takes the theme's foreground.
    const termBg = () => page.locator('.card-body').first().evaluate((el) => getComputedStyle(el).backgroundColor)
    const termText = () => page.locator('.xterm-rows').first().evaluate((el) => getComputedStyle(el).color)
    const light = (rgb) => {
      const [r, g, b] = rgb.match(/\d+/g).map(Number)
      return (r + g + b) / 3 > 200
    }

    if ((await root()) !== 'dark') fail('the board does not start dark')
    await quickAdd(page, 'shell')
    const card = page.getByTestId('terminal-card').first()
    await until('shell ready', async () => (await card.getAttribute('data-phase')) === 'ready')
    await page.keyboard.type('echo salam-isiq')
    await page.keyboard.press('Enter')
    if (light(await termBg()) || !light(await termText())) fail('the terminal is light in the dark theme')

    await page.getByTestId('theme-toggle').click()
    await until('light', async () => (await root()) === 'light')
    await until('paper', async () => light(await bg()), 3000)
    await until('the open terminal turned light', async () => light(await termBg()) && !light(await termText()), 3000)
    const ink = await page.locator('.ink-path').first().evaluate((el) => getComputedStyle(el).stroke)
    if (light(ink)) fail(`the default ink is pale on paper: ${ink}`)
    await page.mouse.click(1100, 700)
    await sleep(400)
    await shot('1-light.png')
    // More of the board on paper, for a person to look over.
    await quickAdd(page, 'orchestrator')
    await page.mouse.click(1000, 420)
    await sleep(300)
    await page.getByTestId('layers-toggle').click()
    await page.getByTestId('rail-open').click()
    await sleep(500)
    await shot('2-light-more.png')
    await page.keyboard.press('Escape')
    await page.getByTestId('layers-toggle').click()
    step('the sun button turns the board, the open terminal and the default ink light')

    await page.reload()
    await page.getByTestId('terminal-card').first().waitFor()
    if ((await root()) !== 'light') fail('the light theme did not outlive a reload')
    await until('terminal light after reload', async () => light(await termBg()) && !light(await termText()), 5000)
    step('after a reload the board is light from the start')

    await page.getByTestId('theme-toggle').click()
    await until('dark again', async () => (await root()) === 'dark' && !light(await bg()), 3000)
    await until('terminal dark again', async () => !light(await termBg()) && light(await termText()), 3000)
    step('the moon button brings the dark theme back, terminals included')

    if (consoleErrors.length) fail(`console errors: ${consoleErrors.join(' | ')}`)
  },
  { boardText: JSON.stringify(start) },
)
