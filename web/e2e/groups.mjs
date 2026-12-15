// Browser check of groups and the orchestrator's progress (T-027): Ctrl+G
// groups the selected cards; the group's dot sets its colour and role, which
// the orchestrator's list shows too and the board file keeps; the ring counts
// the agents that finished what they were sent; members show a status dot.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/groups.mjs

import { readFileSync } from 'node:fs'
import { fail, quickAdd, scenario, sleep, until } from './harness.mjs'

await scenario('groups', Number(process.env.ORCH_E2E_PORT ?? 7789), async ({ page, board, shot, step }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const bar = page.getByTestId('command-bar')
  const cards = page.locator('[data-testid="terminal-card"]')
  const group = page.getByTestId('group')
  const hub = page.getByTestId('orchestrator').first()
  const fitAll = async () => {
    await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
    await sleep(400)
  }

  await page.getByTestId('empty').waitFor()
  await bar.fill('spawn 2 shell')
  await bar.press('Enter')
  await until('two shells ready', async () => (await page.locator('[data-testid="terminal-card"][data-phase="ready"]').count()) === 2)
  await fitAll()

  // Ctrl+G inside a terminal is the program's; on the board it groups.
  await cards.nth(0).locator('.card-name').click()
  await cards.nth(1).locator('.card-name').click({ modifiers: ['Control'] })
  await cards.nth(1).locator('.card-body').click({ modifiers: ['Control'] })
  await page.keyboard.press('Control+g')
  await sleep(300)
  if (await group.count()) fail('Ctrl+G inside a terminal made a group')
  await cards.nth(0).locator('.card-name').click()
  await cards.nth(1).locator('.card-name').click({ modifiers: ['Control'] })
  await page.keyboard.press('Control+g')
  await group.waitFor()
  await until('two in the group', async () => (await group.getByTestId('group-count').innerText()).startsWith('2 kart'))
  step('Ctrl+G groups the selected cards (inside a terminal it does not)')

  // Colour and role.
  await group.getByTestId('group-style').click()
  await group.getByTestId('group-swatch-4fb3d9').click()
  await group.getByTestId('group-role-input').fill('frontend')
  await group.getByTestId('group-role-input').press('Enter')
  await group.getByTestId('group-role').waitFor()
  await sleep(300)
  const dot = await group.locator('.group-dot').evaluate((el) => getComputedStyle(el).backgroundColor)
  if (dot !== 'rgb(79, 179, 217)') fail(`the group dot is ${dot}`)
  const border = await group.evaluate((el) => getComputedStyle(el).borderTopColor)
  if (!border.includes('79, 179, 217') && !border.includes('0.309804, 0.701961, 0.85098')) fail(`the frame border is ${border}`)
  step(`the dot sets the colour (frame ${border}) and the role «frontend»`)

  // An orchestrator wired to the group lists it with the same colour and role.
  await quickAdd(page, 'orchestrator')
  await hub.waitFor()
  await fitAll()
  await hub.getByTestId('orch-link').click()
  await group.getByTestId('group-link').click()
  await hub.getByTestId('orch-link').click()
  const head = hub.locator('.orch-group-head')
  await head.waitFor()
  if (!(await head.innerText()).toLowerCase().includes('frontend')) fail(`the orchestrator's group head says «${await head.innerText()}»`)
  if ((await head.locator('.group-dot').evaluate((el) => getComputedStyle(el).backgroundColor)) !== 'rgb(79, 179, 217)') fail('the list does not take the colour')
  if ((await hub.getByTestId('orch-progress').innerText()) !== '0/2') fail(`the ring starts at ${await hub.getByTestId('orch-progress').innerText()}`)
  if ((await hub.locator('.member-dot.phase-ready').count()) !== 2) fail('members lack a ready dot')
  step('the orchestrator lists the group in its colour with its role; the ring says 0/2; members have a ready dot')

  // Send work: the ring fills once both went quiet after it.
  await hub.getByTestId('orch-input').fill('for i in 1 2 3; do echo is-$i; sleep 0.3; done')
  await hub.getByTestId('orch-input').press('Enter')
  await until('working', async () => (await hub.locator('.member-dot.phase-running').count()) === 2, 3000)
  await sleep(200)
  await shot('1-working.png')
  await until('both done', async () => (await hub.getByTestId('orch-progress').innerText()) === '2/2', 10000)
  if (!(await hub.getByTestId('orch-progress').getAttribute('class')).includes('is-full')) fail('a full ring is not marked')
  if ((await head.locator('.orch-group-count').innerText()) !== '2/2') fail('the group head does not count them done')
  await shot('2-done.png')
  step('after a command both work (running dots), then the ring and the group say 2/2')

  // The orchestrator keeps its own history.
  await hub.getByTestId('orch-input').click()
  await page.keyboard.press('ArrowUp')
  if (!(await hub.getByTestId('orch-input').inputValue()).startsWith('for i in 1 2 3')) fail('↑ in the orchestrator did not bring the last command')
  await page.keyboard.press('Escape')
  step('↑ in the orchestrator brings back its last command')

  // The thread says the orchestrator sent it, and that both finished.
  const thread = await page.evaluate(() => JSON.parse(localStorage.getItem('orch.thread.Pitwall') ?? '[]'))
  const sent = thread.find((e) => e.kind === 'command' && e.text.startsWith('for i in 1 2 3'))
  if (sent?.who !== 'Orkestrator') fail(`the thread credits «${sent?.who}» for the orchestrator's command`)
  const reports = thread.filter((e) => e.kind === 'report').map((e) => e.text)
  if (!reports.includes('shell 1 bitirdi') || !reports.includes('shell 2 bitirdi')) fail(`reports: ${JSON.stringify(reports)}`)
  step('the thread credits «Orkestrator» for its command and reports both shells finished')

  // Kept in the board file and after a reload.
  await sleep(1200)
  const saved = JSON.parse(readFileSync(board, 'utf8'))
  const frame = saved.nodes.find((n) => n.type === 'group')
  if (frame?.color !== '#4fb3d9' || frame?.orch?.role !== 'frontend') fail(`board.canvas group: ${JSON.stringify(frame)}`)
  await page.reload()
  await group.waitFor()
  if ((await group.getByTestId('group-role').innerText()) !== 'frontend') fail('the role is lost after reload')
  if ((await group.locator('.group-dot').evaluate((el) => getComputedStyle(el).backgroundColor)) !== 'rgb(79, 179, 217)') fail('the colour is lost after reload')
  step('board.canvas keeps color #4fb3d9 and orch.role; both come back after reload')
})
