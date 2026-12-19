// Browser check of the task board (T-014, T-015): agents move tasks through
// `/mcp`, the kanban shows each move within 2 s, a task is handed to a
// terminal, and the person approves or rejects work in review.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/tasks.mjs

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fail, hasLine, scenario, screenText, sleep, until, quickAdd } from './harness.mjs'

const LIMIT_MS = 2000

await scenario(
  'tasks',
  Number(process.env.ORCH_E2E_PORT ?? 7792),
  async ({ page, shot, step, mcp, taskDir }) => {
    const card = (id) => page.locator(`[data-testid="task-card"][data-id="${id}"]`)
    const column = (status) => page.getByTestId(`col-${status}`)
    const task = (title, role, extra = {}) => ({
      title,
      role,
      files: [role === 'frontend' ? 'web/**' : 'crates/**'],
      task: `${title}.`,
      criteria: ['işləyir', 'test keçir'],
      context: 'Sınaq tapşırığı.',
      ...extra,
    })

    await mcp('create_task', task('API yaz', 'backend', { owner: 'claude' }))
    await mcp('create_task', task('Paneli qur', 'frontend', { depends_on: ['T-001'] }))

    await page.getByTestId('empty').waitFor()
    await page.getByTestId('tasks-toggle').click()
    await page.getByTestId('tasks-panel').waitFor()
    await until('two tasks to do', async () => (await column('todo').getByTestId('task-card').count()) === 2)
    if (!(await card('T-002').innerText()).includes('T-001')) fail('T-002 does not say it waits on T-001')
    step('the panel lists the tasks made through /mcp; T-002 shows it waits on T-001')

    // S-109 (T-129): the panel's left edge changes its width; it is remembered.
    {
      const panel = page.getByTestId('tasks-panel')
      const handle = page.getByTestId('tasks-resize')
      const wide = async () => Math.round((await panel.boundingBox()).width)
      const colWide = async () => Math.round((await column('todo').boundingBox()).width)
      const screen = page.viewportSize().width
      const start = await wide()
      const startCol = await colWide()
      if (start !== Math.min(780, screen - 360)) fail(`the panel starts ${start} px wide`)
      const edge = await handle.boundingBox()
      await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2)
      await page.mouse.down()
      await page.mouse.move(edge.x + edge.width / 2 - 300, edge.y + edge.height / 2, { steps: 10 })
      await page.mouse.up()
      const dragged = await wide()
      if (Math.abs(dragged - Math.min(start + 300, screen - 360)) > 2) fail(`dragged 300 px left, the panel is ${dragged} px (was ${start})`)
      if ((await colWide()) < startCol + 60) fail(`the columns did not widen: ${startCol} → ${await colWide()}`)
      await shot('0-wider.png')
      // Remembered: closed and opened, and after a reload.
      await page.getByTestId('tasks-toggle').click()
      await until('closed', async () => (await panel.count()) === 0)
      await page.getByTestId('tasks-toggle').click()
      await panel.waitFor()
      if (Math.abs((await wide()) - dragged) > 1) fail(`reopened at ${await wide()} px, not ${dragged}`)
      await page.reload()
      await panel.waitFor()
      if (Math.abs((await wide()) - dragged) > 1) fail(`after a reload ${await wide()} px, not ${dragged}`)
      // Keys: ← wider, → narrower, 32 px a press; no wider than the screen allows.
      await handle.focus()
      await page.keyboard.press('ArrowRight')
      await until('→ narrows by 32', async () => Math.abs((await wide()) - (dragged - 32)) <= 1, 2000)
      for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowLeft')
      if ((await wide()) > screen - 360 + 1) fail(`the panel grew past the screen: ${await wide()} of ${screen}`)
      if ((await handle.getAttribute('aria-valuenow')) !== String(await wide())) fail('the handle does not say the width')
      // A double click: the usual width again.
      await handle.dblclick()
      await until('the usual width', async () => (await wide()) === start, 2000)
      if (await page.evaluate(() => localStorage.getItem('orch.tasksWidth'))) fail('the usual width is still stored as a dragged one')
      step(`the panel's left edge: dragged 300 px it is ${dragged} px wide (was ${start}), the columns too; kept on reopen and reload; ← → by 32, never past the screen; a double click puts it back`)
    }

    // S-122 (T-131): every side panel's left edge does the same, each width its own.
    {
      const sizes = []
      for (const [id, usual] of [['mission', 340], ['files', 380], ['docs', 460], ['layers', 320]]) {
        const panel = page.getByTestId(id)
        const wide = async () => Math.round((await panel.boundingBox()).width)
        await page.getByTestId(`${id}-toggle`).click()
        await panel.waitFor()
        await sleep(200)
        const start = await wide()
        if (start !== usual) fail(`${id} opens ${start} px wide, not ${usual}`)
        const edge = await page.getByTestId(`${id}-resize`).boundingBox()
        await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2)
        await page.mouse.down()
        await page.mouse.move(edge.x + edge.width / 2 - 200, edge.y + edge.height / 2, { steps: 8 })
        await page.mouse.up()
        const dragged = await wide()
        if (Math.abs(dragged - (start + 200)) > 2) fail(`${id}: dragged 200 px left, it is ${dragged} px (was ${start})`)
        if (id === 'docs') await shot('0b-docs-wider.png')
        await page.getByTestId(`${id}-toggle`).click()
        await until(`${id} closed`, async () => (await panel.count()) === 0)
        await page.getByTestId(`${id}-toggle`).click()
        await panel.waitFor()
        if (Math.abs((await wide()) - dragged) > 1) fail(`${id} reopened at ${await wide()} px, not ${dragged}`)
        await page.getByTestId(`${id}-resize`).dblclick()
        await until(`${id} back to ${usual}`, async () => (await wide()) === usual, 2000)
        await page.getByTestId(`${id}-toggle`).click()
        await until(`${id} closed`, async () => (await panel.count()) === 0)
        sizes.push(`${id} ${start}→${dragged}`)
      }
      if (await page.evaluate(() => ['orch.missionWidth', 'orch.filesWidth', 'orch.docsWidth', 'orch.layersWidth'].some((k) => localStorage.getItem(k))))
        fail('a width put back by a double click is still stored')
      await page.getByTestId('tasks-toggle').click()
      await page.getByTestId('tasks-panel').waitFor()
      step(`the other side panels' left edges too, each remembered on its own: ${sizes.join(', ')}; a double click puts each back`)
    }

    /** Runs an MCP call and times how long the card takes to reach `status`. */
    const move = async (id, status, call) => {
      await call()
      const start = Date.now()
      await until(`${id} in ${status}`, async () => (await card(id).getAttribute('data-status')) === status, LIMIT_MS + 1000)
      const took = Date.now() - start
      if (took > LIMIT_MS) fail(`${id} reached ${status} after ${took} ms`)
      return took
    }

    const claimed = await move('T-001', 'in_progress', () => mcp('claim_task', { id: 'T-001' }))
    if (!(await column('in_progress').locator('[data-id="T-001"]').count())) fail('T-001 is not in the «İşdə» column')
    if (!(await card('T-001').innerText()).includes('claude')) fail('the card does not say who works on it')
    await shot('1-claimed.png')
    step(`claim_task → «İşdə» column in ${claimed} ms`)

    const finished = await move('T-001', 'review', () => mcp('finish_task', { id: 'T-001', result: 'Hazırdır.', met: [1, 2] }))
    await until('review badge', async () => (await page.locator('.toolbar-badge').innerText().catch(() => '')) === '1')
    step(`finish_task → «Review» column in ${finished} ms; the toolbar badge says 1`)

    await page.getByTestId('tasks-toggle').click()
    await until('panel closed', async () => (await page.getByTestId('tasks-panel').count()) === 0)
    await quickAdd(page, 'shell')
    const shell = page.locator('[data-testid="terminal-card"]').first()
    await shell.waitFor()
    await until('shell prompt', async () => (await screenText(shell)).trim().length > 0)
    await page.getByTestId('tasks-toggle').click()
    await card('T-002').click()
    const detail = page.getByTestId('task-detail')
    await detail.waitFor()
    await until('task text', async () => (await detail.locator('.markdown').innerText().catch(() => '')).includes('test keçir'))
    if ((await detail.locator('.check').count()) !== 2) fail('the criteria are not shown as check items')
    await shot('2-detail.png')
    step('a click opens the task: its facts and its text, criteria as check items')

    const options = await page.getByTestId('give-select').locator('option').allInnerTexts()
    if (!options.some((o) => o.startsWith('shell 1'))) fail(`no shell to choose: ${options}`)
    await page.getByTestId('give-button').click()
    await until('command in the shell', async () => (await screenText(shell)).includes('T-002-ni götür'))
    await until('shell ran it', async () => hasLine(await screenText(shell), '.*T-002-ni.*(not found|tapılmadı).*'))
    step('«Agentə ver» typed «T-002-ni götür» into the chosen terminal and pressed Enter')

    await page.keyboard.press('Escape')
    await page.getByTestId('col-todo').waitFor()
    await page.reload()
    await page.getByTestId('tasks-panel').waitFor()
    await until('state after reload', async () => (await card('T-001').getAttribute('data-status')) === 'review')
    step('Esc goes back to the columns; after reload the panel is open again')

    // The person decides from the board: reject needs a reason, then approve.
    const badge = () => page.locator('.toolbar-badge').innerText().catch(() => '')
    const decideOn = async (id) => {
      await card(id).click()
      await page.getByTestId('task-decide').waitFor()
    }
    await decideOn('T-001')
    await page.getByTestId('review-reject').click()
    if (await page.getByTestId('review-reject-confirm').isEnabled()) fail('a rejection without a reason can be sent')
    await page.getByTestId('review-text').fill('Testlər yoxdur')
    await shot('3-reject.png')
    let start = Date.now()
    await page.getByTestId('review-reject-confirm').click()
    await page.keyboard.press('Escape')
    await until('T-001 back to do', async () => (await card('T-001').getAttribute('data-status')) === 'todo', LIMIT_MS + 1000)
    let took = Date.now() - start
    if (took > LIMIT_MS) fail(`the rejected task moved after ${took} ms`)
    await until('badge gone', async () => (await badge()) === '')
    const rejected = await mcp('get_task', { id: 'T-001' })
    if (!JSON.stringify(rejected).includes('insan: rədd edildi — Testlər yoxdur')) fail('the rejection is not in the task')
    step(`«Rədd et» needs a reason; the task went back to «Görüləcək» in ${took} ms, the badge cleared`)

    await mcp('claim_task', { id: 'T-001' })
    await move('T-001', 'review', () => mcp('finish_task', { id: 'T-001', result: 'Testlər əlavə olundu.', met: [1, 2] }))
    await until('badge back', async () => (await badge()) === '1')
    await decideOn('T-001')
    await page.getByTestId('review-text').fill('yoxladım')
    start = Date.now()
    await page.getByTestId('review-approve').click()
    await until('decision shown', async () => (await page.getByTestId('task-decide').count()) === 0)
    await page.keyboard.press('Escape')
    await until('T-001 done', async () => (await card('T-001').getAttribute('data-status')) === 'done', LIMIT_MS + 1000)
    took = Date.now() - start
    if (took > LIMIT_MS) fail(`the approved task moved after ${took} ms`)
    await until('badge gone again', async () => (await badge()) === '')
    const approved = await mcp('get_task', { id: 'T-001' })
    if (!JSON.stringify(approved).includes('insan: qəbul edildi — yoxladım')) fail('the approval is not in the task')
    await shot('4-approved.png')
    step(`«Qəbul et» moved the task to «Bitib» in ${took} ms, with the note`)

    // D-021 (T-183): the person cancels a task not done yet, with a reason; it folds away.
    await mcp('create_task', task('Köhnə fikir', 'backend'))
    await until('T-003 to do', async () => (await card('T-003').getAttribute('data-status')) === 'todo')
    await card('T-003').click()
    await page.getByTestId('task-cancel').click()
    if (await page.getByTestId('task-cancel-confirm').isEnabled()) fail('a task can be cancelled without a reason')
    await page.getByTestId('task-cancel-reason').fill('T-002 bu işi görür')
    await page.getByTestId('task-cancel-confirm').click()
    await until('cancel form gone', async () => (await page.getByTestId('task-cancel-form').count()) === 0)
    if (!(await page.locator('.task-status').innerText()).includes('ləğv edildi')) fail('the task does not say it is cancelled')
    await page.keyboard.press('Escape')
    await until('cancelled folded away', async () => (await page.getByTestId('tasks-cancelled').count()) === 1)
    if ((await column('todo').locator('[data-id="T-003"]').count()) !== 0) fail('a cancelled task is still in «Görüləcək»')
    await page.getByTestId('tasks-cancelled').locator('summary').click()
    await card('T-003').waitFor()
    const cancelled = await mcp('get_task', { id: 'T-003' })
    if (!JSON.stringify(cancelled).includes('insan: ləğv edildi — T-002 bu işi görür')) fail('the reason is not in the task')
    const refusal = await mcp('claim_task', { id: 'T-003' }, { refused: true })
    if (!refusal.includes('cancelled')) fail(`claiming a cancelled task said: ${refusal}`)
    await shot('5-cancelled.png')
    step('«Tapşırığı ləğv et» needs a reason; the task folds into «Ləğv edilmiş» and nobody can claim it')

    // D-021 (T-184): several tasks in review approved with one click; an agent's check shows on the card.
    for (const title of ['Birinci', 'İkinci', 'Üçüncü']) await mcp('create_task', task(title, 'backend', { owner: 'claude', files: [`crates/${title}/**`] }))
    for (const id of ['T-004', 'T-005', 'T-006']) {
      await mcp('claim_task', { id })
      await mcp('finish_task', { id, result: 'Hazırdır.', met: [1] })
    }
    // On the team server an agent's approval leaves `reviewed_by` (here written by hand: locally it would be done).
    const file = join(taskDir, 'T-004.md')
    writeFileSync(file, readFileSync(file, 'utf8').replace('tags: [tapşırıq]\n', 'tags: [tapşırıq]\nreviewed_by: agy\n'))
    await until('three in review', async () => (await column('review').getByTestId('task-card').count()) === 3)
    await until('the check shows', async () => (await card('T-004').getByTestId('task-checked').count()) === 1)
    if (!(await card('T-004').getByTestId('task-checked').innerText()).includes('agy yoxladı')) fail('the check does not name the agent')
    if ((await card('T-005').getByTestId('task-checked').count()) !== 0) fail('an unchecked task shows a check')
    const approveMany = page.getByTestId('review-approve-picked')
    if (await approveMany.isEnabled()) fail('approving none is offered')
    await page.locator('[data-testid="review-pick"][data-id="T-004"]').check()
    await page.locator('[data-testid="review-pick"][data-id="T-006"]').check()
    if (!(await approveMany.innerText()).includes('(2)')) fail(`the button does not count the picked: ${await approveMany.innerText()}`)
    await shot('6-picked.png')
    await approveMany.click()
    await until('two done', async () => (await card('T-004').getAttribute('data-status')) === 'done' && (await card('T-006').getAttribute('data-status')) === 'done')
    if ((await card('T-005').getAttribute('data-status')) !== 'review') fail('an unpicked task was approved')
    await page.getByTestId('review-pick-all').check()
    if (!(await approveMany.innerText()).includes('(1)')) fail('«Hamısı» did not pick the one left')
    step('«Hamısı» and the boxes pick tasks in review, «Qəbul et (2)» approved just those; «agy yoxladı» shows on the checked card')

    await sleep(200)
  },
  { tasks: true },
)
