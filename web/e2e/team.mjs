// Browser check of the board tools (T-046): an agent in a terminal Pitwall
// started leads a team through `/mcp`. It reads the board, starts agents
// beside an orchestrator of its own (YOLO only while the person has it on),
// types their first work in, messages them along the wires (not past them),
// reads their screens, shows a web page, asks the person under the bell and
// gets the answer typed back; a worker that waits for an answer is reported
// to its lead; «Səliqəyə sal» puts the orchestrator in the middle, and one
// Ctrl+Z takes the whole tidy back.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/team.mjs

import { fail, quickAdd, scenario, screenText, showTerminal, sleep, until } from './harness.mjs'

await scenario(
  'team',
  Number(process.env.ORCH_E2E_PORT ?? 7760),
  async ({ page, shot, step, mcp, consoleErrors }) => {
    await page.setViewportSize({ width: 1600, height: 960 })
    const cards = page.getByTestId('terminal-card')
    const card = (name) => cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${name}$`) }) })
    const toasts = () => page.locator('.toasts').innerText().catch(() => '')

    // The lead: a (fake) Claude Code card.
    await quickAdd(page, 'claude')
    await until('lead ready', async () => (await cards.count()) === 1 && (await cards.first().getAttribute('data-session')) !== '')
    const lead = (await cards.first().getAttribute('data-session')) ?? ''
    const me = { session: lead }
    const status = await mcp('board_status', {}, me)
    if (!status.includes('You are «claude 1»') || !status.includes('codex')) fail(`board_status: ${status}`)
    if (!(await mcp('board_status', {})).includes('You are «claude 1»')) fail('without its session the caller was not found by its agent')
    step('board_status names the caller (by its session, and by its agent without one) and the agents it can start')

    // A worker, YOLO off: with its prompts; its first work typed in.
    let answer = await mcp('spawn_agent', { agent: 'codex', name: 'Backend', prompt: 'echo backend-hazir', yolo: true }, me)
    if (!answer.includes('Started «Backend»') || !answer.includes('YOLO is off')) fail(`spawn_agent: ${answer}`)
    await until('Backend card', async () => (await card('Backend').count()) === 1)
    await until('hub', async () => (await page.getByTestId('orchestrator').count()) === 1)
    await until('two wires', async () => (await page.locator('.react-flow__edge-wire').count()) === 2)
    await until('fake codex without yolo', async () => /fake codex args:\[\]/.test(await screenText(card('Backend'))))
    await until('prompt typed', async () => (await screenText(card('Backend'))).includes('backend-hazir'), 30_000)
    step('spawn_agent starts «Backend» beside a new orchestrator wired to both, without yolo while YOLO is off, and types its prompt in')

    // YOLO on at the board: the next one starts without prompts.
    await page.getByTestId('settings-open').click()
    await page.getByTestId('yolo-switch').click()
    await page.getByTestId('yolo-confirm').click()
    await page.getByTestId('yolo-chip').waitFor()
    await page.keyboard.press('Escape')
    answer = await mcp('spawn_agent', { agent: 'agy', name: 'Frontend' }, me)
    if (!answer.includes('no permission prompts')) fail(`spawn_agent with YOLO on: ${answer}`)
    await until('fake agy with yolo', async () => /fake agy args:\[--dangerously-skip-permissions\]/.test(await screenText(card('Frontend'))))
    step('with YOLO on, spawn_agent starts «Frontend» with its yolo flag')

    // Messages go along the wires, both ways; not to a card outside the team.
    await mcp('send_message', { to: 'Backend', text: 'salam-backend' }, me)
    await until('message arrived', async () => (await screenText(card('Backend'))).includes('[claude 1]: salam-backend'))
    const worker = { session: (await card('Backend').getAttribute('data-session')) ?? '' }
    await mcp('send_message', { to: 'claude 1', text: 'hesabat-hazir' }, worker)
    await until('report arrived', async () => (await screenText(card('claude 1'))).includes('[Backend]: hesabat-hazir'))

    // D-021 (T-186): while the person types in a terminal, a message for it waits, and the sender is told so.
    const typeInBackend = async (keys) => {
      // The shield covers a card that is not the active one; on the active card there is none.
      await showTerminal(card('Backend'))
      await card('Backend').locator('.card-shield').click({ timeout: 1000 }).catch(() => {})
      await card('Backend').locator('.xterm-helper-textarea').focus()
      await page.keyboard.type(keys)
    }
    await typeInBackend('echo insan-yazir')
    await until('the person’s half line shows', async () => (await screenText(card('Backend'))).includes('echo insan-yazir'))
    const queued = await mcp('send_message', { to: 'Backend', text: 'novbe-mesaji' }, me)
    if (!queued.includes('Queued for «Backend»')) fail(`the sender is not told the message waits: ${queued}`)
    await page.waitForTimeout(800)
    if ((await screenText(card('Backend'))).includes('novbe-mesaji')) fail('a message was typed into the person’s half-written line')
    await showTerminal(card('Backend'))
    await card('Backend').locator('.card-shield').click({ timeout: 1000 }).catch(() => {})
    await card('Backend').locator('.xterm-helper-textarea').focus()
    await page.keyboard.press('Enter')
    await until('the person’s line ran alone', async () => /\ninsan-yazir/.test(await screenText(card('Backend'))))
    await until('the message after they stopped', async () => (await screenText(card('Backend'))).includes('[claude 1]: novbe-mesaji'), 10_000)
    const text = await screenText(card('Backend'))
    if (text.includes('insan-yazir[claude 1]') || text.includes('echo insan-yazir[')) fail(`the message mixed with the person’s line: ${JSON.stringify(text)}`)
    step('a message sent while the person types waits («Queued for «Backend»»), then goes once they press Enter and stop')

    await quickAdd(page, 'shell')
    await until('a loose shell', async () => (await cards.count()) === 4)
    const off = await mcp('send_message', { to: 'shell 1', text: 'x' }, { ...me, refused: true })
    if (!off.includes('not wired to you')) fail(`a message past the wires: ${off}`)
    step('send_message reaches teammates both ways ([claude 1]: …, [Backend]: …) and is refused to a card outside the team')


    const screen = await mcp('read_terminal', { name: 'Backend' }, me)
    if (!screen.includes('backend-hazir')) fail(`read_terminal: ${screen}`)
    step('read_terminal gives the worker\'s screen as text')

    // A web page beside the lead.
    await mcp('open_web', { url: 'http://localhost:5173/', name: 'Dev server' }, me)
    await until('web tile', async () => (await page.getByTestId('web').count()) === 1)
    const ownPage = await mcp('open_web', { url: page.url() }, { ...me, refused: true })
    if (!ownPage.length) fail('open_web took the board itself')
    step('open_web shows a page in a tile on the board, but not the board itself')

    // A question for the person; the answer goes back to the lead.
    await mcp('ask_human', { question: 'Hansı rəng?', options: ['Mavi', 'Yaşıl'] }, me)
    await until('bell rings', async () => (await page.getByTestId('bell-count').innerText().catch(() => '')) === '1')
    await page.getByTestId('bell').click()
    await page.getByTestId('question').getByText('Hansı rəng?').waitFor()
    await shot('1-question.png')
    await page.getByTestId('question-option').filter({ hasText: 'Mavi' }).click()
    await until('answer typed', async () => (await screenText(card('claude 1'))).includes('[insan]: Mavi'))
    await until('bell quiet', async () => (await page.getByTestId('bell-count').count()) === 0)
    await page.keyboard.press('Escape')
    step('ask_human rings the bell; the picked answer is typed into the lead as [insan]: Mavi')

    // A worker waiting for an answer is reported to its lead once.
    await mcp('send_message', { to: 'Backend', text: 'x' }, me)
    await page.waitForTimeout(300)
    await showTerminal(card('Backend'))
    await card('Backend').locator('.card-shield').click({ timeout: 1000 }).catch(() => {})
    await card('Backend').locator('.xterm-helper-textarea').focus()
    await page.keyboard.type("printf 'Do you want to proceed?\\n'")
    await page.keyboard.press('Enter')
    await until('reported to the lead', async () => (await screenText(card('claude 1'))).includes('«Backend» səni gözləyir'), 15_000)
    step('a worker whose screen asks «Do you want to proceed?» is reported to its lead')

    // Stopping: a worker yes, oneself no.
    const self = await mcp('stop_agent', { name: 'claude 1' }, { ...me, refused: true })
    if (!self.includes('own card')) fail(`stop_agent on itself: ${self}`)
    await mcp('stop_agent', { name: 'Frontend' }, me)
    await until('Frontend gone', async () => (await card('Frontend').count()) === 0)
    step('stop_agent ends a worker and takes its card away; an agent cannot stop itself')

    // «Səliqəyə sal»: the orchestrator between its team.
    // Where each card sits on the board (flow coordinates, not the screen: the
    // camera moves to show them all).
    const places = () =>
      page.evaluate(() =>
        Object.fromEntries(
          [...document.querySelectorAll('.react-flow__node')]
            .filter((n) => !n.closest('.react-flow__node .react-flow__node'))
            .map((n) => [n.dataset.id, n.style.transform]),
        ),
      )
    await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
    await sleep(400)
    const before = await places()
    // A drag just before: the tidy right after it is still a step of its own
    // (moves within UNDO_BURST_MS otherwise join the step before).
    const grip = await card('Backend').locator('.card-head').boundingBox()
    await page.mouse.move(grip.x + grip.width * 0.45, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + grip.width * 0.45 + 120, grip.y + grip.height / 2 + 80, { steps: 8 })
    await page.mouse.up()
    const dragged = await places()
    const tidyAt = Date.now()
    await page.getByTestId('tidy').click()
    if (Date.now() - tidyAt > 500) console.log(`  (the tidy came ${Date.now() - tidyAt} ms after the drag: not inside UNDO_BURST_MS)`)
    const backend = await card('Backend').evaluate((el) => el.closest('.react-flow__node').dataset.id)
    if (dragged[backend] === before[backend]) fail(`the drag did not move Backend (header at ${Math.round(grip.x)}, ${Math.round(grip.y)})`)
    await sleep(800)
    const tidied = await places()
    const hub = await page.getByTestId('orchestrator').boundingBox()
    const a = await card('claude 1').boundingBox()
    const b = await card('Backend').boundingBox()
    const [l, r] = a.x < b.x ? [a, b] : [b, a]
    if (!(l.x + l.width <= hub.x + 2 && hub.x + hub.width <= r.x + 2)) fail(`the orchestrator is not between its team: ${JSON.stringify({ l, hub, r })}`)
    if (Math.abs(l.y + l.height / 2 - (hub.y + hub.height / 2)) > 40) fail('the team is not centred on its orchestrator')
    await shot('2-team.png')
    step('«Səliqəyə sal» puts the orchestrator in the middle, its team on either side')

    // S-10 (T-126): the whole tidy is one step back, and one step forward.
    const moved = Object.keys(tidied).filter((id) => tidied[id] !== before[id])
    if (moved.length < 2) fail(`«Səliqəyə sal» moved too little to check undo: ${moved.length} cards`)
    const same = (a, b) => Object.keys(b).every((id) => a[id] === b[id])
    await page.keyboard.press('Control+z')
    await until('one Ctrl+Z puts every card back where it was', async () => same(await places(), dragged), 3000).catch(async () => {
      fail(`after one Ctrl+Z: ${JSON.stringify(await places())}, before the tidy: ${JSON.stringify(dragged)}`)
    })
    await shot('3-tidy-undone.png')
    await page.keyboard.press('Control+z')
    await until('the next Ctrl+Z takes back the drag', async () => same(await places(), before), 3000)
    await page.keyboard.press('Control+Shift+z')
    await page.keyboard.press('Control+Shift+z')
    await until('Ctrl+Shift+Z twice: dragged, then tidied again', async () => same(await places(), tidied), 3000)
    step(`one Ctrl+Z undoes «Səliqəyə sal» (${moved.length} cards back), even right after a drag; the next one the drag; Ctrl+Shift+Z redoes both`)

    const real = consoleErrors.filter((e) => !/localhost:5173|ERR_CONNECTION_REFUSED/.test(e))
    if (real.length) fail(`console errors: ${real.join(' | ')}`)
    void toasts
  },
  { tasks: true, fakeAgents: ['claude', 'codex', 'agy'] },
)
