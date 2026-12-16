// Browser check of a quiet console and fitting placeholders (T-019): a board
// saved before a server restart opens without failed sockets or 404s.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/quiet.mjs

import { fail, scenario, sleep, until } from './harness.mjs'

// A board whose sessions died with an older server: two cards in a group,
// one loose card and an orchestrator wired to the group.
const stale = {
  nodes: [
    { id: 'g-old', type: 'group', label: 'Köhnə qrup', x: -40, y: -60, width: 1240, height: 460, orch: { kind: 'group', tab: 'w1' } },
    ...[0, 1].map((i) => ({
      id: `t-old${i}`,
      type: 'text',
      text: `shell ${i + 1}`,
      x: i * 600,
      y: 0,
      width: 560,
      height: 340,
      orch: { kind: 'terminal', agent: 'shell', name: `shell ${i + 1}`, session: `dead-${i}`, group: 'g-old', tab: 'w1' },
    })),
    { id: 't-old2', type: 'text', text: 'claude 1', x: 0, y: 460, width: 560, height: 340, orch: { kind: 'terminal', agent: 'claude', name: 'claude 1', session: 'dead-2', group: null, tab: 'w1' } },
    { id: 'o-old', type: 'text', text: 'Orkestrator', x: 1300, y: 0, width: 380, height: 440, orch: { kind: 'orchestrator', name: 'Orkestrator', tab: 'w1' } },
  ],
  edges: [{ id: 'e-old', fromNode: 'o-old', fromSide: 'left', toNode: 'g-old', toSide: 'right', orch: { kind: 'wire' } }],
}

await scenario(
  'quiet',
  Number(process.env.ORCH_E2E_PORT ?? 7786),
  async ({ page, shot, step, consoleErrors }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const cards = page.locator('[data-testid="terminal-card"]')
    await until('three cards', async () => (await cards.count()) === 3)
    await until('cards know their session is gone', async () => (await page.locator('[data-testid="terminal-card"][data-phase="gone"]').count()) === 3)
    if ((await page.locator('.react-flow__edge').count()) !== 1) fail('the saved wire did not load')
    // Let polling run a few rounds: sessions every second, tasks every 1.5 s.
    await sleep(3500)
    await shot('1-stale.png')
    if (consoleErrors.length) fail(`console errors on a stale board:\n  ${consoleErrors.join('\n  ')}`)
    step('a stale board opens with 0 console errors')

    // Tasks are off on this server: the panel says so calmly, with the command to copy.
    await page.getByRole('button', { name: 'Tapşırıqlar', exact: true }).click()
    await page.getByTestId('tasks-off').waitFor()
    // It names the command that makes the task folder (T-091, S-83), not the old `orch serve`.
    const off = await page.getByTestId('tasks-off').innerText()
    if (!off.includes('pitwall init') || off.includes('orch serve')) fail(`the tasks-off panel says: ${off}`)
    // Each command on one line, not broken at its «--» (S-89).
    const broken = await page.getByTestId('tasks-off').locator('p code').evaluateAll((all) => all.filter((c) => c.getClientRects().length > 1).map((c) => c.textContent))
    if (broken.length) fail(`commands broken over two lines: ${broken.join(', ')}`)
    await shot('2-tasks-off.png')
    await page.keyboard.press('Escape')
    if (consoleErrors.length) fail(`console errors with tasks off:\n  ${consoleErrors.join('\n  ')}`)
    step('tasks off: the panel explains it, names `pitwall init` to copy, and logs nothing')

    // Every placeholder fits inside its input.
    const tight = await page.evaluate(() => {
      const canvas = document.createElement('canvas').getContext('2d')
      return [...document.querySelectorAll('input[placeholder], textarea[placeholder]')]
        .filter((input) => input.offsetParent !== null)
        .map((input) => {
          const style = getComputedStyle(input)
          canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
          const room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
          return { text: input.placeholder, need: Math.ceil(canvas.measureText(input.placeholder).width), room: Math.floor(room) }
        })
        .filter((p) => p.need > p.room)
    })
    if (tight.length) fail(`placeholders cut off: ${JSON.stringify(tight)}`)
    step('every visible placeholder fits its input')
  },
  { boardText: JSON.stringify(stale) },
)
