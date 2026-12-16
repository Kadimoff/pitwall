// Browser check of layers (T-032): the right toolbar lists every node of the
// workspace, a group with its cards under it; the eye hides a node (a group
// with its cards, and the wires go with them) and the lock keeps it in place,
// keeps its size and keeps it on the board; both survive a reload and a
// workspace switch.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/layers.mjs

import { centre, drag, fail, scenario, sleep, until } from './harness.mjs'

const shell = (id, name, x, y, group = null) => ({
  id,
  type: 'text',
  text: name,
  x,
  y,
  width: 520,
  height: 300,
  orch: { kind: 'terminal', agent: 'shell', name, session: null, group, tab: 'w1' },
})
const before = {
  nodes: [
    { id: 'g-a', type: 'group', label: 'Qrup A', x: 0, y: 0, width: 1120, height: 380, orch: { kind: 'group', tab: 'w1' } },
    shell('t-1', 'shell 1', 20, 50, 'g-a'),
    shell('t-2', 'shell 2', 580, 50, 'g-a'),
    shell('t-3', 'shell 3', 0, 460),
    { id: 'o-1', type: 'text', text: 'Orkestrator', x: 1240, y: 0, width: 380, height: 440, orch: { kind: 'orchestrator', name: 'Orkestrator', tab: 'w1' } },
  ],
  edges: [{ id: 'e-1', fromNode: 'o-1', fromSide: 'left', toNode: 't-3', toSide: 'right', orch: { kind: 'wire' } }],
}

await scenario(
  'layers',
  Number(process.env.ORCH_E2E_PORT ?? 7773),
  async ({ page, shot, step }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const cards = page.locator('[data-testid="terminal-card"]')
    const named = (name) => cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${name}$`) }) })
    const panel = page.getByTestId('layers')
    const row = (id) => panel.locator(`[data-testid="layer"][data-node="${id}"]`)
    const edges = page.locator('.react-flow__edge')

    await until('three cards', async () => (await cards.count()) === 3)
    await page.getByTestId('mission-toggle').click()
    await page.getByTestId('layers-toggle').click()
    await panel.waitFor()
    if (await page.getByTestId('mission').count()) fail('the mission map stayed open beside the layers')
    const order = await panel.locator('.layer-text').allInnerTexts()
    if (order.join(',') !== 'Qrup A,shell 1,shell 2,Orkestrator,shell 3') fail(`order: ${order}`)
    if ((await panel.locator('.layer.depth-1').count()) !== 2) fail('the group cards are not under the group')
    await sleep(250)
    await shot('1-layers.png')
    step('«Laylar»: Qrup A → shell 1, shell 2; Orkestrator; shell 3; it replaces the mission map')

    // The eye: shell 3 goes, and its wire with it.
    if ((await edges.count()) !== 1) fail('the wire is not drawn')
    await row('t-3').hover()
    await row('t-3').getByTestId('layer-eye').click()
    await until('shell 3 hidden', async () => (await named('shell 3').count()) === 0)
    // The wire goes a frame after the card (S-97): wait for it, do not look once.
    await until('the wire to a hidden card is gone', async () => (await edges.count()) === 0)
    if (!(await row('t-3').getAttribute('class')).includes('is-off')) fail('the row does not look hidden')
    if (!(await panel.locator('.mission-sub').innerText()).includes('1 gizli')) fail('the header does not count the hidden one')
    // A hidden group hides its cards, and their rows cannot be followed.
    await row('g-a').hover()
    await row('g-a').getByTestId('layer-eye').click()
    await until('the group and its cards hidden', async () => (await cards.count()) === 0 && (await page.getByTestId('group').count()) === 0)
    if (!(await row('t-1').locator('.layer-name').isDisabled())) fail('a card in a hidden group can still be followed')
    await shot('2-hidden.png')
    step('the eye hides shell 3 and its wire; hiding Qrup A hides shell 1 and shell 2 too')

    // Kept across a reload and a workspace switch.
    await sleep(1500)
    await page.reload()
    await page.getByTestId('orchestrator').waitFor()
    await sleep(600)
    if ((await cards.count()) !== 0) fail('hidden cards came back after a reload')
    await page.locator('.tab-add, [aria-label="Yeni workspace"]').first().click()
    await until('second workspace', async () => (await page.getByTestId('tab').count()) === 2)
    await page.getByTestId('tab').first().click()
    await page.getByTestId('orchestrator').waitFor()
    await sleep(400)
    if ((await cards.count()) !== 0) fail('hidden cards came back after a workspace switch')
    // The open panel is remembered too.
    if (!(await panel.count())) fail('the layers panel did not stay open across a reload')
    await panel.getByTestId('layers-show-all').click()
    await until('all back', async () => (await cards.count()) === 3 && (await edges.count()) === 1)
    step('hidden stays hidden after a reload and a workspace switch; «Hamısını göstər» brings all back with the wire')

    // The lock: no moving, no resizing, no closing.
    await row('t-3').hover()
    await row('t-3').getByTestId('layer-lock').click()
    await named('shell 3').getByTestId('locked-mark').waitFor()
    await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
    await sleep(500)
    const head = named('shell 3').locator('.card-head')
    // Dragging a locked card pans the board, so measure it against the orchestrator.
    const offset = async () => {
      const card = await named('shell 3').boundingBox()
      const hub = await page.getByTestId('orchestrator').boundingBox()
      return { x: card.x - hub.x, y: card.y - hub.y }
    }
    const before = await offset()
    const from = await centre(head.locator('.card-agent'))
    await drag(page, from, { x: from.x + 160, y: from.y + 90 })
    await sleep(300)
    const after = await offset()
    if (Math.abs(after.x - before.x) > 2 || Math.abs(after.y - before.y) > 2) fail(`a locked card moved: ${JSON.stringify(before)} → ${JSON.stringify(after)}`)
    await head.locator('.card-agent').click()
    await sleep(200)
    const handles = await page.locator('.react-flow__node:has([data-testid="locked-mark"]) .card-handle').count()
    if (handles) fail(`a selected locked card shows ${handles} resize handles`)
    if (!(await named('shell 3').getByRole('button', { name: 'Bağla' }).isDisabled())) fail('a locked card can be closed')
    await shot('3-locked.png')
    step('a locked card shows a lock, does not move, shows no resize handles and cannot be closed')

    await row('t-3').hover()
    await row('t-3').getByTestId('layer-lock').click()
    await until('unlocked', async () => (await named('shell 3').getByTestId('locked-mark').count()) === 0)
    const from2 = await centre(head.locator('.card-agent'))
    await drag(page, from2, { x: from2.x + 160, y: from2.y + 90 })
    await sleep(300)
    const moved = await offset()
    if (Math.abs(moved.x - before.x) < 40) fail('an unlocked card does not move')
    step('unlocked, it moves again')
  },
  { boardText: JSON.stringify(before) },
)
