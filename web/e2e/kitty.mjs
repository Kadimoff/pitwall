// Browser check of Main's mascot Kitty (T-139): sleep when no Main is on the
// board, thinking on command, working on spawn_agent, debug for ~4 s on
// read_terminal then back, success for ~3 s when workers finish then idle,
// and clicking Kitty toggles the Thread panel.
//
//   npm --prefix web run build && node web/e2e/kitty.mjs

import { fail, scenario, sleep, until } from './harness.mjs'

await scenario(
  'kitty',
  Number(process.env.ORCH_E2E_PORT ?? 14139),
  async ({ page, shot, step, mcp }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const kitty = page.getByTestId('kitty')
    const bar = page.getByTestId('command-bar')
    const cards = page.getByTestId('terminal-card')
    const card = (name) => cards.filter({ has: page.locator('.card-name', { hasText: new RegExp(`^${name}$`) }) })
    const state = () => kitty.getAttribute('data-state')
    const label = () => kitty.getAttribute('aria-label')
    const say = async (text) => {
      await bar.fill(text)
      await bar.press('Enter')
      await until(`sent «${text}»`, async () => (await bar.inputValue()) === '')
    }

    // Terminal output can be held back to see the loading screen. The route
    // takes only sockets of a page loaded after it, so it comes first, then a reload.
    let holdOutput = false
    const flushers = []
    await page.routeWebSocket(/\/ws\/term/, (ws) => {
      const server = ws.connectToServer()
      const queue = []
      const flush = () => {
        holdOutput = false
        while (queue.length) ws.send(queue.shift())
      }
      flushers.push(flush)
      ws.onMessage((msg) => server.send(msg))
      server.onMessage((msg) => {
        if (holdOutput) queue.push(msg)
        else ws.send(msg)
      })
      ws.onClose(() => server.close())
      server.onClose((detail) => ws.close(detail))
    })
    await page.reload()

    await page.getByTestId('empty').waitFor()
    await kitty.waitFor()
    const box = await kitty.boundingBox()
    if (!box || box.width < 32 || box.width > 48) fail(`unexpected kitty size: ${JSON.stringify(box)}`)
    const hasCustom = await page.evaluate(() => !!customElements.get('kitty-2d') && !!document.querySelector('[data-testid="kitty"] kitty-2d')?.shadowRoot)
    if (!hasCustom) fail('kitty-2d custom element or shadowRoot missing')
    if ((await state()) !== 'sleep' || (await label()) !== 'Main: yatır') fail(`empty board kitty: ${await state()} / ${await label()}`)
    step('Main yoxdur → Kitty sleep (Main: yatır)')

    holdOutput = true
    await bar.fill('Bir neçə agent yarat')
    await bar.press('Enter')
    const mainCard = card('Main')
    const loadingDetails = await until(
      'Main kitty-loading',
      () =>
        page.evaluate(() => {
          const cards = Array.from(document.querySelectorAll('[data-testid="terminal-card"]'))
          const cardEl = cards.find((el) => el.querySelector('.card-name')?.textContent?.trim() === 'Main')
          if (!cardEl) return null
          const loading = cardEl.querySelector('[data-testid="kitty-loading"]')
          if (!loading) return null
          const img = loading.querySelector('.kitty-loading-mascot img.pixel-kitty__strip')
          const barEl = loading.querySelector('.kitty-loading-bar-fill')
          const text = loading.querySelector('.kitty-loading-text')?.textContent?.trim() ?? ''
          return {
            phase: cardEl.getAttribute('data-phase'),
            classes: cardEl.className,
            imgOk: img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0,
            hasBar: !!barEl,
            text,
          }
        }),
      10000,
    )
    if (!loadingDetails.classes.includes('is-born')) fail(`new Main card missing is-born class: ${loadingDetails.classes}`)
    if (!loadingDetails.imgOk) fail(`kitty-loading mascot sprite did not load: ${JSON.stringify(loadingDetails)}`)
    if (!loadingDetails.hasBar || !loadingDetails.text) fail(`kitty-loading UI incomplete: ${JSON.stringify(loadingDetails)}`)
    for (const flush of flushers) flush()
    holdOutput = false
    await until('sent «Bir neçə agent yarat»', async () => (await bar.inputValue()) === '')
    await until('Main kitty-loading cleared', async () => (await mainCard.getByTestId('kitty-loading').count()) === 0, 10000)
    step('Main kartı born + kitty-loading görünüşü və bitməsi')

    await until('thinking', async () => (await state()) === 'thinking')
    if ((await label()) !== 'Main: düşünür') fail(`thinking label: ${await label()}`)
    step('Main-ə əmr → Kitty thinking (Main: düşünür)')

    const me = { session: (await mainCard.getAttribute('data-session')) ?? '' }
    const backendCard = card('Backend')
    await mcp('spawn_agent', { agent: 'codex', name: 'Backend', prompt: 'echo backend-hazir' }, me)
    await until('Backend card', async () => (await backendCard.count()) === 1)

    const cardKitty = backendCard.locator('.card-head .card-kitty')
    await cardKitty.waitFor()
    const cardKittyInfo = await cardKitty.locator('img.pixel-kitty__strip').evaluate((img) => ({
      complete: img.complete,
      naturalWidth: img.naturalWidth,
    }))
    if (!cardKittyInfo.complete || cardKittyInfo.naturalWidth <= 0) fail(`card-kitty sprite did not load: ${JSON.stringify(cardKittyInfo)}`)
    const cardKittyLabel = await cardKitty.getAttribute('aria-label')
    if (!cardKittyLabel) fail('card-kitty missing aria-label')
    step('Backend kartının başlığında PixelKitty maskotu')

    await until('working', async () => (await state()) === 'working')
    if ((await label()) !== 'Main: işləyir') fail(`working label: ${await label()}`)
    await sleep(250)
    await shot('1-working.png')
    step('Main spawn_agent → Kitty working (Main: işləyir)')

    // Thread header shows big Kitty + live one-line status.
    await kitty.click()
    const thread = page.getByTestId('thread')
    await thread.waitFor()
    if ((await thread.getByTestId('thread-kitty').getAttribute('data-state')) !== 'working') {
      fail('thread-kitty did not mirror working state')
    }
    const workingStatus = await thread.getByTestId('thread-status').innerText()
    if (!workingStatus.includes('1 agent işləyir: Backend')) fail(`unexpected working status: «${workingStatus}»`)
    await kitty.click()
    await until('thread closed', async () => (await thread.count()) === 0)
    step(`Thread başlığında Kitty və vəziyyət sətri: «${workingStatus}»`)

    await mcp('read_terminal', { name: 'Backend' }, me)
    await until('debug', async () => (await state()) === 'debug')
    if ((await label()) !== 'Main: yoxlayır') fail(`debug label: ${await label()}`)
    await sleep(250)
    await shot('2-debug.png')
    await until('back to working after debug', async () => (await state()) === 'working', 7000)
    step('read_terminal → debug (~4 s), sonra working-ə qayıdır')

    const worker = { session: (await card('Backend').getAttribute('data-session')) ?? '' }
    await mcp('send_message', { to: 'Main', text: 'Backend hazırdır' }, worker)
    await until('success', async () => (await state()) === 'success')
    if ((await label()) !== 'Main: bitirdi') fail(`success label: ${await label()}`)
    await sleep(250)
    await shot('3-success.png')
    await until('idle after success', async () => (await state()) === 'idle', 6000)
    if ((await label()) !== 'Main: hazırdır') fail(`idle label: ${await label()}`)
    step('açılan agent bitəndə → success (~3 s), sonra idle')

    // ask_human: question appears in both Bell and Thread; answering in Thread closes Bell too.
    await mcp('ask_human', { question: 'Hansı rəng yaxşıdır?', options: ['Tünd', 'Açıq'] }, me)
    await until('bell count 1', async () => (await page.getByTestId('bell-count').innerText().catch(() => '')) === '1')
    await kitty.click()
    await thread.waitFor()
    await until('question status', async () => (await thread.getByTestId('thread-status').innerText()) === 'Sual gözləyir')
    await thread.getByTestId('thread-question').waitFor()
    await sleep(250)
    await shot('4-thread-question.png')
    await thread.getByTestId('thread-question-option').first().click()
    await until('thread question closed', async () => (await thread.getByTestId('thread-question').count()) === 0)
    await until('bell count cleared', async () => (await page.getByTestId('bell-count').count()) === 0)
    await kitty.click()
    await until('thread closed after answer', async () => (await thread.count()) === 0)
    step('ask_human sualı Thread-də kart olur; oradan cavablananda zəng də bağlanır')

    // Maskot toggle in TopBar: turning off brings back the orb across reload.
    await page.getByTestId('mascot-toggle').click()
    await page.getByTestId('orb').waitFor()
    if ((await kitty.count()) !== 0) fail('kitty stayed visible after turning mascot off')
    await page.reload()
    await page.getByTestId('orb').waitFor()
    await until('Main card after reload', async () => (await mainCard.count()) === 1)
    if (await mainCard.evaluate((el) => el.classList.contains('is-born'))) {
      fail('Main card kept is-born after reload')
    }
    await page.getByTestId('mascot-toggle').click()
    await kitty.waitFor()
    step('«Maskot» söndürüləndə orb qayıdır və yeniləmədən sonra qalır; açanda Kitty qayıdır')
  },
  { tasks: true, fakeAgents: ['claude', 'codex'], env: { PITWALL_MCP_GRACE_MS: '10000' } },
)
