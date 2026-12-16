import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { BringToFront, ClipboardPaste, Copy, CopyPlus, Crown, Globe, Group, ImagePlus, Shapes, StickyNote, Trash, type LucideIcon } from 'lucide-react'
import type { AgentIcon } from '../logos'
import { L } from '../i18n'

/**
 * The right-click menus (T-074). On empty board a ring of round buttons
 * opens around the pointer; on a node, a short list. Both close on Escape,
 * on a click elsewhere, on a scroll, and once something is picked.
 */

export type RingAction = 'agent' | 'note' | 'image' | 'web' | 'shape' | 'paste' | 'group'
export type NodeAction = 'duplicate' | 'copy' | 'front' | 'main' | 'delete'

type Item<A> = { action: A; label: string; icon: AgentIcon | LucideIcon; off?: string }

/** Closes on Escape, on a press outside `box`, and on a wheel anywhere. */
function useDismiss(box: React.RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      close()
    }
    const onDown = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) close()
    }
    window.addEventListener('keydown', onKey, { capture: true })
    window.addEventListener('pointerdown', onDown, { capture: true })
    window.addEventListener('wheel', close, { capture: true, passive: true })
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('keydown', onKey, { capture: true })
      window.removeEventListener('pointerdown', onDown, { capture: true })
      window.removeEventListener('wheel', close, { capture: true })
      window.removeEventListener('blur', close)
    }
  }, [box, close])
}

const RADIUS = 66
const BUTTON = 42

/** The ring on empty board, centred on the pointer but kept on screen. */
export function RadialMenu(props: {
  x: number
  y: number
  agentLabel: string
  agentIcon: AgentIcon
  canPaste: boolean
  canGroup: boolean
  onPick: (action: RingAction, files?: File[]) => void
  onClose: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const files = useRef<HTMLInputElement>(null)
  const [hover, setHover] = useState<RingAction | null>(null)
  useDismiss(box, props.onClose)
  const items: Item<RingAction>[] = [
    { action: 'agent', label: props.agentLabel, icon: props.agentIcon },
    { action: 'note', label: L('Qeyd', 'Note'), icon: StickyNote },
    { action: 'image', label: L('Şəkil', 'Image'), icon: ImagePlus },
    { action: 'web', label: L('Veb', 'Web'), icon: Globe },
    { action: 'shape', label: L('Fiqur', 'Shape'), icon: Shapes },
    { action: 'paste', label: L('Yapışdır', 'Paste'), icon: ClipboardPaste, off: props.canPaste ? undefined : L('Əvvəl Ctrl+C ilə kopyala', 'Copy with Ctrl+C first') },
    { action: 'group', label: L('Qrup', 'Group'), icon: Group, off: props.canGroup ? undefined : L('Əvvəl kartları seç', 'Select cards first') },
  ]
  const reach = RADIUS + BUTTON / 2 + 8
  const cx = Math.min(Math.max(props.x, reach), window.innerWidth - reach)
  const cy = Math.min(Math.max(props.y, reach), window.innerHeight - reach - 24)
  const shown = items.find((item) => item.action === hover)
  return (
    <div ref={box} className="radial" style={{ left: cx, top: cy }} data-testid="radial-menu" role="menu" aria-label={L('Lövhə menyusu', 'Board menu')}>
      <div className="radial-hub" aria-hidden>
        <span className="radial-hub-label">{shown ? (shown.off ?? shown.label) : L('Əlavə et', 'Add')}</span>
      </div>
      {items.map((item, i) => {
        const angle = -Math.PI / 2 + (i * 2 * Math.PI) / items.length
        const Icon = item.icon
        const style = {
          '--dx': `${Math.round(Math.cos(angle) * RADIUS)}px`,
          '--dy': `${Math.round(Math.sin(angle) * RADIUS)}px`,
          '--delay': `${i * 18}ms`,
        } as CSSProperties
        return (
          <button
            key={item.action}
            type="button"
            role="menuitem"
            className="radial-item"
            style={style}
            data-testid="radial-item"
            data-action={item.action}
            disabled={!!item.off}
            aria-label={item.label}
            title={item.off ?? item.label}
            onPointerEnter={() => setHover(item.action)}
            onPointerLeave={() => setHover((h) => (h === item.action ? null : h))}
            onFocus={() => setHover(item.action)}
            onClick={() => (item.action === 'image' ? files.current?.click() : props.onPick(item.action))}
          >
            <Icon size={17} strokeWidth={1.8} />
          </button>
        )
      })}
      <input
        ref={files}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        multiple
        hidden
        data-testid="radial-image-input"
        onChange={(event) => {
          const picked = [...(event.target.files ?? [])]
          event.target.value = ''
          if (picked.length) props.onPick('image', picked)
        }}
      />
    </div>
  )
}

/** The list on a node. `canDelete` is false for a terminal that is running. */
export function NodeMenu(props: {
  x: number
  y: number
  name: string
  canDelete: boolean
  canMain: boolean
  isMain: boolean
  onPick: (action: NodeAction) => void
  onClose: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState({ x: props.x, y: props.y })
  useDismiss(box, props.onClose)
  // Kept on screen once its size is known.
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const { width, height } = el.getBoundingClientRect()
    setAt({ x: Math.min(props.x, window.innerWidth - width - 8), y: Math.min(props.y, window.innerHeight - height - 8) })
  }, [props.x, props.y])
  const items: (Item<NodeAction> & { keys?: string; danger?: boolean })[] = [
    { action: 'duplicate', label: L('Dublikat', 'Duplicate'), icon: CopyPlus, keys: 'Ctrl+D' },
    { action: 'copy', label: L('Kopyala', 'Copy'), icon: Copy, keys: 'Ctrl+C' },
    { action: 'front', label: L('Önə gətir', 'Bring to front'), icon: BringToFront },
    ...(props.canMain && !props.isMain ? [{ action: 'main' as const, label: L('Main et', 'Make Main'), icon: Crown }] : []),
    ...(props.canDelete ? [{ action: 'delete' as const, label: L('Sil', 'Delete'), icon: Trash, keys: 'Delete', danger: true }] : []),
  ]
  return (
    <div ref={box} className="node-menu" style={{ left: at.x, top: at.y }} data-testid="node-menu" role="menu" aria-label={L(`${props.name} menyusu`, `${props.name} menu`)}>
      <div className="node-menu-title">{props.name}</div>
      {items.map((item, i) => {
        const Icon = item.icon
        return (
          <button
            key={item.action}
            type="button"
            role="menuitem"
            className={`node-menu-item${item.danger ? ' is-danger' : ''}`}
            style={{ '--delay': `${i * 14}ms` } as CSSProperties}
            data-testid="node-menu-item"
            data-action={item.action}
            onClick={() => props.onPick(item.action)}
          >
            <Icon size={14} strokeWidth={1.8} />
            <span>{item.label}</span>
            {item.keys && <kbd>{item.keys}</kbd>}
          </button>
        )
      })}
    </div>
  )
}
