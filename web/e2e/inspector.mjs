// Browser check of the mission map's search and inspector (T-079, P-45): the
// search narrows the consoles by name or agent and says when none match; a
// click opens the console's inspector without moving the camera: its status,
// the task its agent holds, since when it runs, the last command the board
// sent it and the bottom of its screen; a double click, or «Karta keç», takes
// the camera to the card; Escape and × close the inspector.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/inspector.mjs

import { fail, hasLine, scenario, screenText, sleep, until } from './harness.mjs'

await scenario(
  'inspector',
  Number(process.env.ORCH_E2E_PORT ?? 7802),
  async ({ page, shot, step, mcp }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const bar = page.getByTestId('command-bar')
    const cards = page.getByTestId('terminal-card')
    const card = (name) => cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${name}$`) }) })
    const say = async (text) => {
      await bar.fill(text)
      await bar.press('Enter')
      await until(`sent «${text}»`, async () => (await bar.inputValue()) === '')
    }

    await say('spawn 2 shell')
    await say('spawn 1 claude')
    await until('three ready', async () => (await page.locator('[data-testid="terminal-card"][data-phase="ready"]').count()) === 3, 20_000)
    await say('@shell-2 echo inspektor-$((6*7))')
    await until('shell 2 answered', async () => hasLine(await screenText(card('shell 2')), 'inspektor-42'))
    await mcp('create_task', { title: 'Paneli qur', role: 'frontend', files: ['web/**'], task: 'Paneli qur.', criteria: ['işləyir'], context: 'Sınaq.', owner: 'claude' })
    await mcp('claim_task', { id: 'T-001' })

    await page.getByTestId('mission-toggle').click()
    const map = page.getByTestId('mission')
    await map.waitFor()
    const search = map.getByTestId('mission-search')
    const names = () => map.locator('.member-name').allInnerTexts()
    await search.fill('SHELL')
    await until('two shells', async () => (await names()).sort().join(',') === 'shell 1,shell 2')
    await search.fill('claude code')
    await until('the claude card by its agent', async () => (await names()).join(',') === 'claude 1')
    await search.fill('yoxdur-belə')
    await map.getByTestId('mission-no-match').waitFor()
    await search.press('Escape')
    await until('cleared by Escape', async () => (await search.inputValue()) === '' && (await names()).length === 3)
    step('the search narrows by name («SHELL» → shell 1, shell 2) or agent («claude code» → claude 1), says when none match, Escape clears it')

    const viewport = () => page.locator('.react-flow__viewport').evaluate((el) => getComputedStyle(el).transform)
    const before = await viewport()
    await map.getByTestId('mission-row').filter({ hasText: 'shell 2' }).click()
    const inspector = map.getByTestId('inspector')
    await inspector.waitFor()
    await sleep(600)
    if ((await viewport()) !== before) fail('a single click moved the camera')
    if (!(await inspector.innerText()).includes('shell 2')) fail('the inspector does not name shell 2')
    // Right after the echo the shell may still read İŞLƏYİR for a moment; it settles to HAZIR, and always says what its row says.
    const phase = () => inspector.getByTestId('inspector-phase').innerText()
    const rowPhase = () => map.getByTestId('mission-row').filter({ hasText: 'shell 2' }).locator('.phase').innerText()
    await until('the inspector says HAZIR', async () => (await phase()) === 'HAZIR', 15_000)
    if ((await phase()) !== (await rowPhase())) fail(`inspector ${await phase()}, row ${await rowPhase()}`)
    const sent = await inspector.getByTestId('inspector-sent').innerText()
    if (!sent.includes('echo inspektor-$((6*7))') || !sent.includes('əvvəl')) fail(`last command: ${sent}`)
    if (!/\d{2}:\d{2}-dan · .* işləyir/.test(await inspector.getByTestId('inspector-time').innerText())) fail(`time: ${await inspector.getByTestId('inspector-time').innerText()}`)
    await until('its screen', async () => (await inspector.getByTestId('inspector-screen').count()) > 0 && (await inspector.getByTestId('inspector-screen').innerText()).includes('inspektor-42'), 6000)
    if ((await inspector.getByTestId('inspector-task').innerText()) !== 'Adi terminal') fail('a shell shows a task')
    await sleep(200)
    await shot('1-inspector.png')
    step('a click opens the inspector, the camera stays: HAZIR, since when it runs, the last command (echo inspektor-…, n san əvvəl), the bottom of its screen')

    await map.getByTestId('mission-row').filter({ hasText: 'claude 1' }).click()
    await until('the claude card inspected', async () => (await inspector.innerText()).includes('claude 1'))
    await until('its task', async () => (await inspector.getByTestId('inspector-task').innerText()).includes('T-001 Paneli qur'), 8000)
    if (!(await inspector.locator('svg[data-logo="claude"]').count())) fail('the inspector has no Claude mark')
    step('another click inspects claude 1: «Cari iş» names the task its agent holds (T-001 Paneli qur)')

    await page.keyboard.press('Escape')
    await until('closed by Escape', async () => (await inspector.count()) === 0)
    await map.getByTestId('mission-row').filter({ hasText: 'shell 1' }).click()
    await inspector.waitFor()
    await inspector.getByTestId('inspector-go').click()
    await until('the camera goes to shell 1', async () => (await viewport()) !== before)
    await inspector.getByRole('button', { name: 'İnspektoru bağla' }).click()
    await until('closed by ×', async () => (await inspector.count()) === 0)
    const moved = await viewport()
    await map.getByTestId('mission-row').filter({ hasText: 'shell 2' }).dblclick()
    await until('the camera goes to shell 2', async () => (await viewport()) !== moved)
    step('Escape and × close it; «Karta keç» and a double click take the camera to the card')
  },
  { tasks: true, fakeAgents: ['claude'] },
)
