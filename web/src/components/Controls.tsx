import { useEffect, useRef, useState } from 'react'
import { useReactFlow, useViewport } from '@xyflow/react'
import { BookOpen, BrushCleaning, CalendarClock, FolderTree, GitBranch, Keyboard, LayoutGrid, Layers as LayersIcon, ListChecks, Map as MapIcon, Maximize, Minus, NotebookPen, Plus, Radar, WandSparkles } from 'lucide-react'
import { AGENTS, type AgentId } from '../agents'
import { WaitingBadge } from './MissionMap'
import { L } from '../i18n'

export function ZoomControls({ onFit }: { onFit: () => void }) {
  const { zoom } = useViewport()
  const flow = useReactFlow()
  return (
    <div className="zoom" aria-label="Zoom">
      <button type="button" className="icon-button" title={L('Hamısını göstər', 'Show everything')} aria-label={L('Hamısını göstər', 'Show everything')} onClick={onFit}>
        <Maximize size={14} />
      </button>
      <span className="zoom-sep" />
      <button type="button" className="icon-button" title={L('Kiçilt', 'Zoom out')} aria-label={L('Kiçilt', 'Zoom out')} onClick={() => flow.zoomOut({ duration: 150 })}>
        <Minus size={14} />
      </button>
      <button type="button" className="zoom-value" title={L('100%-ə qaytar', 'Back to 100%')} onClick={() => flow.zoomTo(1, { duration: 150 })} data-testid="zoom-value">
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" className="icon-button" title={L('Böyüt', 'Zoom in')} aria-label={L('Böyüt', 'Zoom in')} onClick={() => flow.zoomIn({ duration: 150 })}>
        <Plus size={14} />
      </button>
    </div>
  )
}

const SHORTCUTS: [string, string][] = [
  [L('Təkər', 'Wheel'), L('lövhəni sürüşdür', 'scroll the board')],
  [L('Ctrl + təkər', 'Ctrl + wheel'), 'zoom'],
  [L('Boş yerdən sürüklə', 'Drag on empty board'), L('lövhəni tərpət', 'move the board')],
  [L('Shift + sürüklə', 'Shift + drag'), L('bir neçə kartı seç', 'pick several cards')],
  [L('Shift + klik', 'Shift + click'), L('bir neçə kart qoy', 'place several cards')],
  ['Esc', L('yerləşdirməni ləğv et', 'cancel placing')],
  ['Ctrl + Shift + C / V', L('terminalda kopyala / yapışdır', 'copy / paste in a terminal')],
  [L('Ad üzərində iki klik / F2', 'Double-click a name / F2'), L('adı dəyiş', 'rename')],
  ['Delete', L('seçiləni sil (canlı terminal: iki dəfə)', 'delete the picked (a live terminal: twice)')],
  ['Ctrl + A', L('hamısını seç', 'pick all')],
  ['Ctrl + Z / Ctrl + Shift + Z', L('geri al / təkrarla', 'undo / redo')],
  ['Ctrl + G', L('seçilmiş kartları qrupla', 'group the picked cards')],
  ['N', L('növbəti səni gözləyən konsola keç', 'go to the next console waiting for you')],
  ['V · T · P · E', L('seçim · son agent · qələm · pozan', 'select · last agent · pen · eraser')],
  ['X', L('Missiya xəritəsini aç / bağla', 'open / close the mission map')],
  ['Ctrl + C / X / V', L('seçiləni kopyala / kəs / yapışdır', 'copy / cut / paste the picked')],
  ['Ctrl + D', L('seçiləni dublikat et', 'duplicate the picked')],
  [L('Oxlar / Shift + oxlar', 'Arrows / Shift + arrows'), L('seçiləni 1 px / 10 px tərpət', 'move the picked 1 px / 10 px')],
]

type Side = 'tasks' | 'mission' | 'layers' | 'files' | 'docs' | 'notes' | 'prompt' | 'cron' | 'github'

export function RightToolbar({ onFit, onTidy, onAskClear, onClear, minimap, onMinimap, side, onSide, review, tab, github = false, local = false }: {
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
  /** The GitHub panel (D-023, D-025): each person's own repos. */
  github?: boolean
  /** A board of one's own computer: «Prompt» (T-218) and «Cron» (T-219). */
  local?: boolean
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
    <div className="toolbar" ref={ref} aria-label={L('Alətlər', 'Tools')}>
      <button
        type="button"
        className={`icon-button${side === 'layers' ? ' is-on' : ''}`}
        title={L('Laylar', 'Layers')}
        aria-label={L('Laylar', 'Layers')}
        aria-pressed={side === 'layers'}
        onClick={() => onSide('layers')}
        data-testid="layers-toggle"
      >
        <LayersIcon size={16} />
      </button>
      <button
        type="button"
        className={`icon-button${side === 'files' ? ' is-on' : ''}`}
        title={L('Fayllar', 'Files')}
        aria-label={L('Fayllar', 'Files')}
        aria-pressed={side === 'files'}
        onClick={() => onSide('files')}
        data-testid="files-toggle"
      >
        <FolderTree size={16} />
      </button>
      <button
        type="button"
        className={`icon-button${side === 'docs' ? ' is-on' : ''}`}
        title={L('Sənədlər', 'Notes')}
        aria-label={L('Sənədlər', 'Notes')}
        aria-pressed={side === 'docs'}
        onClick={() => onSide('docs')}
        data-testid="docs-toggle"
      >
        <BookOpen size={16} />
      </button>
      <button
        type="button"
        className={`icon-button${side === 'notes' ? ' is-on' : ''}`}
        title={L('Qeydlər: workspace-in ortaq qeydləri', 'Shared notes of this workspace')}
        aria-label={L('Qeydlər', 'Shared notes')}
        aria-pressed={side === 'notes'}
        onClick={() => onSide('notes')}
        data-testid="notes-toggle"
      >
        <NotebookPen size={16} />
      </button>
      {local && (
        <button
          type="button"
          className={`icon-button${side === 'prompt' ? ' is-on' : ''}`}
          title={L('Peşəkar prompt: qısa fikirdən', 'Professional prompt, from a rough idea')}
          aria-label={L('Peşəkar prompt', 'Professional prompt')}
          aria-pressed={side === 'prompt'}
          onClick={() => onSide('prompt')}
          data-testid="prompt-toggle"
        >
          <WandSparkles size={16} />
        </button>
      )}
      {local && (
        <button
          type="button"
          className={`icon-button${side === 'cron' ? ' is-on' : ''}`}
          title={L('Cron: vaxtı gələndə işləyən işlər', 'Cron: jobs that run by the clock')}
          aria-label="Cron"
          aria-pressed={side === 'cron'}
          onClick={() => onSide('cron')}
          data-testid="cron-toggle"
        >
          <CalendarClock size={16} />
        </button>
      )}
      {github && (
        <button
          type="button"
          className={`icon-button${side === 'github' ? ' is-on' : ''}`}
          title={L('GitHub: repo-ların, CI, PR-lar (sənin gh girişinlə)', 'GitHub: your repos, CI, pull requests (through your gh login)')}
          aria-label="GitHub"
          aria-pressed={side === 'github'}
          onClick={() => onSide('github')}
          data-testid="github-toggle"
        >
          <GitBranch size={16} />
        </button>
      )}
      <button
        type="button"
        className={`icon-button${side === 'tasks' ? ' is-on' : ''}`}
        title={review ? L(`Tapşırıqlar · ${review} review gözləyir`, `Tasks · ${review} waiting for review`) : L('Tapşırıqlar', 'Tasks')}
        aria-label={L('Tapşırıqlar', 'Tasks')}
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
        title={L('Missiya xəritəsi', 'Mission map')}
        aria-label={L('Missiya xəritəsi', 'Mission map')}
        aria-pressed={side === 'mission'}
        onClick={() => onSide('mission')}
        data-testid="mission-toggle"
      >
        <Radar size={16} />
        <WaitingBadge tab={tab} />
      </button>
      <span className="toolbar-sep" />
      <button type="button" className="icon-button" title={L('Hamısını göstər', 'Show everything')} aria-label={L('Hamısını göstər', 'Show everything')} onClick={onFit}>
        <Maximize size={16} />
      </button>
      <button type="button" className="icon-button" title={L('Səliqəyə sal: kartları şəbəkəyə düz', 'Tidy: lay the cards out on a grid')} aria-label={L('Səliqəyə sal', 'Tidy')} onClick={onTidy} data-testid="tidy">
        <LayoutGrid size={16} />
      </button>
      <button
        type="button"
        className={`icon-button clear-button${clearArmed ? ' is-armed' : ''}`}
        title={clearArmed ? L('Bir də bas: bu workspace təmizlənəcək', 'Press again: this workspace is cleared') : L('Lövhəni təmizlə (iki klik; Ctrl+Z qaytarır)', 'Clear the board (two clicks; Ctrl+Z brings it back)')}
        aria-label={L('Lövhəni təmizlə', 'Clear the board')}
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
        title={L('Mini xəritə', 'Minimap')}
        aria-label={L('Mini xəritə', 'Minimap')}
        aria-pressed={minimap}
        onClick={onMinimap}
      >
        <MapIcon size={16} />
      </button>
      <button
        type="button"
        className={`icon-button${help ? ' is-on' : ''}`}
        title={L('Qısayollar', 'Shortcuts')}
        aria-label={L('Qısayollar', 'Shortcuts')}
        aria-expanded={help}
        onClick={() => setHelp(!help)}
      >
        <Keyboard size={16} />
      </button>
      {help && (
        <div
          className="popover shortcuts"
          role="dialog"
          aria-label={L('Qısayollar', 'Shortcuts')}
          // Centred on the toolbar and never taller than the screen between the top bar and the command bar (T-081).
          style={{ top: '50%', transform: 'translateY(-50%)', maxHeight: 'calc(100vh - 300px)', overflowY: 'auto' }}
        >
          <h3>{L('Qısayollar', 'Shortcuts')}</h3>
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
      <h2>{L('Bu workspace boşdur', 'This workspace is empty')}</h2>
      <p>{L('Soldan agent seç və lövhəyə klik et, ya da dərhal əlavə et:', 'Pick an agent on the left and click the board, or add one now:')}</p>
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
          <button type="button" className="icon-button" aria-label={L('Bağla', 'Close')} onClick={() => onDismiss(toast.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  )
}
