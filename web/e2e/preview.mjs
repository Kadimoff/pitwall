// Browser check of the dev server preview (T-200): a terminal prints
// `Local: http://0.0.0.0:PORT/`, as `npm run dev` does; its head offers that
// page; a click shows it on the board, in the terminal's own web card. A
// second address makes a menu; picking it adds a tab to the same card, and
// picking the first again shows its tab, with no new one. An address in the
// terminal is a link to the same. The agent's open_web of a local page adds
// a tab there too. The board keeps which terminal the card previews.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/preview.mjs

import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { fail, intoTerminal, quickAdd, scenario, screenText, until } from './harness.mjs'

const SITE = Number(process.env.ORCH_E2E_SITE ?? 7779)
const pages = {
  '/': '<!doctype html><title>A</title><h1 id="t">Səhifə A</h1>',
  '/admin': '<!doctype html><title>Admin</title><h1 id="t">Admin</h1>',
  '/b': '<!doctype html><title>B</title><h1 id="t">Səhifə B</h1>',
  '/c': '<!doctype html><title>C</title><h1 id="t">Səhifə C</h1>',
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
      const activeTab = () => page.locator('.web-tab.is-on [data-testid=web-tab]').innerText()
      const say = async (command) => {
        await intoTerminal(term)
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
      await until('the page in it', async () => (await shown()) === 'Səhifə A')
      await shot('1-preview.png')
      step('`Local: http://0.0.0.0:PORT/` puts «localhost:PORT» in the head; a click shows the page in a web card of the terminal\'s own')

      // 2. A second address: a menu; it becomes a second tab of the same card.
      await say(`printf 'admin: http://127.0.0.1:%s/admin\\n' ${SITE}`)
      await until('two addresses, the latest on the button', async () => (await button.innerText()).includes(`:${SITE}/admin`))
      await button.click()
      const rows = term.getByTestId('preview-row')
      await until('the menu', async () => (await rows.count()) === 2)
      await rows.filter({ hasText: '/admin' }).click()
      await until('a second tab', async () => (await tabs.count()) === 2)
      if ((await webs.count()) !== 1) fail('the second page goes to the same card')
      await until('the admin page', async () => (await shown()) === 'Admin')
      if ((await activeTab()) !== `127.0.0.1:${SITE}/admin`) fail(`the new tab is shown: ${await activeTab()}`)
      step('a second address makes a menu; picking it adds a tab to the same card and shows it')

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
      await until('a fourth tab from the link', async () => (await tabs.count()) === 4)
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
      step('the board keeps the card\'s four tabs and the terminal it previews (`orch.from`)')
    },
    { tasks: true, fakeAgents: ['claude'] },
  )
} finally {
  site.close()
}
