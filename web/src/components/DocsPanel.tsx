import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, BookOpen, ChevronRight, FileText, Folder, FolderOpen, Lock, Pencil, RotateCw, Save, Send, X } from 'lucide-react'
import { ApiError, api, describe, type DocNote, type DocText } from '../api'
import { NoteView, splitFrontmatter } from '../markdown'
import { L } from '../i18n'
import { usePanelWidth } from './PanelResize'

/** A note's name as [[links]] write it: the file name without `.md`. */
const nameOf = (path: string) => path.replace(/\.md$/i, '').split('/').pop() ?? path

type Tree = { folders: Map<string, Tree>; notes: DocNote[] }

function treeOf(notes: readonly DocNote[]): Tree {
  const root: Tree = { folders: new Map(), notes: [] }
  for (const note of notes) {
    const parts = note.path.split('/')
    let at = root
    for (const part of parts.slice(0, -1)) {
      if (!at.folders.has(part)) at.folders.set(part, { folders: new Map(), notes: [] })
      at = at.folders.get(part) as Tree
    }
    at.notes.push(note)
  }
  return root
}

/** A note's facts as one line for a console: no frontmatter, headings or list marks. */
export function factsOf(text: string): string {
  return splitFrontmatter(text)
    .body.split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !/^-{3,}$/.test(line))
    .map((line) => line.replace(/^([-*]|\d+\.)\s+(\[[ xX]\]\s+)?/, '').replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, '$2'))
    .join('; ')
    .slice(0, 2000)
}

/**
 * The vault's Markdown notes (T-052): a tree with a search, the picked note
 * rendered, [[links]] between notes with «Geri», and editing with Ctrl+S.
 * A save names the version it started from, so a change made meanwhile is
 * never overwritten; the tasks and journal, kept by the server, are read-only.
 */
export function DocsPanel({ onClose, onPush }: { onClose: () => void; onPush: (text: string) => Promise<string> }) {
  // Its left edge widens it, remembered (S-122).
  const { panelRef, style: widthStyle, handle } = usePanelWidth<HTMLElement>('orch.docsWidth', 460, () => 460, 'docs-resize')
  const [notes, setNotes] = useState<DocNote[] | null>(null)
  const [off, setOff] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [note, setNote] = useState<DocText | null>(null)
  const [back, setBack] = useState<string[]>([])
  const [draft, setDraft] = useState<string | null>(null)
  const [status, setStatus] = useState<{ text: string; kind: 'ok' | 'error' | 'conflict' } | null>(null)

  const load = useCallback(() => {
    api.docs().then(
      (list) => {
        setNotes(list.notes)
        setOff(!!list.off)
      },
      (err: unknown) => setError(describe(err)),
    )
  }, [])
  useEffect(load, [load])

  const byName = useMemo(() => {
    const map = new Map<string, string>()
    for (const n of notes ?? []) {
      map.set(n.path.replace(/\.md$/i, '').toLowerCase(), n.path)
      if (!map.has(nameOf(n.path).toLowerCase())) map.set(nameOf(n.path).toLowerCase(), n.path)
    }
    return map
  }, [notes])
  const resolve = (target: string) => byName.get(target.trim().toLowerCase())

  const show = useCallback(async (path: string, from?: string) => {
    setStatus(null)
    setDraft(null)
    try {
      setNote(await api.note(path))
      if (from) setBack((b) => [...b, from])
    } catch (err) {
      setStatus({ text: describe(err), kind: 'error' })
    }
  }, [])

  const save = useCallback(async () => {
    if (!note || draft === null) return
    try {
      const saved = await api.saveNote(note.path, draft, note.version)
      setNote({ ...note, text: draft, version: saved.version })
      setDraft(null)
      setStatus({ text: L('Saxlanıldı', 'Saved'), kind: 'ok' })
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setStatus({ text: L('Qeyd sən redaktə edərkən dəyişib; saxlanmadı.', 'The note changed while you edited it; not saved.'), kind: 'conflict' })
      else setStatus({ text: describe(err), kind: 'error' })
    }
  }, [note, draft])

  const keys = (event: React.KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      void save()
    }
    if (event.key === 'Escape') event.stopPropagation()
  }

  const toggle = (path: string) =>
    setOpen((o) => {
      const next = new Set(o)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })

  const row = (n: DocNote) => (
    <li key={n.path}>
      <button type="button" className={`files-row${note?.path === n.path ? ' is-picked' : ''}`} onClick={() => void show(n.path)} title={n.path} data-testid="doc-row" data-path={n.path}>
        <FileText size={13} />
        <span className="files-name">{nameOf(n.path)}</span>
        {n.readonly && <Lock size={11} className="docs-lock" />}
      </button>
    </li>
  )
  const folder = (tree: Tree, at: string): React.ReactNode[] => [
    ...[...tree.folders.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, sub]) => {
        const path = at ? `${at}/${name}` : name
        const isOpen = open.has(path)
        return (
          <li key={path}>
            <button type="button" className="files-row" onClick={() => toggle(path)} aria-expanded={isOpen} data-testid="doc-folder">
              <ChevronRight size={12} className={`files-chevron${isOpen ? ' is-open' : ''}`} />
              {isOpen ? <FolderOpen size={13} /> : <Folder size={13} />}
              <span className="files-name">{name}</span>
            </button>
            {isOpen && <ul className="files-ul files-sub">{folder(sub, path)}</ul>}
          </li>
        )
      }),
    ...tree.notes.map(row),
  ]

  const found = query.trim() ? (notes ?? []).filter((n) => n.path.toLowerCase().includes(query.trim().toLowerCase())) : null
  const parts = note ? splitFrontmatter(note.text) : null

  return (
    <aside className="files docs" aria-label={L('Sənədlər', 'Notes')} data-testid="docs" ref={panelRef} style={widthStyle}>
      {handle}
      <header className="mission-head">
        <BookOpen size={15} />
        <span className="mission-title">{L('Sənədlər', 'Notes')}</span>
        <span className="mission-sub">vault</span>
        <button type="button" className="icon-button" onClick={load} title={L('Yenilə', 'Reload')} aria-label={L('Yenilə', 'Reload')} data-testid="docs-refresh">
          <RotateCw size={13} />
        </button>
        <button type="button" className="icon-button" onClick={onClose} title={L('Bağla', 'Close')} aria-label={L('Bağla', 'Close')}>
          <X size={15} />
        </button>
      </header>
      {off && (
        <p className="tasks-note">
          {L('Bu server vault olmadan işləyir: başlatmaq üçün', 'This server runs without a vault: start it with')} <code>pitwall serve --local</code>
          {L(' işlət.', '.')}
        </p>
      )}
      {error && <p className="tasks-note tasks-error">{error}</p>}
      <input className="docs-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={L('Qeyd axtar…', 'Find a note…')} aria-label={L('Qeyd axtar', 'Find a note')} data-testid="docs-search" />
      <ul className="files-tree files-ul docs-tree" data-testid="docs-tree">
        {notes === null && !error ? <li className="tasks-note">{L('Yüklənir…', 'Loading…')}</li> : found ? found.map(row) : folder(treeOf(notes ?? []), '')}
      </ul>
      {note && parts && (
        <section className="docs-note" data-testid="doc-note" data-path={note.path}>
          <div className="docs-bar">
            {back.length > 0 && (
              <button type="button" className="icon-button" title={L('Geri', 'Back')} aria-label={L('Geri', 'Back')} onClick={() => {
                const prev = back[back.length - 1]
                setBack((b) => b.slice(0, -1))
                void show(prev)
              }} data-testid="doc-back">
                <ArrowLeft size={14} />
              </button>
            )}
            <span className="docs-title">{nameOf(note.path)}</span>
            {draft === null && (
              <button
                type="button"
                className="icon-button"
                title={L('Faktları lövhədə seçilmiş konsollara göndər', 'Send the facts to the consoles selected on the board')}
                aria-label={L('Konsollara göndər', 'Send to the consoles')}
                onClick={async () => {
                  const facts = factsOf(note.text)
                  if (!facts) return setStatus({ text: L('Qeyddə göndəriləcək fakt yoxdur', 'The note has no facts to send'), kind: 'error' })
                  const problem = await onPush(`[${L('Pitwall yaddaş', 'Pitwall memory')} · ${nameOf(note.path)}]: ${facts}`)
                  setStatus(problem ? { text: problem, kind: 'error' } : { text: L('Seçilmiş konsollara göndərildi', 'Sent to the selected consoles'), kind: 'ok' })
                }}
                data-testid="doc-push"
              >
                <Send size={13} />
              </button>
            )}
            {note.readonly ? (
              <span className="docs-ro" title={L('Bu qovluğu server yazır', 'The server writes this folder')} data-testid="doc-readonly">
                <Lock size={11} /> {L('yalnız oxunur', 'read-only')}
              </span>
            ) : draft === null ? (
              <button type="button" className="icon-button" title={L('Redaktə et', 'Edit')} aria-label={L('Redaktə et', 'Edit')} onClick={() => setDraft(note.text)} data-testid="doc-edit">
                <Pencil size={13} />
              </button>
            ) : (
              <button type="button" className="icon-button" title={L('Saxla (Ctrl+S)', 'Save (Ctrl+S)')} aria-label={L('Saxla', 'Save')} onClick={() => void save()} data-testid="doc-save">
                <Save size={13} />
              </button>
            )}
          </div>
          {status && (
            <p className={`docs-status is-${status.kind}`} data-testid="doc-status">
              {status.text}
              {status.kind === 'conflict' && (
                <button type="button" className="chip-button" onClick={() => void show(note.path)} data-testid="doc-reload">
                  {L('Yenidən yüklə', 'Load again')}
                </button>
              )}
            </p>
          )}
          {draft !== null ? (
            <textarea className="docs-editor" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={keys} spellCheck={false} autoFocus data-testid="doc-editor" />
          ) : (
            <div className="docs-body">
              {parts.meta.length > 0 && (
                <div className="docs-meta">
                  {parts.meta.map(([k, v]) => (
                    <span key={k} className="task-ws">
                      {k}: {v}
                    </span>
                  ))}
                </div>
              )}
              <NoteView text={parts.body} exists={(t) => !!resolve(t)} onLink={(t) => {
                const path = resolve(t)
                if (path) void show(path, note.path)
              }} />
            </div>
          )}
        </section>
      )}
    </aside>
  )
}
