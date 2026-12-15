// Browser check of workspace tasks (T-048): a task made by an agent on the
// board belongs to that agent's workspace; the task panel shows this
// workspace's tasks (and those of none) unless «Hamısı» is picked, where a
// task of another workspace carries its name; an agent's list and its next
// task stay in its own workspace.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/scope.mjs

import { fail, quickAdd, scenario, until } from './harness.mjs'

await scenario(
  'scope',
  Number(process.env.ORCH_E2E_PORT ?? 7758),
  async ({ page, shot, step, mcp }) => {
    const cards = page.getByTestId('terminal-card')
    const task = (title, extra = {}) => ({ title, role: 'frontend', files: [`web/${title.length}/**`], task: `${title}.`, criteria: ['işləyir'], context: 'Sınaq.', ...extra })
    const sessionOf = async (n) => {
      await until(`card ${n} running`, async () => (await cards.count()) >= n && !!(await cards.nth(n - 1).getAttribute('data-session')))
      return (await cards.nth(n - 1).getAttribute('data-session')) ?? ''
    }

    // Made while no card of the agent is on the board: no workspace.
    await mcp('create_task', task('Hər yerə aid'))
    // Workspace 1: a lead makes a task.
    await quickAdd(page, 'claude')
    const one = await sessionOf(1)
    await mcp('create_task', task('Birinci işi', {}), { session: one })

    // Workspace 2: another lead, another task.
    await page.locator('.tab-add').click()
    await until('second workspace', async () => (await page.getByTestId('tab').count()) === 2)
    await quickAdd(page, 'claude')
    await until('one card on screen', async () => (await cards.count()) === 1)
    const two = await sessionOf(1)
    if (two === one) fail('the second workspace shows the first card')
    await mcp('create_task', task('İkinci workspace işi'), { session: two })

    await page.getByTestId('tasks-toggle').click()
    await page.getByTestId('tasks-panel').waitFor()
    const ids = async () => (await page.getByTestId('task-card').evaluateAll((els) => els.map((e) => e.dataset.id))).sort().join(',')
    await page.getByTestId('tasks-scope-here').click()
    await until('this workspace only', async () => (await ids()) === 'T-001,T-003')
    await page.getByTestId('tasks-scope-all').click()
    await until('every task', async () => (await ids()) === 'T-001,T-002,T-003')
    const chip = await page.locator('[data-testid="task-card"][data-id="T-002"] [data-testid="task-ws"]').innerText()
    if (chip !== 'Workspace 1') fail(`T-002's workspace chip says «${chip}»`)
    if (await page.locator('[data-testid="task-card"][data-id="T-001"] [data-testid="task-ws"]').count()) fail('the task of no workspace carries a chip')
    await shot('1-all.png')
    await page.getByTestId('tasks-scope-here').click()
    await until('back to this workspace', async () => (await ids()) === 'T-001,T-003')
    step('the panel shows this workspace\'s tasks and those of none; «Hamısı» adds T-002 with «Workspace 1» on it')

    const listed = await mcp('list_tasks', {}, { session: one })
    if (!listed.includes('T-001') || !listed.includes('T-002') || listed.includes('T-003') || !listed.includes('1 of other workspaces not shown')) fail(`list_tasks in workspace 1: ${listed}`)
    const claimed = await mcp('claim_task', {}, { session: two })
    if (!claimed.startsWith('You hold T-001')) fail(`next task in workspace 2: ${claimed.slice(0, 80)}`)
    const next = await mcp('claim_task', {}, { session: two })
    if (!next.startsWith('You hold T-003')) fail(`then: ${next.slice(0, 80)}`)
    step('an agent lists its own workspace\'s tasks, and its next tasks skip T-002 of the other workspace')
  },
  { tasks: true, fakeAgents: ['claude'] },
)
