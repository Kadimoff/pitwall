import { useEffect, useRef, useState } from 'react'
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react'
import { ExternalLink, Globe, Lock, Plus, RotateCw, SquareTerminal, X } from 'lucide-react'
import { WEB_DEFAULT, WEB_TABS_MAX, webUrlProblem, type WebNode } from '../board'
import { useBoardApi } from '../boardApi'
import { L } from '../i18n'

/** Tiles just placed put the cursor in their address bar. */
const fresh = new Set<string>()
export const focusAddressOnMount = (id: string) => fresh.add(id)

const label = (raw: string) => {
  try {
    const url = new URL(raw)
    return `${url.host}${url.pathname === '/' ? '' : url.pathname}`
  } catch {
    return raw || L('boş', 'empty')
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
  // The terminal it previews (T-202): its localhost addresses open here.
  const source = data.from ? board.shape.terminals.find((t) => t.id === data.from) : undefined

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
    if (data.urls.length >= WEB_TABS_MAX) return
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
      {/* A wire from a terminal: the card shows that terminal's localhost (T-202). */}
      <Handle type="source" position={Position.Left} id="l" className="port" title={L('Terminala bağla: onun localhost-u burada açılır', "Wire to a terminal: its localhost opens here")} />
      <Handle type="source" position={Position.Right} id="r" className="port" title={L('Terminala bağla: onun localhost-u burada açılır', "Wire to a terminal: its localhost opens here")} />
      <div className={`card web${selected ? ' is-selected' : ''}`} data-testid="web" data-from={data.from}>
        <header className="card-head card-drag web-head">
          <span className="web-icon">
            <Globe size={13} />
          </span>
          {source && (
            <span
              className="web-from"
              title={L(`«${source.data.name}» terminalının localhost-u: yeni ünvanları burada tab kimi açılır`, `«${source.data.name}»'s localhost: its new addresses open here as tabs`)}
              data-testid="web-from"
            >
              <SquareTerminal size={11} />
              <span className="web-from-name">{source.data.name}</span>
            </span>
          )}
          <div className="web-tabs nodrag" role="tablist">
            {data.urls.map((u, i) => (
              <span key={i} className={`web-tab${i === data.active ? ' is-on' : ''}`} role="tab" aria-selected={i === data.active}>
                <button type="button" className="web-tab-name" onClick={() => board.setWeb(id, { active: i })} title={u} data-testid="web-tab">
                  {label(u)}
                </button>
                {data.urls.length > 1 && (
                  <button type="button" className="web-tab-close" onClick={() => closeTab(i)} aria-label={L(`${label(u)}: bağla`, `${label(u)}: close`)} data-testid="web-tab-close">
                    <X size={11} />
                  </button>
                )}
              </span>
            ))}
            {data.urls.length < WEB_TABS_MAX && (
              <button type="button" className="icon-button web-tab-add" onClick={addTab} title={L('Yeni tab', 'New tab')} aria-label={L('Yeni tab', 'New tab')} data-testid="web-tab-add">
                <Plus size={13} />
              </button>
            )}
          </div>
          {data.locked && (
            <span className="locked-mark" title={L('Kilidlidir: Laylar panelindən aç', 'Locked: unlock it in the Layers panel')} data-testid="locked-mark">
              <Lock size={11} />
            </span>
          )}
          <span className="card-actions nodrag">
            <button type="button" className="icon-button" onClick={() => setReloads((n) => n + 1)} title={L('Yenilə', 'Reload')} aria-label={L('Yenilə', 'Reload')} data-testid="web-reload">
              <RotateCw size={13} />
            </button>
            <a className="icon-button" href={problem ? undefined : url} target="_blank" rel="noreferrer noopener" title={L('Brauzerdə aç', 'Open in the browser')} aria-label={L('Brauzerdə aç', 'Open in the browser')}>
              <ExternalLink size={13} />
            </a>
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
            aria-label={L('Ünvan', 'Address')}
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
          {!selected && <div className="web-shield" title={L('Səhifə ilə işləmək üçün klik et', 'Click to use the page')} data-testid="web-shield" />}
        </div>
      </div>
    </>
  )
}
