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

export function addToThread(entry: Omit<ThreadEntry, 'id' | 'at'>): void {
  if (!key) return
  const last = entries.at(-1)
  entries = [...entries, { ...entry, id: (last?.id ?? 0) + 1, at: Date.now() }].slice(-MAX)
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
