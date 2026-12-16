// Where toasts sit (T-105, S-58): never over the buttons, the command bar,
// the tool rail or an open side panel (its form at the bottom included).
//
//   node web/e2e/toasts.mjs

import { fail, scenario, sleep, until } from './harness.mjs'

/** True when two boxes share any area. */
const overlap = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

await scenario(
  'toasts',
  Number(process.env.ORCH_E2E_PORT ?? 7812),
  async ({ page, shot, step, mcp }) => {
    const toasts = page.getByTestId('toast')
    /** Two toasts at once, from the board's keys: nothing to group, nothing to undo. */
    const raise = async () => {
      await page.mouse.click(300, 160)
      await page.keyboard.press('Control+g')
      await page.keyboard.press('Control+z')
      await until('two toasts', async () => (await toasts.count()) >= 2)
      await sleep(400)
    }
    /** Every toast against every named box. */
    const clear = async (where, boxes) => {
      const shown = await toasts.evaluateAll((all) => all.map((t) => t.getBoundingClientRect().toJSON()))
      for (const [name, locator] of boxes) {
        const box = await locator.boundingBox()
        if (!box) fail(`${where}: no ${name}`)
        for (const toast of shown) if (overlap(toast, box)) fail(`${where}: a toast (${Math.round(toast.x)},${Math.round(toast.y)} ${Math.round(toast.width)}×${Math.round(toast.height)}) covers ${name} (${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}×${Math.round(box.height)})`)
      }
      return shown.length
    }
    const bar = page.locator('.commandbar')
    const pills = page.getByTestId('pills')
    const rail = page.locator('.spawn-rail')

    // A task in review, its detail open with the form to send it back.
    await page.setViewportSize({ width: 1440, height: 900 })
    await mcp('create_task', { title: 'Build the API', role: 'backend', owner: 'claude', files: ['crates/**'], task: 'Build it.', criteria: ['it works'], context: 'A test task.' })
    await mcp('claim_task', { id: 'T-001' })
    await mcp('finish_task', { id: 'T-001', result: 'Done.', met: [1] })
    await page.getByTestId('tasks-toggle').click()
    const panel = page.getByTestId('tasks-panel')
    await panel.waitFor()
    await page.locator('[data-testid="task-card"][data-id="T-001"]').click()
    await page.getByTestId('review-reject').click()
    await page.getByTestId('task-detail').locator('textarea').waitFor()

    await raise()
    const wide = await clear('1440×900', [['the buttons', pills], ['the command bar', bar], ['the tool rail', rail], ['the tasks panel', panel]])
    await shot('1-wide.png')
    step(`1440×900, the tasks panel open on its form: ${wide} toasts, none over the buttons, the command bar, the tool rail or the panel`)

    // A narrow window: the bar and its buttons reach the left side.
    await page.getByTestId('tasks-toggle').click()
    await page.setViewportSize({ width: 1024, height: 700 })
    await until('the old toasts gone', async () => (await toasts.count()) === 0, 15_000)
    await raise()
    const narrow = await clear('1024×700', [['the buttons', pills], ['the command bar', bar], ['the tool rail', rail]])
    await shot('2-narrow.png')
    step(`1024×700: ${narrow} toasts, none over the buttons, the command bar or the tool rail`)
  },
  { tasks: true },
)
