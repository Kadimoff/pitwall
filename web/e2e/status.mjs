// Browser check of live status (T-022): a card says İŞLƏYİR while its agent
// prints, HAZIR when it is quiet, and SƏNİ GÖZLƏYİR when it asks the person;
// the orchestrator's list says the same. Commands sent one after another all
// arrive, in order, even while the first still waits for its card (S-118);
// that wait shows on the card, and its «Ləğv et» keeps the command from it (S-120).
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/status.mjs

import { fail, hasLine, scenario, screenText, sleep, until } from './harness.mjs'

await scenario('status', Number(process.env.ORCH_E2E_PORT ?? 7782), async ({ page, shot, step }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const hub = page.getByTestId('orchestrator').first()
  const card = page.locator('[data-testid="terminal-card"]').first()
  const label = () => card.getByTestId('card-phase').innerText()
  const row = () => hub.getByTestId('orch-member').first()
  const say = async (text) => {
    await hub.getByTestId('orch-input').fill(text)
    await hub.getByTestId('orch-input').press('Enter')
  }

  await page.getByTestId('empty').waitFor()
  await page.getByTestId('rail-open').click()
  await page.getByTestId('quick-orchestrator').click()
  await hub.waitFor()
  await say('spawn 1 shell')
  await card.waitFor()

  // S-118 (T-125): two commands in a row to a card still starting. The first
  // waits for the card; the second used to be dropped without a word meanwhile.
  await page.evaluate(() => {
    window.queuedSeen = 0
    new MutationObserver(() => document.querySelector('.orch-input .send.is-queued') && window.queuedSeen++).observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    })
  })
  await say('echo novbe-bir')
  // S-120 (T-128): the card itself says a command waits for it to start.
  const waits = card.getByTestId('card-held')
  await until('the starting card shows the waiting command', async () => (await waits.count()) === 1, 3000)
  if ((await waits.getAttribute('data-why')) !== 'start' || !(await waits.innerText()).includes('kart hazır olanda gedəcək') || !(await waits.innerText()).includes('echo novbe-bir'))
    fail(`the starting card says: ${await waits.innerText()}`)
  await shot('0-starting-held.png')
  await say('echo novbe-iki')
  if (await hub.locator('.send.is-queued').count()) await shot('0-queued.png')
  await until('both commands reached the shell, in order', async () => {
    const lines = (await screenText(card)).split('\n').map((line) => line.trim())
    const one = lines.indexOf('novbe-bir')
    return one >= 0 && lines.indexOf('novbe-iki') > one
  }, 15000)
  if ((await hub.getByTestId('orch-input').inputValue()) !== '') fail('a command stayed in the field')
  if ((await page.evaluate(() => window.queuedSeen)) === 0) fail('the second command never showed it was waiting its turn')
  if ((await hub.locator('.send.is-queued').count()) !== 0) fail('the send button still says queued')
  await until('the card no longer says a command waits', async () => (await waits.count()) === 0, 3000)
  step('two commands in a row, the first waiting for the card to start: the card says so, the second waits its turn (the button says so), both reach the shell, in order')
  await until('quiet shell says HAZIR', async () => (await label()) === 'HAZIR', 8000)
  await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
  step('a quiet shell says HAZIR')

  await say('for i in $(seq 1 40); do echo axin $i; sleep 0.1; done')
  // The loop itself, not whatever else moved on the screen (S-118: the steps
  // once passed before the loop was even sent).
  await until('the loop prints', async () => hasLine(await screenText(card), 'axin [1-9]'), 8000)
  await until('printing says İŞLƏYİR', async () => (await label()) === 'İŞLƏYİR', 3000)
  if ((await row().getAttribute('data-phase')) !== 'running') fail('the orchestrator row does not say it works')
  await shot('1-working.png')
  await until('the loop is over', async () => hasLine(await screenText(card), 'axin 40'), 10000)
  await until('quiet again', async () => (await label()) === 'HAZIR', 9000)
  step('while it prints: İŞLƏYİR, on the card and in the orchestrator; quiet again: HAZIR')

  // A Claude-style permission menu, then wait for the answer.
  await say(`printf 'Bash command\\n  rm -rf build\\nDo you want to proceed?\\n\\u276f 1. Yes\\n  2. No\\n'; read answer; seq 1 9`)
  // A question is named once the screen is quiet.
  await until('asking says SƏNİ GÖZLƏYİR', async () => (await label()) === 'SƏNİ GÖZLƏYİR', 9000)
  if ((await row().getAttribute('data-phase')) !== 'waiting') fail('the orchestrator row does not say it waits')
  if ((await card.getAttribute('data-phase')) !== 'waiting') fail('the card is not marked as waiting')
  await sleep(300)
  await shot('2-waiting.png')
  step('a «Do you want to proceed? ❯ 1. Yes» menu: SƏNİ GÖZLƏYİR on the card and in the orchestrator')

  await say('1')
  await until('answered, quiet', async () => (await label()) === 'HAZIR', 8000)
  step('after the answer the card is HAZIR again')

  // Plain (y/n), as many installers ask.
  await say(`printf 'Overwrite config? (y/n) '; read yn; echo ok`)
  await until('(y/n) waits', async () => (await label()) === 'SƏNİ GÖZLƏYİR', 5000)
  await say('y')
  await until('(y/n) answered', async () => (await label()) === 'HAZIR', 8000)
  step('a plain «(y/n)» question waits too, and clears once answered')

  // Antigravity's tool menu (T-056): six answers that wrap, «tab Amend» footer, nothing else known.
  await say(
    `printf 'Allow calling this tool?\\n> 1. Yes, allow tool call\\n  2. Yes, and always allow tool \\047tasks/send_message\\047 in this conversation\\n  3. Yes, and always allow tool \\047tasks/send_message\\047 (Persist to settings.json)\\n  4. No, deny tool call\\n  5. No, and always deny tool \\047tasks/send_message\\047 in this conversation\\n  6. No, and always deny tool \\047tasks/send_message\\047 (Persist to settings.json)\\n\\n  \\342\\206\\221/\\342\\206\\223 Navigate \\302\\267 tab Amend\\nesc to cancel\\n'; read answer; seq 1 9`,
  )
  await until('agy menu waits', async () => (await label()) === 'SƏNİ GÖZLƏYİR', 5000)
  if ((await row().getAttribute('data-phase')) !== 'waiting') fail('the orchestrator row does not say the agy menu waits')
  await sleep(300)
  await shot('3-agy-menu.png')
  await say('1')
  await until('agy menu answered', async () => (await label()) === 'HAZIR', 8000)
  step('Antigravity\'s «Allow calling this tool?» menu (wrapping, «tab Amend» footer): SƏNİ GÖZLƏYİR, HAZIR once answered')

  // S-120 (T-128): a second shell joins; a command to the team waits for it to
  // start. «Ləğv et» on its card keeps the command from it; the first still gets it.
  const cards = page.locator('[data-testid="terminal-card"]')
  await say('spawn 1 shell')
  await until('a second card', async () => (await cards.count()) === 2)
  const second = cards.nth(1)
  await say('echo legv-yoxla')
  const secondWaits = second.getByTestId('card-held')
  await until('the new card shows the waiting command', async () => (await secondWaits.count()) === 1, 3000)
  await secondWaits.getByRole('button', { name: 'Ləğv et' }).click()
  await until('the first card got it', async () => hasLine(await screenText(card), 'legv-yoxla'), 8000)
  if (await secondWaits.count()) fail('the cancelled wait still shows on the card')
  await sleep(1500)
  if ((await screenText(second)).includes('legv-yoxla')) fail('the cancelled command reached the card anyway')
  await shot('4-cancelled.png')
  step('a command waiting for a new card to start: «Ləğv et» on that card keeps it away, the other card still gets it')
})
