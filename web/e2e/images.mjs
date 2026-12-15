// Browser check of pictures (T-036): the rail picks pictures from the
// computer, a drop puts them where they fall, Ctrl+V in the middle; each is
// kept beside the board (`files/<sha>.png`) and shown at most 480 wide in its
// own proportions; two clicks write a caption on it; resizing keeps the
// proportions; a file that is not a picture is refused with a message; a
// picture whose file is gone says so.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/images.mjs

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fail, scenario, sleep, until } from './harness.mjs'

const start = {
  nodes: [{ id: 'p-gone', type: 'file', file: 'files/0000000000000000.png', x: 900, y: 40, width: 240, height: 160, orch: { kind: 'image', tab: 'w1' } }],
  edges: [],
  orch: { version: 1, project: 'Orch', active: 'w1', paused: [], tabs: [{ id: 'w1', name: 'Workspace 1', viewport: { x: 0, y: 0, zoom: 1 } }] },
}

await scenario(
  'images',
  Number(process.env.ORCH_E2E_PORT ?? 7769),
  async ({ page, board, shot, step, consoleErrors }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const images = page.getByTestId('image')
    const node = (i) => page.locator('.react-flow__node-image').nth(i)
    // A PNG drawn in the page: a gradient with a label, `w`×`h`.
    const png = (w, h, label) =>
      page.evaluate(
        ([w, h, label]) => {
          const c = document.createElement('canvas')
          c.width = w
          c.height = h
          const g = c.getContext('2d')
          const grad = g.createLinearGradient(0, 0, w, h)
          grad.addColorStop(0, '#ff7a45')
          grad.addColorStop(1, '#4fb3d9')
          g.fillStyle = grad
          g.fillRect(0, 0, w, h)
          g.fillStyle = '#fff'
          g.font = `${Math.round(h / 5)}px sans-serif`
          g.fillText(label, w / 10, h / 2)
          return c.toDataURL('image/png').split(',')[1]
        },
        [w, h, label],
      )

    await until('the missing picture', async () => (await images.count()) === 1)
    await page.locator('.picture.is-missing').waitFor()
    if (!(await images.first().innerText()).includes('Şəkil tapılmadı')) fail('a picture whose file is gone does not say so')
    step('a picture whose file is gone says «Şəkil tapılmadı»')

    // The rail: two pictures from the computer.
    const wide = join(tmpdir(), 'orch-e2e-wide.png')
    const square = join(tmpdir(), 'orch-e2e-square.png')
    writeFileSync(wide, Buffer.from(await png(800, 400, 'geniş'), 'base64'))
    writeFileSync(square, Buffer.from(await png(200, 200, 'kv'), 'base64'))
    await page.getByTestId('image-input').setInputFiles([wide, square])
    await until('two more', async () => (await images.count()) === 3)
    await until('both shown', async () => (await page.locator('.picture.is-ready').count()) === 2)
    const sizes = await page.evaluate(() =>
      [...document.querySelectorAll('.react-flow__node-image')].map((el) => [Math.round(el.offsetWidth), Math.round(el.offsetHeight)]),
    )
    if (JSON.stringify(sizes.slice(1)) !== '[[480,240],[200,200]]') fail(`sizes: ${JSON.stringify(sizes)}`)
    const files = JSON.parse(readFileSync(board, 'utf8') || '{}')
    void files
    await sleep(1500)
    const canvas = JSON.parse(readFileSync(board, 'utf8'))
    const kept = canvas.nodes.filter((n) => n.orch?.kind === 'image' && n.id !== 'p-gone')
    if (kept.length !== 2 || kept.some((n) => n.type !== 'file' || !/^files\/[0-9a-f]{16}\.png$/.test(n.file))) fail(`saved: ${JSON.stringify(kept)}`)
    for (const n of kept) if (!existsSync(join(dirname(board), n.file))) fail(`${n.file} is not beside the board`)
    step('«Şəkil» on the rail: 800×400 → 480×240, 200×200 stays; both kept as files/<sha>.png beside the board, `file` nodes in the canvas')

    // A drop where it falls, and Ctrl+V in the middle.
    const dropped = await png(300, 150, 'drop')
    await page.evaluate(
      ([b64]) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
        const data = new DataTransfer()
        data.items.add(new File([bytes], 'drop.png', { type: 'image/png' }))
        const target = document.querySelector('.react-flow')
        for (const type of ['dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: 300, clientY: 560, dataTransfer: data }))
      },
      [dropped],
    )
    await until('dropped', async () => (await images.count()) === 4)
    const box = await node(3).boundingBox()
    if (Math.abs(box.x - 300) > 16 || Math.abs(box.y - 560) > 16) fail(`the drop landed at ${box.x},${box.y}`)
    await page.evaluate(
      ([b64]) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
        const data = new DataTransfer()
        data.items.add(new File([bytes], 'paste.png', { type: 'image/png' }))
        document.body.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
      },
      [dropped],
    )
    await until('pasted', async () => (await images.count()) === 5)
    // Not a picture: a message, nothing on the board.
    await page.evaluate(() => {
      const data = new DataTransfer()
      data.items.add(new File(['salam'], 'qeyd.txt', { type: 'text/plain' }))
      const target = document.querySelector('.react-flow')
      for (const type of ['dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: 700, clientY: 400, dataTransfer: data }))
    })
    await until('refused', async () => (await page.locator('.toasts').innerText()).includes('Yalnız şəkil faylları'))
    if ((await images.count()) !== 5) fail('a text file became a picture')
    step('a drop lands where it falls, Ctrl+V adds one; a .txt is refused with «Yalnız şəkil faylları…»')

    // A caption, and resizing keeps the proportions.
    await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
    await sleep(500)
    await images.nth(1).dblclick()
    await page.getByTestId('image-caption-input').fill('Arxitektura')
    await page.getByTestId('image-caption-input').press('Enter')
    await until('caption', async () => (await images.nth(1).getByTestId('image-caption').innerText()) === 'Arxitektura')
    await images.nth(1).click()
    const handle = node(1).locator('.react-flow__resize-control.bottom.right')
    const h = await handle.boundingBox()
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
    await page.mouse.down()
    await page.mouse.move(h.x - 80, h.y - 10, { steps: 8 })
    await page.mouse.up()
    const [w2, h2] = await node(1).evaluate((el) => [el.offsetWidth, el.offsetHeight])
    if (w2 >= 480 || Math.abs(w2 / h2 - 2) > 0.05) fail(`resizing lost the proportions: ${w2}×${h2}`)
    await page.getByTestId('layers-toggle').click()
    if (!(await page.getByTestId('layers').innerText()).includes('Arxitektura')) fail('the caption does not name the picture in «Laylar»')
    await page.getByTestId('layers-toggle').click()
    await sleep(300)
    await shot('1-pictures.png')
    step('two clicks write «Arxitektura» on the picture (and name it in «Laylar»); resizing keeps 2:1')

    // Back after a reload.
    await sleep(1500)
    await page.reload()
    await until('back', async () => (await page.locator('.picture.is-ready').count()) === 4)
    if ((await images.nth(1).getByTestId('image-caption').innerText()) !== 'Arxitektura') fail('the caption was lost')
    step('after a reload the pictures and the caption are back')

    const real = consoleErrors.filter((e) => !e.includes('404'))
    if (real.length) fail(`console errors: ${real.join(' | ')}`)
  },
  { boardText: JSON.stringify(start) },
)
