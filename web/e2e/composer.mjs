// Browser check of the set composer (T-038): «Spawn 4» opens four slots,
// «Qrup» (nothing selected) six; each slot takes an agent or stays empty;
// ready sets fill the slots; the person's own sets are saved, kept after a
// reload and deleted; «İşə sal» starts exactly the chosen agents (each with
// its own CLI); a group set comes framed in one group with an orchestrator
// wired to it; Esc and a click outside close it; the last set is remembered;
// with cards selected «Qrup» still groups them.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/composer.mjs

import { fail, scenario, sleep, until } from './harness.mjs'

const start = {
  nodes: [],
  edges: [],
  orch: { version: 1, project: 'Orch', active: 'w1', paused: [], tabs: [{ id: 'w1', name: 'Workspace 1', viewport: { x: 0, y: 0, zoom: 1 } }] },
}

await scenario(
  'composer',
  Number(process.env.ORCH_E2E_PORT ?? 7766),
  async ({ page, shot, step, consoleErrors }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const composer = page.getByTestId('composer')
    const slots = page.getByTestId('composer-slot')
    const cards = page.locator('.react-flow__node-terminal')
    const agents = () => cards.evaluateAll((els) => els.map((el) => el.querySelector('.card-name')?.textContent ?? ''))
    const slotAgents = () => slots.evaluateAll((els) => els.map((el) => el.dataset.agent))
    const fit = () => page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()

    await page.getByTestId('pill-spawn').click()
    await composer.waitFor()
    if ((await slots.count()) !== 4) fail(`spawn has ${await slots.count()} slots`)
    if ((await slotAgents()).join() !== 'shell,shell,shell,shell') fail(`default: ${await slotAgents()}`)
    // Slot 2 → claude, slot 3 → codex, slot 4 empty.
    await slots.nth(1).getByTestId('slot-claude').click()
    await slots.nth(2).getByTestId('slot-codex').click()
    await slots.nth(3).getByTestId('slot-none').click()
    if ((await slotAgents()).join() !== 'shell,claude,codex,') fail(`picked: ${await slotAgents()}`)
    if ((await page.getByTestId('composer-summary').innerText()) !== '1 shell + 1 claude + 1 codex') fail(await page.getByTestId('composer-summary').innerText())
    if (!(await page.getByTestId('composer-launch').innerText()).includes('3')) fail('the button does not count the slots')
    await shot('1-spawn.png')
    step('«Spawn 4» opens four slots (all the last agent); a slot takes an agent or stays empty; the summary and the button count them')

    // Ready sets, own sets.
    await page.getByTestId('composer-preset').filter({ hasText: 'Claude + Codex' }).click()
    if ((await slotAgents()).join() !== 'claude,codex,claude,codex') fail(`preset: ${await slotAgents()}`)
    await slots.nth(3).getByTestId('slot-agy').click()
    await page.getByTestId('composer-save').click()
    await page.getByTestId('composer-name').fill('Mənim dəstəm')
    await page.getByTestId('composer-name').press('Enter')
    const mine = page.getByTestId('composer-preset').filter({ hasText: 'Mənim dəstəm' })
    await mine.waitFor()
    await page.getByTestId('composer-preset').filter({ hasText: 'Hər agentdən' }).click()
    if ((await slotAgents()).join() !== 'claude,codex,agy,shell') fail(`each: ${await slotAgents()}`)
    await mine.click()
    if ((await slotAgents()).join() !== 'claude,codex,claude,agy') fail(`mine: ${await slotAgents()}`)
    step('ready sets fill the slots; «Yadda saxla» keeps the person\'s own set under a name, and picking it fills them back')

    // Esc closes; a click outside closes; the set is remembered.
    await page.keyboard.press('Escape')
    await until('closed', async () => (await composer.count()) === 0)
    await page.getByTestId('pill-spawn').click()
    await composer.waitFor()
    if ((await slotAgents()).join() !== 'claude,codex,claude,agy') fail(`not remembered: ${await slotAgents()}`)
    await page.mouse.click(700, 300)
    await until('closed by a click outside', async () => (await composer.count()) === 0)
    step('Esc and a click outside close it; it opens with the last set')

    // Launch: exactly these agents, each with its own CLI.
    await page.getByTestId('pill-spawn').click()
    await slots.nth(2).getByTestId('slot-shell').click()
    await page.getByTestId('composer-launch').click()
    await until('closed on launch', async () => (await composer.count()) === 0)
    await until('four cards', async () => (await cards.count()) === 4, 30000)
    const names = await agents()
    if (names.join() !== 'claude 1,codex 1,shell 1,agy 1') fail(`started: ${names}`)
    await until('fake CLIs', async () => {
      const text = await cards.evaluateAll((els) => els.map((el) => el.querySelector('.xterm-rows')?.textContent ?? ''))
      return text[0].includes('fake claude') && text[1].includes('fake codex') && text[3].includes('fake agy')
    }, 20000)
    step('«İşə sal · 4» starts claude, codex, shell, agy, each with its own CLI, and closes')

    // A group set: six slots, three chosen, one group, an orchestrator wired to it.
    await page.getByTestId('pill-group').click()
    await composer.waitFor()
    if ((await composer.getAttribute('data-mode')) !== 'group' || (await slots.count()) !== 6) fail('«Qrup» does not open six slots')
    await page.getByTestId('composer-preset').filter({ hasText: 'Claude + Codex' }).click()
    for (const i of [3, 4, 5]) await slots.nth(i).getByTestId('slot-none').click()
    if (!(await page.getByTestId('composer-hub').isChecked())) fail('«Orkestratorla» is not on by default')
    await page.keyboard.press('Enter')
    await until('seven cards', async () => (await cards.count()) === 7, 30000)
    const group = page.getByTestId('group')
    await group.waitFor()
    await until('three in the group', async () => (await group.getByTestId('group-count').innerText()).includes('3'))
    await until('a hub', async () => (await page.locator('.react-flow__node-orchestrator').count()) === 1)
    await until('wired', async () => (await page.locator('.react-flow__edge-wire').count()) === 1)
    await fit()
    await sleep(400)
    await shot('2-group.png')
    step('«Qrup» with nothing selected opens six slots; Enter starts claude, codex, claude in one group with an orchestrator wired to it')

    // Saved sets survive a reload and can be deleted; with cards selected «Qrup» groups them.
    await page.reload()
    await page.getByTestId('pill-spawn').click()
    await mine.waitFor()
    await mine.locator('..').getByTestId('composer-preset-delete').click()
    await until('deleted', async () => (await mine.count()) === 0)
    await page.keyboard.press('Escape')
    await cards.filter({ hasText: 'shell 1' }).locator('.card-name').click()
    await page.getByTestId('pill-group').click()
    await until('two groups', async () => (await page.getByTestId('group').count()) === 2)
    if ((await composer.count()) !== 0) fail('«Qrup» opened the composer with a card selected')
    step('the saved set is back after a reload and × deletes it; with a card selected «Qrup» groups it, no composer')

    if (consoleErrors.length) fail(`console errors: ${consoleErrors.join(' | ')}`)
  },
  { boardText: JSON.stringify(start), fakeAgents: ['claude', 'codex', 'agy'] },
)
