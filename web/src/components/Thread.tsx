import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CornerDownLeft, Trash2 } from 'lucide-react'
import { clearThread, useThread, type ThreadEntry } from '../thread'

type Filter = 'all' | 'command' | 'report'

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'Hamısı' },
  { id: 'command', label: 'Əmrlər' },
  { id: 'report', label: 'Hesabatlar' },
]

const time = (at: number) => new Date(at).toLocaleTimeString('az', { hour: '2-digit', minute: '2-digit' })

/** The thread panel above the command bar: commands and what came of them. */
export function Thread({ project, onPick }: { project: string; onPick: (text: string) => void }) {
  const entries = useThread()
  const [filter, setFilter] = useState<Filter>('all')
  const listRef = useRef<HTMLOListElement>(null)
  const shown = filter === 'all' ? entries : entries.filter((e) => e.kind === filter)

  // Newest at the bottom, and the panel opens there.
  useLayoutEffect(() => {
    const list = listRef.current
    if (list) list.scrollTop = list.scrollHeight
  }, [shown.length, filter])

  return (
    <div className="thread" role="dialog" aria-label="Thread" data-testid="thread">
      <div className="thread-head">
        <span className="thread-title">Thread</span>
        <span className="thread-project">{project}</span>
        <span className="thread-filters" role="tablist">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={filter === f.id}
              className={filter === f.id ? 'is-on' : ''}
              onClick={() => setFilter(f.id)}
              data-testid={`thread-filter-${f.id}`}
            >
              {f.label}
            </button>
          ))}
        </span>
        <ClearButton disabled={entries.length === 0} />
      </div>
      {shown.length === 0 ? (
        <p className="thread-empty" data-testid="thread-empty">
          {entries.length === 0 ? 'Hələ heç nə yoxdur. Əmrlər və agentlərin hesabatları burada görünəcək.' : 'Bu filtrdə heç nə yoxdur.'}
        </p>
      ) : (
        <ol className="thread-list" ref={listRef}>
          {shown.map((entry) => (
            <Entry key={entry.id} entry={entry} onPick={onPick} />
          ))}
        </ol>
      )}
      <div className="thread-foot">
        {entries.length} / 500 · bu brauzerdə, «{project}» üçün
      </div>
    </div>
  )
}

function Entry({ entry, onPick }: { entry: ThreadEntry; onPick: (text: string) => void }) {
  if (entry.kind === 'report') {
    return (
      <li className={`thread-report tone-${entry.tone ?? 'info'}`} data-testid="thread-report">
        <span className="thread-dot" />
        <span className="thread-text">{entry.text}</span>
        <time className="thread-time">{time(entry.at)}</time>
      </li>
    )
  }
  return (
    <li className="thread-command" data-testid="thread-command">
      <span className="thread-who">{entry.who}</span>
      <button type="button" className="thread-reuse" onClick={() => onPick(entry.text)} title="Panelə yaz">
        <span className="thread-text">{entry.text}</span>
        <CornerDownLeft size={12} />
      </button>
      <time className="thread-time">{time(entry.at)}</time>
    </li>
  )
}

/** Clearing takes two clicks. */
function ClearButton({ disabled }: { disabled: boolean }) {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const timer = window.setTimeout(() => setArmed(false), 3000)
    return () => window.clearTimeout(timer)
  }, [armed])
  return (
    <button
      type="button"
      className={`thread-clear${armed ? ' is-armed' : ''}`}
      disabled={disabled}
      onClick={() => {
        if (!armed) return setArmed(true)
        setArmed(false)
        clearThread()
      }}
      title={armed ? 'Bir də bas: hamısı silinəcək' : 'Thread-i təmizlə'}
      data-testid="thread-clear"
    >
      <Trash2 size={12} />
      {armed ? 'Sil?' : ''}
    </button>
  )
}
