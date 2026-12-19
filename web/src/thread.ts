// The thread: what was asked on the board and what the agents did about it,
// newest last. Kept in the browser per project (`orch.thread.<project>`), at
// most MAX entries, so it outlives a reload but not a cleared browser.

import { useSyncExternalStore } from 'react'

export type ThreadEntry = {
  id: number
  /** Milliseconds since the Unix epoch. */
  at: number
  kind: 'command' | 'report'
  /** Who said it: «Sən», an orchestrator, or the card a report is about. */
  who: string
  text: string
  /** For a report: what happened. */
  tone?: 'done' | 'waiting' | 'exited'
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

/** Adds a line; `at` for one said earlier (a message from while the page was closed). */
export function addToThread(entry: Omit<ThreadEntry, 'id' | 'at'> & { at?: number }): void {
  if (!key) return
  const last = entries.at(-1)
  entries = [...entries, { ...entry, id: (last?.id ?? 0) + 1, at: entry.at ?? Date.now() }].slice(-MAX)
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

export type ThreadGroup = {
  id: number
  at: number
  command?: ThreadEntry
  reports: ThreadEntry[]
}

/** Local hour key (`YYYY-MM-DD-HH`) so hour dividers split across days too. */
export function hourBucket(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${d.getHours()}`
}

/** Groups consecutive reports under the command that preceded them. */
export function groupThread(list: readonly ThreadEntry[]): ThreadGroup[] {
  const groups: ThreadGroup[] = []
  for (const entry of list) {
    if (entry.kind === 'command') {
      groups.push({ id: entry.id, at: entry.at, command: entry, reports: [] })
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
