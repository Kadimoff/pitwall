// Browser check of «Fayllar» and code cards (T-040): the panel lists the
// project folder (where `orch serve` runs), folders first; folders open one
// by one and stay open after a reload; a file shows coloured with line
// numbers; a secret-looking file has a lock and is never shown; a binary file
// says so; «Lövhəyə sanc» (and a double click) pins a file as a card that
// reads it again on «Yenilə»; the card opens the panel at its file; the card
// is kept as a JSON Canvas `file` node.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/files.mjs

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fail, scenario, sleep, until } from './harness.mjs'

const project = mkdtempSync(join(tmpdir(), 'orch-e2e-project-'))
mkdirSync(join(project, 'src', 'deep'), { recursive: true })
writeFileSync(join(project, 'src', 'main.rs'), '// Salam\nfn main() {\n    let n = 42;\n    println!("{n}");\n}\n')
writeFileSync(join(project, 'src', 'deep', 'notes.md'), '# Qeyd\n\n- bir\n')
writeFileSync(join(project, '.env'), 'TOKEN=heç-vaxt-görünməməli\n')
writeFileSync(join(project, 'logo.bin'), Buffer.from([0x89, 0, 1, 2, 3]))
writeFileSync(join(project, 'README.md'), '# Layihə\n')

const start = {
  nodes: [],
  edges: [],
  orch: { version: 1, project: 'Orch', active: 'w1', paused: [], tabs: [{ id: 'w1', name: 'Workspace 1', viewport: { x: 0, y: 0, zoom: 1 } }] },
}

await scenario(
  'files',
  Number(process.env.ORCH_E2E_PORT ?? 7763),
  async ({ page, board, shot, step, consoleErrors }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const panel = page.getByTestId('files')
    const row = (path) => panel.locator(`[data-testid="files-row"][data-path="${path}"]`)
    const names = () => panel.getByTestId('files-tree').locator(':scope > li > [data-testid="files-row"]').evaluateAll((els) => els.map((el) => el.dataset.path))

    await page.getByTestId('files-toggle').click()
    await panel.waitFor()
    await until('the root', async () => (await names()).length === 4)
    if ((await names()).join() !== 'src,.env,logo.bin,README.md') fail(`root: ${await names()}`)
    step('«Fayllar» lists the project folder, folders first')

    await row('src').click()
    await row('src/main.rs').waitFor()
    await row('src/deep').click()
    await row('src/deep/notes.md').waitFor()
    await row('src/main.rs').click()
    const preview = page.getByTestId('files-preview')
    await until('coloured', async () => (await preview.locator('.hljs-keyword').count()) > 0)
    if (!(await preview.locator('.hljs-comment').innerText()).includes('Salam')) fail('the comment is not coloured')
    if ((await preview.locator('.code-gutter').innerText()).trim().split('\n').length !== 5) fail('no line numbers')
    await shot('1-preview.png')
    step('folders open one by one; src/main.rs shows coloured (keyword, comment) with 5 line numbers')

    // A secret: a lock, never shown. A binary: said so.
    if (!(await row('.env').getAttribute('class')).includes('is-secret')) fail('.env has no lock')
    await row('.env').click()
    await until('refused', async () => (await page.getByTestId('files-problem').innerText().catch(() => '')).includes('Sirr ola bilər'))
    if ((await panel.innerText()).includes('heç-vaxt')) fail('the secret reached the page')
    if (!(await page.getByTestId('files-pin').isDisabled())) fail('a secret can be pinned')
    await row('logo.bin').click()
    await until('binary', async () => (await preview.innerText()).includes('İkili fayl'))
    step('.env has a lock and is never read («Sirr ola bilər»), cannot be pinned; a binary file says «İkili fayl»')

    // Pin: the button, and a double click.
    await row('src/main.rs').click()
    await until('ready', async () => !(await page.getByTestId('files-pin').isDisabled()))
    await page.getByTestId('files-pin').click()
    const cards = page.getByTestId('code-card')
    await until('a card', async () => (await cards.count()) === 1)
    await until('coloured card', async () => (await cards.first().locator('.hljs-keyword').count()) > 0)
    await row('src/deep/notes.md').dblclick()
    await until('two cards', async () => (await cards.count()) === 2)
    await until('the markdown', async () => (await cards.nth(1).innerText()).includes('Qeyd'))
    await sleep(1500)
    const saved = JSON.parse(readFileSync(board, 'utf8')).nodes.filter((n) => n.orch?.kind === 'code')
    if (saved.map((n) => `${n.type}:${n.file}`).join() !== 'file:src/main.rs,file:src/deep/notes.md') fail(`saved: ${JSON.stringify(saved)}`)
    step('«Lövhəyə sanc» and a double click pin files as coloured cards, kept as JSON Canvas `file` nodes')

    // «Yenilə» reads the file again; the card opens the panel at its file.
    writeFileSync(join(project, 'src', 'main.rs'), 'fn main() {\n    yeni();\n}\n')
    await cards.first().getByTestId('code-reload').click()
    await until('read again', async () => (await cards.first().innerText()).includes('yeni()'))
    await page.getByTestId('files-toggle').click()
    await until('closed', async () => (await panel.count()) === 0)
    await cards.nth(1).getByTestId('code-open').click()
    await panel.waitFor()
    await until('at notes.md', async () => (await preview.locator('.files-preview-path').innerText()) === 'src/deep/notes.md')
    if (!(await row('src/deep/notes.md').getAttribute('class')).includes('is-on')) fail('the tree does not mark the file')
    step('«Yenidən oxu» shows the changed file; the card\'s folder button opens «Fayllar» at its file')

    await page.reload()
    await panel.waitFor()
    await row('src/deep/notes.md').waitFor()
    await until('cards back', async () => (await cards.count()) === 2)
    await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
    await sleep(500)
    const edge = (await panel.boundingBox()).x
    for (const box of await Promise.all((await cards.all()).map((c) => c.boundingBox()))) {
      if (box.x + box.width > edge) fail(`«Hamısını göstər» fitted a card under the panel: ${box.x + box.width} > ${edge}`)
    }
    await shot('2-cards.png')
    step('after a reload the panel, its open folders and the cards are back; «Hamısını göstər» fits the cards beside the open panel')

    if (consoleErrors.filter((e) => !e.includes('403')).length) fail(`console errors: ${consoleErrors.join(' | ')}`)
  },
  { boardText: JSON.stringify(start), cwd: project },
)
