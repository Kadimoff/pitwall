// Browser check of the mission map (T-031): the right toolbar opens a list of
// the workspace's orchestrators, their groups and consoles, then the consoles
// no one directs; filters by status; a click takes the camera to the card; the
// toolbar counts the consoles that wait for the person.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/mission.mjs

import { fail, scenario, sleep, until } from './harness.mjs'

const shell = (id, name, x, y, group = null) => ({
  id,
  type: 'text',
  text: name,
  x,
  y,
  width: 520,
  height: 300,
  orch: { kind: 'terminal', agent: 'shell', name, session: `dead-${id}`, group, tab: 'w1' },
})
const before = {
  nodes: [
    { id: 'g-a', type: 'group', label: 'Qrup A', x: 0, y: 0, width: 1120, height: 380, color: '#4fb3d9', orch: { kind: 'group', tab: 'w1', role: 'test' } },
    shell('t-1', 'shell 1', 20, 50, 'g-a'),
    shell('t-2', 'shell 2', 580, 50, 'g-a'),
    shell('t-3', 'shell 3', 0, 440),
    shell('t-4', 'shell 4', 580, 440),
    shell('t-5', 'shell 5', 2600, 1400),
    { id: 'o-1', type: 'text', text: 'Orkestrator', x: 1240, y: 0, width: 380, height: 440, orch: { kind: 'orchestrator', name: 'Orkestrator', tab: 'w1' } },
  ],
  edges: [
    { id: 'e-1', fromNode: 'o-1', fromSide: 'left', toNode: 'g-a', toSide: 'right', orch: { kind: 'wire' } },
    { id: 'e-2', fromNode: 'o-1', fromSide: 'bottom', toNode: 't-3', toSide: 'right', orch: { kind: 'wire' } },
  ],
}

await scenario(
  'mission',
  Number(process.env.ORCH_E2E_PORT ?? 7774),
  async ({ page, shot, step }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const cards = page.locator('[data-testid="terminal-card"]')
    const named = (name) => cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${name}$`) }) })
    const type = async (name, text) => {
      const bar = page.getByTestId('command-bar')
      await bar.fill(`@${name.replace(' ', '-')} ${text}`)
      await bar.press('Enter')
      await until(`sent to ${name}`, async () => (await bar.inputValue()) === '')
    }

    await until('cards know their sessions are gone', async () => (await page.locator('[data-testid="terminal-card"][data-phase="gone"]').count()) === 5)
    await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
    await sleep(400)
    // Each card's «Yenidən başlat»; if one is missing, say what the cards are.
    const phases = () =>
      cards.evaluateAll((els) => els.map((el) => `${el.querySelector('.card-name')?.textContent?.trim()}=${el.getAttribute('data-phase')}${el.querySelector('.card-overlay button') ? '+button' : ''}`))
    for (const name of ['shell 1', 'shell 2', 'shell 3', 'shell 4']) {
      const button = named(name).locator('.card-overlay button')
      try {
        await button.waitFor({ timeout: 10000 })
      } catch {
        fail(`no «Yenidən başlat» on ${name}: ${(await phases()).join(', ')}`)
      }
      await button.click()
    }
    await until('four shells ready', async () => (await page.locator('[data-testid="terminal-card"][data-phase="ready"]').count()) === 4, 15000)
    await type('shell 2', `printf 'Overwrite config? (y/n) '; read yn; echo ok`)
    await type('shell 4', 'for i in $(seq 1 60); do echo tik $i; sleep 0.2; done')
    await until('shell 2 waits', async () => (await named('shell 2').getAttribute('data-phase')) === 'waiting')
    await until('the toolbar counts it', async () => (await page.getByTestId('mission-waiting').innerText()) === '1')
    step('the toolbar badge counts the console that waits for you')

    await page.getByTestId('tasks-toggle').click()
    await page.getByTestId('mission-toggle').click()
    const map = page.getByTestId('mission')
    await map.waitFor()
    if (await page.locator('.tasks-panel').count()) fail('the task board stayed open beside the mission map')
    const hub = map.getByTestId('mission-hub')
    if ((await hub.count()) !== 1) fail('no orchestrator section')
    const hubRows = await hub.locator('.member-name').allInnerTexts()
    if (hubRows.join(',') !== 'shell 3,shell 1,shell 2') fail(`orchestrator section: ${hubRows}`)
    if (!(await hub.locator('.mission-group-head').innerText()).includes('Qrup A')) fail('the group is not named under its orchestrator')
    const freeRows = await map.getByTestId('mission-free').locator('.member-name').allInnerTexts()
    if (freeRows.join(',') !== 'shell 4,shell 5') fail(`free section: ${freeRows}`)
    const count = (id) => map.getByTestId(`mission-filter-${id}`).locator('.mission-filter-count').innerText()
    await until('counts', async () => (await count('working')) === '1')
    const counts = { all: await count('all'), waiting: await count('waiting'), ready: await count('ready'), stopped: await count('stopped') }
    if (JSON.stringify(counts) !== JSON.stringify({ all: '5', waiting: '1', ready: '2', stopped: '1' })) fail(`counts: ${JSON.stringify(counts)}`)
    await sleep(250)
    await shot('1-map.png')
    step('the map: Orkestrator → shell 3, Qrup A (shell 1, shell 2); without one: shell 4, shell 5; 5 · 1 işləyir · 1 gözləyir · 2 hazır · 1 dayanıb')

    await map.getByTestId('mission-filter-waiting').click()
    const shown = await map.locator('.member-name').allInnerTexts()
    if (shown.join(',') !== 'shell 2') fail(`«Gözləyir» shows ${shown}`)
    if ((await map.getByTestId('mission-row').getAttribute('data-phase')) !== 'waiting') fail('the row does not say it waits')
    await map.getByTestId('mission-filter-stopped').click()
    if ((await map.locator('.member-name').allInnerTexts()).join(',') !== 'shell 5') fail('«Dayanıb» does not show shell 5 alone')
    await map.getByTestId('mission-filter-all').click()
    step('filters: «Gözləyir» → shell 2, «Dayanıb» → shell 5')

    // shell 5 is far away; a double click on its row brings it to the middle of the screen (T-079).
    await map.getByTestId('mission-row').filter({ hasText: 'shell 5' }).dblclick()
    await until('the camera goes to shell 5', async () => {
      const box = await named('shell 5').boundingBox()
      if (!box) return false
      const cx = box.x + box.width / 2
      const cy = box.y + box.height / 2
      return cx > 300 && cx < 1140 && cy > 200 && cy < 700
    })
    await shot('2-focus.png')
    step('a double click on a row takes the camera to that card')

    // An answer moves it out of «Gözləyir»; no one waits, so the badge goes.
    await named('shell 2').locator('.xterm-helper-textarea').focus()
    await page.keyboard.type('y')
    await page.keyboard.press('Enter')
    await until('the badge goes', async () => (await page.getByTestId('mission-waiting').count()) === 0)
    await until('waiting 0', async () => (await count('waiting')) === '0')
    await page.getByTestId('mission-filter-waiting').click()
    await map.getByTestId('mission-none').waitFor()
    await page.getByTestId('mission-toggle').click()
    if (await map.count()) fail('the toggle did not close the map')
    step('an answer clears «Gözləyir» and the badge; an empty filter says so; the toggle closes the map')

    // The five filters stay on one line in the map's 340 px, in either language (S-64, T-110).
    const filterRows = () =>
      page.evaluate(() => {
        const box = document.querySelector('[data-testid="mission"] .mission-filters')
        const tops = new Set([...box.children].map((c) => Math.round(c.getBoundingClientRect().top)))
        const last = box.lastElementChild.getBoundingClientRect()
        return { rows: tops.size, inside: last.right <= box.getBoundingClientRect().right + 0.5, count: box.children.length }
      })
    for (const lang of ['az', 'en']) {
      if (lang === 'en') {
        await page.evaluate(() => localStorage.setItem('pitwall.lang', 'en'))
        await page.reload()
      }
      await page.getByTestId('mission-toggle').click()
      await map.waitFor()
      const { rows, inside, count } = await filterRows()
      if (count !== 5 || rows !== 1 || !inside) fail(`${lang}: ${count} filters on ${rows} lines, the last inside: ${inside}`)
      await sleep(400) // the panel fades in
      await shot(`3-filters-${lang}.png`)
      await page.getByTestId('mission-toggle').click()
    }
    // The task panel's workspace filter shares the class but may still wrap (long names).
    const wraps = await page.evaluate(() => {
      const probe = document.createElement('div')
      probe.className = 'mission-filters tasks-scope'
      document.body.append(probe)
      const wrap = getComputedStyle(probe).flexWrap
      probe.remove()
      return wrap
    })
    if (wraps !== 'wrap') fail(`the task panel's workspace filter does not wrap: ${wraps}`)
    await page.evaluate(() => localStorage.removeItem('pitwall.lang'))
    step('the five filters fit one line in Azerbaijani and English; the task panel\'s workspace filter still wraps')
  },
  { boardText: JSON.stringify(before) },
)
