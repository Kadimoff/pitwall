/**
 * The output viewer's plumbing (T-075): where the last thing sent to a
 * terminal starts, and turning what came after it into plain text.
 */

import { L, lang } from './i18n'

/** Lines after a send from which the answer counts as long. */
export const LONG_LINES = 12
/** A run this long counts as long whatever its size. */
export const LONG_MS = 20_000

const listeners = new Map<string, Set<() => void>>()
const lastMark = new Map<string, number>()

/**
 * The board is about to type into `session`: the answer starts after this
 * line. Called before the text goes, so no early output slips above the mark;
 * an Enter alone right after its text does not move it.
 */
export function markSent(session: string, enterOnly = false): void {
  const now = Date.now()
  if (enterOnly && now - (lastMark.get(session) ?? 0) < 2000) return
  lastMark.set(session, now)
  for (const listener of listeners.get(session) ?? []) listener()
}

// The last text the board sent each session, for the mission map's inspector (T-079).
const sentText = new Map<string, { text: string; at: number }>()

/** Keeps `text` as the last thing the board typed into `session`. */
export function noteSent(session: string, text: string): void {
  if (text.trim()) sentText.set(session, { text: text.trim(), at: Date.now() })
}

/** What the board last typed into `session`, and when. */
export function lastSent(session: string | null): { text: string; at: number } | null {
  return (session && sentText.get(session)) || null
}

/** Calls `listener` whenever the board sends a line to `session`. */
export function onSent(session: string, listener: () => void): () => void {
  let set = listeners.get(session)
  if (!set) listeners.set(session, (set = new Set()))
  set.add(listener)
  return () => {
    set.delete(listener)
    if (set.size === 0) listeners.delete(session)
  }
}

/** Box-drawing and block characters a terminal UI draws its frames with. */
const FRAME = /[─-▟]/g
const FRAME_ONLY = /^[\s─-▟]*$/
/** A shell prompt or an empty input line at the very end. */
const PROMPT = /^.{0,60}[$#%>❯›]\s*$/

/**
 * Plain text from terminal lines: frames taken off, the input box and the
 * prompt at the bottom dropped, runs of blank lines made one.
 */
export function cleanOutput(lines: readonly string[]): string {
  let out = lines.map((line) => line.replace(/\s+$/, ''))
  // A terminal UI's input box sits at the bottom: drop it with what is under it.
  const tail = Math.max(0, out.length - 12)
  for (let i = out.length - 1; i >= tail; i--) {
    if (/^\s*[╭┌]/.test(out[i])) {
      out = out.slice(0, i)
      break
    }
  }
  out = out
    .filter((line) => line === '' || !FRAME_ONLY.test(line))
    .map((line) => line.replace(/^\s*[│┃|]\s?/, '').replace(/\s?[│┃]\s*$/, '').replace(FRAME, ' ').replace(/\s+$/, ''))
  while (out.length && out[out.length - 1].trim() === '') out.pop()
  if (out.length && PROMPT.test(out[out.length - 1])) out.pop()
  while (out.length && out[out.length - 1].trim() === '') out.pop()
  while (out.length && out[0].trim() === '') out.shift()
  return out.join('\n').replace(/\n{3,}/g, '\n\n')
}

/** The answer as a Markdown file: a heading, when, and the text in a fence. */
export function asMarkdown(name: string, text: string, when = new Date()): string {
  const fence = text.includes('```') ? '~~~' : '```'
  return `# ${name}: ${L('çıxış', 'output')}\n\n_${when.toLocaleString(lang)}_\n\n${fence}text\n${text}\n${fence}\n`
}

/** A file name for it: the card's name and the time, e.g. `backend-2026-12-15-1645.md`. */
export function fileName(name: string, when = new Date()): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9əğıöüçş]+/gi, '-').replace(/^-+|-+$/g, '') || 'cixis'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${slug}-${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}-${pad(when.getHours())}${pad(when.getMinutes())}.md`
}
