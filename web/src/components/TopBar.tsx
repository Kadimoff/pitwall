import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Cat, Check, ChevronDown, FolderGit2, House, LogOut, Merge, Moon, Play, Plus, Sun, Users, X } from 'lucide-react'
import { L } from '../i18n'
import { capped } from '../limit'
import type { MeInfo, ProjectInfo } from '../api'
import { setTheme, useTheme } from '../theme'
import { setMascot, useMascot } from '../thread'
import { Settings } from './Settings'
import { Bell } from './Bell'
import { UsageLabels } from './Usage'
import type { Question } from '../App'

export type TabSummary = { id: string; name: string; count: number; /** Consoles there that wait for the person. */ waiting?: number; /** Server mode: the people it is shared with. */ members?: string[]; /** Server mode, shared: each person's colour (T-161). */ people?: { name: string; display: string; color: string }[]; /** Server mode: its shared repo, and how many of its people have a folder for it (T-167). */ project?: { name: string; repo: string; ready: number; total: number } }

/** Server mode, root or an admin: the team, to share a workspace with (T-163). */
export type Invite = { people: { name: string; display: string; role: string }[]; onToggle: (tab: string, name: string, on: boolean) => void }

type Props = {
  project: string
  onProject: (name: string) => void
  /** The open repo and the others (T-066). */
  repo?: ProjectInfo
  repos: ProjectInfo[]
  onHome: () => void
  onOpenRepo: (path: string) => void
  /** Consoles waiting for the person (T-068); a click goes to the next. */
  waiting: number
  onWaiting: () => void
  tabs: TabSummary[]
  active: string
  onSwitch: (id: string) => void
  onAdd: () => void
  onRename: (id: string, name: string) => void
  onClose: (id: string) => void
  /** Moves everything of workspace `from` into `into`, beside what is there, and closes `from`. */
  onMerge: (from: string, into: string) => void
  live: number
  serverOk: boolean
  stopped: number
  onStartStopped: () => void
  yolo: boolean
  onYolo: (on: boolean) => void
  /** Agents' questions for the person (ask_human). */
  questions: Question[]
  onAnswer: (id: string, answer: string) => void
  onDismiss: (id: string) => void
  /** Server mode: current user, logout, and members panel. */
  me?: MeInfo
  onLogout?: () => void
  onMembers?: () => void
  invite?: Invite
  /** Server mode: opens a workspace's project and folders (T-167). */
  onTabProject?: (id: string) => void
}

/** Which repo the board is on, and a quick way to another (T-066). */
function RepoSwitch({ repo, repos, serverMode, onOpen, onHome }: { repo?: ProjectInfo; repos: ProjectInfo[]; serverMode?: boolean; onOpen: (path: string) => void; onHome: () => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false)
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', away)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', away)
      window.removeEventListener('keydown', key)
    }
  }, [open])
  if (!repo) {
    if (!serverMode) return null
    return (
      <button type="button" className="repo-button" onClick={onHome} data-testid="repo-pick">
        <FolderGit2 size={13} />
        <span className="repo-name">{L('Layihə aç', 'Open project')}</span>
      </button>
    )
  }
  return (
    <div className="repo-switch" ref={box}>
      <button
        type="button"
        className={`repo-button${open ? ' is-open' : ''}`}
        onClick={() => setOpen((o) => !o)}
        title={repo.path}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="repo-switch"
      >
        <FolderGit2 size={13} />
        <span className="repo-name">{repo.name}</span>
        <ChevronDown size={13} />
      </button>
      {open && (
        <div className="repo-menu" role="menu" data-testid="repo-menu">
          {repos.map((r) => (
            <button
              key={r.path}
              type="button"
              role="menuitem"
              className={`repo-item${r.path === repo.path ? ' is-current' : ''}`}
              onClick={() => {
                setOpen(false)
                if (r.path !== repo.path) onOpen(r.path)
              }}
              data-testid="repo-item"
              data-path={r.path}
            >
              <span className="repo-check">{r.path === repo.path && <Check size={13} />}</span>
              <span className="repo-item-text">
                <span className="repo-item-name">{r.name}</span>
                <span className="repo-item-path">{r.path}</span>
              </span>
            </button>
          ))}
          <div className="repo-sep" />
          <button
            type="button"
            role="menuitem"
            className="repo-item"
            onClick={() => {
              setOpen(false)
              onHome()
            }}
            data-testid="repo-home"
          >
            <span className="repo-check">
              <House size={13} />
            </span>
            <span className="repo-item-name">{L('Bütün layihələr…', 'All projects…')}</span>
          </button>
        </div>
      )}
    </div>
  )
}

export function OrchMark() {
  return (
    <svg className="orch-mark" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <rect x="1" y="1" width="22" height="22" rx="6" fill="var(--accent)" />
      <circle cx="12" cy="12" r="3.2" fill="#160b06" />
      <circle cx="6.5" cy="7" r="1.8" fill="#160b06" />
      <circle cx="17.5" cy="7" r="1.8" fill="#160b06" />
      <circle cx="12" cy="18.5" r="1.8" fill="#160b06" />
      <path d="M7.8 8.2 10 10.2M16.2 8.2 14 10.2M12 15.2v1.6" stroke="#160b06" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

function InlineName({ value, onCommit, className, label }: { value: string; onCommit: (v: string) => void; className: string; label: string }) {
  const [editing, setEditing] = useState(false)
  const commit = (text: string) => {
    setEditing(false)
    const name = text.trim()
    if (name && name !== value) onCommit(name)
  }
  const onKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') commit(event.currentTarget.value)
    if (event.key === 'Escape') setEditing(false)
  }
  if (editing) {
    return (
      <input
        className={`${className} inline-input`}
        defaultValue={value}
        autoFocus
        {...capped(40)}
        aria-label={label}
        onBlur={(event) => commit(event.currentTarget.value)}
        onKeyDown={onKey}
        onClick={(event) => event.stopPropagation()}
      />
    )
  }
  return (
    <span className={className} title={L('Adını dəyişmək üçün iki dəfə klik et', 'Double-click to rename')} onDoubleClick={() => setEditing(true)}>
      {value}
    </span>
  )
}

/** The tab being dragged onto another to merge them. */
const TAB_DRAG = 'application/x-orch-tab'

/** Who a workspace is shared with, for root and admins (T-163). Root sees every
 *  workspace anyway, a person keeps their own, and a workspace keeps one person. */
function InviteList({ tab, invite }: { tab: TabSummary; invite: Invite }) {
  const members = tab.members ?? []
  return (
    <>
      <span className="tab-menu-head">{L('Kimlər görür:', 'Shared with:')}</span>
      {invite.people.map((person) => {
        const on = members.includes(person.name)
        const locked = person.role === 'root' || tab.id === `ws-${person.name}` || (on && members.length === 1)
        const why = person.role === 'root' ? L('Root hər workspace-i görür', 'Root sees every workspace') : tab.id === `ws-${person.name}` ? L('Öz workspace-idir', 'Their own workspace') : on && members.length === 1 ? L('Workspace-də ən azı bir nəfər qalır', 'A workspace keeps one person') : undefined
        return (
          <label key={person.name} className={`tab-menu-check${locked ? ' is-locked' : ''}`} title={why} data-testid="tab-invite">
            <input type="checkbox" checked={on} disabled={locked} onChange={(event) => invite.onToggle(tab.id, person.name, event.target.checked)} data-name={person.name} />
            <span>{person.display || person.name}</span>
            {person.display && person.display !== person.name && <span className="tab-menu-faint">{person.name}</span>}
          </label>
        )
      })}
    </>
  )
}

function TabButton({ tab, active, closable, others, invite, onSwitch, onRename, onClose, onMerge, onProject }: {
  tab: TabSummary
  active: boolean
  closable: boolean
  invite?: Invite
  /** The other workspaces, to merge this one into. */
  others: TabSummary[]
  onSwitch: () => void
  onRename: (name: string) => void
  onClose: () => void
  /** Merge workspace `from` into this one (`into` omitted) or this one into `into`. */
  onMerge: (from: string, into: string) => void
  onProject?: () => void
}) {
  const [confirm, setConfirm] = useState(false)
  const [menu, setMenu] = useState(false)
  const [over, setOver] = useState(false)
  useEffect(() => {
    if (!menu) return
    const away = (event: MouseEvent) => !(event.target as Element).closest('.tab-menu') && setMenu(false)
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setMenu(false)
    window.addEventListener('mousedown', away, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', away, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])
  useEffect(() => {
    if (!confirm) return
    const timer = window.setTimeout(() => setConfirm(false), 3000)
    return () => window.clearTimeout(timer)
  }, [confirm])

  return (
    <div
      className={`tab${active ? ' is-active' : ''}${over ? ' is-drop' : ''}`}
      role="tab"
      aria-selected={active}
      onClick={onSwitch}
      draggable={others.length > 0}
      title={others.length ? L('Başqa workspace-in üstünə sürüklə: birləşdir · sağ klik: menyu', 'Drag onto another workspace to merge · right-click: menu') : undefined}
      onDragStart={(event) => {
        event.dataTransfer.setData(TAB_DRAG, tab.id)
        event.dataTransfer.effectAllowed = 'move'
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(TAB_DRAG)) return
        event.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        setOver(false)
        const from = event.dataTransfer.getData(TAB_DRAG)
        if (from && from !== tab.id) {
          event.preventDefault()
          onMerge(from, tab.id)
        }
      }}
      onContextMenu={(event) => {
        if (others.length === 0 && !invite && !onProject) return
        event.preventDefault()
        setMenu(true)
      }}
      data-testid="tab"
    >
      {menu && (
        <div className="tab-menu" role="menu" onClick={(event) => event.stopPropagation()} data-testid="tab-menu">
          {onProject && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(false)
                onProject()
              }}
              data-testid="tab-project-open"
            >
              <FolderGit2 size={12} /> {tab.project ? L('Layihə və qovluqlar', 'Project and folders') : L('Layihə təyin et…', 'Set a project…')}
            </button>
          )}
          {onProject && (invite || others.length > 0) && <span className="tab-menu-sep" />}
          {invite && <InviteList tab={tab} invite={invite} />}
          {invite && others.length > 0 && <span className="tab-menu-sep" />}
          {others.length > 0 && <span className="tab-menu-head">{L(`«${tab.name}»-i birləşdir:`, `Merge «${tab.name}»:`)}</span>}
          {others.map((other) => (
            <button
              key={other.id}
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(false)
                onMerge(tab.id, other.id)
              }}
              data-testid="tab-merge"
            >
              <Merge size={12} /> {L(`«${other.name}» ilə`, `into «${other.name}»`)}
            </button>
          ))}
        </div>
      )}
      <InlineName value={tab.name} onCommit={onRename} className="tab-name" label={L('Workspace adı', 'Workspace name')} />
      {tab.project && (
        <button
          type="button"
          className={`tab-project${tab.project.ready < tab.project.total ? ' is-partial' : ''}`}
          title={L(`${tab.project.repo} · ${tab.project.ready}/${tab.project.total} nəfərin qovluğu hazırdır`, `${tab.project.repo} · ${tab.project.ready}/${tab.project.total} have a folder`)}
          onClick={(event) => {
            event.stopPropagation()
            onProject?.()
          }}
          data-testid="tab-project"
        >
          <FolderGit2 size={11} /> {tab.project.name}
          <span className="tab-project-count">
            {tab.project.ready}/{tab.project.total}
          </span>
        </button>
      )}
      {tab.people && (
        <span className="tab-people" title={tab.people.map((p) => p.display).join(', ')} data-testid="tab-people">
          {tab.people.map((p) => (
            <span key={p.name} className="tab-person" style={{ background: p.color }} data-name={p.name} />
          ))}
        </span>
      )}
      {/* Its terminals; none, no badge (an orange «0» on the open tab said nothing, S-88). */}
      {tab.count > 0 && (
        <span className="tab-count" title={`${tab.count} terminal`} data-testid="tab-count">
          {tab.count}
        </span>
      )}
      {!!tab.waiting && <span className="tab-waiting" title={L(`${tab.waiting} konsol səni gözləyir`, `${tab.waiting} console(s) waiting for you`)} data-testid="tab-waiting" />}
      {closable && (
        <button
          type="button"
          className={`tab-close${confirm ? ' is-danger' : ''}`}
          title={tab.count ? L(`Bağla: ${tab.count} terminal dayanacaq`, `Close: ${tab.count} terminal(s) will stop`) : L('Bağla', 'Close')}
          aria-label={L('Workspace-i bağla', 'Close the workspace')}
          onClick={(event) => {
            event.stopPropagation()
            if (tab.count === 0 || confirm) onClose()
            else setConfirm(true)
          }}
        >
          {confirm ? L('Bağla?', 'Close?') : <X size={12} />}
        </button>
      )}
    </div>
  )
}

/** Mascot on/off: when off, the command bar falls back to the classic orb. */
function MascotToggle() {
  const on = useMascot()
  const label = on ? L('Maskot: açıq (orb-a qayıt)', 'Mascot: on (switch to orb)') : L('Maskot: bağlı (Kitty-ni aç)', 'Mascot: off (show Kitty)')
  return (
    <button
      type="button"
      className={`icon-button mascot-toggle${on ? ' is-on' : ''}`}
      title={label}
      aria-label={L('Maskot', 'Mascot')}
      aria-pressed={on}
      onClick={() => setMascot(!on)}
      data-testid="mascot-toggle"
    >
      <Cat size={15} />
    </button>
  )
}

/** Dark ↔ light; the icon is the theme a click goes to. */
function ThemeToggle() {
  const look = useTheme()
  const next = look === 'dark' ? 'light' : 'dark'
  const label = next === 'light' ? L('Açıq tema', 'Light theme') : L('Tünd tema', 'Dark theme')
  return (
    <button
      type="button"
      className="icon-button theme-toggle"
      title={label}
      aria-label={label}
      onClick={() => setTheme(next)}
      data-testid="theme-toggle"
      data-theme-now={look}
    >
      <span key={look} className="theme-icon">
        {next === 'light' ? <Sun size={15} /> : <Moon size={15} />}
      </span>
    </button>
  )
}

export function TopBar(props: Props) {
  return (
    <header className="topbar">
      <div className="topbar-left">
        <OrchMark />
        <button type="button" className="icon-button home-button" onClick={props.onHome} title={L('Evə qayıt: layihələr', 'Home: projects')} aria-label={L('Evə qayıt', 'Home')} data-testid="home-button">
          <House size={15} />
        </button>
        <InlineName value={props.project} onCommit={props.onProject} className="project-name" label={L('Layihənin adı', 'Project name')} />
        <RepoSwitch repo={props.repo} repos={props.repos} serverMode={props.me?.mode === 'server'} onOpen={props.onOpenRepo} onHome={props.onHome} />
        <span className="topbar-sep" />
        <nav className="tabs" role="tablist">
          {props.tabs.map((tab) => (
            <TabButton
              key={tab.id}
              tab={tab}
              active={tab.id === props.active}
              closable={props.tabs.length > 1}
              others={props.tabs.filter((t) => t.id !== tab.id)}
              invite={props.invite}
              onSwitch={() => props.onSwitch(tab.id)}
              onRename={(name) => props.onRename(tab.id, name)}
              onClose={() => props.onClose(tab.id)}
              onMerge={props.onMerge}
              onProject={props.onTabProject ? () => props.onTabProject?.(tab.id) : undefined}
            />
          ))}
          <button type="button" className="icon-button tab-add" title={L('Yeni workspace', 'New workspace')} aria-label={L('Yeni workspace', 'New workspace')} onClick={props.onAdd}>
            <Plus size={15} />
          </button>
        </nav>
      </div>
      <div className="topbar-right">
        {props.stopped > 0 && props.serverOk && (
          <button type="button" className="chip chip-warn" onClick={props.onStartStopped} title={L('Dayanmış terminalları yenidən başlat', 'Start the stopped terminals again')}>
            {props.stopped} {L('dayanıb', 'stopped')} · <Play size={11} /> {L('hamısını başlat', 'start all')}
          </button>
        )}
        {props.waiting > 0 && (
          <button
            type="button"
            className="chip chip-waiting"
            onClick={props.onWaiting}
            title={L('Növbəti gözləyən konsola keç (N)', 'Go to the next console waiting for you (N)')}
            data-testid="waiting-chip"
            data-count={props.waiting}
          >
            <span className="waiting-dot" /> {props.waiting} {L('səni gözləyir', 'waiting for you')}
            <kbd>N</kbd>
          </button>
        )}
        {props.serverOk && <UsageLabels />}
        {props.serverOk ? (
          <span className="chip" data-testid="live-count">
            <span className="live-dot" /> {props.live} {L('canlı', 'live')}
          </span>
        ) : (
          <span className="chip chip-error">{L('server cavab vermir', 'server not answering')}</span>
        )}
        <Bell questions={props.questions} onAnswer={props.onAnswer} onDismiss={props.onDismiss} />
        {props.me?.mode === 'server' && (
          <>
            {props.onMembers && (
              <button
                type="button"
                className="icon-button"
                onClick={props.onMembers}
                title={L('Üzvlər', 'Members')}
                aria-label={L('Üzvlər', 'Members')}
                data-testid="members-open"
              >
                <Users size={15} />
              </button>
            )}
            <span className="chip me-chip" data-testid="me-chip" title={`@${props.me.name} · ${props.me.role}`}>
              {props.me.display || props.me.name}
              {props.me.role !== 'member' && <span className="me-role">{props.me.role}</span>}
            </span>
            {props.onLogout && (
              <button
                type="button"
                className="icon-button"
                onClick={props.onLogout}
                title={L('Çıxış', 'Sign out')}
                aria-label={L('Çıxış', 'Sign out')}
                data-testid="logout-button"
              >
                <LogOut size={15} />
              </button>
            )}
          </>
        )}
        <MascotToggle />
        <ThemeToggle />
        <Settings yolo={props.yolo} onYolo={props.onYolo} />
      </div>
    </header>
  )
}
