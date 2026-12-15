// Browser check of held commands (T-076, P-43): a command for a terminal
// that is asking the person a question is not typed into the question; the
// card shows it waiting, and it goes once the question is answered; «Ləğv et»
// drops it; past the wait it is dropped with a word; a command for a terminal
// still starting waits for it instead of being refused.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/held.mjs

import { fail, hasLine, intoTerminal, scenario, screenText, sleep, until } from './harness.mjs'

await scenario(
  'held',
  Number(process.env.ORCH_E2E_PORT ?? 7799),
  async ({ page, shot, step }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const cards = page.getByTestId('terminal-card')
    const shell = cards.first()
    const bar = page.getByTestId('command-bar')
    const heldBar = shell.getByTestId('card-held')
    const toasts = page.getByTestId('toast')
    const say = async (text) => {
      await bar.fill(text)
      await bar.press('Enter')
      await until(`sent «${text}»`, async () => (await bar.inputValue()) === '')
    }
    const ask = async (question) => {
      await intoTerminal(shell)
      await page.keyboard.type(`printf '${question} (y/n) '; read a; echo cavab=$a`)
      await page.keyboard.press('Enter')
      await until('asking', async () => (await shell.getAttribute('data-phase')) === 'waiting', 15_000)
    }
    const answer = async (text) => {
      await intoTerminal(shell)
      await page.keyboard.type(text)
      await page.keyboard.press('Enter')
      await until(`answered ${text}`, async () => hasLine(await screenText(shell), `cavab=${text}`))
    }

    await say('spawn 1 shell')
    await until('a shell', async () => (await shell.getAttribute('data-phase')) === 'ready')
    await ask('Davam edek?')
    await say('@shell-1 echo gozleyen-ok')
    await heldBar.waitFor()
    if (!(await heldBar.innerText()).includes('echo gozleyen-ok')) fail(`the card shows «${await heldBar.innerText()}»`)
    await until('a word on it', async () => (await toasts.allInnerTexts()).some((t) => t.includes('sual verir')))
    await sleep(2500)
    if ((await screenText(shell)).includes('gozleyen-ok')) fail('the command was typed into the question')
    await shot('1-held.png')
    step('a command for a terminal asking a question is held: the card shows it, a toast says so, nothing is typed into the question')

    await answer('y')
    await until('the held command ran', async () => hasLine(await screenText(shell), 'gozleyen-ok'), 15_000)
    await until('the card no longer shows it', async () => (await heldBar.count()) === 0)
    step('once the question is answered the held command goes and the card stops showing it')

    await ask('Bas?')
    await say('@shell-1 7')
    await until('answered from the bar', async () => hasLine(await screenText(shell), 'cavab=7'))
    if (await heldBar.count()) fail('a «7» from the bar was held instead of answering')
    step('a reply like «y» or «1» from the bar answers the question at once, it is not held')

    await ask('Silek?')
    await say('@shell-1 echo legv-olunan')
    await heldBar.waitFor()
    await heldBar.getByRole('button', { name: 'Ləğv et' }).click()
    await until('dropped', async () => (await heldBar.count()) === 0)
    await answer('n')
    await sleep(3000)
    if ((await screenText(shell)).includes('legv-olunan')) fail('a dropped command was sent')
    step('«Ləğv et» drops it: after the answer nothing is sent')

    await page.evaluate(() => localStorage.setItem('orch.holdMs', '4000'))
    await ask('Gozleyek?')
    await say('@shell-1 echo vaxti-kecen')
    await heldBar.waitFor()
    await until('dropped past the wait', async () => (await heldBar.count()) === 0, 12_000)
    await until('a word on it', async () => (await toasts.allInnerTexts()).some((t) => t.includes('ləğv olundu')))
    await answer('y')
    await sleep(3000)
    if ((await screenText(shell)).includes('vaxti-kecen')) fail('a command past its wait was sent')
    await page.evaluate(() => localStorage.removeItem('orch.holdMs'))
    step('past the wait (shortened here to 4 s) the command is dropped with a word and never sent')

    await say('spawn 1 shell')
    await say('@shell-2 echo erken-ok')
    await until('a word that it is starting', async () => (await toasts.allInnerTexts()).some((t) => t.includes('shell 2 başlayır')))
    const second = cards.nth(1)
    await until('the early command ran', async () => hasLine(await screenText(second), 'erken-ok'), 20_000)
    if ((await toasts.allInnerTexts()).some((t) => t.includes('işləmir'))) fail('the starting terminal was called not running')
    step('a command for a terminal still starting waits for it and then goes')
  },
)
