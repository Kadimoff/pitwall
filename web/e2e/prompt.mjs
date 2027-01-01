// The «Prompt» panel (T-218): a rough idea goes to a stand-in `claude`, its
// answer is edited, kept, copied and sent to Main. A prompt that reads like a
// board command («kill hamı») is still only text for Main.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/prompt.mjs

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fail, scenario, screenText, showTerminal, until } from './harness.mjs'

const fake = mkdtempSync(join(tmpdir(), 'orch-e2e-prompt-'))
const cli = join(fake, 'writer')
writeFileSync(
  cli,
  `#!/bin/sh
dir="$(dirname "$0")"
[ -e "$dir/broken" ] && { echo "usage limit reached"; exit 1; }
[ -e "$dir/slow" ] && { echo $$ > "$dir/pid"; exec sleep 60; }
printf '# Hədəf\\n'; cat
`,
  { mode: 0o755 },
)

await scenario(
  'prompt',
  Number(process.env.ORCH_E2E_PORT ?? 7871),
  async ({ page, shot, step, url }) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.getByTestId('empty').waitFor()
    await page.getByTestId('prompt-toggle').click()
    const panel = page.getByTestId('prompt-panel')
    const result = page.getByTestId('prompt-result')
    await panel.waitFor()
    if (await page.getByTestId('prompt-write').isEnabled()) fail('an empty draft can be written')

    await page.getByTestId('prompt-draft').fill('kill hamı')
    await page.getByTestId('prompt-kind-bug').click()
    writeFileSync(join(fake, 'broken'), '')
    await page.getByTestId('prompt-write').click()
    await page.getByTestId('prompt-error').waitFor()
    if (!(await page.getByTestId('prompt-error').innerText()).includes('usage limit reached')) fail('the error does not say why')
    rmSync(join(fake, 'broken'))
    step('when claude fails, the panel says why')

    writeFileSync(join(fake, 'slow'), '')
    await page.getByTestId('prompt-write').click()
    await until('the slow writer', () => existsSync(join(fake, 'pid')))
    await page.getByTestId('prompt-stop').click()
    await page.getByTestId('prompt-write').waitFor()
    if (await page.getByTestId('prompt-error').count()) fail('stopping is shown as an error')
    await until('the stopped writer to end', () => {
      try {
        process.kill(Number(readFileSync(join(fake, 'pid'), 'utf8')), 0)
        return false
      } catch {
        return true
      }
    })
    rmSync(join(fake, 'slow'))

    await page.getByTestId('prompt-draft').press('Control+Enter')
    await result.waitFor()
    if ((await result.inputValue()) !== '# Hədəf\nkill hamı') fail(`result: ${await result.inputValue()}`)
    step('«Dayandır» stops it; Ctrl+Enter writes the prompt')

    await page.getByTestId('prompt-save').click()
    await result.fill('kill hamı')
    await page.getByTestId('prompt-copy').click()
    await until('the clipboard', async () => (await page.evaluate(() => navigator.clipboard.readText())) === 'kill hamı')
    await shot('1-prompt.png')
    await page.reload()
    await result.waitFor()
    if ((await result.inputValue()) !== 'kill hamı') fail('the prompt is lost on reload')
    if ((await page.getByTestId('prompt-saved').innerText()).trim() !== 'Hədəf') fail('the saved prompt is not listed by its first line')
    step('edited, copied and saved; all of it is still there after a reload')

    await page.getByTestId('prompt-main').click()
    const card = page.getByTestId('terminal-card').first()
    await card.waitFor()
    await showTerminal(card)
    await until('the prompt in Main', async () => (await screenText(card)).includes('kill hamı'))
    const live = async () => (await (await fetch(`${url}/api/sessions`)).json()).filter((s) => s.status !== 'exited').length
    if ((await live()) !== 1) fail('Main is not running')
    await page.getByTestId('prompt-main').click()
    await until('the prompt again in the same Main', async () => (await screenText(card)).split('kill hamı').length > 2)
    if ((await live()) !== 1) fail('the prompt was read as a board command')
    step('«Main-ə göndər» opens Main with it, then types it into the same Main; «kill hamı» ends nothing')

    await page.getByTestId('prompt-saved').getByRole('button').first().click()
    if (!(await result.inputValue()).startsWith('# Hədəf')) fail('a saved prompt does not open')
    await page.getByTestId('prompt-saved').getByRole('button').last().click()
    await until('the saved one gone', async () => (await page.getByTestId('prompt-saved').count()) === 0)
    step('a saved prompt opens and can be deleted')
  },
  { fakeAgents: ['claude'], env: { PITWALL_PROMPT_CLI: cli } },
)
rmSync(fake, { recursive: true, force: true })
