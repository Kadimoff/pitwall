import { useEffect, useRef, useState } from 'react'
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react'
import { ExternalLink, Globe, Lock, Plus, RotateCw, X } from 'lucide-react'
import { WEB_DEFAULT, webUrlProblem, type WebNode } from '../board'
import { useBoardApi } from '../boardApi'

/** Tiles just placed put the cursor in their address bar. */
const fresh = new Set<string>()
export const focusAddressOnMount = (id: string) => fresh.add(id)

const label = (raw: string) => {
  try {
    const url = new URL(raw)
    return `${url.host}${url.pathname === '/' ? '' : url.pathname}`
  } catch {
    return raw || 'boş'
  }
}

/**
 * A web page on the board: a `localhost` preview or any http(s) page, in
 * tabs. Until it is selected a clear sheet lies over the page, so the board
 * can still be dragged and zoomed across it; selected, the page takes the
 * pointer. The board's own origin is never shown: its scripts could drive
 * the board's API.
 */
export function WebCard({ id, data, selected }: NodeProps<WebNode>) {
  const board = useBoardApi()
  const [reloads, setReloads] = useState(0)
  const [draft, setDraft] = useState<string | null>(null)
  const address = useRef<HTMLInputElement>(null)
  const url = data.urls[data.active] ?? ''
  const problem = webUrlProblem(url, window.location.origin)

  useEffect(() => {
    if (!fresh.delete(id)) return
    setDraft(url)
    window.setTimeout(() => address.current?.select(), 0)
  }, [id, url])

  const go = (raw: string) => {
    let next = raw.trim()
    // `localhost:3000` is a host and port, `javascript:…` a scheme: only the first gets http://.
    if (next && !/^[a-z][a-z0-9+.-]*:(\/\/|(?!\d))/i.test(next)) next = `http://${next}`
    setDraft(null)
    if (!next || next === url) return
    board.setWeb(id, { urls: data.urls.map((u, i) => (i === data.active ? next : u)) })
  }
  const addTab = () => {
    if (data.urls.length >= 8) return
    board.setWeb(id, { urls: [...data.urls, WEB_DEFAULT.url], active: data.urls.length })
    setDraft(WEB_DEFAULT.url)
    window.setTimeout(() => address.current?.select(), 0)
  }
  const closeTab = (index: number) => {
    if (data.urls.length <= 1) return
    const urls = data.urls.filter((_, i) => i !== index)
    board.setWeb(id, { urls, active: Math.min(urls.length - 1, index < data.active ? data.active - 1 : data.active) })
  }

  return (
    <>
      <NodeResizer minWidth={320} minHeight={220} handleClassName="card-handle" lineClassName="card-line" isVisible={!data.locked} />
      <Handle type="source" position={Position.Left} id="l" className="port note-port" isConnectable={false} />
      <Handle type="source" position={Position.Right} id="r" className="port note-port" isConnectable={false} />
      <div className={`card web${selected ? ' is-selected' : ''}`} data-testid="web">
        <header className="card-head card-drag web-head">
          <span className="web-icon">
            <Globe size={13} />
          </span>
          <div className="web-tabs nodrag" role="tablist">
            {data.urls.map((u, i) => (
              <span key={i} className={`web-tab${i === data.active ? ' is-on' : ''}`} role="tab" aria-selected={i === data.active}>
                <button type="button" className="web-tab-name" onClick={() => board.setWeb(id, { active: i })} title={u} data-testid="web-tab">
                  {label(u)}
                </button>
                {data.urls.length > 1 && (
                  <button type="button" className="web-tab-close" onClick={() => closeTab(i)} aria-label={`${label(u)}: bağla`} data-testid="web-tab-close">
                    <X size={11} />
                  </button>
                )}
              </span>
            ))}
            {data.urls.length < 8 && (
              <button type="button" className="icon-button web-tab-add" onClick={addTab} title="Yeni tab" aria-label="Yeni tab" data-testid="web-tab-add">
                <Plus size={13} />
              </button>
            )}
          </div>
          {data.locked && (
            <span className="locked-mark" title="Kilidlidir: Laylar panelindən aç" data-testid="locked-mark">
              <Lock size={11} />
            </span>
          )}
          <span className="card-actions nodrag">
            <button type="button" className="icon-button" onClick={() => setReloads((n) => n + 1)} title="Yenilə" aria-label="Yenilə" data-testid="web-reload">
              <RotateCw size={13} />
            </button>
            <a className="icon-button" href={problem ? undefined : url} target="_blank" rel="noreferrer noopener" title="Brauzerdə aç" aria-label="Brauzerdə aç">
              <ExternalLink size={13} />
            </a>
            <button
              type="button"
              className="icon-button"
              onClick={() => board.close(id)}
              disabled={data.locked}
              title={data.locked ? 'Kilidlidir: bağlamaq üçün əvvəl kilidi aç' : 'Bağla'}
              aria-label="Bağla"
            >
              <X size={15} />
            </button>
          </span>
        </header>
        <form
          className="web-address nodrag"
          onSubmit={(event) => {
            event.preventDefault()
            go(draft ?? url)
          }}
        >
          <input
            ref={address}
            value={draft ?? url}
            onFocus={() => setDraft(draft ?? url)}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => setDraft(null)}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === 'Escape') {
                setDraft(null)
                event.currentTarget.blur()
              }
            }}
            spellCheck={false}
            aria-label="Ünvan"
            data-testid="web-address"
          />
        </form>
        <div className={`web-body nodrag${selected ? ' nowheel' : ''}`}>
          {problem ? (
            <p className="web-problem" data-testid="web-problem">
              {problem}
            </p>
          ) : (
            <iframe
              key={`${url}#${reloads}`}
              src={url}
              title={label(url)}
              sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-modals allow-downloads"
              referrerPolicy="no-referrer"
              data-testid="web-frame"
            />
          )}
          {!selected && <div className="web-shield" title="Səhifə ilə işləmək üçün klik et" data-testid="web-shield" />}
        </div>
      </div>
    </>
  )
}
