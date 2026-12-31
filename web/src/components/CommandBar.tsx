import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Check, ChevronDown, Group, Pause, Play, Plus, Power, Rows3, Workflow, X } from 'lucide-react'
import { agentOf, useCatalog, type AgentId } from '../agents'
import { L } from '../i18n'
import { sharedStart } from '../commands'
import { CONNECTABLE, useMainAgent } from '../mainAgent'
import { CommandInput } from './CommandInput'
import { Composer, SLOTS, type ComposerMode } from './Composer'
import { Kitty } from './Kitty'
import { Thread } from './Thread'
import { useMascot } from '../thread'

/** How the pill row may look, widest first (S-110). */
const PILL_FITS = ['full', 'tight', 'icons'] as const

/** A name that is no card's, and the card it likely meant (P-44). */
export type Guess = {
  /** The name as written. */
  said: string
  /** The likely cards, equally near (S-59): each as written after @, and the command written with it. */
  choices: { name: string; fixed: string }[]
  /** The command as it was sent. */
  text: string
  /** Written without @: it may have been plain text, so «as written» is offered. */
  bare: boolean
}

/**
 * What «Düzəlt» writes (S-125): the one likely name, or with several only what
 * they share, so the person picks the card; `caret` is where the cursor goes then.
 */
function fixOf(guess: Guess): { text: string; caret: number | null } {
  const [first] = guess.choices
  if (guess.choices.length === 1) return { text: first.fixed, caret: null }
  const body = first.fixed.slice(first.name.length + 2)
  const start = sharedStart(guess.choices.map((c) => c.name))
  return { text: `@${start} ${body}`, caret: start.length + 1 }
}

type Props = {
  /** Whose thread the history button shows. */
  project: string
  /** A suggestion picked in the Thread: its text, and the card that made it. */
  onSuggestion: (text: string, card?: string) => Promise<unknown>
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
  /** The CLI of this workspace's Main, when it has one (T-108). */
  mainRunning: AgentId | null
  /** A CLI picked for the next Main. */
  onMainPick: (id: AgentId) => void
}

/**
 * Picks the CLI «Main» runs (T-108): a chip with its mark left of the field,
 * the catalog's agents above it. One that is not installed cannot be picked.
 */
function MainPicker({ running, onPick }: { running: AgentId | null; onPick: (id: AgentId) => void }) {
  const picked = useMainAgent()
  const catalog = useCatalog()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const entry = agentOf(picked)
  const agents = catalog.filter((agent) => agent.id !== 'shell').sort((a, b) => Number(b.found) - Number(a.found))

  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', away)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('pointerdown', away)
      window.removeEventListener('keydown', escape)
    }
  }, [open])

  return (
    <div className="main-pick" ref={rootRef}>
      <button
        type="button"
        className={`main-pick-button${open ? ' is-on' : ''}`}
        title={L(`Main agent: ${entry.label}. Dəyişmək üçün bas`, `Main agent: ${entry.label}. Click to change`)}
        aria-label={L(`Main agent: ${entry.label}`, `Main agent: ${entry.label}`)}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        data-agent={picked}
        data-testid="main-pick"
      >
        <span className="agent-badge" style={{ '--tint': entry.tint } as React.CSSProperties}>
          <entry.icon size={12} strokeWidth={2.2} />
        </span>
        <span className="main-pick-label">Main</span>
        <ChevronDown size={12} strokeWidth={2.2} className="main-pick-chevron" />
      </button>
      {open && (
        <div className="main-menu" role="menu" aria-label={L('Main agent', 'Main agent')} data-testid="main-menu">
          <div className="main-menu-head">
            <strong>Main agent</strong>
            <span>{L('Tapşırığı hissələrə bölüb alt-agentlərə paylayır', 'Splits a task and hands the parts to sub-agents')}</span>
          </div>
          {agents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              role="menuitemradio"
              aria-checked={agent.id === picked}
              className={`main-menu-item${agent.id === picked ? ' is-on' : ''}`}
              disabled={!agent.found}
              title={agent.found ? (agent.command ?? agent.label) : L(`«${agent.command ?? agent.id}» server-in PATH-ında tapılmadı`, `«${agent.command ?? agent.id}» is not on the server's PATH`)}
              onClick={() => {
                setOpen(false)
                if (agent.id !== picked) onPick(agent.id)
              }}
              data-testid={`main-pick-${agent.id}`}
            >
              <span className="agent-badge" style={{ '--tint': agent.tint } as React.CSSProperties}>
                <agent.icon size={13} strokeWidth={2.1} />
              </span>
              <span className="main-menu-text">
                <span className="main-menu-label">
                  {agent.label}
                  {running === agent.id && <span className="spawn-tag">{L('işləyir', 'running')}</span>}
                  {!agent.found && <span className="spawn-tag is-missing">{L('quraşdırılmayıb', 'not installed')}</span>}
                </span>
                {agent.found && !CONNECTABLE.includes(agent.id) && (
                  <span className="main-menu-note">{L('Lövhə alətlərini ona özün qoşmalısan', 'Connect the board tools to it yourself')}</span>
                )}
              </span>
              {agent.id === picked && <Check size={14} strokeWidth={2.4} className="main-menu-check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** How long «Hamısını bitir» waits for the click that confirms it. */
const KILL_ARMED_MS = 4000

function stored(key: string): boolean {
  return window.localStorage.getItem(key) === '1'
}

export function CommandBar(props: Props) {
  const mascot = useMascot()
  const [text, setText] = useState('')
  /**
   * Empties the field once a send has gone, unless something new was typed
   * meanwhile (S-78): a command written while the last was being sent stays.
   */
  const clearIfStill = (sent: string) => setText((now) => (now.trim() === sent.trim() ? '' : now))
  const [hintOff, setHintOff] = useState(() => stored('orch.hintOff'))
  const [pillsHidden, setPillsHidden] = useState(() => stored('orch.pillsHidden'))
  const [composer, setComposer] = useState<ComposerMode | null>(null)
  // The first click on «Hamısını bitir» only arms it, for a few seconds.
  const [killArmed, setKillArmed] = useState(false)
  const pillsRef = useRef<HTMLDivElement>(null)
  // The pills stay on one line (S-110): as they are, then tighter, then as
  // icons named in aria-label and title. Measured, as the words' widths differ by language.
  useLayoutEffect(() => {
    const row = pillsRef.current
    if (!row) return
    const fit = () => {
      for (const mode of PILL_FITS) {
        row.dataset.fit = mode
        const tops = new Set(Array.from(row.children, (pill) => (pill as HTMLElement).offsetTop))
        if (tops.size <= 1) return
      }
    }
    fit()
    // The page's size, not window resize events: an emulated viewport sends none.
    const watch = new ResizeObserver(fit)
    watch.observe(document.documentElement)
    return () => watch.disconnect()
  }, [pillsHidden, killArmed, props.selected])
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
  const sendGuess = async (fixed: string) => {
    if (!guess) return
    const asked = guess.text
    if (await props.onGuessSend(fixed)) clearIfStill(asked)
  }
  const fixGuess = () => {
    if (!guess) return
    const { text: fixed, caret } = fixOf(guess)
    setText(fixed)
    onGuessClose()
    focusBar()
    // Several names: the cursor stays after what they share, where the list of them opens.
    if (caret !== null)
      requestAnimationFrame(() => document.querySelector<HTMLInputElement>('input[data-testid="command-bar"]')?.setSelectionRange(caret, caret))
  }
  // While the question shows (S-59): Tab writes the guess in, Ctrl+Enter sends
  // to it; with several equally likely cards Ctrl+Enter picks none.
  const guessKey = (event: ReactKeyboardEvent<HTMLInputElement>): boolean => {
    if (!guess) return false
    if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault()
      fixGuess()
      return true
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      if (guess.choices.length === 1) void sendGuess(guess.choices[0].fixed)
      return true
    }
    return false
  }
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
          <button type="button" className="hint-try" onClick={() => setText(props.hint ?? '')} title={L('Girişə yaz', 'Put it in the field')}>
            {L('Sına', 'Try')}: <q>{props.hint}</q>
          </button>
          <button type="button" className="hint-close" onClick={() => setHintOff(true)} title={L('Təklifləri gizlət', 'Hide suggestions')} aria-label={L('Təklifləri gizlət', 'Hide suggestions')} data-testid="hint-close">
            <X size={12} />
          </button>
        </div>
      )}
      {!pillsHidden && (
        <div className="pills" ref={pillsRef} data-testid="pills">
          <button
            type="button"
            className="pill"
            style={tint('#4cc38a', '#46a7ff')}
            onClick={props.onNewTerminal}
            title={L('Boş yerə yeni shell', 'A new shell in an empty spot')}
            aria-label={L('Yeni terminal', 'New terminal')}
          >
            <Plus size={12} /> <span className="pill-label">{L('Yeni terminal', 'New terminal')}</span>
          </button>
          <button
            type="button"
            className={`pill${composer === 'spawn' ? ' is-open' : ''}`}
            style={tint('#ff7a45', '#ffcf5c')}
            onClick={() => setComposer(composer === 'spawn' ? null : 'spawn')}
            title={L(`${SLOTS.spawn} slot: hər birinə agent seç, bir kliklə işə sal`, `${SLOTS.spawn} slots: pick an agent for each, start them in one click`)}
            aria-expanded={composer === 'spawn'}
            data-composer-toggle
            data-testid="pill-spawn"
            aria-label="Spawn 4"
          >
            <Rows3 size={12} /> <span className="pill-label">Spawn 4</span>
          </button>
          <button
            type="button"
            className={`pill${composer === 'group' ? ' is-open' : ''}`}
            style={tint('#a78bfa', '#46a7ff')}
            onClick={() => {
              if (props.selected) props.onGroup()
              else setComposer(composer === 'group' ? null : 'group')
            }}
            title={
              props.selected
                ? L(`Seçilmiş ${props.selected} kartı qrupla`, `Group the ${props.selected} picked cards`)
                : L(`Yeni qrup: ${SLOTS.group} slot (və ya əvvəlcə kartları seç)`, `New group: ${SLOTS.group} slots (or pick cards first)`)
            }
            aria-expanded={composer === 'group'}
            data-composer-toggle
            data-testid="pill-group"
            aria-label={`${L('Qrup', 'Group')}${props.selected > 1 ? ` (${props.selected})` : ''}`}
          >
            <Group size={12} />{' '}
            <span className="pill-label">
              {L('Qrup', 'Group')}
              {props.selected > 1 ? ` (${props.selected})` : ''}
            </span>
          </button>
          <button
            type="button"
            className="pill"
            style={tint('#ff7a45', '#f06aa8')}
            onClick={props.onOrchestrator}
            title={L('Əmrləri bağlı agentlərə paylayan kart', 'A card that hands commands to the agents wired to it')}
            aria-label={L('Orkestrator', 'Orchestrator')}
          >
            <Workflow size={12} /> <span className="pill-label">{L('Orkestrator', 'Orchestrator')}</span>
          </button>
          <button
            type="button"
            className="pill"
            style={tint('#efb45c', '#f06a6a')}
            onClick={props.onStopAll}
            title={L('Bu workspace-dəki prosesləri dayandır (STOP)', 'Pause the processes in this workspace (STOP)')}
            aria-label={L('Hamısını dayandır', 'Pause all')}
          >
            <Pause size={12} /> <span className="pill-label">{L('Hamısını dayandır', 'Pause all')}</span>
          </button>
          <button
            type="button"
            className="pill"
            style={tint('#4cc38a', '#c4e86b')}
            onClick={props.onContinueAll}
            title={L('Dayandırılmış prosesləri davam etdir (CONT)', 'Resume the paused processes (CONT)')}
            aria-label={L('Davam et', 'Resume')}
          >
            <Play size={12} /> <span className="pill-label">{L('Davam et', 'Resume')}</span>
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
            title={
              killArmed
                ? L('Bir də bas: bu workspace-dəki bütün proseslər bitəcək', 'Press again: every process in this workspace ends')
                : L('Bu workspace-dəki bütün prosesləri bitir (iki klik)', 'End every process in this workspace (two clicks)')
            }
            data-testid="kill-all"
            aria-label={killArmed ? L('Təsdiq et: hamısını bitir', 'Confirm: end all') : L('Hamısını bitir', 'End all')}
          >
            <Power size={12} /> <span className="pill-label">{killArmed ? L('Təsdiq et: hamısını bitir', 'Confirm: end all') : L('Hamısını bitir', 'End all')}</span>
          </button>
        </div>
      )}
      {guess && (
        <div className="guess-row" role="status" data-testid="guess">
          <span className="guess-text">
            {L(`«${guess.said}» adlı kart yoxdur. Bunu nəzərdə tuturdun:`, `No card is called «${guess.said}». Did you mean`)}{' '}
            {guess.choices.map((choice, i) => (
              <Fragment key={choice.name}>
                {i > 0 && (i === guess.choices.length - 1 ? L(' və ya ', ' or ') : ', ')}
                <strong>@{choice.name}</strong>
              </Fragment>
            ))}
            ?
          </span>
          {guess.choices.length === 1 ? (
            <button type="button" className="guess-yes" onClick={() => void sendGuess(guess.choices[0].fixed)} title={L('Göndər (Ctrl+Enter)', 'Send (Ctrl+Enter)')} data-testid="guess-send">
              {L('Bəli, göndər', 'Yes, send')}
            </button>
          ) : (
            // Equally likely: one button each, none picked for the person.
            guess.choices.map((choice) => (
              <button key={choice.name} type="button" className="guess-yes" onClick={() => void sendGuess(choice.fixed)} title={choice.fixed} data-testid="guess-pick">
                @{choice.name}
              </button>
            ))
          )}
          <button type="button" onClick={fixGuess} title={`${fixOf(guess).text} (Tab)`} data-testid="guess-fix">
            {L('Düzəlt', 'Edit')}
          </button>
          {guess.bare && (
            <button
              type="button"
              onClick={async () => {
                const asked = guess.text
                if (await props.onGuessAsWritten(asked)) clearIfStill(asked)
              }}
              title={L('Ad kimi oxuma, mətni olduğu kimi göndər', 'Not a name: send the text as written')}
              data-testid="guess-plain"
            >
              {L('Olduğu kimi göndər', 'Send as written')}
            </button>
          )}
          <button type="button" className="guess-close" onClick={onGuessClose} aria-label={L('Bağla', 'Close')} title={L('Bağla', 'Close')}>
            <X size={12} />
          </button>
        </div>
      )}
      <CommandInput
        placeholder={L('Tapşırıq yaz, Main bölüşdürür · @ad birinə · spawn 2 codex', 'Write a task, Main splits it · @name for one · spawn 2 codex')}
        handles={props.handles}
        onSubmit={props.onRun}
        testId="command-bar"
        onKey={guessKey}
        value={text}
        onValueChange={setText}
        historyKey="orch.history"
        orb={mascot ? ({ toggle, open }) => <Kitty onClick={toggle} open={open} /> : true}
        lead={<MainPicker running={props.mainRunning} onPick={props.onMainPick} />}
        speech
        panel={(pick) => <Thread project={props.project} onPick={pick} onSuggestion={props.onSuggestion} />}
      />
      <button
        type="button"
        className="bar-handle"
        onClick={() => setPillsHidden(!pillsHidden)}
        title={pillsHidden ? L('Düymələri göstər', 'Show the buttons') : L('Düymələri gizlət', 'Hide the buttons')}
        aria-label={pillsHidden ? L('Düymələri göstər', 'Show the buttons') : L('Düymələri gizlət', 'Hide the buttons')}
        aria-expanded={!pillsHidden}
        data-testid="bar-handle"
      />
    </div>
  )
}
