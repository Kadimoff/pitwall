// The board's theme: dark (the default) or light, kept in localStorage
// (`orch.theme`) and set on <html data-theme>. Applied when this module
// loads, before the first paint, so a light board never flashes dark.

import { useSyncExternalStore } from 'react'

export type Theme = 'dark' | 'light'

const KEY = 'orch.theme'
const FADE_MS = 300
const listeners = new Set<() => void>()

function saved(): Theme {
  try {
    return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

let current: Theme = saved()
document.documentElement.dataset.theme = current

export function theme(): Theme {
  return current
}

/** Switches the theme with a short cross-fade (none if the person asked for less motion). */
export function setTheme(next: Theme) {
  if (next === current) return
  const root = document.documentElement
  const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  if (!calm) {
    root.classList.add('theme-fade')
    window.setTimeout(() => root.classList.remove('theme-fade'), FADE_MS)
  }
  current = next
  root.dataset.theme = next
  try {
    localStorage.setItem(KEY, next)
  } catch {
    // A private window may refuse storage; the theme still applies now.
  }
  for (const listener of listeners) listener()
}

export function useTheme(): Theme {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    theme,
  )
}

/** The default ink is chalk: the text colour of whichever theme is on. */
export const CHALK = '#ececf0'
export const inkColor = (tint: string) => (tint.toLowerCase() === CHALK ? 'var(--text)' : tint)
