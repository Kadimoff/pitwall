import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, GitBranch, GitCommitHorizontal, RefreshCw, TriangleAlert, X } from 'lucide-react'
import { api, type CardChanges, type ChangedFile, type MemberInfo } from '../api'
import { L } from '../i18n'

/** How often an open panel asks again. */
export const CHANGES_POLL_MS = 5000

const STATUS: Record<ChangedFile['status'], { mark: string; az: string; en: string }> = {
  added: { mark: 'A', az: 'əlavə', en: 'added' },
  modified: { mark: 'M', az: 'dəyişib', en: 'modified' },
  deleted: { mark: 'D', az: 'silinib', en: 'deleted' },
  renamed: { mark: 'R', az: 'adı dəyişib', en: 'renamed' },
  untracked: { mark: '?', az: 'izlənmir', en: 'untracked' },
  conflict: { mark: '!', az: 'toqquşma', en: 'conflict' },
}

function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (s < 60) return L('indi', 'now')
  const m = Math.round(s / 60)
  if (m < 60) return L(`${m} dəq`, `${m} min`)
  const h = Math.round(m / 60)
  if (h < 48) return L(`${h} saat`, `${h} h`)
  return L(`${Math.round(h / 24)} gün`, `${Math.round(h / 24)} d`)
}

/**
 * What a card's terminal changed in its folder (D-020, T-171): its branch,
 * how far it is from the branch it came from, the files not committed and
 * its own commits. Read by the terminal's runner with git; it lies over the
 * card's screen and asks again every few seconds while open.
 */
export function ChangesPanel({ session, onClose, members = [] }: { session: string; onClose: () => void; members?: readonly MemberInfo[] }) {
  const [changes, setChanges] = useState<CardChanges | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const alive = useRef(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const next = await api.changes(session)
      if (!alive.current) return
      setChanges(next)
      setError(null)
    } catch (err) {
      if (alive.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (alive.current) setLoading(false)
    }
  }, [session])

  useEffect(() => {
    alive.current = true
    void load()
    const timer = window.setInterval(() => {
      if (!document.hidden) void load()
    }, CHANGES_POLL_MS)
    return () => {
      alive.current = false
      window.clearInterval(timer)
    }
  }, [load])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const base = changes?.base
  // Who else in the workspace changes a file: «Ömər · Frontend» (T-188).
  const who = (other: { card: string; owner: string | null }) => {
    const person = other.owner ? members.find((m) => m.name === other.owner)?.display || other.owner : null
    return person ? `${person} · ${other.card}` : other.card
  }
  const overlaps = changes?.overlaps ?? []
  const alsoBy = new Map(overlaps.map((o) => [o.path, o.others.map(who).join(', ')]))
  return (
    <section className="changes nodrag nowheel" data-testid="changes" aria-label={L('Dəyişikliklər', 'Changes')}>
      <header className="changes-head">
        <GitBranch size={13} aria-hidden />
        <span className="changes-branch" data-testid="changes-branch" title={changes?.path}>
          {changes ? (changes.branch ?? L(`ayrılmış HEAD ${changes.head ?? ''}`, `detached HEAD ${changes.head ?? ''}`)) : L('Dəyişikliklər', 'Changes')}
        </span>
        {base && (
          <span className="changes-base" data-testid="changes-base" title={L(`${base.name} ilə müqayisədə`, `Compared with ${base.name}`)}>
            <span className={base.ahead ? 'is-ahead' : ''}>
              <ArrowUp size={11} aria-hidden />
              {base.ahead}
            </span>
            <span className={base.behind ? 'is-behind' : ''}>
              <ArrowDown size={11} aria-hidden />
              {base.behind}
            </span>
            <span className="changes-base-name">{base.name}</span>
          </span>
        )}
        <span className="changes-tools">
          <button type="button" className={`icon-button${loading ? ' is-spinning' : ''}`} onClick={() => void load()} title={L('Yenilə', 'Refresh')} aria-label={L('Yenilə', 'Refresh')} data-testid="changes-refresh">
            <RefreshCw size={12} />
          </button>
          <button type="button" className="icon-button" onClick={onClose} title={L('Bağla', 'Close')} aria-label={L('Bağla', 'Close')} data-testid="changes-close">
            <X size={13} />
          </button>
        </span>
      </header>

      {error && (
        <p className="changes-error" data-testid="changes-error" role="status">
          {error}
        </p>
      )}
      {!changes && !error && <p className="changes-empty">{L('Oxunur…', 'Reading…')}</p>}

      {changes && (
        <div className="changes-body">
          {overlaps.length > 0 && (
            <div className="changes-overlap" data-testid="changes-overlap" role="status">
              <p className="changes-overlap-head">
                <TriangleAlert size={13} aria-hidden />
                {L('Bu fayllara workspace-də başqa kart da toxunur: kim nəyi dəyişir, razılaşın.', 'Other cards of the workspace change these files too: agree who changes what.')}
              </p>
              <ul>
                {overlaps.map((o) => (
                  <li key={o.path} data-testid="changes-overlap-file" data-path={o.path}>
                    <code>{o.path}</code> <span>{L(`${o.others.map(who).join(', ')} də dəyişir`, `also changed by ${o.others.map(who).join(', ')}`)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <h4 className="changes-title">
            {L('Commit olunmamış', 'Not committed')}
            <span className="changes-count">{changes.files.length}{changes.files_truncated ? '+' : ''}</span>
          </h4>
          {changes.files.length === 0 ? (
            <p className="changes-empty" data-testid="changes-clean">
              {L('Təmizdir: hər şey commit olunub.', 'Clean: everything is committed.')}
            </p>
          ) : (
            <ul className="changes-files">
              {changes.files.map((file) => {
                const status = STATUS[file.status] ?? STATUS.modified
                return (
                  <li key={file.path} className={`changes-file is-${file.status}`} data-testid="changes-file" data-path={file.path} data-status={file.status}>
                    <span className="changes-mark" title={L(status.az, status.en)}>
                      {status.mark}
                    </span>
                    <span className="changes-path" title={file.path}>
                      {file.path}
                    </span>
                    {alsoBy.has(file.path) && (
                      <span className="changes-also" title={L(`${alsoBy.get(file.path)} də dəyişir`, `also changed by ${alsoBy.get(file.path)}`)} data-testid="changes-also">
                        <TriangleAlert size={11} aria-hidden /> {alsoBy.get(file.path)}
                      </span>
                    )}
                    {file.staged && <span className="changes-staged">{L('hazır', 'staged')}</span>}
                    {file.added !== null && file.removed !== null && (
                      <span className="changes-lines">
                        <span className="is-plus">+{file.added}</span> <span className="is-minus">−{file.removed}</span>
                      </span>
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          <h4 className="changes-title">
            {changes.commits_own && base ? L(`${base.name}-dan sonrakı commit-lər`, `Commits since ${base.name}`) : L('Son commit-lər', 'Last commits')}
            <span className="changes-count">{changes.commits.length}</span>
          </h4>
          {changes.commits.length === 0 ? (
            <p className="changes-empty" data-testid="changes-no-commits">
              {changes.head ? L('Hələ öz commit-i yoxdur.', 'No commits of its own yet.') : L('Repo-da hələ commit yoxdur.', 'The repo has no commits yet.')}
            </p>
          ) : (
            <ul className="changes-commits">
              {changes.commits.map((commit) => (
                <li key={commit.hash} className="changes-commit" data-testid="changes-commit">
                  <GitCommitHorizontal size={12} aria-hidden />
                  <code className="changes-hash">{commit.hash}</code>
                  <span className="changes-subject" title={commit.subject}>
                    {commit.subject}
                  </span>
                  <span className="changes-meta" title={new Date(commit.at_ms).toLocaleString()}>
                    {commit.author} · {ago(commit.at_ms)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}
