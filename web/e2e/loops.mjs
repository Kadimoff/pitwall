// Browser check of loops (T-054, P-26): a console picked on the board gets
// «Loop»; a loop every second stops by itself after three runs; a loop with a
// goal stops when the goal shows; «Dayandır» stops one at once; and a loop
// goes on while the page is closed, because the server runs it.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/loops.mjs

import { fail, quickAdd, scenario, screenText, sleep, until } from './harness.mjs'

await scenario('loops', Number(process.env.ORCH_E2E_PORT ?? 7754), async ({ page, url, shot, step }) => {
  const cards = page.locator('[data-testid="terminal-card"]')
  const card = cards.first()
  const chip = page.getByTestId('loop-chip')
  const state = () => chip.getAttribute('data-state').catch(() => null)
  const runs = async () => Number(await chip.getAttribute('data-runs'))
  const screen = async () => (await screenText(card)).replace(/\n/g, ' ')
  const newLoop = async ({ text, secs = '1', goal = '', max = '3' }) => {
    if (await page.getByTestId('loop-hide').isVisible().catch(() => false)) await page.getByTestId('loop-hide').click()
    if (!(await page.getByTestId('loop-add').isVisible().catch(() => false))) await card.locator('.card-name').click()
    await page.getByTestId('loop-add').click()
    await page.getByTestId('loop-text').fill(text)
    await page.getByTestId('loop-secs').fill(secs)
    if (goal) await page.getByTestId('loop-goal').fill(goal)
    await page.getByTestId('loop-runs').fill(max)
    await page.getByTestId('loop-start').click()
    await until('loop running', async () => (await state()) === 'running')
  }

  await quickAdd(page, 'shell')
  await until('a shell', async () => (await cards.count()) === 1)
  await until('live', async () => (await card.getAttribute('data-phase')) !== 'connecting')
  if (await page.getByTestId('loop-add').count()) fail('«Loop» shows before a console is picked')
  await card.locator('.card-name').click()
  await page.getByTestId('loop-add').waitFor()
  step('«Loop» shows above the console once it is picked')

  // No limit: refused in the form, nothing starts.
  await page.getByTestId('loop-add').click()
  await page.getByTestId('loop-text').fill('echo x')
  await page.getByTestId('loop-runs').fill('')
  await page.getByTestId('loop-start').click()
  await until('limit asked', async () => (await page.getByTestId('loop-error').innerText().catch(() => '')).includes('limit'))
  await shot('1-form.png')
  await page.keyboard.press('Escape')
  step('a loop without a count or time limit is refused in the form')

  await newLoop({ text: 'n=$((n+1)); echo tick-$n', max: '3' })
  await sleep(300)
  await shot('2-running.png')
  await until('done after three', async () => (await state()) === 'done', 10000)
  if ((await runs()) !== 3) fail(`runs: ${await runs()}`)
  if (!(await page.getByTestId('loop-reason').innerText()).includes('say limiti')) fail('the reason is not the count')
  await until('tick-3 on screen', async () => (await screen()).includes('tick-3'))
  await sleep(1500)
  if ((await screen()).includes('tick-4')) fail('the loop ran past its count')
  await shot('3-done.png')
  step('every 1 s with a limit of 3: tick-1…tick-3 in the console, then it stops by itself (say limiti doldu)')

  await newLoop({ text: 'm=$((m+1)); echo step-$m', goal: 'step-2', max: '10' })
  await until('goal reached', async () => (await state()) === 'done', 10000)
  if (!(await page.getByTestId('loop-reason').innerText()).includes('məqsəd')) fail('the reason is not the goal')
  if ((await runs()) !== 2) fail(`goal runs: ${await runs()}`)
  step('with the goal «step-2» it stops after the second run (məqsədə çatdı)')

  await newLoop({ text: 'echo hey', max: '50' })
  await until('a run', async () => (await runs()) >= 1)
  await page.getByTestId('loop-stop').click()
  await until('stopped', async () => (await state()) === 'stopped')
  // A run already typed gets its Enter and counts; then nothing more.
  await sleep(1200)
  const stoppedAt = await runs()
  await sleep(1500)
  if ((await runs()) !== stoppedAt) fail('the loop ran after «Dayandır»')
  step('«Dayandır» stops a running loop at once')

  // The page goes away; the server keeps typing.
  await newLoop({ text: 'k=$((k+1)); echo bg-$k', max: '4' })
  await page.goto('about:blank')
  await sleep(4500)
  await page.goto(url)
  await until('chip back', async () => (await state()) !== null, 10000)
  await until('ran without the page', async () => (await state()) === 'done' && (await runs()) === 4, 8000)
  await until('bg-4 on screen', async () => (await screen()).includes('bg-4'))
  step('with the page closed the server ran all 4 runs (bg-1…bg-4)')
})
