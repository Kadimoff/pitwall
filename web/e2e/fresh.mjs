// Browser check of the new-version button (T-182): a tab left open after a
// deploy offers to reload once `/` loads another bundle than it runs.
//
//   npm --prefix web run build && node web/e2e/fresh.mjs

import { fail, scenario, sleep, until } from './harness.mjs'

await scenario('fresh', Number(process.env.ORCH_E2E_PORT ?? 7814), async ({ page, shot, step }) => {
  const button = page.getByTestId('new-version')
  const look = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.getByTestId('empty').waitFor()

  // The same bundle: nothing to offer.
  await look()
  await sleep(800)
  if (await button.count()) fail('the button shows while the page is current')
  step('the tab comes back into view and `/` loads the same bundle: no button')

  // A deploy: `/` now loads another bundle.
  let served = 0
  await page.route((url) => url.pathname === '/', async (route) => {
    served++
    const response = await route.fetch()
    const html = (await response.text()).replace(/\/assets\/index-[\w-]+\.js/, '/assets/index-NEW0001.js')
    await route.fulfill({ response, body: html })
  })
  await look()
  await button.waitFor({ timeout: 5000 })
  if (!served) fail('the page did not ask for `/`')
  const text = (await button.innerText()).trim()
  if (text !== 'Pitwall yeniləndi · Yenilə') fail(`the button says «${text}»`)
  await shot('1-new-version.png')
  step(`after a deploy the tab offers «${text}»`)

  // Reloading loads the page again; the button is gone with the current bundle.
  await page.unroute((url) => url.pathname === '/')
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  const navigated = page.waitForEvent('framenavigated')
  await button.click()
  await navigated
  await page.getByTestId('empty').waitFor()
  await until('the button is gone', async () => (await button.count()) === 0)
  step('a click reloads the page, and the reloaded page offers nothing')
})
