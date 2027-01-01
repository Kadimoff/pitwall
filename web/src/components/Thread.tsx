import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { CheckCircle2, ChevronDown, ChevronRight, ClipboardList, Clock, CornerDownLeft, Info, MessageSquare, MessagesSquare, Send, SquareTerminal, Trash2, X, XCircle } from 'lucide-react'
import {
  answerThreadQuestion,
  clearThread,
  collapseRepeats,
  dismissThreadQuestion,
  groupThread,
  hourBucket,
  isChatter,
  isMine,
  isTalk,
  useMascot,
  useThread,
  useThreadLive,
  type ThreadEntry,
  type ThreadQuestion,
} from '../thread'
import { useMainMood, type KittyState } from '../mainMood'
import { L, lang } from '../i18n'
import '../vendor/kitty2d.js'
import '../kitty.css'
import '../thread.css'

type Filter = 'all' | 'talk' | 'chatter' | 'command' | 'report'

const FILTERS: { id: Filter; label: string; icon?: ReactNode }[] = [
  { id: 'all', label: L('Hamısı', 'All') },
  { id: 'talk', label: L('Söhbət', 'Chat'), icon: <MessageSquare size={12} aria-hidden="true" /> },
  { id: 'chatter', label: L('Danışıq', 'Agents'), icon: <MessagesSquare size={12} aria-hidden="true" /> },
  { id: 'command', label: L('Əmrlər', 'Commands'), icon: <SquareTerminal size={12} aria-hidden="true" /> },
  { id: 'report', label: L('Hesabatlar', 'Reports'), icon: <ClipboardList size={12} aria-hidden="true" /> },
]

/** How Main is, as the dot by its name shows it: ready, busy, not running, or in trouble. */
type Tone = 'on' | 'busy' | 'off' | 'error'
function moodTone(mood: KittyState): Tone {
  if (mood === 'sleep') return 'off'
  if (mood === 'error') return 'error'
  if (mood === 'thinking' || mood === 'working' || mood === 'debug') return 'busy'
  return 'on'
}

/** A steady colour per name, so one agent's avatar is always the same. */
function hueOf(name: string): number {
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return hash % 360
}

/** «Main finished» under the name «Main» reads «Finished». */
function withoutName(who: string, text: string): string {
  if (!text.startsWith(`${who} `)) return text
  const rest = text.slice(who.length + 1)
  return rest.charAt(0).toLocaleUpperCase(lang) + rest.slice(1)
}

const time = (at: number) => new Date(at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })

function formatHour(at: number): string {
  const d = new Date(at)
  d.setMinutes(0, 0, 0)
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  const clock = d.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })
  if (sameDay) return clock
  const day = d.toLocaleDateString(lang, { month: 'short', day: 'numeric' })
  return `${day} · ${clock}`
}

function badgeText(who: string): string {
  const parts = who.trim().split(/[\s\-_]+/).filter(Boolean)
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase()
  return who.trim().slice(0, 2).toUpperCase() || '?'
}

function fallbackStatus(mood: KittyState): string {
  switch (mood) {
    case 'sleep':
      return L('Main hələ işə düşməyib', 'Main is not running yet')
    case 'thinking':
      return L('Main düşünür…', 'Main is thinking…')
    case 'working':
      return L('Agentlər işləyir…', 'Agents are working…')
    case 'debug':
      return L('Main yoxlayır…', 'Main is checking…')
    case 'success':
      return L('Hamısı bitdi', 'All done')
    case 'error':
      return L('Xəta baş verdi', 'An error occurred')
    case 'idle':
      return L('Main hazırdır', 'Main is ready')
  }
}

/** The thread panel above the command bar: commands and what came of them. */
export function Thread({
  project,
  onPick,
  onSuggestion,
  header,
}: {
  project: string
  onPick: (text: string) => void
  /** A suggestion of a reply was picked: its text goes to the card that made it. */
  onSuggestion: (text: string, card?: string) => Promise<unknown>
  header?: ReactNode
}) {
  const entries = useThread()
  const mood = useMainMood()
  const mascot = useMascot()
  const live = useThreadLive()
  const [filter, setFilter] = useState<Filter>('all')
  const listRef = useRef<HTMLOListElement>(null)
  const shown = collapseRepeats(filter === 'all' ? entries : entries.filter((e) => (filter === 'talk' ? isTalk(e) : filter === 'chatter' ? isChatter(e) : e.kind === filter)))
  const groups = filter === 'all' ? groupThread(entries) : null
  const statusText = live.status || fallbackStatus(mood)
  const tone = live.questions.length ? 'busy' : moodTone(mood)

  // Newest at the bottom, and the panel opens there.
  useLayoutEffect(() => {
    const list = listRef.current
    if (list) list.scrollTop = list.scrollHeight
  }, [shown.length, filter, live.questions.length])

  return (
    <div className="thread" role="dialog" aria-label="Thread" data-testid="thread">
      <div className="thread-hero" data-testid="thread-hero">
        <span className={`thread-hero-avatar is-${tone}`} data-testid="thread-hero-avatar">
          {mascot ? (
            <kitty-2d className="thread-kitty" state={mood} data-testid="thread-kitty" data-state={mood} aria-hidden="true" />
          ) : (
            <span className="thread-hero-initial" aria-hidden="true">
              M
            </span>
          )}
        </span>
        <div className="thread-hero-info">
          <span className="thread-hero-name">Main</span>
          <span className="thread-status" data-testid="thread-status">
            <span className={`thread-status-dot is-${tone}`} data-testid="thread-status-dot" aria-hidden="true" />
            {statusText}
          </span>
        </div>
      </div>
      <div className="thread-head">
        <div className="thread-header-slot" data-testid="thread-header-slot">
          {header}
        </div>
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
              {f.icon}
              {f.label}
            </button>
          ))}
        </span>
        <ClearButton disabled={entries.length === 0} />
      </div>
      {shown.length === 0 && live.questions.length === 0 ? (
        <div className="thread-empty" data-testid="thread-empty">
          <MessageSquare size={20} className="thread-empty-icon" aria-hidden="true" />
          <span>
            {entries.length === 0
              ? L('Hələ heç nə yoxdur. Əmrlər və agentlərin hesabatları burada görünəcək.', "Nothing yet. Commands and the agents' reports show here.")
              : L('Bu filtrdə heç nə yoxdur.', 'Nothing in this filter.')}
          </span>
        </div>
      ) : (
        <ol className="thread-list" ref={listRef}>
          {groups
            ? renderWithHours(groups, (g) => (
                <li key={g.id} className="thread-turn" data-testid="thread-turn">
                  {g.command && <CommandBubble entry={g.command} onPick={onPick} />}
                  {g.reply && <ReplyBubble entry={g.reply} onSuggestion={onSuggestion} />}
                  {g.reports.length > 0 && <ReportGroup reports={g.reports} />}
                </li>
              ))
            : renderWithHours(shown, (entry) => (
                <li key={entry.id} className="thread-turn">
                  {entry.kind === 'command' ? (
                    <CommandBubble entry={entry} onPick={onPick} />
                  ) : entry.kind === 'reply' ? (
                    <ReplyBubble entry={entry} onSuggestion={onSuggestion} />
                  ) : (
                    <FollowRow entry={entry} />
                  )}
                </li>
              ))}
          {live.questions.map((q) => (
            <li key={q.id} className="thread-turn">
              <QuestionCard question={q} />
            </li>
          ))}
        </ol>
      )}
      <div className="thread-foot">
        {entries.length} / 500 · {L(`bu brauzerdə, «${project}» üçün`, `in this browser, for «${project}»`)}
      </div>
    </div>
  )
}

function renderWithHours<T extends { id: number; at: number }>(
  items: readonly T[],
  renderItem: (item: T) => ReactNode,
): ReactNode[] {
  const out: ReactNode[] = []
  let prevBucket = ''
  for (const item of items) {
    const bucket = hourBucket(item.at)
    if (bucket !== prevBucket) {
      prevBucket = bucket
      const label = formatHour(item.at)
      out.push(
        <li key={`hr-${bucket}-${item.id}`} className="thread-divider" data-testid="thread-divider" aria-label={label}>
          <span>{label}</span>
        </li>,
      )
    }
    out.push(<Fragment key={item.id}>{renderItem(item)}</Fragment>)
  }
  return out
}

function Avatar({ who }: { who: string }) {
  return (
    <span className={`thread-avatar${who === 'Main' ? ' is-main' : ''}`} style={{ '--hue': hueOf(who) } as CSSProperties} aria-hidden="true">
      {badgeText(who)}
    </span>
  )
}

/** A command: the person's on the right, in their colour; an agent's (spawn, a message) on the left, under its avatar. */
function CommandBubble({ entry, onPick }: { entry: ThreadEntry; onPick: (text: string) => void }) {
  const mine = isMine(entry.who)
  const who = mine ? L('Sən', 'You') : entry.who
  return (
    <div className={`thread-command ${mine ? 'is-mine' : 'is-agent'}`} data-testid="thread-command">
      {!mine && <Avatar who={entry.who} />}
      <button type="button" className="thread-bubble thread-reuse" onClick={() => onPick(entry.text)} title={L('Sahəyə yaz', 'Put it in the field')}>
        <span className="thread-bubble-head">
          <span className="thread-who">{who}</span>
          <time className="thread-time">{time(entry.at)}</time>
        </span>
        <span className="thread-text">{entry.text}</span>
        <CornerDownLeft size={12} className="thread-reuse-icon" aria-hidden="true" />
      </button>
    </div>
  )
}

/** An agent's words to the person, on the left; its suggestions under them, one click each (T-210). */
function ReplyBubble({ entry, onSuggestion }: { entry: ThreadEntry; onSuggestion: (text: string, card?: string) => Promise<unknown> }) {
  const [sending, setSending] = useState(false)
  const pick = async (text: string) => {
    setSending(true)
    try {
      await onSuggestion(text, entry.card)
    } finally {
      setSending(false)
    }
  }
  return (
    <div className="thread-reply" data-testid="thread-reply">
      <Avatar who={entry.who} />
      <div className="thread-reply-main">
        <div className="thread-reply-body">
          <span className="thread-bubble-head">
            <span className="thread-who">{entry.who}</span>
            <time className="thread-time">{time(entry.at)}</time>
          </span>
          <span className="thread-text">{entry.text}</span>
        </div>
        {!!entry.suggestions?.length && (
          <div className="thread-suggestions" role="group" aria-label={L('Təkliflər', 'Suggestions')}>
            {entry.suggestions.map((text, i) => (
              <button
                key={i}
                type="button"
                className="thread-suggestion"
                disabled={sending}
                onClick={() => void pick(text)}
                title={L(`${entry.who}-ə göndər`, `Send to ${entry.who}`)}
                data-testid="thread-suggestion"
              >
                {text}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function ReportGroup({ reports: all }: { reports: ThreadEntry[] }) {
  const [open, setOpen] = useState(true)
  const reports = collapseRepeats(all)
  const says = reports.filter((r) => r.kind === 'say').length
  const real = reports.length - says
  const label = [
    real ? L(`${real} hesabat`, `${real} ${real === 1 ? 'report' : 'reports'}`) : '',
    says ? L(`${says} addım`, `${says} ${says === 1 ? 'step' : 'steps'}`) : '',
  ]
    .filter(Boolean)
    .join(' · ')
  // One report needs no folding.
  if (reports.length === 1)
    return (
      <div className="thread-group" data-testid="thread-group">
        <FollowRow entry={reports[0]} />
      </div>
    )
  return (
    <div className="thread-group" data-testid="thread-group">
      <button
        type="button"
        className="thread-group-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        data-testid="thread-group-toggle"
      >
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span>{label}</span>
        {!open && (
          <span className="thread-group-dots" aria-hidden="true">
            {reports.slice(0, 5).map((r) => (
              <span key={r.id} className={`thread-group-dot tone-${r.tone ?? 'info'}`} />
            ))}
          </span>
        )}
      </button>
      {open && (
        <div className="thread-group-list">
          {reports.map((r) => (
            <FollowRow key={r.id} entry={r} />
          ))}
        </div>
      )}
    </div>
  )
}

function ToneIcon({ tone }: { tone?: ThreadEntry['tone'] }) {
  if (tone === 'done') return <CheckCircle2 size={12} className="thread-tone-icon" aria-label={L('Bitdi', 'Done')} />
  if (tone === 'waiting') return <Clock size={12} className="thread-tone-icon" aria-label={L('Gözləyir', 'Waiting')} />
  if (tone === 'exited') return <XCircle size={12} className="thread-tone-icon" aria-label={L('Dayandı', 'Stopped')} />
  return <Info size={12} className="thread-tone-icon" aria-hidden="true" />
}

/** What stands under a command: a report, or what an agent says it is doing. */
function FollowRow({ entry }: { entry: ThreadEntry }) {
  return entry.kind === 'say' ? <SayRow entry={entry} /> : <ReportRow entry={entry} />
}

/** One card's `say`s in a row: one slim line, the last of them (D-026). */
function SayRow({ entry }: { entry: ThreadEntry }) {
  const count = entry.count ?? 1
  return (
    <div className="thread-say" data-testid="thread-say">
      <span className="thread-agent">{entry.who}</span>
      <span className="thread-text">{entry.text}</span>
      {count > 1 && (
        <span className="thread-count" title={L(`${count} addım, sonuncusu görünür`, `${count} steps, the last one shown`)} data-testid="thread-say-count">
          {count}
        </span>
      )}
      <time className="thread-time">{time(entry.at)}</time>
    </div>
  )
}

function ReportRow({ entry }: { entry: ThreadEntry }) {
  const count = entry.count ?? 1
  return (
    <div className={`thread-report tone-${entry.tone ?? 'info'}`} data-testid="thread-report">
      <Avatar who={entry.who} />
      <div className="thread-report-body">
        <div className="thread-report-head">
          <span className="thread-agent">{entry.who}</span>
          <ToneIcon tone={entry.tone} />
          {count > 1 && (
            <span
              className="thread-count"
              title={L(`${count} dəfə, ${time(entry.first ?? entry.at)} – ${time(entry.at)}`, `${count} times, ${time(entry.first ?? entry.at)} – ${time(entry.at)}`)}
              data-testid="thread-count"
            >
              ×{count}
            </span>
          )}
          <time className="thread-time">{time(entry.at)}</time>
        </div>
        <span className="thread-text">{withoutName(entry.who, entry.text)}</span>
      </div>
    </div>
  )
}

function QuestionCard({ question }: { question: ThreadQuestion }) {
  const [text, setText] = useState('')
  const send = (answer: string) => {
    const trimmed = answer.trim()
    if (trimmed) answerThreadQuestion(question.id, trimmed)
  }
  return (
    <div className="thread-question" data-testid="thread-question">
      <div className="thread-question-head">
        <Avatar who={question.name} />
        <span className="thread-agent">{question.name}</span>
        <Clock size={12} className="thread-tone-icon" aria-label={L('Sual gözləyir', 'Waiting for answer')} />
        <time className="thread-time">{time(question.at)}</time>
        <button
          type="button"
          className="thread-question-dismiss"
          title={L('Cavabsız bağla', 'Close without answering')}
          aria-label={L('Cavabsız bağla', 'Close without answering')}
          onClick={() => dismissThreadQuestion(question.id)}
          data-testid="thread-question-dismiss"
        >
          <X size={12} />
        </button>
      </div>
      <p className="thread-question-text">{question.text}</p>
      {question.options.length > 0 && (
        <div className="thread-question-options">
          {question.options.map((option) => (
            <button
              key={option}
              type="button"
              className="thread-question-option"
              onClick={() => send(option)}
              data-testid="thread-question-option"
            >
              {option}
            </button>
          ))}
        </div>
      )}
      <form
        className="thread-question-form"
        onSubmit={(event) => {
          event.preventDefault()
          send(text)
        }}
      >
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={L('Öz cavabın…', 'Your own answer…')}
          aria-label={L(`${question.name}-ə cavab`, `Answer to ${question.name}`)}
          data-testid="thread-question-input"
        />
        <button
          type="submit"
          className="thread-question-send"
          disabled={!text.trim()}
          aria-label={L('Göndər', 'Send')}
          data-testid="thread-question-send"
        >
          <Send size={13} />
        </button>
      </form>
    </div>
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
      title={armed ? L('Bir də bas: hamısı silinəcək', 'Press again: all of it is deleted') : L('Thread-i təmizlə', 'Clear the thread')}
      data-testid="thread-clear"
    >
      <Trash2 size={12} />
      {armed ? L('Sil?', 'Delete?') : ''}
    </button>
  )
}
