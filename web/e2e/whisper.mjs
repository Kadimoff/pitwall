// Speaking where the browser cannot listen (T-106): Firefox and LibreWolf have
// no speech recognition, so the microphone records and `pitwall serve` reads
// the audio with Whisper. Here the browser's recognition is taken away, the
// microphone is a tone the test turns on and off, ffmpeg is the real one and
// `whisper-cli` is a stand-in that checks it was given a WAV and says
// «salam dünya».
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/whisper.mjs

import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fail, scenario, sleep, until } from './harness.mjs'

const fake = mkdtempSync(join(tmpdir(), 'orch-e2e-whisper-'))
const cli = join(fake, 'whisper-cli')
const model = join(fake, 'ggml-small.bin')
writeFileSync(
  cli,
  `#!/bin/sh
dir="$(dirname "$0")"
printf '%s\\n' "$@" > "$dir/args.txt"
while [ $# -gt 0 ]; do [ "$1" = -f ] && wav="$2"; shift; done
head -c 4 "$wav" | grep -q RIFF || { echo "not a wav: $wav" >&2; exit 4; }
[ -e "$dir/broken" ] && { echo "the model is broken" >&2; exit 2; }
printf '\\n salam dünya\\n[BLANK_AUDIO]\\n'
`,
)
chmodSync(cli, 0o755)
const args = () => (existsSync(join(fake, 'args.txt')) ? readFileSync(join(fake, 'args.txt'), 'utf8').split('\n') : [])
const after = (list, flag) => list[list.indexOf(flag) + 1]

await scenario(
  'whisper',
  Number(process.env.ORCH_E2E_PORT ?? 7813),
  async ({ page, shot, step, consoleErrors }) => {
    const bar = page.getByTestId('command-bar')
    const mic = page.getByTestId('mic')
    const note = page.getByTestId('speech-note')

    // No recognition in this browser; the microphone is a tone of `__toneMs` (silence after).
    await page.addInitScript(() => {
      delete window.SpeechRecognition
      delete window.webkitSpeechRecognition
      navigator.mediaDevices.getUserMedia = async () => {
        const context = new AudioContext()
        await context.resume()
        const tone = context.createOscillator()
        const gain = context.createGain()
        gain.gain.value = window.__toneMs === 0 ? 0 : 0.4
        tone.frequency.value = 300
        const out = context.createMediaStreamDestination()
        tone.connect(gain).connect(out)
        tone.start()
        setTimeout(() => (gain.gain.value = 0), window.__toneMs ?? 1200)
        return out.stream
      }
    })
    await page.reload()
    await mic.waitFor()

    // No model yet: the microphone is off and says what is missing.
    await until('the reason', async () => /Whisper/.test((await mic.getAttribute('title')) ?? ''))
    const title = (await mic.getAttribute('title')) ?? ''
    if (!(await mic.isDisabled())) fail('the microphone is on with no way to listen')
    if (!title.includes('PITWALL_WHISPER_MODEL') || !title.includes('Chrome')) fail(`the off microphone says «${title}»`)
    step('no browser recognition and no model: the microphone is off and names the missing model (and Chrome or Edge)')

    // The model is put in place: Settings finds it without a restart.
    writeFileSync(model, 'model')
    await page.getByTestId('settings-open').click()
    await page.getByTestId('speech-engine').selectOption('whisper')
    await until('Whisper found', async () => (await page.getByTestId('speech-engine-hint').innerText()).includes('Whisper (lokal, small modeli)'))
    await page.getByTestId('speech-engine').selectOption('auto')
    await sleep(300)
    if (!(await page.getByTestId('speech-engine-hint').innerText()).includes('Whisper')) fail('«Avtomatik» does not fall back to Whisper here')
    await shot('1-settings.png')
    await page.keyboard.press('Escape')
    await until('the microphone on', async () => !(await mic.isDisabled()) && (await mic.getAttribute('data-engine')) === 'whisper')
    step('the model in place: Settings says «İndi: Whisper (lokal, small modeli)», «Avtomatik» uses it, the microphone is on')

    // A word, then a pause: the recording ends by itself and its text joins the field.
    await bar.fill('@Backend')
    await mic.click()
    await note.filter({ hasText: 'Dinləyirəm · Azərbaycanca · Whisper' }).waitFor()
    await shot('2-listening.png')
    await until('read by itself after the pause', async () => (await bar.inputValue()) === '@Backend salam dünya', 15_000)
    const first = args()
    if (after(first, '-l') !== 'az') fail(`whisper got the language ${after(first, '-l')}`)
    if (after(first, '-m') !== model) fail('whisper got another model')
    if (!first.includes('-nt') || !first.includes('-np')) fail(`whisper's flags: ${first.join(' ')}`)
    if (first.includes('-ac')) fail('whisper got a shortened audio context, which mishears short commands')
    if ((await page.getByTestId('thread-command').count()) > 0 || (await bar.inputValue()) === '') fail('the words were sent by themselves')
    await shot('3-text.png')
    step(`a word and a pause: the recording stops by itself, ffmpeg makes a WAV, whisper reads it with -l az; «salam dünya» joins «@Backend», nothing is sent`)

    // A second click stops it at once.
    await page.evaluate(() => (window.__toneMs = 60_000))
    await mic.click()
    await note.filter({ hasText: 'Dinləyirəm' }).waitFor()
    await sleep(800)
    await mic.click()
    await until('read after the second click', async () => (await bar.inputValue()) === '@Backend salam dünya salam dünya', 15_000)
    step('a second click ends the recording at once; the words are added again')

    // The language picked in Settings goes to whisper.
    await page.getByTestId('settings-open').click()
    await page.getByTestId('speech-lang').selectOption('en-US')
    await page.keyboard.press('Escape')
    await page.evaluate(() => (window.__toneMs = 1000))
    await bar.fill('')
    await mic.click()
    await until('read in English', async () => (await bar.inputValue()) === 'salam dünya', 15_000)
    if (after(args(), '-l') !== 'en') fail(`whisper got the language ${after(args(), '-l')}, not en`)
    step('English picked in Settings: whisper gets -l en')

    // Whisper fails: the note says why, and the field keeps what it had.
    writeFileSync(join(fake, 'broken'), '')
    await mic.click()
    await note.filter({ hasText: 'the model is broken' }).waitFor({ timeout: 15_000 })
    if (!(await note.innerText()).startsWith('Səs mətnə çevrilmədi: whisper-cli failed')) fail(`the note says «${await note.innerText()}»`)
    if ((await bar.inputValue()) !== 'salam dünya') fail('a failure changed the field')
    await shot('4-failed.png')
    rmSync(join(fake, 'broken'))
    step('whisper fails: «Səs mətnə çevrilmədi: whisper-cli failed (…): the model is broken», the field stays')

    // Nothing said: no request, a word instead.
    await until('the note gone', async () => (await note.count()) === 0, 8000)
    rmSync(join(fake, 'args.txt'))
    await page.evaluate(() => (window.__toneMs = 0))
    await mic.click()
    await note.filter({ hasText: 'Səs eşidilmədi' }).waitFor({ timeout: 15_000 })
    if (args().length) fail('silence was sent to whisper')
    step('silence: after 8 s «Səs eşidilmədi», nothing goes to the server')
    // The one failed request is the broken model's 500, which the browser logs itself.
    const unexpected = consoleErrors.filter((e) => !/status of 500/.test(e))
    if (consoleErrors.length - unexpected.length !== 1) fail(`expected the one 500 from the broken model, got ${consoleErrors.length - unexpected.length}`)
    if (unexpected.length) fail(`console errors:\n  ${unexpected.join('\n  ')}`)
  },
  { env: { PITWALL_WHISPER_CLI: cli, PITWALL_WHISPER_MODEL: model } },
)
rmSync(fake, { recursive: true, force: true })
