import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { ArrowUp, ChevronUp, Mic, MicOff } from 'lucide-react'
import { suggestions } from '../commands'
import { SPEECH_LANGS, useSpeech } from '../speech'
import { L } from '../i18n'

type Props = {
  placeholder: string
  /** `@` names to offer. */
  handles: readonly string[]
  /** Runs the command; the field clears when it resolves to true. */
  onSubmit: (text: string) => Promise<boolean>
  testId?: string
  /** Sees each key first; true: handled, the field does nothing more with it. */
  onKey?: (event: ReactKeyboardEvent<HTMLInputElement>) => boolean
  /** Where the suggestions open. */
  above?: boolean
  /** The text, when the parent owns it (to fill it from outside). */
  value?: string
  onValueChange?: (value: string) => void
  /** Keeps sent commands under this localStorage key: ↑/↓ and the «^» list. */
  historyKey?: string
  /** Shows the bar's orb on the left, or a custom element receiving Thread toggle controls. */
  orb?: boolean | ((opts: { toggle: () => void; open: boolean; busy: boolean }) => ReactNode)
  /** Comes right after the orb, before the field (the Main picker, T-108). */
  lead?: ReactNode
  /** Shown by the history button instead of the plain list; `pick` fills the field. */
  panel?: (pick: (text: string) => void) => ReactNode
  /** Offers a microphone: the spoken words fill the field (not sent). */
  speech?: boolean
}

const HISTORY_MAX = 50

function loadHistory(key: string | undefined): string[] {
  if (!key) return []
  try {
    const list = JSON.parse(window.localStorage.getItem(key) ?? '[]')
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string').slice(-HISTORY_MAX) : []
  } catch {
    return []
  }
}

export function CommandInput({ placeholder, handles, onSubmit, testId, onKey, above = true, value: given, onValueChange, historyKey, orb, lead, panel, speech }: Props) {
  const [own, setOwn] = useState('')
  const value = given ?? own
  const setValue = onValueChange ?? setOwn
  // The field as it is now, for after an await.
  const latest = useRef(value)
  latest.current = value
  const [cursor, setCursor] = useState(0)
  const [busy, setBusy] = useState(false)
  // The same, for a submit that runs before the next render.
  const sending = useRef(false)
  // A command sent while the one before is still on its way: it goes next
  // (S-118: it used to be dropped without a word, the text left in the field).
  const [queued, setQueued] = useState<string | null>(null)
  const queuedRef = useRef<string | null>(null)
  // Where the cursor is, for the text it was in; a value set from outside puts it at the end.
  const [caret, setCaret] = useState<{ value: string; at: number } | null>(null)
  const options = suggestions(value, handles, caret?.value === value ? caret.at : value.length)
  const picked = Math.min(cursor, Math.max(0, options.length - 1))

  // Sent commands, oldest first; `back` counts steps back from the newest (-1: not browsing).
  const [history, setHistory] = useState(() => loadHistory(historyKey))
  const [back, setBack] = useState(-1)
  const [listOpen, setListOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  // A cursor put there by code (setSelectionRange) makes no React select event:
  // the browser's own selectionchange is heard too.
  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    const seen = () => {
      if (document.activeElement === input) setCaret({ value: input.value, at: input.selectionStart ?? input.value.length })
    }
    input.addEventListener('selectionchange', seen)
    document.addEventListener('selectionchange', seen)
    return () => {
      input.removeEventListener('selectionchange', seen)
      document.removeEventListener('selectionchange', seen)
    }
  }, [])

  // Speech: the words join what was in the field when listening began.
  const spokenBase = useRef('')
  const voice = useSpeech((final, partial) => {
    const said = [final, partial].filter(Boolean).join(' ')
    setValue([spokenBase.current, said].filter(Boolean).join(' '))
    setBack(-1)
  })
  const canListen = speech && voice.engine !== null
  const listen = () => {
    if (voice.reading) return
    if (voice.listening) {
      voice.stop()
      return
    }
    spokenBase.current = latest.current.trim()
    voice.start()
    inputRef.current?.focus()
  }
  const langName = SPEECH_LANGS.find((l) => l.tag === voice.lang)?.name ?? voice.lang

  useEffect(() => {
    if (!listOpen) return
    const close = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setListOpen(false)
    }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [listOpen])

  const remember = (text: string) => {
    if (!historyKey) return
    const next = [...history.filter((h) => h !== text), text].slice(-HISTORY_MAX)
    setHistory(next)
    window.localStorage.setItem(historyKey, JSON.stringify(next))
  }

  // The picked name takes the place of the first word; the rest of the command stays.
  const complete = (option: string) => {
    const rest = value.replace(/^@\S*/, '')
    setValue(`@${option}${rest || ' '}`)
    setCursor(0)
  }

  const queue = (text: string | null) => {
    queuedRef.current = text
    setQueued(text)
  }

  const submit = async (given?: string) => {
    const text = (given ?? latest.current).trim()
    if (!text) return
    if (sending.current) {
      queue(text)
      return
    }
    sending.current = true
    setBusy(true)
    try {
      if (await onSubmit(text)) {
        remember(text)
        // Keep whatever was typed while it was being sent.
        if (latest.current.trim() === text) setValue('')
        setBack(-1)
      }
    } finally {
      sending.current = false
      setBusy(false)
      // The one waiting goes now, unless the field was changed since.
      const next = queuedRef.current
      queue(null)
      if (next && latest.current.trim() === next) void submit(next)
    }
  }

  const browse = (step: 1 | -1) => {
    const next = Math.max(-1, Math.min(history.length - 1, back + step))
    setBack(next)
    setValue(next === -1 ? '' : history[history.length - 1 - next])
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (onKey?.(event)) return
    if (options.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const step = event.key === 'ArrowDown' ? 1 : -1
        setCursor((picked + step + options.length) % options.length)
        return
      }
      if (event.key === 'Tab' || event.key === 'Enter') {
        event.preventDefault()
        complete(options[picked])
        return
      }
    }
    // ↑ in an empty field (or while already browsing) walks back through sent commands.
    if (historyKey && history.length && (value === '' || back >= 0)) {
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        browse(1)
        return
      }
      if (event.key === 'ArrowDown' && back >= 0) {
        event.preventDefault()
        browse(-1)
        return
      }
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      void submit()
    }
    if (event.key === 'Escape') {
      // Esc closes an open list first; otherwise it clears and gives the board back the keys.
      if (listOpen) {
        setListOpen(false)
        return
      }
      setValue('')
      setBack(-1)
      event.currentTarget.blur()
    }
  }

  const recent = [...history].reverse().slice(0, 8)

  return (
    <div className={`command-input${orb ? ' has-orb' : ''}`} ref={rootRef}>
      {options.length > 0 && (
        <ul className={`mentions${above ? ' is-above' : ''}`} role="listbox">
          {options.map((option, i) => (
            <li key={option} role="option" aria-selected={i === picked}>
              <button
                type="button"
                className={i === picked ? 'is-picked' : ''}
                onMouseDown={(event) => {
                  event.preventDefault()
                  complete(option)
                }}
              >
                @{option}
              </button>
            </li>
          ))}
        </ul>
      )}
      {listOpen &&
        panel?.((text) => {
          setValue(text)
          setBack(-1)
          setListOpen(false)
        })}
      {listOpen && !panel && (
        <ul className="history" data-testid="history-list" aria-label={L('Son əmrlər', 'Recent commands')}>
          {recent.length === 0 && <li className="history-empty">{L('Hələ əmr göndərilməyib', 'No commands sent yet')}</li>}
          {recent.map((text) => (
            <li key={text}>
              <button
                type="button"
                onClick={() => {
                  setValue(text)
                  setBack(-1)
                  setListOpen(false)
                }}
              >
                {text}
              </button>
            </li>
          ))}
        </ul>
      )}
      {typeof orb === 'function'
        ? orb({ toggle: () => setListOpen((was) => !was), open: listOpen, busy: busy || voice.listening || voice.reading })
        : orb && <span className={`orb${busy || voice.listening || voice.reading ? ' is-busy' : ''}`} aria-hidden="true" data-testid="orb" />}
      {lead}
      <input
        ref={inputRef}
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => {
          setValue(event.target.value)
          setCaret({ value: event.target.value, at: event.target.selectionStart ?? event.target.value.length })
          setCursor(0)
          setBack(-1)
          // Changed while waiting its turn: the person is not done with it.
          if (queuedRef.current !== null && event.target.value.trim() !== queuedRef.current) queue(null)
        }}
        onKeyDown={onKeyDown}
        onSelect={(event) => setCaret({ value: event.currentTarget.value, at: event.currentTarget.selectionStart ?? event.currentTarget.value.length })}
        data-testid={testId}
        aria-label={placeholder}
      />
      {speech && (voice.listening || voice.reading || voice.error) && (
        <div className={`speech-note${voice.error ? ' is-error' : ''}`} role="status" data-testid="speech-note">
          {voice.error ?? (
            <>
              <span className="speech-wave" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              {voice.reading
                ? L('Mətnə çevrilir…', 'Turning it into text…')
                : `${L('Dinləyirəm', 'Listening')} · ${langName}${voice.engine === 'whisper' ? ' · Whisper' : ''}`}
            </>
          )}
        </div>
      )}
      {historyKey && (
        <button
          type="button"
          className={`history-button${listOpen ? ' is-on' : ''}`}
          title={panel ? L('Thread: əmrlər və hesabatlar', 'Thread: commands and reports') : L('Son əmrlər (↑)', 'Recent commands (↑)')}
          aria-label={panel ? 'Thread' : L('Son əmrlər', 'Recent commands')}
          aria-expanded={listOpen}
          onClick={() => setListOpen(!listOpen)}
          data-testid="history-button"
        >
          <ChevronUp size={15} strokeWidth={2.2} />
          {history.length > 0 && <span className="history-dot" />}
        </button>
      )}
      {speech && (
        <button
          type="button"
          className={`mic-button${voice.listening ? ' is-listening' : ''}${voice.reading ? ' is-reading' : ''}`}
          title={
            canListen
              ? voice.reading
                ? L('Mətnə çevrilir…', 'Turning it into text…')
                : voice.listening
                  ? L('Dinləməni dayandır', 'Stop listening')
                  : L(`Səslə yaz (${langName}${voice.engine === 'whisper' ? ' · Whisper' : ''})`, `Type by voice (${langName}${voice.engine === 'whisper' ? ' · Whisper' : ''})`)
              : voice.why
          }
          aria-label={voice.listening ? L('Dinləməni dayandır', 'Stop listening') : L('Səslə yaz', 'Type by voice')}
          aria-pressed={voice.listening}
          disabled={!canListen || voice.reading}
          onClick={listen}
          data-engine={voice.engine ?? 'none'}
          data-testid="mic"
        >
          {canListen ? <Mic size={15} strokeWidth={2.1} /> : <MicOff size={15} strokeWidth={2.1} />}
        </button>
      )}
      <button
        type="button"
        className={`send${queued !== null ? ' is-queued' : ''}`}
        title={queued !== null ? L('Növbədə: əvvəlki əmr gedən kimi göndəriləcək', 'Queued: goes as soon as the one before is sent') : L('Göndər (Enter)', 'Send (Enter)')}
        aria-label={queued !== null ? L('Növbədə', 'Queued') : L('Göndər', 'Send')}
        aria-busy={busy}
        disabled={!value.trim()}
        onClick={() => void submit()}
        data-testid={testId ? `${testId}-send` : undefined}
      >
        <ArrowUp size={14} strokeWidth={2.4} />
      </button>
    </div>
  )
}
