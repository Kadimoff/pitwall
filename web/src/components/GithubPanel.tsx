import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, CircleCheck, CircleDashed, CircleX, ExternalLink, GitBranch, GitPullRequest, LayoutDashboard, Link2, Lock, Plus, RefreshCw, X } from 'lucide-react'
import { api, describe, type GithubRepo, type GithubRepoDetail, type GithubRepos, type GithubRun } from '../api'
import { L } from '../i18n'
import { GithubConnect } from './GithubConnect'
import { usePanelWidth } from './PanelResize'

/** How often the open panel looks at the repos it shows opened. */
export const GITHUB_POLL_MS = 90_000
/** Repos asked about at once: each is a few `gh` calls on the person's computer. */
const AT_ONCE = 3

/** «5 dəq əvvəl» for an ISO time. */
export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return ''
  const then = Date.parse(iso)
  if (Number.isNaN(then)) return ''
  const s = Math.max(0, Math.round((now - then) / 1000))
  if (s < 60) return L('indicə', 'just now')
  const m = Math.round(s / 60)
  if (m < 60) return L(`${m} dəq əvvəl`, `${m} min ago`)
  const h = Math.round(m / 60)
  if (h < 48) return L(`${h} saat əvvəl`, `${h} h ago`)
  const d = Math.round(h / 24)
  return L(`${d} gün əvvəl`, `${d} days ago`)
}

/** What a CI run came to, for its mark. */
export function runState(run: GithubRun | undefined): 'ok' | 'failed' | 'running' | 'none' {
  if (!run) return 'none'
  if (run.status && run.status !== 'completed') return 'running'
  if (run.conclusion === 'success') return 'ok'
  if (run.conclusion === 'skipped' || run.conclusion === 'neutral') return 'none'
  return 'failed'
}

function RunMark({ run }: { run: GithubRun | undefined }) {
  const state = runState(run)
  const title = run ? `${run.name ?? 'CI'} · ${run.branch ?? ''} · ${run.conclusion ?? run.status ?? ''} · ${ago(run.created_at)}` : L('CI işi yoxdur', 'No CI runs')
  const icon = state === 'ok' ? <CircleCheck size={13} /> : state === 'failed' ? <CircleX size={13} /> : <CircleDashed size={13} />
  return (
    <a className={`gh-run is-${state}`} href={run?.html_url ?? undefined} target="_blank" rel="noreferrer" title={title} data-testid="gh-run" data-state={state}>
      {icon}
    </a>
  )
}

type Props = {
  onClose: () => void
  /** Server mode: links a repo to the open workspace (its project, or another repo of it, T-190); null in local mode. */
  onLink: ((fullName: string) => void) | null
  /** Links the repo to the open workspace and puts its card on the board (D-024); null outside server mode. */
  onPlace?: ((fullName: string) => void) | null
  /** The open workspace's name, for the link button. */
  workspace: string
}

/**
 * The GitHub panel (D-023, D-025), each person's own: signing in; the repos
 * they watch, with each one's CI, open pull requests and last commits;
 * adding a repo by `owner/name`; and the list of their repos. Everything
 * comes from `gh` on their own computer: the token never leaves it.
 */
export function GithubPanel({ onClose, onLink, onPlace = null, workspace }: Props) {
  const { panelRef, style: widthStyle, handle } = usePanelWidth<HTMLElement>('pitwall.githubWidth', 460, () => 460, 'github-resize')
  const [watch, setWatch] = useState<string[] | null>(null)
  const [details, setDetails] = useState<Record<string, GithubRepoDetail | { error: string }>>({})
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [mine, setMine] = useState<GithubRepos | null>(null)
  const [mineError, setMineError] = useState('')
  const [error, setError] = useState('')
  const [adding, setAdding] = useState('')
  const [addError, setAddError] = useState('')
  const [busy, setBusy] = useState(false)
  const [filter, setFilter] = useState('')
  const [listOpen, setListOpen] = useState(false)
  const [, setTick] = useState(0)
  const watchRef = useRef(watch)
  watchRef.current = watch
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => void (alive.current = false)
  }, [])

  /** Asks about `names`, a few at a time. */
  const look = useCallback(async (names: readonly string[]) => {
    const queue = [...names]
    const one = async () => {
      for (let name = queue.shift(); name; name = queue.shift()) {
        const key = name
        const got = await api.githubRepo(key).then(
          (detail) => detail as GithubRepoDetail | { error: string },
          (err: unknown) => ({ error: describe(err) }),
        )
        if (alive.current) setDetails((now) => ({ ...now, [key.toLowerCase()]: got }))
      }
    }
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, one))
  }, [])

  const loadMine = useCallback(() => {
    setMineError('')
    api.githubRepos().then(
      (got) => {
        if (!alive.current) return
        setMine(got)
        // Freshly signed in, or nothing watched: the list is what one came for.
        if (got.login) setListOpen((open) => open || !watchRef.current?.length)
      },
      (err: unknown) => alive.current && setMineError(describe(err)),
    )
  }, [])

  const refresh = useCallback(() => {
    api.github().then(
      (got) => {
        if (!alive.current) return
        setWatch(got.watch)
        setError('')
        void look(got.watch)
      },
      (err: unknown) => alive.current && setError(describe(err)),
    )
    loadMine()
  }, [look, loadMine])

  useEffect(() => refresh(), [refresh])

  // The repos shown opened are looked at again now and then; the rest on «Yenilə».
  const openRef = useRef(open)
  openRef.current = open
  useEffect(() => {
    const timer = window.setInterval(() => {
      const opened = (watchRef.current ?? []).filter((n) => openRef.current[n.toLowerCase()])
      if (opened.length) void look(opened)
      setTick((t) => t + 1)
    }, GITHUB_POLL_MS)
    return () => window.clearInterval(timer)
  }, [look])

  const save = useCallback(async (next: string[]) => {
    const got = await api.githubWatch(next)
    if (alive.current) setWatch(got.watch)
    return got.watch
  }, [])

  const add = useCallback(
    async (name: string) => {
      const wanted = name.trim().replace(/^https:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '')
      if (!wanted) return
      if ((watch ?? []).some((w) => w.toLowerCase() === wanted.toLowerCase())) {
        setAddError(L('Bu repo artıq izlənir', 'Already watched'))
        return
      }
      setBusy(true)
      setAddError('')
      try {
        // GitHub says whether it is there and how it spells it.
        const detail = await api.githubRepo(wanted)
        const real = detail.repo.full_name ?? wanted
        setDetails((now) => ({ ...now, [real.toLowerCase()]: detail }))
        setOpen((now) => ({ ...now, [real.toLowerCase()]: true }))
        await save([...(watch ?? []), real])
        setAdding('')
      } catch (err) {
        setAddError(describe(err))
      } finally {
        if (alive.current) setBusy(false)
      }
    },
    [watch, save],
  )

  const remove = useCallback(
    async (name: string) => {
      try {
        await save((watch ?? []).filter((w) => w !== name))
      } catch (err) {
        setError(describe(err))
      }
    },
    [watch, save],
  )

  const watched = useMemo(() => new Set((watch ?? []).map((w) => w.toLowerCase())), [watch])
  const listed = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return (mine?.repos ?? []).filter((r) => r.full_name && (!q || r.full_name.toLowerCase().includes(q) || (r.description ?? '').toLowerCase().includes(q)))
  }, [mine, filter])

  const signedOut = !!mine && (!!mine.signed_out || !!mine.no_gh)

  return (
    <aside className="files github" aria-label="GitHub" data-testid="github" ref={panelRef} style={widthStyle}>
      {handle}
      <header className="mission-head">
        <GitBranch size={15} />
        <span className="mission-title">GitHub</span>
        {mine?.login && (
          <span className="mission-sub" data-testid="gh-login">
            @{mine.login}
          </span>
        )}
        <button type="button" className="icon-button" onClick={refresh} title={L('Yenilə', 'Refresh')} aria-label={L('Yenilə', 'Refresh')} data-testid="gh-refresh">
          <RefreshCw size={14} />
        </button>
        <button type="button" className="icon-button" onClick={onClose} title={L('Bağla', 'Close')} aria-label={L('Bağla', 'Close')} data-testid="gh-close">
          <X size={15} />
        </button>
      </header>
      <p className="notes-hint">
        {L(
          'Sənin kompüterindəki `gh` girişi ilə: token oradan çıxmır. Yalnız sən görürsən.',
          'Through the `gh` login on your computer: the token never leaves it. Only you see this.',
        )}
      </p>
      {error && (
        <p className="tasks-note tasks-error" data-testid="gh-error">
          {error}
        </p>
      )}

      {signedOut && <GithubConnect missing={!!mine.no_gh} os={mine.os} onDone={refresh} />}

      <form
        hidden={signedOut}
        className="gh-add"
        onSubmit={(event) => {
          event.preventDefault()
          void add(adding)
        }}
      >
        <input
          className="docs-search"
          value={adding}
          onChange={(event) => setAdding(event.target.value)}
          placeholder={L('owner/name — izləmək üçün repo', 'owner/name — a repo to watch')}
          aria-label={L('İzləmək üçün repo', 'A repo to watch')}
          spellCheck={false}
          data-testid="gh-add-name"
        />
        <button type="submit" className="button button-accent" disabled={busy || !adding.trim()} data-testid="gh-add">
          <Plus size={13} /> {busy ? L('Yoxlanır…', 'Checking…') : L('İzlə', 'Watch')}
        </button>
      </form>
      {addError && (
        <p className="tasks-note tasks-error gh-add-error" data-testid="gh-add-error">
          {addError}
        </p>
      )}

      <div className="gh-scroll" hidden={signedOut}>
        <h3 className="gh-section">{L('İzlədiklərim', 'Watching')}</h3>
        <ol className="gh-watch" data-testid="gh-watch">
          {watch === null && !error && <li className="tasks-note">{L('Yüklənir…', 'Loading…')}</li>}
          {watch !== null && watch.length === 0 && (
            <li className="notes-empty" data-testid="gh-watch-empty">
              {L('Hələ repo izləmirsən. Yuxarıda owner/name yaz və ya aşağıdakı siyahıdan seç.', 'You watch no repo yet. Type owner/name above, or pick one from the list below.')}
            </li>
          )}
          {(watch ?? []).map((name) => {
            const key = name.toLowerCase()
            const got = details[key]
            const detail = got && 'repo' in got ? got : null
            const opened = !!open[key]
            const pulls = detail?.pulls ?? []
            return (
              <li key={name} className="gh-repo" data-testid="gh-repo" data-repo={name}>
                <div className="gh-repo-head">
                  <button type="button" className="gh-fold" onClick={() => setOpen((now) => ({ ...now, [key]: !opened }))} aria-expanded={opened} title={opened ? L('Bük', 'Fold') : L('Aç', 'Open')} data-testid="gh-fold">
                    {opened ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  </button>
                  <RunMark run={detail?.runs[0]} />
                  <a className="gh-name" href={detail?.repo.html_url ?? `https://github.com/${name}`} target="_blank" rel="noreferrer" title={detail?.repo.description ?? name}>
                    {name}
                  </a>
                  {detail?.repo.private && <Lock size={11} className="gh-lock" aria-label={L('gizli', 'private')} />}
                  {pulls.length > 0 && (
                    <span className="gh-pulls" title={L(`${pulls.length} açıq PR`, `${pulls.length} open PRs`)} data-testid="gh-pulls">
                      <GitPullRequest size={11} /> {pulls.length}
                    </span>
                  )}
                  <span className="gh-when">{ago(detail?.repo.pushed_at)}</span>
                  {onLink && (
                    <button type="button" className="icon-button" onClick={() => onLink(name)} title={L(`«${workspace}» workspace-inə bağla`, `Link to the «${workspace}» workspace`)} aria-label={L('Workspace-ə bağla', 'Link to the workspace')} data-testid="gh-link">
                      <Link2 size={13} />
                    </button>
                  )}
                  {onPlace && (
                    <button type="button" className="icon-button" onClick={() => onPlace(name)} title={L(`Kanvaya qoy: «${workspace}»-ə bağlanır, repo kartı lövhədə olur`, `Put on the board: linked to «${workspace}», with its repo card`)} aria-label={L('Kanvaya qoy', 'Put on the board')} data-testid="gh-place">
                      <LayoutDashboard size={13} />
                    </button>
                  )}
                  <button type="button" className="icon-button" onClick={() => void remove(name)} title={L('İzləmədən çıxar', 'Stop watching')} aria-label={L('İzləmədən çıxar', 'Stop watching')} data-testid="gh-remove">
                    <X size={13} />
                  </button>
                </div>
                {got && 'error' in got && (
                  <p className="tasks-note tasks-error" data-testid="gh-repo-error">
                    {got.error}
                  </p>
                )}
                {opened && detail && (
                  <div className="gh-repo-body">
                    {detail.repo.default_branch && (
                      <span className="gh-branch">
                        <GitBranch size={11} /> {detail.repo.default_branch}
                      </span>
                    )}
                    {detail.runs.length > 0 && (
                      <ul className="gh-list" data-testid="gh-runs">
                        {detail.runs.slice(0, 3).map((run, i) => (
                          <li key={`${run.html_url}-${i}`}>
                            <RunMark run={run} />
                            <a href={run.html_url ?? undefined} target="_blank" rel="noreferrer">
                              {run.name}
                            </a>
                            <span className="gh-meta">
                              {run.branch} · {ago(run.created_at)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {pulls.length > 0 && (
                      <ul className="gh-list" data-testid="gh-pull-list">
                        {pulls.map((pull) => (
                          <li key={pull.number ?? pull.html_url}>
                            <GitPullRequest size={12} className="gh-pr-icon" />
                            <a href={pull.html_url ?? undefined} target="_blank" rel="noreferrer">
                              #{pull.number} {pull.title}
                            </a>
                            <span className="gh-meta">
                              {pull.author} · {pull.branch}
                              {pull.draft ? L(' · qaralama', ' · draft') : ''}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    <ul className="gh-list gh-commits" data-testid="gh-commits">
                      {detail.commits.map((commit) => (
                        <li key={commit.sha}>
                          <a className="gh-sha" href={commit.html_url ?? undefined} target="_blank" rel="noreferrer">
                            {commit.sha}
                          </a>
                          <span className="gh-message">{commit.message}</span>
                          <span className="gh-meta">
                            {commit.author} · {ago(commit.date)}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {detail.missing.length > 0 && <p className="gh-missing">{L(`GitHub vermədi: ${detail.missing.join(', ')}`, `GitHub did not give: ${detail.missing.join(', ')}`)}</p>}
                  </div>
                )}
              </li>
            )
          })}
        </ol>

        <h3 className="gh-section">
          <button type="button" className="gh-fold gh-section-fold" onClick={() => setListOpen(!listOpen)} aria-expanded={listOpen} data-testid="gh-mine-toggle">
            {listOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            {L('Bütün repo-larım', 'All my repos')}
            {mine && <span className="notes-count">{mine.repos.length}</span>}
          </button>
        </h3>
        {mineError && (
          <p className="tasks-note tasks-error" data-testid="gh-mine-error">
            {mineError}
          </p>
        )}
        {listOpen && (
          <>
            <input className="docs-search" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={L('Süz…', 'Filter…')} aria-label={L('Repo-ları süz', 'Filter the repos')} data-testid="gh-filter" />
            <ul className="gh-mine" data-testid="gh-mine">
              {mine === null && !mineError && <li className="tasks-note">{L('Yüklənir…', 'Loading…')}</li>}
              {listed.map((repo: GithubRepo) => {
                const name = repo.full_name ?? ''
                const already = watched.has(name.toLowerCase())
                return (
                  <li key={name} className="gh-mine-row" data-testid="gh-mine-row" data-repo={name}>
                    <span className="gh-name" title={repo.description ?? name}>
                      {name}
                    </span>
                    {repo.private && <Lock size={11} className="gh-lock" />}
                    {repo.archived && <span className="gh-tag">{L('arxiv', 'archived')}</span>}
                    <span className="gh-when">{ago(repo.pushed_at)}</span>
                    {repo.html_url && (
                      <a className="icon-button" href={repo.html_url} target="_blank" rel="noreferrer" title={L('GitHub-da aç', 'Open on GitHub')} aria-label={L('GitHub-da aç', 'Open on GitHub')}>
                        <ExternalLink size={12} />
                      </a>
                    )}
                    {onPlace && (
                      <button type="button" className="icon-button" onClick={() => onPlace(name)} title={L(`Kanvaya qoy: «${workspace}»-ə bağlanır, repo kartı lövhədə olur`, `Put on the board: linked to «${workspace}», with its repo card`)} aria-label={L('Kanvaya qoy', 'Put on the board')} data-testid="gh-mine-place">
                        <LayoutDashboard size={13} />
                      </button>
                    )}
                    <button type="button" className="icon-button" disabled={already || busy} onClick={() => void add(name)} title={already ? L('İzlənir', 'Watched') : L('İzlə', 'Watch')} aria-label={L('İzlə', 'Watch')} data-testid="gh-mine-watch">
                      <Plus size={13} />
                    </button>
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </div>
    </aside>
  )
}
