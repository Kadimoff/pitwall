// Whether the server has a newer page than this one (T-182): after a deploy
// a tab left open keeps running the old bundle until it is reloaded.

import { useEffect, useState } from 'react'

/** How often the page looks, besides when its tab comes back into view. */
export const FRESH_EVERY_MS = 5 * 60_000

/** The page bundle an `index.html` loads (`index-XXXX.js`), or null. */
export function bundleIn(html: string): string | null {
  return /\/assets\/(index-[\w-]+\.js)/.exec(html)?.[1] ?? null
}

/** The bundle this page was loaded with, from its own script tag. */
function ownBundle(): string | null {
  const src = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]')?.getAttribute('src') ?? ''
  return bundleIn(src)
}

/** True once `/` loads another bundle than this page runs. */
export function useNewVersion(): boolean {
  const [fresh, setFresh] = useState(false)
  useEffect(() => {
    const own = ownBundle()
    // A dev server (no built bundle) has nothing to compare.
    if (!own) return
    let stopped = false
    const look = async () => {
      try {
        const html = await (await fetch('/', { cache: 'no-store' })).text()
        const served = bundleIn(html)
        if (!stopped && served && served !== own) setFresh(true)
      } catch {
        // Offline or restarting: look again later.
      }
    }
    const timer = window.setInterval(() => void look(), FRESH_EVERY_MS)
    const back = () => document.visibilityState === 'visible' && void look()
    document.addEventListener('visibilitychange', back)
    return () => {
      stopped = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', back)
    }
  }, [])
  return fresh
}
