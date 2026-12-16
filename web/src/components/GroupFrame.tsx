import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Check, CirclePlus, Lock, Ungroup } from 'lucide-react'
import { GROUP_TINTS, type GroupNode } from '../board'
import { isAlive, sessionPhase, useBoardApi, withLive } from '../boardApi'
import { useLives } from '../motion'
import { useRenameRequest } from '../rename'
import { L } from '../i18n'
import { capped } from '../limit'

/** The group's colour and role: the dot in its header opens this. */
function GroupStyle({ id, tint, role }: { id: string; tint?: string; role?: string }) {
  const board = useBoardApi()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent) => !rootRef.current?.contains(event.target as Node) && setOpen(false)
    window.addEventListener('mousedown', close, { capture: true })
    return () => window.removeEventListener('mousedown', close, { capture: true })
  }, [open])

  const saveRole = (value: string) => {
    const next = value.trim().slice(0, 24)
    if (next !== (role ?? '')) board.styleGroup(id, { role: next || undefined })
  }

  return (
    <span className="group-style nodrag" ref={rootRef}>
      <button
        type="button"
        className="group-dot-button"
        title={L('Rəng və rol', 'Colour and role')}
        aria-label={L('Qrupun rəngi və rolu', "The group's colour and role")}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        data-testid="group-style"
      >
        <span className="group-dot" />
      </button>
      {open && (
        <div className="group-style-pop" data-testid="group-style-pop">
          <div className="group-swatches" role="radiogroup" aria-label={L('Rəng', 'Colour')}>
            {GROUP_TINTS.map((color) => (
              <button
                key={color}
                type="button"
                role="radio"
                aria-checked={(tint ?? GROUP_TINTS[0]) === color}
                className="group-swatch"
                style={{ '--swatch': color } as React.CSSProperties}
                onClick={() => board.styleGroup(id, { tint: color === GROUP_TINTS[0] ? undefined : color })}
                data-testid={`group-swatch-${color.slice(1)}`}
              />
            ))}
          </div>
          <label className="group-role-field">
            <span>{L('Rol', 'Role')}</span>
            <input
              defaultValue={role ?? ''}
              {...capped(24)}
              placeholder={L('məs. frontend, review', 'e.g. frontend, review')}
              onBlur={(event) => saveRole(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  saveRole(event.currentTarget.value)
                  setOpen(false)
                }
                if (event.key === 'Escape') setOpen(false)
              }}
              data-testid="group-role-input"
            />
          </label>
        </div>
      )}
    </span>
  )
}

export function GroupFrame({ id, data, selected }: NodeProps<GroupNode>) {
  const board = useBoardApi()
  const [editing, setEditing] = useState(false)
  useRenameRequest(id, () => setEditing(true))
  const members = board.shape.members.get(id) ?? []
  const lives = useLives(members.map((card) => card.data.session))
  const phases = members.map((card, i) => withLive(sessionPhase(card.data.session, board), lives[i] ?? null))
  const alive = phases.filter(isAlive).length
  const working = phases.filter((p) => p === 'running').length
  const asking = phases.filter((p) => p === 'waiting').length
  const summary = [
    L(`${members.length} kart`, `${members.length} ${members.length === 1 ? 'card' : 'cards'}`),
    working ? L(`${working} işləyir`, `${working} working`) : '',
    asking ? L(`${asking} gözləyir`, `${asking} waiting`) : '',
    alive && !working && !asking ? L('hazır', 'ready') : '',
    members.length - alive ? L(`${members.length - alive} dayanıb`, `${members.length - alive} stopped`) : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const linkable = !!board.linking && board.linkingTab === data.tab
  const wired = linkable && !!board.shape.wired.get(board.linking!)?.groups.some((g) => g.group.id === id)
  const toggle = () => board.linking && board.toggleLink(board.linking, id)

  const commit = (value: string) => {
    setEditing(false)
    const name = value.trim()
    if (name && name !== data.name) board.rename(id, name)
  }
  const onNameKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') commit(event.currentTarget.value)
    if (event.key === 'Escape') setEditing(false)
  }

  return (
    <>
      <Handle type="source" position={Position.Left} id="l" className="port" />
      <Handle type="source" position={Position.Right} id="r" className="port" />
      <div
        className={`group${selected ? ' is-selected' : ''}${linkable ? ' is-linkable' : ''}${wired ? ' is-wired' : ''}`}
        style={data.tint ? ({ '--group-tint': data.tint } as React.CSSProperties) : undefined}
        data-testid="group"
        onClick={linkable ? toggle : undefined}
      >
        {linkable && (
          <button
            type="button"
            className={`group-link nodrag${wired ? ' is-wired' : ''}`}
            onClick={(event) => {
              event.stopPropagation()
              toggle()
            }}
            data-testid="group-link"
          >
            {wired ? <Check size={12} strokeWidth={2.6} /> : <CirclePlus size={12} />}
            {wired ? L('Qrup bağlıdır', 'Group wired') : L('Qrupu bağlamaq üçün klik et', 'Click to wire the group')}
          </button>
        )}
        <header className="group-head group-drag">
          <GroupStyle id={id} tint={data.tint} role={data.role} />
          {editing ? (
            <input
              className="card-name-input nodrag"
              defaultValue={data.name}
              autoFocus
              {...capped(40)}
              onBlur={(event) => commit(event.currentTarget.value)}
              onKeyDown={onNameKey}
              aria-label={L('Qrupun adı', "The group's name")}
            />
          ) : (
            <span className="group-name" title={L('Adını dəyişmək üçün iki dəfə klik et', 'Double-click to rename')} onDoubleClick={() => setEditing(true)}>
              {data.name}
            </span>
          )}
          {data.role && (
            <span className="group-role" data-testid="group-role">
              {data.role}
            </span>
          )}
          <span className="group-meta" data-testid="group-count">
            {summary}
          </span>
          {data.locked && (
            <span className="locked-mark" title={L('Kilidlidir: Laylar panelindən aç', 'Locked: unlock it in the Layers panel')} data-testid="locked-mark">
              <Lock size={11} />
            </span>
          )}
          <button
            type="button"
            className="icon-button nodrag"
            title={data.locked ? L('Kilidlidir: dağıtmaq üçün əvvəl kilidi aç', 'Locked: unlock it first to ungroup') : L('Qrupu dağıt', 'Ungroup')}
            aria-label={L('Qrupu dağıt', 'Ungroup')}
            onClick={() => board.ungroup(id)}
            disabled={data.locked}
          >
            <Ungroup size={14} />
          </button>
        </header>
      </div>
    </>
  )
}
