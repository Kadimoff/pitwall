// The «Cron» panel (T-219): a shell job runs when its minute comes and shows
// its output and code; a task goes to Main, or is left out without one; jobs
// are edited, turned off, stopped and deleted, and kept in `cron.json`.
// Waits for a real minute, so it takes up to 60 s.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/cron.mjs

import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fail, scenario, screenText, showTerminal, until } from './harness.mjs'

await scenario(
  'cron',
  Number(process.env.ORCH_E2E_PORT ?? 7872),
  async ({ page, shot, step, board }) => {
    const file = join(dirname(board), 'cron.json')
    await page.getByTestId('empty').waitFor()
    await page.getByTestId('cron-toggle').click()
    await page.getByTestId('cron-panel').waitFor()
    const job = (name) => page.getByTestId('cron-job').filter({ hasText: name })
    const outcome = (name, is) => until(`${name}: ${is}`, async () => (await job(name).getAttribute('data-outcome')) === is, 75000)
    const add = async (name, action, text, schedule) => {
      await page.getByTestId('cron-new').click()
      await page.getByTestId('cron-name').fill(name)
      await page.getByTestId(`cron-${action}`).click()
      await page.getByTestId('cron-text').fill(text)
      await page.getByTestId('cron-schedule').fill(schedule)
      await until('the next times', async () => (await page.getByTestId('cron-next').innerText()).startsWith('Növbəti:'))
      await page.getByTestId('cron-save').click()
      await job(name).waitFor()
    }

    await page.getByTestId('cron-new').click()
    await page.getByTestId('cron-name').fill('x')
    await page.getByTestId('cron-text').fill('x')
    await page.getByTestId('cron-schedule').fill('61 * * * *')
    await until('the wrong schedule to be told', async () => (await page.getByTestId('cron-next').innerText()).includes('minute'))
    if (await page.getByTestId('cron-save').isEnabled()) fail('a wrong schedule can be saved')
    await shot('1-form.png')
    await page.getByTestId('cron-cancel').click()
    step('a wrong schedule is told as it is typed and cannot be saved')

    await add('hər dəqiqə', 'shell', 'echo salam; pwd; exit 3', '* * * * *')
    await add('uzun', 'shell', 'sleep 300', '0 0 1 1 *')
    await add('səhər', 'main', 'kill hamı', '0 9 * * 1-5')

    await job('səhər').getByTestId('cron-run').click()
    await outcome('səhər', 'no_main')
    step('a task for Main without a Main is left out, and says so')

    await job('uzun').getByTestId('cron-run').click()
    await job('uzun').getByTestId('cron-stop').click()
    await outcome('uzun', 'stopped')
    step('a job that runs can be stopped')

    await outcome('hər dəqiqə', 'failed')
    await job('hər dəqiqə').getByTestId('cron-output-toggle').click()
    const output = await job('hər dəqiqə').getByTestId('cron-output').innerText()
    if (!output.startsWith('salam\n/')) fail(`output: ${output}`)
    if (!(await job('hər dəqiqə').getByTestId('cron-last').innerText()).includes('kod 3')) fail('the code is not shown')
    await shot('2-jobs.png')
    step('its minute came: the shell job ran by itself, its output and code are shown')

    await page.getByTestId('command-bar').fill('hazır ol')
    await page.getByTestId('command-bar').press('Enter')
    const main = page.getByTestId('terminal-card').first()
    await main.waitFor()
    await showTerminal(main)
    await until('Main on the saved board', () => existsSync(board) && readFileSync(board, 'utf8').includes('"main"'))
    await job('səhər').getByTestId('cron-run').click()
    await outcome('səhər', 'ok')
    await until('the task in Main', async () => (await screenText(main)).replace(/\n/g, '').includes('[cron «səhər»]: kill hamı'))
    step('with a Main the task is typed into it, under the job’s name')

    await job('hər dəqiqə').getByTestId('cron-toggle-job').click()
    await until('the job off', async () => (await job('hər dəqiqə').innerText()).includes('sönülüdür'))
    await job('uzun').getByTestId('cron-edit').click()
    await page.getByTestId('cron-name').fill('dəyişmiş')
    await page.getByTestId('cron-save').click()
    await job('dəyişmiş').waitFor()
    await job('səhər').getByTestId('cron-delete').click()
    if ((await job('səhər').count()) !== 1) fail('one click deletes a job')
    await job('səhər').getByTestId('cron-delete').click()
    await until('the job gone', async () => (await job('səhər').count()) === 0)
    const kept = JSON.parse(readFileSync(file, 'utf8')).jobs.map((j) => [j.name, j.enabled])
    if (JSON.stringify(kept) !== JSON.stringify([['hər dəqiqə', false], ['dəyişmiş', true]])) fail(`kept: ${JSON.stringify(kept)}`)
    if ((statSync(file).mode & 0o777) !== 0o600) fail('cron.json can be read by others')
    step('turned off, edited, deleted with two clicks; cron.json has the same, for the person only')
  },
  { fakeAgents: ['claude'] },
)
