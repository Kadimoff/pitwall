/**
 * A board change made right before a reload must not be lost (T-080, S-66).
 *
 * The board is saved 400 ms after a change. A reload can cut a save that is
 * on its way, and the save sent on `pagehide` can reach the server after the
 * new page has already read the old board. So the page keeps what it has not
 * seen saved in `sessionStorage` (this tab only, gone with the tab), and the
 * next load of the same project takes it back if it is fresh and differs from
 * what the server has.
 */

const KEY = 'orch.unsaved'
/** Older than this, a kept board is not trusted: another tab may have saved since. */
export const FRESH_MS = 15_000

/** `base`: the board version the change was made on (T-083); none: unknown. */
type Kept = { project: string; text: string; at: number; base?: string | null }

/** Keeps `text`, the board of `project` changed from version `base`, until a save of it is confirmed. */
export function keepUnsaved(project: string, text: string, base: string | null = null): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ project, text, at: Date.now(), base } satisfies Kept))
  } catch {
    // Storage full or blocked: the board is still sent on `pagehide`.
  }
}

/** The server confirmed `text`: forget it (and anything older). */
export function dropUnsaved(text?: string): void {
  try {
    if (text !== undefined) {
      const kept = read()
      if (kept && kept.text !== text) return
    }
    sessionStorage.removeItem(KEY)
  } catch {
    // Nothing kept.
  }
}

/**
 * The board this tab had not seen saved for `project`, if it is fresh and
 * the server is still on the version it was changed from (`served`): if
 * another tab saved since, taking it back would write over that (T-083).
 * It is forgotten either way, so it is offered once.
 */
export function takeUnsaved(project: string, served: string | null = null, now = Date.now()): string | null {
  const kept = read()
  try {
    sessionStorage.removeItem(KEY)
  } catch {
    // Nothing kept.
  }
  if (!kept || kept.project !== project || now - kept.at > FRESH_MS) return null
  if (kept.base && served && kept.base !== served) return null
  return kept.text
}

function read(): Kept | null {
  try {
    const raw = sessionStorage.getItem(KEY)
    if (!raw) return null
    const kept = JSON.parse(raw) as Partial<Kept>
    return typeof kept.project === 'string' && typeof kept.text === 'string' && typeof kept.at === 'number' ? (kept as Kept) : null
  } catch {
    return null
  }
}
