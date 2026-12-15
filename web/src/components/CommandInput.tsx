import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { ArrowUp, ChevronUp, Mic, MicOff } from 'lucide-react'
import { suggestions } from '../commands'
import { SPEECH_LANGS, speechSupported, useSpeech } from '../speech'

type Props = {
  placeholder: string
  /** `@` names to offer. */
  handles: readonly string[]
  /** Runs the command; the field clears when it resolves to true. */
  onSubmit: (text: string) => Promise<boolean>
  testId?: string
  /** Where the suggestions open. */
  above?: boolean
  /** The text, when the parent owns it (to fill it from outside). */
  value?: string
  onValueChange?: (value: string) => void
  /** Keeps sent commands under this localStorage key: ↑/↓ and the «^» list. */
  historyKey?: string
  /** Shows the bar's orb on the left. */
  orb?: boolean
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

export function CommandInput({ placeholder, handles, onSubmit, testId, above = true, value: given, onValueChange, historyKey, orb, panel, speech }: Props) {
  const [own, setOwn] = useState('')
  const value = given ?? own
  const setValue = onValueChange ?? setOwn
  // The field as it is now, for after an await.
  const latest = useRef(value)
  latest.current = value
  const [cursor, setCursor] = useState(0)
  const [busy, setBusy] = useState(false)
  const options = suggestions(value, handles)
  const picked = Math.min(cursor, Math.max(0, options.length - 1))

  // Sent commands, oldest first; `back` counts steps back from the newest (-1: not browsing).
  const [history, setHistory] = useState(() => loadHistory(historyKey))
  const [back, setBack] = useState(-1)
  const [listOpen, setListOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // Speech: the words join what was in the field when listening began.
  const spokenBase = useRef('')
  const voice = useSpeech((final, partial) => {
    const said = [final, partial].filter(Boolean).join(' ')
    setValue([spokenBase.current, said].filter(Boolean).join(' '))
    setBack(-1)
  })
  const canListen = speech && speechSupported()
  const listen = () => {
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

  const complete = (option: string) => {
    setValue(`@${option} `)
    setCursor(0)
  }

  const submit = async () => {
    const text = value.trim()
    if (!text || busy) return
    setBusy(true)
    try {
      if (await onSubmit(text)) {
        remember(text)
        // Keep whatever was typed while it was being sent.
        if (latest.current.trim() === text) setValue('')
        setBack(-1)
      }
    } finally {
      setBusy(false)
    }
  }

  const browse = (step: 1 | -1) => {
    const next = Math.max(-1, Math.min(history.length - 1, back + step))
    setBack(next)
    setValue(next === -1 ? '' : history[history.length - 1 - next])
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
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
        <ul className="history" data-testid="history-list" aria-label="Son əmrlər">
          {recent.length === 0 && <li className="history-empty">Hələ əmr göndərilməyib</li>}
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
      {orb && <span className={`orb${busy || voice.listening ? ' is-busy' : ''}`} aria-hidden="true" data-testid="orb" />}
      <input
        ref={inputRef}
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => {
          setValue(event.target.value)
          setCursor(0)
          setBack(-1)
        }}
        onKeyDown={onKeyDown}
        data-testid={testId}
        aria-label={placeholder}
      />
      {speech && (voice.listening || voice.error) && (
        <div className={`speech-note${voice.error ? ' is-error' : ''}`} role="status" data-testid="speech-note">
          {voice.error ?? (
            <>
              <span className="speech-wave" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              Dinləyirəm · {langName}
            </>
          )}
        </div>
      )}
      {historyKey && (
        <button
          type="button"
          className={`history-button${listOpen ? ' is-on' : ''}`}
          title={panel ? 'Thread: əmrlər və hesabatlar' : 'Son əmrlər (↑)'}
          aria-label={panel ? 'Thread' : 'Son əmrlər'}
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
          className={`mic-button${voice.listening ? ' is-listening' : ''}`}
          title={canListen ? (voice.listening ? 'Dinləməni dayandır' : `Səslə yaz (${langName})`) : 'Bu brauzer səsli yazmanı bilmir: Chrome və ya Edge-də aç'}
          aria-label={voice.listening ? 'Dinləməni dayandır' : 'Səslə yaz'}
          aria-pressed={voice.listening}
          disabled={!canListen}
          onClick={listen}
          data-testid="mic"
        >
          {canListen ? <Mic size={15} strokeWidth={2.1} /> : <MicOff size={15} strokeWidth={2.1} />}
        </button>
      )}
      <button
        type="button"
        className="send"
        title="Göndər (Enter)"
        aria-label="Göndər"
        disabled={!value.trim() || busy}
        onClick={() => void submit()}
      >
        <ArrowUp size={14} strokeWidth={2.4} />
      </button>
    </div>
  )
}
