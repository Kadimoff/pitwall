// Browser check of the brain (T-205), against the real server: an agent
// writes notes that link each other with [[ ]] and name a task, and links
// two with link_notes; the «Qeydlər» panel's «Beyin» view draws the notes,
// the task, the writer and a note linked to but not written yet, the most
// linked note the largest. A click on a note shows its entries; on the task,
// the entries naming it; on the note not written yet, the form to write it.
// A [[link]] in an entry opens the note it names.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/brain-graph.mjs

import { fail, quickAdd, scenario, until } from './harness.mjs'

await scenario(
  'brain-graph',
  Number(process.env.ORCH_E2E_PORT ?? 7775),
  async ({ page, shot, step, mcp }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const cards = page.getByTestId('terminal-card')
    await quickAdd(page, 'claude')
    await until('the terminal', async () => (await cards.count()) === 1 && (await cards.first().getAttribute('data-session')) !== '')
    const session = (await cards.first().getAttribute('data-session')) ?? ''

    // 1. An agent writes three notes and links two.
    const write = (title, text) => mcp('write_note', { title, text }, { session })
    await write('API qərarları', 'T-012 üçün POST /api/clone. Rənglər üçün [[Dizayn]].')
    await write('Dizayn', 'Xəta rəngi qırmızı. [[Animasiyalar]] sonra yazılacaq.')
    await write('T-012: login', 'Login bitdi.')
    const linked = await mcp('link_notes', { from: 'T-012: login', to: 'API qərarları', why: 'endpoint' }, { session })
    if (!linked.includes('now links to «API qərarları»')) fail(`link_notes: ${linked}`)
    const whole = await mcp('read_note', { title: 'api qərarları' }, { session })
    if (!whole.includes('Linked from: [[T-012: login]]') || !whole.includes('Links to: [[Dizayn]]')) fail(`read_note: ${whole}`)
    step('write_note with [[ ]] and T-012, link_notes and read_note work against the real server')

    // 2. The brain view draws them.
    await page.getByTestId('notes-toggle').click()
    const panel = page.getByTestId('notes')
    await panel.getByTestId('notes-view-graph').click()
    const nodes = panel.getByTestId('brain-node')
    const node = (kind, label) => panel.locator(`[data-testid=brain-node][data-kind="${kind}"][data-label="${label}"]`)
    await until('the brain', async () => (await nodes.count()) === 6)
    for (const [kind, label] of [
      ['note', 'API qərarları'],
      ['note', 'Dizayn'],
      ['note', 'T-012: login'],
      ['task', 'T-012'],
      ['author', 'claude'],
      ['missing', 'Animasiyalar'],
    ]) {
      if ((await node(kind, label).count()) !== 1) fail(`no ${kind} «${label}» in the brain`)
    }
    if ((await panel.getByTestId('brain-edge').count()) !== 8) fail(`lines: ${await panel.getByTestId('brain-edge').count()}`)
    const radius = async (kind, label) => Number(await node(kind, label).locator('circle').getAttribute('r'))
    if (!((await radius('note', 'API qərarları')) > (await radius('note', 'Dizayn')))) fail('the most linked note is not the largest')
    await node('note', 'API qərarları').hover()
    await until('its neighbours lit', async () => (await panel.locator('.brain-node.is-dim').count()) === 1)
    if ((await node('missing', 'Animasiyalar').getAttribute('class')).includes('is-dim') === false) fail('a node it does not meet is not dimmed')
    await shot('1-brain.png')
    step('«Beyin» draws 3 notes, the task, the writer and the note not written yet, with 8 lines; the most linked is the largest; hovering lights its neighbours')

    // 3. A click on a note shows its entries; a [[link]] in one opens the note it names.
    await node('note', 'API qərarları').locator('circle').click()
    const entries = panel.getByTestId('notes-entry')
    await until('the note\'s entries', async () => (await entries.count()) === 1 && (await panel.locator('.notes-title.is-on').innerText()).includes('API qərarları'))
    await panel.getByTestId('wiki-link').filter({ hasText: 'Dizayn' }).first().click()
    await until('Dizayn shown', async () => (await panel.locator('.notes-title.is-on').innerText()).includes('Dizayn'))
    step('a note in the brain opens its entries; a [[link]] in an entry opens the note it names')

    // 4. The task: the entries naming it. The note not written yet: the form to write it.
    await panel.getByTestId('notes-view-graph').click()
    await node('task', 'T-012').locator('circle').click()
    await until('the entries naming T-012', async () => (await panel.getByTestId('notes-search').inputValue()) === 'T-012' && (await entries.count()) >= 2)
    await panel.getByTestId('notes-view-graph').click()
    await node('missing', 'Animasiyalar').locator('text').click()
    await until('the form for it', async () => (await panel.getByTestId('notes-new-title').inputValue()) === 'Animasiyalar')
    await until('the text field takes the keyboard', async () => (await page.evaluate(() => `${document.activeElement?.tagName}:${document.activeElement?.getAttribute('data-testid')}`)) === 'TEXTAREA:notes-new-text', 3000).catch(async () =>
      fail(`the text field does not take the keyboard: ${await page.evaluate(() => `${document.activeElement?.tagName}:${document.activeElement?.getAttribute('data-testid')}`)}`),
    )
    step('the task opens the entries naming it; the note not written yet opens the form to write it')

    // 5. Written by a person here, it is a note of the brain.
    await page.keyboard.type('Keçid 200ms.')
    await panel.getByTestId('notes-send').click()
    await panel.getByTestId('notes-view-graph').click()
    await until('Animasiyalar written', async () => (await node('note', 'Animasiyalar').count()) === 1 && (await node('missing', 'Animasiyalar').count()) === 0)
    await shot('2-brain-written.png')
    step('written from the form, «Animasiyalar» is a note of the brain, no longer one not written')
  },
  { tasks: true, fakeAgents: ['claude'] },
)
