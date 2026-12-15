// Browser check of the workflow layer (T-013): wires, the orchestrator,
// groups, the command bar, pausing, and all of it surviving a reload.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/workflow.mjs

import { readFileSync } from 'node:fs'
import { centre, drag, fail, hasLine, scenario, screenText, sleep, until, quickAdd } from './harness.mjs'

await scenario('workflow', Number(process.env.ORCH_E2E_PORT ?? 7791), async ({ page, board, shot, step }) => {
  const cards = page.locator('[data-testid="terminal-card"]')
  const card = (name) => cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${name}$`) }) })
  const node = (locator) => locator.locator('xpath=ancestor::div[contains(@class, "react-flow__node")][1]')
  const orchestrator = page.getByTestId('orchestrator')
  const members = page.getByTestId('orch-member')
  const edges = page.locator('.react-flow__edge')
  const bar = page.getByTestId('command-bar')
  const orchInput = page.getByTestId('orch-input')

  const quick = async (what) => {
    await quickAdd(page, what)
  }
  const wire = async (from, to) => {
    const start = await centre(node(from).locator('.react-flow__handle-right').first())
    const end = await centre(node(to).locator('.react-flow__handle-left').first())
    await drag(page, start, end)
  }
  const fitAll = async () => {
    await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
    await sleep(400)
  }

  await page.getByTestId('empty').waitFor()
  await quick('shell')
  await until('shell 1', async () => (await cards.count()) === 1)
  await quick('shell')
  await until('shell 2', async () => (await cards.count()) === 2)
  await quick('orchestrator')
  await orchestrator.waitFor()
  await fitAll()
  step('two shells and an orchestrator')

  await wire(card('shell 1'), orchestrator)
  await wire(card('shell 2'), orchestrator)
  await until('two wires', async () => (await edges.count()) === 2)
  await until('orchestrator lists both', async () => (await members.count()) === 2)
  await shot('1-wired.png')
  step('wires from both cards to the orchestrator; it lists them')

  await orchInput.click()
  await page.keyboard.type('echo salam')
  await page.keyboard.press('Enter')
  for (const name of ['shell 1', 'shell 2']) {
    await until(`salam in ${name}`, async () => hasLine(await screenText(card(name)), 'salam'))
  }
  step('«echo salam» from the orchestrator ran in both terminals')

  await bar.click()
  await page.keyboard.type('@shell-1 echo birinci')
  await page.keyboard.press('Enter')
  await until('birinci in shell 1', async () => hasLine(await screenText(card('shell 1')), 'birinci'))
  await sleep(600)
  if ((await screenText(card('shell 2'))).includes('birinci')) fail('@shell-1 also reached shell 2')
  step('«@shell-1 …» from the command bar reached only shell 1')

  await bar.click()
  await page.keyboard.type('spawn 2 shell')
  await page.keyboard.press('Enter')
  await until('four cards', async () => (await cards.count()) === 4)
  await fitAll()
  step('«spawn 2 shell» added two cards')

  await card('shell 3').locator('.card-name').click()
  await card('shell 4').locator('.card-name').click({ modifiers: ['Control'] })
  await page.locator('.pill', { hasText: 'Qrup' }).click()
  const group = page.getByTestId('group')
  await group.waitFor()
  await until('group counter', async () => (await group.getByTestId('group-count').innerText()).includes('2 kart'))
  await fitAll()
  const before = [await card('shell 3').boundingBox(), await card('shell 4').boundingBox()]
  const head = await centre(group.locator('.group-name'))
  await drag(page, head, { x: head.x + 30, y: head.y + 50 })
  await sleep(200)
  const after = [await card('shell 3').boundingBox(), await card('shell 4').boundingBox()]
  for (const i of [0, 1]) {
    const dx = after[i].x - before[i].x
    const dy = after[i].y - before[i].y
    if (Math.abs(dx - 30) > 6 || Math.abs(dy - 50) > 6) fail(`card ${i + 3} moved by ${dx},${dy} with its group`)
  }
  step('«Qrup» framed the two selected cards; dragging the frame moves both')

  await fitAll()
  await wire(group, orchestrator)
  await until('three wires', async () => (await edges.count()) === 3)
  await until('orchestrator lists four', async () => (await members.count()) === 4)
  const counter = await group.getByTestId('group-count').innerText()
  if (!/^2 kart · (hazır|\d işləyir)/.test(counter)) fail(`group counter says «${counter}»`)
  await shot('2-group.png')
  step(`the group is wired as a whole (${counter}); the orchestrator lists four`)

  await orchInput.click()
  await page.keyboard.type('echo hamiya')
  await page.keyboard.press('Enter')
  for (const name of ['shell 1', 'shell 2', 'shell 3', 'shell 4']) {
    await until(`hamiya in ${name}`, async () => hasLine(await screenText(card(name)), 'hamiya'))
  }
  step('a command to the orchestrator reached the group members too')

  await page.locator('.pill', { hasText: 'Hamısını dayandır' }).click()
  await until('paused', async () => (await page.locator('.card .phase-paused').count()) === 4)
  await orchInput.click()
  await page.keyboard.type('echo sonra')
  await page.keyboard.press('Enter')
  await sleep(1200)
  if (hasLine(await screenText(card('shell 1')), 'sonra')) fail('a stopped shell ran a command')
  await page.locator('.pill', { hasText: 'Davam et' }).click()
  await until('sonra after CONT', async () => hasLine(await screenText(card('shell 1')), 'sonra'))
  await until('not paused', async () => (await page.locator('.card .phase-paused').count()) === 0)
  step('«Hamısını dayandır» stops the shells (input waits); «Davam et» runs it')

  await sleep(800)
  const saved = JSON.parse(readFileSync(board, 'utf8'))
  const wires = saved.edges.filter((e) => e.orch?.kind === 'wire')
  if (wires.length !== 3 || wires.some((e) => !e.fromNode || !e.toNode || !e.fromSide || !e.toSide)) {
    fail(`board.canvas edges: ${JSON.stringify(saved.edges)}`)
  }
  const frame = saved.nodes.find((n) => n.type === 'group')
  if (!frame?.label || saved.nodes.filter((n) => n.orch?.group === frame.id).length !== 2) fail('the group is not in board.canvas')
  step('board.canvas holds 3 JSON Canvas edges and a group node')

  await page.reload()
  await until('cards back', async () => (await cards.count()) === 4)
  await orchestrator.waitFor()
  await until('wires back', async () => (await edges.count()) === 3)
  await until('members back', async () => (await members.count()) === 4)
  if (!(await group.getByTestId('group-count').innerText()).includes('2 kart')) fail('the group came back wrong')
  await shot('3-after-reload.png')
  step('after reload: wires, group and orchestrator are back')

  await orchInput.click()
  await page.keyboard.type('echo yenidən')
  await page.keyboard.press('Enter')
  for (const name of ['shell 1', 'shell 4']) {
    await until(`yenidən in ${name}`, async () => hasLine(await screenText(card(name)), 'yenidən'))
  }
  step('the orchestrator still sends after reload')

  // Click a wire where no card covers it.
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
  if (!point) fail('no wire is clickable')
  await page.mouse.click(point.x, point.y)
  await page.locator('.wire-delete').click()
  await until('wire removed', async () => (await edges.count()) === 2)
  step('a wire can be selected and deleted')

  await page.locator('.pill', { hasText: 'Yeni terminal' }).click()
  await until('five cards', async () => (await cards.count()) === 5)
  await page.locator('.pill', { hasText: 'Spawn 4' }).click()
  await page.getByTestId('composer-launch').click()
  await until('nine cards', async () => (await cards.count()) === 9, 30000)
  await fitAll()
  await shot('4-spawned.png')
  const boxes = [...(await Promise.all((await cards.all()).map((c) => c.boundingBox()))), await orchestrator.boundingBox()]
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i], boxes[j]]
      const overlap = a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1
      if (overlap) fail(`cards ${i} and ${j} overlap: ${JSON.stringify([a, b])}`)
    }
  }
  step('«Yeni terminal» adds one card, «Spawn 4» four more, none on top of another')

  // A card dragged between a wire's ends: the wire shows over it, and a click
  // there still reaches the terminal (T-016).
  const mid = async () =>
    page.evaluate(() => {
      const path = document.querySelector('.wire-over-line')
      const p = path.getPointAtLength(path.getTotalLength() / 2)
      const m = path.getScreenCTM()
      return { x: p.x * m.a + m.e, y: p.y * m.d + m.f }
    })
  const target = await mid()
  const mover = cards.last()
  const title = await mover.locator('.card-head').boundingBox()
  const screen = await mover.locator('.card-body').boundingBox()
  // Grab the title bar, move so the card's body is centred on the wire's middle.
  const grab = { x: title.x + title.width * 0.4, y: title.y + title.height / 2 }
  const drop = { x: grab.x + (target.x - (screen.x + screen.width / 2)), y: grab.y + (target.y - (screen.y + screen.height / 2)) }
  await drag(page, grab, drop)
  await sleep(300)
  const at = await mid()
  const covered = await page.evaluate(({ x, y }) => {
    const under = document.elementFromPoint(x, y)
    return { inCard: !!under?.closest('[data-testid="terminal-card"]'), body: !!under?.closest('.card-body, .card-shield') }
  }, at)
  if (!covered.body) fail(`the wire's middle is not over a terminal after the drag: ${JSON.stringify(covered)}`)
  // The faint copy takes no clicks; make it hittable for a moment to see it is the top layer there.
  const style = await page.addStyleTag({ content: '.wire-over-line { pointer-events: stroke !important }' })
  const top = await page.evaluate(({ x, y }) => {
    for (const dx of [0, -1, 1, -2, 2]) {
      for (const dy of [0, -1, 1, -2, 2]) {
        const el = document.elementFromPoint(x + dx, y + dy)
        if (el?.classList.contains('wire-over-line')) return true
      }
    }
    return false
  }, at)
  await style.evaluate((el) => el.remove())
  if (!top) fail('the wire is hidden under the card')
  await shot('5-wire-over-card.png')
  await page.mouse.click(at.x, at.y)
  const focused = await page.evaluate(() => !!document.activeElement?.closest('[data-testid="terminal-card"]'))
  if (!focused) fail('a click on the wire over a terminal did not reach the terminal')
  step('a wire over a card stays visible; a click there still focuses the terminal')
})
