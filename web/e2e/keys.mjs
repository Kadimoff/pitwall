// Browser check of the board's keys (T-041): Ctrl+A selects everything in
// the workspace; Delete removes what is selected (a live terminal only on a
// second Delete); Ctrl+Z / Ctrl+Shift+Z undo and redo, never ending or
// re-attaching a process; F2 and a double click in «Laylar» rename;
// «Lövhəni təmizlə» empties the workspace on a second click and Ctrl+Z
// brings it back; keys typed in a field or a terminal stay there.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/keys.mjs

import { fail, intoTerminal, quickAdd, scenario, sleep, until } from './harness.mjs'

const start = {
  nodes: [
    { id: 'n-1', type: 'text', text: 'Birinci qeyd', x: 0, y: 0, width: 220, height: 140, color: '#efb45c', orch: { kind: 'note', variant: 'sticky', tab: 'w1' } },
    { id: 'n-2', type: 'text', text: 'İkinci qeyd', x: 260, y: 0, width: 220, height: 140, color: '#4cc38a', orch: { kind: 'note', variant: 'sticky', tab: 'w1' } },
  ],
  edges: [],
  orch: { version: 1, project: 'Orch', active: 'w1', paused: [], tabs: [{ id: 'w1', name: 'Workspace 1', viewport: { x: 120, y: 80, zoom: 1 } }] },
}

await scenario(
  'keys',
  Number(process.env.ORCH_E2E_PORT ?? 7762),
  async ({ page, shot, step, consoleErrors }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const notes = page.locator('.react-flow__node-note')
    const cards = page.locator('[data-testid="terminal-card"]')
    const selected = () => page.locator('.react-flow__node.selected').count()
    const toasts = () => page.locator('.toasts').innerText().catch(() => '')
    const pane = async () => {
      await page.mouse.click(1100, 600)
      await until('nothing selected', async () => (await selected()) === 0)
    }

    await until('two notes', async () => (await notes.count()) === 2)
    // The tab's badge counts its terminals: none yet, so no badge (T-090, S-88).
    const badge = page.getByTestId('tab').first().getByTestId('tab-count')
    if ((await badge.count()) !== 0) fail(`a tab with no terminal shows a badge: «${await badge.innerText()}»`)
    await quickAdd(page, 'shell')
    await until('a shell', async () => (await cards.count()) === 1)
    await until('live', async () => (await cards.first().getAttribute('data-phase')) !== 'connecting')
    await until('the badge says 1', async () => (await badge.count()) === 1 && (await badge.innerText()) === '1')
    if ((await badge.getAttribute('title')) !== '1 terminal') fail(`the badge's title: ${await badge.getAttribute('title')}`)
    step('the tab has no badge while it has no terminal; the first shell makes it «1» («1 terminal» on hover)')
    await pane()
    await page.keyboard.press('Control+a')
    await until('all three', async () => (await selected()) === 3)
    step('Ctrl+A selects the two notes and the shell')

    // Delete, undo, redo.
    await pane()
    await notes.filter({ hasText: 'Birinci' }).click()
    await page.keyboard.press('Delete')
    await until('gone', async () => (await notes.count()) === 1)
    await page.keyboard.press('Control+z')
    await until('back', async () => (await notes.filter({ hasText: 'Birinci' }).count()) === 1)
    await page.keyboard.press('Control+Shift+z')
    await until('gone again', async () => (await notes.count()) === 1)
    await page.keyboard.press('Control+y')
    await until('nothing to redo', async () => (await toasts()).includes('Təkrarlanacaq addım yoxdur'))
    await page.keyboard.press('Control+z')
    await until('back again', async () => (await notes.count()) === 2)
    step('Delete removes a note; Ctrl+Z brings it back, Ctrl+Shift+Z removes it again, Ctrl+Y says when there is nothing to redo')

    // A live terminal: the first Delete only warns; undo does not end or re-attach it.
    await pane()
    await cards.first().locator('.card-name').click()
    await page.keyboard.press('Delete')
    await until('warned', async () => (await toasts()).includes('Bir də Delete bas'))
    await sleep(500)
    if ((await cards.count()) !== 1) fail('the first Delete closed a live terminal')
    await page.keyboard.press('Delete')
    await until('closed', async () => (await cards.count()) === 0)
    await page.keyboard.press('Control+z')
    await until('the card is back', async () => (await cards.count()) === 1)
    await until('as gone', async () => ['gone', 'exited'].includes(await cards.first().getAttribute('data-phase')))
    step('Delete on a live shell warns first and closes on the second Delete; Ctrl+Z brings the card back with its process ended (no new process)')

    await quickAdd(page, 'shell')
    await until('shell 2', async () => (await cards.count()) === 2)
    await until('live 2', async () => (await cards.nth(1).getAttribute('data-phase')) !== 'connecting')
    await pane()
    await page.keyboard.press('Control+z')
    await until('kept', async () => (await toasts()).includes('canlı terminal geri alınmır'))
    await sleep(600)
    if ((await cards.count()) !== 2) {
      await shot('debug-undo.png')
      fail(`undo took a live terminal away: ${await cards.count()} cards: ${await page.locator('[data-testid="terminal-card"] .card-name').allInnerTexts()} / notes ${await notes.count()}`)
    }
    step('undoing a new terminal keeps it while its process runs, and says so')

    // F2 and «Laylar».
    await pane()
    await cards.nth(1).locator('.card-name').click()
    await page.keyboard.press('F2')
    const field = cards.nth(1).locator('.card-name-input')
    await field.waitFor()
    await field.fill('Planlayıcı')
    await field.press('Enter')
    await until('renamed', async () => (await cards.nth(1).locator('.card-name').innerText()) === 'Planlayıcı')
    await page.getByTestId('layers-toggle').click()
    const row = page.getByTestId('layer').filter({ hasText: 'İkinci qeyd' })
    await row.waitFor()
    if (await row.locator('.layer-name').evaluate((el) => el.title.includes('iki klik'))) fail('a note offers renaming in «Laylar»')
    const cardRow = page.getByTestId('layer').filter({ hasText: 'Planlayıcı' })
    await cardRow.locator('.layer-name').dblclick()
    await page.getByTestId('layer-name-input').fill('Rəyçi')
    await page.getByTestId('layer-name-input').press('Enter')
    await until('renamed in layers', async () => (await cards.nth(1).locator('.card-name').innerText()) === 'Rəyçi')
    await page.getByTestId('layers-toggle').click()
    step('F2 opens the selected card\'s name field; a double click in «Laylar» renames it there')

    // Keys in a field or a terminal stay there.
    const bar = page.getByTestId('command-bar')
    await bar.fill('salam')
    await bar.press('Control+a')
    await bar.press('Delete')
    if ((await bar.inputValue()) !== '') fail('Ctrl+A, Delete in the command bar did not clear it')
    if ((await notes.count()) !== 2) fail('Delete in the command bar removed nodes')
    await intoTerminal(cards.nth(1))
    await page.keyboard.press('Control+z')
    await sleep(400)
    if ((await cards.nth(1).locator('.card-name').innerText()) !== 'Rəyçi') fail('Ctrl+Z in a terminal undid the board')
    step('Ctrl+A and Delete in the command bar act on its text; Ctrl+Z in a terminal goes to the terminal, not the board')

    // «Lövhəni təmizlə».
    await pane()
    await page.getByTestId('clear-board').click()
    await until('asks', async () => (await toasts()).includes('Bir də bas'))
    if ((await notes.count()) !== 2) fail('the first click cleared the board')
    await page.getByTestId('clear-board').click()
    await until('empty', async () => (await notes.count()) === 0 && (await cards.count()) === 0)
    await shot('1-cleared.png')
    await page.keyboard.press('Control+z')
    await until('notes back', async () => (await notes.count()) === 2)
    step('«Lövhəni təmizlə» asks first, empties the workspace on the second click; Ctrl+Z brings the notes back')

    // Merging workspaces: the menu, then undo; dragging a tab onto another.
    const tabs = page.getByTestId('tab')
    await page.getByRole('button', { name: 'Yeni workspace' }).click()
    await until('two tabs', async () => (await tabs.count()) === 2)
    await quickAdd(page, 'sticky')
    await page.keyboard.press('Escape')
    await until('a note in Workspace 2', async () => (await notes.count()) === 1)
    await tabs.nth(1).click({ button: 'right' })
    await page.getByTestId('tab-merge').filter({ hasText: 'Workspace 1' }).click()
    await until('one tab', async () => (await tabs.count()) === 1)
    await until('three notes', async () => (await notes.count()) === 3)
    await until('merged toast', async () => (await toasts()).includes('birləşdi'))
    const boxes = await Promise.all((await notes.all()).map((n) => n.boundingBox()))
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const [a, b] = [boxes[i], boxes[j]]
        if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) fail('a merged note lies on another')
      }
    await page.keyboard.press('Control+z')
    await until('split again', async () => (await tabs.count()) === 2)
    await tabs.nth(1).dragTo(tabs.nth(0))
    await until('merged by a drag', async () => (await tabs.count()) === 1 && (await notes.count()) === 3)
    await until('all in view', async () => {
      const all = await Promise.all((await notes.all()).map((n) => n.boundingBox()))
      return all.every((b) => b && b.y >= 44 && b.x >= 60 && b.x + b.width <= 1380 && b.y + b.height <= 760)
    }, 4000)
    await shot('2-merged.png')
    step('a tab\'s menu merges Workspace 2 into Workspace 1 beside its notes (no overlap); Ctrl+Z splits them again; dragging a tab onto another merges too, and the view fits the merged board')

    if (consoleErrors.length) fail(`console errors: ${consoleErrors.join(' | ')}`)
  },
  { boardText: JSON.stringify(start) },
)
