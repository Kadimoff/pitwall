// Browser check of the interface language (T-093, T-095…T-099, T-101, S-81): Settings
// switches the page to English and back; the choice outlives a reload; the
// board, its rails and bars, Settings, the agent list, the composer, the
// thread, the questions, the usage panel, the projects, the cards, both
// menus, the side panels, toasts, hints and the thread's reports show no
// Azerbaijani once in English. The voice language follows the interface until one is
// picked (S-92).
//
//   npm --prefix web run build && node web/e2e/lang.mjs

import { fail, quickAdd, scenario, sleep, until } from './harness.mjs'

await scenario('lang', Number(process.env.ORCH_E2E_PORT ?? 7811), async ({ page, shot, step, consoleErrors, mcp }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const pill = page.getByTestId('pills').locator('.pill').first()
  await until('the board', async () => (await pill.count()) === 1)
  if ((await pill.innerText()).trim() !== 'Yeni terminal') fail(`the default is not Azerbaijani: ${await pill.innerText()}`)
  if ((await page.locator('html').getAttribute('lang')) !== 'az') fail('html lang is not az')
  step('nothing picked, an az-AZ browser: Azerbaijani, «Yeni terminal», <html lang="az">')

  // Nothing picked, an en-US browser (T-099): English. A pick beats the browser.
  const other = await page.context().browser().newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } })
  const en = await other.newPage()
  await en.goto(page.url())
  const enPill = en.getByTestId('pills').locator('.pill').first()
  await until('the board in an en-US browser', async () => (await enPill.count()) === 1)
  if ((await enPill.innerText()).trim() !== 'New terminal' || (await en.locator('html').getAttribute('lang')) !== 'en') fail(`an en-US browser got ${await enPill.innerText()}`)
  await en.evaluate(() => window.localStorage.setItem('pitwall.lang', 'az'))
  await en.reload()
  await until('the pick in an en-US browser', async () => (await enPill.count()) === 1 && (await enPill.innerText()).trim() === 'Yeni terminal')
  await other.close()
  step('nothing picked, an en-US browser: English; after picking Azərbaycanca there, Azerbaijani')

  const pick = async (value) => {
    await page.getByTestId('settings-open').click()
    await Promise.all([page.waitForEvent('load'), page.getByTestId('ui-lang').selectOption(value)])
    await until('the board again', async () => (await pill.count()) === 1)
  }
  await pick('en')
  if ((await page.locator('html').getAttribute('lang')) !== 'en') fail('html lang is not en')
  const pills = (await page.getByTestId('pills').locator('.pill').allInnerTexts()).map((t) => t.trim())
  const want = ['New terminal', 'Spawn 4', 'Group', 'Orchestrator', 'Pause all', 'Resume', 'End all']
  if (pills.join('|') !== want.join('|')) fail(`the pills: ${pills.join(', ')}`)
  const field = page.getByTestId('command-bar')
  if ((await field.getAttribute('placeholder')) !== 'Write a task, Main splits it · @name for one · spawn 2 codex') fail(`the field: ${await field.getAttribute('placeholder')}`)
  if (!(await page.getByTestId('hint').innerText()).startsWith('Try:')) fail(`the hint: ${await page.getByTestId('hint').innerText()}`)
  if ((await page.getByTestId('empty').locator('h2').innerText()) !== 'This workspace is empty') fail('the empty workspace is not in English')
  if (!(await page.getByTestId('live-count').innerText()).includes('live')) fail('the live count is not in English')
  if ((await page.getByRole('button', { name: 'Tasks', exact: true }).count()) !== 1) fail('no «Tasks» button on the right')
  step('Settings → English reloads the page: <html lang="en">, the pills, the field, «Try:», the empty workspace, «live», «Tasks»')

  // Everything on the page, open panels included: its text (language names in the lists aside),
  // tooltips, labels for screen readers and placeholders.
  // Raw text (a CSS capital «HAZIR» still reads «hazır» here) and words without the letters only Azerbaijani has.
  const leftovers = (where) =>
    page.evaluate((where) => {
      const AZ = /[əğıöüşçƏĞİÖÜŞÇ]|\b(qrup|kart|qeyd|orkestrator|yeni|bitdi|yox)\b/i
      const bad = (value) => AZ.test(value)
      const found = []
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
        // Lists of languages, and what the vault and files say (task text, notes, file previews), are not the interface.
        acceptNode: (node) =>
          node.parentElement?.closest('select, script, style, .task-text, .docs-body, .files-preview-body, .docs-tree, .files-tree')
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_ACCEPT,
      })
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        const text = node.data.trim()
        if (text && bad(text)) found.push(`${where} text: ${text}`)
      }
      for (const el of document.querySelectorAll('[title], [aria-label], [placeholder]')) {
        for (const attr of ['title', 'aria-label', 'placeholder']) {
          const value = el.getAttribute(attr)
          if (value && bad(value)) found.push(`${where} ${attr}: ${value}`)
        }
      }
      return found
    }, where)
  const left = []
  const look = async (where) => left.push(...(await leftovers(where)))
  const closeWith = async (selector) => {
    await page.keyboard.press('Escape')
    await until(`${selector} closed`, async () => (await page.locator(selector).count()) === 0)
  }

  await page.getByTestId('settings-open').click()
  await page.getByTestId('settings').waitFor()
  if ((await page.getByTestId('speech-lang').inputValue()) !== 'en-US') fail(`the voice language is ${await page.getByTestId('speech-lang').inputValue()}, not en-US`)
  await look('board + settings')
  await shot('1-english.png')
  await closeWith('[data-testid="settings"]')

  await page.getByTestId('rail-open').click()
  await page.getByTestId('spawn-list').waitFor()
  await look('agent list')
  await shot('2-agents.png')
  await closeWith('[data-testid="spawn-list"]')

  await page.getByTestId('pills').locator('.pill', { hasText: 'Spawn 4' }).click()
  await page.getByTestId('composer').waitFor()
  await look('composer')
  await closeWith('[data-testid="composer"]')

  await page.getByTestId('history-button').click()
  await page.getByTestId('thread').waitFor()
  await look('thread')
  await page.getByTestId('history-button').click()
  await until('the thread closed', async () => (await page.getByTestId('thread').count()) === 0)

  await page.getByTestId('bell').click()
  await page.getByTestId('bell-pop').waitFor()
  await look('questions')
  await closeWith('[data-testid="bell-pop"]')

  await page.getByTestId('usage-open').click()
  await page.getByTestId('usage-panel').waitFor()
  await until('the usage report', async () => (await page.locator('.usage-today').count()) === 1 || (await page.locator('.usage-error').count()) === 1)
  await look('usage')
  await shot('3-usage.png')
  await closeWith('[data-testid="usage-panel"]')

  await page.getByTestId('home-button').click()
  await page.getByTestId('home').waitFor()
  await page.getByTestId('home-row').first().waitFor()
  await page.waitForTimeout(250)
  await look('projects')
  await shot('4-projects.png')
  if ((await page.getByTestId('home').count()) !== 1) fail('the projects closed by themselves')
  await page.getByTestId('home-back').click()
  await until('back on the board', async () => (await page.getByTestId('home').count()) === 0)

  // Cards (T-096): two shells in a group, a note, a checklist, a text, a shape, an orchestrator wiring; both menus.
  const bar = page.getByTestId('command-bar')
  const cards = page.getByTestId('terminal-card')
  await bar.fill('spawn 2 shell')
  await bar.press('Enter')
  await until('two shells ready', async () => (await page.locator('[data-testid="terminal-card"][data-phase="ready"]').count()) === 2)
  for (const what of ['sticky', 'checklist', 'text', 'rect', 'orchestrator']) await quickAdd(page, what)
  await page.locator('.zoom').getByRole('button', { name: 'Show everything' }).click()
  await sleep(400)
  await cards.nth(0).locator('.card-name').click()
  await cards.nth(1).locator('.card-name').click({ modifiers: ['Control'] })
  await page.keyboard.press('Control+g')
  await page.getByTestId('group').waitFor()
  await until('the group counts its cards', async () => (await page.getByTestId('group-count').innerText()).startsWith('2 cards'))
  const names = [await page.getByTestId('group').locator('.group-name').textContent(), await page.getByTestId('orchestrator').locator('.card-name').textContent()]
  if (names.join('|') !== 'Group 1|Orchestrator') fail(`new nodes are named ${names.join(', ')}`)
  await page.getByTestId('group-style').click()
  await page.getByTestId('group-style-pop').waitFor()
  await look('cards')
  await page.keyboard.press('Escape')
  await page.getByTestId('orchestrator').locator('button', { hasText: 'Wire' }).first().click()
  await page.getByTestId('orch-linking').waitFor()
  await look('wiring')
  await shot('5-cards.png')
  await page.keyboard.press('Escape')
  await until('wiring over', async () => (await page.getByTestId('orch-linking').count()) === 0)
  await cards.nth(0).locator('.card-name').click({ button: 'right' })
  await page.getByTestId('node-menu').waitFor()
  await look('card menu')
  await page.keyboard.press('Escape')
  await until('the card menu closed', async () => (await page.getByTestId('node-menu').count()) === 0)
  await page.mouse.click(1300, 120, { button: 'right' })
  const ring = page.getByTestId('radial-menu')
  await ring.getByTestId('radial-item').first().waitFor()
  await ring.locator('[data-testid="radial-item"][data-action="paste"]').hover({ force: true })
  await sleep(300)
  await look('board menu')
  await shot('6-menu.png')
  await page.keyboard.press('Escape')
  await until('the board menu closed', async () => (await ring.count()) === 0)

  // What App.tsx says (T-098): a placing hint, a toast, a command error, the thread's report and «You».
  await page.getByTestId('spawn-sticky').click()
  await page.getByTestId('placing-hint').waitFor()
  await look('placing hint')
  await page.keyboard.press('Escape')
  await until('the hint gone', async () => (await page.getByTestId('placing-hint').count()) === 0)
  await page.mouse.click(700, 680)
  await page.keyboard.press('Control+g')
  await until('a toast', async () => (await page.getByTestId('toast').count()) > 0)
  await look('toast')
  if (!(await page.getByTestId('toast').last().innerText()).startsWith('Select cards first')) fail(`the toast: ${await page.getByTestId('toast').last().innerText()}`)
  await bar.fill('@nobody hello')
  await bar.press('Enter')
  await sleep(400)
  await look('command error')
  await bar.fill('@shell-1 echo english')
  await bar.press('Enter')
  const threadButton = page.locator('.commandbar').getByTestId('history-button')
  await threadButton.click()
  const thread = page.getByTestId('thread')
  await thread.waitFor()
  await until('the report', async () => (await thread.getByTestId('thread-report').allInnerTexts()).some((r) => r.includes('shell 1 finished')), 8000)
  if (!(await thread.getByTestId('thread-command').last().innerText()).startsWith('You')) fail('the thread does not say «You»')
  await look('thread report')
  await shot('10-thread.png')
  await threadButton.click()

  // Side panels (T-097): tasks with one in review, its detail, the mission map and its inspector, layers, files, notes, a loop.
  const task = (title, extra = {}) => ({ title, role: 'backend', files: ['crates/**'], task: `${title}.`, criteria: ['it works'], context: 'A test task.', ...extra })
  await mcp('create_task', task('Build the API', { owner: 'claude', task: 'Build the API.\n\n## Plan\n- one route' }))
  await mcp('create_task', task('Build the panel', { depends_on: ['T-001'] }))
  await mcp('claim_task', { id: 'T-001' })
  await mcp('finish_task', { id: 'T-001', result: 'Done.', met: [1] })
  const panel = async (button, testId, where) => {
    await page.getByRole('button', { name: button, exact: true }).click()
    await page.getByTestId(testId).waitFor()
    await sleep(300)
    await look(where)
  }
  await panel('Tasks', 'tasks-panel', 'tasks')
  await until('the tasks', async () => (await page.getByTestId('task-card').count()) === 2)
  await look('tasks')
  if ((await page.getByTestId('col-review').locator('h3').innerText()).trim().replace(/\d+$/, '').trim() !== 'Review') fail('the review column')
  await page.locator('[data-testid="task-card"][data-id="T-001"]').click()
  await page.getByTestId('task-decide').waitFor()
  await page.getByTestId('review-reject').click()
  await look('a task in review')
  if (!(await page.getByTestId('task-detail').innerText()).includes('take T-001')) fail('the command to give is not «take T-001»')
  // The sections the server wrote in Azerbaijani show in English (T-101); one it does not know stays as written.
  const sections = async () => (await page.getByTestId('task-detail').locator('.task-text h4').allTextContents()).map((h) => h.trim())
  const english = await sections()
  for (const name of ['Task', 'Plan', 'Criteria', 'Context', 'Result']) if (!english.includes(name)) fail(`the detail's sections are ${english.join(', ')}`)
  if (english.some((h) => /[əğıöüşçƏĞİÖÜŞÇ]/.test(h))) fail(`an Azerbaijani section: ${english.join(', ')}`)
  await shot('7-task.png')
  await page.getByRole('button', { name: 'Tasks', exact: true }).click()
  await panel('Mission map', 'mission', 'mission map')
  await page.getByTestId('mission-row').first().click()
  await page.getByTestId('inspector-phase').waitFor()
  await look('inspector')
  await shot('8-mission.png')
  await page.getByRole('button', { name: 'Mission map', exact: true }).click()
  await panel('Layers', 'layers', 'layers')
  await page.getByRole('button', { name: 'Layers', exact: true }).click()
  await panel('Files', 'files', 'files')
  await page.getByTestId('files-row').filter({ hasText: 'README.md' }).first().click()
  await page.locator('.files-preview-body').waitFor()
  await look('a file')
  await page.getByRole('button', { name: 'Files', exact: true }).click()
  await panel('Notes', 'docs', 'notes')
  await page.getByRole('button', { name: 'Notes', exact: true }).click()
  await cards.nth(1).locator('.card-name').click()
  await page.getByTestId('loop-add').first().click()
  await page.getByTestId('loop-form').waitFor()
  await look('a loop')
  await shot('9-loop.png')
  await page.getByTestId('loop-form').press('Escape')

  if (left.length) fail(`Azerbaijani left in English:\n  ${[...new Set(left)].join('\n  ')}`)
  step('no Azerbaijani on the empty board, in Settings, the agent list, the composer, the thread, the questions, the usage panel and the projects: text, tooltips, labels, placeholders')
  step('none on the cards either: two shells in a group (its colour and role open), a note, a checklist, a text, a shape, an orchestrator while wiring, the card menu and the board menu')
  step('nor in the side panels: tasks (a task in review, sending it back, «take T-001», the sections Task, Plan, Criteria, Context, Result), the mission map and its inspector, layers, files with a preview, notes, a loop')
  step('nor in what the board says: a placing hint, the toast «Select cards first…», an unknown @name, the thread («You», «shell 1 finished»); new nodes get English names (Group 1, Orchestrator, Note …)')
  step('the voice language, never picked, is en-US with the English interface')

  // A voice language that was picked stays picked.
  await page.getByTestId('settings-open').click()
  await page.getByTestId('speech-lang').selectOption('ru-RU')
  await page.keyboard.press('Escape')
  await page.reload()
  await until('after a reload', async () => (await pill.count()) === 1 && (await pill.innerText()).trim() === 'New terminal')
  await page.getByTestId('settings-open').click()
  if ((await page.getByTestId('speech-lang').inputValue()) !== 'ru-RU') fail('the picked voice language did not outlive the reload')
  await page.keyboard.press('Escape')
  step('English outlives a reload; the picked voice language (ru-RU) too')

  await pick('az')
  if ((await pill.innerText()).trim() !== 'Yeni terminal' || (await page.locator('html').getAttribute('lang')) !== 'az') fail('back to Azerbaijani failed')
  await page.getByTestId('settings-open').click()
  if ((await page.getByTestId('speech-lang').inputValue()) !== 'ru-RU') fail('the picked voice language did not stay')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Tapşırıqlar', exact: true }).click()
  await page.locator('[data-testid="task-card"][data-id="T-001"]').click()
  await page.getByTestId('task-detail').locator('.task-text h4').first().waitFor()
  const azerbaijani = await sections()
  for (const name of ['Tapşırıq', 'Plan', 'Meyar', 'Kontekst', 'Nəticə']) if (!azerbaijani.includes(name)) fail(`in Azerbaijani the sections are ${azerbaijani.join(', ')}`)
  if (consoleErrors.length) fail(`console errors:\n  ${consoleErrors.join('\n  ')}`)
  step('Settings → Azərbaycanca brings it back; the picked voice language stays; the task\'s sections are Tapşırıq, Plan, Meyar …; no console errors')
}, { tasks: true })
