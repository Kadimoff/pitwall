/**
 * Commands held for a terminal that cannot take them yet (T-076, P-43): one
 * that is asking the person a question gets them once the question is over;
 * one still starting gets them once it is ready (S-120).
 */
import { useMemo, useSyncExternalStore } from 'react'

/** How long a command waits for a question to end. */
export const HOLD_MS = 15 * 60_000
/** How long a starting terminal is waited for. */
export const START_MS = 10_000
/** How long the question must stay gone before the commands go (a redraw is not an answer). */
export const CLEAR_MS = 1500

/**
 * A short reply that answers the question itself (a menu number, yes or no):
 * it goes straight in, so a question can be answered from the board.
 */
export function isAnswer(text: string): boolean {
  return /^(\d{1,2}|y|n|yes|no|hə|he|yox|bəli|xeyr|ok)$/i.test(text.trim())
}

/**
 * `question`: waits for the question to end, sent by the release loop.
 * `start`: waits for the card to start; `send` sends it itself and only shows
 * it here, so the card says so and «Ləğv et» can stop it.
 */
export type HeldWhy = 'question' | 'start'
export type Held = { id: string; session: string; name: string; text: string; at: number; why: HeldWhy }

let held: readonly Held[] = []
const listeners = new Set<() => void>()
const emit = () => {
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
let next = 0

/** The wait, unless a test made it shorter (`localStorage['orch.holdMs']`). */
export function holdMs(): number {
  try {
    const set = Number(localStorage.getItem('orch.holdMs'))
    if (set > 0) return set
  } catch {
    // Storage refused: the usual wait.
  }
  return HOLD_MS
}

export function hold(session: string, name: string, text: string, why: HeldWhy = 'question'): Held {
  const item = { id: `h-${Date.now().toString(36)}-${next++}`, session, name, text, at: Date.now(), why }
  held = [...held, item]
  emit()
  return item
}

/** Takes the held commands that `keep` says no to, in the order they came. */
export function take(keep: (item: Held) => boolean): Held[] {
  const out = held.filter((item) => !keep(item))
  if (out.length === 0) return []
  held = held.filter(keep)
  emit()
  return out
}

/** Drops what is held for `session` (the card's «Ləğv et»). */
export function cancel(session: string): number {
  return take((item) => item.session !== session).length
}

export function allHeld(): readonly Held[] {
  return held
}

/** Whether `item` is still held (not sent, not cancelled). */
export function isHeld(item: Held): boolean {
  return held.includes(item)
}

export function useHeld(): readonly Held[] {
  return useSyncExternalStore(subscribe, () => held)
}

/** What is held for one session; kept as one string so React compares it cheaply. */
export function useHeldFor(session: string | null): { text: string; why: HeldWhy }[] {
  const key = useSyncExternalStore(subscribe, () =>
    held
      .filter((item) => item.session === session)
      .map((item) => `${item.why}\u0001${item.text}`)
      .join('\u0000'),
  )
  return useMemo(
    () =>
      key
        ? key.split('\u0000').map((part) => {
            const [why, text] = part.split('\u0001')
            return { text, why: why as HeldWhy }
          })
        : [],
    [key],
  )
}
