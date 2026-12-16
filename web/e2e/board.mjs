// Browser check of the board (T-012): place cards, reload, find them again.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/board.mjs
//
// Runs in the shared harness (S-114, T-119): its own server on a spare port
// with a throwaway board, a fake claude, and no usage or Whisper from this
// machine. Screenshots go to $ORCH_E2E_SHOTS/board.

import { readFileSync } from 'node:fs'
import { fail, intoTerminal, quickAdd, scenario, screenText, sleep, until } from './harness.mjs'

await scenario('board', Number(process.env.ORCH_E2E_PORT ?? 7790), async ({ page, board, shot, step }) => {
  const cards = page.locator('[data-testid="terminal-card"]')

  await page.getByTestId('empty').waitFor()
  // The usage labels read an empty folder, never this machine's CLI logs (S-114).
  await sleep(800)
  if ((await page.getByTestId('usage-label').count()) !== 0) fail(`the top bar shows usage: ${await page.locator('.usage-labels').innerText()}`)
  await shot('1-empty.png')
  step('empty board shows the spawn panel and the empty state; no usage from this machine in the top bar')

  // S-49 (T-127): the welcome card lies on the board, it does not cover it:
  // the wheel, Ctrl+wheel and a drag over it move the board under it.
  {
    const camera = () => page.locator('.react-flow__viewport').evaluate((el) => new DOMMatrix(getComputedStyle(el).transform))
    const welcome = page.getByTestId('empty')
    const title = await welcome.locator('h2').boundingBox()
    const start = await camera()
    await page.mouse.move(title.x + title.width / 2, title.y + title.height / 2)
    await page.mouse.wheel(0, 120)
    await until('the wheel over the welcome card moves the board', async () => (await camera()).f !== start.f, 3000)
    await page.mouse.wheel(0, -120)
    await until('and back', async () => Math.abs((await camera()).f - start.f) < 1, 3000)
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, -200)
    await page.keyboard.up('Control')
    await until('Ctrl+wheel over it zooms the board', async () => (await page.getByTestId('zoom-value').innerText()) !== '100%', 3000)
    await page.getByTestId('zoom-value').click()
    await until('back to 100%', async () => (await page.getByTestId('zoom-value').innerText()) === '100%', 3000)
    // From the card's own edge (its padding, not a button), sideways and down.
    const card = await welcome.boundingBox()
    const before = await camera()
    const from = { x: card.x + 10, y: card.y + card.height / 2 }
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + 90, from.y + 60, { steps: 8 })
    const panned = await camera()
    await shot('1b-panned-from-welcome.png')
    await page.mouse.move(from.x, from.y, { steps: 8 })
    await page.mouse.up()
    if (Math.abs(panned.e - before.e - 90) > 3 || Math.abs(panned.f - before.f - 60) > 3) fail(`a drag over the welcome card moved the board by ${panned.e - before.e}, ${panned.f - before.f}`)
    const back = await camera()
    if (Math.abs(back.e - before.e) > 1 || Math.abs(back.f - before.f) > 1 || back.a !== 1) fail(`the board did not come back where it was: ${back} vs ${before}`)
    // It is still a card to read, and its buttons still work (the agent buttons are used below).
    if (!(await welcome.isVisible())) fail('the welcome card went away')
    step('the wheel, Ctrl+wheel and a drag over the welcome card move the board under it')
  }

  // Pick an agent, see the ghost, click to place.
  await page.getByTestId('spawn-claude').click()
  await page.mouse.move(520, 260)
  await page.mouse.move(540, 280)
  await page.getByTestId('ghost').waitFor()
  await shot('2-placing.png')
  await page.mouse.click(540, 280)
  await until('first card', async () => (await cards.count()) === 1)
  await until('the fake claude runs', async () => (await screenText(cards.first())).includes('fake claude'))
  step('claude card placed where clicked (the fake one: the real CLI is never started)')

  // Esc leaves placing mode without a card.
  await page.getByTestId('spawn-shell').click()
  await page.mouse.move(900, 700)
  await page.keyboard.press('Escape')
  if ((await page.getByTestId('ghost').count()) !== 0) fail('Esc did not cancel placing')
  step('Esc cancels placing')

  // Quick add: the next free slot beside the first card.
  await quickAdd(page, 'shell')
  await until('second card', async () => (await cards.count()) === 2)
  const shell = cards.filter({ has: page.locator('.card-name', { hasText: 'shell 1' }) })
  await intoTerminal(shell)
  await page.keyboard.type("printf 'or%s\\n' ch-salam")
  await page.keyboard.press('Enter')
  await until('shell output', async () => (await screenText(shell)).includes('orch-salam'))
  step('shell runs a command')

  const boxes = await cards.evaluateAll((all) => all.map((card) => card.getBoundingClientRect().toJSON()))
  const [a, b] = boxes
  const gap = Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom)
  if (gap < 0 || gap > 60) fail(`cards are ${gap}px apart, not side by side`)
  step(`quick add put the card next to the first one (${Math.round(gap)}px apart)`)

  // The wheel over a picked terminal scrolls the terminal; over one not
  // picked, and over the board, it moves the board (Shift: sideways).
  const viewport = () => page.locator('.react-flow__viewport').getAttribute('style')
  const body = await shell.locator('.card-body').boundingBox()
  const centre = { x: body.x + body.width / 2, y: body.y + body.height / 2 }
  await intoTerminal(shell)
  let still = await viewport()
  await page.mouse.move(centre.x, centre.y)
  await page.mouse.wheel(0, 400)
  await sleep(200)
  if ((await viewport()) !== still) fail('the wheel over the picked terminal moved the board')
  await page.mouse.click(body.x + body.width / 2, body.y + body.height + 120)
  await shell.locator('.card-shield').waitFor()
  still = await viewport()
  await page.mouse.move(centre.x, centre.y)
  await page.keyboard.down('Shift')
  await page.mouse.wheel(0, 200)
  await page.keyboard.up('Shift')
  await sleep(200)
  const sideways = await viewport()
  const tx = (style) => Number(/translate\(([-\d.]+)px/.exec(style)?.[1])
  if (tx(sideways) === tx(still)) fail('Shift + the wheel over a terminal not picked did not move the board sideways')
  await page.mouse.move(body.x + body.width / 2, body.y + body.height + 120)
  await page.mouse.wheel(0, 200)
  await sleep(200)
  if ((await viewport()) === sideways) fail('the wheel over the board did not move it')
  // Back where the card was.
  await page.mouse.wheel(0, -200)
  await page.keyboard.down('Shift')
  await page.mouse.wheel(0, -200)
  await page.keyboard.up('Shift')
  await sleep(300)
  step('the wheel scrolls a picked terminal; over a terminal not picked and over the board it moves the board, Shift sideways')

  // An unpicked card's screen is a handle too.
  {
    const before = await shell.locator('.card-head').boundingBox()
    const grip = await shell.locator('.card-shield').boundingBox()
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + grip.width / 2 + 64, grip.y + grip.height / 2, { steps: 6 })
    await page.mouse.up()
    const after = await shell.locator('.card-head').boundingBox()
    if (Math.abs(after.x - before.x - 64) > 10 || Math.abs(after.y - before.y) > 10) fail(`dragging a card's screen did not move it: ${before.x} → ${after.x}`)
    const back = await shell.locator('.card-head').boundingBox()
    await page.mouse.move(back.x + 120, back.y + back.height / 2)
    await page.mouse.down()
    await page.mouse.move(back.x + 56, back.y + back.height / 2, { steps: 6 })
    await page.mouse.up()
    step('dragging the screen of a card not picked moves the card sideways')
  }

  // Drag by the header; resize from the corner and the terminal refits.
  const head = await shell.locator('.card-head').boundingBox()
  await page.mouse.move(head.x + 120, head.y + head.height / 2)
  await page.mouse.down()
  await page.mouse.move(head.x + 160, head.y + head.height / 2 + 40, { steps: 6 })
  await page.mouse.up()
  const moved = await shell.locator('.card-head').boundingBox()
  if (Math.abs(moved.x - head.x - 40) > 10 || Math.abs(moved.y - head.y - 40) > 10) fail('dragging the header did not move the card')
  let probe = 0
  const size = async () => {
    const tag = `size${++probe}`
    await intoTerminal(shell)
    await page.keyboard.type(`printf '${tag}=%s\\n' "$(stty size)"`)
    await page.keyboard.press('Enter')
    const pattern = new RegExp(`${tag}=(\\d+ \\d+)`)
    return until('stty size', async () => pattern.exec(await screenText(shell))?.[1])
  }
  const small = await size()
  const corner = await shell.locator('xpath=..').locator('.card-handle.bottom.right').boundingBox()
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2)
  await page.mouse.down()
  await page.mouse.move(corner.x + 160, corner.y + 120, { steps: 8 })
  await page.mouse.up()
  await sleep(300)
  const big = await size()
  const [rows0, cols0] = small.split(' ').map(Number)
  const [rows1, cols1] = big.split(' ').map(Number)
  if (!(rows1 > rows0 && cols1 > cols0)) fail(`resizing the card left the terminal at ${big} (was ${small})`)
  step(`header drags the card; the corner resizes it and the terminal follows (${small} → ${big})`)

  // Rename the shell card.
  await shell.locator('.card-name').dblclick()
  await page.keyboard.press('Control+A')
  await page.keyboard.type('build')
  await page.keyboard.press('Enter')
  const build = cards.filter({ has: page.locator('.card-name', { hasText: 'build' }) })
  await build.waitFor()
  await sleep(800) // the board is saved 400 ms after the last change
  await shot('3-two-cards.png')
  const saved = JSON.parse(readFileSync(board, 'utf8'))
  if (saved.nodes.length !== 2) fail(`board.canvas has ${saved.nodes.length} nodes`)
  step('board.canvas holds both cards')

  // Second workspace.
  await page.getByRole('button', { name: 'Yeni workspace' }).click()
  await page.getByTestId('empty').waitFor()
  await page.getByTestId('tab').nth(1).locator('.tab-name').dblclick()
  await page.keyboard.press('Control+A')
  await page.keyboard.type('Sənədlər')
  await page.keyboard.press('Enter')
  await page.getByTestId('tab').filter({ hasText: 'Sənədlər' }).waitFor()
  await page.getByTestId('tab').first().click()
  await until('cards back on tab 1', async () => (await cards.count()) === 2)
  step('workspace tabs: add, rename, switch')

  const before = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="terminal-card"]')].map((card) => ({
      name: card.querySelector('.card-name')?.textContent,
      session: card.getAttribute('data-session'),
      box: card.getBoundingClientRect().toJSON(),
    })),
  )

  await page.reload()
  await until('cards after reload', async () => (await cards.count()) === 2)
  await until('history replayed', async () => (await screenText(build)).includes('orch-salam'))
  const after = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="terminal-card"]')].map((card) => ({
      name: card.querySelector('.card-name')?.textContent,
      session: card.getAttribute('data-session'),
      box: card.getBoundingClientRect().toJSON(),
    })),
  )
  for (const card of before) {
    const again = after.find((c) => c.session === card.session)
    if (!again) fail(`${card.name} did not come back`)
    if (again.name !== card.name) fail(`${card.name} came back as ${again.name}`)
    const moved = Math.abs(again.box.x - card.box.x) + Math.abs(again.box.y - card.box.y) + Math.abs(again.box.width - card.box.width)
    if (moved > 2) fail(`${card.name} moved by ${moved}px`)
  }
  if ((await page.getByTestId('tab').filter({ hasText: 'Sənədlər' }).count()) !== 1) fail('the renamed workspace did not come back')
  await page.getByTestId('tab').filter({ hasText: 'Sənədlər' }).getByRole('button', { name: 'Workspace-i bağla' }).click()
  await until('tab closed', async () => (await page.getByTestId('tab').count()) === 1)
  await intoTerminal(build)
  await page.keyboard.type("printf 'ye%s\\n' nidən")
  await page.keyboard.press('Enter')
  await until('the reattached shell answers', async () => (await screenText(build)).includes('yenidən'))
  await shot('4-after-reload.png')
  step('after reload: same cards, same places, history back, shell still runs')

  // Double-click a word at a small zoom: T-003 found xterm picked the wrong cell there.
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Kiçilt', exact: true }).click()
  await sleep(400)
  const zoom = await page.getByTestId('zoom-value').innerText()
  const word = await build.evaluate((card) => {
    const rows = [...card.querySelectorAll('.xterm-rows > div')].reverse()
    const row = rows.find((r) => r.textContent.includes('yenidən'))
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent.indexOf('yenidən')
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + 'yenidən'.length)
      return range.getBoundingClientRect().toJSON()
    }
    return null
  })
  if (!word) fail('cannot find the word on screen')
  await page.mouse.dblclick(word.x + word.width / 2, word.y + word.height / 2)
  await sleep(150)
  const marked = await build.evaluate((card) =>
    [...card.querySelectorAll('.xterm-selection div')].map((d) => d.getBoundingClientRect().toJSON()),
  )
  const hit = marked.find((r) => r.y < word.y + word.height && word.y < r.y + r.height)
  if (!hit) fail(`at ${zoom} a double-click selected nothing on the word's row`)
  const off = Math.abs(hit.x - word.x) + Math.abs(hit.width - word.width)
  if (off > word.width / 4) fail(`at ${zoom} the selection is ${Math.round(off)}px off the word`)
  await shot('5-zoomed-out.png')
  step(`at ${zoom} a double-click selects the word under the mouse`)

  // S-113 (T-118): a new workspace opens at 100%, not at this one's zoom.
  await page.getByRole('button', { name: 'Yeni workspace' }).click()
  await page.getByTestId('empty').waitFor()
  await sleep(300)
  const fresh = await page.getByTestId('zoom-value').innerText()
  if (fresh !== '100%') fail(`a new workspace opened at ${fresh}, after ${zoom} in the first`)
  await quickAdd(page, 'shell')
  await until('a card in the new workspace', async () => (await cards.count()) === 1)
  await sleep(300)
  const drawn = await cards.first().evaluate((el) => [Math.round(el.getBoundingClientRect().width), el.offsetWidth])
  if (Math.abs(drawn[0] - drawn[1]) > 1) fail(`its first card is drawn ${drawn[0]} px wide for ${drawn[1]} px`)
  await shot('6-new-workspace.png')
  await page.getByTestId('tab').first().click()
  await until('cards back on tab 1', async () => (await cards.count()) === 2)
  await sleep(300)
  const back = await page.getByTestId('zoom-value').innerText()
  if (back !== zoom) fail(`the first workspace came back at ${back}, not ${zoom}`)
  step(`a new workspace opens at 100% (its first card ${drawn[0]} px, full size); the first keeps ${zoom}`)
}, { fakeAgents: ['claude'] })
