// Browser check of live status (T-022): a card says İŞLƏYİR while its agent
// prints, HAZIR when it is quiet, and SƏNİ GÖZLƏYİR when it asks the person;
// the orchestrator's list says the same.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/status.mjs

import { fail, scenario, sleep, until } from './harness.mjs'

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
  await until('quiet shell says HAZIR', async () => (await label()) === 'HAZIR', 8000)
  await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
  step('a quiet shell says HAZIR')

  await say('for i in $(seq 1 40); do echo axin $i; sleep 0.1; done')
  await until('printing says İŞLƏYİR', async () => (await label()) === 'İŞLƏYİR', 3000)
  if ((await row().getAttribute('data-phase')) !== 'running') fail('the orchestrator row does not say it works')
  await shot('1-working.png')
  await until('quiet again', async () => (await label()) === 'HAZIR', 9000)
  step('while it prints: İŞLƏYİR, on the card and in the orchestrator; quiet again: HAZIR')

  // A Claude-style permission menu, then wait for the answer.
  await say(`printf 'Bash command\\n  rm -rf build\\nDo you want to proceed?\\n\\u276f 1. Yes\\n  2. No\\n'; read answer; seq 1 9`)
  await until('asking says SƏNİ GÖZLƏYİR', async () => (await label()) === 'SƏNİ GÖZLƏYİR', 5000)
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
})
