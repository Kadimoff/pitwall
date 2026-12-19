// Browser check of the command bar's commands (T-026): @hamı, a «Bunu
// nəzərdə tuturdun?» for a mistyped name, status, pause/resume, kill with a confirming
// second Enter, «kim bitirdi», `kill 1234` left to the shell, Ctrl+K and Esc.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/commands.mjs

import { fail, hasLine, intoTerminal, scenario, screenText, sleep, until } from './harness.mjs'

await scenario('commands', Number(process.env.ORCH_E2E_PORT ?? 7784), async ({ page, shot, step }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const bar = page.getByTestId('command-bar')
  const cards = page.locator('[data-testid="terminal-card"]')
  const card = (name) => cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${name}$`) }) })
  const lastToast = async () => (await page.getByTestId('toast').last().innerText()).replace(/\s*×\s*$/, '')
  const say = async (text) => {
    await bar.fill(text)
    await bar.press('Enter')
  }
  const toastSays = (what, part) => until(what, async () => (await page.getByTestId('toast').count()) > 0 && (await lastToast()).includes(part), 5000)

  await page.getByTestId('empty').waitFor()
  await say('spawn 2 shell')
  await until('two shells ready', async () => (await page.locator('[data-testid="terminal-card"][data-phase="ready"]').count()) === 2)

  await say('@hamı echo hamiya-$((40+2))')
  for (const name of ['shell 1', 'shell 2']) await until(`${name} got it`, async () => hasLine(await screenText(card(name)), 'hamiya-42'))
  if ((await bar.inputValue()) !== '') fail('the bar kept a sent command')
  step('«@hamı …» reaches every card in the workspace')

  // A mistyped name asks above the bar (T-077); names.mjs checks the answers.
  await say('@shel-1 echo x')
  const guess = page.getByTestId('guess')
  await until('did you mean', async () => (await guess.count()) > 0 && (await guess.innerText()).includes('Bunu nəzərdə tuturdun: @shell-1?'), 5000)
  if ((await bar.inputValue()) !== '@shel-1 echo x') fail('a refused command left the bar')
  step(`a mistyped name: «${await guess.locator('.guess-text').innerText()}»`)
  await guess.getByRole('button', { name: 'Bağla' }).click()

  await until('both quiet', async () => (await page.locator('[data-testid="terminal-card"][data-phase="ready"]').count()) === 2)
  await say('status')
  await toastSays('status', '2 kart')
  if (!(await lastToast()).includes('hazır: shell 1, shell 2')) fail(`status says «${await lastToast()}»`)
  step(`status: «${await lastToast()}»`)

  // pause / resume: the card says so, and a resumed shell answers again.
  await say('pause shell-2')
  await until('paused', async () => (await card('shell 2').getAttribute('data-phase')) === 'paused')
  await say('resume @shell-2')
  await until('resumed', async () => (await card('shell 2').getAttribute('data-phase')) !== 'paused')
  await say('@shell-2 echo geri-$((1+1))')
  await until('answers after resume', async () => hasLine(await screenText(card('shell 2')), 'geri-2'))
  step('«pause shell-2» marks it paused; «resume @shell-2» brings it back and it answers')

  // kill asks once, then ends the process; the card stays with «Yenidən başlat».
  await say('kill shell-2')
  await toastSays('kill asks', 'Təsdiq üçün yenidən Enter bas')
  if ((await bar.inputValue()) !== 'kill shell-2') fail('the first «kill» did not keep the text')
  if ((await card('shell 2').getAttribute('data-phase')) === 'gone') fail('the first Enter killed it')
  await sleep(200)
  await shot('1-kill-asks.png')
  await bar.press('Enter')
  await until('killed', async () => (await card('shell 2').getAttribute('data-phase')) === 'gone')
  await card('shell 2').getByText('Proses dayandırıldı.').waitFor()
  if ((await bar.inputValue()) !== '') fail('the confirmed kill stayed in the bar')
  step('«kill shell-2» asks first; the second Enter ends it and the card says «Proses dayandırıldı.»')

  await say('kim bitirdi')
  await toastSays('who finished', 'Hazır: shell 1')
  step(`kim bitirdi: «${await lastToast()}»`)

  // A shell's own kill is not taken for a card name: «@shell-1 kill 1234» goes
  // to shell 1 as text. (Free text goes to Main, T-203, opened if there is
  // none, T-072; that is main.mjs, with a stand-in Claude.)
  await say('@shell-1 kill 1234')
  await toastSays('kill 1234 goes out as text', 'shell 1-ə göndərildi')
  if ((await card('shell 1').getAttribute('data-phase')) === 'gone') fail('«kill 1234» ended shell 1')
  step('«@shell-1 kill 1234» is not a kill of a card: it goes out as text, to shell 1')

  // Ctrl+K takes the cursor to the bar, Esc gives it back; a terminal keeps its own Ctrl+K.
  await bar.fill('')
  await page.mouse.click(720, 120)
  await page.keyboard.press('Control+k')
  if (!(await bar.evaluate((el) => el === document.activeElement))) fail('Ctrl+K did not focus the bar')
  await page.keyboard.type('yarım')
  await page.keyboard.press('Escape')
  if (await bar.evaluate((el) => el === document.activeElement)) fail('Esc kept the focus in the bar')
  if ((await bar.inputValue()) !== '') fail('Esc did not clear the bar')
  await intoTerminal(card('shell 1'))
  await page.keyboard.press('Control+k')
  if (await bar.evaluate((el) => el === document.activeElement)) fail('Ctrl+K inside a terminal moved the focus')
  step('Ctrl+K focuses the bar, Esc clears and leaves it; inside a terminal Ctrl+K stays the program’s')

  // «Hamısını bitir»: the first click only arms it, and it disarms by itself.
  await say('spawn 1 shell')
  await until('shell 3 ready', async () => (await card('shell 3').getAttribute('data-phase')) === 'ready')
  const killAll = page.getByTestId('kill-all')
  await killAll.click()
  if (!(await killAll.innerText()).includes('Təsdiq')) fail('the first click did not arm it')
  if ((await card('shell 1').getAttribute('data-phase')) === 'gone') fail('the first click killed')
  await sleep(150)
  await shot('2-kill-all-armed.png')
  await until('disarms', async () => (await killAll.innerText()).includes('Hamısını bitir'), 6000)
  await killAll.click()
  await killAll.click()
  await toastSays('killed all', '2 proses bitirildi')
  for (const name of ['shell 1', 'shell 3']) {
    if ((await card(name).getAttribute('data-phase')) !== 'gone') fail(`${name} survived «Hamısını bitir»`)
  }
  step('«Hamısını bitir»: one click arms it (and it disarms after 4 s); two end every process')

  // «kill hamı» asks for a second Enter too.
  await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
  await sleep(400)
  await card('shell 1').locator('.card-overlay button').click()
  await until('shell 1 back', async () => (await card('shell 1').getAttribute('data-phase')) === 'ready')
  await say('kill hamı')
  await toastSays('kill hamı asks', 'bütün proseslər bitəcək')
  if ((await card('shell 1').getAttribute('data-phase')) === 'gone') fail('«kill hamı» did not ask first')
  await bar.press('Enter')
  await until('all gone', async () => (await card('shell 1').getAttribute('data-phase')) === 'gone')
  step('«kill hamı» asks first, the second Enter ends them all')
  await shot('3-end.png')
})
