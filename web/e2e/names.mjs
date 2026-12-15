// Browser check of names in the command bar (T-077, P-44): a card's name
// works without @ («shell-1: …», «shell 2 …»); a mistyped one is not sent
// anywhere, the bar asks «Bunu nəzərdə tuturdun: @…?» and offers to send it to
// that card, to fix the text, or, for a name written without @, to send it as
// written; typing on closes the question.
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
    await guess.getByTestId('guess-plain').click()
    await until('sent as written to the picked card', async () => (await screenText(card('shell 2'))).includes('shel-1, echo kimi'))
    if ((await screenText(card('shell 1'))).includes('kimi')) fail('«olduğu kimi» went to shell 1')
    step('a name without @ may be meant as plain text: «Olduğu kimi göndər» sends it as written, here to the picked card')

    await say('sheel-2: echo yox')
    await guess.waitFor()
    await bar.press('End')
    await bar.type(' x')
    await until('closed by typing', async () => (await guess.count()) === 0)
    if ((await toasts.allInnerTexts()).some((t) => t.includes('adlı kart yoxdur'))) fail('the question came as a toast too')
    step('typing on closes the question; it never comes as a toast as well')
  },
)
