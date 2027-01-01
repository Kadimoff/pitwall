// The thread: what was asked on the board and what the agents did about it,
// newest last. Kept in the browser per project (`orch.thread.<project>`), at
// most MAX entries, so it outlives a reload but not a cleared browser.

import { useSyncExternalStore } from 'react'

export type ThreadEntry = {
  id: number
  /** Milliseconds since the Unix epoch. */
  at: number
  /** `reply`: an agent's words to the person (its `reply` tool, T-210); `say`: what it is doing (its `say` tool, D-026). */
  kind: 'command' | 'report' | 'reply' | 'say'
  /** Who said it: «Sən», an orchestrator, or the card a report is about. */
  who: string
  text: string
  /** For a reply: next steps offered as buttons. */
  suggestions?: string[]
  /** For a reply or a say: the card that said it. */
  card?: string
  /** For a report: what happened. */
  tone?: 'done' | 'waiting' | 'exited'
  /** The same report this many times in a row (T-201): «Main finished» ×5 is one line; `at` is the last, `first` the first. */
  count?: number
  first?: number
}

/** The same report again: same card, same words, same tone. */
const sameReport = (a: ThreadEntry | undefined, b: Pick<ThreadEntry, 'kind' | 'who' | 'text' | 'tone'>) =>
  !!a && a.kind === 'report' && b.kind === 'report' && a.who === b.who && a.text === b.text && a.tone === b.tone

/** The same card saying its next step (D-026): one line, which shows the last. */
const sameSpeaker = (a: ThreadEntry | undefined, b: Pick<ThreadEntry, 'kind' | 'who' | 'card'>) =>
  !!a && a.kind === 'say' && b.kind === 'say' && (a.card && b.card ? a.card === b.card : a.who === b.who)

const joins = (a: ThreadEntry | undefined, b: Pick<ThreadEntry, 'kind' | 'who' | 'text' | 'tone' | 'card'>) => sameReport(a, b) || sameSpeaker(a, b)

/**
 * Runs of the same report, or of one card's `say`s, as one entry, its count
 * summed, its words and time the last (T-201). For a thread saved before reports were joined as they came.
 */
export function collapseRepeats(list: readonly ThreadEntry[]): ThreadEntry[] {
  const out: ThreadEntry[] = []
  for (const entry of list) {
    const last = out.at(-1)
    if (last && joins(last, entry)) {
      out[out.length - 1] = { ...entry, id: last.id, count: (last.count ?? 1) + (entry.count ?? 1), first: last.first ?? last.at }
    } else out.push(entry)
  }
  return out
}

export const MAX = 500

let key = ''
let entries: ThreadEntry[] = []
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function load(storageKey: string): ThreadEntry[] {
  try {
    const list = JSON.parse(window.localStorage.getItem(storageKey) ?? '[]')
    return Array.isArray(list) ? list.filter((e) => e && typeof e.text === 'string').slice(-MAX) : []
  } catch {
    return []
  }
}

function save() {
  try {
    window.localStorage.setItem(key, JSON.stringify(entries))
  } catch {
    // A full storage loses the oldest history, not the board.
    entries = entries.slice(-Math.floor(MAX / 2))
  }
}

/** Switches to the thread of `project`. */
export function openThread(project: string): void {
  const next = `orch.thread.${project || 'Orch'}`
  if (next === key) return
  key = next
  entries = load(key)
  emit()
}

/**
 * Adds a line; `at` for one said earlier (a message from while the page was
 * closed). The report just said again (an agent that finishes, starts and
 * finishes) counts up on the last line instead of adding one (T-201); so does
 * the next `say` of the card that spoke last, whose words take its place.
 */
export function addToThread(entry: Omit<ThreadEntry, 'id' | 'at' | 'count' | 'first'> & { at?: number }): void {
  if (!key) return
  const last = entries.at(-1)
  const at = entry.at ?? Date.now()
  if (last && joins(last, entry)) {
    entries = [...entries.slice(0, -1), { ...last, who: entry.who, text: entry.text, at, count: (last.count ?? 1) + 1, first: last.first ?? last.at }]
    save()
    emit()
    return
  }
  entries = [...entries, { ...entry, id: (last?.id ?? 0) + 1, at }].slice(-MAX)
  save()
  emit()
}

export function clearThread(): void {
  entries = []
  save()
  emit()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The thread as it is now, outside React (tests). */
export const threadNow = (): readonly ThreadEntry[] => entries

export function useThread(): readonly ThreadEntry[] {
  return useSyncExternalStore(subscribe, () => entries)
}

export type ThreadQuestion = {
  id: string
  card: string
  name: string
  text: string
  options: string[]
  at: number
}

const MASCOT_KEY = 'orch.mascot'
let mascotOn = (() => {
  try {
    return window.localStorage.getItem(MASCOT_KEY) !== '0'
  } catch {
    return true
  }
})()
const mascotListeners = new Set<() => void>()

export function mascotEnabled(): boolean {
  return mascotOn
}

export function setMascot(on: boolean): void {
  if (on === mascotOn) return
  mascotOn = on
  try {
    window.localStorage.setItem(MASCOT_KEY, on ? '1' : '0')
  } catch {
    // Private mode: still applies in memory.
  }
  for (const listener of mascotListeners) listener()
}

export function useMascot(): boolean {
  return useSyncExternalStore(
    (listener) => {
      mascotListeners.add(listener)
      return () => mascotListeners.delete(listener)
    },
    () => mascotOn,
  )
}

type LiveState = {
  status: string
  questions: readonly ThreadQuestion[]
}

let live: LiveState = { status: '', questions: [] }
let answerHandler: ((id: string, answer: string) => void) | null = null
let dismissHandler: ((id: string) => void) | null = null
const liveListeners = new Set<() => void>()

export function syncThreadLive(next: {
  status: string
  questions: readonly ThreadQuestion[]
  onAnswer: (id: string, answer: string) => void
  onDismiss: (id: string) => void
}): void {
  answerHandler = next.onAnswer
  dismissHandler = next.onDismiss
  if (live.status === next.status && live.questions === next.questions) return
  live = { status: next.status, questions: next.questions }
  for (const listener of liveListeners) listener()
}

export function useThreadLive(): LiveState {
  return useSyncExternalStore(
    (listener) => {
      liveListeners.add(listener)
      return () => liveListeners.delete(listener)
    },
    () => live,
  )
}

export function answerThreadQuestion(id: string, answer: string): void {
  answerHandler?.(id, answer)
}

export function dismissThreadQuestion(id: string): void {
  dismissHandler?.(id)
}

/** What the person typed: «Sən» (kept in Azerbaijani in old threads) or «You». */
export const isMine = (who: string) => who === 'Sən' || who === 'You'

/** The talk alone: the person's own words and the agents' replies (T-210). */
export const isTalk = (entry: ThreadEntry) => entry.kind === 'reply' || (entry.kind === 'command' && isMine(entry.who))

/** The agents among themselves (D-026): their messages to each other and what they say they do. */
export const isChatter = (entry: ThreadEntry) => entry.kind === 'say' || (entry.kind === 'command' && !isMine(entry.who) && entry.text.startsWith('→ '))

export type ThreadGroup = {
  id: number
  at: number
  command?: ThreadEntry
  reply?: ThreadEntry
  /** Reports, and the `say`s between them. */
  reports: ThreadEntry[]
}

/** Local hour key (`YYYY-MM-DD-HH`) so hour dividers split across days too. */
export function hourBucket(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${d.getHours()}`
}

/** Groups consecutive reports and `say`s under the command or reply that preceded them. */
export function groupThread(list: readonly ThreadEntry[]): ThreadGroup[] {
  const groups: ThreadGroup[] = []
  for (const entry of list) {
    if (entry.kind === 'command') {
      groups.push({ id: entry.id, at: entry.at, command: entry, reports: [] })
      continue
    }
    if (entry.kind === 'reply') {
      groups.push({ id: entry.id, at: entry.at, reply: entry, reports: [] })
      continue
    }
    const last = groups.at(-1)
    if (last) {
      last.reports.push(entry)
    } else {
      groups.push({ id: entry.id, at: entry.at, reports: [entry] })
    }
  }
  return groups
}
