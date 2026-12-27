import { useEffect, useMemo, useState } from 'react'
import { Check, Download, FolderGit2, GitBranch, LayoutDashboard, Laptop, Plus, Trash2, X } from 'lucide-react'
import { api, describe, type MeInfo, type MemberInfo, type RunnerInfo } from '../api'
import type { Tab, TabProject, TabRepo } from '../board'
import { L } from '../i18n'

/** `app` from `git@github.com:team/app.git` or `https://…/app/`. */
export function repoName(repo: string): string {
  const last = repo.trim().replace(/[\\/]+$/, '').split(/[\\/:]/).pop() ?? ''
  return last.replace(/\.git$/, '') || 'repo'
}

/** `home` joined with `name`, with the separator `home` uses. */
export function under(home: string, name: string): string {
  const sep = home.includes('\\') && !home.includes('/') ? '\\' : '/'
  return `${home.replace(/[\\/]+$/, '')}${sep}${name}`
}

type Props = {
  tab: Tab
  me: MeInfo
  members: readonly MemberInfo[]
  /** Sets the workspace's repo; `null` clears it. */
  onProject: (project: TabProject | null) => void
  /** Sets where the person has it on their own computer; `null` forgets it. */
  onFolder: (path: string | null) => void
  /** Sets the workspace's other repos (T-190). */
  onRepos: (repos: TabRepo[]) => void
  /** Sets where the person has other repo `name`; `null` forgets it. */
  onRepoFolder: (name: string, path: string | null) => void
  /** Puts a repo's card on the board (D-024): empty for the project, else another repo's name. */
  onCard?: (repo: string) => void
  onClose: () => void
}

/** A repo's name in a workspace, as the server takes it (T-190). */
const REPO_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,39}$/

/** One of the workspace's other repos (T-190): who has it, and one's own folder for it. */
function OtherRepo({ repo, me, people, on, onFolder, onRemove, onCard }: { repo: TabRepo; me: string; people: readonly { name: string }[]; on?: RunnerInfo; onFolder: (path: string | null) => void; onRemove: () => void; onCard?: () => void }) {
  const saved = repo.folders?.[me]
  const suggestion = on?.home ? under(on.home, repo.name) : ''
  const [folder, setFolder] = useState(saved ?? suggestion)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  useEffect(() => {
    if (!folder && suggestion && !saved) setFolder(suggestion)
  }, [suggestion, folder, saved])
  const ready = people.filter((p) => repo.folders?.[p.name]).length
  const canClone = !!folder.trim() && !!on && (on.features ?? []).includes('clone')
  const clone = async () => {
    setBusy(true)
    setNote({ ok: true, text: L('Klonlanır…', 'Cloning…') })
    try {
      const done = await api.clone(repo.repo, folder.trim(), repo.branch, on?.id)
      onFolder(done.path)
      setFolder(done.path)
      setNote({ ok: true, text: done.cloned ? L(`Klonlandı: ${done.path}`, `Cloned: ${done.path}`) : L(`Artıq oradadır: ${done.path}`, `Already there: ${done.path}`) })
    } catch (err) {
      setNote({ ok: false, text: describe(err) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <li className="project-other" data-testid="repo" data-name={repo.name}>
      <div className="project-other-head">
        <span className="home-name">{repo.name}</span>
        <code className="home-path">
          {repo.repo}
          {repo.branch ? ` · ${repo.branch}` : ''}
        </code>
        <span className={`home-badge${ready === people.length ? ' is-online' : ' is-offline'}`} data-testid="repo-ready">
          {ready}/{people.length} {L('hazır', 'ready')}
        </span>
        {onCard && (
          <button type="button" className="icon-button" onClick={onCard} title={L('Kanvaya qoy: repo kartı', 'Put on the board: a repo card')} aria-label={L('Kanvaya qoy', 'Put on the board')} data-testid="repo-card-add">
            <LayoutDashboard size={13} />
          </button>
        )}
        <button type="button" className="icon-button" onClick={onRemove} title={L('Workspace-dən sil', 'Remove from the workspace')} data-testid="repo-remove">
          <Trash2 size={13} />
        </button>
      </div>
      <div className="project-other-mine">
        <input value={folder} onChange={(event) => setFolder(event.target.value)} placeholder={suggestion || '/home/…/' + repo.name} spellCheck={false} aria-label={L('Mənim qovluğum', 'My folder')} data-testid="repo-folder" />
        <button type="button" className="button" disabled={!folder.trim() || folder.trim() === saved} onClick={() => onFolder(folder.trim())} data-testid="repo-folder-save">
          <Check size={14} /> {L('Bu qovluq', 'Use this folder')}
        </button>
        <button type="button" className="button button-accent" disabled={busy || !canClone} onClick={() => void clone()} data-testid="repo-clone">
          <Download size={14} /> {busy ? L('Klonlanır…', 'Cloning…') : L('Klonla', 'Clone')}
        </button>
        {saved && (
          <button type="button" className="button" onClick={() => onFolder(null)} data-testid="repo-folder-forget">
            {L('Unut', 'Forget')}
          </button>
        )}
      </div>
      {note && (
        <p className={note.ok ? 'project-note' : 'home-error'} data-testid="repo-note">
          {note.text}
        </p>
      )}
    </li>
  )
}

/** Adds another repo to the workspace (T-190). */
function AddRepo({ taken, onAdd }: { taken: readonly string[]; onAdd: (repo: TabRepo) => void }) {
  const [address, setAddress] = useState('')
  const [branch, setBranch] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const named = name.trim() || (address.trim() ? repoName(address) : '')
  return (
    <form
      className="project-repo project-add"
      onSubmit={(event) => {
        event.preventDefault()
        if (!address.trim()) return
        if (!REPO_NAME.test(named)) return setError(L('Ad yalnız hərf, rəqəm, «-», «_» və «.»-dan olur (40-a qədər).', 'A name has letters, digits, «-», «_» and «.» only (up to 40).'))
        if (taken.some((t) => t.toLowerCase() === named.toLowerCase())) return setError(L(`«${named}» artıq var.`, `«${named}» is there already.`))
        onAdd({ name: named, repo: address.trim(), ...(branch.trim() ? { branch: branch.trim() } : {}) })
        setAddress('')
        setBranch('')
        setName('')
        setError('')
      }}
    >
      <label>
        <span>Repo</span>
        <input value={address} onChange={(event) => setAddress(event.target.value)} placeholder="git@github.com:komanda/app-api.git" spellCheck={false} data-testid="repo-add-address" />
      </label>
      <label className="project-branch">
        <span>
          <GitBranch size={12} /> Branch
        </span>
        <input value={branch} onChange={(event) => setBranch(event.target.value)} placeholder="main" spellCheck={false} data-testid="repo-add-branch" />
      </label>
      <label className="project-branch">
        <span>{L('Ad', 'Name')}</span>
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder={address.trim() ? repoName(address) : 'app-api'} spellCheck={false} data-testid="repo-add-name" />
      </label>
      <button type="submit" className="button" disabled={!address.trim()} data-testid="repo-add">
        <Plus size={14} /> {L('Əlavə et', 'Add')}
      </button>
      {error && (
        <p className="home-error" data-testid="repo-add-error">
          {error}
        </p>
      )}
    </form>
  )
}

/**
 * A workspace's shared project (D-020, T-167): the repo the team works on,
 * and where each person has it on their own computer. «Klonla» has the
 * person's runner clone it under their home; new agent cards on the
 * workspace then open in that folder, each in its own worktree.
 */
export function ProjectPanel({ tab, me, members, onProject, onFolder, onRepos, onRepoFolder, onCard, onClose }: Props) {
  const [repo, setRepo] = useState(tab.project?.repo ?? '')
  const [branch, setBranch] = useState(tab.project?.branch ?? '')
  const mine = members.find((m) => m.name === me.name)
  const runners = mine?.runners ?? []
  const [runner, setRunner] = useState(runners[0]?.id ?? '')
  const on = runners.find((r) => r.id === runner) ?? runners[0]
  const saved = tab.project?.repo ?? ''
  const suggestion = saved && on?.home ? under(on.home, repoName(saved)) : ''
  const [folder, setFolder] = useState(tab.folders?.[me.name] ?? suggestion)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)

  // The suggestion comes once the runner's home is known.
  useEffect(() => {
    if (!folder && suggestion && !tab.folders?.[me.name]) setFolder(suggestion)
  }, [suggestion, folder, tab.folders, me.name])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const people = useMemo(() => {
    const names = tab.members ?? members.map((m) => m.name)
    return names.map((name) => ({ name, display: members.find((m) => m.name === name)?.display || name, folder: tab.folders?.[name] }))
  }, [tab.members, tab.folders, members])
  const changed = repo.trim() !== saved || branch.trim() !== (tab.project?.branch ?? '')
  const canClone = !!saved && !!folder.trim() && !!on && (on.features ?? []).includes('clone')

  const clone = async () => {
    if (!saved || !folder.trim()) return
    setBusy(true)
    setNote({ ok: true, text: L('Klonlanır… böyük repo bir neçə dəqiqə çəkə bilər.', 'Cloning… a big repo can take a few minutes.') })
    try {
      const done = await api.clone(saved, folder.trim(), tab.project?.branch, on?.id)
      onFolder(done.path)
      setFolder(done.path)
      setNote({ ok: true, text: done.cloned ? L(`Klonlandı: ${done.path}`, `Cloned: ${done.path}`) : L(`Artıq oradadır: ${done.path}`, `Already there: ${done.path}`) })
    } catch (err) {
      setNote({ ok: false, text: describe(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="home" role="dialog" aria-label={L('Workspace-in layihəsi', 'The workspace’s project')} data-testid="project-panel">
      <div className="home-panel project-panel">
        <header className="home-head">
          <FolderGit2 size={20} />
          <div className="home-titles">
            <h1 className="home-title">{L(`«${tab.name}»-in layihəsi`, `«${tab.name}» project`)}</h1>
            <p className="home-sub">
              {L(
                'Komanda bir repo üzərində işləyir. Hər kəs onu öz kompüterində bir qovluğa klonlayır; bu workspace-də açılan agentlər həmin qovluqda, hər biri öz worktree-sində işləyir.',
                'The team works on one repo. Each person clones it into a folder on their own computer; agents opened on this workspace work there, each in its own worktree.',
              )}
            </p>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={L('Bağla', 'Close')} data-testid="project-close">
            <X size={16} />
          </button>
        </header>

        <form
          className="project-repo"
          onSubmit={(event) => {
            event.preventDefault()
            const next = repo.trim()
            onProject(next ? { repo: next, ...(branch.trim() ? { branch: branch.trim() } : {}) } : null)
            setNote(null)
          }}
        >
          <label>
            <span>Repo</span>
            <input value={repo} onChange={(event) => setRepo(event.target.value)} placeholder="git@github.com:komanda/app.git" spellCheck={false} data-testid="project-repo" />
          </label>
          <label className="project-branch">
            <span>
              <GitBranch size={12} /> Branch
            </span>
            <input value={branch} onChange={(event) => setBranch(event.target.value)} placeholder="main" spellCheck={false} data-testid="project-branch" />
          </label>
          <button type="submit" className="button button-accent" disabled={!changed} data-testid="project-save">
            <Check size={14} /> {L('Saxla', 'Save')}
          </button>
          {saved && (
            <button type="button" className="button" onClick={() => onProject(null)} data-testid="project-clear">
              {L('Layihəni sil', 'Remove')}
            </button>
          )}
          {saved && onCard && (
            <button type="button" className="button" onClick={() => onCard('')} title={L('Repo kartı: hər kəs öz klonunu görür', 'A repo card: each person sees their own clone')} data-testid="project-card-add">
              <LayoutDashboard size={14} /> {L('Kanvaya qoy', 'Put on the board')}
            </button>
          )}
        </form>

        <h2 className="project-sub">{L('Kimin qovluğu harada', 'Where each person has it')}</h2>
        <ul className="home-list project-people">
          {people.map((p) => (
            <li key={p.name} className="home-row" data-testid="project-person" data-name={p.name}>
              <span className="home-text">
                <span className="home-name">{p.display}</span>
                <span className="home-path">{p.folder ?? L('qovluq seçilməyib', 'no folder yet')}</span>
              </span>
              <span className={`home-badge${p.folder ? ' is-online' : ' is-offline'}`}>{p.folder ? L('hazır', 'ready') : L('gözləyir', 'waiting')}</span>
            </li>
          ))}
        </ul>

        <h2 className="project-sub">{L('Mənim qovluğum', 'My folder')}</h2>
        <div className="project-mine">
          {runners.length > 1 && (
            <label>
              <span>
                <Laptop size={12} /> {L('Kompüter', 'Computer')}
              </span>
              <select value={runner} onChange={(event) => setRunner(event.target.value)} data-testid="project-runner">
                {runners.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.host}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            <span>{L('Qovluq', 'Folder')}</span>
            <input value={folder} onChange={(event) => setFolder(event.target.value)} placeholder={on?.home ? under(on.home, 'app') : '/home/…/app'} spellCheck={false} data-testid="project-folder" />
          </label>
          <div className="project-actions">
            <button type="button" className="button" disabled={!folder.trim() || folder.trim() === tab.folders?.[me.name]} onClick={() => onFolder(folder.trim())} data-testid="project-folder-save">
              <Check size={14} /> {L('Bu qovluq', 'Use this folder')}
            </button>
            <button
              type="button"
              className="button button-accent"
              disabled={busy || !canClone}
              title={!saved ? L('Əvvəl repo-nu saxla', 'Save the repo first') : !on ? L('Runner qoşulu deyil', 'No runner connected') : !(on.features ?? []).includes('clone') ? L('Runner köhnədir: pitwall-runner-i yenilə', 'The runner is too old: update pitwall-runner') : L('Runner bu qovluğa git clone edir', 'The runner git-clones into this folder')}
              onClick={() => void clone()}
              data-testid="project-clone"
            >
              <Download size={14} /> {busy ? L('Klonlanır…', 'Cloning…') : L('Klonla', 'Clone')}
            </button>
            {tab.folders?.[me.name] && (
              <button type="button" className="button" onClick={() => onFolder(null)} data-testid="project-folder-forget">
                {L('Unut', 'Forget')}
              </button>
            )}
          </div>
          {note && (
            <p className={note.ok ? 'project-note' : 'home-error'} data-testid="project-note">
              {note.text}
            </p>
          )}
          <p className="project-hint">
            {L('Qovluq evinin altında olmalıdır. Kartlar `pitwall/<sən>/<kart>` branch-ında, öz worktree-sində açılır.', 'The folder goes under your home. Cards open on `pitwall/<you>/<card>`, each in its own worktree.')}
          </p>
        </div>

        <h2 className="project-sub">{L('Digər repo-lar', 'Other repos')}</h2>
        <p className="project-hint">
          {L(
            'Məsələn, sayt və onun API-si bir workspace-də: kart açanda başladıcıda repo seçilir, kart onun qovluğunda açılır və agentlər tellə danışır.',
            'Say the site and its API in one workspace: the launcher picks the repo a card opens in, and the agents talk over wires.',
          )}
        </p>
        {(tab.repos ?? []).length > 0 && (
          <ul className="home-list project-others">
            {(tab.repos ?? []).map((r) => (
              <OtherRepo
                key={r.name}
                repo={r}
                me={me.name}
                people={people}
                on={on}
                onFolder={(path) => onRepoFolder(r.name, path)}
                onRemove={() => onRepos((tab.repos ?? []).filter((other) => other.name !== r.name))}
                onCard={onCard ? () => onCard(r.name) : undefined}
              />
            ))}
          </ul>
        )}
        <AddRepo taken={(tab.repos ?? []).map((r) => r.name)} onAdd={(repo) => onRepos([...(tab.repos ?? []), repo])} />
      </div>
    </div>
  )
}
