// Browser check of the chat face and the speech bubbles (T-214, D-026): an
// agent's card opens with its chat (avatar, name, state, last messages), a
// shell's with its terminal; `say` is a bubble over the card that fades after
// about 6 s; a `send_message` travels along the wires to the receiver and is in
// its chat; the chat/terminal choice is in the board file and outlives a
// reload, the terminal's text too; «Cavab ver» opens the terminal with the
// cursor in it; the Thread's «Danışıq» filter shows the agents among
// themselves, one card's steps as one line.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/chat.mjs

import { readFileSync } from 'node:fs'
import { fail, hasLine, quickAdd, scenario, screenText, sleep, until } from './harness.mjs'

await scenario(
  'chat',
  Number(process.env.ORCH_E2E_PORT ?? 14214),
  async ({ page, board, shot, step, mcp }) => {
    const bar = page.locator('input[data-testid="command-bar"]')
    const cards = page.getByTestId('terminal-card')
    const card = (name) => cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${name}$`) }) })
    const bubble = (name) => page.locator('.react-flow__node').filter({ has: card(name) }).getByTestId('speech-bubble')
    const lines = (name, kind) => card(name).locator(`[data-testid="chat-line"]${kind ? `[data-kind="${kind}"]` : ''} .chat-line-text`).allInnerTexts()
    const session = async (name) => ({ session: (await card(name).getAttribute('data-session')) ?? '' })
    const face = (name) => card(name).getAttribute('data-face')
    const command = async (text) => {
      await bar.fill(text)
      await bar.press('Enter')
      await until(`sent «${text}»`, async () => (await bar.inputValue()) === '')
    }
    const savedFace = (name) => JSON.parse(readFileSync(board, 'utf8')).nodes.find((n) => n.orch?.name === name)?.orch.face

    // Faces.
    await page.getByTestId('empty').waitFor()
    await quickAdd(page, 'shell')
    await until('a shell', async () => (await cards.count()) === 1)
    if ((await face('shell 1')) !== 'terminal' || (await card('shell 1').getByTestId('card-face').count())) fail('a shell has a chat')
    await command('lövhəni yoxla')
    await until('Main', async () => (await card('Main').count()) === 1)
    const main = await session('Main')
    await mcp('spawn_agent', { agent: 'codex', name: 'Backend', prompt: 'echo backend-hazir' }, main)
    await until('Backend', async () => (await card('Backend').count()) === 1)
    const backend = await session('Backend')
    for (const name of ['Main', 'Backend']) {
      if ((await face(name)) !== 'chat') fail(`${name} does not open with its chat`)
      if (!(await card(name).locator('.chat-avatar img').count())) fail(`${name} has no avatar`)
      if ((await card(name).getByTestId('chat-name').innerText()) !== name) fail(`${name}: the chat names «${await card(name).getByTestId('chat-name').innerText()}»`)
      if (!(await card(name).getByTestId('chat-state').innerText()).trim()) fail(`${name} says no state`)
    }
    if (!(await lines('Main', 'in')).includes('lövhəni yoxla')) fail(`Main's chat lacks the task: ${await lines('Main')}`)
    if (!(await lines('Backend', 'in')).includes('echo backend-hazir')) fail(`Backend's chat lacks its prompt: ${await lines('Backend')}`)
    await until('the prompt typed', async () => hasLine(await screenText(card('Backend')), 'backend-hazir'), 30_000)
    await until('its last terminal lines', async () => (await card('Backend').getByTestId('chat-tail').innerText().catch(() => '')).includes('backend-hazir'))
    step('agent cards open with the chat (avatar, name, state, what they were told); a silent one shows its last terminal lines; a shell stays a terminal')

    // say.
    const words = '<b>App.tsx</b> oxuyuram'
    const answer = await mcp('say', { text: words }, backend)
    if (!answer.includes('shown on the board')) fail(`say answered: ${answer}`)
    const shown = Date.now()
    await bubble('Backend').waitFor()
    if ((await bubble('Backend').innerText()) !== words) fail(`the bubble reads «${await bubble('Backend').innerText()}»`)
    const [over, head] = [await bubble('Backend').boundingBox(), await card('Backend').boundingBox()]
    if (over.y + over.height > head.y + 1) fail(`the bubble is not over the card: ${JSON.stringify({ over, head })}`)
    await sleep(300)
    await shot('1-say-dark.png')
    await until('the bubble gone', async () => (await bubble('Backend').count()) === 0, 9000)
    const lasted = Date.now() - shown
    if (lasted < 5000 || lasted > 8000) fail(`the bubble lasted ${lasted} ms`)
    if (!(await lines('Backend', 'say')).includes(words)) fail('the step is not in the chat')
    if (await card('Backend').getByTestId('chat-tail').count()) fail('an agent that spoke still shows its terminal lines')
    await mcp('say', { text: 'birinci' }, backend)
    await mcp('say', { text: 'testlər keçdi' }, backend)
    await until('the newer bubble', async () => (await bubble('Backend').allInnerTexts()).join() === 'testlər keçdi')
    step(`say is a plain-text bubble over the card, gone after ${(lasted / 1000).toFixed(1)} s, a newer one takes its place; it stays in the chat`)

    // send_message travels.
    await page.evaluate(() => {
      window.travelled = []
      new MutationObserver((changes) => {
        for (const change of changes)
          for (const node of change.addedNodes)
            if (node instanceof Element && node.matches('[data-testid="wire-bubble"]')) {
              const at = () => node.getBoundingClientRect().x
              const seen = { text: node.textContent, from: at() }
              window.travelled.push(seen)
              const follow = () => node.isConnected && ((seen.to = at()), requestAnimationFrame(follow))
              follow()
            }
      }).observe(document.body, { childList: true, subtree: true })
    })
    await mcp('send_message', { to: 'Main', text: 'API hazırdır' }, backend)
    await bubble('Main').waitFor()
    const legs = await page.evaluate(() => window.travelled)
    if (legs.length !== 2 || legs.some((l) => l.text !== 'API hazırdır')) fail(`along the wires: ${JSON.stringify(legs)}`)
    const [a, b] = [await card('Backend').boundingBox(), await card('Main').boundingBox()]
    const way = Math.sign(b.x - a.x)
    if (legs.some((l) => Math.sign(l.to - l.from) !== way)) fail(`it went the wrong way: ${JSON.stringify({ legs, way })}`)
    if (!(await bubble('Main').innerText()).includes('API hazırdır')) fail('the message does not end over Main')
    if (!(await lines('Main', 'in')).includes('API hazırdır')) fail('the message is not in Main’s chat')
    if (!(await lines('Backend', 'out')).includes('API hazırdır')) fail('the message is not in Backend’s chat')
    await mcp('reply', { text: 'Backend API-ni bitirdi' }, main)
    await until('the reply over Main', async () => (await bubble('Main').innerText().catch(() => '')) === 'Backend API-ni bitirdi')
    await shot('2-message-dark.png')
    step('send_message runs along both wires from the sender to the receiver, ends over it and is in both chats; reply is a bubble too')

    // The choice is kept, the terminal's text too.
    await card('Backend').getByTestId('card-face').click()
    await until('the terminal', async () => (await face('Backend')) === 'terminal')
    if (await card('Backend').getByTestId('chat-face').count()) fail('the chat still covers the terminal')
    if (!(await screenText(card('Backend'))).includes('backend-hazir')) fail('the terminal lost its text')
    await until('saved', () => savedFace('Backend') === 'terminal')
    await page.reload()
    await card('Backend').waitFor()
    if ((await face('Backend')) !== 'terminal' || (await face('Main')) !== 'chat') fail('the faces changed with the reload')
    await until('its text after the reload', async () => (await screenText(card('Backend'))).includes('backend-hazir'))
    await card('Backend').getByTestId('card-face').click()
    await until('the chat again', async () => (await face('Backend')) === 'chat')
    if (!(await lines('Backend', 'say')).includes('testlər keçdi')) fail('the chat was lost with the reload')
    await until('saved as chat', () => savedFace('Backend') === undefined)
    step('chat ↔ terminal is kept in the board file and after a reload, with the terminal’s text and the chat’s messages')

    // «Cavab ver».
    await command("@backend printf 'Do you want to proceed? (y/n) '; read a; echo cavab-$a")
    await until('waiting', async () => (await card('Backend').getAttribute('data-phase')) === 'waiting')
    const reply = card('Backend').getByTestId('chat-answer')
    await reply.waitFor()
    if (!(await card('Backend').getByTestId('chat-tail').innerText()).includes('Do you want to proceed?')) fail('the chat does not show what is asked')
    await sleep(300)
    await shot('3-waiting-dark.png')
    await reply.click()
    await until('the cursor in it', () => page.evaluate(() => document.activeElement?.closest('.react-flow__node')?.querySelector('.card-name')?.textContent?.trim() === 'Backend' && document.activeElement.classList.contains('xterm-helper-textarea')))
    if ((await face('Backend')) !== 'terminal') fail('«Cavab ver» did not open the terminal')
    await page.keyboard.type('y\n')
    await until('answered', async () => hasLine(await screenText(card('Backend')), 'cavab-y'))
    await card('Backend').getByTestId('card-face').click()
    step('waiting: the chat shows the question and «Cavab ver», which opens the terminal with the cursor in it')

    // The Thread.
    await page.getByRole('button', { name: 'Thread', exact: true }).click()
    const thread = page.getByTestId('thread')
    await thread.waitFor()
    await thread.getByTestId('thread-filter-chatter').click()
    const says = thread.getByTestId('thread-say')
    if ((await says.count()) !== 1 || (await says.locator('.thread-text').innerText()) !== 'testlər keçdi') fail(`the steps: ${await says.allInnerTexts()}`)
    if ((await thread.getByTestId('thread-say-count').innerText()) !== '3') fail('the line does not count its steps')
    if ((await thread.locator('.thread-command.is-agent').allInnerTexts()).filter((t) => t.includes('→ Main: API hazırdır')).length !== 1) fail('the message is not in «Danışıq»')
    if ((await thread.locator('.thread-command.is-mine, [data-testid="thread-reply"], [data-testid="thread-report"]').count()) || (await thread.getByText('spawn: Backend').count())) fail('«Danışıq» shows more than the agents’ talk')
    if ((await thread.locator('.thread-head').evaluate((el) => el.scrollWidth - el.clientWidth)) > 0) fail('the filters spill out of the head')
    await sleep(200)
    await shot('4-chatter-dark.png')
    await thread.getByTestId('thread-filter-talk').click()
    if (await says.count()) fail('«Söhbət» shows the steps')
    await page.getByRole('button', { name: 'Thread', exact: true }).click()
    step('«Danışıq» shows the agents’ messages and one card’s steps as one line; «Söhbət» is as it was')

    const said = async (who) => (await mcp('board_status', {}, who)).split('\n').find((l) => l.startsWith('At each step of your work call say')) ?? ''
    const [toWorker, toMain] = [await said(backend), await said(main)]
    if (!toWorker.includes('to your lead with send_message') || toWorker.includes('reply')) fail(`board_status tells a worker: «${toWorker}»`)
    if (!toMain.includes('to the person with reply') || toMain.includes('send_message')) fail(`board_status tells Main: «${toMain}»`)
    if (!(await screenText(card('Main'))).replace(/\n/g, '').includes('Hər addımda nə etdiyini say ilə')) fail('the brief does not remind of say')
    step('Main’s brief and board_status remind of say; results go to the person with reply from Main, to the lead with send_message from a worker')

    // 360 px, with long words, in the light theme.
    await mcp('send_message', { to: 'Backend', text: `uzun ${'sözsüzboşluqsuz'.repeat(12)} son` }, main)
    await card('Backend').locator('.card-name').click()
    const node = page.locator('.react-flow__node').filter({ has: card('Backend') })
    const grip = await node.locator('.react-flow__resize-control.bottom.right').boundingBox()
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x - 700, grip.y, { steps: 10 })
    await page.mouse.up()
    await sleep(400)
    const narrow = await card('Backend').evaluate((el) => {
      const box = el.querySelector('.chat-face').getBoundingClientRect()
      const list = el.querySelector('.chat-list')
      return {
        width: el.offsetWidth,
        spill: list.scrollWidth - list.clientWidth,
        out: [...el.querySelectorAll('.chat-face *')].filter((x) => { const r = x.getBoundingClientRect(); return !x.closest('.pixel-kitty') && (r.left < box.left - 1 || r.right > box.right + 1) }).length,
        head: el.querySelector('.card-head').scrollWidth - el.querySelector('.card-head').clientWidth,
      }
    })
    if (narrow.width !== 360 || narrow.spill > 0 || narrow.out || narrow.head > 0) fail(`at 360 px: ${JSON.stringify(narrow)}`)
    await shot('5-narrow-dark.png')
    await page.evaluate(() => localStorage.setItem('orch.theme', 'light'))
    await page.reload()
    await card('Backend').waitFor()
    await mcp('say', { text: 'açıq temada yoxlayıram' }, backend)
    await bubble('Backend').waitFor()
    if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== 'light') fail('not the light theme')
    await sleep(400)
    await shot('6-light.png')
    step('at 360 px nothing spills out of the chat; pictures in the dark and the light theme')
  },
  { tasks: true, fakeAgents: ['claude', 'codex'] },
)
