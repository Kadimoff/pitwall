// Browser check of the agent catalog (T-039): the spawn list shows «Bütün
// agentlər» from the server's catalog: those on PATH can be placed, those not
// are greyed with «PATH-da yoxdur»; the person's own command from
// `catalog.json` beside the board shows and starts; a catalog agent starts
// with its own documented flags (gemini: --yolo, --resume latest); one
// without a yolo flag starts plain with a note; `spawn` knows the whole
// catalog; the composer and a card's agent menu offer the installed ones.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/catalog.mjs

import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { contrastOf, fail, scenario, screenText, sleep, until } from './harness.mjs'

const start = {
  nodes: [
    { id: 't-0', type: 'text', text: 'gemini 1', x: 0, y: 0, width: 560, height: 340, orch: { kind: 'terminal', agent: 'gemini', name: 'gemini 1', session: 'dead-0', group: null, tab: 'w1' } },
  ],
  edges: [],
  orch: { version: 1, project: 'Orch', active: 'w1', paused: [], tabs: [{ id: 'w1', name: 'Workspace 1', viewport: { x: 40, y: 40, zoom: 1 } }] },
}

await scenario(
  'catalog',
  Number(process.env.ORCH_E2E_PORT ?? 7765),
  async ({ page, board, shot, step, consoleErrors }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    writeFileSync(
      join(dirname(board), 'catalog.json'),
      JSON.stringify({ agents: [{ id: 'echoer', label: 'Echoer', command: ['sh', '-c', 'echo custom-agent-ran; exec sh'] }] }),
    )
    await page.reload()
    const cards = page.locator('[data-testid="terminal-card"]')
    const named = (name) => cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${name}$`) }) })
    const bar = page.getByTestId('command-bar')
    const fit = async () => {
      await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
      await sleep(400)
    }

    // A gone card of a catalog agent knows it can continue, once the catalog arrives.
    await until('gemini 1 offers to continue', async () => (await named('gemini 1').getByTestId('card-resume').count()) === 1, 5000)

    // The list.
    await page.getByTestId('rail-open').click()
    const list = page.getByTestId('spawn-catalog')
    await list.waitFor()
    for (const id of ['gemini', 'qwen', 'cursor', 'opencode', 'goose', 'aider', 'echoer']) {
      if (!(await page.getByTestId(`pick-${id}`).count())) fail(`${id} is not listed`)
    }
    if (await page.getByTestId('pick-gemini').isDisabled()) fail('gemini is on PATH (a fake) but cannot be picked')
    if (!(await page.getByTestId('pick-echoer').innerText()).includes('öz əmrin')) fail('the own command is not marked')
    const missing = list.locator('.spawn-item.is-missing')
    if ((await missing.count()) === 0) fail('no agent is marked as missing')
    if (!(await missing.first().getByTestId('agent-missing').count()) || !(await missing.first().locator('.spawn-pick').isDisabled())) fail('a missing agent can be picked')
    if (await missing.first().locator('.spawn-quick').count()) fail('a missing agent has a «+»')
    await shot('1-catalog.png')
    step('«Bütün agentlər»: gemini (on PATH) can be picked, the own «Echoer» is marked, those not on PATH are greyed with «PATH-da yoxdur» and no «+»')

    await page.getByTestId('quick-gemini').click()
    await until('gemini 2', async () => (await named('gemini 2').count()) === 1, 20000)
    await until('plain gemini', async () => (await screenText(named('gemini 2'))).includes('fake gemini args:[]'))
    await fit()
    await named('gemini 1').getByTestId('card-resume').click()
    await until('gemini continues', async () => (await screenText(named('gemini 1'))).includes('fake gemini args:[--resume latest]'))
    step('«+» starts gemini; a gone gemini card offers «Söhbəti davam et» and continues with --resume latest')

    // Yolo: gemini gets its own flag; the own command has none and starts plain.
    await page.evaluate(() => localStorage.setItem('orch.yolo', '1'))
    await page.reload()
    await bar.fill('spawn 1 gemini')
    await bar.press('Enter')
    await until('gemini 3', async () => (await named('gemini 3').count()) === 1, 20000)
    await fit()
    await until('yolo gemini', async () => (await screenText(named('gemini 3'))).includes('fake gemini args:[--yolo]'))
    await bar.fill('spawn 1 echoer')
    await bar.press('Enter')
    await until('echoer 1', async () => (await named('echoer 1').count()) === 1, 20000)
    await until('the note', async () => (await page.locator('.toasts').innerText()).includes('Echoer üçün yolo bayrağı yoxdur'))
    await fit()
    await until('it ran', async () => (await screenText(named('echoer 1'))).includes('custom-agent-ran'))
    await bar.fill('spawn 1 nope')
    await bar.press('Enter')
    await until('refused', async () => {
      const text = await page.locator('.toasts').innerText()
      return text.includes('«nope» agenti yoxdur') && text.includes('gemini') && text.includes('echoer')
    })
    step('with yolo on gemini starts with --yolo; «spawn 1 echoer» runs the own command plain with a note; an unknown name lists the catalog')

    // The composer and the agent menu offer the installed ones only.
    await page.getByTestId('pill-spawn').click()
    const slot = page.getByTestId('composer-slot').first()
    if (!(await slot.getByTestId('slot-gemini').count()) || !(await slot.getByTestId('slot-echoer').count())) fail('the composer does not offer installed catalog agents')
    if (await slot.getByTestId('slot-qwen').count()) fail('the composer offers an agent that is not installed')
    await page.keyboard.press('Escape')
    await named('echoer 1').getByTestId('agent-switch').click()
    if (!(await page.getByTestId('agent-pick-gemini').count())) fail('the agent menu does not offer gemini')
    await page.getByTestId('agent-pick-gemini').click()
    await until('switched', async () => (await screenText(cards.filter({ hasText: 'fake gemini args:[--yolo]' }).last())).length > 0)
    step('the composer and a card\'s agent menu offer the installed catalog agents (gemini, Echoer), not the missing ones')

    // S-116 (T-132): every agent's badge icon reads against its own background,
    // in both themes (WCAG 1.4.11 asks 3:1). Logos drawn in their own colours
    // (Claude, Codex, Antigravity, Gemini) are the brands' and are left out.
    const badges = async () => {
      const ids = await page
        .getByTestId('spawn-list')
        .evaluate((list) =>
          [...list.querySelectorAll('[data-testid^="pick-"]')]
            .filter((pick) => pick.querySelector('.agent-badge svg')?.getAttribute('stroke') === 'currentColor')
            .map((pick) => pick.dataset.testid.slice(5)),
        )
      const out = []
      for (const id of ids) out.push({ id, ratio: await contrastOf(page.getByTestId(`pick-${id}`).locator('.agent-badge')) })
      return out
    }
    // By the rail button's own state: after a reload the list comes back open
    // by itself, and a click made before the page has drawn would close it.
    const openList = async () => {
      await page.keyboard.press('Escape')
      const rail = page.getByTestId('rail-open')
      await rail.waitFor()
      await sleep(300)
      if ((await rail.getAttribute('aria-expanded')) !== 'true') await rail.click()
      await page.getByTestId('spawn-list').waitFor()
      await until('the catalog is listed', async () => (await page.getByTestId('pick-goose').count()) === 1, 5000).catch(async () => {
        await shot('x-list.png')
        fail(`the list is open but the catalog is not in it (rail-open expanded: ${await page.getByTestId('rail-open').getAttribute('aria-expanded')})`)
      })
    }
    await openList()
    const dark = await badges()
    await page.evaluate(() => localStorage.setItem('orch.theme', 'light'))
    await page.reload()
    await openList()
    if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== 'light') fail('the board did not come back light')
    const paper = await badges()
    if (paper.length < 6) fail(`only ${paper.length} badges drawn in currentColor were found`)
    const faint = paper.filter((b) => b.ratio < 3)
    if (faint.length) fail(`in the light theme these badges are under 3:1: ${faint.map((b) => `${b.id} ${b.ratio}:1`).join(', ')}`)
    const darkFaint = dark.filter((b) => b.ratio < 3)
    if (darkFaint.length) fail(`in the dark theme these badges are under 3:1: ${darkFaint.map((b) => `${b.id} ${b.ratio}:1`).join(', ')}`)
    await shot('5-light-badges.png')
    await page.evaluate(() => localStorage.setItem('orch.theme', 'dark'))
    step(`badge icons read in both themes: light ${paper.map((b) => `${b.id} ${b.ratio}`).join(', ')}; dark lowest ${Math.min(...dark.map((b) => b.ratio))}:1`)

    if (consoleErrors.length) fail(`console errors: ${consoleErrors.join(' | ')}`)
  },
  { boardText: JSON.stringify(start), fakeAgents: ['gemini'] },
)
