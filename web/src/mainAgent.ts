// Which CLI «Main» runs (T-108): Claude Code unless the person picks another
// in the command bar. The pick is kept in this browser; a Main that is
// already on the board keeps its CLI.
import { useSyncExternalStore } from 'react'
import { isAgentId, type AgentId } from './agents'

const KEY = 'pitwall.mainAgent'
export const DEFAULT_MAIN: AgentId = 'claude'
/** The CLIs `pitwall connect` gives the board's tools to; others are connected by hand. */
export const CONNECTABLE: readonly AgentId[] = ['claude', 'agy', 'codex', 'opencode']
const listeners = new Set<() => void>()

export function mainAgent(): AgentId {
  const saved = window.localStorage.getItem(KEY)
  return isAgentId(saved) && saved !== 'shell' ? saved : DEFAULT_MAIN
}

export function setMainAgent(id: AgentId) {
  window.localStorage.setItem(KEY, id)
  listeners.forEach((listener) => listener())
}

export function useMainAgent(): AgentId {
  return useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }, mainAgent)
}
