import { useEffect, useState } from 'react'
import { FolderGit2, FolderOpen, House, X } from 'lucide-react'
import { ApiError, describe, type ProjectInfo, type ProjectListing } from '../api'
import { OrchMark } from './TopBar'

function ago(ms?: number): string {
  if (!ms) return ''
  const minutes = Math.round((Date.now() - ms) / 60_000)
  if (minutes < 1) return 'indicə'
  if (minutes < 60) return `${minutes} dəq əvvəl`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} saat əvvəl`
  return `${Math.round(hours / 24)} gün əvvəl`
}

/**
 * The home screen (T-066): the repos the board works on. Open one, take one
 * off the list (its terminals end, after a confirm), or open a new folder.
 */
export function HomeScreen({
  listing,
  onOpen,
  onClose,
  onBack,
}: {
  listing: ProjectListing | null
  onOpen: (path: string) => Promise<void>
  onClose: (project: ProjectInfo) => Promise<void>
  onBack: () => void
}) {
  const [path, setPath] = useState('')
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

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
          ? 'Belə qovluq yoxdur və ya yol tam deyil: tam yol yaz, məs. /home/sən/layihə.'
          : describe(err),
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="home" role="dialog" aria-label="Layihələr" data-testid="home">
      <div className="home-panel">
        <header className="home-head">
          <OrchMark />
          <div className="home-titles">
            <h1 className="home-title">Layihələr</h1>
            <p className="home-sub">Hər repo öz lövhəsi ilə açılır. Terminallar repo-nun qovluğunda başlayır.</p>
          </div>
          <button type="button" className="icon-button" onClick={onBack} title="Lövhəyə qayıt (Esc)" aria-label="Lövhəyə qayıt" data-testid="home-back">
            <X size={16} />
          </button>
        </header>
        <ul className="home-list">
          {(listing?.projects ?? []).map((project) => {
            const current = project.path === listing?.current.path
            return (
              <li key={project.path} className={`home-row${current ? ' is-current' : ''}`} data-testid="home-row" data-path={project.path}>
                <span className="home-icon">{project.home ? <House size={16} /> : <FolderGit2 size={16} />}</span>
                <span className="home-text">
                  <span className="home-name">
                    {project.name}
                    {current && <span className="home-badge">açıq</span>}
                    {project.home && <span className="home-badge is-home">ev</span>}
                  </span>
                  <span className="home-path">{project.path}</span>
                </span>
                {confirming === project.path ? (
                  <span className="home-confirm" key="confirm">
                    <span className="home-warn">Lövhəsindəki terminallar bitəcək.</span>
                    <button type="button" className="button" onClick={() => setConfirming(null)}>
                      Ləğv et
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
                      Bağla
                    </button>
                  </span>
                ) : (
                  <span className="home-actions" key="actions">
                    <span className="home-when">{ago(project.opened_ms)}</span>
                    {!project.home && (
                      <button type="button" className="button" onClick={() => setConfirming(project.path)} data-testid="home-close">
                        Bağla
                      </button>
                    )}
                    <button
                      type="button"
                      className="button button-accent"
                      disabled={busy}
                      onClick={() => (current ? onBack() : void run(() => onOpen(project.path)))}
                      data-testid="home-open"
                    >
                      {current ? 'Lövhəyə qayıt' : 'Aç'}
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
          <input value={path} onChange={(e) => setPath(e.target.value)} placeholder="Başqa qovluq: tam yol, məs. /home/sən/layihə" aria-label="Qovluğun tam yolu" data-testid="home-path" />
          <button type="submit" className="button button-accent" disabled={busy || !path.trim()} data-testid="home-add">
            Aç
          </button>
        </form>
        {error && (
          <p className="home-error" data-testid="home-error">
            {error}
          </p>
        )}
      </div>
    </div>
  )
}
