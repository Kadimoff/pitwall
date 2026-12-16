// Browser check of a dragged card staying under the pointer (T-084, S-40):
// the drag is measured from the press, not from where the pointer was once it
// passed the 3 px threshold, so a quick flick (one move event), a slow drag,
// two picked cards and a card in a group all land where the pointer took them
// (snapped to the 8 px grid); a click with a small wobble moves nothing. The
// frame round a box selection drags its cards the same way (T-087, S-76).
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/follow.mjs

import { readFileSync } from 'node:fs'
import { fail, scenario, sleep, until } from './harness.mjs'

const note = (id, x, y, text) => ({
  id,
  type: 'text',
  text,
  x,
  y,
  width: 224,
  height: 120,
  orch: { kind: 'note', tab: 'w1', variant: 'sticky' },
})
const boardText = JSON.stringify({
  nodes: [
    note('n-1', 200, 160, 'Bir'),
    note('n-2', 600, 160, 'İki'),
    note('n-3', 200, 520, 'Üç'),
    { id: 'g-1', type: 'group', label: 'Qrup', x: 640, y: 400, width: 560, height: 320, orch: { kind: 'group', tab: 'w1' } },
    {
      id: 't-1',
      type: 'text',
      text: '',
      x: 672,
      y: 456,
      width: 400,
      height: 200,
      orch: { kind: 'terminal', tab: 'w1', agent: 'shell', name: 'shell 1', session: null, group: 'g-1' },
    },
  ],
  edges: [],
  orch: { version: 1, project: 'Pitwall', active: 'w1', paused: [], tabs: [{ id: 'w1', name: 'Workspace 1', viewport: { x: 0, y: 0, zoom: 1 } }] },
})
const snap = (v) => Math.round(v / 8) * 8

await scenario(
  'follow',
  Number(process.env.ORCH_E2E_PORT ?? 7807),
  async ({ page, board, shot, step }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const node = (id) => page.locator(`.react-flow__node[data-id="${id}"]`)
    const at = (id) =>
      node(id).evaluate((el) => {
        const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(el.style.transform)
        return m ? `${Math.round(Number(m[1]))},${Math.round(Number(m[2]))}` : null
      })
    const expect = async (id, x, y, when) => {
      const now = await at(id)
      if (now !== `${x},${y}`) fail(`${when}: ${id} is at ${now}, not ${x},${y}`)
    }
    const press = async (id, dx = 30, dy = 60) => {
      const box = await node(id).boundingBox()
      const start = { x: box.x + dx, y: box.y + dy }
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      return start
    }
    await until('the board', async () => (await page.locator('.react-flow__node').count()) === 5)

    // A flick: the first move event is already 270 px away, past the threshold in one go.
    let start = await press('n-1')
    await page.mouse.move(start.x + 237, start.y + 141)
    await sleep(120)
    await expect('n-1', snap(200 + 237), snap(160 + 141), 'mid-flick')
    // A dot where the pointer is, for the picture: it sits on the card where the card was pressed.
    await page.evaluate(({ x, y }) => {
      const dot = document.createElement('div')
      dot.id = 'pointer-dot'
      dot.style.cssText = `position:fixed;left:${x - 5}px;top:${y - 5}px;width:10px;height:10px;border-radius:50%;background:#e5484d;z-index:99999;pointer-events:none`
      document.body.append(dot)
    }, { x: start.x + 237, y: start.y + 141 })
    await shot('1-flick.png')
    await page.evaluate(() => document.getElementById('pointer-dot')?.remove())
    const box = await node('n-1').boundingBox()
    const off = { x: start.x + 237 - box.x, y: start.y + 141 - box.y }
    if (Math.abs(off.x - 30) > 4 || Math.abs(off.y - 60) > 4) fail(`the pointer is ${off.x},${off.y} into the card, pressed at 30,60`)
    await page.mouse.up()
    await sleep(150)
    await expect('n-1', 440, 304, 'after the flick')
    step('a flick (one move event, 270 px): the card is under the pointer at the point it was pressed, mid-drag and after (440,304)')

    // A slow drag in twelve steps.
    start = await press('n-1')
    for (let i = 1; i <= 12; i++) await page.mouse.move(start.x - (123 * i) / 12, start.y + (205 * i) / 12)
    await sleep(120)
    await expect('n-1', snap(440 - 123), snap(304 + 205), 'mid-drag')
    await page.mouse.up()
    step('a slow drag of −123,+205 in twelve steps lands at 320,512: the 3 px before the drag started count too')

    // A click with a wobble under the threshold moves nothing.
    start = await press('n-3')
    await page.mouse.move(start.x + 1, start.y + 2)
    await page.mouse.up()
    await sleep(150)
    await expect('n-3', 200, 520, 'after a click')
    step('a click with a 2 px wobble leaves the card where it was')

    // Two picked cards go the same way.
    await node('n-2').click({ position: { x: 30, y: 10 }, modifiers: ['Control'] })
    await until('two picked', async () => (await page.locator('.react-flow__node.selected').count()) === 2)
    start = await press('n-2', 30, 60)
    await page.mouse.move(start.x + 5, start.y + 3)
    await page.mouse.move(start.x + 101, start.y - 43, { steps: 4 })
    await sleep(120)
    await page.mouse.up()
    await sleep(150)
    const dx = snap(600 + 101) - 600
    const dy = snap(160 - 43) - 160
    await expect('n-2', 600 + dx, 160 + dy, 'two picked, the pressed one')
    await expect('n-3', 200 + dx, 520 + dy, 'two picked, the other one')
    step(`two picked cards both go ${dx},${dy}: the pressed one snaps, the other keeps its distance`)

    // A card in a group (its place is kept relative to the group).
    await page.locator('.react-flow__pane').click({ position: { x: 1300, y: 120 } })
    const head = node('t-1').locator('.card-head')
    const hb = await head.boundingBox()
    start = { x: hb.x + 60, y: hb.y + hb.height / 2 }
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(start.x + 51, start.y + 29, { steps: 3 })
    await sleep(120)
    await page.mouse.up()
    await sleep(200)
    await expect('t-1', snap(672 + 51), snap(456 + 29), 'the card in the group')
    step('a card in a group, dragged +51,+29 by its header, lands at 720,488 and stays in the group')

    // A box selection (Shift + drag on the board) round n-1 and n-3, then a flick of its frame.
    await page.locator('.react-flow__pane').click({ position: { x: 1300, y: 120 } })
    const pane = await page.locator('.react-flow__pane').boundingBox()
    const screen = (x, y) => ({ x: pane.x + x, y: pane.y + y })
    const from = screen(280, 456)
    const to = screen(568, 656)
    await page.keyboard.down('Shift')
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 6 })
    await page.mouse.up()
    await page.keyboard.up('Shift')
    await until('n-1 and n-3 boxed', async () => {
      const picked = await page.locator('.react-flow__node.selected').evaluateAll((els) => els.map((el) => el.dataset.id).sort().join(','))
      return picked === 'n-1,n-3'
    })
    const frame = page.locator('.react-flow__nodesselection-rect')
    const fb = await frame.boundingBox()
    if (!fb) fail('no frame round the box selection')
    start = { x: fb.x + 40, y: fb.y + 40 }
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(start.x + 173, start.y - 91)
    await sleep(120)
    await expect('n-1', 320 + 176, 512 - 88, 'mid-flick of the frame')
    await expect('n-3', 304 + 176, 480 - 88, 'mid-flick of the frame, the other card')
    await shot('2-frame.png')
    await page.mouse.up()
    await sleep(150)
    await expect('n-1', 496, 424, 'after the frame flick')
    await expect('n-3', 480, 392, 'after the frame flick, the other card')
    step('the frame round a box selection, flicked +173,−91 in one move event: both cards go +176,−88 at once, mid-drag and after')

    await until('saved', async () => {
      const saved = JSON.parse(readFileSync(board, 'utf8'))
      const n1 = saved.nodes.find((n) => n.id === 'n-1')
      const t1 = saved.nodes.find((n) => n.id === 't-1')
      const n3 = saved.nodes.find((n) => n.id === 'n-3')
      return n1?.x === 496 && n1?.y === 424 && n3?.x === 480 && n3?.y === 392 && t1?.x === 720 && t1?.y === 488 && t1?.orch?.group === 'g-1'
    })
    await shot('3-after.png')
    step('the board file has the new places (n-1 496,424; n-3 480,392; t-1 720,488 in g-1)')
  },
  { boardText },
)
