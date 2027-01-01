import { useEffect, useRef, useState } from 'react'
import { Bookmark, Check, Copy, Send, Sparkles, Square, Trash2, WandSparkles, X } from 'lucide-react'
import { api, describe, type PromptKind } from '../api'
import { L } from '../i18n'
import { usePanelWidth } from './PanelResize'
import '../tools.css'

const KINDS: [PromptKind, string][] = [
  ['general', L('Ümumi', 'General')],
  ['code', L('Kod', 'Code')],
  ['bug', L('Xəta', 'Bug')],
  ['research', L('Araşdırma', 'Research')],
  ['design', L('Dizayn', 'Design')],
]
const MAX_DRAFT = 8000
const MAX_SAVED = 50
const WORK = 'pitwall.prompt'
const SAVED = 'pitwall.prompts'

type Work = { draft: string; kind: PromptKind; result: string }

function read<T>(key: string, otherwise: T): T {
  try {
    return (JSON.parse(window.localStorage.getItem(key) ?? 'null') as T) ?? otherwise
  } catch {
    return otherwise
  }
}

/** A saved prompt's name in the list: its first line, without the heading mark. */
const nameOf = (text: string) => (text.split('\n').find((line) => line.trim()) ?? '').replace(/^#+\s*/, '')

/**
 * «Prompt» (T-218): a rough idea becomes a professional prompt, written by the
 * person's own `claude`. Nothing is sent by itself: the person edits it, then
 * gives it to Main, copies it or keeps it. What is being worked on and the
 * kept ones stay in this browser.
 */
export function PromptPanel({ onMain, onClose }: { onMain: (text: string) => Promise<boolean>; onClose: () => void }) {
  const { panelRef, style: widthStyle, handle } = usePanelWidth<HTMLElement>('pitwall.promptWidth', 440, () => 440, 'prompt-resize')
  const [work, setWork] = useState<Work>(() => ({ draft: '', kind: 'general', result: '', ...read<Partial<Work>>(WORK, {}) }))
  const [saved, setSaved] = useState<string[]>(() => read<string[]>(SAVED, []))
  const [error, setError] = useState('')
  const [done, setDone] = useState<'copied' | 'saved' | null>(null)
  const [sending, setSending] = useState(false)
  const [writing, setWriting] = useState<AbortController | null>(null)
  const running = useRef<AbortController | null>(null)
  const { draft, kind, result } = work
  const change = (patch: Partial<Work>) => setWork((now) => ({ ...now, ...patch }))

  useEffect(() => window.localStorage.setItem(WORK, JSON.stringify(work)), [work])
  useEffect(() => window.localStorage.setItem(SAVED, JSON.stringify(saved)), [saved])
  useEffect(() => () => running.current?.abort(), [])
  useEffect(() => {
    if (!done) return
    const timer = window.setTimeout(() => setDone(null), 1600)
    return () => window.clearTimeout(timer)
  }, [done])

  const write = async () => {
    if (!draft.trim() || running.current) return
    const abort = new AbortController()
    running.current = abort
    setWriting(abort)
    setError('')
    try {
      const { prompt } = await api.writePrompt(draft, kind, abort.signal)
      change({ result: prompt })
    } catch (err) {
      if (!abort.signal.aborted) setError(describe(err))
    } finally {
      running.current = null
      setWriting(null)
    }
  }

  const give = async () => {
    setSending(true)
    try {
      await onMain(result.trim())
    } finally {
      setSending(false)
    }
  }

  const copy = () =>
    navigator.clipboard.writeText(result).then(
      () => setDone('copied'),
      () => setError(L('Kopyalamaq alınmadı: mətni seçib Ctrl+C bas', 'Could not copy: select the text and press Ctrl+C')),
    )

  return (
    <aside className="files tool-panel" aria-label={L('Peşəkar prompt', 'Professional prompt')} data-testid="prompt-panel" ref={panelRef} style={widthStyle}>
      {handle}
      <header className="mission-head">
        <WandSparkles size={15} />
        <span className="mission-title">{L('Peşəkar prompt', 'Professional prompt')}</span>
        <button type="button" className="icon-button" style={{ marginLeft: 'auto' }} onClick={onClose} title={L('Bağla', 'Close')} aria-label={L('Bağla', 'Close')} data-testid="prompt-close">
          <X size={15} />
        </button>
      </header>
      <div className="tool-body">
        <label className="tool-label">
          {L('Nə istəyirsən? Qısa, öz sözlərinlə yaz', 'What do you want? Briefly, in your own words')}
          <textarea
            className="tool-field"
            value={draft}
            maxLength={MAX_DRAFT}
            placeholder={L('məs. login səhifəsinə Google ilə giriş əlavə et', 'e.g. add sign-in with Google to the login page')}
            onChange={(e) => change({ draft: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                void write()
              }
            }}
            data-testid="prompt-draft"
          />
        </label>
        <div className="tool-picks" role="group" aria-label={L('İşin növü', 'Kind of work')}>
          {KINDS.map(([id, label]) => (
            <button key={id} type="button" className={`chip-button${kind === id ? ' is-on' : ''}`} aria-pressed={kind === id} onClick={() => change({ kind: id })} data-testid={`prompt-kind-${id}`}>
              {label}
            </button>
          ))}
        </div>
        <div className="tool-row">
          {writing ? (
            <button type="button" className="chip-button" onClick={() => writing.abort()} data-testid="prompt-stop">
              <Square size={11} fill="currentColor" /> {L('Dayandır', 'Stop')}
            </button>
          ) : (
            <button type="button" className="chip-button is-primary" disabled={!draft.trim()} onClick={() => void write()} title="Ctrl+Enter" data-testid="prompt-write">
              <Sparkles size={13} /> {result ? L('Yenidən hazırla', 'Write again') : L('Hazırla', 'Write')}
            </button>
          )}
          <p className="tool-hint" role="status">
            {writing ? L('Claude yazır…', 'Claude is writing…') : ''}
          </p>
        </div>
        {error && (
          <p className="tool-error" role="alert" data-testid="prompt-error">
            {error}
          </p>
        )}
        {result && (
          <>
            <label className="tool-label">
              {L('Hazır prompt: göndərməzdən əvvəl düzəldə bilərsən', 'The prompt: edit it before you send it')}
              <textarea className="tool-field is-result" value={result} onChange={(e) => change({ result: e.target.value })} data-testid="prompt-result" />
            </label>
            <div className="tool-row">
              <button type="button" className="chip-button is-primary" disabled={sending || !result.trim()} onClick={() => void give()} data-testid="prompt-main">
                <Send size={13} /> {L('Main-ə göndər', 'Send to Main')}
              </button>
              <button type="button" className={`chip-button${done === 'copied' ? ' is-done' : ''}`} onClick={() => void copy()} data-testid="prompt-copy">
                {done === 'copied' ? <Check size={13} /> : <Copy size={13} />} {done === 'copied' ? L('Kopyalandı', 'Copied') : L('Kopyala', 'Copy')}
              </button>
              <button
                type="button"
                className={`chip-button${done === 'saved' ? ' is-done' : ''}`}
                disabled={!result.trim()}
                onClick={() => {
                  setSaved((all) => [result, ...all.filter((text) => text !== result)].slice(0, MAX_SAVED))
                  setDone('saved')
                }}
                data-testid="prompt-save"
              >
                {done === 'saved' ? <Check size={13} /> : <Bookmark size={13} />} {done === 'saved' ? L('Saxlanıldı', 'Saved') : L('Saxla', 'Save')}
              </button>
            </div>
          </>
        )}
        {saved.length > 0 && (
          <>
            <h3 className="tool-heading">{L('Saxlanılanlar', 'Saved')}</h3>
            <ul className="tool-list">
              {saved.map((text) => (
                <li key={text} className="tool-item" data-testid="prompt-saved">
                  <button type="button" className="tool-item-open" onClick={() => change({ result: text })} title={text.slice(0, 400)}>
                    {nameOf(text)}
                  </button>
                  <button type="button" className="icon-button" onClick={() => setSaved((all) => all.filter((t) => t !== text))} title={L('Sil', 'Delete')} aria-label={L(`«${nameOf(text)}» promptunu sil`, `Delete the prompt «${nameOf(text)}»`)}>
                    <Trash2 size={13} />
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </aside>
  )
}
