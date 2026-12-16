import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react'
import { Check, Lock, Plus, Trash2, X } from 'lucide-react'
import { GROUP_TINTS, NOTE_SIZES, checklistItems, isShape, type NoteNode, type NoteSize, type NoteVariant } from '../board'
import { useBoardApi } from '../boardApi'
import { useRenameRequest } from '../rename'
import { L } from '../i18n'

/** Notes just placed open in their editor. */
const fresh = new Set<string>()
export const editOnMount = (id: string) => fresh.add(id)

const SIZES: { id: NoteSize; label: string }[] = [
  { id: 's', label: 'S' },
  { id: 'm', label: 'M' },
  { id: 'l', label: 'L' },
  { id: 'xl', label: 'XL' },
]

/**
 * A note on the board: big free text, a sticky note or a checklist. Two
 * clicks edit its Markdown; when it is selected a small bar sets its colour,
 * its size (free text) or deletes it.
 */
export function NoteCard({ id, data, selected, height }: NodeProps<NoteNode>) {
  const board = useBoardApi()
  const box = useRef<HTMLDivElement>(null)

  // Text that no longer fits makes the note taller, never shorter.
  useLayoutEffect(() => {
    const root = box.current
    const inner = root?.querySelector<HTMLElement>('.note-body, .checklist-items')
    if (!root || !inner) return
    const missing = inner.scrollHeight - inner.clientHeight
    if (missing > 1) board.setNote(id, { grow: root.offsetHeight + missing })
  }, [board, id, data.text, data.size, height])
  const [editing, setEditing] = useState(() => fresh.has(id))
  useEffect(() => {
    fresh.delete(id)
  }, [id])
  const [draft, setDraft] = useState(data.text)
  const editor = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (!editing) return
    const area = editor.current
    if (!area) return
    area.focus()
    area.setSelectionRange(area.value.length, area.value.length)
  }, [editing])

  const open = () => {
    if (data.locked) return
    setDraft(data.text)
    setEditing(true)
  }
  useRenameRequest(id, open)
  const commit = () => {
    setEditing(false)
    const text = draft.replace(/\s+$/, '')
    // Free text with nothing in it is not worth keeping.
    if (!text.trim() && data.variant === 'text') board.close(id)
    else if (text !== data.text) board.setNote(id, { text })
  }
  const onEditorKey = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    event.stopPropagation()
    if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
      event.preventDefault()
      commit()
    }
  }

  const shape = isShape(data.variant)
  const tint = data.tint ?? (data.variant === 'sticky' ? '#efb45c' : shape ? '#4fb3d9' : undefined)
  const style = tint ? ({ '--note-tint': tint } as React.CSSProperties) : undefined

  return (
    <>
      <NodeResizer
        minWidth={120}
        minHeight={48}
        handleClassName="card-handle"
        lineClassName="card-line"
        isVisible={!data.locked && !editing}
      />
      {/* Arrows end on a note's edge; xyflow still wants a handle on each node. */}
      <Handle type="source" position={Position.Left} id="l" className="port note-port" isConnectable={false} />
      <Handle type="source" position={Position.Right} id="r" className="port note-port" isConnectable={false} />
      <div
        ref={box}
        className={`note note-${data.variant}${shape ? ' note-shape' : ''}${selected ? ' is-selected' : ''}${editing ? ' is-editing' : ''}`}
        style={style}
        data-testid="note"
        data-variant={data.variant}
        onDoubleClick={(event) => {
          if (!(event.target as HTMLElement).closest('button, input')) open()
        }}
      >
        {selected && !editing && !data.locked && (
          <NoteTools
            variant={data.variant}
            tint={data.tint}
            size={data.size ?? 'l'}
            onTint={(next) => board.setNote(id, { tint: next })}
            onSize={(next) => board.setNote(id, { size: next })}
            onDelete={() => board.close(id)}
          />
        )}
        {shape && <ShapeFrame variant={data.variant} />}
        {data.locked && (
          <span className="locked-mark note-lock" title={L('Kilidlidir: Laylar panelindən aç', 'Locked: unlock it in the Layers panel')} data-testid="locked-mark">
            <Lock size={11} />
          </span>
        )}
        {editing ? (
          <textarea
            ref={editor}
            className="note-editor nodrag nowheel nopan"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={onEditorKey}
            placeholder={PLACEHOLDER[data.variant]}
            spellCheck={false}
            aria-label={L('Qeydin mətni', "The note's text")}
            data-testid="note-editor"
            style={data.variant === 'text' ? { fontSize: NOTE_SIZES[data.size ?? 'l'] } : undefined}
          />
        ) : data.variant === 'checklist' ? (
          <Checklist id={id} text={data.text} locked={!!data.locked} />
        ) : (
          <div
            className={`note-body${data.text.trim() ? '' : ' is-empty'}${shape ? ' shape-label' : ''}`}
            style={data.variant === 'text' ? { fontSize: NOTE_SIZES[data.size ?? 'l'] } : undefined}
            data-testid="note-body"
          >
            {data.text.trim() ? data.text : PLACEHOLDER[data.variant]}
          </div>
        )}
      </div>
    </>
  )
}

const PLACEHOLDER: Record<NoteVariant, string> = {
  text: L('Mətn yaz…', 'Write text…'),
  sticky: L('Qeyd yaz… (iki klik)', 'Write a note… (double-click)'),
  checklist: L('# Başlıq\n- [ ] birinci iş\n- [ ] ikinci iş', '# Title\n- [ ] first thing\n- [ ] second thing'),
  rect: '',
  ellipse: '',
  diamond: '',
}

/** The outline of a shape, stretched to the node; the stroke keeps its width. */
function ShapeFrame({ variant }: { variant: NoteVariant }) {
  return (
    <svg className="shape-frame" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {variant === 'ellipse' ? (
        <ellipse cx="50" cy="50" rx="49" ry="49" vectorEffect="non-scaling-stroke" />
      ) : variant === 'diamond' ? (
        <polygon points="50,1 99,50 50,99 1,50" vectorEffect="non-scaling-stroke" />
      ) : (
        <rect x="0.5" y="0.5" width="99" height="99" rx="6" vectorEffect="non-scaling-stroke" />
      )}
    </svg>
  )
}

function NoteTools({ variant, tint, size, onTint, onSize, onDelete }: {
  variant: NoteNode['data']['variant']
  tint?: string
  size: NoteSize
  onTint: (tint: string | undefined) => void
  onSize: (size: NoteSize) => void
  onDelete: () => void
}) {
  return (
    <div className="note-tools nodrag" data-testid="note-tools" onDoubleClick={(event) => event.stopPropagation()}>
      {variant === 'text' && (
        <button type="button" className={`note-swatch is-plain${tint ? '' : ' is-on'}`} onClick={() => onTint(undefined)} title={L('Adi rəng', 'Plain colour')} data-testid="note-swatch-none" />
      )}
      {GROUP_TINTS.map((hex) => (
        <button
          key={hex}
          type="button"
          className={`note-swatch${tint === hex ? ' is-on' : ''}`}
          style={{ '--swatch': hex } as React.CSSProperties}
          onClick={() => onTint(hex)}
          title={hex}
          aria-label={L(`Rəng ${hex}`, `Colour ${hex}`)}
          data-testid={`note-swatch-${hex}`}
        />
      ))}
      {variant === 'text' && (
        <>
          <span className="note-tools-sep" />
          {SIZES.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`note-size${size === s.id ? ' is-on' : ''}`}
              onClick={() => onSize(s.id)}
              data-testid={`note-size-${s.id}`}
            >
              {s.label}
            </button>
          ))}
        </>
      )}
      <span className="note-tools-sep" />
      <button type="button" className="icon-button" onClick={onDelete} title={L('Sil', 'Delete')} aria-label={L('Qeydi sil', 'Delete the note')} data-testid="note-delete">
        <Trash2 size={13} />
      </button>
    </div>
  )
}

/** The items as boxes to tick; a field at the bottom adds one. */
function Checklist({ id, text, locked }: { id: string; text: string; locked: boolean }) {
  const board = useBoardApi()
  const [adding, setAdding] = useState('')
  const lines = text.split('\n')
  const items = checklistItems(text)
  const title = lines.find((line) => line.trim() && !/^\s*[-*]\s*\[[ xX]\]/.test(line))?.replace(/^\s*#+\s*/, '') ?? 'Checklist'
  const done = items.filter((item) => item.done).length

  const write = (next: string[]) => board.setNote(id, { text: next.join('\n').replace(/\s+$/, '') })
  const toggle = (line: number) => {
    const next = [...lines]
    next[line] = next[line].replace(/\[([ xX])\]/, (_, mark: string) => (mark === ' ' ? '[x]' : '[ ]'))
    write(next)
  }
  const remove = (line: number) => write(lines.filter((_, i) => i !== line))
  const add = () => {
    const item = adding.trim()
    if (!item) return
    write([...(text.trim() ? lines : []), `- [ ] ${item}`])
    setAdding('')
  }

  return (
    <div className="checklist">
      <div className="checklist-head">
        <span className="checklist-title">{title}</span>
        <span className={`checklist-count${items.length && done === items.length ? ' is-full' : ''}`} data-testid="checklist-count">
          {done}/{items.length}
        </span>
      </div>
      <div className="checklist-bar">
        <span style={{ width: items.length ? `${(done / items.length) * 100}%` : 0 }} />
      </div>
      <ul className="checklist-items nowheel">
        {items.map((item) => (
          <li key={item.line} className={`checklist-item${item.done ? ' is-done' : ''}`} data-testid="checklist-item">
            <button
              type="button"
              className="checklist-box nodrag"
              onClick={() => !locked && toggle(item.line)}
              aria-pressed={item.done}
              aria-label={item.done ? L(`${item.text}: edilməyib kimi işarələ`, `${item.text}: mark as not done`) : L(`${item.text}: edildi`, `${item.text}: done`)}
              data-testid="checklist-box"
            >
              {item.done && <Check size={11} strokeWidth={3} />}
            </button>
            <span className="checklist-text">{item.text}</span>
            {!locked && (
              <button type="button" className="checklist-remove nodrag" onClick={() => remove(item.line)} aria-label={L(`${item.text}: sil`, `${item.text}: delete`)} data-testid="checklist-remove">
                <X size={12} />
              </button>
            )}
          </li>
        ))}
      </ul>
      {!locked && (
        <label className="checklist-add nodrag">
          <Plus size={13} />
          <input
            value={adding}
            onChange={(event) => setAdding(event.target.value)}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === 'Enter') add()
              if (event.key === 'Escape') setAdding('')
            }}
            placeholder={L('Element əlavə et', 'Add an item')}
            aria-label={L('Yeni element', 'New item')}
            data-testid="checklist-add"
          />
        </label>
      )}
    </div>
  )
}
