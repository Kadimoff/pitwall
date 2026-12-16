// Browser check of the «Sənədlər» panel (T-052, P-24): the vault's notes in
// a tree with a search; a note rendered (frontmatter, table, check items);
// [[links]] open the note they name and «Geri» comes back, a link to no note
// is faint; a note is edited and saved with Ctrl+S; a save over a change made
// meanwhile is refused and offers a reload; the journal is read-only.
// «Yaddaş» (T-053, P-25): a note's facts go only to the consoles picked on
// the board, as one line; with none picked nothing is sent.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/docs.mjs

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fail, quickAdd, scenario, screenText, typeIn, until } from './harness.mjs'

await scenario(
  'docs',
  Number(process.env.ORCH_E2E_PORT ?? 7755),
  async ({ page, board, shot, step }) => {
    // The vault is the task folder's parent: here the test's work folder.
    const vault = dirname(board)
    mkdirSync(join(vault, 'Plan'), { recursive: true })
    writeFileSync(
      join(vault, 'Plan/Qərarlar.md'),
      '---\ntags: [plan]\nupdated: 2026-12-15\n---\n# Qərarlar\n\nBax: [[Açıq suallar]] və [[Yoxdur]].\n\n| ID | Qərar |\n|---|---|\n| D-001 | Rust |\n\n- [x] hazır\n- [ ] qalır\n',
    )
    writeFileSync(join(vault, 'Plan/Açıq suallar.md'), '# Suallar\n- Q-001\n')
    writeFileSync(join(vault, 'journal/2026-12-15.md'), '# Gün\n')
    const doc = page.getByTestId('doc-note')

    await page.getByTestId('docs-toggle').click()
    await page.getByTestId('docs').waitFor()
    await page.getByTestId('doc-folder').filter({ hasText: 'Plan' }).click()
    await page.locator('[data-testid="doc-row"][data-path="Plan/Qərarlar.md"]').waitFor()
    await page.getByTestId('docs-search').fill('qərar')
    await until('one match', async () => (await page.getByTestId('doc-row').count()) === 1)
    await page.getByTestId('doc-row').click()
    await until('note open', async () => (await doc.getAttribute('data-path')) === 'Plan/Qərarlar.md')
    if (!(await doc.innerText()).includes('tags: [plan]')) fail('the frontmatter is not shown as tags')
    if ((await doc.locator('table td').allInnerTexts()).join(',') !== 'D-001,Rust') fail('the table is not rendered')
    if ((await doc.locator('li.check.is-done').count()) !== 1) fail('the check items are not rendered')
    if ((await doc.getByTestId('wiki-missing').innerText()) !== 'Yoxdur') fail('the link to no note is not faint')
    await shot('1-note.png')
    step('the tree and the search find «Qərarlar»; frontmatter, table and check items render; [[Yoxdur]] is faint')

    await doc.getByTestId('wiki-link').filter({ hasText: 'Açıq suallar' }).click()
    await until('linked note', async () => (await doc.getAttribute('data-path')) === 'Plan/Açıq suallar.md')
    await page.getByTestId('doc-back').click()
    await until('back', async () => (await doc.getAttribute('data-path')) === 'Plan/Qərarlar.md')
    step('[[Açıq suallar]] opens that note and «Geri» comes back')

    // Edit and save.
    await page.getByTestId('docs-search').fill('suallar')
    await page.getByTestId('doc-row').click()
    await until('suallar open', async () => (await doc.getAttribute('data-path')) === 'Plan/Açıq suallar.md')
    await page.getByTestId('doc-edit').click()
    const editor = page.getByTestId('doc-editor')
    await editor.press('End')
    await editor.press('Control+End')
    await page.keyboard.type('- Q-009\n')
    await editor.press('Control+s')
    await until('saved', async () => (await page.getByTestId('doc-status').innerText().catch(() => '')).includes('Saxlanıldı'))
    const file = join(vault, 'Plan/Açıq suallar.md')
    if (readFileSync(file, 'utf8') !== '# Suallar\n- Q-001\n- Q-009\n') fail(`saved text: ${JSON.stringify(readFileSync(file, 'utf8'))}`)
    step('editing and Ctrl+S save the note to its file')

    // A change made meanwhile is not overwritten.
    await page.getByTestId('doc-edit').click()
    await page.keyboard.type('mənim')
    writeFileSync(file, '# Suallar\n- başqası yazdı\n')
    await page.getByTestId('doc-editor').press('Control+s')
    await until('conflict', async () => (await page.getByTestId('doc-status').innerText().catch(() => '')).includes('dəyişib'))
    if (!readFileSync(file, 'utf8').includes('başqası yazdı')) fail('the change made meanwhile was overwritten')
    await shot('2-conflict.png')
    await page.getByTestId('doc-reload').click()
    await until('reloaded', async () => (await doc.innerText()).includes('başqası yazdı'))
    step('a save over a change made meanwhile is refused; «Yenidən yüklə» shows the note as it is now')

    await page.getByTestId('docs-search').fill('2026')
    await page.getByTestId('doc-row').click()
    await page.getByTestId('doc-readonly').waitFor()
    if (await page.getByTestId('doc-edit').count()) fail('the journal can be edited')
    step('the journal, kept by the server, is read-only')

    // Yaddaş: facts go to the picked consoles only.
    writeFileSync(join(vault, 'Yaddaş.md'), '---\ntags: [yaddaş]\n---\n# Yaddaş\n## Repo\n- Backend Rust-dadır\n- Yoxlama: cargo test\n')
    await page.getByTestId('docs-refresh').click()
    await page.getByTestId('docs-search').fill('yaddaş')
    await until('listed', async () => (await page.getByTestId('doc-row').count()) === 1)
    await page.getByTestId('doc-row').click()
    await until('yaddaş open', async () => (await doc.getAttribute('data-path')) === 'Yaddaş.md')
    await page.getByTestId('doc-push').click()
    await until('nothing picked', async () => (await page.getByTestId('doc-status').innerText().catch(() => '')).includes('Əvvəl lövhədə'))
    step('with no console picked, «Konsollara göndər» sends nothing and says to pick one')

    await page.getByTestId('docs-toggle').click()
    const cards = page.locator('[data-testid="terminal-card"]')
    await quickAdd(page, 'shell')
    await until('a shell', async () => (await cards.count()) === 1)
    await until('live', async () => (await cards.first().getAttribute('data-phase')) !== 'connecting')
    await typeIn(cards.first(), 'cat\n')
    await cards.first().locator('.card-name').click()
    await until('picked', async () => (await page.locator('.react-flow__node.selected').count()) === 1)
    await page.getByTestId('docs-toggle').click()
    await page.getByTestId('docs-search').fill('yaddaş')
    await page.getByTestId('doc-row').click()
    await until('yaddaş again', async () => (await doc.getAttribute('data-path')) === 'Yaddaş.md')
    await page.getByTestId('doc-push').click()
    await until('pushed', async () => (await page.getByTestId('doc-status').innerText().catch(() => '')).includes('göndərildi'))
    await until('fact in the console', async () => (await screenText(cards.first())).replace(/\n/g, '').includes('Backend Rust-dadır; Yoxlama: cargo test'))
    if ((await screenText(cards.first())).includes('tags:')) fail('the frontmatter went to the console')
    await shot('3-memory.png')
    step('picked on the board, the shell gets the note\'s facts as one line, without frontmatter or headings')
  },
  { tasks: true },
)
