// Browser check of `pitwall init` (T-091, S-83): in an empty project folder it
// makes the task and journal folders and the notes; a server on that folder
// has task tools: a task made over MCP shows on the board, its claim lands in
// the journal, and the notes panel opens the agents' rules.
//
//   cargo build -p pitwall-cli && node web/e2e/init.mjs

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fail, root, scenario, until } from './harness.mjs'

const project = mkdtempSync(join(tmpdir(), 'pitwall-init-'))
const said = execFileSync(join(root, 'target/debug/pitwall'), ['init', project], { encoding: 'utf8' })

await scenario(
  'init',
  Number(process.env.ORCH_E2E_PORT ?? 7810),
  async ({ page, shot, step, mcp }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    for (const path of ['obsidian/Başla.md', 'obsidian/Proses/Agent protokolu.md', 'obsidian/Şablonlar/Tapşırıq.md', 'obsidian/Tapşırıqlar/.gitkeep', 'obsidian/Jurnal/.gitkeep'])
      if (!said.includes(`created  ${path}`)) fail(`pitwall init did not say it made ${path}:\n${said}`)
    if (/[0-9a-f]{32}/.test(said)) fail('pitwall init printed something like a token')
    step('pitwall init in an empty folder makes Başla, Agent protokolu, the task template, Tapşırıqlar/ and Jurnal/, and says so')

    await mcp('create_task', {
      title: 'Giriş formasını yoxla',
      role: 'frontend',
      files: ['web/**'],
      task: 'Giriş formasını yoxla.',
      criteria: ['işləyir'],
      context: 'Sınaq.',
    })
    await mcp('claim_task', { id: 'T-001' })
    await page.getByTestId('tasks-toggle').click()
    await page.getByTestId('tasks-panel').waitFor()
    const card = page.locator('[data-testid="task-card"][data-id="T-001"]')
    await until('the task on the board', async () => (await card.count()) === 1)
    if (!(await card.innerText()).includes('Giriş formasını yoxla')) fail('the task card has not its title')
    const journal = join(project, 'obsidian/Jurnal')
    await until('the journal line', async () =>
      readdirSync(journal)
        .filter((f) => f.endsWith('.md'))
        .some((f) => readFileSync(join(journal, f), 'utf8').includes('T-001')),
    )
    await shot('1-task.png')
    step('a server on that folder has task tools: T-001 made over MCP shows in the tasks panel, and its claim is in Jurnal/')

    await page.getByTestId('tasks-toggle').click()
    await page.getByTestId('docs-toggle').click()
    await page.getByTestId('docs').waitFor()
    await page.getByTestId('doc-folder').filter({ hasText: 'Proses' }).click()
    await page.locator('[data-testid="doc-row"][data-path="Proses/Agent protokolu.md"]').click()
    const doc = page.getByTestId('doc-note')
    await until('the rules open', async () => (await doc.getAttribute('data-path')) === 'Proses/Agent protokolu.md')
    const text = await doc.innerText()
    if (!text.includes('claim_task') || !text.includes('finish_task')) fail('the rules do not name the task tools')
    await shot('2-rules.png')
    step('the notes panel opens Proses/Agent protokolu.md, which names claim_task and finish_task')
  },
  { tasks: true, vault: project },
)
