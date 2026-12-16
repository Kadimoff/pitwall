import { useEffect, useRef } from 'react'
import type { TerminalNode } from '../board'
import { sessionPhase, withLive, type BoardApi, type Phase } from '../boardApi'
import { isDone, useLives } from '../motion'
import { addToThread } from '../thread'
import { L } from '../i18n'

type Props = Pick<BoardApi, 'sessions' | 'sessionsKnown' | 'paused'> & { cards: readonly TerminalNode[] }

/**
 * Writes the agents' reports into the thread as their status changes: a card
 * finished what it was sent, asks the person, or its process ended. Renders nothing.
 */
export function ThreadWatcher({ cards, sessions, sessionsKnown, paused }: Props) {
  const lives = useLives(cards.map((card) => card.data.session))
  const before = useRef<Map<string, Phase> | null>(null)
  const known = { sessions, sessionsKnown, paused }
  const now = new Map(cards.map((card, i) => [card.id, withLive(sessionPhase(card.data.session, known), lives[i] ?? null)]))
  const key = [...now].map(([id, phase]) => `${id}:${phase}`).join(',')

  useEffect(() => {
    const last = before.current
    before.current = now
    // The first look, and a page still learning its sessions, are not news.
    if (!last || !sessionsKnown) return
    for (const card of cards) {
      const was = last.get(card.id)
      const is = now.get(card.id)
      if (!was || was === is) continue
      const name = card.data.name
      if (is === 'waiting') addToThread({ kind: 'report', who: name, text: L(`${name} səni gözləyir`, `${name} is waiting for you`), tone: 'waiting' })
      else if (is === 'ready' && (was === 'running' || was === 'waiting') && isDone(card.data.session, 'ready'))
        addToThread({ kind: 'report', who: name, text: L(`${name} bitirdi`, `${name} finished`), tone: 'done' })
      else if (is === 'exited') {
        const code = card.data.session ? sessions.get(card.data.session)?.exit_code : null
        addToThread({ kind: 'report', who: name, text: L(`${name} dayandı${code === null || code === undefined ? '' : ` (kod ${code})`}`, `${name} stopped${code === null || code === undefined ? '' : ` (code ${code})`}`), tone: 'exited' })
      }
    }
    // `key` says when any phase changed; `now` and `cards` are read with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, sessionsKnown])

  return null
}
