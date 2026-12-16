import { useCallback, useEffect, useState } from 'react'
import { ChevronRight, FileCode2, FileText, Folder, FolderOpen, FolderTree, Lock, Pin, RotateCw, X } from 'lucide-react'
import { api, type FsListing, type FsText } from '../api'
import { languageOf, sizeLabel } from '../code'
import { CodeView } from './CodeView'
import { fileProblem } from './CodeCard'
import { L } from '../i18n'
import { usePanelWidth } from './PanelResize'

type Dir = { state: 'loading' } | { state: 'ready'; listing: FsListing } | { state: 'error'; message: string }
type Preview = { path: string } & ({ state: 'loading' } | { state: 'ready'; file: FsText } | { state: 'error'; message: string })

const OPEN_KEY = 'orch.files.open'

function storedOpen(): Set<string> {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(OPEN_KEY) ?? '[]')
    return new Set(Array.isArray(raw) ? raw.filter((p): p is string => typeof p === 'string') : [])
  } catch {
    return new Set()
  }
}

const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name)

/**
 * The project folder (where `orch serve` runs), read-only: a tree that opens
 * folder by folder, a coloured preview of the picked file, and «Lövhəyə sanc»
 * to pin it as a card. Files that look like secrets are listed with a lock
 * and never shown.
 */
export function FilesPanel({ focus, onPin, onClose }: { focus: { path: string } | null; onPin: (path: string) => void; onClose: () => void }) {
  // Its left edge widens it, remembered (S-122).
  const { panelRef, style: widthStyle, handle } = usePanelWidth<HTMLElement>('orch.filesWidth', 380, () => 380, 'files-resize')
  const [dirs, setDirs] = useState<Map<string, Dir>>(new Map())
  const [open, setOpen] = useState<Set<string>>(storedOpen)
  const [preview, setPreview] = useState<Preview | null>(null)

  useEffect(() => window.localStorage.setItem(OPEN_KEY, JSON.stringify([...open])), [open])

  const loadDir = useCallback((path: string) => {
    setDirs((map) => new Map(map).set(path, { state: 'loading' }))
    api.fsList(path).then(
      (listing) => setDirs((map) => new Map(map).set(path, { state: 'ready', listing })),
      (error) => setDirs((map) => new Map(map).set(path, { state: 'error', message: fileProblem(error) })),
    )
  }, [])

  const show = useCallback((path: string) => {
    setPreview({ path, state: 'loading' })
    api.fsRead(path).then(
      (file) => setPreview((now) => (now?.path === path ? { path, state: 'ready', file } : now)),
      (error) => setPreview((now) => (now?.path === path ? { path, state: 'error', message: fileProblem(error) } : now)),
    )
  }, [])

  // The root, and the folders left open last time.
  useEffect(() => {
    loadDir('')
    for (const path of storedOpen()) loadDir(path)
  }, [loadDir])

  // «Fayllar panelində aç» from a card: open its folders and show it.
  useEffect(() => {
    if (!focus) return
    const parts = focus.path.split('/').slice(0, -1)
    const parents = parts.map((_, i) => parts.slice(0, i + 1).join('/'))
    setOpen((now) => new Set([...now, ...parents]))
    for (const parent of parents) loadDir(parent)
    show(focus.path)
  }, [focus, loadDir, show])

  const toggle = (path: string) => {
    const next = new Set(open)
    if (next.has(path)) next.delete(path)
    else {
      next.add(path)
      if (!dirs.has(path) || dirs.get(path)?.state === 'error') loadDir(path)
    }
    setOpen(next)
  }

  const renderDir = (path: string, depth: number): React.ReactNode => {
    const dir = dirs.get(path)
    if (!dir || dir.state === 'loading') return <li className="files-note" style={{ paddingLeft: 12 + depth * 14 }}>{L('Yüklənir…', 'Loading…')}</li>
    if (dir.state === 'error') return <li className="files-note is-error" style={{ paddingLeft: 12 + depth * 14 }}>{dir.message}</li>
    if (dir.listing.entries.length === 0) return <li className="files-note" style={{ paddingLeft: 12 + depth * 14 }}>{L('Boş qovluq', 'Empty folder')}</li>
    return (
      <>
        {dir.listing.entries.map((entry) => {
          const full = join(path, entry.name)
          const isOpen = entry.dir && open.has(full)
          const Icon = entry.dir ? (isOpen ? FolderOpen : Folder) : entry.secret ? Lock : languageOf(entry.name) ? FileCode2 : FileText
          return (
            <li key={full} className="files-li">
              <button
                type="button"
                className={`files-row${preview?.path === full ? ' is-on' : ''}${entry.secret ? ' is-secret' : ''}`}
                style={{ paddingLeft: 8 + depth * 14 }}
                onClick={() => (entry.dir ? toggle(full) : show(full))}
                onDoubleClick={() => !entry.dir && !entry.secret && onPin(full)}
                title={entry.secret ? L(`${full}: sirr ola bilər, göstərilmir`, `${full}: may hold a secret, not shown`) : full}
                data-testid="files-row"
                data-path={full}
              >
                <ChevronRight size={12} className={`files-chevron${entry.dir ? '' : ' is-none'}${isOpen ? ' is-open' : ''}`} />
                <Icon size={13} className={`files-icon${entry.dir ? ' is-dir' : ''}`} />
                <span className="files-name">{entry.name}</span>
                {entry.size !== undefined && <span className="files-size">{sizeLabel(entry.size)}</span>}
              </button>
              {isOpen && <ul className="files-ul">{renderDir(full, depth + 1)}</ul>}
            </li>
          )
        })}
        {dir.listing.truncated && <li className="files-note" style={{ paddingLeft: 12 + depth * 14 }}>{L('… daha çox fayl var', '… more files')}</li>}
      </>
    )
  }

  const canPin = preview?.state === 'ready' && !preview.file.binary

  return (
    <aside className="files" aria-label={L('Fayllar', 'Files')} data-testid="files" ref={panelRef} style={widthStyle}>
      {handle}
      <header className="mission-head">
        <FolderTree size={15} />
        <span className="mission-title">{L('Fayllar', 'Files')}</span>
        <span className="mission-sub">{L('yalnız oxumaq üçün', 'read-only')}</span>
        <button
          type="button"
          className="icon-button"
          onClick={() => {
            loadDir('')
            for (const path of open) loadDir(path)
          }}
          title={L('Yenilə', 'Reload')}
          aria-label={L('Yenilə', 'Reload')}
          data-testid="files-refresh"
        >
          <RotateCw size={13} />
        </button>
        <button type="button" className="icon-button" onClick={onClose} title={L('Bağla', 'Close')} aria-label={L('Bağla', 'Close')}>
          <X size={15} />
        </button>
      </header>
      <ul className="files-tree files-ul" data-testid="files-tree">
        {renderDir('', 0)}
      </ul>
      {preview && (
        <section className="files-preview" data-testid="files-preview">
          <header className="files-preview-head">
            <span className="files-preview-path" title={preview.path}>
              {preview.path}
            </span>
            {preview.state === 'ready' && <span className="files-size">{sizeLabel(preview.file.size)}</span>}
            <button
              type="button"
              className="files-pin"
              onClick={() => onPin(preview.path)}
              disabled={!canPin}
              title={L('Faylı lövhəyə kart kimi sanc', 'Pin the file to the board as a card')}
              data-testid="files-pin"
            >
              <Pin size={12} /> {L('Lövhəyə sanc', 'Pin to the board')}
            </button>
            <button type="button" className="icon-button" onClick={() => setPreview(null)} title={L('Ön baxışı bağla', 'Close the preview')} aria-label={L('Ön baxışı bağla', 'Close the preview')}>
              <X size={13} />
            </button>
          </header>
          <div className="files-preview-body">
            {preview.state === 'loading' && <div className="code-loading" />}
            {preview.state === 'error' && (
              <p className="code-problem" data-testid="files-problem">
                {preview.message}
              </p>
            )}
            {preview.state === 'ready' &&
              (preview.file.binary ? (
                <p className="code-problem">{L('İkili fayl: mətn kimi göstərilmir.', 'A binary file: not shown as text.')}</p>
              ) : (
                <CodeView text={preview.file.text} path={preview.path} />
              ))}
          </div>
        </section>
      )}
    </aside>
  )
}
