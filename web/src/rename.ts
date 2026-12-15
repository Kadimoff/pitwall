import { useEffect, useRef } from 'react'

/** Nodes that can start renaming themselves (F2, or a double click in «Laylar»). */
const starters = new Map<string, () => void>()

/** Lets F2 and «Laylar» start renaming node `id`: `start` opens its name field. */
export function useRenameRequest(id: string, start: () => void, enabled = true) {
  const latest = useRef(start)
  latest.current = start
  useEffect(() => {
    if (!enabled) return
    const run = () => latest.current()
    starters.set(id, run)
    return () => {
      if (starters.get(id) === run) starters.delete(id)
    }
  }, [id, enabled])
}

/** Opens node `id`'s name field; false if it has none on screen. */
export function requestRename(id: string): boolean {
  const start = starters.get(id)
  if (!start) return false
  start()
  return true
}
