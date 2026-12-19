import { useCallback, useEffect, useRef, useState } from 'react'
import { Circle, Diamond, Eraser, Globe, ImagePlus, LayoutGrid, ListTodo, MousePointer2, MoveUpRight, PenLine, Plus, Shapes, Square, StickyNote, Type, Workflow, X, type LucideIcon } from 'lucide-react'
import { AGENTS, useCatalog, type Agent, type AgentId } from '../agents'
import { L } from '../i18n'
import type { AgentIcon } from '../logos'
import { Launcher } from './Launcher'

/** Notes the panel can place: free text, a sticky note, a checklist, or a shape. */
export type NoteKind = 'text' | 'sticky' | 'checklist' | 'rect' | 'ellipse' | 'diamond'
/** What can be placed on the board from the panel; an arrow is drawn from one node to another. */
export type Placeable = AgentId | 'orchestrator' | NoteKind | 'arrow' | DrawTool | 'web'
/** Tools that draw on the board or rub it out instead of placing something. */
export type DrawTool = 'pen' | 'eraser'
export const isDrawTool = (what: Placeable | null): what is DrawTool => what === 'pen' || what === 'eraser'
/** Tools without a «+»: they need the board, not a free spot. */
const NO_QUICK: readonly string[] = ['arrow', 'pen', 'eraser']
const NOTE_KINDS: readonly string[] = ['text', 'sticky', 'checklist', 'rect', 'ellipse', 'diamond']
export const isNoteKind = (what: Placeable): what is NoteKind => NOTE_KINDS.includes(what)

// `tint` only ever reaches CSS (`--tint`), so it may be a variable that follows the theme.
type Entry = { id: Placeable; label: string; blurb: string; icon: AgentIcon | LucideIcon; tint: string }

/** A catalog agent as a row: its command shows, and one not on PATH cannot be picked. */
const agentEntry = (agent: Agent): Entry & { missing: boolean; command?: string; custom?: boolean } => ({
  ...agent,
  missing: !agent.found,
})

const ORCHESTRATOR: Entry = {
  id: 'orchestrator',
  label: L('Orkestrator', 'Orchestrator'),
  blurb: L('Əmri bağlı agentlərə paylayır', 'Hands a command to the agents wired to it'),
  icon: Workflow,
  tint: '#ff7a45',
}

const NOTES: Entry[] = [
  { id: 'text', label: L('Mətn', 'Text'), blurb: L('Böyük əlyazma başlıq, bölmənin adı', 'A big handwritten heading, a section name'), icon: Type, tint: 'var(--tool-tint)' },
  { id: 'sticky', label: L('Qeyd', 'Note'), blurb: L('Rəngli yapışqan qeyd', 'A coloured sticky note'), icon: StickyNote, tint: '#efb45c' },
  { id: 'checklist', label: 'Checklist', blurb: L('İşarələnən siyahı, irəliləyişi ilə', 'A list to tick off, with its progress'), icon: ListTodo, tint: '#4cc38a' },
]

const SHAPES: Entry[] = [
  { id: 'rect', label: L('Düzbucaqlı', 'Rectangle'), blurb: L('Çərçivə, ortasında yazı', 'A frame with text in it'), icon: Square, tint: '#4fb3d9' },
  { id: 'ellipse', label: L('Ellips', 'Ellipse'), blurb: L('Dairəvi çərçivə', 'A round frame'), icon: Circle, tint: '#4fb3d9' },
  { id: 'diamond', label: L('Romb', 'Diamond'), blurb: L('Qərar nöqtəsi', 'A decision point'), icon: Diamond, tint: '#4fb3d9' },
  { id: 'arrow', label: L('Ox', 'Arrow'), blurb: L('İki node-u birləşdirir: birinə, sonra o birinə klik', 'Joins two nodes: click one, then the other'), icon: MoveUpRight, tint: 'var(--tool-tint)' },
]

const WEB: Entry = { id: 'web', label: L('Veb', 'Web'), blurb: L('localhost ön baxışı və ya istənilən səhifə, tablarla', 'A localhost preview or any page, with tabs'), icon: Globe, tint: '#4fb3d9' }

const DRAW: Entry[] = [
  { id: 'pen', label: L('Qələm', 'Pen'), blurb: L('Lövhəyə sərbəst çək', 'Draw freely on the board'), icon: PenLine, tint: 'var(--tool-tint)' },
  { id: 'eraser', label: L('Pozan', 'Eraser'), blurb: L('Çəkilmiş xətləri sil', 'Erase drawn lines'), icon: Eraser, tint: 'var(--tool-tint)' },
]

const ENTRIES: Entry[] = [...AGENTS, ORCHESTRATOR, ...NOTES, ...SHAPES, ...DRAW, WEB]

/** Width the rail takes from the board's left edge, for fitting the view. */
export const RAIL_SPACE = 72

type Props = {
  placing: Placeable | null
  /** The full list beside the rail. */
  open: boolean
  onOpen: (open: boolean) => void
  /** Pick, then click the board to place it. */
  onPick: (what: Placeable) => void
  /** Place it in the next free spot right away. */
  onQuick: (what: Placeable) => void
  /** Pictures picked from the computer. */
  onImages: (files: File[]) => void
  /** Back to picking and moving: no tool (V). */
  onSelect?: () => void
  /** The agent T places (T-081). */
  lastAgent?: AgentId
  /** Server mode: the computers new cards can open on (D-020), and the chosen one ('' = the latest of one's own). */
  computers?: Computer[]
  computer?: string
  onComputer?: (id: string) => void
  /** The launcher over an agent's logo (T-164): opens cards with all their choices. */
  onLaunch?: (launch: Launch, how: 'now' | 'place') => void
  /** Folders the launcher offers. */
  folders?: string[]
  /** The workspace's repos a card can open in (T-190); none when it has only its project. */
  repos?: LaunchRepo[]
  serverMode?: boolean
  /** Whether new agents start in yolo by default. */
  yolo?: boolean
}

/** What the launcher opens (T-164): `count` cards of `agent`; '' and false mean the defaults. */
/** `repo`: one of the workspace's other repos to open in (T-190); empty: its project. */
export type Launch = { agent: AgentId; count: number; runner: string; cwd: string; name: string; yolo: boolean; worktree: boolean; repo?: string }

/** A repo the launcher offers (T-190): `name` empty for the workspace's project; `ready` once one's folder for it is set. */
export type LaunchRepo = { name: string; label: string; ready: boolean }

/** How long the pointer rests on a logo before the launcher opens, and how long it stays after it leaves. */
const HOVER_OPEN_MS = 380
const HOVER_CLOSE_MS = 320

/** A computer a card can open on (D-020): one of the person's runners, or a helper lent to them. */
export type Computer = { id: string; host: string; owner: string; ownerDisplay: string; mine: boolean; agents: string[] }

/** «laptop» for one's own, «gpu · Kamil» for a helper. */
export const computerLabel = (c: Computer) => (c.mine ? c.host : `${c.host} · ${c.ownerDisplay}`)

/**
 * A narrow rail of tools on the left, so it never hides the board; the full
 * list with descriptions opens beside it and closes once something is chosen.
 */
/** Single keys of the board's tools (T-081): shown in their tooltips. */
export const TOOL_KEYS = { select: 'V', agent: 'T', pen: 'P', eraser: 'E', mission: 'X' } as const

export function SpawnPanel({
  placing,
  open,
  onOpen,
  onPick,
  onQuick,
  onImages,
  onSelect,
  lastAgent,
  computers = [],
  computer = '',
  onComputer,
  onLaunch,
  folders = [],
  repos = [],
  serverMode = false,
  yolo = false,
}: Props) {
  const keyOf = (id: Placeable) => (id === 'pen' ? TOOL_KEYS.pen : id === 'eraser' ? TOOL_KEYS.eraser : id === lastAgent ? TOOL_KEYS.agent : null)
  const withKey = (title: string, id: Placeable) => {
    const key = keyOf(id)
    return key ? `${title} · ${key}` : title
  }
  const listRef = useRef<HTMLElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const [shapes, setShapes] = useState(false)
  const catalog = useCatalog()
  const core = AGENTS.map((a) => catalog.find((c) => c.id === a.id) ?? a)
  const others = catalog.filter((a) => !AGENTS.some((core) => core.id === a.id))
  const shapePicked = SHAPES.find((entry) => entry.id === placing)

  // The launcher (T-164): resting on an agent's logo, or a right click, opens it beside the logo.
  const [launcher, setLauncher] = useState<{ agent: AgentId; top: number; left: number } | null>(null)
  const openTimer = useRef<number | undefined>(undefined)
  const closeTimer = useRef<number | undefined>(undefined)
  const pinned = useRef(false)
  const clearTimers = () => {
    window.clearTimeout(openTimer.current)
    window.clearTimeout(closeTimer.current)
  }
  const closeLauncher = useCallback(() => {
    window.clearTimeout(openTimer.current)
    window.clearTimeout(closeTimer.current)
    pinned.current = false
    setLauncher(null)
  }, [])
  useEffect(() => () => clearTimers(), [])
  const showLauncher = (agent: AgentId, target: HTMLElement) => {
    const rect = target.getBoundingClientRect()
    clearTimers()
    setLauncher({ agent, top: rect.top, left: rect.right + 10 })
  }
  const hoverLogo = (agent: AgentId, target: HTMLElement) => {
    if (!onLaunch) return
    window.clearTimeout(closeTimer.current)
    window.clearTimeout(openTimer.current)
    // Open already: another logo just switches its agent.
    if (launcher) return showLauncher(agent, target)
    openTimer.current = window.setTimeout(() => showLauncher(agent, target), HOVER_OPEN_MS)
  }
  const leaveLogo = () => {
    window.clearTimeout(openTimer.current)
    if (pinned.current) return
    closeTimer.current = window.setTimeout(() => setLauncher(null), HOVER_CLOSE_MS)
  }
  const isAgentEntry = (id: Placeable): id is AgentId => AGENTS.some((a) => a.id === id)

  useEffect(() => {
    if (!shapes) return
    const onDown = (event: MouseEvent) => {
      if (!(event.target as Element).closest('.rail-flyout, [data-testid="rail-shapes"]')) setShapes(false)
    }
    window.addEventListener('mousedown', onDown, { capture: true })
    return () => window.removeEventListener('mousedown', onDown, { capture: true })
  }, [shapes])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onOpen(false)
    const onDown = (event: MouseEvent) => {
      const target = event.target as Element
      if (!listRef.current?.contains(target) && !target.closest('[data-testid="rail-open"]')) onOpen(false)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown, { capture: true })
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onDown, { capture: true })
    }
  }, [open, onOpen])

  const row = (entry: Entry & { missing?: boolean; command?: string; custom?: boolean }) => (
    <li key={entry.id} className={`spawn-item${placing === entry.id ? ' is-picked' : ''}${entry.missing ? ' is-missing' : ''}`}>
      <button
        type="button"
        className="spawn-pick"
        disabled={entry.missing}
        title={
          entry.missing
            ? L(`«${entry.command}» server-in PATH-ında tapılmadı: quraşdır və ya PATH-a əlavə et`, `«${entry.command}» is not on the server's PATH: install it or add it to PATH`)
            : entry.command
        }
        onClick={() => {
          onPick(entry.id)
          onOpen(false)
        }}
        data-testid={`pick-${entry.id}`}
      >
        <span className="agent-badge agent-badge-lg" style={{ '--tint': entry.tint } as React.CSSProperties}>
          <entry.icon size={15} strokeWidth={2.1} />
        </span>
        <span className="spawn-text">
          <span className="spawn-label">
            {entry.label}
            {entry.custom && <span className="spawn-tag">{L('öz əmrin', 'your command')}</span>}
            {entry.missing && <span className="spawn-tag is-missing" data-testid="agent-missing">{L('PATH-da yoxdur', 'not on PATH')}</span>}
          </span>
          <span className="spawn-blurb">{entry.command && others.some((o) => o.id === entry.id) ? <code>{entry.command}</code> : entry.blurb}</span>
        </span>
      </button>
{!NO_QUICK.includes(entry.id) && !entry.missing && (
      <button
        type="button"
        className="icon-button spawn-quick"
        title={L('Boş yerə dərhal əlavə et', 'Add it now in an empty spot')}
        aria-label={L(`${entry.label} əlavə et`, `Add ${entry.label}`)}
        onClick={() => {
          onQuick(entry.id)
          onOpen(false)
        }}
        data-testid={`quick-${entry.id}`}
      >
        <Plus size={14} />
      </button>
      )}
    </li>
  )

  return (
    <>
      <aside className="spawn-rail" aria-label={L('Alətlər', 'Tools')}>
        {onSelect && (
          <button
            type="button"
            className={`rail-button${placing ? '' : ' is-on'}`}
            title={L(`Seçim — kartları seç və tərpət · ${TOOL_KEYS.select}`, `Select — pick and move cards · ${TOOL_KEYS.select}`)}
            aria-label={L('Seçim', 'Select')}
            aria-pressed={!placing}
            onClick={onSelect}
            data-testid="rail-select"
          >
            <MousePointer2 size={16} />
          </button>
        )}
        <button
          type="button"
          className={`rail-button${open ? ' is-on' : ''}`}
          title={L('Bütün agentlər', 'All agents')}
          aria-label={L('Bütün agentlər', 'All agents')}
          aria-expanded={open}
          onClick={() => onOpen(!open)}
          data-testid="rail-open"
        >
          <LayoutGrid size={16} />
        </button>
        <span className="rail-sep" />
        {ENTRIES.map((entry, i) => [
          i === AGENTS.length + 1 && <span key="notes" className="rail-sep" />,
          <button
            key={entry.id}
            type="button"
            className={`rail-agent${placing === entry.id ? ' is-picked' : ''}`}
            style={{ '--tint': entry.tint } as React.CSSProperties}
            title={withKey(
              isAgentEntry(entry.id) && onLaunch
                ? L(`${entry.label} — seç, sonra lövhəyə klik et · üstündə saxla: bütün seçimlər`, `${entry.label} — pick, then click the board · rest on it: all the choices`)
                : L(`${entry.label} — seç, sonra lövhəyə klik et`, `${entry.label} — pick, then click the board`),
              entry.id,
            )}
            aria-label={entry.label}
            onClick={() => {
              if (isAgentEntry(entry.id)) closeLauncher()
              onPick(entry.id)
            }}
            onMouseEnter={(event) => isAgentEntry(entry.id) && hoverLogo(entry.id, event.currentTarget)}
            onMouseLeave={() => isAgentEntry(entry.id) && leaveLogo()}
            onContextMenu={(event) => {
              if (!isAgentEntry(entry.id) || !onLaunch) return
              event.preventDefault()
              pinned.current = true
              showLauncher(entry.id, event.currentTarget)
            }}
            data-testid={`spawn-${entry.id}`}
          >
            <entry.icon size={17} />
          </button>,
        ]).slice(0, AGENTS.length + 1 + NOTES.length)}
        <span className="rail-flyout-anchor">
          <button
            type="button"
            className={`rail-agent${shapePicked ? ' is-picked' : ''}`}
            style={{ '--tint': '#4fb3d9' } as React.CSSProperties}
            title={L('Fiqurlar və ox', 'Shapes and arrow')}
            aria-label={L('Fiqurlar və ox', 'Shapes and arrow')}
            aria-expanded={shapes}
            onClick={() => setShapes(!shapes)}
            data-testid="rail-shapes"
          >
            {shapePicked ? <shapePicked.icon size={17} /> : <Shapes size={17} />}
          </button>
          {shapes && (
            <span className="rail-flyout" role="menu">
              {SHAPES.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  role="menuitem"
                  className={`rail-agent${placing === entry.id ? ' is-picked' : ''}`}
                  style={{ '--tint': entry.tint } as React.CSSProperties}
                  title={`${entry.label} — ${entry.blurb}`}
                  aria-label={entry.label}
                  onClick={() => {
                    onPick(entry.id)
                    setShapes(false)
                  }}
                  data-testid={`spawn-${entry.id}`}
                >
                  <entry.icon size={17} />
                </button>
              ))}
            </span>
          )}
        </span>
        <button
          type="button"
          className={`rail-agent${placing === 'web' ? ' is-picked' : ''}`}
          style={{ '--tint': WEB.tint } as React.CSSProperties}
          title={`${WEB.label} — ${WEB.blurb}`}
          aria-label={WEB.label}
          onClick={() => onPick('web')}
          data-testid="spawn-web"
        >
          <Globe size={17} />
        </button>
        <button
          type="button"
          className="rail-agent"
          style={{ '--tint': '#8b7cf6' } as React.CSSProperties}
          title={L('Şəkil — kompüterdən seç; lövhəyə sürükləmək və Ctrl+V da olar', 'Image — pick from your computer; dragging onto the board and Ctrl+V work too')}
          aria-label={L('Şəkil', 'Image')}
          onClick={() => picker.current?.click()}
          data-testid="spawn-image"
        >
          <ImagePlus size={17} />
        </button>
        <input
          ref={picker}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          multiple
          hidden
          onChange={(event) => {
            const files = [...(event.currentTarget.files ?? [])]
            event.currentTarget.value = ''
            if (files.length) onImages(files)
          }}
          data-testid="image-input"
        />
        {DRAW.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className={`rail-agent${placing === entry.id ? ' is-picked' : ''}`}
            style={{ '--tint': entry.tint } as React.CSSProperties}
            title={withKey(`${entry.label} — ${entry.blurb}`, entry.id)}
            aria-label={entry.label}
            onClick={() => onPick(entry.id)}
            data-testid={`spawn-${entry.id}`}
          >
            <entry.icon size={17} />
          </button>
        ))}
      </aside>
      {launcher && onLaunch && (
        <Launcher
          agent={launcher.agent}
          top={launcher.top}
          left={launcher.left}
          catalog={[...core, ...others]}
          computers={computers}
          computer={computer}
          folders={folders}
          repos={repos}
          serverMode={serverMode}
          yolo={yolo}
          onLaunch={onLaunch}
          onClose={closeLauncher}
          onHover={(inside) => (inside ? window.clearTimeout(closeTimer.current) : leaveLogo())}
          onPin={() => {
            pinned.current = true
            window.clearTimeout(closeTimer.current)
          }}
        />
      )}
      {open && (
        <aside className="spawn spawn-pop" aria-label={L('Agent yarat', 'Add an agent')} ref={listRef} data-testid="spawn-list">
          <div className="spawn-head">
            <div>
              <h2>{L('Agent yarat', 'Add an agent')}</h2>
              <p>{L('Seç, sonra lövhəyə klik et · «+» boş yerə qoyur', 'Pick, then click the board · «+» puts it in an empty spot')}</p>
            </div>
            <button type="button" className="icon-button" title={L('Bağla (Esc)', 'Close (Esc)')} aria-label={L('Bağla', 'Close')} onClick={() => onOpen(false)}>
              <X size={15} />
            </button>
          </div>
          {computers.length > 0 && onComputer && (
            <label className="spawn-computer" title={L('Yeni kartlar bu kompüterdə açılır', 'New cards open on this computer')}>
              <span>{L('Kompüter', 'Computer')}</span>
              <select value={computers.some((c) => c.id === computer) ? computer : ''} onChange={(event) => onComputer(event.target.value)} data-testid="spawn-computer">
                <option value="">{L('Öz kompüterim (sonuncu qoşulan)', 'My computer (latest connected)')}</option>
                {computers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.mine ? computerLabel(c) : `${computerLabel(c)} ${L('(köməkçi)', '(helper)')}`}
                  </option>
                ))}
              </select>
            </label>
          )}
          <ul className="spawn-list">{core.map((agent) => row(agentEntry(agent)))}</ul>
          {others.length > 0 && (
            <>
              <div className="spawn-sep" />
              <h3 className="spawn-group-title">
                {L('Bütün agentlər', 'All agents')}{' '}
                <span>
                  {others.filter((a) => a.found).length}/{others.length} {L('quraşdırılıb', 'installed')}
                </span>
              </h3>
              <ul className="spawn-list" data-testid="spawn-catalog">
                {[...others].sort((a, b) => Number(b.found) - Number(a.found)).map((agent) => row(agentEntry(agent)))}
              </ul>
            </>
          )}
          <div className="spawn-sep" />
          <ul className="spawn-list">{row(ORCHESTRATOR)}</ul>
          <div className="spawn-sep" />
          <ul className="spawn-list">{NOTES.map((note) => row(note))}</ul>
          <div className="spawn-sep" />
          <ul className="spawn-list">{SHAPES.map((shape) => row(shape))}</ul>
          <div className="spawn-sep" />
          <ul className="spawn-list">{DRAW.map((tool) => row(tool))}</ul>
          <div className="spawn-sep" />
          <ul className="spawn-list">{row(WEB)}</ul>
        </aside>
      )}
    </>
  )
}

export function labelOf(what: Placeable): string {
  return ENTRIES.find((entry) => entry.id === what)?.label ?? what
}
