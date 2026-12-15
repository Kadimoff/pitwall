// Browser check of the main agent (T-072): on an empty board, a task typed in
// the command bar opens «Main» (Claude Code without permission prompts, with
// a Main mark) and the task goes to it with a short brief, once it is ready;
// the next text goes to the same Main, plainly; Main's spawn_agent starts its
// agents without prompts too, though YOLO is off at the board, and
// board_status tells Main its part; a picked card gets the text instead; the
// Main mark is kept on the board file and after a reload.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/main.mjs

import { readFileSync } from 'node:fs'
import { fail, scenario, screenText, sleep, until } from './harness.mjs'

await scenario(
  'main',
  Number(process.env.ORCH_E2E_PORT ?? 7796),
  async ({ page, board, shot, step, mcp }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const cards = page.getByTestId('terminal-card')
    const card = (name) => cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${name}$`) }) })
    const bar = page.getByTestId('command-bar')
    const say = async (text) => {
      await bar.fill(text)
      await bar.press('Enter')
      await until(`sent «${text}»`, async () => (await bar.inputValue()) === '')
    }
    // The terminal wraps a long line: read it as one.
    const flat = async (name) => (await screenText(card(name))).replace(/\n/g, '')

    await page.getByTestId('empty').waitFor()
    if (!(await bar.getAttribute('placeholder'))?.includes('Main')) fail(`the bar's hint does not name Main: ${await bar.getAttribute('placeholder')}`)
    await say('Bir neçə agent yarat, proqramçı kimi olsunlar')
    await until('Main', async () => (await card('Main').count()) === 1)
    await card('Main').getByTestId('card-main').waitFor()
    await until('Claude without prompts', async () => (await screenText(card('Main'))).includes('fake claude args:[--dangerously-skip-permissions]'))
    step('on an empty board a task opens «Main»: Claude Code with --dangerously-skip-permissions, marked Main')

    await until('the brief and the task', async () => (await flat('Main')).includes('Tapşırıq: Bir neçə agent yarat, proqramçı kimi olsunlar'), 30_000)
    const said = await flat('Main')
    for (const part of ['Sən bu lövhənin əsas agentisən (Main).', 'spawn_agent', 'icazə soruşmadan']) if (!said.includes(part)) fail(`the brief lacks «${part}»`)
    await sleep(300)
    await shot('1-main.png')
    step('once Main is ready, the task is typed in after a brief: split it, one agent per part with spawn_agent, they go on without asking')

    await say('ikinci-mesaj')
    await until('the next text to Main', async () => (await flat('Main')).includes('ikinci-mesaj'))
    if ((await cards.count()) !== 1) fail(`a second text opened another card: ${await cards.count()}`)
    const tail = (await flat('Main')).split('ikinci-mesaj')[0].slice(-40)
    if (tail.includes('Tapşırıq:')) fail('the second text came with the brief again')
    step('the next text goes to the same Main, without the brief; no new card')

    const me = { session: (await card('Main').getAttribute('data-session')) ?? '' }
    const status = await mcp('board_status', {}, me)
    if (!status.includes('You are the main agent') || !status.includes('you run without permission prompts')) fail(`board_status for Main: ${status}`)
    const answer = await mcp('spawn_agent', { agent: 'codex', name: 'Backend', prompt: 'echo backend-hazir' }, me)
    if (!answer.includes('Started «Backend»') || !answer.includes('no permission prompts')) fail(`spawn_agent from Main: ${answer}`)
    await until('Backend', async () => (await card('Backend').count()) === 1)
    await until('Codex without prompts', async () => (await screenText(card('Backend'))).includes('fake codex args:[--dangerously-bypass-approvals-and-sandbox]'))
    await until('its prompt', async () => (await screenText(card('Backend'))).includes('backend-hazir'), 30_000)
    if (await page.getByTestId('yolo-chip').count()) fail('YOLO is on at the board: the test means it off')
    step('board_status tells Main its part; Main’s spawn_agent starts «Backend» (Codex) without prompts, though YOLO is off at the board')

    await card('Backend').locator('.card-name').click()
    await say('secilmis-karta')
    await until('to the picked card', async () => (await screenText(card('Backend'))).includes('secilmis-karta'))
    if ((await flat('Main')).includes('secilmis-karta')) fail('the text for the picked card went to Main too')
    step('with a card picked, the text goes to it, not to Main')

    await until('saved with the mark', async () => {
      const canvas = JSON.parse(readFileSync(board, 'utf8'))
      return canvas.nodes.some((n) => n.orch?.name === 'Main' && n.orch?.main === true)
    })
    await page.reload()
    await card('Main').getByTestId('card-main').waitFor()
    if (await card('Backend').getByTestId('card-main').count()) fail('Backend got the Main mark')
    await sleep(400)
    await shot('2-team.png')
    step('the mark is on the board file (orch.main) and Main keeps it after a reload')
  },
  { tasks: true, fakeAgents: ['claude', 'codex'] },
)
