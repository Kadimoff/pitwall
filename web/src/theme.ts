// The board's theme: dark (the default) or light, kept in localStorage
// (`orch.theme`) and set on <html data-theme>. Applied when this module
// loads, before the first paint, so a light board never flashes dark.

import { useSyncExternalStore } from 'react'

export type Theme = 'dark' | 'light'

const KEY = 'orch.theme'
const listeners = new Set<() => void>()
/** Switches still under way; colour transitions stay off until none is. */
let switching = 0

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

/**
 * Switches the theme. The browser takes a picture of the page before and
 * after and cross-fades the two (S-42, T-121): a fade of every element's
 * colours made each frame restyle the whole page, 100-200 ms a frame with a
 * few terminals. Instant if the person asked for less motion, or if the
 * browser has no view transitions.
 */
export function setTheme(next: Theme) {
  if (next === current) return
  const root = document.documentElement
  const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  // No element runs a colour transition of its own meanwhile: the new picture
  // would catch it half way and the page would jump once the fade is over.
  switching++
  root.classList.add('theme-switch')
  const done = () => {
    if (--switching === 0) root.classList.remove('theme-switch')
  }
  if (calm || !('startViewTransition' in document)) {
    apply(next)
    void root.offsetHeight // styles worked out with transitions off
    requestAnimationFrame(done)
    return
  }
  void document.startViewTransition(() => apply(next)).finished.finally(done)
}

function apply(next: Theme) {
  current = next
  document.documentElement.dataset.theme = next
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
