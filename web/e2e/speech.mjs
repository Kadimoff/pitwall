// Browser check of speaking a command (T-047): the microphone in the command
// bar fills the field with the recognised words (partial, then final) in the
// language picked in settings, sends nothing by itself, says why when the
// microphone is refused, and is offered but disabled where the browser cannot
// listen. The browser's recognition is replaced by a stand-in that "hears"
// what the test tells it to.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/speech.mjs

import { fail, scenario, until } from './harness.mjs'

await scenario('speech', Number(process.env.ORCH_E2E_PORT ?? 7759), async ({ page, shot, step }) => {
  const bar = page.getByTestId('command-bar')
  const mic = page.getByTestId('mic')

  // No recognition in this browser: the microphone is there, but off.
  await page.addInitScript(() => {
    delete window.SpeechRecognition
    delete window.webkitSpeechRecognition
  })
  await page.reload()
  await mic.waitFor()
  if (!(await mic.isDisabled())) fail('the microphone is on in a browser that cannot listen')
  if (!/Chrome/.test((await mic.getAttribute('title')) ?? '')) fail('the disabled microphone does not say where it works')
  step('without speech recognition the microphone is shown disabled, saying to use Chrome or Edge')

  // A stand-in recognition the test drives.
  await page.addInitScript(() => {
    class Fake {
      constructor() {
        this.lang = ''
        window.__speech = this
      }
      start() {
        window.__started = this.lang
      }
      stop() {
        this.onend?.()
      }
      abort() {
        this.onend?.()
      }
      hear(text, isFinal) {
        const result = [{ transcript: text }]
        result.isFinal = isFinal
        this.onresult?.({ resultIndex: 0, results: [result] })
      }
    }
    window.SpeechRecognition = Fake
  })
  await page.reload()
  await mic.waitFor()
  await bar.fill('@Backend')
  await mic.click()
  await until('listening', async () => (await page.evaluate(() => window.__started)) === 'az-AZ')
  await page.getByTestId('speech-note').filter({ hasText: 'Dinləyirəm · Azərbaycanca' }).waitFor()
  if ((await mic.getAttribute('aria-pressed')) !== 'true') fail('the microphone does not show it is listening')
  await page.evaluate(() => window.__speech.hear('testləri', false))
  await until('partial words', async () => (await bar.inputValue()) === '@Backend testləri')
  await shot('1-listening.png')
  await page.evaluate(() => {
    window.__speech.hear('testləri işlət', true)
    window.__speech.stop()
  })
  await until('final words', async () => (await bar.inputValue()) === '@Backend testləri işlət')
  await page.getByTestId('speech-note').waitFor({ state: 'detached' })
  if ((await mic.getAttribute('aria-pressed')) !== 'false') fail('still listening after the end')
  step('the spoken words join what was typed (@Backend testləri işlət), partial first; nothing is sent by itself')

  // Another language from settings.
  await page.getByTestId('settings-open').click()
  await page.getByTestId('speech-lang').selectOption('en-US')
  await page.keyboard.press('Escape')
  await mic.click()
  await until('english', async () => (await page.evaluate(() => window.__started)) === 'en-US')
  await page.evaluate(() => {
    window.__speech.onerror?.({ error: 'not-allowed' })
    window.__speech.stop()
  })
  await page.getByTestId('speech-note').filter({ hasText: 'Mikrofona icazə verilmədi' }).waitFor()
  await shot('2-refused.png')
  step('the language picked in settings (English) is used; a refused microphone says so')
  if ((await page.evaluate(() => localStorage.getItem('orch.speechLang'))) !== 'en-US') fail('the language is not kept')
})
