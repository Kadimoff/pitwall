import { useViewport } from '@xyflow/react'
import { useBubble, type Travel } from '../chat'

/**
 * The line an agent just said, over its card's head (D-026). It keeps its
 * size when the board is zoomed out, so it can be read from afar.
 */
export function SpeechBubble({ card }: { card: string }) {
  const bubble = useBubble(card)
  return bubble ? <Shown key={bubble.id} text={bubble.text} from={bubble.from} /> : null
}

function Shown({ text, from }: { text: string; from?: string }) {
  const { zoom } = useViewport()
  const scale = Math.min(2.5, Math.max(1, 1 / zoom))
  return (
    <div className="speech-at" style={{ width: `${100 / scale}%`, transform: `scale(${scale})` }} aria-live="polite">
      <div className="speech" data-testid="speech-bubble">
        {from && <span className="speech-from">{from}</span>}
        <span className="speech-text">{text}</span>
      </div>
    </div>
  )
}

/** A message on its way along a wire; `path` is the wire's own. */
export function TravellingBubble({ travel, path }: { travel: Travel; path: string }) {
  return (
    <div
      key={travel.id}
      className={`speech speech-travel${travel.reverse ? ' is-reverse' : ''}`}
      style={{ offsetPath: `path("${path}")` }}
      aria-hidden="true"
      data-testid="wire-bubble"
    >
      <span className="speech-text">{travel.text}</span>
    </div>
  )
}
