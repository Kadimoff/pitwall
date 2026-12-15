// Browser check of shapes and arrows (T-034): the rail's shapes flyout places
// a rectangle, an ellipse and a diamond with a label in the middle; «Ox» draws
// an arrow from one node to another (a dashed draft follows the pointer, Shift
// keeps the tool); the arrow runs edge to edge and follows a moved node; a
// selected arrow deletes with its button or Delete; all of it is JSON Canvas
// (`toEnd: "arrow"`) and survives a reload, with no console errors.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/shapes.mjs

import { readFileSync } from 'node:fs'
import { centre, drag, fail, scenario, sleep, until } from './harness.mjs'

const empty = { nodes: [], edges: [], orch: { version: 1, project: 'Orch', active: 'w1', paused: [], tabs: [{ id: 'w1', name: 'Workspace 1', viewport: { x: 0, y: 0, zoom: 1 } }] } }

await scenario(
  'shapes',
  Number(process.env.ORCH_E2E_PORT ?? 7771),
  async ({ page, board, shot, step, consoleErrors }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const kind = (variant) => page.locator(`[data-testid="note"][data-variant="${variant}"]`)
    const pane = page.locator('.react-flow__pane')
    const arrows = page.locator('.react-flow__edge-arrow')
    const tool = async (id) => {
      await page.getByTestId('rail-shapes').click()
      await page.getByTestId(`spawn-${id}`).click()
    }
    const shape = async (id, x, y, label) => {
      await tool(id)
      await pane.click({ position: { x, y } })
      await page.getByTestId('note-editor').waitFor()
      await page.keyboard.type(label)
      await page.keyboard.press('Escape')
      await until(`${id} label`, async () => (await kind(id).getByTestId('note-body').innerText()) === label)
    }

    await page.getByTestId('empty').waitFor()
    await shape('rect', 300, 200, 'API')
    await shape('ellipse', 760, 200, 'DB')
    await shape('diamond', 300, 520, 'OK?')
    for (const [id, tag] of [['rect', 'rect'], ['ellipse', 'ellipse'], ['diamond', 'polygon']]) {
      if ((await kind(id).locator(`.shape-frame ${tag}`).count()) !== 1) fail(`${id} is not drawn as a ${tag}`)
    }
    const label = await kind('ellipse').getByTestId('note-body').boundingBox()
    const box = await kind('ellipse').boundingBox()
    if (Math.abs(label.x + label.width / 2 - (box.x + box.width / 2)) > 3) fail('the label is not in the middle')
    step('the shapes flyout places Düzbucaqlı, Ellips and Romb, each drawn in SVG with its label in the middle')

    // «Ox»: API → DB.
    await tool('arrow')
    const hint = page.getByTestId('placing-hint')
    if (!(await hint.innerText()).includes('başlanğıc')) fail(`hint: ${await hint.innerText()}`)
    await kind('rect').click()
    if (!(await hint.innerText()).includes('hədəf')) fail('the hint does not ask for the target')
    const dbCentre = await centre(kind('ellipse'))
    await page.mouse.move(dbCentre.x - 120, dbCentre.y + 40, { steps: 5 })
    await page.getByTestId('arrow-draft').waitFor()
    await shot('1-draft.png')
    await kind('ellipse').click()
    await until('an arrow', async () => (await arrows.count()) === 1)
    if (await hint.count()) fail('the tool stayed on after one arrow')
    const rect = await kind('rect').boundingBox()
    const ellipse = await kind('ellipse').boundingBox()
    const line = await arrows.first().locator('path.arrow-line').boundingBox()
    if (line.x < rect.x + rect.width - 2 || line.x + line.width > ellipse.x + 2) fail(`the arrow does not run edge to edge: ${JSON.stringify({ rect, ellipse, line })}`)
    // It ends on the ellipse itself, not on the corner of its box.
    const tip = await arrows.first().locator('path.arrow-line').evaluate((path) => {
      const end = path.getPointAtLength(path.getTotalLength())
      const m = path.getScreenCTM()
      return { x: end.x * m.a + m.e, y: end.y * m.d + m.f }
    })
    const ex = (tip.x - (ellipse.x + ellipse.width / 2)) / (ellipse.width / 2)
    const ey = (tip.y - (ellipse.y + ellipse.height / 2)) / (ellipse.height / 2)
    const r = Math.hypot(ex, ey)
    if (r < 1 || r > 1.12) fail(`the arrow stops ${r.toFixed(2)} radii from the ellipse's centre`)
    step('«Ox»: a click on API, a dashed draft follows the pointer, a click on DB draws the arrow edge to edge, ending on the ellipse')

    // It follows a moved node.
    const before = await arrows.first().locator('path.arrow-line').getAttribute('d')
    const from = await centre(kind('ellipse'))
    await drag(page, from, { x: from.x + 60, y: from.y + 200 })
    await until('the arrow follows', async () => (await arrows.first().locator('path.arrow-line').getAttribute('d')) !== before)
    step('moving DB moves the arrow with it')

    // Shift keeps the tool: API → OK?, then OK? → DB.
    await tool('arrow')
    await kind('rect').click()
    await kind('diamond').click({ modifiers: ['Shift'] })
    await until('two arrows', async () => (await arrows.count()) === 2)
    if (!(await hint.count())) fail('Shift did not keep the tool')
    await kind('diamond').click()
    await kind('ellipse').click()
    await until('three arrows', async () => (await arrows.count()) === 3)
    await sleep(300)
    await shot('2-arrows.png')
    step('Shift keeps «Ox» on for the next arrow')

    // Saved as JSON Canvas, back after a reload.
    await sleep(1500)
    const canvas = JSON.parse(readFileSync(board, 'utf8'))
    const saved = canvas.edges.filter((e) => e.orch?.kind === 'arrow')
    if (saved.length !== 3 || saved.some((e) => e.toEnd !== 'arrow' || 'fromSide' in e)) fail(`saved arrows: ${JSON.stringify(saved)}`)
    const variants = canvas.nodes.map((n) => n.orch?.variant).sort().join(',')
    if (variants !== 'diamond,ellipse,rect') fail(`saved shapes: ${variants}`)
    await page.reload()
    await until('arrows back', async () => (await arrows.count()) === 3)
    step('saved as JSON Canvas text nodes and `toEnd: "arrow"` edges; back after a reload')

    // Delete: the button on a selected arrow, and the Delete key.
    await arrows.first().locator('path.react-flow__edge-interaction').click({ force: true })
    await page.getByTestId('arrow-delete').click()
    await until('two left', async () => (await arrows.count()) === 2)
    await arrows.first().locator('path.react-flow__edge-interaction').click({ force: true })
    await page.getByTestId('arrow-delete').waitFor()
    await page.keyboard.press('Delete')
    await until('one left', async () => (await arrows.count()) === 1)
    step('a selected arrow shows ×, which deletes it; Delete does too')

    if (consoleErrors.length) fail(`console errors: ${consoleErrors.join(' | ')}`)
    step('no console errors (each note has the handles xyflow needs)')
  },
  { boardText: JSON.stringify(empty) },
)
