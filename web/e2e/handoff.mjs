// Browser check of handing work over (T-051, P-15): «@ad handoff <agent>»
// asks the card to write where its work stands to .pitwall/handoff/…; once the
// file is written, a new agent starts on the same orchestrator and is told
// to read it. Wrong forms are explained; a file never written stops the wait.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/handoff.mjs

import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fail, quickAdd, scenario, screenText, until } from './harness.mjs'

const project = mkdtempSync(join(tmpdir(), 'orch-e2e-handoff-project-'))

await scenario(
  'handoff',
  Number(process.env.ORCH_E2E_PORT ?? 7757),
  async ({ page, shot, step, mcp }) => {
    const cards = page.getByTestId('terminal-card')
    const card = (name) => cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${name}$`) }) })
    const bar = page.getByTestId('command-bar')
    const toasts = () => page.locator('.toasts').innerText().catch(() => '')
    const run = async (text) => {
      await bar.fill(text)
      await bar.press('Enter')
    }

    // A lead and its worker «Backend» on one orchestrator.
    await quickAdd(page, 'claude')
    await until('lead running', async () => !!(await cards.first().getAttribute('data-session')))
    const lead = (await cards.first().getAttribute('data-session')) ?? ''
    await mcp('spawn_agent', { agent: 'codex', name: 'Backend' }, { session: lead })
    await until('Backend running', async () => (await card('Backend').count()) === 1 && /fake codex/.test(await screenText(card('Backend'))))
    await until('two wires', async () => (await page.locator('.react-flow__edge-wire').count()) === 2)

    await run('@backend handoff')
    await until('asks to whom', async () => (await toasts()).includes('Kimə? Məsələn: @backend handoff codex'))
    await run('@backend handoff robot')
    await until('unknown agent', async () => (await toasts()).includes('«robot» agenti yoxdur'))
    step('«@backend handoff» asks to whom; an unknown agent is named as unknown')

    await run('@backend handoff claude')
    let path = ''
    await until('summary asked for', async () => {
      path = /\.pitwall\/handoff\/backend-[a-z0-9]+\.md/.exec((await screenText(card('Backend'))).replace(/\n/g, ''))?.[0] ?? ''
      return !!path
    })
    if (!(await screenText(card('Backend'))).includes('[Pitwall]: İşi Claude Code-ə ötürürük')) fail('the ask does not say who takes over')
    step(`Backend is asked to write where it stands to ${path}`)

    // The worker writes the file, as an agent would.
    await card('Backend').locator('.card-shield').click().catch(() => {})
    await page.keyboard.type(`mkdir -p .pitwall/handoff && printf '# Vəziyyət\\nqalan: testlər\\n' > ${path}`)
    await page.keyboard.press('Enter')
    // The page reads the file every 2 s and waits for its size to settle; a loaded machine starts
    // the fake agent late (S-99). Wait longer, and say what was there if it still does not come.
    try {
      await until('a new agent', async () => (await cards.count()) === 3, 45_000)
    } catch (error) {
      const backend = (await screenText(card('Backend'))).split('\n').filter(Boolean).slice(-6).join(' | ')
      fail(`${error.message}; the file ${existsSync(join(project, path)) ? 'is there' : 'is missing'}; Backend shows: ${backend}`)
    }
    const taker = card('Backend 2')
    await until('taker started', async () => /fake claude args/.test(await screenText(taker)))
    await until('told to read the file', async () => (await screenText(taker)).replace(/\n/g, '').includes(`${path} faylını oxu`), 20_000)
    await until('wired to the orchestrator', async () => (await page.locator('.react-flow__edge-wire').count()) === 3)
    await shot('1-handed-over.png')
    step('once the file is written, «Backend 2» (claude) starts on the same orchestrator and is told to read it')

    // Nobody writes: the wait ends and says so.
    await page.evaluate(() => localStorage.setItem('orch.handoffWaitMs', '5000'))
    await run('@backend-2 handoff codex')
    await until('wait ended', async () => (await toasts()).includes('faylını yazmadı: handoff dayandı'), 20_000)
    if ((await cards.count()) !== 3) fail('an agent started though no file was written')
    step('when the file is never written the wait ends with a word, and nothing starts')
  },
  { tasks: true, fakeAgents: ['claude', 'codex'], cwd: project },
)
