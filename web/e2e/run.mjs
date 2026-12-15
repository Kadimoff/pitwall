// Runs the browser checks one after another (T-071). A scenario that fails is
// run once more: if it passes then, it is FLAKY (listed at the end, the run
// still passes); if it fails again, the run fails. Each scenario has its own
// port, board and vault, so a second try starts clean.
//
//   npm --prefix web run e2e                 # all of them
//   node web/e2e/run.mjs waiting mission     # only these
//   ORCH_E2E_RETRIES=0 npm --prefix web run e2e   # no second try

import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ALL = [
  'board', 'workflow', 'linking', 'layout', 'quiet', 'motion', 'bar', 'status', 'header', 'yolo',
  'commands', 'groups', 'resume', 'mission', 'layers', 'notes', 'shapes', 'ink', 'images', 'web',
  'composer', 'catalog', 'files', 'keys', 'theme', 'team', 'speech', 'scope', 'handoff', 'docs',
  'loops', 'projects', 'usage', 'waiting', 'clipboard', 'guides', 'main', 'menu', 'output', 'held', 'names', 'logos', 'inspector', 'unsaved', 'singlekeys', 'rename', 'twotabs', 'follow', 'tasks',
]

const here = dirname(fileURLToPath(import.meta.url))
const asked = process.argv.slice(2)
const unknown = asked.filter((name) => !ALL.includes(name))
if (unknown.length) {
  console.error(`unknown scenario: ${unknown.join(', ')}`)
  process.exit(2)
}
const runs = asked.length ? ALL.filter((name) => asked.includes(name)) : ALL
const retries = Math.max(0, Number(process.env.ORCH_E2E_RETRIES ?? 1))

const passed = []
const flaky = []
const failed = []
const started = Date.now()
for (const name of runs) {
  let ok = false
  for (let attempt = 0; attempt <= retries && !ok; attempt++) {
    if (attempt > 0) console.log(`\n${name}: failed, trying once more (${attempt}/${retries})`)
    ok = spawnSync(process.execPath, [join(here, `${name}.mjs`)], { stdio: 'inherit', env: process.env }).status === 0
    if (ok) (attempt === 0 ? passed : flaky).push(name)
  }
  if (!ok) failed.push(name)
}

const minutes = ((Date.now() - started) / 60000).toFixed(1)
console.log(`\ne2e: ${passed.length} passed, ${flaky.length} flaky, ${failed.length} failed of ${runs.length} in ${minutes} min`)
if (flaky.length) console.log(`FLAKY (passed on the second try): ${flaky.join(', ')}`)
if (failed.length) console.log(`FAILED: ${failed.join(', ')}`)
process.exitCode = failed.length ? 1 : 0
