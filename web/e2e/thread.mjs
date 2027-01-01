// Browser check of the Thread chat panel (T-140, T-201): the person's commands
// on the right, an agent's commands and the reports on the left under their
// avatars, Main in a ring with a status dot, the same report five times in a
// row as one line «×5», hour dividers, collapsible report groups, filters,
// empty state, and both dark & light themes. Then Main's `reply` (T-210): its
// words as a bubble, its suggestions as buttons that go to it as plain text,
// and the «Söhbət» filter. The text that opens Main is there once, as written
// (T-212).
//
//   npm --prefix web run build && node web/e2e/thread.mjs

import { fail, scenario, screenText, sleep, until } from './harness.mjs'

await scenario('thread', Number(process.env.ORCH_E2E_PORT ?? 7789), async ({ page, shot, step, mcp }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByTestId('empty').waitFor()

  // Read the active project name from Thread, then seed `orch.thread.<project>`.
  await page.getByTestId('history-button').click()
  await page.getByTestId('thread').waitFor()
  const project = (await page.locator('.thread-project').innerText()).trim() || 'Orch'
  const now = Date.now()
  const twoHoursAgo = now - 2 * 60 * 60 * 1000
  await page.evaluate(
    ({ key, t1, t2 }) => {
      const entries = [
        { id: 1, at: t1, kind: 'command', who: 'Sən', text: 'spawn 2 claude' },
        { id: 2, at: t1 + 5000, kind: 'report', who: 'claude 1', text: 'claude 1 bitirdi', tone: 'done' },
        { id: 3, at: t1 + 9000, kind: 'report', who: 'claude 2', text: 'claude 2 səni gözləyir', tone: 'waiting' },
        { id: 4, at: t1 + 14000, kind: 'report', who: 'shell 1', text: 'shell 1 dayandı (kod 1)', tone: 'exited' },
        { id: 5, at: t2, kind: 'command', who: 'Sən', text: '@claude-1 testləri yoxla' },
        { id: 6, at: t2 + 4000, kind: 'report', who: 'claude 1', text: 'claude 1 bitirdi', tone: 'done' },
        { id: 7, at: t2 + 5000, kind: 'command', who: 'Main', text: 'spawn: Frontend (Claude Code)' },
        // Saved before reports were joined as they came: still one line.
        ...[8, 9, 10, 11, 12].map((id) => ({ id, at: t2 + id * 1000, kind: 'report', who: 'Main', text: 'Main bitirdi', tone: 'done' })),
      ]
      window.localStorage.setItem(key, JSON.stringify(entries))
    },
    { key: `orch.thread.${project}`, t1: twoHoursAgo, t2: now },
  )
  await page.reload()
  await page.getByTestId('empty').waitFor()

  await page.getByTestId('history-button').click()
  const thread = page.getByTestId('thread')
  await thread.waitFor()
  await sleep(250)

  // Hour dividers, hero/kitty, header slot, and chat alignment: commands on the right, reports on the left.
  const dividers = await thread.getByTestId('thread-divider').count()
  if (dividers < 2) fail(`expected at least 2 hour dividers, got ${dividers}`)
  if ((await thread.getByTestId('thread-hero').count()) !== 1) fail('missing thread hero')
  if ((await thread.getByTestId('thread-kitty').count()) !== 1) fail('missing thread kitty')
  if ((await thread.getByTestId('thread-header-slot').count()) !== 1) fail('missing thread header slot')
  if ((await thread.getByTestId('thread-hero-avatar').locator('[data-testid=thread-kitty]').count()) !== 1) fail('Main is not in its ring')
  if ((await thread.getByTestId('thread-status-dot').count()) !== 1) fail('no status dot by Main')

  const threadBox = await thread.boundingBox()
  const cmdBox = await thread.getByTestId('thread-command').first().boundingBox()
  const repBox = await thread.getByTestId('thread-report').first().boundingBox()
  if (!threadBox || !cmdBox || !repBox) fail('missing bounding boxes inside thread')
  const mid = threadBox.x + threadBox.width / 2
  if (cmdBox.x + cmdBox.width / 2 <= mid) fail(`command bubble is not on the right: cmd=${JSON.stringify(cmdBox)}, thread=${JSON.stringify(threadBox)}`)
  if (repBox.x + repBox.width / 2 >= mid) fail(`report is not on the left: rep=${JSON.stringify(repBox)}, thread=${JSON.stringify(threadBox)}`)
  const agentCmd = thread.locator('.thread-command.is-agent')
  if ((await agentCmd.count()) !== 1) fail('the agent\'s command is not marked as the agent\'s')
  const agentBox = await agentCmd.locator('.thread-bubble').boundingBox()
  if (agentBox.x + agentBox.width / 2 >= mid) fail(`an agent's command is not on the left: ${JSON.stringify(agentBox)}`)
  step('your commands on the right; an agent\'s command and the reports on the left, with hour dividers; Main in its ring with a status dot')

  // Five «Main bitirdi» in a row: one line, ×5, the name said once.
  const counts = thread.getByTestId('thread-count')
  if ((await counts.count()) !== 1 || (await counts.innerText()).trim() !== '×5') fail(`the run of five is not one line ×5: ${await counts.allInnerTexts()}`)
  const run = thread.getByTestId('thread-report').filter({ has: page.getByTestId('thread-count') })
  if ((await run.locator('.thread-text').innerText()).trim() !== 'Bitirdi') fail(`the report says the name again: ${await run.locator('.thread-text').innerText()}`)
  step('the same report five times in a row is one line «×5», its text without the name again')

  // Tone classes & agent badges.
  for (const tone of ['done', 'waiting', 'exited']) {
    if ((await thread.locator(`.thread-report.tone-${tone}`).count()) === 0) fail(`missing tone-${tone} report`)
  }
  if ((await thread.locator('.thread-avatar').first().innerText()).trim().length === 0) fail('missing agent badge text')

  // Dark theme screenshot before toggling groups/filters.
  await shot('1-thread-dark.png')

  // Collapsible report group («3 hesabat»).
  const firstToggle = thread.getByTestId('thread-group-toggle').first()
  if ((await thread.getByTestId('thread-report').count()) !== 5) fail('expected 5 reports initially')
  await firstToggle.click()
  if ((await firstToggle.getAttribute('aria-expanded')) !== 'false') fail('group did not collapse')
  if ((await thread.getByTestId('thread-report').count()) !== 2) fail('collapsed group still shows its reports')
  await firstToggle.click()
  if ((await firstToggle.getAttribute('aria-expanded')) !== 'true') fail('group did not expand')
  if ((await thread.getByTestId('thread-report').count()) !== 5) fail('expanded group did not restore reports')
  step('report group collapses and expands')

  // Filters: Commands, Reports, All.
  await thread.getByTestId('thread-filter-command').click()
  if ((await thread.getByTestId('thread-command').count()) !== 3) fail('commands filter count mismatch')
  if ((await thread.getByTestId('thread-report').count()) !== 0) fail('commands filter shows reports')
  await thread.getByTestId('thread-filter-report').click()
  if ((await thread.getByTestId('thread-command').count()) !== 0) fail('reports filter shows commands')
  if ((await thread.getByTestId('thread-report').count()) !== 5) fail('reports filter count mismatch')
  await thread.getByTestId('thread-filter-all').click()
  if ((await thread.getByTestId('thread-command').count()) !== 3 || (await thread.getByTestId('thread-report').count()) !== 5) {
    fail('all filter did not restore commands and reports')
  }
  step('filters (All, Commands, Reports) work')

  // Light theme screenshot (clicking theme-toggle outside closes the panel, so reopen it).
  await page.getByTestId('theme-toggle').click()
  await until('light theme', async () => (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light')
  await page.getByTestId('history-button').click()
  await thread.waitFor()
  await sleep(300)
  await shot('2-thread-light.png')
  step('light theme screenshot captured')

  // Clear takes two clicks and reveals the empty state.
  await thread.getByTestId('thread-clear').click()
  if ((await thread.getByTestId('thread-command').count()) !== 3) fail('one click cleared the thread')
  await thread.getByTestId('thread-clear').click()
  await thread.getByTestId('thread-empty').waitFor()
  step('empty state shown after two-click clear')

  // Main says something with its `reply` tool (T-210).
  const bar = page.getByTestId('command-bar')
  await page.keyboard.press('Escape')
  await bar.fill('testləri yoxla')
  await bar.press('Enter')
  const cards = page.getByTestId('terminal-card')
  const main = cards.filter({ has: page.getByTestId('card-main') })
  await until('Main', async () => (await main.count()) === 1)
  const flat = async () => (await screenText(main)).replace(/\n/g, '')
  await until('the brief', async () => (await flat()).includes('Tapşırıq: testləri yoxla'), 30_000)
  // T-212: the text that opened Main is in the Thread once, as you wrote it.
  if (!(await thread.isVisible())) await page.getByTestId('history-button').click()
  await thread.waitFor()
  const firstWords = await thread.locator('.thread-command.is-mine .thread-text').allInnerTexts()
  if (firstWords.length !== 1 || firstWords[0] !== 'testləri yoxla') fail(`the text that opened Main is in the Thread as ${JSON.stringify(firstWords)}`)
  step('the text that opened Main is in the Thread once, as written')
  const me = { session: (await main.getAttribute('data-session')) ?? '' }
  if (!(await mcp('board_status', {}, me)).includes('with reply')) fail('board_status does not tell Main to use reply')
  await mcp('reply', { text: ' ' }, { ...me, refused: true })
  await mcp('reply', { text: 'beş', suggestions: ['1', '2', '3', '4', '5'] }, { ...me, refused: true })
  const words = 'Testlər keçir: 42 test.\n<b>Növbəti</b> addımı seç.'
  const said = await mcp('reply', { text: words, suggestions: ['echo teklif-getdi', 'kill hamı', 'spawn 2 claude'] }, me)
  if (!said.includes('The person sees it in the Thread')) fail(`reply answered: ${said}`)

  const opened = async () => {
    if (!(await thread.isVisible())) await page.getByTestId('history-button').click()
    await thread.waitFor()
  }
  await opened()
  const reply = thread.getByTestId('thread-reply')
  if ((await reply.count()) !== 1) fail(`expected one reply, got ${await reply.count()}`)
  if ((await reply.locator('.thread-who').innerText()).trim() !== 'Main') fail('the reply is not under Main’s name')
  if ((await reply.locator('.thread-text').innerText()) !== words) fail(`the reply is not shown as plain text: ${await reply.locator('.thread-text').innerText()}`)
  const replyBox = await reply.boundingBox()
  const panel = await thread.boundingBox()
  if (Math.abs(replyBox.x - panel.x) > 40) fail(`the reply is not on the left: ${JSON.stringify(replyBox)}`)
  const chips = reply.getByTestId('thread-suggestion')
  if ((await chips.count()) !== 3) fail(`expected 3 suggestions, got ${await chips.count()}`)
  await sleep(300)
  await shot('3-reply-light.png')
  step('Main’s reply is a bubble on the left, as plain text, with its suggestions; an empty one and five suggestions are refused')

  await chips.nth(0).click()
  await until('the suggestion at Main', async () => (await flat()).includes('echo teklif-getdi'))
  await opened()
  await until('it is yours in the Thread', async () => (await thread.locator('.thread-command.is-mine', { hasText: 'echo teklif-getdi' }).count()) === 1)
  // Words that are board commands in the bar are only words here.
  for (const [i, text] of [[1, 'kill hamı'], [2, 'spawn 2 claude']]) {
    await opened()
    await chips.nth(i).click()
    await until(`«${text}» at Main`, async () => (await flat()).includes(text))
  }
  await sleep(1500)
  if ((await cards.count()) !== 1) fail(`a suggestion ran as a board command: ${await cards.count()} cards`)
  const alive = await page.evaluate(async (id) => (await (await fetch('/api/sessions')).json()).find((s) => s.id === id)?.status, me.session)
  if (!alive || alive === 'exited') fail(`«kill hamı» from a suggestion ended Main (${alive})`)
  step('a picked suggestion goes to Main as your words; «kill hamı» and «spawn 2 claude» are typed to it, not run by the board')

  // «Söhbət»: your words and the replies, without the agents' commands and reports.
  await mcp('open_web', { url: 'http://example.invalid' }, me)
  await opened()
  await thread.getByTestId('thread-filter-all').click()
  if ((await thread.locator('.thread-command.is-agent').count()) === 0) fail('Main’s own command is not in the Thread')
  await thread.getByTestId('thread-filter-talk').click()
  if ((await reply.count()) !== 1) fail('the talk lacks the reply')
  if ((await thread.locator('.thread-command.is-mine').count()) < 4) fail('the talk lacks your words')
  if ((await thread.locator('.thread-command.is-agent').count()) || (await thread.getByTestId('thread-report').count())) fail('the talk shows agents’ commands or reports')
  const head = await thread.locator('.thread-head').evaluate((el) => el.scrollWidth - el.clientWidth)
  if (head > 0) fail(`the filters spill out of the head by ${head} px`)
  await shot('4-talk.png')
  step('«Söhbət» shows your words and the replies only')
}, { tasks: true, fakeAgents: ['claude'] })
