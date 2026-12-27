import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react'
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleX,
  ExternalLink,
  FileCode2,
  FileText,
  Folder,
  FolderGit2,
  FolderOpen,
  GitBranch,
  GitPullRequest,
  Laptop,
  Lock,
  RotateCw,
  X,
} from 'lucide-react'
import { api, ApiError, type FsListing, type GithubRepoDetail, type RepoStatus } from '../api'
import type { RepoNode } from '../board'
import { useBoardApi } from '../boardApi'
import { languageOf } from '../code'
import { ago, GITHUB_POLL_MS, runState } from './GithubPanel'
import { L } from '../i18n'

/** How often a repo card in view reads its clone again; while nothing changes it waits longer, up to {@link REPO_POLL_MAX_MS} (T-199). */
export const REPO_POLL_MS = 30_000
export const REPO_POLL_MAX_MS = 120_000

/** The next wait: back to the start after a change, else twice as long, up to the most. */
export const nextPoll = (wait: number, changed: boolean) => (changed ? REPO_POLL_MS : Math.min(wait * 2, REPO_POLL_MAX_MS))

/** Uncommitted files a card lists before «… daha». */
const FILES_SHOWN = 8

/** What a repo card needs from the board (D-024), beside `useBoardApi`. */
export type RepoCardApi = {
  /** The workspace's repo a card stands for, with this person's folder; undefined when the workspace has no such repo. */
  repoOf: (tab: string, repo: string) => { address: string; branch?: string; folder?: string } | undefined
  /** Pins a file of the card's clone beside it, as a code card. */
  pinFile: (cardId: string, path: string) => void
  /** Opens the project panel, to clone the repo or pick its folder. */
  openProject: (tab: string) => void
  /** Clones the repo to the person's own computer, under their home (D-025). */
  clone: (tab: string, repo: string) => void
  /** How that clone goes: under way, or why it failed; undefined when none was asked for. */
  cloning: (tab: string, repo: string) => { busy: boolean; error?: string } | undefined
  /** The person's own computer new cards open on, if they picked one: files and git come from it (T-199). */
  runner?: string
}

export const RepoCardContext = createContext<RepoCardApi | null>(null)

/** `owner/name` of a github.com address (ssh, scp-like or https), else null. */
export function githubName(address: string): string | null {
  const found = address.trim().match(/^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https?:\/\/(?:[^@/]+@)?github\.com\/)([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/)
  return found ? `${found[1]}/${found[2]}` : null
}

type Problem = { kind: 'folder' | 'runner' | 'other'; message: string }

/** Why the card's clone could not be read: no folder of one's own (clone it), the runner (start or update it), or else. */
export function repoProblem(error: unknown): Problem {
  const message = error instanceof Error ? error.message : String(error)
  if (error instanceof ApiError) {
    if (error.status === 404) return { kind: 'folder', message }
    if (error.status === 409) return { kind: 'runner', message }
  }
  return { kind: 'other', message }
}

type Loaded<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'error'; problem: Problem }
type Dir = Loaded<FsListing>

const OPEN_KEY = (id: string) => `orch.repo.open.${id}`

function storedOpen(id: string): Set<string> {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(OPEN_KEY(id)) ?? '[]')
    return new Set(Array.isArray(raw) ? raw.filter((p): p is string => typeof p === 'string') : [])
  } catch {
    return new Set()
  }
}

const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name)
const since = (ms: number) => ago(new Date(ms).toISOString())

const STATUS_MARK: Record<string, string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', untracked: '?', conflict: '!' }

/**
 * A workspace's repo on the board (D-024): each person sees their own
 * clone of it, through their own runner. Its branch and how far it is from
 * its upstream, what is changed and not committed, its last commits; the
 * repo's CI and open pull requests from their own `gh` (D-025); and the
 * folder's files, a click pinning one as a code card. Read again only
 * while the card is on screen and the page in view: every
 * {@link REPO_POLL_MS}, less often while nothing changes (T-199). Agents
 * and orchestrators are wired to it; the main agent then starts workers in
 * its folder.
 */
export function RepoCard({ id, data, selected }: NodeProps<RepoNode>) {
  const board = useBoardApi()
  const ctx = useContext(RepoCardContext)
  const server = board.me.mode === 'server'
  const info = ctx?.repoOf(data.tab, data.repo)
  const github = info ? githubName(info.address) : null

  const [status, setStatus] = useState<Loaded<RepoStatus> | null>(null)
  const [gh, setGh] = useState<GithubRepoDetail | null>(null)
  const [dirs, setDirs] = useState<Map<string, Dir>>(new Map())
  const [open, setOpen] = useState<Set<string>>(() => storedOpen(id))
  const [allFiles, setAllFiles] = useState(false)
  const openRef = useRef(open)
  openRef.current = open
  const runner = ctx?.runner
  const cardRef = useRef<HTMLDivElement>(null)
  // On screen: a card scrolled away or on another workspace asks nothing.
  const inView = useRef(true)
  const lastRead = useRef(0)
  const wait = useRef(REPO_POLL_MS)
  const seen = useRef('')

  useEffect(() => window.localStorage.setItem(OPEN_KEY(id), JSON.stringify([...open])), [id, open])

  /** Reads a folder; what it read, for telling whether anything changed. */
  const loadDir = useCallback(
    (path: string, quiet = false): Promise<string> => {
      if (!quiet) setDirs((map) => new Map(map).set(path, { state: 'loading' }))
      return api.fsList(path, { tab: data.tab, repo: data.repo, runner }).then(
        (value) => {
          setDirs((map) => new Map(map).set(path, { state: 'ready', value }))
          return JSON.stringify(value.entries)
        },
        (error) => {
          setDirs((map) => (quiet && map.get(path)?.state === 'ready' ? map : new Map(map).set(path, { state: 'error', problem: repoProblem(error) })))
          return 'error'
        },
      )
    },
    [data.tab, data.repo, runner],
  )

  const loadStatus = useCallback(
    (quiet = false, fresh = false): Promise<string> => {
      if (!server) return Promise.resolve('')
      if (!quiet) setStatus({ state: 'loading' })
      return api.repoStatus({ tab: data.tab, repo: data.repo, runner }, fresh).then(
        (value) => {
          setStatus({ state: 'ready', value })
          return JSON.stringify([value.branch, value.head, value.base, value.files, value.recent])
        },
        (error) => {
          setStatus((now) => (quiet && now?.state === 'ready' ? now : { state: 'error', problem: repoProblem(error) }))
          return 'error'
        },
      )
    },
    [data.tab, data.repo, server, runner],
  )

  /** Reads it all again; whether anything changed since the last read. */
  const refresh = useCallback(
    async (quiet: boolean, fresh = false): Promise<boolean> => {
      lastRead.current = Date.now()
      const read = await Promise.all([loadStatus(quiet, fresh), loadDir('', quiet), ...[...openRef.current].map((path) => loadDir(path, quiet))])
      const now = read.join('\u0000')
      const changed = now !== seen.current
      seen.current = now
      return changed
    },
    [loadDir, loadStatus],
  )

  // First read; then again while on screen and in view, less often while nothing changes.
  useEffect(() => {
    let gone = false
    let timer = 0
    wait.current = REPO_POLL_MS
    const tick = async () => {
      if (gone) return
      if (document.visibilityState === 'visible' && inView.current) wait.current = nextPoll(wait.current, await refresh(true))
      if (!gone) timer = window.setTimeout(tick, wait.current)
    }
    void refresh(false).then(() => {
      if (!gone) timer = window.setTimeout(tick, wait.current)
    })
    return () => {
      gone = true
      window.clearTimeout(timer)
    }
  }, [refresh])

  // Back on screen after a while away: read at once.
  useEffect(() => {
    const card = cardRef.current
    if (!card || typeof IntersectionObserver === 'undefined') return
    const watch = new IntersectionObserver(([entry]) => {
      const was = inView.current
      inView.current = !!entry?.isIntersecting
      if (!was && inView.current && Date.now() - lastRead.current > REPO_POLL_MS) {
        wait.current = REPO_POLL_MS
        void refresh(true)
      }
    })
    watch.observe(card)
    return () => watch.disconnect()
  }, [refresh])

  // The repo's CI and pull requests, from the person's own gh (D-025); without a sign-in, nothing.
  useEffect(() => {
    if (!server || !github) return
    let gone = false
    const read = () =>
      api.githubRepo(github).then(
        (value) => !gone && setGh(value),
        () => !gone && setGh(null),
      )
    void read()
    const timer = window.setInterval(() => document.visibilityState === 'visible' && void read(), GITHUB_POLL_MS)
    return () => {
      gone = true
      window.clearInterval(timer)
    }
  }, [server, github])

  // A folder just set (cloned here or in the project panel) is read once the board has kept it.
  const folder = info?.folder
  const folderWas = useRef(folder)
  useEffect(() => {
    if (folderWas.current === folder) return
    folderWas.current = folder
    const timers = [800, 2500].map((ms) => window.setTimeout(() => void refresh(true), ms))
    return () => timers.forEach((t) => window.clearTimeout(t))
  }, [folder, refresh])

  const clone = ctx?.cloning(data.tab, data.repo)

  const toggle = (path: string) => {
    const next = new Set(open)
    if (next.has(path)) next.delete(path)
    else {
      next.add(path)
      if (!dirs.has(path) || dirs.get(path)?.state === 'error') loadDir(path)
    }
    setOpen(next)
  }

  const top = dirs.get('')
  const noFolder = (top?.state === 'error' && top.problem.kind === 'folder') || (status?.state === 'error' && status.problem.kind === 'folder')
  const git = status?.state === 'ready' ? status.value : null
  const branch = git?.branch ?? info?.branch ?? null
  const recent = git ? (git.recent ?? git.commits).slice(0, 5) : []
  const files = git?.files ?? []
  const lastRun = gh?.runs[0]
  const runMark = runState(lastRun)

  const tree = (path: string, depth: number): ReactNode => {
    const dir = dirs.get(path)
    if (!dir || dir.state === 'loading') return <li className="repo-tree-note" style={{ paddingLeft: 8 + depth * 14 }}>{L('oxunur…', 'reading…')}</li>
    if (dir.state === 'error') return depth === 0 ? null : <li className="repo-tree-note is-error" style={{ paddingLeft: 8 + depth * 14 }}>{dir.problem.message}</li>
    return (
      <>
        {dir.value.entries.map((entry) => {
          const full = join(path, entry.name)
          const pad = { paddingLeft: 8 + depth * 14 }
          if (entry.dir) {
            const isOpen = open.has(full)
            return (
              <li key={full}>
                <button type="button" className={`repo-tree-row is-dir${isOpen ? ' is-open' : ''}`} style={pad} onClick={() => toggle(full)} data-testid="repo-dir" data-path={full}>
                  <ChevronRight size={12} className="repo-tree-chevron" />
                  {isOpen ? <FolderOpen size={13} /> : <Folder size={13} />}
                  <span className="repo-tree-name">{entry.name}</span>
                </button>
                {isOpen && <ul className="repo-tree">{tree(full, depth + 1)}</ul>}
              </li>
            )
          }
          const code = !!languageOf(entry.name)
          return (
            <li key={full}>
              <button
                type="button"
                className={`repo-tree-row${entry.secret ? ' is-secret' : ''}`}
                style={pad}
                disabled={entry.secret}
                onClick={() => ctx?.pinFile(id, full)}
                title={entry.secret ? L('Sirr ola bilər: göstərilmir', 'It may hold a secret: not shown') : L('Lövhəyə kod kartı kimi sanc', 'Pin to the board as a code card')}
                data-testid="repo-file"
                data-path={full}
              >
                <span className="repo-tree-chevron-space" />
                {entry.secret ? <Lock size={12} /> : code ? <FileCode2 size={13} /> : <FileText size={13} />}
                <span className="repo-tree-name">{entry.name}</span>
              </button>
            </li>
          )
        })}
        {dir.value.truncated && <li className="repo-tree-note" style={{ paddingLeft: 8 + depth * 14 }}>{L('… hamısı göstərilmir', '… not all shown')}</li>}
      </>
    )
  }

  return (
    <>
      <NodeResizer minWidth={300} minHeight={220} handleClassName="card-handle" lineClassName="card-line" isVisible={!data.locked} />
      <Handle type="source" position={Position.Left} id="l" className="port" />
      <Handle type="source" position={Position.Right} id="r" className="port" />
      <div ref={cardRef} className={`card repo-card${selected ? ' is-selected' : ''}`} data-testid="repo-card" data-repo={data.repo} data-tab={data.tab}>
        <header className="card-head card-drag">
          <span className="repo-icon">
            <FolderGit2 size={14} />
          </span>
          <span className="repo-title" title={info?.address ?? data.name}>
            <span className="repo-name">{github ?? data.name}</span>
            {branch && (
              <span className="repo-branch" data-testid="repo-branch">
                <GitBranch size={11} />
                {branch}
              </span>
            )}
          </span>
          {data.locked && (
            <span className="locked-mark" title={L('Kilidlidir: Laylar panelindən aç', 'Locked: unlock it in the Layers panel')}>
              <Lock size={11} />
            </span>
          )}
          <span className="card-actions nodrag">
            {github && (
              <a className="icon-button" href={`https://github.com/${github}`} target="_blank" rel="noreferrer" title={L('GitHub-da aç', 'Open on GitHub')} aria-label={L('GitHub-da aç', 'Open on GitHub')} data-testid="repo-github">
                <ExternalLink size={13} />
              </a>
            )}
            <button
              type="button"
              className="icon-button"
              onClick={() => {
                wait.current = REPO_POLL_MS
                void refresh(false, true)
              }}
              title={L('Yenidən oxu', 'Read again')} aria-label={L('Yenidən oxu', 'Read again')} data-testid="repo-reload">
              <RotateCw size={13} />
            </button>
            <button
              type="button"
              className="icon-button"
              onClick={() => board.close(id)}
              disabled={data.locked}
              title={data.locked ? L('Kilidlidir: bağlamaq üçün əvvəl kilidi aç', 'Locked: unlock it first to close it') : L('Bağla', 'Close')}
              aria-label={L('Bağla', 'Close')}
            >
              <X size={15} />
            </button>
          </span>
        </header>

        <div className={`repo-body nodrag${selected ? ' nowheel' : ''}`}>
          {!info && (
            <p className="repo-problem" data-testid="repo-gone">
              {L('Bu repo artıq workspace-də yoxdur.', 'This repo is no longer in the workspace.')}
            </p>
          )}

          {info && noFolder && (
            <div className="repo-empty" data-testid="repo-no-folder">
              <p>{L('Bu repo-nun sənin kompüterində qovluğu yoxdur.', 'This repo has no folder on your computer.')}</p>
              <button type="button" className="button button-accent" disabled={clone?.busy} onClick={() => ctx?.clone(data.tab, data.repo)} data-testid="repo-clone">
                {clone?.busy ? L('Klonlanır…', 'Cloning…') : L('Klonla', 'Clone')}
              </button>
              <button type="button" className="button" onClick={() => ctx?.openProject(data.tab)} data-testid="repo-choose">
                {L('Qovluğu özüm seçim', 'Choose the folder myself')}
              </button>
              {clone?.error && (
                <p className="repo-problem" data-testid="repo-clone-error">
                  {clone.error}
                </p>
              )}
            </div>
          )}

          {info && !noFolder && server && (
            <section className="repo-git" data-testid="repo-git">
              {status?.state === 'loading' && <p className="repo-dim">{L('git oxunur…', 'reading git…')}</p>}
              {status?.state === 'error' && (
                <p className={status.problem.kind === 'runner' ? 'repo-warn' : 'repo-problem'} data-testid="repo-git-problem">
                  {status.problem.message}
                </p>
              )}
              {git && (
                <div className="repo-state">
                  {git.base ? (
                    <span className="repo-sync" title={L(`${git.base.name} ilə müqayisədə`, `Against ${git.base.name}`)} data-testid="repo-sync">
                      <span className={git.base.ahead ? 'is-on' : ''}>
                        <ArrowUp size={11} />
                        {git.base.ahead}
                      </span>
                      <span className={git.base.behind ? 'is-on' : ''}>
                        <ArrowDown size={11} />
                        {git.base.behind}
                      </span>
                    </span>
                  ) : (
                    <span className="repo-dim">{L('upstream yoxdur', 'no upstream')}</span>
                  )}
                  <span className={files.length ? 'repo-dirty' : 'repo-dim'} data-testid="repo-dirty">
                    {files.length ? L(`${files.length}${git.files_truncated ? '+' : ''} dəyişiklik`, `${files.length}${git.files_truncated ? '+' : ''} changed`) : L('təmiz', 'clean')}
                  </span>
                  {git.runner && (
                    <span className="repo-dim repo-runner" title={L(`${git.runner} kompüterindəki klon`, `The clone on ${git.runner}`)} data-testid="repo-runner">
                      <Laptop size={11} />
                      {git.runner.split('/').pop()}
                    </span>
                  )}
                  {git.head && <code className="repo-head">{git.head}</code>}
                </div>
              )}
              {gh && (
                <div className="repo-gh" data-testid="repo-gh">
                  <span className={`gh-run repo-ci is-${runMark}`} data-state={runMark} title={lastRun ? `${lastRun.name ?? 'CI'} · ${lastRun.conclusion ?? lastRun.status ?? ''} · ${ago(lastRun.created_at)}` : L('CI işi yoxdur', 'No CI runs')} data-testid="repo-ci">
                    {runMark === 'ok' ? <CircleCheck size={12} /> : runMark === 'failed' ? <CircleX size={12} /> : <CircleDashed size={12} />}
                    {lastRun?.name ?? 'CI'}
                  </span>
                  <span className="repo-dim" data-testid="repo-pulls">
                    <GitPullRequest size={12} /> {gh.pulls.length}
                  </span>
                </div>
              )}
              {files.length > 0 && (
                <ul className="repo-files" data-testid="repo-files">
                  {(allFiles ? files : files.slice(0, FILES_SHOWN)).map((f) => (
                    <li key={f.path}>
                      <span className={`repo-mark is-${f.status}`}>{STATUS_MARK[f.status] ?? '·'}</span>
                      <button type="button" className="repo-link" onClick={() => f.status !== 'deleted' && ctx?.pinFile(id, f.path)} disabled={f.status === 'deleted'}>
                        {f.path}
                      </button>
                    </li>
                  ))}
                  {files.length > FILES_SHOWN && (
                    <li>
                      <button type="button" className="repo-more" onClick={() => setAllFiles((v) => !v)}>
                        {allFiles ? L('az göstər', 'show fewer') : L(`… daha ${files.length - FILES_SHOWN}`, `… ${files.length - FILES_SHOWN} more`)}
                      </button>
                    </li>
                  )}
                </ul>
              )}
              {recent.length > 0 && (
                <ul className="repo-commits" data-testid="repo-commits">
                  {recent.map((c) => (
                    <li key={c.hash}>
                      <code>{c.hash}</code>
                      <span className="repo-commit-subject" title={c.subject}>
                        {c.subject}
                      </span>
                      <span className="repo-dim">
                        {c.author} · {since(c.at_ms)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {info && !noFolder && (
            <section className="repo-files-tree">
              {top?.state === 'error' && <p className={top.problem.kind === 'runner' ? 'repo-warn' : 'repo-problem'}>{top.problem.message}</p>}
              <ul className="repo-tree" data-testid="repo-tree">
                {tree('', 0)}
              </ul>
            </section>
          )}
        </div>
      </div>
    </>
  )
}
