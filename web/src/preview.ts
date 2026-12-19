// What a terminal's dev server says it serves (T-200): `npm run dev` prints
// `Local: http://localhost:5173/`, and one click shows it on the board, as a
// tab of the terminal's own web card. Plain code, no page: Node tests it.

/** The most addresses a terminal offers at once, the latest first. */
export const PREVIEWS_MAX = 4

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '[::]'])

/** http(s) addresses in text; the end drops the punctuation a sentence puts after one. */
const ADDRESS = /\bhttps?:\/\/[^\s'"`<>()[\]{}]+/gi

const trimEnd = (raw: string) => raw.replace(/[.,;:!?'"`]+$/, '')

/** An address on this computer: localhost, 127.0.0.1, 0.0.0.0 or ::1. */
export function isLoopback(raw: string): boolean {
  try {
    const url = new URL(raw)
    return (url.protocol === 'http:' || url.protocol === 'https:') && LOOPBACK_HOSTS.has(url.hostname)
  } catch {
    return false
  }
}

/** One spelling per page: `0.0.0.0` and `::` (every interface) become localhost; null if not an address. */
export function normalUrl(raw: string): string | null {
  try {
    const url = new URL(trimEnd(raw))
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.hostname === '0.0.0.0' || url.hostname === '[::]') url.hostname = 'localhost'
    return url.href
  } catch {
    return null
  }
}

/** Whether two spellings name one page (`localhost:5173` and `localhost:5173/`). */
export const samePage = (a: string, b: string) => (normalUrl(a) ?? a) === (normalUrl(b) ?? b)

/**
 * The loopback addresses in a terminal's text, the latest first, each once,
 * at most {@link PREVIEWS_MAX}. The board's own address (`own`, its origin)
 * is left out: a second board would write over the first.
 */
export function devUrls(text: string, own: string): string[] {
  let self: URL | null = null
  try {
    self = new URL(own)
  } catch {
    self = null
  }
  const port = (u: URL) => u.port || (u.protocol === 'https:' ? '443' : '80')
  const found: string[] = []
  for (const match of text.matchAll(ADDRESS)) {
    const href = normalUrl(match[0])
    if (!href || !isLoopback(href)) continue
    const url = new URL(href)
    if (self && (url.origin === self.origin || (LOOPBACK_HOSTS.has(self.hostname) && port(url) === port(self)))) continue
    const at = found.indexOf(href)
    if (at >= 0) found.splice(at, 1)
    found.push(href)
  }
  return found.reverse().slice(0, PREVIEWS_MAX)
}

/** `localhost:5173` for a button; the path when there is one. */
export function shortUrl(raw: string): string {
  try {
    const url = new URL(raw)
    return `${url.host}${url.pathname === '/' ? '' : url.pathname}`
  } catch {
    return raw
  }
}

/** `:5173` for a terminal's head, where room is short: the host is this computer anyway; the path when there is one. */
export function portUrl(raw: string): string {
  try {
    const url = new URL(raw)
    const path = url.pathname === '/' ? '' : url.pathname
    return url.port ? `:${url.port}${path}` : `${url.hostname}${path}`
  } catch {
    return raw
  }
}

// What each terminal card's output named last (T-202): a web card wired to
// it later shows the latest at once.
const known = new Map<string, readonly string[]>()

/** A terminal card's loopback addresses, the latest first, as its output names them. */
export function publishDevUrls(cardId: string, urls: readonly string[]): void {
  if (urls.length) known.set(cardId, urls)
  else known.delete(cardId)
}

/** What the card's output named, the latest first; empty when nothing yet. */
export const devUrlsOf = (cardId: string): readonly string[] => known.get(cardId) ?? []

/** Where each address sits in one terminal line, for clicking it there: columns from 1, the end included. */
export function addressesIn(line: string): { url: string; start: number; end: number }[] {
  const found: { url: string; start: number; end: number }[] = []
  for (const match of line.matchAll(ADDRESS)) {
    const url = trimEnd(match[0])
    const start = (match.index ?? 0) + 1
    found.push({ url, start, end: start + url.length - 1 })
  }
  return found
}
