// Signals for the board's motion that change too often for React state:
// which sessions are printing right now, and which wires carry a command.
// Components read them with `useSyncExternalStore` and re-render only when
// their own answer flips, not on every byte.

import { useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const emit = () => listeners.forEach((listener) => listener())

// ── activity ─────────────────────────────────────────────────────

/** A session counts as active for this long after its last output. */
export const ACTIVE_MS = 1500

const lastOutput = new Map<string, number>()
const active = new Set<string>()
let sweeper = 0

function sweep() {
  const now = performance.now()
  let changed = false
  for (const session of active) {
    if (now - (lastOutput.get(session) ?? 0) > ACTIVE_MS) {
      active.delete(session)
      lastOutput.delete(session)
      changed = true
    }
  }
  if (active.size === 0) {
    window.clearInterval(sweeper)
    sweeper = 0
  }
  if (changed) emit()
}

/** The session printed something live (not a replay of its scrollback). */
// «Done» means: given something to do from the board, then worked, then went
// quiet. A banner at start-up is not work, so only output after `assign` counts.
const assigned = new Set<string>()
const worked = new Set<string>()

/** The board just sent `session` something to do. */
export function assign(session: string): void {
  assigned.add(session)
  worked.delete(session)
}

export function touch(session: string): void {
  lastOutput.set(session, performance.now())
  if (assigned.has(session)) worked.add(session)
  if (active.has(session)) return
  active.add(session)
  if (!sweeper) sweeper = window.setInterval(sweep, 250)
  emit()
}

/** True while any of `sessions` has printed in the last `ACTIVE_MS`. */
export function useActive(sessions: readonly (string | null)[]): boolean {
  return useSyncExternalStore(subscribe, () => sessions.some((s) => s !== null && active.has(s)))
}

// ── live status ──────────────────────────────────────────────────

/** Sessions whose card is attached in this page, and those that wait for the person. */
const watched = new Set<string>()
const waiting = new Set<string>()

/** What this page sees of a session: printing, asking, quiet; null when no card here watches it. */
export type Live = 'working' | 'waiting' | 'idle' | null

export function watch(session: string, on: boolean): void {
  if (on === watched.has(session)) return
  if (on) watched.add(session)
  else {
    watched.delete(session)
    waiting.delete(session)
  }
  emit()
}

export function setWaiting(session: string, on: boolean): void {
  if (on === waiting.has(session)) return
  if (on) waiting.add(session)
  else waiting.delete(session)
  emit()
}

export function liveOf(session: string | null): Live {
  if (!session || !watched.has(session)) return null
  if (active.has(session)) return 'working'
  return waiting.has(session) ? 'waiting' : 'idle'
}

export function useLive(session: string | null): Live {
  return useSyncExternalStore(subscribe, () => liveOf(session))
}

/** `liveOf` for many sessions at once, as one string so React compares it cheaply. */
export function useLives(sessions: readonly (string | null)[]): Live[] {
  const key = useSyncExternalStore(subscribe, () => sessions.map((s) => liveOf(s) ?? '-').join(','))
  return key ? key.split(',').map((x) => (x === '-' ? null : (x as Live))) : []
}

// ── pulses ───────────────────────────────────────────────────────

/** A light running along a wire, from its orchestrator end; `at` tells one send from the next. */
export type Pulse = { at: number }

/** How long one light takes to cross a wire. */
export const PULSE_MS = 700

const pulses = new Map<string, Pulse>()

/** Sends a light along each wire. */
export function pulse(wireIds: readonly string[]): void {
  if (wireIds.length === 0) return
  const at = performance.now()
  for (const id of wireIds) pulses.set(id, { at })
  emit()
  window.setTimeout(() => {
    let changed = false
    for (const id of wireIds) {
      if (pulses.get(id)?.at === at) {
        pulses.delete(id)
        changed = true
      }
    }
    if (changed) emit()
  }, PULSE_MS + 150)
}

export function usePulse(wireId: string): Pulse | undefined {
  return useSyncExternalStore(subscribe, () => pulses.get(wireId))
}

// ── camera ───────────────────────────────────────────────────────

/** `ms`, or 0 when the system asks for reduced motion: the camera jumps instead of gliding. */
export function glide(ms: number): number {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : ms
}

/**
 * Done: it worked on what the board gave it and is quiet now (not asking), or
 * its process has ended. Read alongside `useLives`, which re-renders on each change.
 */
export function isDone(session: string | null, phase: string): boolean {
  if (phase === 'exited') return true
  return !!session && phase === 'ready' && worked.has(session)
}
