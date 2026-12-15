// Browser check of the output viewer (T-075, P-42): a short answer offers
// nothing; once a long one is done the card offers «Çıxışı gör»; the viewer
// holds only what came after the last line sent, without the prompt under it;
// «Kopyala» puts it on the clipboard, «.md saxla» downloads it as Markdown;
// «Cavab ver» types the answer in, closes the viewer and the offer goes; an
// Enter typed in the terminal marks a new start too; Escape closes.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/output.mjs

import { readFileSync } from 'node:fs'
import { fail, hasLine, intoTerminal, scenario, screenText, sleep, until } from './harness.mjs'

await scenario(
  'output',
  Number(process.env.ORCH_E2E_PORT ?? 7798),
  async ({ page, url, shot, step }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: url })
    const cards = page.getByTestId('terminal-card')
    const shell = cards.first()
    const chip = shell.getByTestId('output-open')
    const viewer = page.getByTestId('output-viewer')
    const bar = page.getByTestId('command-bar')
    const say = async (text) => {
      await bar.fill(text)
      await bar.press('Enter')
      await until(`sent «${text}»`, async () => (await bar.inputValue()) === '')
    }

    await say('spawn 1 shell')
    await until('a shell', async () => (await shell.getAttribute('data-phase')) === 'ready')
    await say('@shell-1 echo qisa-cavab')
    await until('the short answer', async () => hasLine(await screenText(shell), 'qisa-cavab'))
    await sleep(3000)
    if (await chip.count()) fail('a one-line answer offers «Çıxışı gör»')
    step('a short answer offers nothing')

    await say('@shell-1 for i in $(seq 1 30); do echo satir-$i; done')
    await until('the long answer', async () => hasLine(await screenText(shell), 'satir-30'))
    await chip.waitFor({ timeout: 10_000 })
    await sleep(300)
    await shot('1-chip.png')
    step('after 30 lines, once quiet, the card offers «Çıxışı gör»')

    await chip.click()
    await viewer.waitFor()
    const text = await viewer.getByTestId('output-text').innerText()
    const lines = text.split('\n')
    if (lines[0] !== 'satir-1' || lines.at(-1) !== 'satir-30' || lines.length !== 30) fail(`the viewer holds ${lines.length} lines: «${lines[0]}» … «${lines.at(-1)}»`)
    if (text.includes('qisa-cavab') || text.includes('seq 1 30')) fail('the viewer holds what came before, or the sent line itself')
    if (!(await viewer.innerText()).includes('30 sətir')) fail('the head does not count the lines')
    await sleep(300)
    await shot('2-viewer.png')
    step('the viewer holds the 30 lines after the last send: not the line sent, not what came before, not the prompt under it')

    await viewer.getByTestId('output-copy').click()
    await until('copied', async () => (await viewer.getByTestId('output-copy').innerText()).includes('Kopyalandı'))
    const clip = await page.evaluate(() => navigator.clipboard.readText())
    if (!clip.startsWith('satir-1\n') || !clip.endsWith('satir-30')) fail(`the clipboard holds «${clip.slice(0, 40)}…»`)
    const [download] = await Promise.all([page.waitForEvent('download'), viewer.getByTestId('output-save').click()])
    if (!/^shell-1-\d{4}-\d{2}-\d{2}-\d{4}\.md$/.test(download.suggestedFilename())) fail(`the file is «${download.suggestedFilename()}»`)
    const markdown = readFileSync(await download.path(), 'utf8')
    if (!markdown.startsWith('# shell 1: çıxış') || !markdown.includes('```text\nsatir-1\n') || !markdown.includes('satir-30\n```')) fail(`the Markdown: ${markdown.slice(0, 120)}`)
    step('«Kopyala» puts the 30 lines on the clipboard; «.md saxla» downloads shell-1-<time>.md with them in a fence')

    await viewer.getByTestId('output-reply').fill('echo cavab-ok')
    await viewer.getByTestId('output-send').click()
    await until('viewer closed', async () => (await viewer.count()) === 0)
    await until('the reply typed in', async () => hasLine(await screenText(shell), 'cavab-ok'))
    await sleep(2500)
    if (await chip.count()) fail('«Çıxışı gör» stayed after the reply')
    step('«Cavab ver» types the reply in, closes the viewer, and the offer goes')

    await intoTerminal(shell)
    await page.keyboard.type('seq 101 125')
    await page.keyboard.press('Enter')
    await until('typed answer', async () => hasLine(await screenText(shell), '125'))
    await chip.waitFor({ timeout: 10_000 })
    await chip.click()
    await viewer.waitFor()
    const typed = (await viewer.getByTestId('output-text').innerText()).split('\n')
    if (typed[0] !== '101' || typed.at(-1) !== '125') fail(`after an Enter typed in the terminal the viewer holds «${typed[0]}» … «${typed.at(-1)}»`)
    await page.keyboard.press('Escape')
    await until('closed by Escape', async () => (await viewer.count()) === 0)
    step('an Enter typed in the terminal marks a new start (101…125); Escape closes the viewer')
  },
)
