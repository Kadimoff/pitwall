// Browser check of repos (T-066, P-30): «Evə qayıt» opens the home screen;
// a new folder opens as a project with its own empty board, and its shell
// starts in that folder; the top-bar switch goes back, where the home board
// is as it was; «Bağla» takes a repo off the list and ends its terminals.
//
//   cargo build -p pitwall-cli && npm --prefix web run build && node web/e2e/projects.mjs

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fail, intoTerminal, quickAdd, scenario, screenText, sleep, until } from './harness.mjs'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'orch-e2e-repos-')))
const home = join(base, 'home-repo')
const repo = join(base, 'snake-game')
mkdirSync(home)
mkdirSync(repo)

try {
  await scenario(
    'projects',
    Number(process.env.ORCH_E2E_PORT ?? 7756),
    async ({ page, url, shot, step }) => {
      const cards = page.locator('[data-testid="terminal-card"]')
      const rows = page.getByTestId('home-row')
      const sessions = async () => (await (await fetch(`${url}/api/sessions`)).json()).length
      const ready = async () => {
        await page.waitForLoadState('load')
        await page.getByTestId('repo-switch').waitFor()
      }

      await ready()
      await quickAdd(page, 'shell')
      await until('a shell at home', async () => (await cards.count()) === 1)
      if (!(await page.getByTestId('repo-switch').innerText()).includes('home-repo')) fail('the switch does not name the home repo')
      step('the top bar names the open repo (home-repo)')

      await page.getByTestId('home-button').click()
      await page.getByTestId('home').waitFor()
      await until('one project', async () => (await rows.count()) === 1)
      if (!(await rows.first().innerText()).includes('ev')) fail('home is not marked')
      if (await rows.first().getByTestId('home-close').count()) fail('home can be closed')
      await page.getByTestId('home-path').fill('relative/folder')
      await page.getByTestId('home-add').click()
      await until('refused', async () => (await page.getByTestId('home-error').innerText().catch(() => '')).includes('tam yol'))
      step('«Evə qayıt»: the home screen lists home, which cannot be closed; a relative path is refused')

      await page.getByTestId('home-path').fill(repo)
      await shot('1-home.png')
      await page.getByTestId('home-add').click()
      await ready()
      await until('switched', async () => (await page.getByTestId('repo-switch').innerText()).includes('snake-game'))
      await sleep(400)
      if ((await cards.count()) !== 0) fail('the new repo does not start with an empty board')
      if (!(await page.locator('.project-name').innerText()).includes('snake-game')) fail('the board is not named after the folder')
      step('a new folder opens as a project: its own empty board, named after the folder')

      await quickAdd(page, 'shell')
      await until('a shell in the repo', async () => (await cards.count()) === 1)
      const card = cards.first()
      await until('live', async () => (await card.getAttribute('data-phase')) !== 'connecting')
      await intoTerminal(card)
      await page.keyboard.type('pwd\n')
      await until('pwd', async () => (await screenText(card)).replace(/\n/g, '').includes(repo))
      await shot('2-repo.png')
      step('a shell on the repo board starts in the repo folder (pwd)')

      await page.getByTestId('repo-switch').click()
      await page.getByTestId('repo-menu').waitFor()
      await sleep(250)
      if ((await page.getByTestId('repo-item').count()) !== 2) fail('the switch does not list both repos')
      await shot('3-switch.png')
      await page.locator(`[data-testid="repo-item"][data-path="${home}"]`).click()
      await ready()
      await until('home again', async () => (await page.getByTestId('repo-switch').innerText()).includes('home-repo'))
      await until('the home shell', async () => (await cards.count()) === 1)
      if ((await sessions()) !== 2) fail('switching repos ended a terminal')
      step('the switch goes back home: its board as it was; both terminals still run')

      await page.getByTestId('home-button').click()
      await until('two projects', async () => (await rows.count()) === 2)
      const theirs = page.locator(`[data-testid="home-row"][data-path="${repo}"]`)
      await theirs.getByTestId('home-close').click()
      await theirs.getByTestId('home-close-yes').waitFor()
      await sleep(250)
      await shot('4-close.png')
      await theirs.getByTestId('home-close-yes').click()
      await until('closed', async () => (await rows.count()) === 1)
      await until('its shell ended', async () => (await sessions()) === 1)
      await page.keyboard.press('Escape')
      await until('home screen shut', async () => (await page.getByTestId('home').count()) === 0)
      if ((await cards.count()) !== 1) fail('closing another repo touched the home board')
      step('«Bağla» (after a confirm) takes the repo off the list and ends its shell; Esc shuts the home screen')
    },
    { cwd: home },
  )
} finally {
  rmSync(base, { recursive: true, force: true })
}
