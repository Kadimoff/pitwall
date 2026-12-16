import { useState } from 'react'
import { Circle, Diamond, Eye, EyeOff, FileCode2, Globe, Image as ImageIcon, Layers as LayersIcon, ListTodo, Lock, LockOpen, PenLine, Square, SquareDashed, StickyNote, Type, Workflow, X } from 'lucide-react'
import { agentOf, useCatalog } from '../agents'
import { isCode, isGroup, isImage, isInk, isNote, isOrchestrator, isTerminal, isWeb, type BoardNode, type GroupNode, type OrchestratorNode, type TerminalNode } from '../board'
import { useBoardApi } from '../boardApi'
import { L } from '../i18n'
import { usePanelWidth } from './PanelResize'
import { capped } from '../limit'

type Row = { node: BoardNode; depth: 0 | 1; underOff: boolean }

/**
 * Every node of the workspace in board order, a group with its cards under
 * it: hide or show, lock or unlock, click to go to it.
 */
export function Layers({ tab, onClose }: { tab: string; onClose: () => void }) {
  // Its left edge widens it, remembered (S-122).
  const { panelRef, style: widthStyle, handle } = usePanelWidth<HTMLElement>('orch.layersWidth', 320, () => 320, 'layers-resize')
  // Re-render when the server's catalog arrives: an agent's look and abilities come from it.
  useCatalog()
  const board = useBoardApi()
  // The row whose name is being typed over.
  const [naming, setNaming] = useState<string | null>(null)
  const { terminals, groups, orchestrators, notes, inks, images, webs, codes, members } = board.shape
  const inTab = <T extends BoardNode>(list: readonly T[]) => list.filter((n) => n.data.tab === tab)
  const rows: Row[] = []
  for (const group of inTab(groups)) {
    rows.push({ node: group, depth: 0, underOff: false })
    for (const card of members.get(group.id) ?? []) rows.push({ node: card, depth: 1, underOff: !!group.data.off })
  }
  for (const node of [...inTab(orchestrators), ...inTab(terminals).filter((t) => !t.parentId), ...inTab(webs), ...inTab(codes), ...inTab(notes), ...inTab(images), ...inTab(inks)]) {
    rows.push({ node, depth: 0, underOff: false })
  }
  const hidden = rows.filter((r) => r.node.data.off).length
  const locked = rows.filter((r) => r.node.data.locked).length

  return (
    <aside className="layers" aria-label={L('Laylar', 'Layers')} data-testid="layers" ref={panelRef} style={widthStyle}>
      {handle}
      <header className="mission-head">
        <LayersIcon size={15} />
        <span className="mission-title">{L('Laylar', 'Layers')}</span>
        <span className="mission-sub">
          {L(`${rows.length} element`, `${rows.length} ${rows.length === 1 ? 'item' : 'items'}`)}
          {hidden > 0 && L(` · ${hidden} gizli`, ` · ${hidden} hidden`)}
          {locked > 0 && L(` · ${locked} kilidli`, ` · ${locked} locked`)}
        </span>
        {hidden > 0 && (
          <button
            type="button"
            className="layers-show-all"
            onClick={() => rows.forEach((r) => r.node.data.off && board.setLayer(r.node.id, { off: false }))}
            data-testid="layers-show-all"
          >
            {L('Hamısını göstər', 'Show all')}
          </button>
        )}
        <button type="button" className="icon-button" onClick={onClose} title={L('Bağla', 'Close')} aria-label={L('Bağla', 'Close')}>
          <X size={15} />
        </button>
      </header>
      {rows.length === 0 ? (
        <p className="mission-empty">{L('Bu workspace boşdur.', 'This workspace is empty.')}</p>
      ) : (
        <ul className="layers-list">
          {rows.map(({ node, depth, underOff }) => {
            const off = !!node.data.off
            const isLocked = !!node.data.locked
            const visible = !off && !underOff
            return (
              <li
                key={node.id}
                className={`layer depth-${depth}${visible ? '' : ' is-off'}${isLocked ? ' is-locked' : ''}`}
                data-testid="layer"
                data-node={node.id}
              >
                {naming === node.id ? (
                  <input
                    className="layer-name-input"
                    defaultValue={node.data.name}
                    autoFocus
                    {...capped(40)}
                    onFocus={(event) => event.currentTarget.select()}
                    onBlur={(event) => {
                      const name = event.currentTarget.value.trim()
                      if (name && name !== node.data.name) board.rename(node.id, name)
                      setNaming(null)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') event.currentTarget.blur()
                      if (event.key === 'Escape') setNaming(null)
                    }}
                    aria-label={`${node.data.name}: yeni ad`}
                    data-testid="layer-name-input"
                  />
                ) : (
                  <button
                    type="button"
                    className="layer-name"
                    onClick={() => visible && board.focus(node.id)}
                    onDoubleClick={() => renamable(node) && setNaming(node.id)}
                    disabled={!visible}
                    title={
                      visible
                        ? renamable(node)
                          ? L('Ona keç · iki klik: adını dəyiş', 'Go to it · double-click: rename')
                          : L('Ona keç', 'Go to it')
                        : off
                          ? L('Gizlidir', 'Hidden')
                          : L('Qrupu gizlidir', 'Its group is hidden')
                    }
                  >
                    <KindIcon node={node} />
                    <span className="layer-text">{node.data.name}</span>
                    <span className="layer-kind">{kindLabel(node)}</span>
                  </button>
                )}
                <button
                  type="button"
                  className={`layer-toggle${off ? ' is-on' : ''}`}
                  onClick={() => board.setLayer(node.id, { off: !off })}
                  title={off ? L('Göstər', 'Show') : L('Gizlət', 'Hide')}
                  aria-label={off ? L(`${node.data.name}: göstər`, `${node.data.name}: show`) : L(`${node.data.name}: gizlət`, `${node.data.name}: hide`)}
                  aria-pressed={off}
                  data-testid="layer-eye"
                >
                  {off ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
                <button
                  type="button"
                  className={`layer-toggle${isLocked ? ' is-on' : ''}`}
                  onClick={() => board.setLayer(node.id, { locked: !isLocked })}
                  title={isLocked ? L('Kilidi aç', 'Unlock') : L('Kilidlə: yeri və ölçüsü dəyişməsin, silinməsin', 'Lock: keep its place and size, and keep it from deletion')}
                  aria-label={isLocked ? L(`${node.data.name}: kilidi aç`, `${node.data.name}: unlock`) : L(`${node.data.name}: kilidlə`, `${node.data.name}: lock`)}
                  aria-pressed={isLocked}
                  data-testid="layer-lock"
                >
                  {isLocked ? <Lock size={14} /> : <LockOpen size={14} />}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </aside>
  )
}

/** Nodes whose name is their own (a note's name is its text). */
const renamable = (node: BoardNode) => isTerminal(node) || isGroup(node) || isOrchestrator(node) || isWeb(node)

const NOTE_LABEL = {
  text: L('Mətn', 'Text'),
  sticky: L('Qeyd', 'Note'),
  checklist: 'Checklist',
  rect: L('Düzbucaqlı', 'Rectangle'),
  ellipse: L('Ellips', 'Ellipse'),
  diamond: L('Romb', 'Diamond'),
} as const
const NOTE_ICON = { text: Type, sticky: StickyNote, checklist: ListTodo, rect: Square, ellipse: Circle, diamond: Diamond } as const

const kindLabel = (node: BoardNode) =>
  isGroup(node)
    ? L('Qrup', 'Group')
    : isOrchestrator(node)
      ? L('Orkestrator', 'Orchestrator')
      : isNote(node)
        ? NOTE_LABEL[node.data.variant]
        : isInk(node)
          ? L('Qələm', 'Pen')
          : isImage(node)
            ? L('Şəkil', 'Image')
            : isWeb(node)
              ? L('Veb', 'Web')
              : isCode(node)
                ? L('Fayl', 'File')
        : agentOf((node as TerminalNode).data.agent).label

function KindIcon({ node }: { node: BoardNode }) {
  // Re-render when the server's catalog arrives: an agent's look and abilities come from it.
  useCatalog()
  if (isGroup(node)) {
    const tint = (node as GroupNode).data.tint
    return (
      <span className="layer-icon" style={tint ? ({ color: tint } as React.CSSProperties) : undefined}>
        <SquareDashed size={13} />
      </span>
    )
  }
  if (isCode(node)) {
    return (
      <span className="layer-icon">
        <FileCode2 size={13} />
      </span>
    )
  }
  if (isWeb(node)) {
    return (
      <span className="layer-icon">
        <Globe size={13} />
      </span>
    )
  }
  if (isImage(node)) {
    return (
      <span className="layer-icon">
        <ImageIcon size={13} />
      </span>
    )
  }
  if (isInk(node)) {
    return (
      <span className="layer-icon" style={{ color: node.data.tint } as React.CSSProperties}>
        <PenLine size={13} />
      </span>
    )
  }
  if (isNote(node)) {
    const Icon = NOTE_ICON[node.data.variant]
    return (
      <span className="layer-icon" style={node.data.tint ? ({ color: node.data.tint } as React.CSSProperties) : undefined}>
        <Icon size={13} />
      </span>
    )
  }
  if (isOrchestrator(node as OrchestratorNode)) {
    return (
      <span className="orch-icon layer-orch">
        <Workflow size={11} strokeWidth={2.2} />
      </span>
    )
  }
  const agent = agentOf((node as TerminalNode).data.agent)
  return (
    <span className="agent-badge" style={{ '--tint': agent.tint } as React.CSSProperties}>
      <agent.icon size={12} />
    </span>
  )
}
