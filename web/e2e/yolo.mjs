// Browser check of yolo mode (T-025): off by default, on only after a warning
// and a second click; then new agents start with their own flag, the card
// says YOLO and the top bar reminds; a shell is never affected.
// `claude` here is a stand-in script that prints the arguments it got.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/yolo.mjs

import { fail, quickAdd, scenario, screenText, sleep, until } from './harness.mjs'

await scenario(
  'yolo',
  Number(process.env.ORCH_E2E_PORT ?? 7780),
  async ({ page, shot, step }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const cards = page.locator('[data-testid="terminal-card"]')
    const starts = []
    page.on('request', (r) => r.method() === 'POST' && r.url().endsWith('/api/sessions') && starts.push(r.postDataJSON()))

    await page.getByTestId('empty').waitFor()
    if (await page.getByTestId('yolo-chip').count()) fail('yolo is on by default')
    await quickAdd(page, 'claude')
    await until('plain claude', async () => (await screenText(cards.first())).includes('fake claude args:[]'))
    if (await cards.first().getByTestId('yolo-badge').count()) fail('a plain card says YOLO')
    if (starts.at(-1).yolo) fail('a plain start asked for yolo')
    step('off by default: claude starts with no flag, no badge')

    // Turning it on asks first.
    await page.getByTestId('settings-open').click()
    const toggle = page.getByTestId('yolo-switch')
    if ((await toggle.getAttribute('aria-checked')) !== 'false') fail('the switch starts on')
    await toggle.click()
    await page.getByTestId('yolo-warn').waitFor()
    if ((await toggle.getAttribute('aria-checked')) !== 'false') fail('one click turned yolo on')
    await sleep(200)
    await shot('1-warning.png')
    await page.getByTestId('yolo-confirm').click()
    if ((await toggle.getAttribute('aria-checked')) !== 'true') fail('the confirm did not turn it on')
    await page.getByTestId('yolo-chip').waitFor()
    await page.keyboard.press('Escape')
    step('turning it on shows a warning and takes a second click; the top bar says «yolo açıq»')

    // New agents get their flag; a shell does not.
    await quickAdd(page, 'claude')
    await until('two cards', async () => (await cards.count()) === 2)
    const second = cards.nth(1)
    await until('yolo claude', async () => (await screenText(second)).includes('fake claude args:[--dangerously-skip-permissions]'))
    await second.getByTestId('yolo-badge').waitFor()
    if (starts.at(-1).yolo !== true) fail('the start did not ask for yolo')
    await quickAdd(page, 'shell')
    await until('three cards', async () => (await cards.count()) === 3)
    await until('shell ready', async () => (await cards.nth(2).getAttribute('data-phase')) === 'ready')
    if (await cards.nth(2).getByTestId('yolo-badge').count()) fail('a shell says YOLO')
    if (starts.at(-1).yolo) fail('a shell was asked to start in yolo')
    await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
    await sleep(400)
    await shot('2-yolo.png')
    step('on: a new claude starts with --dangerously-skip-permissions and says YOLO; a shell does not')

    // The first card, restarted, takes the setting too; and it survives a reload.
    await cards.first().getByRole('button', { name: 'Yenidən başlat' }).click()
    await until('restarted in yolo', async () => (await screenText(cards.first())).includes('args:[--dangerously-skip-permissions]'))
    await cards.first().getByTestId('yolo-badge').waitFor()
    await page.reload()
    await page.getByTestId('yolo-chip').waitFor()
    await until('badges after reload', async () => (await page.getByTestId('yolo-badge').count()) === 2)
    step('«Yenidən başlat» uses the setting; the setting and badges survive a reload')

    // Off again: at once, no question; new agents start plain.
    await page.getByTestId('settings-open').click()
    await page.getByTestId('yolo-switch').click()
    if ((await page.getByTestId('yolo-switch').getAttribute('aria-checked')) !== 'false') fail('it did not turn off')
    if (await page.getByTestId('yolo-chip').count()) fail('the reminder stays after turning off')
    await page.keyboard.press('Escape')
    await quickAdd(page, 'claude')
    await until('four cards', async () => (await cards.count()) === 4)
    await until('plain again', async () => (await screenText(cards.nth(3))).includes('fake claude args:[]'))
    step('turning it off is one click; new agents start plain again')
  },
  { fakeAgents: ['claude'] },
)
