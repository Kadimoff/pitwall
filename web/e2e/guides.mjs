// Browser check of the alignment guides (T-070, P-40): while a note is dragged,
// a thin line shows where its top edges or left edges meet another node's;
// nothing is pulled into line (one grid step off: no line, and the note stays
// there); two picked notes are measured as one box (their common centre meets
// a fourth note's); the line is one pixel thick; on release the lines go; in
// the light theme the lines show and a sticky note's words are dark.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/guides.mjs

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
// All on the 8 px grid, so a drag lands where it is sent.
const boardText = JSON.stringify({
  nodes: [note('n-1', 200, 160, 'Bir'), note('n-2', 600, 416, 'İki'), note('n-3', 904, 160, 'Üç'), note('n-4', 564, 704, 'Dörd')],
  edges: [],
  orch: { version: 1, project: 'Orch', active: 'w1', paused: [], tabs: [{ id: 'w1', name: 'Workspace 1', viewport: { x: 0, y: 0, zoom: 1 } }] },
})

await scenario(
  'guides',
  Number(process.env.ORCH_E2E_PORT ?? 7795),
  async ({ page, shot, step }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const notes = page.getByTestId('note')
    const guides = page.getByTestId('guide')
    const axis = (a) => page.locator(`[data-testid="guide"][data-axis="${a}"]`)
    const at = (id) =>
      page.locator(`.react-flow__node[data-id="${id}"]`).evaluate((el) => {
        const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(el.style.transform)
        return m ? `${Math.round(Number(m[1]))},${Math.round(Number(m[2]))}` : null
      })
    const ats = async (a) => (await axis(a).evaluateAll((els) => els.map((el) => Number(el.getAttribute('data-at'))))).sort((p, q) => p - q)
    await until('the board', async () => (await notes.count()) === 4)

    // A drag starts once the pointer has gone past the threshold (4 px down
    // here), but counts from the press (S-40): moves are from the press point.
    // Zoom 1: flow = screen.
    const grab = async (id) => {
      const box = await page.locator(`.react-flow__node[data-id="${id}"]`).boundingBox()
      const start = { x: box.x + 30, y: box.y + 60 }
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(start.x, start.y + 4)
      await sleep(80)
      return async (dx, dy) => {
        await page.mouse.move(start.x + dx, start.y + dy, { steps: 8 })
        await sleep(150)
      }
    }
    const to = await grab('n-2')

    // n-2 to (600, 160): its top, middle and bottom meet n-1's and n-3's.
    await to(0, -256)
    if ((await at('n-2')) !== '600,160') fail(`n-2 is at ${await at('n-2')}, not 600,160`)
    const ys = await ats('y')
    if (JSON.stringify(ys) !== '[160,220,280]') fail(`horizontal lines at ${ys}, not 160, 220, 280`)
    if (await axis('x').count()) fail(`vertical lines at ${await ats('x')} with no left edge in line`)
    const line = await axis('y').first().boundingBox()
    if (line.height > 1.5) fail(`a line is ${line.height}px thick`)
    // It runs across n-1 and n-3, both of them.
    if (line.x > 200 || line.x + line.width < 1128) fail(`the line runs ${line.x}…${line.x + line.width}, not across n-1 and n-3`)
    await shot('1-tops.png')
    step('dragged level with two notes: lines at their top, middle and bottom (160, 220, 280), 1 px thick, across both')

    // n-2 to (200, 416): its edges and centre meet n-1's.
    await to(-400, 0)
    const xs = await ats('x')
    if (JSON.stringify(xs) !== '[200,312,424]') fail(`vertical lines at ${xs}, not 200, 312, 424`)
    if (await axis('y').count()) fail(`horizontal lines at ${await ats('y')} with nothing level`)
    step('dragged under n-1: lines at its left, centre and right (200, 312, 424)')

    // One grid step off: no line, and nothing pulls it back.
    await to(-392, 0)
    if (await guides.count()) fail(`lines at x ${await ats('x')} / y ${await ats('y')} one step off`)
    await page.mouse.up()
    await sleep(300)
    if ((await at('n-2')) !== '208,416') fail(`n-2 dropped at ${await at('n-2')}, not 208,416: it was pulled`)
    if (await guides.count()) fail('the lines stayed after the drop')
    step('one grid step off there is no line; dropped, the note stays at 208,416 (no snapping); the lines go')

    // Two picked notes move as one box: its centre meets n-4's.
    await page.locator('.react-flow__node[data-id="n-2"]').click({ position: { x: 20, y: 20 } })
    await page.locator('.react-flow__node[data-id="n-3"]').click({ position: { x: 20, y: 20 }, modifiers: ['Control'] })
    await (await grab('n-3'))(8, 0)
    if ((await at('n-2')) !== '216,416' || (await at('n-3')) !== '912,160') fail(`moved to ${await at('n-2')} and ${await at('n-3')}`)
    const both = await ats('x')
    if (JSON.stringify(both) !== '[676]') fail(`vertical lines at ${both}: the box of both (216…1136) has its centre at 676, as n-4 has`)
    if (!(await page.locator('[data-testid="guide"][data-axis="x"].guide-centre').count())) fail('a centre line is not drawn as one')
    await shot('2-box.png')
    await page.mouse.up()
    await sleep(300)
    if (await guides.count()) fail('the lines stayed after the second drop')
    step('two picked notes are one box: its centre (676) meets n-4’s, drawn dashed; on release the lines go')

    // The light theme has them too.
    await page.getByTestId('theme-toggle').click()
    await sleep(300)
    await page.locator('.react-flow__pane').click({ position: { x: 1300, y: 600 } })
    await (await grab('n-2'))(-16, 0)
    if (JSON.stringify(await ats('x')) !== '[200,312,424]') fail(`light theme: vertical lines at ${await ats('x')}`)
    const colour = await axis('x').first().evaluate((el) => getComputedStyle(el).backgroundColor)
    if (!colour || colour === 'rgba(0, 0, 0, 0)') fail('the light theme line has no colour')
    await shot('3-light.png')
    await page.mouse.up()
    // A sticky note's words were cream on cream in the light theme: now dark.
    await sleep(1200)
    const ink = await page.locator('.react-flow__node[data-id="n-2"] [data-testid="note-body"]').evaluate((el) => getComputedStyle(el).color)
    const parts = (ink.match(/[\d.]+/g) ?? []).map(Number)
    const rgb = ink.startsWith('color(') ? parts.slice(0, 3) : parts.slice(0, 3).map((v) => v / 255)
    if (rgb.length !== 3 || 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] > 0.35) fail(`a sticky note's words are ${ink} in the light theme`)
    step('in the light theme the lines show in its accent colour, and a sticky note’s words are dark')
  },
  { boardText },
)
