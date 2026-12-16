import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Copy, CornerDownLeft, Download, X } from 'lucide-react'
import { asMarkdown, fileName } from '../output'
import { L } from '../i18n'

/**
 * The output viewer (T-075): an agent's last answer as plain text, to read
 * whole, copy, keep as a Markdown file, or answer from here.
 */
export function OutputViewer(props: { name: string; text: string; onReply: (text: string) => void; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  const [reply, setReply] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  const lines = props.text ? props.text.split('\n').length : 0

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      props.onClose()
    }
    window.addEventListener('keydown', onKey, { capture: true })
    panel.current?.focus()
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [props])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1600)
    return () => window.clearTimeout(timer)
  }, [copied])

  const copy = () => {
    void navigator.clipboard
      ?.writeText(props.text)
      .then(() => setCopied(true))
      .catch(() => undefined)
  }

  const save = () => {
    const url = URL.createObjectURL(new Blob([asMarkdown(props.name, props.text)], { type: 'text/markdown' }))
    const link = document.createElement('a')
    link.href = url
    link.download = fileName(props.name)
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const send = () => {
    const text = reply.trim()
    if (text) props.onReply(text)
  }

  return createPortal(
    <div
      className="output-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) props.onClose()
      }}
    >
      <div ref={panel} className="output-viewer" role="dialog" aria-label={L(`${props.name}: çıxış`, `${props.name}: output`)} tabIndex={-1} data-testid="output-viewer">
        <header className="output-head">
          <div className="output-title">
            <strong>{props.name}</strong>
            <span>
              {L(`çıxış · ${lines} sətir`, `output · ${lines} lines`)}
            </span>
          </div>
          <button type="button" className="icon-button" onClick={props.onClose} aria-label={L('Bağla', 'Close')} title={L('Bağla (Esc)', 'Close (Esc)')}>
            <X size={15} />
          </button>
        </header>
        <pre className="output-text" data-testid="output-text">
          {props.text || L('Son göndərişdən sonra çıxış yoxdur.', 'No output since the last send.')}
        </pre>
        <footer className="output-foot">
          <div className="output-actions">
            <button type="button" className="button" onClick={copy} data-testid="output-copy">
              {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? L('Kopyalandı', 'Copied') : L('Kopyala', 'Copy')}
            </button>
            <button type="button" className="button" onClick={save} data-testid="output-save">
              <Download size={13} /> .md saxla
            </button>
          </div>
          <div className="output-reply">
            <textarea
              value={reply}
              onChange={(event) => setReply(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault()
                  send()
                }
              }}
              placeholder={L(`${props.name}-ə cavab yaz…`, `Reply to ${props.name}…`)}
              rows={2}
              data-testid="output-reply"
            />
            <button type="button" className="button button-accent" onClick={send} disabled={!reply.trim()} data-testid="output-send" title={L('Göndər (Ctrl+Enter)', 'Send (Ctrl+Enter)')}>
              <CornerDownLeft size={13} /> {L('Cavab ver', 'Reply')}
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  )
}
