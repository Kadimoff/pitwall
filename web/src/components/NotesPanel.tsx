import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Download, List, NotebookPen, Send, Waypoints, X } from 'lucide-react'
import { api, describe, type NoteEntry, type NoteInfo } from '../api'
import type { Brain, BrainNode } from '../brain'
import { BrainGraph } from './BrainGraph'
import { NoteView } from '../markdown'
import { L } from '../i18n'
import { usePanelWidth } from './PanelResize'

/** How often the open panel asks for new entries. */
export const NOTES_POLL_MS = 3000

/** Whether an author is an agent (its token's name), not a person. */
const AGENT = /^(claude|agy|codex|opencode|gemini|cursor|qwen|aider|amp|goose|plan|rev)(@|$)/i

/** `2026-12-19 06:40 UTC` as the reader's local time, if it parses. */
export function localTime(at: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}) UTC$/.exec(at)
  if (!m) return at
  const when = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]))
  const today = new Date()
  const sameDay = when.toDateString() === today.toDateString()
  const time = when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return sameDay ? time : `${when.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`
}

/**
 * A workspace's shared notes (T-168): what its agents and people wrote, the
 * newest first, live. Agents write with the MCP tool `write_note` and read
 * with `read_notes`; a person writes here. A note is only added to, so
 * nothing anyone wrote is lost. The vault, with these notes, downloads as
 * a zip for Obsidian.
 */
export function NotesPanel({ workspace, name, onClose }: { workspace: string; name: string; onClose: () => void }) {
  const { panelRef, style: widthStyle, handle } = usePanelWidth<HTMLElement>('pitwall.notesWidth', 440, () => 440, 'notes-resize')
  const [notes, setNotes] = useState<NoteInfo[] | null>(null)
  const [entries, setEntries] = useState<NoteEntry[]>([])
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [only, setOnly] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ text: string; ok: boolean } | null>(null)
  // The brain (T-205): the notes as a graph, or as the feed.
  const [view, setView] = useState<'feed' | 'graph'>(() => (window.localStorage.getItem('pitwall.notesView') === 'graph' ? 'graph' : 'feed'))
  const [brain, setBrain] = useState<Brain | null>(null)
  useEffect(() => window.localStorage.setItem('pitwall.notesView', view), [view])
  const asked = useRef(0)
  const askedBrain = useRef(0)

  const load = useCallback(() => {
    if (view === 'graph') {
      const ask = ++askedBrain.current
      api.notesGraph(workspace).then(
        (got) => {
          if (ask === askedBrain.current) setBrain({ nodes: got.nodes, edges: got.edges })
        },
        (err: unknown) => {
          if (ask === askedBrain.current) setError(describe(err))
        },
      )
    }
    const ask = ++asked.current
    api.notes(workspace, query.trim() || undefined).then(
      (got) => {
        if (ask !== asked.current) return
        setNotes(got.notes)
        setEntries(got.entries)
        setError('')
      },
      (err: unknown) => {
        if (ask === asked.current) setError(describe(err))
      },
    )
  }, [workspace, query, view])

  useEffect(() => {
    load()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') load()
    }, NOTES_POLL_MS)
    return () => window.clearInterval(timer)
  }, [load])

  // Another workspace: start clean.
  useEffect(() => {
    setOnly(null)
    setStatus(null)
    setBrain(null)
  }, [workspace])

  const shown = useMemo(() => (only ? entries.filter((e) => e.note === only) : entries), [entries, only])
  const titleOf = useMemo(() => new Map((notes ?? []).map((n) => [n.title.toLowerCase(), n.title])), [notes])
  const linkTo = (target: string) => titleOf.get(target.split(/[|#]/)[0].trim().toLowerCase())

  /** A node of the brain opened: a note shows its entries; a task or a writer, the entries naming it; a note not written yet, the form to write it. */
  const openNode = (node: BrainNode) => {
    setView('feed')
    if (node.kind === 'note') {
      setQuery('')
      setOnly(node.label)
    } else if (node.kind === 'missing') {
      setOnly(null)
      setTitle(node.label)
      window.setTimeout(() => document.querySelector<HTMLTextAreaElement>('[data-testid=notes-new-text]')?.focus(), 0)
    } else {
      setOnly(null)
      setQuery(node.label)
    }
  }

  const send = async () => {
    const t = (title.trim() || only || '').trim()
    if (!t || !text.trim() || busy) return
    setBusy(true)
    setStatus(null)
    try {
      await api.addNote(workspace, t, text)
      setText('')
      setTitle('')
      setStatus({ text: L(`«${t}» qeydinə əlavə olundu`, `Added to «${t}»`), ok: true })
      load()
    } catch (err) {
      setStatus({ text: describe(err), ok: false })
    } finally {
      setBusy(false)
    }
  }

  return (
    <aside className="files notes" aria-label={L('Qeydlər', 'Shared notes')} data-testid="notes" ref={panelRef} style={widthStyle}>
      {handle}
      <header className="mission-head">
        <NotebookPen size={15} />
        <span className="mission-title">{L('Qeydlər', 'Shared notes')}</span>
        <span className="mission-sub" title={workspace}>{name}</span>
        <a
          className="icon-button"
          href="/api/vault.zip"
          download="pitwall-vault.zip"
          title={L('Vault-u Obsidian üçün endir (zip)', 'Download the vault for Obsidian (zip)')}
          aria-label={L('Vault-u endir', 'Download the vault')}
          data-testid="notes-zip"
        >
          <Download size={14} />
        </a>
        <button type="button" className="icon-button" onClick={onClose} title={L('Bağla', 'Close')} aria-label={L('Bağla', 'Close')} data-testid="notes-close">
          <X size={15} />
        </button>
      </header>
      <p className="notes-hint">
        {L(
          'Workspace-in beyni: agentlər işə başlamazdan əvvəl oxuyur (read_notes, read_note), bitirəndə yazır (write_note), [[Başlıq]] ilə qeydləri bağlayır. Qeydə yalnız əlavə olunur.',
          "The workspace's brain: agents read it before they start (read_notes, read_note), write when they finish (write_note) and link notes with [[Title]]. Notes are only ever added to.",
        )}
      </p>
      {error && <p className="tasks-note tasks-error" data-testid="notes-error">{error}</p>}
      <div className="notes-views" role="tablist" aria-label={L('Görünüş', 'View')}>
        <button type="button" role="tab" aria-selected={view === 'feed'} className={`notes-view${view === 'feed' ? ' is-on' : ''}`} onClick={() => setView('feed')} data-testid="notes-view-feed">
          <List size={13} />
          {L('Siyahı', 'Feed')}
        </button>
        <button type="button" role="tab" aria-selected={view === 'graph'} className={`notes-view${view === 'graph' ? ' is-on' : ''}`} onClick={() => setView('graph')} data-testid="notes-view-graph">
          <Waypoints size={13} />
          {L('Beyin', 'Brain')}
        </button>
      </div>
      <input
        className="docs-search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={L('Qeydlərdə axtar…', 'Search the notes…')}
        aria-label={L('Qeydlərdə axtar', 'Search the notes')}
        data-testid="notes-search"
      />
      {view === 'graph' && (brain ? <BrainGraph brain={brain} onOpen={openNode} highlight={query} /> : <p className="tasks-note">{L('Yüklənir…', 'Loading…')}</p>)}
      {view === 'feed' && notes && notes.length > 0 && (
        <div className="notes-titles" role="tablist" data-testid="notes-titles">
          <button type="button" role="tab" aria-selected={!only} className={`notes-title${only ? '' : ' is-on'}`} onClick={() => setOnly(null)}>
            {L('Hamısı', 'All')}
          </button>
          {notes.map((n) => (
            <button
              key={n.file}
              type="button"
              role="tab"
              aria-selected={only === n.title}
              className={`notes-title${only === n.title ? ' is-on' : ''}`}
              onClick={() => setOnly(only === n.title ? null : n.title)}
              data-testid="notes-title"
              data-title={n.title}
            >
              {n.title}
              <span className="notes-count">{n.entries}</span>
            </button>
          ))}
        </div>
      )}
      {view === 'feed' && (
      <ol className="notes-feed" data-testid="notes-feed">
        {notes === null && !error && <li className="tasks-note">{L('Yüklənir…', 'Loading…')}</li>}
        {notes !== null && shown.length === 0 && (
          <li className="notes-empty" data-testid="notes-empty">
            {query.trim()
              ? L('Bu sözlə qeyd yoxdur.', 'No note holds that.')
              : L('Hələ qeyd yoxdur. Agentlər işini bitirəndə bura yazacaq; sən də yaza bilərsən.', 'No notes yet. Agents write here when they finish; you can too.')}
          </li>
        )}
        {shown.map((e, i) => (
          <li key={`${e.note}-${e.at}-${e.author}-${i}`} className="notes-entry" data-testid="notes-entry" data-author={e.author}>
            <div className="notes-entry-head">
              <button type="button" className="notes-entry-note" onClick={() => setOnly(e.note)} title={L('Bu qeydin hamısı', 'All of this note')}>
                {e.note}
              </button>
              <span className={`notes-author${AGENT.test(e.author) ? ' is-agent' : ''}`}>{e.author}</span>
              <time className="notes-time" title={e.at}>{localTime(e.at)}</time>
            </div>
            <div className="notes-text">
              <NoteView
                text={e.text}
                exists={(target) => !!linkTo(target)}
                onLink={(target) => {
                  const t = linkTo(target)
                  if (t) setOnly(t)
                }}
              />
            </div>
          </li>
        ))}
      </ol>
      )}
      <form
        className="notes-form"
        onSubmit={(ev) => {
          ev.preventDefault()
          void send()
        }}
        data-testid="notes-form"
      >
        <input
          className="notes-form-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={only ? L(`Başlıq (boşdursa «${only}»)`, `Title (empty: «${only}»)`) : L('Başlıq, məs. «API qərarları»', 'Title, e.g. «API decisions»')}
          maxLength={120}
          list="notes-known-titles"
          aria-label={L('Başlıq', 'Title')}
          data-testid="notes-new-title"
        />
        <datalist id="notes-known-titles">
          {(notes ?? []).map((n) => (
            <option key={n.file} value={n.title} />
          ))}
        </datalist>
        <textarea
          className="notes-form-text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              void send()
            }
          }}
          placeholder={L('Komanda və agentlər nəyi bilməlidir? (Markdown, Ctrl+Enter)', 'What should the team and its agents know? (Markdown, Ctrl+Enter)')}
          rows={3}
          aria-label={L('Qeyd', 'Note')}
          data-testid="notes-new-text"
        />
        <div className="notes-form-row">
          {status && (
            <span className={`notes-status${status.ok ? '' : ' is-error'}`} role="status" data-testid="notes-status">
              {status.text}
            </span>
          )}
          <button type="submit" className="button button-accent" disabled={busy || !text.trim() || !(title.trim() || only)} data-testid="notes-send">
            <Send size={13} />
            {L('Əlavə et', 'Add')}
          </button>
        </div>
      </form>
    </aside>
  )
}
