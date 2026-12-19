import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FolderGit2, GitBranch, Laptop, MousePointerClick, Play, X } from 'lucide-react'
import type { Agent, AgentId } from '../agents'
import { BoardApiContext } from '../boardApi'
import { L } from '../i18n'
import type { Computer, Launch, LaunchRepo } from './SpawnPanel'

/** What the launcher starts: a launch, and whether it is root's GitHub terminal (D-022). */
export type LaunchChoice = Launch & { github?: boolean }

/** The most cards one launch opens. */
export const LAUNCH_MAX = 8

type Props = {
  /** The agent whose logo opened it. */
  agent: AgentId
  /** Where the logo is on screen: the launcher opens beside it. */
  top: number
  left: number
  catalog: readonly Agent[]
  computers: readonly Computer[]
  /** The computer new cards open on by default ('' = the latest of one's own). */
  computer: string
  folders: readonly string[]
  /** The workspace's repos (T-190): the project first (name ''), then its others. */
  repos: readonly LaunchRepo[]
  serverMode: boolean
  yolo: boolean
  onLaunch: (launch: LaunchChoice, how: 'now' | 'place') => void
  onClose: () => void
  /** The pointer came in (true) or went out (false): the rail closes it a moment after it leaves. */
  onHover: (inside: boolean) => void
  /** Clicked or typed in: it stays open until closed. */
  onPin: () => void
}

/**
 * Why an agent cannot start where the cards would open (D-020, T-164), or
 * null if it can: on a team server the chosen computer's runner says which
 * CLIs it has; on one's own computer the server's PATH does.
 */
export function missingReason(agent: Agent, serverMode: boolean, computers: readonly Computer[], runner: string): string | null {
  if (!serverMode) return agent.found ? null : L(`«${agent.command ?? agent.id}» PATH-da yoxdur`, `«${agent.command ?? agent.id}» is not on PATH`)
  const on = computers.find((c) => c.id === runner) ?? computers.find((c) => c.mine)
  if (!on) return L('runner qoşulu deyil', 'no runner connected')
  if (agent.id === 'shell' || on.agents.includes(agent.id)) return null
  return L(`${on.host} kompüterində yoxdur`, `not on ${on.host}`)
}

/**
 * The launcher (T-164): opens over an agent's logo on the rail, and offers
 * every agent with all the choices a card starts with: how many, on which
 * computer, in which folder, yolo, a worktree, a name.
 */
export function Launcher({ agent, top, left, catalog, computers, computer, folders, repos, serverMode, yolo, onLaunch, onClose, onHover, onPin }: Props) {
  const [picked, setPicked] = useState<AgentId>(agent)
  const [count, setCount] = useState(1)
  const [runner, setRunner] = useState(computers.some((c) => c.id === computer) ? computer : '')
  const [cwd, setCwd] = useState('')
  const [repo, setRepo] = useState('')
  const [name, setName] = useState('')
  const [wantYolo, setWantYolo] = useState(yolo)
  const [worktree, setWorktree] = useState(true)
  const [github, setGithub] = useState(false)
  // GitHub is root's (D-022): on one's own computer the person is root.
  const me = useContext(BoardApiContext)?.me
  const canGithub = !!me && (me.mode !== 'server' || me.role === 'root')
  const ref = useRef<HTMLDivElement>(null)
  const [y, setY] = useState(top)

  // Another logo hovered while it is open: that agent is picked.
  useEffect(() => setPicked(agent), [agent])

  // Kept on screen: it opens beside the logo and moves up if it would run off the bottom.
  useLayoutEffect(() => {
    const height = ref.current?.offsetHeight ?? 0
    setY(Math.max(8, Math.min(top - 12, window.innerHeight - height - 8)))
  }, [top])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose()
    const onDown = (event: MouseEvent) => {
      const target = event.target as Element
      if (!ref.current?.contains(target) && !target.closest?.('.rail-agent')) onClose()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown, { capture: true })
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onDown, { capture: true })
    }
  }, [onClose])

  const current = catalog.find((a) => a.id === picked) ?? catalog[0]
  // A repo whose folder one has not set opens nowhere: the project panel clones it (T-190).
  const chosenRepo = repos.find((r) => r.name === repo)
  const noFolder = !cwd.trim() && chosenRepo && !chosenRepo.ready ? L(`«${chosenRepo.label}» üçün qovluğun yoxdur: layihə panelində klonla`, `you have no folder for «${chosenRepo.label}»: clone it in the project panel`) : null
  const reason = (current ? missingReason(current, serverMode, computers, runner) : null) ?? noFolder
  const canYolo = !!current?.yolo
  const isGithub = canGithub && github
  // A GitHub terminal works in the checkout itself, on one's own computer, where the GitHub sign-in is.
  const canWorktree = serverMode && picked !== 'shell' && !isGithub
  const offered = isGithub ? computers.filter((c) => c.mine) : computers
  const go = (how: 'now' | 'place') => {
    if (!current || reason) return
    onLaunch(
      { agent: picked, count, runner, cwd: cwd.trim(), name: name.trim(), yolo: canYolo && wantYolo, worktree: canWorktree ? worktree : picked !== 'shell' && !isGithub, ...(repo ? { repo } : {}), ...(isGithub ? { github: true } : {}) },
      how,
    )
    onClose()
  }
  const pickGithub = (on: boolean) => {
    setGithub(on)
    // A helper computer has no GitHub sign-in of one's own.
    if (on && runner && !computers.find((c) => c.id === runner)?.mine) setRunner('')
  }

  return (
    <div
      ref={ref}
      className="launcher nodrag nowheel"
      style={{ top: y, left }}
      role="dialog"
      aria-label={L('Agent başlat', 'Start an agent')}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
      onPointerDown={onPin}
      onFocus={onPin}
      data-testid="launcher"
    >
      <div className="launcher-head">
        <strong>{L('Agent başlat', 'Start an agent')}</strong>
        <button type="button" className="icon-button" onClick={onClose} aria-label={L('Bağla', 'Close')} data-testid="launcher-close">
          <X size={14} />
        </button>
      </div>

      <div className="launcher-agents" role="listbox" aria-label={L('Agent', 'Agent')}>
        {catalog.map((item) => {
          const why = missingReason(item, serverMode, computers, runner)
          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={item.id === picked}
              className={`launcher-agent${item.id === picked ? ' is-on' : ''}${why ? ' is-missing' : ''}`}
              style={{ '--tint': item.tint } as React.CSSProperties}
              title={why ?? item.command ?? item.blurb}
              onClick={() => setPicked(item.id)}
              data-testid={`launcher-agent-${item.id}`}
              data-missing={why ? 'true' : undefined}
            >
              <span className="agent-badge">
                <item.icon size={13} strokeWidth={2.2} />
              </span>
              <span className="launcher-agent-name">{item.label}</span>
              {why && <span className="launcher-why">{why}</span>}
            </button>
          )
        })}
      </div>

      <div className="launcher-row">
        <span className="launcher-label">{L('Say', 'Count')}</span>
        <span className="launcher-count" role="radiogroup" aria-label={L('Neçə kart', 'How many cards')}>
          {Array.from({ length: LAUNCH_MAX }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={n === count}
              className={n === count ? 'is-on' : ''}
              onClick={() => setCount(n)}
              data-testid={`launcher-count-${n}`}
            >
              {n}
            </button>
          ))}
        </span>
      </div>

      {serverMode && computers.length > 0 && (
        <label className="launcher-row">
          <span className="launcher-label">
            <Laptop size={12} /> {L('Kompüter', 'Computer')}
          </span>
          <select value={runner} onChange={(event) => setRunner(event.target.value)} data-testid="launcher-computer">
            <option value="">{L('Öz kompüterim (sonuncu qoşulan)', 'My computer (latest connected)')}</option>
            {offered.map((c) => (
              <option key={c.id} value={c.id}>
                {c.mine ? c.host : `${c.host} · ${c.ownerDisplay} ${L('(köməkçi)', '(helper)')}`}
              </option>
            ))}
          </select>
        </label>
      )}

      {repos.length > 1 && (
        <label className="launcher-row">
          <span className="launcher-label">
            <FolderGit2 size={12} /> Repo
          </span>
          <select value={repo} onChange={(event) => setRepo(event.target.value)} data-testid="launcher-repo">
            {repos.map((r) => (
              <option key={r.name} value={r.name}>
                {r.ready ? r.label : L(`${r.label} (qovluq yoxdur)`, `${r.label} (no folder)`)}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="launcher-row">
        <span className="launcher-label">{L('Qovluq', 'Folder')}</span>
        <input
          value={cwd}
          onChange={(event) => setCwd(event.target.value)}
          list="launcher-folders"
          placeholder={L('boş: açıq layihə', 'empty: the open project')}
          spellCheck={false}
          data-testid="launcher-folder"
        />
        <datalist id="launcher-folders">
          {folders.map((folder) => (
            <option key={folder} value={folder} />
          ))}
        </datalist>
      </label>

      <label className="launcher-row">
        <span className="launcher-label">{L('Ad', 'Name')}</span>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={40}
          placeholder={count > 1 ? L(`${current?.label ?? ''} 1, 2 …`, `${current?.label ?? ''} 1, 2 …`) : (current?.label ?? '')}
          data-testid="launcher-name"
        />
      </label>

      <div className="launcher-row launcher-flags">
        <label className={canYolo ? '' : 'is-off'} title={canYolo ? L('Soruşmadan işləyir', 'Runs without asking') : L('Bu agentin yolo bayrağı yoxdur', 'This agent has no yolo flag')}>
          <input type="checkbox" checked={canYolo && wantYolo} disabled={!canYolo} onChange={(event) => setWantYolo(event.target.checked)} data-testid="launcher-yolo" />
          YOLO
        </label>
        {serverMode && (
          <label className={canWorktree ? '' : 'is-off'} title={L('Hər kart öz git worktree-sində: bir-birinin fayllarına toxunmur', 'Each card in its own git worktree: they do not touch each other’s files')}>
            <input type="checkbox" checked={canWorktree && worktree} disabled={!canWorktree} onChange={(event) => setWorktree(event.target.checked)} data-testid="launcher-worktree" />
            worktree
          </label>
        )}
        {canGithub && (
          <label
            className={`launcher-github${isGithub ? ' is-on' : ''}`}
            title={L('Sənin kompüterində, sənin GitHub girişinlə (SSH açarı, gh). Push və deploy buradan. İcazə menyusundan başqasına verə bilərsən.', 'On your computer, with your GitHub sign-in (SSH key, gh). Push and deploy from here. You can let someone else use it from the allow menu.')}
          >
            <input type="checkbox" checked={isGithub} onChange={(event) => pickGithub(event.target.checked)} data-testid="launcher-github" />
            <GitBranch size={12} /> GitHub
          </label>
        )}
      </div>

      {reason && (
        <p className="launcher-reason" data-testid="launcher-reason">
          {current?.label}: {reason}
        </p>
      )}

      <div className="launcher-actions">
        <button type="button" className="button" disabled={!!reason} onClick={() => go('place')} title={L('Sonra lövhəyə klik et', 'Then click the board')} data-testid="launcher-place">
          <MousePointerClick size={14} /> {L('Lövhəyə qoy', 'Place on board')}
        </button>
        <button type="button" className="button button-accent" disabled={!!reason} onClick={() => go('now')} data-testid="launcher-now">
          <Play size={14} /> {count > 1 ? L(`${count} kart aç`, `Open ${count}`) : L('Dərhal aç', 'Open now')}
        </button>
      </div>
    </div>
  )
}
