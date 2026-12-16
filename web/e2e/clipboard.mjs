// Browser check of copy and paste on the board (T-069, P-39): arrows move the
// picked node 1 px (Shift: 10 px) and one Ctrl+Z takes the run back; a locked
// node stays; Ctrl+D duplicates without touching the clipboard; Ctrl+C / V
// copies a group with its cards and the arrow between them, a step further
// each paste; a terminal pasted starts a new session under a new name; Ctrl+X
// cuts (a group with its cards); inside a terminal Ctrl+C is the program's; a
// pasted picture is still a picture.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/clipboard.mjs

import { fail, intoTerminal, quickAdd, scenario, sleep, until } from './harness.mjs'

const note = (id, x, y, text, extra = {}) => ({
  id,
  type: 'text',
  text,
  x,
  y,
  width: 220,
  height: 120,
  orch: { kind: 'note', tab: 'w1', variant: 'sticky', ...extra },
})
const shell = (id, x, name) => ({
  id,
  type: 'text',
  text: `Shell: ${name}`,
  x,
  y: 130,
  width: 300,
  height: 200,
  orch: { kind: 'terminal', tab: 'w1', agent: 'shell', name, session: null, group: 'g-1' },
})
const boardText = JSON.stringify({
  nodes: [
    { id: 'g-1', type: 'group', label: 'Qrup A', x: 64, y: 80, width: 720, height: 300, orch: { kind: 'group', tab: 'w1' } },
    shell('t-1', 80, 'shell 1'),
    shell('t-2', 460, 'shell 2'),
    note('n-3', 120, 460, 'Tək'),
    note('n-4', 460, 460, 'Kilidli', { locked: true }),
  ],
  edges: [{ id: 'a-1', fromNode: 't-1', toNode: 't-2', toEnd: 'arrow', orch: { kind: 'arrow' } }],
  orch: { version: 1, project: 'Orch', active: 'w1', paused: [], tabs: [{ id: 'w1', name: 'Workspace 1', viewport: { x: 0, y: 0, zoom: 1 } }] },
})

await scenario(
  'clipboard',
  Number(process.env.ORCH_E2E_PORT ?? 7794),
  async ({ page, url, shot, step }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const notes = page.getByTestId('note')
    const groups = page.locator('.react-flow__node-group')
    const arrows = page.locator('.react-flow__edge-arrow')
    const cards = page.locator('[data-testid="terminal-card"]')
    const named = (name) => cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${name}$`) }) })
    const at = (id) =>
      page.locator(`.react-flow__node[data-id="${id}"]`).evaluate((el) => {
        const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(el.style.transform)
        return m ? { x: Math.round(Number(m[1])), y: Math.round(Number(m[2])) } : null
      })
    const pick = (id) => page.locator(`.react-flow__node[data-id="${id}"]`).click({ position: { x: 20, y: 10 } })
    const sessions = async () => (await (await fetch(`${url}/api/sessions`)).json()).length

    await until('the board', async () => (await notes.count()) === 2 && (await cards.count()) === 2 && (await arrows.count()) === 1)

    await pick('n-3')
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
    for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowDown')
    const moved = await at('n-3')
    if (moved.x !== 123 || moved.y !== 480) fail(`arrows moved it to ${JSON.stringify(moved)}, not 123,480`)
    await page.keyboard.press('Control+z')
    await until('one undo takes the run back', async () => JSON.stringify(await at('n-3')) === JSON.stringify({ x: 120, y: 460 }))
    await pick('n-4')
    await page.keyboard.press('ArrowLeft')
    await sleep(200)
    if (JSON.stringify(await at('n-4')) !== JSON.stringify({ x: 460, y: 460 })) fail('a locked note moved')
    step('arrows: 3× → and 2× Shift+↓ move a note 3 px and 20 px; one Ctrl+Z takes the run back; a locked note stays')

    await pick('n-3')
    await page.keyboard.press('Control+d')
    await until('duplicated', async () => (await notes.count()) === 3)
    const copy = page.locator('[data-testid="note"]').filter({ hasText: 'Tək' })
    if ((await copy.count()) !== 2) fail('the duplicate is not «Tək»')
    await page.keyboard.press('Control+v')
    await sleep(400)
    if ((await notes.count()) !== 3) fail('Ctrl+D filled the clipboard')
    step('Ctrl+D duplicates the note beside it; the clipboard stays empty (Ctrl+V adds nothing)')

    const origin = await at('g-1')
    await page.locator('.react-flow__node[data-id="g-1"] .group-drag').first().click()
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Control+v')
    await until('a group pasted', async () => (await groups.count()) === 2 && (await cards.count()) === 4 && (await arrows.count()) === 2)
    await page.keyboard.press('Control+v')
    await until('again', async () => (await groups.count()) === 3 && (await cards.count()) === 6 && (await arrows.count()) === 3)
    const ids = await groups.evaluateAll((els) => els.map((el) => el.getAttribute('data-id')))
    const second = await at(ids[1])
    const third = await at(ids[2])
    if (second.x - origin.x !== 32 || third.x - origin.x !== 64) fail(`pastes land at ${second.x}, ${third.x} from ${origin.x}: not 32 and 64 px on`)
    for (const name of ['shell 3', 'shell 4', 'shell 5', 'shell 6']) await named(name).waitFor()
    await until('four new sessions', async () => (await sessions()) === 4)
    await sleep(600)
    await shot('1-groups.png')
    step('Ctrl+C / V copies the group with its two cards and the arrow between them, a step further each time (32, 64 px); the cards start four new sessions as «shell 3…6»')

    const bar = page.locator('input[data-testid="command-bar"]')
    await bar.fill('spawn 1 shell')
    await bar.press('Enter')
    await named('shell 7').waitFor()
    await until('live', async () => (await named('shell 7').getAttribute('data-phase')) === 'ready')
    await named('shell 7').locator('.card-name').click()
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Control+v')
    await named('shell 8').waitFor()
    await until('six sessions', async () => (await sessions()) === 6)
    await named('shell 8').locator('.card-name').click()
    await page.keyboard.press('Control+x')
    await page.keyboard.press('Control+x')
    await until('cut', async () => (await named('shell 8').count()) === 0)
    await until('five sessions', async () => (await sessions()) === 5)
    await page.keyboard.press('Control+v')
    await named('shell 8').waitFor()
    await until('six again', async () => (await sessions()) === 6)
    step('a pasted single terminal starts its own session («shell 8»); Ctrl+X (twice, it is live) cuts it and ends the session; Ctrl+V brings it back')

    const before = await cards.count()
    await intoTerminal(named('shell 8'))
    await page.keyboard.type('sleep 30')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Control+v')
    await sleep(600)
    if ((await cards.count()) !== before) fail('Ctrl+C / V inside a terminal acted on the board')
    step('inside a terminal Ctrl+C and Ctrl+V are the program’s')

    await page.locator('.react-flow__pane').click({ position: { x: 1200, y: 700 } })
    const images = page.getByTestId('image')
    await page.evaluate(() => {
      const c = document.createElement('canvas')
      c.width = 120
      c.height = 80
      const g = c.getContext('2d')
      g.fillStyle = '#4fb3d9'
      g.fillRect(0, 0, 120, 80)
      const b64 = c.toDataURL('image/png').split(',')[1]
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))
      const data = new DataTransfer()
      data.items.add(new File([bytes], 'paste.png', { type: 'image/png' }))
      document.body.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
    })
    await until('a picture', async () => (await images.count()) === 1)
    await sleep(400)
    if ((await cards.count()) !== before) fail('a pasted picture also pasted the copied nodes')
    await shot('2-end.png')
    step('a picture pasted while nodes are copied goes on the board as a picture, and only that')

    // The camera went to the pasted cards: show everything first.
    await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
    await sleep(500)
    await page.locator('.react-flow__node[data-id="g-1"] .group-drag').first().click({ position: { x: 40, y: 10 } })
    await page.keyboard.press('Control+x')
    await until('the group is cut with its cards', async () => (await groups.count()) === 2 && (await named('shell 1').count()) === 0 && (await named('shell 2').count()) === 0)
    await page.keyboard.press('Control+v')
    await until('and pasted back', async () => (await groups.count()) === 3 && (await named('shell 1').count()) === 1 && (await named('shell 2').count()) === 1)
    step('Ctrl+X on a group cuts the frame with its cards; Ctrl+V brings them back as «shell 1», «shell 2»')

    // S-39 (T-135): text from elsewhere. It is newer than the nodes copied above, so it wins.
    const pasteText = (text) =>
      page.evaluate((text) => {
        const data = new DataTransfer()
        data.setData('text/plain', text)
        document.body.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
      }, text)
    const middle = { x: 720, y: 450 }
    const covers = (box) => box && box.x <= middle.x && middle.x <= box.x + box.width && box.y <= middle.y && middle.y <= box.y + box.height
    const counts = async () => [await notes.count(), await groups.count(), await cards.count(), await page.getByTestId('web').count()]
    const before2 = await counts()
    await page.locator('.react-flow__pane').click({ position: { x: 1300, y: 120 } })
    await pasteText('  Yapışdırılan qeyd\nikinci sətir\nüçüncü sətir  ')
    await until('a note with the text', async () => (await notes.count()) === before2[0] + 1)
    const pasted = notes.last()
    await until('its text', async () => (await pasted.getByTestId('note-body').innerText()).includes('Yapışdırılan qeyd'))
    if (!(await pasted.getByTestId('note-body').innerText()).includes('üçüncü sətir')) fail(`the note lost a line: «${await pasted.innerText()}»`)
    if (await page.getByTestId('note-editor').count()) fail('the pasted note opened for editing')
    if (!covers(await pasted.boundingBox())) fail(`the note is not in the middle of the screen: ${JSON.stringify(await pasted.boundingBox())}`)
    const after = await counts()
    if (after[1] !== before2[1] || after[2] !== before2[2]) fail('pasted text also pasted the copied nodes')
    await sleep(300)
    await shot('3-pasted-note.png')
    await page.keyboard.press('Control+z')
    await until('one undo takes it away', async () => (await notes.count()) === before2[0])
    await sleep(400)
    if (JSON.stringify(await counts()) !== JSON.stringify(before2)) fail(`Ctrl+Z took more than the note: ${JSON.stringify(before2)} → ${JSON.stringify(await counts())}`)
    step('text pasted on the board is a note in the middle of the screen, not opened for editing; the copied nodes stay put; Ctrl+Z takes it away')

    const link = `${url}/yapisdir.html`
    await pasteText(`${link}\n`)
    const webs = page.getByTestId('web')
    await until('a web card', async () => (await webs.count()) === before2[3] + 1)
    await until('at that address', async () => (await webs.last().getByTestId('web-address').inputValue()) === link)
    if ((await notes.count()) !== before2[0]) fail('a link became a note as well')
    if (!covers(await webs.last().boundingBox())) fail('the web card is not in the middle of the screen')
    await shot('4-pasted-link.png')
    await page.keyboard.press('Control+z')
    await until('undone', async () => (await webs.count()) === before2[3])
    await sleep(400)
    if (JSON.stringify(await counts()) !== JSON.stringify(before2)) fail(`Ctrl+Z took more than the web card: ${JSON.stringify(before2)} → ${JSON.stringify(await counts())}`)
    step('a link pasted on the board opens as a web card at that address')

    await pasteText('orch:nodes')
    await until('the mark pastes the copied nodes', async () => (await groups.count()) === before2[1] + 1)
    if ((await notes.count()) !== before2[0]) fail('the copy mark became a note')
    step('the board’s own copy mark still pastes the copied nodes')

    // S-126 (T-136): a paste groups its changes for 1.5 s; a note added by hand
    // inside that time is a step of its own all the same.
    const pastedAt = Date.now()
    await quickAdd(page, 'sticky')
    await until('a note added by hand', async () => (await notes.count()) === before2[0] + 1)
    const gap = Date.now() - pastedAt
    if (gap > 1300) fail(`the note came ${gap} ms after the paste: too late to show anything`)
    await page.locator('.react-flow__pane').click({ position: { x: 1300, y: 120 } })
    await until('out of the note', async () => (await page.getByTestId('note-editor').count()) === 0)
    await page.keyboard.press('Control+z')
    await until('the first undo takes the note', async () => (await notes.count()) === before2[0])
    await sleep(400)
    if ((await groups.count()) !== before2[1] + 1) fail(`the first Ctrl+Z took the pasted nodes with the note (${await groups.count()} groups)`)
    await page.keyboard.press('Control+z')
    await until('the second takes the paste', async () => (await groups.count()) === before2[1])
    step(`a note added ${gap} ms after a paste is its own step: one Ctrl+Z takes the note, the next the paste`)
  },
  { boardText },
)
