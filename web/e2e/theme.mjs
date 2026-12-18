// Browser check of the light theme (T-044): the sun button switches the
// board to light and back; the choice outlives a reload and applies from the
// first frame; a terminal already open turns light too; the default ink and
// the dots follow the theme. The rail's neutral tools (text, pen, eraser) stay
// readable on both (S-41: they were 1.4:1 on the light rail). A switch is
// one cross-fade of two pictures of the page, not a colour transition on
// every element (S-42); with reduced motion it is instant.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/theme.mjs

import { contrastOf, fail, intoTerminal, quickAdd, scenario, screenText, sleep, until } from './harness.mjs'

const start = {
  nodes: [
    { id: 'n-1', type: 'text', text: 'Plan: login səhifəsi', x: 520, y: 0, width: 220, height: 140, color: '#efb45c', orch: { kind: 'note', variant: 'sticky', tab: 'w1' } },
    { id: 'i-1', type: 'text', text: '', x: 520, y: 180, width: 120, height: 60, color: '#ececf0', orch: { kind: 'ink', tab: 'w1', points: '2,2 60,30 118,10', box: [120, 60], stroke: 4 } },
  ],
  edges: [],
  orch: { version: 1, project: 'Orch', active: 'w1', paused: [], tabs: [{ id: 'w1', name: 'Workspace 1', viewport: { x: 80, y: 80, zoom: 1 } }] },
}

await scenario(
  'theme',
  Number(process.env.ORCH_E2E_PORT ?? 7761),
  async ({ page, shot, step, consoleErrors }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const root = () => page.evaluate(() => document.documentElement.dataset.theme)
    const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
    // xterm 6 draws on the card's background; its text takes the theme's foreground.
    const termBg = () => page.locator('.card-body').first().evaluate((el) => getComputedStyle(el).backgroundColor)
    const termText = () => page.locator('.xterm-rows').first().evaluate((el) => getComputedStyle(el).color)
    const light = (rgb) => {
      const [r, g, b] = rgb.match(/\d+/g).map(Number)
      return (r + g + b) / 3 > 200
    }
    // A rail tool's icon against what is under it; WCAG 1.4.11 asks 3:1.
    const iconContrast = (id) => contrastOf(page.getByTestId(`spawn-${id}`).first())
    const tools = async (theme) => {
      const seen = []
      for (const id of ['text', 'pen', 'eraser']) {
        const ratio = await iconContrast(id)
        if (ratio < 3) fail(`in the ${theme} theme the ${id} tool is ${ratio}:1 on the rail, under 3:1`)
        seen.push(`${id} ${ratio}:1`)
      }
      return seen.join(', ')
    }

    // The helper reads both colour forms Chrome gives (S-123): white as rgb()
    // and white out of color-mix, on black, are 21:1 alike.
    await page.evaluate(() => {
      for (const [name, color] of [['rgb', 'rgb(255, 255, 255)'], ['mix', 'color-mix(in srgb, white 100%, black)']]) {
        const box = document.createElement('div')
        box.dataset.probe = name
        box.style.cssText = 'position: fixed; left: 0; top: 0; background: #000'
        const mark = document.createElement('span')
        mark.textContent = 'x'
        mark.style.color = color
        box.append(mark)
        document.body.append(box)
      }
    })
    const mixed = await page.locator('[data-probe="mix"] span').evaluate((el) => getComputedStyle(el).color)
    if (!mixed.startsWith('color(srgb')) fail(`color-mix no longer comes back as color(srgb …) but «${mixed}»: the check below proves nothing`)
    for (const name of ['rgb', 'mix']) {
      const ratio = await contrastOf(page.locator(`[data-probe="${name}"]`), { icon: 'span' })
      if (ratio !== 21) fail(`contrastOf reads white on black (${name}) as ${ratio}:1`)
    }
    await page.evaluate(() => document.querySelectorAll('[data-probe]').forEach((el) => el.remove()))

    if ((await root()) !== 'dark') fail('the board does not start dark')
    await quickAdd(page, 'shell')
    const card = page.getByTestId('terminal-card').first()
    await until('shell ready', async () => (await card.getAttribute('data-phase')) === 'ready')
    // Into the terminal: typed on the board, the letters are tool keys (the eraser was on).
    await intoTerminal(card)
    await page.keyboard.type('echo salam-isiq')
    await page.keyboard.press('Enter')
    await until('the shell answers', async () => (await screenText(card)).includes('salam-isiq\n'))
    if (light(await termBg()) || !light(await termText())) fail('the terminal is light in the dark theme')
    const onDark = await tools('dark')

    await page.getByTestId('theme-toggle').click()
    await until('light', async () => (await root()) === 'light')
    await until('paper', async () => light(await bg()), 3000)
    await until('the open terminal turned light', async () => light(await termBg()) && !light(await termText()), 3000)
    const ink = await page.locator('.ink-path').first().evaluate((el) => getComputedStyle(el).stroke)
    if (light(ink)) fail(`the default ink is pale on paper: ${ink}`)
    await page.mouse.click(1100, 700)
    await sleep(400)
    const onPaper = await tools('light')
    const mascotContrast = await contrastOf(page.getByTestId('mascot-toggle'))
    if (mascotContrast < 3) fail(`in light theme mascot-toggle is ${mascotContrast}:1, under 3:1`)
    await page.getByTestId('kitty').click()
    const thread = page.getByTestId('thread')
    await thread.waitFor()
    for (const [name, loc] of [
      ['thread-hero-name', thread.locator('.thread-hero-name')],
      ['thread-status', thread.getByTestId('thread-status')],
      ['thread-title', thread.locator('.thread-title')],
    ]) {
      const ratio = await contrastOf(loc, { icon: null })
      if (ratio < 3) fail(`in light theme ${name} is ${ratio}:1, under 3:1`)
    }
    await page.getByTestId('kitty').click()
    await until('thread closed', async () => (await thread.count()) === 0)
    await shot('1-light.png')
    // More of the board on paper, for a person to look over.
    await quickAdd(page, 'orchestrator')
    await page.mouse.click(1000, 420)
    await sleep(300)
    await page.getByTestId('layers-toggle').click()
    await page.getByTestId('rail-open').click()
    await sleep(500)
    await shot('2-light-more.png')
    await page.keyboard.press('Escape')
    await page.getByTestId('layers-toggle').click()
    step('the sun button turns the board, the open terminal and the default ink light')
    step(`the rail's text, pen and eraser read on both themes: dark ${onDark}; light ${onPaper}`)

    await page.reload()
    await page.getByTestId('terminal-card').first().waitFor()
    if ((await root()) !== 'light') fail('the light theme did not outlive a reload')
    await until('terminal light after reload', async () => light(await termBg()) && !light(await termText()), 5000)
    step('after a reload the board is light from the start')

    await page.getByTestId('theme-toggle').click()
    await until('dark again', async () => (await root()) === 'dark' && !light(await bg()), 3000)
    await until('terminal dark again', async () => !light(await termBg()) && light(await termText()), 3000)
    step('the moon button brings the dark theme back, terminals included')

    // S-42 (T-121): watch a switch frame by frame, inside the page.
    const watchSwitch = () =>
      page.evaluate(
        () =>
          new Promise((done) => {
            const longTasks = []
            const watch = new PerformanceObserver((list) => list.getEntries().forEach((e) => longTasks.push(Math.round(e.duration))))
            watch.observe({ type: 'longtask' })
            const html = document.documentElement
            const from = html.dataset.theme
            // The terminal as the new picture shows it: read when the fade is ready.
            let terminalInPicture = null
            let terminalTextInPicture = null
            const start = document.startViewTransition?.bind(document)
            if (start)
              document.startViewTransition = (update) => {
                const fade = start(update)
                fade.ready.then(() => {
                  terminalInPicture = getComputedStyle(document.querySelector('.card-body')).backgroundColor
                  terminalTextInPicture = getComputedStyle(document.querySelector('.xterm-rows')).color
                }, () => {})
                document.startViewTransition = start
                return fade
              }
            const t0 = performance.now()
            document.querySelector('[data-testid="theme-toggle"]').click()
            const atOnce = html.dataset.theme !== from
            // Colour transitions that start with the switch; a card's phase may
            // change on its own later (its badge fades), which is not the theme.
            const fading = new Set()
            let pictures = 0
            let picturesEnd = 0
            const tick = () => {
              const now = performance.now() - t0
              const all = document.getAnimations()
              if (now < 600)
                for (const a of all)
                  if (a instanceof CSSTransition && /color|fill/.test(a.transitionProperty))
                    fading.add(`${a.effect.target.tagName.toLowerCase()}.${String(a.effect.target.className?.baseVal ?? a.effect.target.className).split(' ').join('.')} ${a.transitionProperty} at ${Math.round(now)} ms`)
              const cross = all.filter((a) => String(a.effect?.pseudoElement ?? '').startsWith('::view-transition')).length
              pictures = Math.max(pictures, cross)
              if (cross) picturesEnd = Math.round(now)
              if (now < 1200) requestAnimationFrame(tick)
              else {
                watch.disconnect()
                if (start) document.startViewTransition = start
                done({ atOnce, now: html.dataset.theme, terminalInPicture, terminalTextInPicture, transitions: fading.size, fading: [...fading].slice(0, 6), pictures, picturesEnd, longTasks })
              }
            }
            requestAnimationFrame(tick)
          }),
      )
    // The mouse off the toggle: during a view transition Chromium hovers
    // nothing, so a hovered toggle fades its own hover back in afterwards.
    await page.mouse.move(1100, 700)
    const toLight = await watchSwitch()
    const toDark = await watchSwitch()
    for (const [name, seen, want] of [['to light', toLight, 'light'], ['to dark', toDark, 'dark']]) {
      if (seen.now !== want) fail(`${name}: the theme is ${seen.now}`)
      if (seen.transitions > 0) fail(`${name}: ${seen.transitions} elements fade their colours one by one (${JSON.stringify(seen)})`)
      if (seen.pictures === 0) fail(`${name}: no cross-fade of the page`)
      if (seen.picturesEnd > 1000) fail(`${name}: the cross-fade lasts ${seen.picturesEnd} ms`)
      if (!seen.terminalInPicture || light(seen.terminalInPicture) !== (want === 'light') || light(seen.terminalTextInPicture) === (want === 'light'))
        fail(`${name}: the new picture has the terminal in the old theme (${seen.terminalInPicture}, text ${seen.terminalTextInPicture})`)
    }
    console.log(`    switch: to light ${JSON.stringify(toLight)}; to dark ${JSON.stringify(toDark)}`)
    if (light(await termBg())) fail('the terminal stayed light after the switch')
    step(`a switch is one cross-fade of the page, no element fades on its own (light: over by ${toLight.picturesEnd} ms, dark: ${toDark.picturesEnd} ms)`)

    await page.emulateMedia({ reducedMotion: 'reduce' })
    const calm = await watchSwitch()
    if (!calm.atOnce || calm.pictures > 0 || calm.transitions > 0) fail(`with reduced motion the switch is not instant: ${JSON.stringify(calm)}`)
    await until('terminal light at once', async () => light(await termBg()), 1000)
    await shot('3-light-calm.png')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    step('with reduced motion the theme changes in the same click, no cross-fade')

    if (consoleErrors.length) fail(`console errors: ${consoleErrors.join(' | ')}`)
  },
  { boardText: JSON.stringify(start) },
)
