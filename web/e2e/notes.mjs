// Browser check of notes (T-033): the left rail places free text (big and
// handwritten), a sticky note and a checklist; two clicks edit their
// Markdown; a selected note gets a bar for colour, size and delete; a
// checklist ticks, adds and removes items with its progress; empty free text
// goes away; all of it is plain JSON Canvas `text` nodes and survives a reload.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/notes.mjs

import { readFileSync } from 'node:fs'
import { fail, scenario, sleep, until } from './harness.mjs'

// An empty board that remembers where it looked, so the first note does not move the camera.
const empty = { nodes: [], edges: [], orch: { version: 1, project: 'Orch', active: 'w1', paused: [], tabs: [{ id: 'w1', name: 'Workspace 1', viewport: { x: 0, y: 0, zoom: 1 } }] } }

await scenario('notes', Number(process.env.ORCH_E2E_PORT ?? 7772), async ({ page, board, shot, step }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const notes = page.getByTestId('note')
  const kind = (variant) => page.locator(`[data-testid="note"][data-variant="${variant}"]`)
  const pane = page.locator('.react-flow__pane')
  const placeAt = async (tool, x, y) => {
    await page.getByTestId(`spawn-${tool}`).click()
    await pane.click({ position: { x, y } })
  }

  await page.getByTestId('empty').waitFor()

  // Free text: placed with its editor open; Escape keeps what was typed.
  await placeAt('text', 300, 120)
  const editor = page.getByTestId('note-editor')
  await editor.waitFor()
  if ((await editor.evaluate((el) => document.activeElement === el)) !== true) fail('a new note does not take the keyboard')
  await page.keyboard.type('Ümumi inkişaf')
  await page.keyboard.press('Escape')
  const heading = kind('text').getByTestId('note-body')
  await until('the heading', async () => (await heading.innerText()) === 'Ümumi inkişaf')
  const font = await heading.evaluate((el) => ({ family: getComputedStyle(el).fontFamily, size: getComputedStyle(el).fontSize }))
  if (!font.family.includes('Caveat')) fail(`the heading is not handwritten: ${font.family}`)
  if (font.size !== '60px') fail(`the heading is ${font.size}, not 60px`)
  const fontReady = await page.evaluate(() => document.fonts.check('60px "Caveat Variable"', 'Ümumi inkişaf ə'))
  if (!fontReady) fail('the handwriting font is not loaded')
  step('«Mətn»: a click places it with the editor open; «Ümumi inkişaf» in Caveat at 60px')

  // Its bar: XL and a colour.
  await heading.click()
  const tools = kind('text').getByTestId('note-tools')
  await tools.waitFor()
  const small = await kind('text').boundingBox()
  await tools.getByTestId('note-size-xl').click()
  await until('XL', async () => (await heading.evaluate((el) => getComputedStyle(el).fontSize)) === '96px')
  const big = await kind('text').boundingBox()
  if (Math.abs(big.width / small.width - 1.6) > 0.03) fail(`the box did not grow with the text: ${small.width} → ${big.width}`)
  if (await heading.evaluate((el) => el.scrollHeight > el.clientHeight + 1)) fail('XL text does not fit its box')
  await tools.getByTestId('note-swatch-#4fb3d9').click()
  await until('blue', async () => (await heading.evaluate((el) => getComputedStyle(el).color)) === 'rgb(79, 179, 217)')
  step('a selected note gets a bar: XL makes it 96px and its box 1.6× wider, a swatch colours it')

  // A sticky note with two lines.
  await placeAt('sticky', 300, 420)
  await editor.waitFor()
  await page.keyboard.type('Sabah:')
  await page.keyboard.press('Enter')
  await page.keyboard.type('demo hazırla')
  await page.keyboard.press('Escape')
  await until('sticky text', async () => (await kind('sticky').getByTestId('note-body').innerText()) === 'Sabah:\ndemo hazırla')
  // Two clicks edit it again.
  await kind('sticky').getByTestId('note-body').dblclick()
  await editor.waitFor()
  await page.keyboard.press('End')
  await page.keyboard.type(' 10:00')
  // Lines enough to overflow: the note grows to hold them.
  const before = (await kind('sticky').boundingBox()).height
  for (let i = 1; i <= 9; i++) {
    await page.keyboard.press('Enter')
    await page.keyboard.type(`sətir ${i}`)
  }
  await editor.blur()
  await until('edited', async () => (await kind('sticky').getByTestId('note-body').innerText()).includes('demo hazırla 10:00\nsətir 1'))
  await until('it grew', async () => (await kind('sticky').boundingBox()).height > before + 20)
  if (await kind('sticky').getByTestId('note-body').evaluate((el) => el.scrollHeight > el.clientHeight + 1)) fail('the sticky note cut its text')
  step('«Qeyd»: two lines; two clicks edit it, a click away saves; more lines make it taller')

  // A checklist: add three, tick one, remove one.
  await placeAt('checklist', 700, 420)
  await editor.waitFor()
  await page.keyboard.type('# Buraxılış')
  await page.keyboard.press('Escape')
  const list = kind('checklist')
  const add = list.getByTestId('checklist-add')
  for (const item of ['testlər', 'changelog', 'tag']) {
    await add.fill(item)
    await add.press('Enter')
  }
  await until('three items', async () => (await list.getByTestId('checklist-item').count()) === 3)
  if ((await list.locator('.checklist-title').innerText()) !== 'Buraxılış') fail('the checklist title is not its heading')
  await list.getByTestId('checklist-box').first().click()
  await until('1/3', async () => (await list.getByTestId('checklist-count').innerText()) === '1/3')
  await list.getByTestId('checklist-item').nth(2).hover()
  await list.getByTestId('checklist-remove').nth(2).click()
  await until('1/2', async () => (await list.getByTestId('checklist-count').innerText()) === '1/2')
  await sleep(350)
  await shot('1-notes.png')
  step('«Checklist»: «Buraxılış», three added, one ticked (1/3), one removed (1/2)')

  // Empty free text does not stay.
  await placeAt('text', 1200, 140)
  await editor.waitFor()
  await page.keyboard.press('Escape')
  await until('the empty one goes', async () => (await kind('text').count()) === 1)
  step('free text left empty goes away')

  // Saved as JSON Canvas text nodes, and back after a reload.
  await sleep(1500)
  const canvas = JSON.parse(readFileSync(board, 'utf8'))
  const saved = canvas.nodes.filter((n) => n.orch?.kind === 'note')
  const byVariant = Object.fromEntries(saved.map((n) => [n.orch.variant, n]))
  if (saved.length !== 3 || saved.some((n) => n.type !== 'text')) fail(`saved notes: ${JSON.stringify(saved)}`)
  if (byVariant.text.text !== 'Ümumi inkişaf' || byVariant.text.color !== '#4fb3d9' || byVariant.text.orch.size !== 'xl') fail(`saved text: ${JSON.stringify(byVariant.text)}`)
  if (byVariant.checklist.text !== '# Buraxılış\n- [x] testlər\n- [ ] changelog') fail(`saved checklist: ${JSON.stringify(byVariant.checklist.text)}`)
  await page.reload()
  await until('three notes back', async () => (await notes.count()) === 3)
  if ((await heading.evaluate((el) => getComputedStyle(el).fontSize)) !== '96px') fail('the size was lost')
  if ((await list.getByTestId('checklist-count').innerText()) !== '1/2') fail('the ticks were lost')
  await page.getByTestId('layers-toggle').click()
  const names = await page.getByTestId('layers').locator('.layer-text').allInnerTexts()
  if (names.join(',') !== 'Ümumi inkişaf,Sabah:,Buraxılış') fail(`layers: ${names}`)
  await page.getByTestId('layers-toggle').click()
  step('saved as JSON Canvas `text` nodes (Markdown `- [x]`), back after a reload; «Laylar» names them by their first line')

  // The bar deletes.
  await kind('sticky').getByTestId('note-body').click()
  await kind('sticky').getByTestId('note-delete').click()
  await until('sticky gone', async () => (await kind('sticky').count()) === 0)
  step('«Sil» on the bar deletes the note')
}, { boardText: JSON.stringify(empty) })
