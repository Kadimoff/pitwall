// Browser check of picking up where an agent left off (T-030): after a server
// restart the cards stay; an agent card offers «Söhbəti davam et», which starts
// the CLI with its own «continue» arguments, and «Yeni söhbət», which does not;
// a shell only restarts. `claude` and `codex` are stand-ins that print their arguments.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/resume.mjs

import { fail, scenario, screenText, sleep, until } from './harness.mjs'

const card = (i, agent, name, y) => ({
  id: `t-${i}`,
  type: 'text',
  text: name,
  x: i * 600,
  y,
  width: 560,
  height: 340,
  orch: { kind: 'terminal', agent, name, session: `dead-${i}`, group: null, tab: 'w1' },
})
const before = {
  nodes: [card(0, 'claude', 'claude 1', 0), card(1, 'claude', 'claude 2', 0), card(2, 'codex', 'codex 1', 420), card(3, 'shell', 'shell 1', 420)],
  edges: [],
}

await scenario(
  'resume',
  Number(process.env.ORCH_E2E_PORT ?? 7775),
  async ({ page, shot, step }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const cards = page.locator('[data-testid="terminal-card"]')
    const named = (name) => cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${name}$`) }) })
    const starts = []
    page.on('request', (r) => r.method() === 'POST' && r.url().endsWith('/api/sessions') && starts.push(r.postDataJSON()))

    await until('cards know their sessions are gone', async () => (await page.locator('[data-testid="terminal-card"][data-phase="gone"]').count()) === 4)
    await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
    await sleep(400)
    if (await named('shell 1').getByTestId('card-resume').count()) fail('a shell offers to continue a conversation')
    if (!(await named('codex 1').getByTestId('card-resume').count())) fail('codex does not offer to continue')
    if (!(await named('claude 1').getByTestId('card-resume-note').count())) fail('two claude cards and no note that they share the last conversation')
    if (await named('codex 1').getByTestId('card-resume-note').count()) fail('a lone codex card warns about sharing')
    await shot('1-gone.png')
    step('after a «restart» agent cards offer «Söhbəti davam et» and «Yeni söhbət»; a shell only restarts; two claude cards get a note')

    await named('claude 1').getByTestId('card-resume').click()
    await until('claude continues', async () => (await screenText(named('claude 1'))).includes('fake claude args:[--continue]'))
    if (starts.at(-1).resume !== true) fail('the start did not ask to resume')
    await named('codex 1').getByTestId('card-resume').click()
    await until('codex resumes', async () => (await screenText(named('codex 1'))).includes('fake codex args:[resume --last]'))
    await named('claude 2').getByTestId('card-fresh').click()
    await until('a fresh claude', async () => (await screenText(named('claude 2'))).includes('fake claude args:[]'))
    if (starts.at(-1).resume) fail('«Yeni söhbət» asked to resume')
    step('«Söhbəti davam et»: claude --continue, codex resume --last; «Yeni söhbət» starts plain')

    // Yolo and resume together: the flag goes before codex's subcommand.
    await page.evaluate(() => localStorage.setItem('orch.yolo', '1'))
    await page.reload()
    await until('codex live', async () => (await named('codex 1').getAttribute('data-phase')) !== 'connecting')
    await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
    await sleep(400)
    await page.getByTestId('command-bar').fill('kill codex-1')
    await page.getByTestId('command-bar').press('Enter')
    await page.getByTestId('command-bar').press('Enter')
    await until('codex stopped', async () => (await named('codex 1').getAttribute('data-phase')) === 'gone')
    await named('codex 1').getByTestId('card-resume').click()
    await until('codex yolo + resume', async () =>
      // A long line wraps on the card's screen.
      (await screenText(named('codex 1'))).replace(/\n/g, '').includes('fake codex args:[--dangerously-bypass-approvals-and-sandbox resume --last]'),
    )
    await shot('2-resumed.png')
    step('with yolo on, codex starts as «--dangerously-bypass-approvals-and-sandbox resume --last»')
  },
  { boardText: JSON.stringify(before), fakeAgents: ['claude', 'codex'] },
)
