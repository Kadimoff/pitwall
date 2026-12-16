// Browser check of the board's motion (T-020): wires draw in, a light runs
// along them with each command, they stream while the agent prints, wires and
// cards fade out, and nothing moves when the system asks for reduced motion:
// no transition either, so a change of size is there at once (S-112).
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/motion.mjs

import { fail, quickAdd, scenario, sleep, until } from './harness.mjs'

await scenario('motion', Number(process.env.ORCH_E2E_PORT ?? 7785), async ({ page, shot, step }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const cards = page.locator('[data-testid="terminal-card"]')
  const hub = page.getByTestId('orchestrator').first()
  const edges = page.locator('.react-flow__edge')
  const pulses = page.getByTestId('wire-pulse')
  const flows = page.getByTestId('wire-flow')
  const command = async (text) => {
    await hub.getByTestId('orch-input').fill(text)
    await hub.getByTestId('orch-input').press('Enter')
  }

  await page.getByTestId('empty').waitFor()
  await quickAdd(page, 'orchestrator')
  await hub.waitFor()
  if ((await hub.evaluate((el) => getComputedStyle(el).animationName)) !== 'card-in') fail('the orchestrator does not grow in')

  // A wire draws itself in: catch the animation while it runs.
  const drawing = page.waitForFunction(
    () =>
      [...document.querySelectorAll('.react-flow__edge-path.wire')].some((path) =>
        path.getAnimations().some((a) => a.animationName === 'wire-draw' && a.playState === 'running'),
      ),
    null,
    { polling: 'raf', timeout: 15000 },
  )
  await command('spawn 2 shell')
  await drawing
  await until('two wires', async () => (await edges.count()) === 2)
  if ((await page.locator('.react-flow__edge-path.wire[pathLength="1"]').count()) !== 2) fail('wires lack pathLength 1')
  step('a new wire draws itself in; cards grow in')

  // The camera keeps the orchestrator in view with what it spawned (S-06).
  await sleep(700)
  const view = page.viewportSize()
  const boxes = [await hub.boundingBox(), await cards.nth(0).boundingBox(), await cards.nth(1).boundingBox()]
  const out = boxes.filter((b) => b.x < 56 || b.y < 44 || b.x + b.width > view.width - 48 || b.y + b.height > view.height - 120)
  if (out.length) fail(`after «spawn 2» not all in view: ${JSON.stringify(boxes)}`)
  const zoom = parseInt(await page.getByTestId('zoom-value').innerText())
  if (zoom < 60) fail(`the camera zoomed out to ${zoom}%`)
  step(`after «spawn 2» the orchestrator and both cards are in view, at ${zoom}%`)

  // Wait for both shells to be ready, then send a command: a light on each wire.
  await until('shells live', async () => (await page.locator('[data-testid="terminal-card"]:is([data-phase="ready"], [data-phase="running"])').count()) === 2)
  await sleep(1800)
  await until('quiet before the command', async () => (await flows.count()) === 0)
  await command('echo isiq-gedir')
  await until('a light on each wire', async () => (await pulses.count()) === 2, 2000)
  await sleep(250)
  await shot('1-pulse.png')
  const reverse = await pulses.evaluateAll((all) => all.map((p) => p.getAnimations()[0]?.effect.getTiming().direction))
  step(`the command sends a light along both wires (${reverse.join(', ')})`)

  // The shells print: their wires stream, then go still.
  await until('wires stream while the shells print', async () => (await flows.count()) >= 1, 3000)
  await shot('2-flow.png')
  await until('lights gone', async () => (await pulses.count()) === 0, 2000)
  await until('streams stop after the output stops', async () => (await flows.count()) === 0, 4000)
  step('wires stream while the agents print and stop after')

  // A toast came with the send; it fades before it goes.
  await until('toast fading', async () => (await page.locator('[data-testid="toast"].is-leaving').count()) >= 1, 5000)
  await until('toast gone', async () => (await page.getByTestId('toast').count()) === 0, 2000)
  step('the toast fades out')

  // Unwire one card in «Bağla» mode: the wire fades, then leaves.
  await page.locator('.zoom').getByRole('button', { name: 'Hamısını göstər' }).click()
  await sleep(400)
  await hub.getByTestId('orch-link').click()
  await page.getByTestId('link-cover').first().click()
  await until('wire fading', async () => (await page.locator('.react-flow__edge.is-leaving').count()) === 1, 1000)
  await until('one wire left', async () => (await edges.count()) === 1, 2000)
  await page.keyboard.press('Escape')
  step('a removed wire fades out')

  // Close a card: it fades, then goes.
  const last = cards.last()
  await last.getByRole('button', { name: 'Bağla', exact: true }).click()
  await last.getByRole('button', { name: 'Bağla', exact: true }).click()
  await until('card fading', async () => (await page.locator('.react-flow__node.is-leaving').count()) === 1, 1000)
  await until('one card left', async () => (await cards.count()) === 1, 3000)
  step('a closed card fades out')

  // Reduced motion: no light, no stream, nothing running forever.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await command('echo sakit')
  await sleep(300)
  if (await pulses.first().isVisible().catch(() => false)) fail('a light shows under reduced motion')
  if (await flows.first().isVisible().catch(() => false)) fail('a stream shows under reduced motion')
  const forever = await page.evaluate(
    () => document.getAnimations().filter((a) => a.playState === 'running' && a.effect.getTiming().iterations === Infinity).length,
  )
  if (forever) fail(`${forever} endless animation(s) under reduced motion`)
  step('reduced motion: no light, no stream, no endless animation')

  // S-112 (T-116): under reduced motion a change of size is there at once. With
  // a 1 ms transition on every property, code that measured (the pill row's
  // fit) read the old width.
  const now = await page.evaluate(() => {
    const probe = document.createElement('div')
    probe.style.width = '100px'
    document.body.append(probe)
    void probe.offsetWidth
    probe.style.width = '200px'
    const width = probe.offsetWidth
    probe.remove()
    const durations = ['.card', '.pill', '.icon-button', '.spawn-rail', '.toolbar', '.topbar', '.commandbar']
      .map((selector) => document.querySelector(selector))
      .filter(Boolean)
      .map((el) => getComputedStyle(el).transitionDuration)
    return { width, durations }
  })
  if (now.width !== 200) fail(`under reduced motion a width change came late: ${now.width} px, not 200`)
  const slow = now.durations.filter((d) => d.split(',').some((part) => parseFloat(part) !== 0))
  if (now.durations.length < 5 || slow.length) fail(`transitions under reduced motion: ${now.durations.join(' | ')}`)
  step(`reduced motion: a width change is there at once, ${now.durations.length} kinds of element have no transition`)
})
