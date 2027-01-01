// Browser check of names in the command bar (T-077, P-44): a card's name
// works without @ («shell-1: …», «shell 2 …»); a mistyped one is not sent
// anywhere, the bar asks «Bunu nəzərdə tuturdun: @…?» and offers to send it to
// that card, to fix the text, or, for a name written without @, to send it as
// written: to Main, which opens if there is none, never to the picked card
// (T-203); typing on closes the question.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/names.mjs

import { fail, hasLine, scenario, screenText, sleep, until } from './harness.mjs'

await scenario(
  'names',
  Number(process.env.ORCH_E2E_PORT ?? 7800),
  async ({ page, shot, step }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const bar = page.getByTestId('command-bar')
    const cards = page.getByTestId('terminal-card')
    const card = (name) => cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${name}$`) }) })
    const guess = page.getByTestId('guess')
    const toasts = page.getByTestId('toast')
    const say = async (text) => {
      await bar.fill(text)
      await bar.press('Enter')
    }
    // The terminal wraps a long line: read it as one.
    const flat = async (name) => (await screenText(card(name))).replace(/\n/g, '')
    const sent = (text) => until(`sent «${text}»`, async () => (await bar.inputValue()) === '')

    await say('spawn 2 shell')
    await until('two shells ready', async () => (await page.locator('[data-testid="terminal-card"][data-phase="ready"]').count()) === 2)

    await say('shell-1: echo adsiz-$((1+1))')
    await sent('shell-1: …')
    await until('shell 1 got it', async () => hasLine(await screenText(card('shell 1')), 'adsiz-2'))
    if ((await screenText(card('shell 2'))).includes('adsiz')) fail('«shell-1: …» reached shell 2 too')
    await say('shell 2 echo boslug-$((2+2))')
    await sent('shell 2 …')
    await until('shell 2 got it', async () => hasLine(await screenText(card('shell 2')), 'boslug-4'))
    if ((await screenText(card('shell 1'))).includes('boslug')) fail('«shell 2 …» reached shell 1 too')
    step('a name works without @: «shell-1: …» and «shell 2 …» reach only that card')

    await say('sheel-1: echo duz-$((3+4))')
    await guess.waitFor()
    if (!(await guess.innerText()).includes('Bunu nəzərdə tuturdun: @shell-1?')) fail(`the bar asks «${await guess.innerText()}»`)
    if ((await bar.inputValue()) !== 'sheel-1: echo duz-$((3+4))') fail('the mistyped command left the bar')
    await sleep(1500)
    for (const name of ['shell 1', 'shell 2']) if ((await screenText(card(name))).includes('duz-')) fail(`a mistyped name sent it to ${name}`)
    await sleep(200)
    await shot('1-guess.png')
    await guess.getByTestId('guess-send').click()
    await until('sent to the guess', async () => hasLine(await screenText(card('shell 1')), 'duz-7'))
    await until('bar cleared, question gone', async () => (await bar.inputValue()) === '' && (await guess.count()) === 0)
    step('«sheel-1: …» is sent nowhere; the bar asks «Bunu nəzərdə tuturdun: @shell-1?»; «Bəli, göndər» sends it to shell 1')

    await say('@shel-2 echo fix-$((5+5))')
    await guess.waitFor()
    if (await guess.getByTestId('guess-plain').count()) fail('an @name offers «olduğu kimi»')
    await guess.getByTestId('guess-fix').click()
    await until('fixed', async () => (await bar.inputValue()) === '@shell-2 echo fix-$((5+5))')
    if (await guess.count()) fail('the question stayed after «Düzəlt»')
    await bar.press('Enter')
    await until('the fixed one ran', async () => hasLine(await screenText(card('shell 2')), 'fix-10'))
    step('«@shel-2 …»: «Düzəlt» writes @shell-2 into the bar, Enter sends it')

    await card('shell 2').locator('.card-name').click()
    await say('shel-1, echo kimi')
    await guess.waitFor()
    // The next command is typed at once, while the first is still being sent (S-78): it stays, and asks its own question.
    await guess.getByTestId('guess-plain').click()
    await say('sheel-2: echo yox')
    await until('Main opened', async () => (await card('Main').getByTestId('card-main').count()) === 1)
    await until('sent as written to Main', async () => (await flat('Main')).includes('Tapşırıq: shel-1, echo kimi'), 30_000)
    for (const name of ['shell 1', 'shell 2']) if ((await flat(name)).includes('echo kimi')) fail(`«olduğu kimi» went to ${name}`)
    step('a name without @ may be meant as plain text: «Olduğu kimi göndər» sends it as written to Main, opened for it; neither the picked shell 2 nor shell 1 gets it')

    await until('the next command asks its own question', async () => (await guess.count()) === 1 && (await guess.innerText()).includes('@shell-2'), 8000)
    await sleep(800)
    if ((await bar.inputValue()) !== 'sheel-2: echo yox' || (await guess.count()) !== 1) fail(`the next command was wiped: bar «${await bar.inputValue()}», ${await guess.count()} question`)
    step('a command typed while the last one is still being sent stays in the bar and asks its own question')
    await bar.press('End')
    await bar.type(' x')
    await until('closed by typing', async () => (await guess.count()) === 0)
    if ((await toasts.allInnerTexts()).some((t) => t.includes('adlı kart yoxdur'))) fail('the question came as a toast too')
    step('typing on closes the question; it never comes as a toast as well')

    // S-59 (T-134): the keys. One likely card: Tab writes it in, Ctrl+Enter sends.
    await bar.fill('')
    await say('sheel-1: echo acar-$((1+2))')
    await guess.waitFor()
    if (!(await guess.getByTestId('guess-send').getAttribute('title'))?.includes('Ctrl+Enter')) fail('«Bəli, göndər» does not name its key')
    await bar.press('Control+Enter')
    await until('Ctrl+Enter sent it to the guess', async () => hasLine(await screenText(card('shell 1')), 'acar-3'))
    await until('question gone', async () => (await guess.count()) === 0 && (await bar.inputValue()) === '')
    await say('@shel-2 echo tab-$((2+2))')
    await guess.waitFor()
    await bar.press('Tab')
    await until('Tab wrote it in', async () => (await bar.inputValue()) === '@shell-2 echo tab-$((2+2))' && (await guess.count()) === 0)
    if (!(await bar.evaluate((el) => el === document.activeElement))) fail('Tab took the cursor out of the bar')
    await bar.fill('')
    step('one likely card: Ctrl+Enter sends to it, Tab writes it into the bar (the bar keeps the cursor)')

    // Names equally close: each is offered, none is picked for you.
    await say('spawn 1 shell')
    // By name: Main is on the board too by now.
    await until('shell 3 ready', async () => (await card('shell 3').count()) === 1 && (await card('shell 3').getAttribute('data-phase')) === 'ready')
    await say('shel-4: echo hansi-$((3+3))')
    await guess.waitFor()
    const picks = guess.getByTestId('guess-pick')
    if ((await picks.count()) !== 3) fail(`«shel-4» offers ${await picks.count()} cards: «${await guess.innerText()}»`)
    if (!(await guess.innerText()).includes('@shell-1, @shell-2 və ya @shell-3')) fail(`the question reads «${await guess.innerText()}»`)
    await bar.press('Control+Enter')
    await sleep(1200)
    if (await guess.count() === 0) fail('Ctrl+Enter picked one of three equally likely cards')
    for (const name of ['shell 1', 'shell 2', 'shell 3']) if ((await screenText(card(name))).includes('hansi-')) fail(`Ctrl+Enter sent it to ${name}`)
    await shot('2-three-guesses.png')
    await picks.filter({ hasText: '@shell-3' }).click()
    await until('sent to shell 3', async () => hasLine(await screenText(card('shell 3')), 'hansi-6'))
    for (const name of ['shell 1', 'shell 2']) if ((await screenText(card(name))).includes('hansi-')) fail(`the pick reached ${name} too`)
    await until('question gone', async () => (await guess.count()) === 0 && (await bar.inputValue()) === '')
    step('«shel-4: …» with shell 1–3: all three are offered, Ctrl+Enter picks none, a click sends to that card only')

    // S-125 (T-137): «Düzəlt» with several names writes what they share and lets the person pick.
    const mentions = page.locator('.mentions [role="option"]')
    await say('shel-4: echo duzelt-$((4+4))')
    await guess.waitFor()
    if (!(await guess.getByTestId('guess-fix').getAttribute('title'))?.startsWith('@shell- ')) fail(`«Düzəlt» would write «${await guess.getByTestId('guess-fix').getAttribute('title')}»`)
    await bar.press('Tab')
    await until('the shared start written in', async () => (await bar.inputValue()) === '@shell- echo duzelt-$((4+4))' && (await guess.count()) === 0)
    const caret = await bar.evaluate((el) => el.selectionStart)
    if (caret !== 7) fail(`the cursor is at ${caret}, not after «@shell-»`)
    await until('the names to pick from', async () => (await mentions.count()) === 3)
    const offered = await mentions.allInnerTexts()
    if (offered.join(' ') !== '@shell-1 @shell-2 @shell-3') fail(`the list offers ${offered.join(', ')}`)
    await sleep(200)
    await shot('3-pick-a-name.png')
    await bar.press('ArrowDown')
    await bar.press('Enter')
    await until('shell-2 picked, the rest kept', async () => (await bar.inputValue()) === '@shell-2 echo duzelt-$((4+4))' && (await mentions.count()) === 0)
    await bar.press('Enter')
    await until('sent to shell 2', async () => hasLine(await screenText(card('shell 2')), 'duzelt-8'))
    for (const name of ['shell 1', 'shell 3']) if ((await screenText(card(name))).includes('duzelt-')) fail(`it reached ${name} too`)
    step('several names: Tab writes «@shell- …» with the cursor after it and lists the three; ↓ Enter picks @shell-2 and keeps the rest; Enter sends to shell 2 only')

    // shell 3 becomes «shell 1b»: «shell-1» is then the start of another name.
    await bar.evaluate((el) => el.blur())
    await page.locator('.react-flow__pane').click({ position: { x: 1300, y: 120 } })
    await card('shell 3').locator('.card-name').click()
    await page.keyboard.press('F2')
    // While it is being written the name is a field, not .card-name.
    const field = page.locator('.card-name-input')
    await field.waitFor()
    await field.fill('shell 1b')
    await field.press('Enter')
    await until('renamed', async () => (await card('shell 1b').count()) === 1)
    await bar.click()
    await bar.fill('@shell')
    await until('an unfinished name lists both', async () => (await mentions.allInnerTexts()).join(' ').includes('@shell-1b'))
    await bar.fill('@shell-1 echo tam-$((5+6))')
    await bar.evaluate((el) => el.setSelectionRange(4, 4))
    await sleep(300)
    if (await mentions.count()) fail(`a whole name followed by a command opens the list: ${(await mentions.allInnerTexts()).join(', ')}`)
    await bar.press('Enter')
    await until('sent to shell 1', async () => hasLine(await screenText(card('shell 1')), 'tam-11'))
    if ((await screenText(card('shell 1b'))).includes('tam-')) fail('Enter completed the name to shell-1b')
    step('with shell-1 and shell-1b: a whole name followed by a command opens no list even with the cursor in it, and Enter sends to shell 1')
  },
  { fakeAgents: ['claude'] },
)
