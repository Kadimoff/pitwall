import { useEffect, useRef, useState } from 'react'
import { useReactFlow, useViewport } from '@xyflow/react'
import { BookOpen, BrushCleaning, FolderTree, Keyboard, LayoutGrid, Layers as LayersIcon, ListChecks, Map as MapIcon, Maximize, Minus, Plus, Radar } from 'lucide-react'
import { AGENTS, type AgentId } from '../agents'
import { WaitingBadge } from './MissionMap'

export function ZoomControls({ onFit }: { onFit: () => void }) {
  const { zoom } = useViewport()
  const flow = useReactFlow()
  return (
    <div className="zoom" aria-label="Zoom">
      <button type="button" className="icon-button" title="Hamısını göstər" aria-label="Hamısını göstər" onClick={onFit}>
        <Maximize size={14} />
      </button>
      <span className="zoom-sep" />
      <button type="button" className="icon-button" title="Kiçilt" aria-label="Kiçilt" onClick={() => flow.zoomOut({ duration: 150 })}>
        <Minus size={14} />
      </button>
      <button type="button" className="zoom-value" title="100%-ə qaytar" onClick={() => flow.zoomTo(1, { duration: 150 })} data-testid="zoom-value">
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" className="icon-button" title="Böyüt" aria-label="Böyüt" onClick={() => flow.zoomIn({ duration: 150 })}>
        <Plus size={14} />
      </button>
    </div>
  )
}

const SHORTCUTS: [string, string][] = [
  ['Təkər', 'lövhəni sürüşdür'],
  ['Ctrl + təkər', 'zoom'],
  ['Boş yerdən sürüklə', 'lövhəni tərpət'],
  ['Shift + sürüklə', 'bir neçə kartı seç'],
  ['Shift + klik', 'bir neçə kart qoy'],
  ['Esc', 'yerləşdirməni ləğv et'],
  ['Ctrl + Shift + C / V', 'terminalda kopyala / yapışdır'],
  ['Ad üzərində iki klik / F2', 'adı dəyiş'],
  ['Delete', 'seçiləni sil (canlı terminal: iki dəfə)'],
  ['Ctrl + A', 'hamısını seç'],
  ['Ctrl + Z / Ctrl + Shift + Z', 'geri al / təkrarla'],
  ['Ctrl + G', 'seçilmiş kartları qrupla'],
  ['N', 'növbəti səni gözləyən konsola keç'],
  ['V · T · P · E', 'seçim · son agent · qələm · pozan'],
  ['X', 'Missiya xəritəsini aç / bağla'],
  ['Ctrl + C / X / V', 'seçiləni kopyala / kəs / yapışdır'],
  ['Ctrl + D', 'seçiləni dublikat et'],
  ['Oxlar / Shift + oxlar', 'seçiləni 1 px / 10 px tərpət'],
]

type Side = 'tasks' | 'mission' | 'layers' | 'files' | 'docs'

export function RightToolbar({ onFit, onTidy, onAskClear, onClear, minimap, onMinimap, side, onSide, review, tab }: {
  onFit: () => void
  onTidy: () => void
  /** Says what «Lövhəni təmizlə» would take; false: nothing to take. */
  onAskClear: () => boolean
  /** Empties the workspace (after the second click). */
  onClear: () => void
  minimap: boolean
  onMinimap: () => void
  /** The panel open on the right side. */
  side: Side | null
  onSide: (which: Side) => void
  /** Tasks waiting for a person's review. */
  review: number
  /** The workspace whose waiting consoles the mission map's badge counts. */
  tab: string
}) {
  const [help, setHelp] = useState(false)
  // The first click on «Lövhəni təmizlə» only arms it, for a few seconds.
  const [clearArmed, setClearArmed] = useState(false)
  useEffect(() => {
    if (!clearArmed) return
    const timer = window.setTimeout(() => setClearArmed(false), 4000)
    return () => window.clearTimeout(timer)
  }, [clearArmed])
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!help) return
    const away = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setHelp(false)
    }
    window.addEventListener('mousedown', away)
    return () => window.removeEventListener('mousedown', away)
  }, [help])

  return (
    <div className="toolbar" ref={ref} aria-label="Alətlər">
      <button
        type="button"
        className={`icon-button${side === 'layers' ? ' is-on' : ''}`}
        title="Laylar"
        aria-label="Laylar"
        aria-pressed={side === 'layers'}
        onClick={() => onSide('layers')}
        data-testid="layers-toggle"
      >
        <LayersIcon size={16} />
      </button>
      <button
        type="button"
        className={`icon-button${side === 'files' ? ' is-on' : ''}`}
        title="Fayllar"
        aria-label="Fayllar"
        aria-pressed={side === 'files'}
        onClick={() => onSide('files')}
        data-testid="files-toggle"
      >
        <FolderTree size={16} />
      </button>
      <button
        type="button"
        className={`icon-button${side === 'docs' ? ' is-on' : ''}`}
        title="Sənədlər"
        aria-label="Sənədlər"
        aria-pressed={side === 'docs'}
        onClick={() => onSide('docs')}
        data-testid="docs-toggle"
      >
        <BookOpen size={16} />
      </button>
      <button
        type="button"
        className={`icon-button${side === 'tasks' ? ' is-on' : ''}`}
        title={review ? `Tapşırıqlar · ${review} review gözləyir` : 'Tapşırıqlar'}
        aria-label="Tapşırıqlar"
        aria-pressed={side === 'tasks'}
        onClick={() => onSide('tasks')}
        data-testid="tasks-toggle"
      >
        <ListChecks size={16} />
        {review > 0 && <span className="toolbar-badge">{review}</span>}
      </button>
      <button
        type="button"
        className={`icon-button${side === 'mission' ? ' is-on' : ''}`}
        title="Missiya xəritəsi"
        aria-label="Missiya xəritəsi"
        aria-pressed={side === 'mission'}
        onClick={() => onSide('mission')}
        data-testid="mission-toggle"
      >
        <Radar size={16} />
        <WaitingBadge tab={tab} />
      </button>
      <span className="toolbar-sep" />
      <button type="button" className="icon-button" title="Hamısını göstər" aria-label="Hamısını göstər" onClick={onFit}>
        <Maximize size={16} />
      </button>
      <button type="button" className="icon-button" title="Səliqəyə sal: kartları şəbəkəyə düz" aria-label="Səliqəyə sal" onClick={onTidy} data-testid="tidy">
        <LayoutGrid size={16} />
      </button>
      <button
        type="button"
        className={`icon-button clear-button${clearArmed ? ' is-armed' : ''}`}
        title={clearArmed ? 'Bir də bas: bu workspace təmizlənəcək' : 'Lövhəni təmizlə (iki klik; Ctrl+Z qaytarır)'}
        aria-label="Lövhəni təmizlə"
        onClick={() => {
          if (clearArmed) {
            setClearArmed(false)
            onClear()
          } else if (onAskClear()) setClearArmed(true)
        }}
        onBlur={() => setClearArmed(false)}
        data-testid="clear-board"
      >
        <BrushCleaning size={16} />
      </button>
      <button
        type="button"
        className={`icon-button${minimap ? ' is-on' : ''}`}
        title="Mini xəritə"
        aria-label="Mini xəritə"
        aria-pressed={minimap}
        onClick={onMinimap}
      >
        <MapIcon size={16} />
      </button>
      <button
        type="button"
        className={`icon-button${help ? ' is-on' : ''}`}
        title="Qısayollar"
        aria-label="Qısayollar"
        aria-expanded={help}
        onClick={() => setHelp(!help)}
      >
        <Keyboard size={16} />
      </button>
      {help && (
        <div
          className="popover shortcuts"
          role="dialog"
          aria-label="Qısayollar"
          // Centred on the toolbar and never taller than the screen between the top bar and the command bar (T-081).
          style={{ top: '50%', transform: 'translateY(-50%)', maxHeight: 'calc(100vh - 300px)', overflowY: 'auto' }}
        >
          <h3>Qısayollar</h3>
          <dl>
            {SHORTCUTS.map(([keys, what]) => (
              <div key={keys}>
                <dt>{keys}</dt>
                <dd>{what}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  )
}

export function EmptyState({ onQuick }: { onQuick: (agent: AgentId) => void }) {
  return (
    <div className="empty" data-testid="empty">
      <h2>Bu workspace boşdur</h2>
      <p>Soldan agent seç və lövhəyə klik et, ya da dərhal əlavə et:</p>
      <div className="empty-actions">
        {AGENTS.map((agent) => (
          <button key={agent.id} type="button" className="button" onClick={() => onQuick(agent.id)}>
            <span className="agent-badge" style={{ '--tint': agent.tint } as React.CSSProperties}>
              <agent.icon size={13} />
            </span>
            {agent.label}
          </button>
        ))}
      </div>
    </div>
  )
}

/** `leaving`: fading out, about to go. */
export type Toast = { id: number; text: string; kind: 'error' | 'info'; leaving?: boolean }

export function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: number) => void }) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast-${toast.kind}${toast.leaving ? ' is-leaving' : ''}`} data-testid="toast">
          <span>{toast.text}</span>
          <button type="button" className="icon-button" aria-label="Bağla" onClick={() => onDismiss(toast.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  )
}
