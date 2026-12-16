// Browser check of usage (T-067, P-31). The server reads the CLIs' logs from
// a made-up home (ORCH_USAGE_HOME): Claude Code (a message on two lines is counted once),
// Codex (token_count totals and its limit) and agy (prompts). The top bar
// shows one label per CLI with «sıfırlanır HH:MM»; the panel shows today,
// the limits, a chart and a table by day; a log that grows is read on.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/usage.mjs

import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fail, scenario, until } from './harness.mjs'

const MIN = 60_000
const HOUR = 60 * MIN
const now = Date.now()
const home = mkdtempSync(join(tmpdir(), 'orch-e2e-usage-home-'))
const put = (path, text) => {
  mkdirSync(dirname(join(home, path)), { recursive: true })
  writeFileSync(join(home, path), text)
}
const iso = (ms) => new Date(ms).toISOString()
// Noon of the local day before: «now − 26 h» was the day before that until 02:00 (T-094).
const yesterdayNoon = (() => {
  const day = new Date(now)
  day.setHours(12, 0, 0, 0)
  day.setDate(day.getDate() - 1)
  return day.getTime()
})()
const claude = (id, ms, input, output, write, read) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: iso(ms),
    requestId: `r-${id}`,
    message: { id, content: [{ type: 'text', text: 'gizli söhbət' }], usage: { input_tokens: input, output_tokens: output, cache_creation_input_tokens: write, cache_read_input_tokens: read } },
  }) + '\n'
const claudeLog = '.claude/projects/-tmp-app/session.jsonl'
put(
  claudeLog,
  claude('m1', now - 2 * MIN, 100, 2000, 300, 5000) +
    claude('m1', now - 2 * MIN, 100, 2000, 300, 5000) + // the same answer on a second line
    JSON.stringify({ type: 'user', message: { content: 'gizli sual' } }) + '\n' +
    claude('m2', now - MIN, 50, 1000, 0, 2000) +
    claude('m0', yesterdayNoon, 1000, 1000, 0, 0), // the day before
)
const codexEvent = (ms, input, cached, output) =>
  JSON.stringify({
    timestamp: iso(ms),
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output } },
      rate_limits: { primary: { used_percent: 37.4, window_minutes: 300, resets_at: Math.round((now + 2 * HOUR) / 1000) }, secondary: null, plan_type: 'plus' },
    },
  }) + '\n'
put('.codex/sessions/2026/12/15/rollout-e2e.jsonl', codexEvent(now - 3 * MIN, 1000, 500, 100) + codexEvent(now - 2 * MIN, 4000, 3000, 500))
const prompt = (ms) => JSON.stringify({ display: 'gizli sorğu', timestamp: ms, conversationId: 'c' }) + '\n'
put('.gemini/antigravity-cli/history.jsonl', prompt(now - 3 * MIN) + prompt(now - 2 * MIN) + prompt(now - MIN) + prompt(now - 40 * 24 * HOUR))

const pad = (n) => String(n).padStart(2, '0')
const hhmm = (ms) => `${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`
// Claude's block starts at the hour of its first message (m1) and lasts five hours.
const resets = hhmm(Math.floor((now - 2 * MIN) / HOUR) * HOUR + 5 * HOUR)
// After 19:00 the block ends past midnight: the board then names the day too («sıfırlanır 16 dek 00:00»).
const saysReset = (text) => new RegExp(`sıfırlanır (\\S+ \\S+ )?${resets}`).test(text)

try {
  await scenario(
    'usage',
    Number(process.env.ORCH_E2E_PORT ?? 7764),
    async ({ page, url, shot, step }) => {
      const fmt = (n) => page.evaluate((n) => (n < 10_000 ? new Intl.NumberFormat('az').format(n) : new Intl.NumberFormat('az', { notation: 'compact', maximumFractionDigits: 1 }).format(n)), n)
      const label = (agent) => page.locator(`[data-testid="usage-label"][data-agent="${agent}"]`)
      const text = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ').trim()

      // Claude today: m1 once (7400) + m2 (3050); Codex: 1000 new input + 500 out + 3000 from cache.
      const claudeToday = 100 + 2000 + 300 + 5000 + 50 + 1000 + 2000
      await until('labels', async () => (await page.getByTestId('usage-label').count()) === 3, 30000)
      const c = await text(label('claude'))
      if (!c.includes(await fmt(claudeToday)) || !saysReset(c)) fail(`claude label: ${c} (want ${await fmt(claudeToday)}, ${resets})`)
      const x = await text(label('codex'))
      // Past 22:00 the limit resets after midnight: the day is named too («sıfırlanır 16 dek 00:11»).
      const codexResets = new RegExp(`sıfırlanır (\\S+ \\S+ )?${hhmm(Math.round((now + 2 * HOUR) / 1000) * 1000)}`)
      if (!x.includes('37%') || !codexResets.test(x)) fail(`codex label: ${x}`)
      const a = await text(label('agy'))
      if (!a.includes('3 sorğu')) fail(`agy label: ${a}`)
      await page.locator('.topbar').screenshot({ path: join(process.env.ORCH_E2E_SHOTS ?? join(tmpdir(), 'orch-e2e-shots'), 'usage', '1-labels.png') })
      step(`labels: Claude ${await fmt(claudeToday)} · sıfırlanır ${resets} (a message on two lines once), Codex 37% · sıfırlanır, agy 3 sorğu`)

      const raw = await (await fetch(`${url}/api/usage?days=14`)).text()
      if (raw.includes('gizli')) fail('what was said left the server')
      step('/api/usage gives numbers only: nothing of what was said')

      await page.getByTestId('usage-open').click()
      await page.getByTestId('usage-panel').waitFor()
      const card = (agent) => page.locator(`[data-testid="usage-card"][data-agent="${agent}"] [data-testid="usage-today"]`)
      await until('cards', async () => (await card('claude').count()) === 1)
      if (!(await text(card('claude'))).includes(await fmt(claudeToday))) fail(`claude today: ${await text(card('claude'))}`)
      if (!(await text(card('codex'))).includes(await fmt(4500))) fail(`codex today: ${await text(card('codex'))}`)
      if (!(await text(card('agy'))).startsWith('3')) fail(`agy today: ${await text(card('agy'))}`)
      if (!saysReset(await text(page.getByTestId('usage-window')))) fail(`the window does not say when it resets: ${await text(page.getByTestId('usage-window'))}`)
      if (!(await text(page.getByTestId('usage-limit').first())).includes('37%')) fail('the Codex limit is not shown')
      step('the panel: today per CLI, the Claude window (estimate) and the Codex limit')

      const bars = page.getByTestId('usage-bar')
      if ((await bars.count()) !== 14) fail(`bars: ${await bars.count()}`)
      const today = bars.last()
      if ((await today.locator('path').count()) !== 2) fail('today is not Claude and Codex stacked')
      if ((await bars.nth(12).locator('path').count()) !== 1) fail('the day before has not only Claude')
      await today.locator('rect').hover()
      await page.getByTestId('usage-tip').waitFor()
      const tip = await text(page.getByTestId('usage-tip'))
      if (!tip.includes(await fmt(claudeToday)) || !tip.includes('3 sorğu')) fail(`tip: ${tip}`)
      await page.waitForTimeout(200)
      await shot('2-panel.png')
      step('the chart: 14 days, today Claude and Codex stacked, the day before Claude; hovering a day shows its numbers')

      await page.locator('.usage-table-wrap summary').click()
      const firstRow = page.locator('[data-testid="usage-table"] tbody tr').first()
      const row = await text(firstRow)
      if (!row.includes(await fmt(claudeToday)) || !row.includes(await fmt(4500))) fail(`table: ${row}`)
      await page.getByTestId('usage-days-7').click()
      await until('7 days', async () => (await bars.count()) === 7)
      await shot('3-table.png')
      step('the table by day; «7 gün» shows the last seven days')

      await page.keyboard.press('Escape')
      await until('closed', async () => (await page.getByTestId('usage-panel').count()) === 0)
      appendFileSync(join(home, claudeLog), claude('m3', Date.now(), 0, 1000, 0, 0))
      await page.getByTestId('usage-open').click()
      await until('read on', async () => (await text(label('claude'))).includes(await fmt(claudeToday + 1000)), 10000)
      await page.keyboard.press('Escape')
      step('a log that grows is read on: the label adds the new answer')
    },
    { env: { ORCH_USAGE_HOME: home } },
  )
} finally {
  rmSync(home, { recursive: true, force: true })
}
