import { useEffect, useState } from 'react'
import { Group, Pause, Play, Plus, Power, Rows3, Workflow, X } from 'lucide-react'
import { type AgentId } from '../agents'
import { CommandInput } from './CommandInput'
import { Composer, SLOTS, type ComposerMode } from './Composer'
import { Thread } from './Thread'

/** A name that is no card's, and the card it likely meant (P-44). */
export type Guess = {
  /** The name as written. */
  said: string
  /** The likely card, as written after @. */
  name: string
  /** The command written with that name. */
  fixed: string
  /** The command as it was sent. */
  text: string
  /** Written without @: it may have been plain text, so «as written» is offered. */
  bare: boolean
}

type Props = {
  /** Whose thread the history button shows. */
  project: string
  handles: readonly string[]
  lastAgent: AgentId
  selected: number
  /** A command worth trying on this board right now, or null. */
  hint: string | null
  onRun: (text: string) => Promise<boolean>
  guess: Guess | null
  /** Sends the command with the likely name. */
  onGuessSend: (fixed: string) => Promise<boolean>
  /** Sends the command as written, without guessing a name. */
  onGuessAsWritten: (text: string) => Promise<boolean>
  onGuessClose: () => void
  onNewTerminal: () => void
  /** Starts a set from the composer; a group set comes in one group. */
  onLaunch: (agents: AgentId[], mode: ComposerMode, withOrchestrator: boolean) => void
  /** Groups the selected cards. */
  onGroup: () => void
  onOrchestrator: () => void
  onStopAll: () => void
  onContinueAll: () => void
  /** Ends every process in the workspace; the bar asks first. */
  onKillAll: () => void
}

/** How long «Hamısını bitir» waits for the click that confirms it. */
const KILL_ARMED_MS = 4000

function stored(key: string): boolean {
  return window.localStorage.getItem(key) === '1'
}

export function CommandBar(props: Props) {
  const [text, setText] = useState('')
  const [hintOff, setHintOff] = useState(() => stored('orch.hintOff'))
  const [pillsHidden, setPillsHidden] = useState(() => stored('orch.pillsHidden'))
  const [composer, setComposer] = useState<ComposerMode | null>(null)
  // The first click on «Hamısını bitir» only arms it, for a few seconds.
  const [killArmed, setKillArmed] = useState(false)
  useEffect(() => {
    if (!killArmed) return
    const timer = window.setTimeout(() => setKillArmed(false), KILL_ARMED_MS)
    return () => window.clearTimeout(timer)
  }, [killArmed])
  // Typing on closes «Bunu nəzərdə tuturdun?»: the question was about the text as sent.
  const { guess, onGuessClose } = props
  useEffect(() => {
    if (guess && text.trim() !== guess.text) onGuessClose()
  }, [guess, onGuessClose, text])
  const focusBar = () => document.querySelector<HTMLInputElement>('input[data-testid="command-bar"]')?.focus()
  useEffect(() => window.localStorage.setItem('orch.hintOff', hintOff ? '1' : '0'), [hintOff])
  useEffect(() => window.localStorage.setItem('orch.pillsHidden', pillsHidden ? '1' : '0'), [pillsHidden])

  // Ctrl+K (⌘K) puts the cursor in the bar, unless a terminal has the keys:
  // there Ctrl+K belongs to the program (a shell deletes to the end of the line).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      if ((event.target as HTMLElement | null)?.closest?.('.xterm')) return
      const input = document.querySelector<HTMLInputElement>('input[data-testid="command-bar"]')
      if (!input) return
      event.preventDefault()
      input.focus()
      input.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Each pill has its own pair of colours for its border (styles.css `.pill`).
  const tint = (a: string, b: string) => ({ '--g1': a, '--g2': b }) as React.CSSProperties

  return (
    <div className={`commandbar${pillsHidden ? ' is-folded' : ''}`}>
      {composer && (
        <Composer
          key={composer}
          mode={composer}
          lastAgent={props.lastAgent}
          onLaunch={(agents, withHub) => props.onLaunch(agents, composer, withHub)}
          onClose={() => setComposer(null)}
        />
      )}
      {props.hint && !hintOff && !text && (
        <div className="hint-chip" data-testid="hint">
          <button type="button" className="hint-try" onClick={() => setText(props.hint ?? '')} title="Girişə yaz">
            Sına: <q>{props.hint}</q>
          </button>
          <button type="button" className="hint-close" onClick={() => setHintOff(true)} title="Təklifləri gizlət" aria-label="Təklifləri gizlət" data-testid="hint-close">
            <X size={12} />
          </button>
        </div>
      )}
      {!pillsHidden && (
        <div className="pills" data-testid="pills">
          <button type="button" className="pill" style={tint('#4cc38a', '#46a7ff')} onClick={props.onNewTerminal} title="Boş yerə yeni shell">
            <Plus size={12} /> Yeni terminal
          </button>
          <button
            type="button"
            className={`pill${composer === 'spawn' ? ' is-open' : ''}`}
            style={tint('#ff7a45', '#ffcf5c')}
            onClick={() => setComposer(composer === 'spawn' ? null : 'spawn')}
            title={`${SLOTS.spawn} slot: hər birinə agent seç, bir kliklə işə sal`}
            aria-expanded={composer === 'spawn'}
            data-composer-toggle
            data-testid="pill-spawn"
          >
            <Rows3 size={12} /> Spawn 4
          </button>
          <button
            type="button"
            className={`pill${composer === 'group' ? ' is-open' : ''}`}
            style={tint('#a78bfa', '#46a7ff')}
            onClick={() => {
              if (props.selected) props.onGroup()
              else setComposer(composer === 'group' ? null : 'group')
            }}
            title={props.selected ? `Seçilmiş ${props.selected} kartı qrupla` : `Yeni qrup: ${SLOTS.group} slot (və ya əvvəlcə kartları seç)`}
            aria-expanded={composer === 'group'}
            data-composer-toggle
            data-testid="pill-group"
          >
            <Group size={12} /> Qrup{props.selected > 1 ? ` (${props.selected})` : ''}
          </button>
          <button type="button" className="pill" style={tint('#ff7a45', '#f06aa8')} onClick={props.onOrchestrator} title="Əmrləri bağlı agentlərə paylayan kart">
            <Workflow size={12} /> Orkestrator
          </button>
          <button
            type="button"
            className="pill"
            style={tint('#efb45c', '#f06a6a')}
            onClick={props.onStopAll}
            title="Bu workspace-dəki prosesləri dayandır (STOP)"
          >
            <Pause size={12} /> Hamısını dayandır
          </button>
          <button
            type="button"
            className="pill"
            style={tint('#4cc38a', '#c4e86b')}
            onClick={props.onContinueAll}
            title="Dayandırılmış prosesləri davam etdir (CONT)"
          >
            <Play size={12} /> Davam et
          </button>
          <button
            type="button"
            className={`pill pill-danger${killArmed ? ' is-armed' : ''}`}
            style={tint('#f06a6a', '#b44cf0')}
            onClick={() => {
              if (!killArmed) {
                setKillArmed(true)
                return
              }
              setKillArmed(false)
              props.onKillAll()
            }}
            onBlur={() => setKillArmed(false)}
            title={killArmed ? 'Bir də bas: bu workspace-dəki bütün proseslər bitəcək' : 'Bu workspace-dəki bütün prosesləri bitir (iki klik)'}
            data-testid="kill-all"
          >
            <Power size={12} /> {killArmed ? 'Təsdiq et: hamısını bitir' : 'Hamısını bitir'}
          </button>
        </div>
      )}
      {guess && (
        <div className="guess-row" role="status" data-testid="guess">
          <span className="guess-text">
            «{guess.said}» adlı kart yoxdur. Bunu nəzərdə tuturdun: <strong>@{guess.name}</strong>?
          </span>
          <button
            type="button"
            className="guess-yes"
            onClick={async () => {
              if (await props.onGuessSend(guess.fixed)) setText('')
            }}
            data-testid="guess-send"
          >
            Bəli, göndər
          </button>
          <button
            type="button"
            onClick={() => {
              setText(guess.fixed)
              onGuessClose()
              focusBar()
            }}
            title={guess.fixed}
            data-testid="guess-fix"
          >
            Düzəlt
          </button>
          {guess.bare && (
            <button
              type="button"
              onClick={async () => {
                if (await props.onGuessAsWritten(guess.text)) setText('')
              }}
              title="Ad kimi oxuma, mətni olduğu kimi göndər"
              data-testid="guess-plain"
            >
              Olduğu kimi göndər
            </button>
          )}
          <button type="button" className="guess-close" onClick={onGuessClose} aria-label="Bağla" title="Bağla">
            <X size={12} />
          </button>
        </div>
      )}
      <CommandInput
        placeholder="Tapşırıq yaz, Main bölüşdürür · @ad birinə · spawn 2 codex"
        handles={props.handles}
        onSubmit={props.onRun}
        testId="command-bar"
        value={text}
        onValueChange={setText}
        historyKey="orch.history"
        orb
        speech
        panel={(pick) => <Thread project={props.project} onPick={pick} />}
      />
      <button
        type="button"
        className="bar-handle"
        onClick={() => setPillsHidden(!pillsHidden)}
        title={pillsHidden ? 'Düymələri göstər' : 'Düymələri gizlət'}
        aria-label={pillsHidden ? 'Düymələri göstər' : 'Düymələri gizlət'}
        aria-expanded={!pillsHidden}
        data-testid="bar-handle"
      />
    </div>
  )
}
