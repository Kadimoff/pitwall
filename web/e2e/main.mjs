// Browser check of the main agent (T-072): on an empty board, a task typed in
// the command bar opens «Main» (Claude Code without permission prompts, with
// a Main mark) and the task goes to it with a short brief, once it is ready;
// the next text goes to the same Main, plainly; Main's spawn_agent starts its
// agents without prompts too, though YOLO is off at the board, and
// board_status tells Main its part; a picked card does not take the text, it
// still goes to Main (T-203), and @name goes to one card; the
// Main mark is kept on the board file and after a reload. The CLI Main runs
// is picked left of the field (T-108): one not installed cannot be picked, a
// Main already there keeps the tasks, and a new workspace opens a Codex Main.
// A Main whose CLI never reached `/mcp` is marked «ALƏTSİZ» with the command
// that connects it (S-46); the mark goes once it calls a board tool. Narrowed
// to the least width, a Main's head keeps its name and every mark (S-106).
// The task that opens a Main is in the Thread once, as written (T-212).
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/main.mjs

import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fail, intoTerminal, scenario, screenText, sleep, until } from './harness.mjs'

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
    // Your words in the Thread, as it shows them; the panel is closed again after.
    const yourWords = async () => {
      const button = page.getByTestId('history-button')
      const thread = page.getByTestId('thread')
      await button.click()
      await thread.waitFor()
      const words = await thread.locator('.thread-command.is-mine .thread-text').allInnerTexts()
      await button.click()
      await thread.waitFor({ state: 'hidden' })
      return words
    }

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

    // T-212: not also as «→ Main: …».
    const first = await yourWords()
    if (first.length !== 1 || first[0] !== 'Bir neçə agent yarat, proqramçı kimi olsunlar') fail(`the task that opened Main is in the Thread as ${JSON.stringify(first)}`)
    step('the task that opened Main is in the Thread once, as written')

    // S-46: the fake CLI never reaches `/mcp`; after the grace (3 s here) the card says so.
    const badge = card('Main').getByTestId('tools-badge')
    await until('the NO TOOLS mark', async () => (await badge.count()) === 1 && (await badge.getAttribute('data-tools')) === 'no', 15_000)
    if ((await badge.innerText()) !== 'ALƏTSİZ') fail(`the mark says «${await badge.innerText()}»`)
    const hint = (await badge.getAttribute('title')) ?? ''
    if (!hint.includes('pitwall connect claude --apply') || !hint.includes('yenidən başlat')) fail(`the mark's hint: ${hint}`)
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
    await badge.click()
    await until('copied', async () => (await badge.innerText()) === 'KÖÇÜRÜLDÜ')
    const copied = await page.evaluate(() => navigator.clipboard.readText()).catch(() => null)
    if (copied !== null && copied !== 'pitwall connect claude --apply') fail(`copied «${copied}»`)
    await until('the label back', async () => (await badge.innerText()) === 'ALƏTSİZ')
    await badge.hover()
    await sleep(200)
    await shot('1b-no-tools.png')
    step('Main’s CLI never reached /mcp: after the grace its card says «ALƏTSİZ», the hint names «pitwall connect claude --apply» and a restart, a click copies the command')

    await say('ikinci-mesaj')
    await until('the next text to Main', async () => (await flat('Main')).includes('ikinci-mesaj'))
    if ((await cards.count()) !== 1) fail(`a second text opened another card: ${await cards.count()}`)
    const tail = (await flat('Main')).split('ikinci-mesaj')[0].slice(-40)
    if (tail.includes('Tapşırıq:')) fail('the second text came with the brief again')
    step('the next text goes to the same Main, without the brief; no new card')

    const me = { session: (await card('Main').getAttribute('data-session')) ?? '' }
    const status = await mcp('board_status', {}, me)
    if (!status.includes('You are the main agent') || !status.includes('you run without permission prompts')) fail(`board_status for Main: ${status}`)
    await until('the NO TOOLS mark gone', async () => (await card('Main').getByTestId('tools-badge').count()) === 0, 15_000)
    const answer = await mcp('spawn_agent', { agent: 'codex', name: 'Backend', prompt: 'echo backend-hazir' }, me)
    if (!answer.includes('Started «Backend»') || !answer.includes('no permission prompts')) fail(`spawn_agent from Main: ${answer}`)
    await until('Backend', async () => (await card('Backend').count()) === 1)
    await until('Codex without prompts', async () => (await screenText(card('Backend'))).includes('fake codex args:[--dangerously-bypass-approvals-and-sandbox]'))
    await until('its prompt', async () => (await screenText(card('Backend'))).includes('backend-hazir'), 30_000)
    if (await page.getByTestId('yolo-chip').count()) fail('YOLO is on at the board: the test means it off')
    step('board_status tells Main its part, and its «ALƏTSİZ» mark goes; Main’s spawn_agent starts «Backend» (Codex) without prompts, though YOLO is off at the board')

    // The bar is Main's (T-203): a picked card, or one with the cursor in it, does not take the text.
    await card('Backend').locator('.card-name').click()
    await say('secilmis-karta')
    await until('to Main', async () => (await flat('Main')).includes('secilmis-karta'))
    await intoTerminal(card('Backend'))
    await say('kursor-backendde')
    await until('to Main again', async () => (await flat('Main')).includes('kursor-backendde'))
    const backendText = await screenText(card('Backend'))
    if (backendText.includes('secilmis-karta') || backendText.includes('kursor-backendde')) fail('the picked card took the text meant for Main')
    await say('@backend yalniz-backende')
    await until('@backend to Backend', async () => (await screenText(card('Backend'))).includes('yalniz-backende'))
    if ((await flat('Main')).includes('yalniz-backende')) fail('the text for @backend went to Main too')
    step('with a card picked, or the cursor in it, the text still goes to Main; @backend goes to Backend only')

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

    // T-108: which CLI Main runs is picked left of the field.
    const pick = page.getByTestId('main-pick')
    if ((await pick.getAttribute('data-agent')) !== 'claude') fail(`Main's CLI at first: ${await pick.getAttribute('data-agent')}`)
    await pick.click()
    await page.getByTestId('main-menu').waitFor()
    const item = (id) => page.getByTestId(`main-pick-${id}`)
    // One the server did not find (gemini, aider … whichever is missing on this machine).
    const catalog = await page.evaluate(async () => (await fetch('/api/agents')).json())
    const missing = catalog.find((a) => !a.found)
    if (!missing) fail('every catalog agent is installed here: nothing to check the disabled one with')
    if (!(await item(missing.id).isDisabled()) || !(await item(missing.id).innerText()).includes('quraşdırılmayıb')) fail(`${missing.id} is not installed here, yet it is offered`)
    if (await item('codex').isDisabled()) fail('Codex is on PATH (fake), yet it is off')
    if ((await item('claude').getAttribute('aria-checked')) !== 'true') fail('Claude Code is not ticked')
    if (!(await item('claude').innerText()).includes('işləyir')) fail('the Main on the board is not marked as running')
    if (await item('shell').count()) fail('a plain shell is offered as Main')
    await sleep(300) // the menu fades in
    await shot('3-picker.png')
    step(`the chip left of the field shows Claude Code; its menu offers the catalog without the shell, ${missing.id} (not installed) off, Claude Code ticked and running`)

    await item('codex').click()
    await page.getByTestId('toast').filter({ hasText: 'Main-i artıq var' }).waitFor()
    if ((await pick.getAttribute('data-agent')) !== 'codex') fail('the pick did not change')
    await page.locator('.react-flow__pane').click({ position: { x: 1200, y: 120 } })
    await say('ucuncu-mesaj')
    await until('the text to the Main there', async () => (await flat('Main')).includes('ucuncu-mesaj'))
    if ((await screenText(card('Backend'))).includes('ucuncu-mesaj')) fail('the text went to Backend')
    await shot('4-kept.png')
    step('Codex picked while a Claude Main is there: a toast says so, and the next text still goes to that Main')

    await page.reload()
    await until('the pick kept', async () => (await pick.getAttribute('data-agent')) === 'codex')
    await page.locator('.tab-add').click()
    await page.getByTestId('empty').waitFor()
    await say('Codex ilə Main yoxlaması')
    await page.getByTestId('toast').filter({ hasText: 'Main açılır: Codex' }).waitFor()
    // Names are the board's, so this workspace's Main is «Main 2»: find it by its mark.
    const codexMain = cards.filter({ has: page.getByTestId('card-main') })
    await until('a Codex Main', async () => (await codexMain.count()) === 1)
    const brief = async () => (await screenText(codexMain)).replace(/\n/g, '')
    await until('Codex without prompts', async () => (await screenText(codexMain)).includes('fake codex args:[--dangerously-bypass-approvals-and-sandbox]'))
    await until('its brief', async () => (await brief()).includes('Tapşırıq: Codex ilə Main yoxlaması'), 30_000)
    if (!(await brief()).includes('pitwall connect codex --apply')) fail('the brief does not name pitwall connect codex')
    if (!(await brief()).includes('agent claude, codex və ya agy')) fail('the brief does not offer agy for the parts')
    const words = await yourWords()
    const codexTask = words.filter((w) => w.includes('Codex ilə Main yoxlaması'))
    if (codexTask.length !== 1 || codexTask[0] !== 'Codex ilə Main yoxlaması' || words.some((w) => w.startsWith('→ Main'))) fail(`the task that opened the Codex Main is in the Thread as ${JSON.stringify(words)}`)
    // Codex does not name its terminal; its token never called: the mark names its own command.
    const codexBadge = codexMain.getByTestId('tools-badge')
    await until('the Codex Main marked', async () => (await codexBadge.count()) === 1, 15_000)
    if (!((await codexBadge.getAttribute('title')) ?? '').includes('pitwall connect codex --apply')) fail(`the Codex mark's hint: ${await codexBadge.getAttribute('title')}`)
    await sleep(300)
    await shot('5-codex-main.png')
    step('after a reload the pick stays Codex; in a new workspace the task opens a Codex Main without prompts, once in the Thread; its brief and its «ALƏTSİZ» mark say «pitwall connect codex --apply»')

    // S-106: narrowed to the least width, the head keeps the name and every mark on one line.
    const head = async () =>
      codexMain.evaluate((card) => {
        const bar = card.querySelector('.card-head')
        const box = bar.getBoundingClientRect()
        const parts = [...bar.children].map((el) => {
          const r = el.getBoundingClientRect()
          return { part: el.className.split(' ')[0], w: Math.round(r.width), inside: r.width === 0 || (r.left >= box.left - 0.5 && r.right <= box.right + 0.5) }
        })
        const name = card.querySelector('.card-name')
        const phase = card.querySelector('[data-testid="card-phase"]')
        return {
          width: card.offsetWidth,
          overflow: bar.scrollWidth - bar.clientWidth,
          height: bar.offsetHeight,
          name: name.offsetWidth,
          parts,
          phaseText: phase.innerText.trim(),
          phaseTitle: phase.title,
          tools: card.querySelector('[data-testid="tools-badge"]')?.innerText.trim() ?? null,
        }
      })
    const wide = await head()
    if (wide.overflow > 0 || wide.phaseText !== wide.phaseTitle || !wide.phaseText || wide.tools !== 'ALƏTSİZ') fail(`the wide head: ${JSON.stringify(wide)}`)
    await codexMain.locator('.card-name').click()
    const node = page.locator('.react-flow__node').filter({ has: codexMain })
    const grip = await node.locator('.react-flow__resize-control.bottom.right').boundingBox()
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x - 700, grip.y, { steps: 10 })
    await page.mouse.up()
    await sleep(400)
    const narrow = await head()
    const out = narrow.parts.filter((p) => !p.inside).map((p) => p.part)
    if (narrow.width !== 360) fail(`the card did not narrow to the least width: ${narrow.width}`)
    if (narrow.overflow > 0 || out.length || narrow.height !== wide.height) fail(`the narrow head spills: ${narrow.overflow} px, outside: ${out.join(', ')}, ${narrow.height} px tall`)
    if (narrow.name < 40) fail(`the name is squeezed to ${narrow.name} px`)
    if (narrow.phaseText !== '' || !narrow.phaseTitle) fail(`the phase in a narrow head: «${narrow.phaseText}», title «${narrow.phaseTitle}»`)
    if (narrow.tools !== '' || !(await codexMain.getByTestId('tools-badge').getAttribute('aria-label'))) fail(`«ALƏTSİZ» in a narrow head: «${narrow.tools}»`)
    if (!narrow.parts.some((p) => p.part === 'yolo-badge' && p.w > 0) || !narrow.parts.some((p) => p.part === 'card-main' && p.w > 0)) fail('a mark is gone from the narrow head')
    await sleep(200)
    await codexMain.locator('.card-head').screenshot({ path: join(process.env.ORCH_E2E_SHOTS ?? join(tmpdir(), 'orch-e2e-shots'), 'main', '6-narrow-head.png') })
    await shot('6-narrow.png')
    step(`narrowed to 360 px, the head stays one line: the name keeps ${narrow.name} px, MAIN, YOLO and the unplug icon stay, the phase is a dot named in its title, the buttons are inside`)
  },
  { tasks: true, fakeAgents: ['claude', 'codex'], env: { PITWALL_MCP_GRACE_MS: '3000' } },
)
