// The page's side of the desk (`orch-server` `desk.rs`): it takes the board
// tools agents call (start an agent, send a message, show a page, ask the
// person) with a long poll, carries each out and sends back the result.

import { useEffect, useRef } from 'react'
import { api, ApiError, type DeskAsk } from './api'

/** Waits this long after a failed poll (server restarting, or an older one without the desk). */
const RETRY_MS = 3000

/**
 * Keeps one long poll open while mounted; `handle` carries an ask out and
 * returns the tool's text, or throws why it could not.
 */
export function useDesk(handle: (ask: DeskAsk) => Promise<string>, on: boolean): void {
  const handleRef = useRef(handle)
  useEffect(() => {
    handleRef.current = handle
  }, [handle])

  useEffect(() => {
    if (!on) return
    const stop = new AbortController()
    let gone = false
    const answer = async (ask: DeskAsk) => {
      let ok = true
      let text: string
      try {
        text = await handleRef.current(ask)
      } catch (error) {
        ok = false
        text = error instanceof Error ? error.message : String(error)
      }
      await api.deskAnswer(ask.id, ok, text).catch(() => undefined)
    }
    const loop = async () => {
      while (!gone) {
        try {
          const { asks } = await api.desk(stop.signal)
          // Each in its own time: a slow one (a start) does not hold up a message.
          for (const ask of asks) void answer(ask)
        } catch (error) {
          if (gone) return
          // 404: a server from before the desk; keep trying slowly, it may be restarted.
          const wait = error instanceof ApiError && error.status === 404 ? RETRY_MS * 10 : RETRY_MS
          await new Promise((resolve) => window.setTimeout(resolve, wait))
        }
      }
    }
    void loop()
    return () => {
      gone = true
      stop.abort()
    }
  }, [on])
}

/** A refusal the agent reads as the tool's error. */
export class Refused extends Error {}
