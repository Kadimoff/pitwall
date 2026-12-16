// Browser check of web tiles (T-037): the rail places a tile whose address
// bar is ready to type in; an address without a scheme gets http://; the page
// shows in the tile; until the tile is selected a sheet lies over the page
// (the wheel still moves the board), selected the page takes clicks; tabs are
// added, switched and closed; Pitwall's own address and non-http addresses are
// refused with a reason; after a reload the tabs are back, kept as a JSON
// Canvas `link` node. The demo game (demo/ilan) keeps its board square and
// whole in a short window, as a tile shows it (T-110, S-84).
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/web.mjs

import { createServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { fail, root, scenario, sleep, until } from './harness.mjs'

const SITE = Number(process.env.ORCH_E2E_SITE ?? 7767)
const pages = {
  '/a.html': '<!doctype html><title>A</title><body style="font:20px sans-serif"><h1 id="t">Salam A</h1><button id="b" onclick="t.textContent=\'Basıldı\'">bas</button>',
  '/b.html': '<!doctype html><title>B</title><body style="font:20px sans-serif"><h1>Səhifə B</h1>',
}
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' }
const site = createServer((req, res) => {
  // The demo game, as a dev server would give it.
  const game = req.url.split('?')[0].match(/^\/ilan\/([a-z0-9-]+\.(?:html|js|css))$/)
  if (game && existsSync(join(root, 'demo/ilan', game[1]))) {
    res.writeHead(200, { 'content-type': TYPES[extname(game[1])] })
    res.end(readFileSync(join(root, 'demo/ilan', game[1])))
    return
  }
  const body = pages[req.url]
  res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' })
  res.end(body ?? 'yox')
})
await new Promise((ok) => site.listen(SITE, '127.0.0.1', ok))

const start = {
  nodes: [],
  edges: [],
  orch: { version: 1, project: 'Orch', active: 'w1', paused: [], tabs: [{ id: 'w1', name: 'Workspace 1', viewport: { x: 0, y: 0, zoom: 1 } }] },
}

try {
  await scenario(
    'web',
    Number(process.env.ORCH_E2E_PORT ?? 7768),
    async ({ page, url, board, shot, step, consoleErrors }) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      const tile = page.getByTestId('web')
      const address = page.getByTestId('web-address')
      const frame = page.frameLocator('[data-testid=web-frame]')

      await page.getByTestId('spawn-web').click()
      await page.mouse.click(420, 200)
      await until('a tile', async () => (await tile.count()) === 1)
      await until('the address is ready', async () => await address.evaluate((el) => el === document.activeElement && el.selectionEnd - el.selectionStart === el.value.length))
      if ((await address.inputValue()) !== 'http://localhost:3000') fail(`default: ${await address.inputValue()}`)
      step('«Veb» on the rail places a tile; its address bar holds http://localhost:3000, selected, ready to type over')

      await page.keyboard.type(`127.0.0.1:${SITE}/a.html`)
      await page.keyboard.press('Enter')
      await until('page A', async () => (await frame.locator('#t').innerText().catch(() => '')) === 'Salam A')
      if ((await address.inputValue()) !== `http://127.0.0.1:${SITE}/a.html`) fail('http:// was not added')
      if ((await page.getByTestId('web-tab').innerText()) !== `127.0.0.1:${SITE}/a.html`) fail('the tab is not named after the page')
      step('an address without a scheme gets http://; the page shows; the tab is named host/path')

      // Not selected: a sheet over the page; the wheel zooms the board.
      await page.mouse.click(1000, 700)
      await page.getByTestId('web-shield').waitFor()
      const view = () => page.locator('.react-flow__viewport').evaluate((el) => el.style.transform)
      const before = await view()
      const body = await page.locator('.web-body').boundingBox()
      await page.mouse.move(body.x + body.width / 2, body.y + body.height / 2)
      await page.mouse.wheel(0, 200)
      await until('the board moved', async () => (await view()) !== before)
      await page.mouse.wheel(0, -200)
      await until('moved back', async () => (await view()) === before)
      await page.getByTestId('web-shield').click()
      await until('selected', async () => (await page.getByTestId('web-shield').count()) === 0)
      await frame.locator('#b').click()
      await until('clicked', async () => (await frame.locator('#t').innerText()) === 'Basıldı')
      step('unselected, a sheet lies over the page and the wheel moves the board; one click selects it and the page takes clicks')

      // Tabs.
      await page.getByTestId('web-tab-add').click()
      await until('two tabs', async () => (await page.getByTestId('web-tab').count()) === 2)
      await until('typing', async () => await address.evaluate((el) => el === document.activeElement))
      await page.keyboard.type(`http://127.0.0.1:${SITE}/b.html`)
      await page.keyboard.press('Enter')
      await until('page B', async () => (await frame.locator('h1').innerText().catch(() => '')) === 'Səhifə B')
      await page.getByTestId('web-tab').first().click()
      await until('back to A', async () => (await frame.locator('h1').innerText().catch(() => '')) === 'Salam A')
      await page.getByTestId('web-tab').nth(1).click()
      await until('B again', async () => (await frame.locator('h1').innerText().catch(() => '')) === 'Səhifə B')
      await shot('1-tabs.png')
      step('«+» adds a tab and puts the cursor in the address bar; tabs switch the page')

      // Refused addresses.
      const own = new URL(url)
      for (const [bad, reason] of [
        [`http://localhost:${own.port}/`, 'Pitwall-un özü'],
        [url, 'Pitwall-un özü'],
        ['javascript:alert(1)', 'Yalnız http və https'],
      ]) {
        await address.fill(bad)
        await address.press('Enter')
        await until(`refused ${bad}`, async () => (await page.getByTestId('web-problem').innerText().catch(() => '')).includes(reason))
        if ((await page.getByTestId('web-frame').count()) !== 0) fail(`${bad} was framed`)
      }
      await address.fill(`127.0.0.1:${SITE}/b.html`)
      await address.press('Enter')
      await until('B back', async () => (await frame.locator('h1').innerText().catch(() => '')) === 'Səhifə B')
      step('Pitwall\'s own address (also as localhost) and javascript: are refused with a reason, never framed')

      // Close a tab; reload.
      await page.getByTestId('web-tab-add').click()
      await page.keyboard.press('Escape')
      await until('three tabs', async () => (await page.getByTestId('web-tab').count()) === 3)
      await page.getByTestId('web-tab-close').nth(2).click()
      await until('two again', async () => (await page.getByTestId('web-tab').count()) === 2)
      await sleep(1500)
      const saved = JSON.parse(readFileSync(board, 'utf8')).nodes.find((n) => n.orch?.kind === 'web')
      if (saved?.type !== 'link' || saved.url !== `http://127.0.0.1:${SITE}/a.html` || JSON.stringify(saved.orch.tabs) !== JSON.stringify([`http://127.0.0.1:${SITE}/b.html`]) || saved.orch.active !== 1)
        fail(`saved: ${JSON.stringify(saved)}`)
      await page.reload()
      await until('back', async () => (await page.getByTestId('web-tab').count()) === 2)
      await until('on B', async () => (await frame.locator('h1').innerText().catch(() => '')) === 'Səhifə B')
      step('× closes a tab; kept as a JSON Canvas `link` node (first tab `url`, the rest `orch.tabs`); after a reload the tabs and the shown tab are back')

      const real = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|localhost:3000/.test(e))
      if (real.length) fail(`console errors: ${real.join(' | ')}`)

      // The demo game in a short window, as in a tile (T-110, S-84): it squeezed
      // its board to ~75 px and cut the start card at 480×320.
      const game = await page.context().browser().newPage({ locale: 'az-AZ' })
      const gameErrors = []
      game.on('pageerror', (error) => gameErrors.push(error.message))
      const shots = join(process.env.ORCH_E2E_SHOTS ?? join(tmpdir(), 'orch-e2e-shots'), 'web')
      for (const [w, h] of [
        [480, 320],
        [320, 240],
        [520, 900],
      ]) {
        await game.setViewportSize({ width: w, height: h })
        await game.goto(`http://127.0.0.1:${SITE}/ilan/index.html?lang=az`)
        await until('the start card', async () => (await game.locator('#overlay-title').innerText()) !== '')
        await sleep(300)
        const m = await game.evaluate(() => {
          const box = (selector) => document.querySelector(selector).getBoundingClientRect()
          const board = box('.board-wrap')
          const card = box('.overlay-card')
          const hint = document.getElementById('overlay-hint')
          const pad = document.querySelector('.dpad').getBoundingClientRect()
          return {
            width: board.width,
            height: board.height,
            inside: card.top >= board.top - 0.5 && card.bottom <= board.bottom + 0.5 && card.left >= board.left - 0.5 && card.right <= board.right + 0.5,
            cut: hint.scrollHeight > hint.clientHeight + 1 || hint.scrollWidth > hint.clientWidth + 1,
            pad: pad.height > 0,
          }
        })
        await game.screenshot({ path: join(shots, `game-${w}x${h}.png`) })
        const where = `${w}×${h}`
        if (Math.abs(m.width - m.height) > 1) fail(`${where}: the board is not square (${m.width}×${m.height})`)
        if (!m.inside || m.cut) fail(`${where}: the start card is cut (inside the board: ${m.inside}, hint cut: ${m.cut})`)
        if (h < 560 && (m.height < h * 0.55 || m.pad)) fail(`${where}: the board is ${Math.round(m.height)} px of ${h}, the touch pad shown: ${m.pad}`)
        if (h >= 560 && !m.pad) fail(`${where}: a tall window lost the touch pad`)
      }
      await game.close()
      if (gameErrors.length) fail(`game errors: ${gameErrors.join(' | ')}`)
      step('the demo game at 480×320 and 320×240: a square board on most of the height, the start card whole, no touch pad; at 520×900 the pad is back')
    },
    { boardText: JSON.stringify(start) },
  )
} finally {
  site.close()
}
