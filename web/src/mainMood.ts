// Live state machine for Main's mascot Kitty (T-139).
import { useSyncExternalStore } from 'react'

export type KittyState = 'sleep' | 'idle' | 'thinking' | 'working' | 'debug' | 'success' | 'error'

const DEBUG_MS = 4000
const SUCCESS_MS = 3000

const listeners = new Set<() => void>()

let mainId: string | null = null
let paused = false
let noTools = false
let thinking = false
let workerError = false
let debugActive = false
let successActive = false
const activeWorkers = new Set<string>()

let debugTimer = 0
let successTimer = 0
let current: KittyState = 'sleep'

function clearTimer(id: number): number {
  if (id) window.clearTimeout(id)
  return 0
}

function compute(): KittyState {
  if (!mainId || paused) return 'sleep'
  if (debugActive) return 'debug'
  if (noTools || workerError) return 'error'
  if (activeWorkers.size > 0) return 'working'
  if (successActive) return 'success'
  if (thinking) return 'thinking'
  return 'idle'
}

function emitIfChanged(): void {
  const next = compute()
  if (next === current) return
  current = next
  listeners.forEach((listener) => listener())
}

function resetWork(): void {
  thinking = false
  workerError = false
  activeWorkers.clear()
  debugActive = false
  successActive = false
  debugTimer = clearTimer(debugTimer)
  successTimer = clearTimer(successTimer)
}

function triggerSuccess(): void {
  successActive = true
  successTimer = clearTimer(successTimer)
  successTimer = window.setTimeout(() => {
    successTimer = 0
    successActive = false
    emitIfChanged()
  }, SUCCESS_MS)
}

export type MainBoardSnapshot = {
  /** Active workspace Main card ID, or null when none. */
  mainId: string | null
  /** True when Main is paused or «Hamısını dayandır» was pressed. */
  paused: boolean
  /** True when Main's session has no board tools (`no` or `off`). */
  noTools: boolean
  /** Exit code when Main's own session exited, or null. */
  mainExitCode: number | null
  /** Workers spawned by Main whose sessions have exited. */
  exitedWorkers: ReadonlyArray<{ id: string; exitCode: number | null }>
}

/** Syncs Main's presence, pause/tools flags, and worker exits from App state. */
export function syncMainBoard(snap: MainBoardSnapshot): void {
  if (snap.mainId !== mainId) {
    const hadMain = mainId !== null
    mainId = snap.mainId
    noTools = false
    if (hadMain || !mainId) resetWork()
  }
  if (!mainId) {
    paused = false
    noTools = false
    emitIfChanged()
    return
  }
  paused = snap.paused
  noTools = snap.noTools
  if (snap.mainExitCode !== null && snap.mainExitCode !== 0) {
    workerError = true
  }
  for (const w of snap.exitedWorkers) {
    if (!activeWorkers.has(w.id)) continue
    activeWorkers.delete(w.id)
    if (w.exitCode !== null && w.exitCode !== 0) {
      workerError = true
    } else if (activeWorkers.size === 0 && !workerError) {
      triggerSuccess()
    }
  }
  emitIfChanged()
}

/** Called when a command is sent to Main. */
export function noteMainCommand(): void {
  workerError = false
  successActive = false
  successTimer = clearTimer(successTimer)
  if (activeWorkers.size === 0) thinking = true
  emitIfChanged()
}

/** Called when Main calls any board MCP tool (confirms tools are connected). */
export function noteMainTool(): void {
  if (!noTools) return
  noTools = false
  emitIfChanged()
}

/** Called when Main spawns a worker card via `spawn_agent`. */
export function noteMainSpawn(workerCardId: string): void {
  noTools = false
  thinking = false
  workerError = false
  successActive = false
  successTimer = clearTimer(successTimer)
  activeWorkers.add(workerCardId)
  emitIfChanged()
}

/** Called when Main calls `read_terminal` (shows `debug` for ~4 s, then returns). */
export function noteMainReadTerminal(): void {
  noTools = false
  debugActive = true
  debugTimer = clearTimer(debugTimer)
  debugTimer = window.setTimeout(() => {
    debugTimer = 0
    debugActive = false
    emitIfChanged()
  }, DEBUG_MS)
  emitIfChanged()
}

/** Called when a worker spawned by Main finishes or sends a report to Main. */
export function noteWorkerDone(workerCardId: string): void {
  if (!activeWorkers.delete(workerCardId)) return
  if (activeWorkers.size === 0 && !workerError) {
    triggerSuccess()
  }
  emitIfChanged()
}

export function mainMood(): KittyState {
  return current
}

export function useMainMood(): KittyState {
  return useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }, mainMood)
}
