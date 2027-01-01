import { useLayoutEffect, useRef } from 'react'
import { ArrowRight, CircleHelp, CornerDownLeft } from 'lucide-react'
import { PHASE_LABEL, type Phase } from '../boardApi'
import { useChat, type ChatLine } from '../chat'
import { isMine } from '../thread'
import { L, lang } from '../i18n'
import { PixelKitty, phaseToKittyState } from './PixelKitty'

const time = (at: number) => new Date(at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })

/**
 * An agent card's face (D-026): who it is, how it is, and its last short
 * messages. The terminal stays as it is underneath.
 */
export function ChatFace({
  card,
  name,
  agent,
  phase,
  tail,
  picked,
  raised,
  onAnswer,
}: {
  card: string
  name: string
  agent: string
  phase: Phase
  /** The terminal's last lines, for an agent that has said nothing yet or is asking. */
  tail: readonly string[]
  /** The card is picked: the wheel scrolls the messages, not the board. */
  picked: boolean
  /** Something lies over the card's bottom: the messages keep clear of it. */
  raised: boolean
  /** Opens the terminal with the cursor in it; absent where this person may not type. */
  onAnswer?: () => void
}) {
  const lines = useChat(card)
  const waiting = phase === 'waiting'
  const quiet = !lines.some((line) => line.kind !== 'in')
  const shownTail = quiet || waiting ? tail : []
  const listRef = useRef<HTMLDivElement>(null)
  const lastId = lines.at(-1)?.id
  useLayoutEffect(() => {
    const list = listRef.current
    if (list) list.scrollTop = list.scrollHeight
  }, [lastId, shownTail.length, waiting])

  return (
    <div className={`chat-face${picked ? ' nodrag nowheel nopan' : ' card-drag'}${raised ? ' is-raised' : ''}`} data-testid="chat-face">
      <div className="chat-who">
        <span className="chat-avatar">
          <PixelKitty state={phaseToKittyState(phase)} size={40} />
        </span>
        <span className="chat-id">
          <span className="chat-name" data-testid="chat-name">{name}</span>
          <span className="chat-state" data-testid="chat-state">
            {PHASE_LABEL[phase]} · {agent}
          </span>
        </span>
      </div>
      <div className="chat-list" ref={listRef} role="log" aria-label={L(`${name}: son mesajlar`, `${name}: latest messages`)}>
        {lines.map((line) => (
          <Line key={line.id} line={line} />
        ))}
        {shownTail.length > 0 && (
          <div className="chat-tail" data-testid="chat-tail">
            {shownTail.map((text, i) => (
              <span key={i}>{text}</span>
            ))}
          </div>
        )}
      </div>
      {waiting && onAnswer && (
        <div className="chat-answer">
          <span>{L('Terminalda cavabını gözləyir', 'Waiting for your answer in the terminal')}</span>
          <button type="button" className="button button-accent nodrag" onClick={onAnswer} data-testid="chat-answer">
            <CornerDownLeft size={13} /> {L('Cavab ver', 'Answer')}
          </button>
        </div>
      )}
    </div>
  )
}

function Line({ line }: { line: ChatLine }) {
  const who = line.who && isMine(line.who) ? L('Sən', 'You') : line.who
  return (
    <div className={`chat-line is-${line.kind}`} data-testid="chat-line" data-kind={line.kind}>
      {(who || line.kind === 'ask') && (
        <span className="chat-line-who">
          {line.kind === 'out' && <ArrowRight size={11} aria-label={L('Kimə', 'To')} />}
          {line.kind === 'ask' ? (
            <>
              <CircleHelp size={11} aria-hidden="true" /> {L('sual', 'question')}
            </>
          ) : (
            who
          )}
        </span>
      )}
      <span className="chat-line-text">{line.text}</span>
      <time className="chat-line-time">{time(line.at)}</time>
    </div>
  )
}
