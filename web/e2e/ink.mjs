// Browser check of the pen and the eraser (T-035): the pen draws freehand
// strokes in the chosen colour and width; a stroke becomes a node that can be
// selected and moved; the eraser removes the strokes it passes over; strokes
// are kept in the JSON Canvas and come back after a reload.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/ink.mjs

import { readFileSync } from 'node:fs'
import { fail, scenario, sleep, until } from './harness.mjs'

const empty = { nodes: [], edges: [], orch: { version: 1, project: 'Orch', active: 'w1', paused: [], tabs: [{ id: 'w1', name: 'Workspace 1', viewport: { x: 0, y: 0, zoom: 1 } }] } }

await scenario(
  'ink',
  Number(process.env.ORCH_E2E_PORT ?? 7770),
  async ({ page, board, shot, step, consoleErrors }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const inks = page.getByTestId('ink')
    const stroke = async (points) => {
      await page.mouse.move(points[0].x, points[0].y)
      await page.mouse.down()
      for (const p of points.slice(1)) await page.mouse.move(p.x, p.y, { steps: 6 })
      await page.mouse.up()
    }
    const wave = (x, y) => Array.from({ length: 9 }, (_, i) => ({ x: x + i * 40, y: y + (i % 2 ? 50 : 0) }))

    await page.getByTestId('empty').waitFor()
    await page.getByTestId('spawn-pen').click()
    await page.getByTestId('pen-tools').waitFor()
    await page.getByTestId('pen-tint-#ff7a45').click()
    await page.getByTestId('pen-stroke-8').click()
    await stroke(wave(300, 300))
    await until('one stroke', async () => (await inks.count()) === 1)
    const path = inks.first().locator('.ink-path')
    if ((await path.getAttribute('stroke')) !== '#ff7a45' || (await path.getAttribute('stroke-width')) !== '8') fail('the stroke lost its colour or width')
    const box = await page.locator('.react-flow__node-ink').first().boundingBox()
    if (box.x > 300 || box.y > 300 || box.x + box.width < 620 || box.y + box.height < 350) fail(`the stroke's box does not hold it: ${JSON.stringify(box)}`)
    // Back to white and thin, a second stroke lower down.
    await page.getByTestId('pen-tint-#ececf0').click()
    await page.getByTestId('pen-stroke-2').click()
    await stroke(wave(300, 520))
    await until('two strokes', async () => (await inks.count()) === 2)
    await sleep(200)
    await shot('1-drawn.png')
    step('the pen draws an orange 8px wave and a white 2px one; each stroke is a node around its points')

    // Esc puts the pen down; a stroke can be picked up and moved.
    await page.keyboard.press('Escape')
    await until('pen down', async () => (await page.getByTestId('ink-sheet').count()) === 0)
    const first = page.locator('.react-flow__node-ink').first()
    const before = await first.boundingBox()
    await page.mouse.move(300 + 40, 300 + 50)
    await page.mouse.down()
    await page.mouse.move(300 + 140, 300 + 90, { steps: 8 })
    await page.mouse.up()
    const after = await first.boundingBox()
    // The board snaps to its grid, so the move is about, not exactly, the drag.
    if (Math.abs(after.x - before.x - 100) > 24 || Math.abs(after.y - before.y - 40) > 24) fail(`the stroke did not move with the drag: ${JSON.stringify({ before, after })}`)
    step('Esc puts the pen down; dragging a stroke moves it')

    // The eraser: across the first stroke only.
    await page.getByTestId('spawn-eraser').click()
    await page.getByTestId('pen-tools').waitFor()
    const moved = await first.boundingBox()
    await stroke([
      { x: moved.x + moved.width / 2, y: moved.y - 30 },
      { x: moved.x + moved.width / 2, y: moved.y + moved.height + 30 },
    ])
    await until('one left', async () => (await inks.count()) === 1)
    if ((await inks.first().locator('.ink-path').getAttribute('stroke')) !== '#ececf0') fail('the eraser took the wrong stroke')
    await page.keyboard.press('Escape')
    step('the eraser, dragged across the orange stroke, removes it and leaves the white one')

    // Kept in the canvas, back after a reload.
    await sleep(1500)
    const canvas = JSON.parse(readFileSync(board, 'utf8'))
    const saved = canvas.nodes.filter((n) => n.orch?.kind === 'ink')
    if (saved.length !== 1 || saved[0].color !== '#ececf0' || saved[0].orch.stroke !== 2 || saved[0].orch.points.split(' ').length < 9) fail(`saved ink: ${JSON.stringify(saved)}`)
    const d = await inks.first().locator('.ink-path').getAttribute('d')
    await page.reload()
    await until('back', async () => (await inks.count()) === 1)
    if ((await inks.first().locator('.ink-path').getAttribute('d')) !== d) fail('the stroke changed after a reload')
    step('saved in the canvas (points, colour, width), the same after a reload')

    if (consoleErrors.length) fail(`console errors: ${consoleErrors.join(' | ')}`)
  },
  { boardText: JSON.stringify(empty) },
)
