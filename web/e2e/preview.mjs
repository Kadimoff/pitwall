// Browser check of the dev server preview (T-200): a terminal prints
// `Local: http://0.0.0.0:PORT/`, as `npm run dev` does; its head offers that
// page; a click shows it on the board, in the terminal's own web card. A
// second address makes a menu; picking it adds a tab to the same card, and
// picking the first again shows its tab, with no new one. An address in the
// terminal is a link to the same. The agent's open_web of a local page adds
// a tab there too. The board keeps which terminal the card previews.
// T-202: the card is wired to its terminal, and a new address it prints opens
// as a tab by itself. A wire from another terminal makes the card that one's:
// its latest page opens, its new ones follow, the first terminal's no longer.
// Without the wire the card previews no terminal.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/preview.mjs

import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { centre, drag, fail, intoTerminal, quickAdd, scenario, screenText, until } from './harness.mjs'

const SITE = Number(process.env.ORCH_E2E_SITE ?? 7779)
const pages = {
  '/': '<!doctype html><title>A</title><h1 id="t">Səhifə A</h1>',
  '/admin': '<!doctype html><title>Admin</title><h1 id="t">Admin</h1>',
  '/b': '<!doctype html><title>B</title><h1 id="t">Səhifə B</h1>',
  '/c': '<!doctype html><title>C</title><h1 id="t">Səhifə C</h1>',
  '/d': '<!doctype html><title>D</title><h1 id="t">Səhifə D</h1>',
  '/e': '<!doctype html><title>E</title><h1 id="t">Səhifə E</h1>',
  '/f': '<!doctype html><title>F</title><h1 id="t">Səhifə F</h1>',
}
const site = createServer((req, res) => {
  const body = pages[req.url]
  res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' })
  res.end(body ?? 'yox')
})
await new Promise((ok) => site.listen(SITE, '127.0.0.1', ok))

try {
  await scenario(
    'preview',
    Number(process.env.ORCH_E2E_PORT ?? 7776),
    async ({ page, board, shot, step, mcp }) => {
      const cards = page.getByTestId('terminal-card')
      await quickAdd(page, 'claude')
      await until('the terminal', async () => (await cards.count()) === 1 && (await cards.first().getAttribute('data-session')) !== '')
      const term = cards.first()
      const session = (await term.getAttribute('data-session')) ?? ''
      const termId = await term.evaluate((el) => el.closest('.react-flow__node').dataset.id)
      const button = term.getByTestId('card-preview')
      const webs = page.getByTestId('web')
      const tabs = page.getByTestId('web-tab')
      const frame = page.frameLocator('[data-testid=web-frame]')
      const shown = () => frame.locator('#t').innerText().catch(() => '')
      const webId = () => JSON.parse(readFileSync(board, 'utf8')).nodes.find((n) => n.orch?.kind === 'web')?.id
      const activeTab = () => page.locator('.web-tab.is-on [data-testid=web-tab]').innerText()
      const say = async (command, into = term) => {
        await intoTerminal(into)
        await page.keyboard.type(command)
        await page.keyboard.press('Enter')
      }

      // 1. The dev server's line: its address in the head, one click shows it beside the terminal.
      if ((await button.count()) !== 0) fail('no address yet, no button')
      await say(`printf '  Local:   http://0.0.0.0:%s/\\n' ${SITE}`)
      await until('the address in the output', async () => (await screenText(term)).includes(`http://0.0.0.0:${SITE}/`))
      await until('the preview button', async () => (await button.count()) === 1)
      if ((await button.innerText()).trim() !== `:${SITE}`) fail(`the button names the page by its port: ${await button.innerText()}`)
      if (!(await button.getAttribute('title')).includes(`localhost:${SITE}`)) fail('its title gives the whole address')
      await button.click()
      await until('a web card', async () => (await webs.count()) === 1)
      if ((await webs.first().getAttribute('data-from')) !== termId) fail('the web card is the terminal\'s own')
      const termName = (await term.locator('.card-name').innerText()).trim()
      const from = page.getByTestId('web-from')
      await until('the terminal named on the card', async () => (await from.count()) === 1 && (await from.innerText()).trim() === termName)
      const wiresBetween = (a, z) => {
        const saved = JSON.parse(readFileSync(board, 'utf8'))
        return saved.edges.filter((e) => e.orch?.kind === 'wire' && ((e.fromNode === a && e.toNode === z) || (e.fromNode === z && e.toNode === a))).length
      }
      await until('the page in it', async () => (await shown()) === 'Səhifə A')
      await shot('1-preview.png')
      step('`Local: http://0.0.0.0:PORT/` puts «localhost:PORT» in the head; a click shows the page in a web card of the terminal\'s own')

      // 2. A second address: it opens as a second tab by itself (T-202), and the menu has both.
      await say(`printf 'admin: http://127.0.0.1:%s/admin\\n' ${SITE}`)
      await until('two addresses, the latest on the button', async () => (await button.innerText()).includes(`:${SITE}/admin`))
      await until('a second tab, by itself', async () => (await tabs.count()) === 2)
      await button.click()
      const rows = term.getByTestId('preview-row')
      await until('the menu', async () => (await rows.count()) === 2)
      await rows.filter({ hasText: '/admin' }).click()
      if ((await webs.count()) !== 1) fail('the second page goes to the same card')
      await until('the admin page', async () => (await shown()) === 'Admin')
      if ((await activeTab()) !== `127.0.0.1:${SITE}/admin`) fail(`the new tab is shown: ${await activeTab()}`)
      step('the card names its terminal; a second address opens as a tab of it by itself, and the menu shows both')

      // 3. The first again: its tab, no new one.
      await button.click()
      await rows.filter({ hasText: new RegExp(`^\\s*localhost:${SITE}\\s*$`) }).click()
      await until('the first tab shown', async () => (await activeTab()) === `localhost:${SITE}`)
      if ((await tabs.count()) !== 2) fail(`the page there already is not opened twice: ${await tabs.count()} tabs`)
      step('picking the first page again shows its tab, with no new one')

      // 4. The agent's open_web of a local page: a tab of its preview card, once.
      const said = await mcp('open_web', { url: `http://localhost:${SITE}/b` }, { session })
      if (!said.includes('tab 3')) fail(`open_web: ${said}`)
      await until('a third tab', async () => (await tabs.count()) === 3)
      await until('page B', async () => (await shown()) === 'Səhifə B')
      await mcp('open_web', { url: `http://localhost:${SITE}/b` }, { session })
      if ((await tabs.count()) !== 3 || (await webs.count()) !== 1) fail('open_web of a page there already adds nothing')
      step('open_web of a local page adds a tab to the caller\'s preview card, and only once')

      // 5. An address in the terminal is a link to the same.
      await say(`printf 'see http://localhost:%s/c here\\n' ${SITE}`)
      const link = `http://localhost:${SITE}/c`
      await until('the link in the output', async () => (await screenText(term)).includes(link))
      const box = await term.locator('.xterm-rows > div').evaluateAll((rows, link) => {
        const row = rows.findLast((r) => r.textContent.includes(link) && r.textContent.includes('see '))
        if (!row) return null
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
        let start = row.textContent.indexOf(link)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (start < node.textContent.length) {
            const range = document.createRange()
            range.setStart(node, start + 3)
            range.setEnd(node, start + 4)
            const r = range.getBoundingClientRect()
            return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
          }
          start -= node.textContent.length
        }
        return null
      }, link)
      if (!box) fail('the link\'s place on the screen')
      await page.mouse.move(box.x, box.y)
      await page.mouse.move(box.x + 2, box.y)
      await until('the link underlined', async () => (await term.locator('.xterm-screen').evaluate((el) => getComputedStyle(el).cursor).catch(() => '')) === 'pointer', 3000).catch(() => {})
      await page.mouse.click(box.x + 2, box.y)
      await until('a fourth tab', async () => (await tabs.count()) === 4)
      await until('page C', async () => (await shown()) === 'Səhifə C')
      await until('the latest address on the button', async () => (await button.innerText()).includes(`:${SITE}/c`), 3000)
      await shot('2-tabs.png')
      step('a click on an address in the terminal opens it as a tab there too')

      // 6. The board keeps it: the card's tabs and which terminal it previews.
      await until('kept on the board', async () => {
        const saved = JSON.parse(readFileSync(board, 'utf8'))
        const web = saved.nodes.find((n) => n.orch?.kind === 'web')
        return web && web.orch.from === termId && (web.orch.tabs ?? []).length === 3
      })
      if (wiresBetween(termId, webId()) !== 1) fail('the card is wired to its terminal')
      step('the board keeps the card\'s four tabs, the terminal it previews (`orch.from`), and the wire between them')

      // 7. A wire from a second terminal: the card is that one's now, and shows its latest page.
      await quickAdd(page, 'claude')
      await until('a second terminal', async () => (await cards.count()) === 2 && (await cards.nth(1).getAttribute('data-session')) !== '')
      const other = cards.nth(1)
      const otherId = await other.evaluate((el) => el.closest('.react-flow__node').dataset.id)
      const otherName = (await other.locator('.card-name').innerText()).trim()
      await say(`printf '  Local:   http://localhost:%s/d\\n' ${SITE}`, other)
      await until('its address', async () => (await other.getByTestId('card-preview').count()) === 1)
      if ((await tabs.count()) !== 4) fail('a terminal with no card wired opens nothing')
      await page.getByRole('button', { name: /^(Hamısını göstər|Show everything)$/ }).first().click()
      await page.waitForTimeout(500)
      const otherNode = page.locator(`.react-flow__node[data-id="${otherId}"]`)
      const webNode = page.locator(`.react-flow__node[data-id="${webId()}"]`)
      await drag(page, await centre(otherNode.locator('.react-flow__handle-right').first()), await centre(webNode.locator('.react-flow__handle-left').first()))
      await until('the card is the second terminal\'s', async () => (await webs.first().getAttribute('data-from')) === otherId)
      await until('its name on the card', async () => (await from.innerText()).trim() === otherName)
      await until('its latest page shown', async () => (await shown()) === 'Səhifə D')
      if ((await tabs.count()) !== 5) fail(`its page is a fifth tab: ${await tabs.count()}`)
      await until('one wire, from the second terminal', async () => wiresBetween(otherId, webId()) === 1 && wiresBetween(termId, webId()) === 0)
      step('a wire from another terminal makes the card that one\'s: its name on the card, its latest page shown, the old wire gone')

      // 8. Its new address follows; the first terminal's no longer does.
      await say(`printf 'next: http://localhost:%s/e\\n' ${SITE}`, other)
      await until('page E by itself', async () => (await shown()) === 'Səhifə E')
      if ((await tabs.count()) !== 6) fail(`a sixth tab: ${await tabs.count()}`)
      await say(`printf 'mine: http://localhost:%s/f\\n' ${SITE}`)
      await until('the first terminal names page F', async () => (await button.innerText()).includes(`:${SITE}/f`))
      await page.waitForTimeout(1200)
      if ((await tabs.count()) !== 6 || (await webs.count()) !== 1) fail('the first terminal\'s new address goes nowhere: it has no card now')
      step('the wired terminal\'s new address opens as a tab by itself; the other terminal\'s does not')

      // 9. The wire deleted: the card previews no terminal.
      const point = await page.evaluate(() => {
        for (const path of document.querySelectorAll('.react-flow__edge-path.wire')) {
          const total = path.getTotalLength()
          for (const at of [0.5, 0.4, 0.6, 0.3, 0.7]) {
            const p = path.getPointAtLength(total * at)
            const m = path.getScreenCTM()
            const x = p.x * m.a + m.e
            const y = p.y * m.d + m.f
            if (document.elementFromPoint(x, y)?.closest('.react-flow__edge')) return { x, y }
          }
        }
        return null
      })
      if (!point) fail('the wire is not clickable')
      await page.mouse.click(point.x, point.y)
      await page.locator('.wire-delete').click()
      await until('the card previews no terminal', async () => (await webs.first().getAttribute('data-from')) === null && (await from.count()) === 0)
      await until('kept so', async () => {
        const saved = JSON.parse(readFileSync(board, 'utf8'))
        const web = saved.nodes.find((n) => n.orch?.kind === 'web')
        return web && !web.orch.from && wiresBetween(otherId, web.id) === 0
      })
      await shot('3-unwired.png')
      step('the wire deleted: the card previews no terminal, and the board keeps it so')
    },
    { tasks: true, fakeAgents: ['claude'] },
  )
} finally {
  site.close()
}
