import { useCallback, useEffect, useState } from 'react'
import { ArrowUp, Folder, FolderGit2, FolderOpen, House, X } from 'lucide-react'
import { L } from '../i18n'
import { api, ApiError, describe, type DirListing, type ProjectInfo, type ProjectListing } from '../api'
import { OrchMark } from './TopBar'

function ago(ms?: number): string {
  if (!ms) return ''
  const minutes = Math.round((Date.now() - ms) / 60_000)
  if (minutes < 1) return L('indicə', 'just now')
  if (minutes < 60) return L(`${minutes} dəq əvvəl`, `${minutes} min ago`)
  const hours = Math.round(minutes / 60)
  if (hours < 24) return L(`${hours} saat əvvəl`, `${hours} h ago`)
  return L(`${Math.round(hours / 24)} gün əvvəl`, `${Math.round(hours / 24)} days ago`)
}

/**
 * The home screen (T-066): the repos the board works on. Open one, take one
 * off the list (its terminals end, after a confirm), or open a new folder.
 */
export function HomeScreen({
  listing,
  serverMode = false,
  onOpen,
  onClose,
  onBack,
}: {
  listing: ProjectListing | null
  serverMode?: boolean
  onOpen: (path: string) => Promise<void>
  onClose: (project: ProjectInfo) => Promise<void>
  onBack: () => void
}) {
  const [path, setPath] = useState('')
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [dirs, setDirs] = useState<DirListing | null>(null)
  const [dirsLoading, setDirsLoading] = useState(false)
  const [dirsError, setDirsError] = useState('')

  const browse = useCallback(async (target = '') => {
    setDirsLoading(true)
    setDirsError('')
    try {
      setDirs(await api.fsDirs(target))
    } catch (err) {
      setDirsError(describe(err))
    } finally {
      setDirsLoading(false)
    }
  }, [])

  useEffect(() => {
    if (serverMode) void browse('')
  }, [serverMode, browse])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onBack()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onBack])

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 400
          ? L('Belə qovluq yoxdur və ya yol tam deyil: tam yol yaz, məs. /home/sən/layihə.', 'No such folder, or the path is not full: write a full path, e.g. /home/you/project.')
          : describe(err),
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="home" role="dialog" aria-label={L('Layihələr', 'Projects')} data-testid="home">
      <div className="home-panel">
        <header className="home-head">
          <OrchMark />
          <div className="home-titles">
            <h1 className="home-title">{L('Layihələr', 'Projects')}</h1>
            <p className="home-sub">
              {L('Hər repo öz lövhəsi ilə açılır. Terminallar repo-nun qovluğunda başlayır.', "Each repo opens with its own board. Terminals start in the repo's folder.")}
            </p>
          </div>
          <button type="button" className="icon-button" onClick={onBack} title={L('Lövhəyə qayıt (Esc)', 'Back to the board (Esc)')} aria-label={L('Lövhəyə qayıt', 'Back to the board')} data-testid="home-back">
            <X size={16} />
          </button>
        </header>
        <ul className="home-list">
          {(listing?.projects ?? []).map((project) => {
            const current = project.path === listing?.current?.path
            return (
              <li key={project.path} className={`home-row${current ? ' is-current' : ''}`} data-testid="home-row" data-path={project.path}>
                <span className="home-icon">{project.home ? <House size={16} /> : <FolderGit2 size={16} />}</span>
                <span className="home-text">
                  <span className="home-name">
                    {project.name}
                    {current && <span className="home-badge">{L('açıq', 'open')}</span>}
                    {project.home && <span className="home-badge is-home">{L('ev', 'home')}</span>}
                  </span>
                  <span className="home-path">{project.path}</span>
                </span>
                {confirming === project.path ? (
                  <span className="home-confirm" key="confirm">
                    <span className="home-warn">{L('Lövhəsindəki terminallar bitəcək.', 'The terminals on its board will end.')}</span>
                    <button type="button" className="button" onClick={() => setConfirming(null)}>
                      {L('Ləğv et', 'Cancel')}
                    </button>
                    <button
                      type="button"
                      className="button button-danger"
                      disabled={busy}
                      onClick={() => void run(async () => {
                        await onClose(project)
                        setConfirming(null)
                      })}
                      data-testid="home-close-yes"
                    >
                      {L('Bağla', 'Close')}
                    </button>
                  </span>
                ) : (
                  <span className="home-actions" key="actions">
                    <span className="home-when">{ago(project.opened_ms)}</span>
                    {!project.home && (
                      <button type="button" className="button" onClick={() => setConfirming(project.path)} data-testid="home-close">
                        {L('Bağla', 'Close')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="button button-accent"
                      disabled={busy}
                      onClick={() => (current ? onBack() : void run(() => onOpen(project.path)))}
                      data-testid="home-open"
                    >
                      {current ? L('Lövhəyə qayıt', 'Back to the board') : L('Aç', 'Open')}
                    </button>
                  </span>
                )}
              </li>
            )
          })}
        </ul>
        <form
          className="home-add"
          onSubmit={(e) => {
            e.preventDefault()
            if (path.trim()) void run(() => onOpen(path.trim()))
          }}
        >
          <FolderOpen size={16} className="home-add-icon" />
          <input value={path} onChange={(e) => setPath(e.target.value)} placeholder={L('Başqa qovluq: tam yol, məs. /home/sən/layihə', 'Another folder: a full path, e.g. /home/you/project')} aria-label={L('Qovluğun tam yolu', "The folder's full path")} data-testid="home-path" />
          <button type="submit" className="button button-accent" disabled={busy || !path.trim()} data-testid="home-add">
            {L('Aç', 'Open')}
          </button>
        </form>
        {serverMode && (
          <div className="dir-picker" data-testid="dir-picker">
            <div className="dir-picker-head">
              <button
                type="button"
                className="button"
                disabled={dirsLoading || !dirs?.parent}
                onClick={() => dirs?.parent && void browse(dirs.parent)}
                data-testid="dir-up"
              >
                <ArrowUp size={13} /> {L('Yuxarı', 'Up')}
              </button>
              <code className="dir-picker-path" data-testid="dir-current-path">
                {dirs?.path || L('Ev qovluğu', 'Home folder')}
              </code>
              {dirs?.path && (
                <button
                  type="button"
                  className="button button-accent"
                  disabled={busy}
                  onClick={() => void run(() => onOpen(dirs.path))}
                  data-testid="dir-open-current"
                >
                  {L('Bu qovluğu aç', 'Open this folder')}
                </button>
              )}
            </div>
            {dirsError ? (
              <p className="home-error" data-testid="dir-error">
                {dirsError}
              </p>
            ) : (
              <ul className="dir-picker-list">
                {dirsLoading && <li className="dir-picker-empty">{L('Yüklənir…', 'Loading…')}</li>}
                {!dirsLoading && dirs && dirs.dirs.length === 0 && (
                  <li className="dir-picker-empty">{L('Alt qovluq yoxdur.', 'No subfolders.')}</li>
                )}
                {!dirsLoading &&
                  dirs?.dirs.map((d) => (
                    <li key={d.path} className="dir-picker-row" data-testid="dir-entry" data-path={d.path}>
                      <button type="button" className="dir-picker-nav" onClick={() => void browse(d.path)}>
                        {d.git ? <FolderGit2 size={14} className="dir-git-icon" /> : <Folder size={14} />}
                        <span className="dir-picker-name">{d.name}</span>
                        {d.git && (
                          <span className="home-badge is-git" data-testid="dir-git">
                            .git
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        className="button"
                        disabled={busy}
                        onClick={() => void run(() => onOpen(d.path))}
                        data-testid="dir-open"
                      >
                        {L('Aç', 'Open')}
                      </button>
                    </li>
                  ))}
              </ul>
            )}
          </div>
        )}
        {error && (
          <p className="home-error" data-testid="home-error">
            {error}
          </p>
        )}
      </div>
    </div>
  )
}
