// Browser check of the board built into the binary (T-088, S-82): a server
// started in a folder without web/dist and without --web-dir (as an installed
// `pitwall` is) serves the board from inside itself, with the right content
// types and cache headers, and the board works.
//
//   cargo build -p pitwall-cli && node web/e2e/embedded.mjs   (cargo build after npm run build)

import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fail, quickAdd, scenario, until } from './harness.mjs'

const elsewhere = mkdtempSync(join(tmpdir(), 'pitwall-elsewhere-'))

await scenario(
  'embedded',
  Number(process.env.ORCH_E2E_PORT ?? 7809),
  async ({ page, url, board, shot, step }) => {
    await page.setViewportSize({ width: 1280, height: 800 })

    // What the browser gets when it loads the page again.
    const got = []
    page.on('response', (r) => got.push({ path: new URL(r.url()).pathname, status: r.status(), headers: r.headers() }))
    await page.reload()
    await until('the board', async () => (await page.locator('.react-flow__pane').count()) === 1)
    await until('a font', async () => got.some((r) => r.path.endsWith('.woff2')))

    const page1 = got.find((r) => r.path === '/')
    if (!page1) fail('the page itself was not loaded')
    if (page1.status !== 200 || page1.headers['content-type'] !== 'text/html; charset=utf-8') fail(`the page: ${page1.status} ${page1.headers['content-type']}`)
    // A folder on disk (ServeDir) sends no cache-control: this one comes from inside the binary.
    if (page1.headers['cache-control'] !== 'no-cache') fail(`the page's cache-control: ${page1.headers['cache-control']}`)
    const kinds = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2' }
    for (const [end, kind] of Object.entries(kinds)) {
      const file = got.find((r) => r.path.startsWith('/assets/') && r.path.endsWith(end))
      if (!file) fail(`no ${end} file was loaded`)
      if (file.status !== 200 || file.headers['content-type'] !== kind) fail(`${file.path}: ${file.status} ${file.headers['content-type']}`)
      if (file.headers['cache-control'] !== 'public, max-age=31536000, immutable') fail(`${file.path}: cache-control ${file.headers['cache-control']}`)
    }
    step(`the page, its script, styles and fonts come from inside the binary (${got.filter((r) => r.path.startsWith('/assets/')).length} files from /assets/): right content types, the page no-cache, assets immutable`)

    const missing = await page.request.get(`${url}/assets/nope.js`)
    if (missing.status() !== 404) fail(`a file that is not there: ${missing.status()}`)
    step('a file that is not in the binary is 404')

    await quickAdd(page, 'sticky')
    await page.keyboard.type('Quraşdırılmış pitwall')
    await page.keyboard.press('Escape')
    const notes = page.locator('[data-testid="note"][data-variant="sticky"]')
    await until('a note', async () => (await notes.count()) === 1)
    await until('saved', async () => {
      if (!existsSync(board)) return false
      const saved = JSON.parse(readFileSync(board, 'utf8'))
      return saved.nodes.some((n) => n.orch?.kind === 'note' && n.text === 'Quraşdırılmış pitwall')
    })
    await shot('1-board.png')
    step('the board works: a sticky note is added, written in and saved')
  },
  { webDir: null, cwd: elsewhere },
)
