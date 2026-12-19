import type { RunnerInfo } from './api'

/** What a runner must be able to do for today's board (T-167, T-169). */
export const RUNNER_FEATURES = ['clone', 'changes'] as const

/** The first runner that updates itself: `pitwall-runner update` (T-191). */
export const SELF_UPDATE_FROM = '0.1.3'

/** Whether runner version `v` has `pitwall-runner update`. */
export const updatesItself = (v: string | null | undefined) => !!v && compareVersions(v, SELF_UPDATE_FROM) >= 0

/**
 * Compares two versions number by number: `0.1.10` is newer than `0.1.9`.
 * A pre-release (`1.0.0-rc.1`) comes before its release; build metadata
 * (`+abc`) does not count. Negative: `a` is older; 0: the same; positive: newer.
 */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [core, pre = ''] = v.trim().replace(/^v/, '').split('+')[0].split(/-(.*)/s)
    return { parts: core.split('.').map((n) => Number.parseInt(n, 10) || 0), pre }
  }
  const x = split(a)
  const y = split(b)
  for (let i = 0; i < Math.max(x.parts.length, y.parts.length); i++) {
    const d = (x.parts[i] ?? 0) - (y.parts[i] ?? 0)
    if (d !== 0) return Math.sign(d)
  }
  if (x.pre === y.pre) return 0
  if (!x.pre) return 1
  if (!y.pre) return -1
  return x.pre < y.pre ? -1 : 1
}

/**
 * Why a runner is behind the server (D-021), or null: it says no version,
 * an older one, or lacks something the board needs.
 */
export function runnerBehind(runner: Pick<RunnerInfo, 'version' | 'features'>, server: string): 'no-version' | 'older' | 'features' | null {
  if (!runner.version) return 'no-version'
  if (compareVersions(runner.version, server) < 0) return 'older'
  if (RUNNER_FEATURES.some((f) => !(runner.features ?? []).includes(f))) return 'features'
  return null
}

/** What the banner was closed for: these runners at these versions, against this server. */
export function behindKey(runners: Pick<RunnerInfo, 'id' | 'version'>[], server: string): string {
  return `${runners.map((r) => `${r.id}@${r.version ?? '?'}`).sort().join(',')}|${server}`
}
