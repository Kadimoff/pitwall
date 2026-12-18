import { useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react'
import { Cable, Check, CirclePlus, LayoutGrid, Lock, Plus, Workflow, X } from 'lucide-react'
import { agentOf, useCatalog } from '../agents'
import type { GroupNode, OrchestratorNode, TerminalNode } from '../board'
import { phaseLabel, sessionPhase, takeBorn, useBoardApi, withLive, type BoardApi } from '../boardApi'
import { isDone, useLive, useLives } from '../motion'
import { CommandInput } from './CommandInput'
import { useRenameRequest } from '../rename'
import { L } from '../i18n'
import { capped } from '../limit'
import type { KittyState } from '../mainMood'
import { PixelKitty } from './PixelKitty'

function Member({ card }: { card: TerminalNode }) {
  // Re-render when the server's catalog arrives: an agent's look and abilities come from it.
  useCatalog()
  const board = useBoardApi()
  const agent = agentOf(card.data.agent)
  const phase = withLive(sessionPhase(card.data.session, board), useLive(card.data.session))
  return (
    <li>
      <button type="button" className="member" onClick={() => board.focus(card.id)} title={L('Karta keç', 'Go to the card')} data-testid="orch-member" data-phase={phase}>
        <span className="member-badge">
          <span className="agent-badge" style={{ '--tint': agent.tint } as React.CSSProperties}>
            <agent.icon size={12} />
          </span>
          <span className={`member-dot phase-${phase}`} />
        </span>
        <span className="member-text">
          <span className="member-name">{card.data.name}</span>
          <span className="member-agent">{agent.label}</span>
        </span>
        <span className={`phase phase-${phase}`}>
          <span className="phase-dot" />
          {phaseLabel(phase)}
        </span>
      </button>
    </li>
  )
}

/** How many of `cards` are done (worked and went quiet, or ended), and the team's Kitty mood. */
function useTeam(cards: readonly TerminalNode[], board: Pick<BoardApi, 'sessions' | 'sessionsKnown' | 'paused'>): { done: number; mood: KittyState } {
  const lives = useLives(cards.map((card) => card.data.session))
  const phases = cards.map((card, i) => withLive(sessionPhase(card.data.session, board), lives[i] ?? null))
  const done = cards.filter((card, i) => isDone(card.data.session, phases[i])).length
  const mood: KittyState = phases.includes('running') ? 'working' : cards.length && done === cards.length ? 'success' : 'idle'
  return { done, mood }
}

/** How many of `cards` are done: worked and went quiet, or ended. */
function useDone(cards: readonly TerminalNode[], board: Pick<BoardApi, 'sessions' | 'sessionsKnown' | 'paused'>): number {
  return useTeam(cards, board).done
}

/** A ring that fills as the agents finish, with `done/total` beside it. */
function Progress({ done, total }: { done: number; total: number }) {
  const r = 6
  const length = 2 * Math.PI * r
  const part = total ? done / total : 0
  return (
    <span className={`orch-progress${total && done === total ? ' is-full' : ''}`} title={L('Bitirən / bağlı agentlər', 'Finished / wired agents')} data-testid="orch-progress">
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r={r} className="ring-track" />
        <circle cx="8" cy="8" r={r} className="ring-fill" strokeDasharray={length} strokeDashoffset={length * (1 - part)} />
      </svg>
      {done}/{total}
    </span>
  )
}

function GroupHead({ group, members }: { group: GroupNode; members: TerminalNode[] }) {
  const board = useBoardApi()
  const done = useDone(members, board)
  return (
    <div className="orch-group-head" style={group.data.tint ? ({ '--group-tint': group.data.tint } as React.CSSProperties) : undefined}>
      <span className="group-dot" />
      {group.data.name}
      {group.data.role && <span className="group-role">{group.data.role}</span>}
      <span className="orch-group-count" title={L('Bitirən / qrupda', 'Finished / in the group')}>
        {done}/{members.length}
      </span>
    </div>
  )
}

/** One row of the «Bağla» list: a group or a card, wired or not. */
function LinkRow({ hub, node, wired, via }: { hub: string; node: TerminalNode | GroupNode; wired: boolean; via?: string }) {
  // Re-render when the server's catalog arrives: an agent's look and abilities come from it.
  useCatalog()
  const board = useBoardApi()
  const isCard = node.type === 'terminal'
  const agent = isCard ? agentOf((node as TerminalNode).data.agent) : null
  const count = isCard ? null : (board.shape.members.get(node.id) ?? []).length
  return (
    <li>
      <button
        type="button"
        className={`link-row${wired ? ' is-wired' : ''}${via ? ' is-via' : ''}`}
        onClick={() => board.toggleLink(hub, node.id)}
        aria-pressed={wired}
        data-testid="link-row"
        data-id={node.id}
      >
        {agent ? (
          <span className="agent-badge" style={{ '--tint': agent.tint } as React.CSSProperties}>
            <agent.icon size={11} />
          </span>
        ) : (
          <LayoutGrid size={13} className="link-row-icon" />
        )}
        <span className="link-row-name">{node.data.name}</span>
        {count !== null && <span className="link-row-count">{count}</span>}
        {via && !wired && <span className="link-row-via">{L(`${via} ilə`, `through ${via}`)}</span>}
        <span className="link-row-mark">{wired ? <Check size={13} strokeWidth={2.6} /> : <CirclePlus size={14} />}</span>
      </button>
    </li>
  )
}

export function OrchestratorCard({ id, data, selected }: NodeProps<OrchestratorNode>) {
  const board = useBoardApi()
  // Made in this page (not loaded): it grows in once.
  const [born] = useState(() => takeBorn(id))
  const [editing, setEditing] = useState(false)
  useRenameRequest(id, () => setEditing(true))
  const wiring = board.shape.wired.get(id) ?? { direct: [], groups: [] }
  const everyone = [...wiring.direct, ...wiring.groups.flatMap((g) => g.members)]
  const { done, mood } = useTeam(everyone, board)
  const linking = board.linking === id
  const groups = board.shape.groups.filter((g) => g.data.tab === data.tab)
  const cards = board.shape.terminals.filter((t) => t.data.tab === data.tab)
  const wiredIds = new Set([...wiring.direct.map((c) => c.id), ...wiring.groups.map((g) => g.group.id)])
  const viaGroup = new Map(wiring.groups.flatMap(({ group, members }) => members.map((m) => [m.id, group.data.name] as const)))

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
      <NodeResizer minWidth={300} minHeight={260} handleClassName="card-handle" lineClassName="card-line" isVisible={!data.locked} />
      <Handle type="source" position={Position.Left} id="l" className="port" />
      <Handle type="source" position={Position.Right} id="r" className="port" />
      <div className={`orch${selected ? ' is-selected' : ''}${linking ? ' is-linking' : ''}${born ? ' is-born' : ''}`} data-testid="orchestrator">
        <header className="card-head card-drag">
          <span className="orch-icon">
            <Workflow size={13} strokeWidth={2.2} />
          </span>
          <PixelKitty state={mood} size={22} className="card-kitty orch-kitty" title={L('Komandanın Kitty-si', "The team's Kitty")} />
          {editing ? (
            <input
              className="card-name-input nodrag"
              defaultValue={data.name}
              autoFocus
              {...capped(40)}
              onBlur={(event) => commit(event.currentTarget.value)}
              onKeyDown={onNameKey}
              aria-label={L('Orkestratorun adı', "The orchestrator's name")}
            />
          ) : (
            <span className="card-name" title={L('Adını dəyişmək üçün iki dəfə klik et', 'Double-click to rename')} onDoubleClick={() => setEditing(true)}>
              {data.name}
            </span>
          )}
          {data.locked && (
            <span className="locked-mark" title={L('Kilidlidir: Laylar panelindən aç', 'Locked: unlock it in the Layers panel')} data-testid="locked-mark">
              <Lock size={11} />
            </span>
          )}
          <Progress done={done} total={everyone.length} />
          <span className="card-actions nodrag">
            {!linking && (
              <button
                type="button"
                className="icon-button"
                title={L(`${board.nextAgentLabel} yarat və bağla`, `Add ${board.nextAgentLabel} and wire it`)}
                aria-label={L('Agent yarat və bağla', 'Add an agent and wire it')}
                onClick={() => board.spawnFor(id)}
              >
                <Plus size={15} />
              </button>
            )}
            <button
              type="button"
              className={`orch-link-button${linking ? ' is-on' : ''}`}
              onClick={() => board.setLinking(linking ? null : id)}
              data-testid="orch-link"
              title={linking ? L('Bağlamanı bitir (Esc)', 'Finish wiring (Esc)') : L('Lövhədə konsolları və qrupları seçib bağla', 'Pick consoles and groups on the board to wire them')}
            >
              {linking ? <Check size={13} strokeWidth={2.6} /> : <Cable size={13} />}
              {linking ? L('Hazır', 'Done') : L('Bağla', 'Wire')}
            </button>
            <button
              type="button"
              className="icon-button"
              title={data.locked ? L('Kilidlidir: silmək üçün əvvəl kilidi aç', 'Locked: unlock it first to delete it') : L('Orkestratoru sil', 'Delete the orchestrator')}
              aria-label={L('Orkestratoru sil', 'Delete the orchestrator')}
              onClick={() => board.close(id)}
              disabled={data.locked}
            >
              <X size={15} />
            </button>
          </span>
        </header>
        <div className="orch-sub">
          {L(`${everyone.length} agent · ${wiring.groups.length} qrup`, `${everyone.length} ${everyone.length === 1 ? 'agent' : 'agents'} · ${wiring.groups.length} ${wiring.groups.length === 1 ? 'group' : 'groups'}`)}
        </div>
        <div className="orch-list nowheel nodrag">
          {linking ? (
            <div className="orch-linking" data-testid="orch-linking">
              <p className="orch-link-hint">
                {L('Lövhədə konsollara və qruplara klik et və ya buradan seç. Bitirəndə «Hazır» bas.', 'Click consoles and groups on the board, or pick them here. Press «Done» when finished.')}
              </p>
              {groups.length > 0 && (
                <>
                  <div className="orch-section">{L('Qruplar', 'Groups')}</div>
                  <ul className="link-rows">
                    {groups.map((g) => (
                      <LinkRow key={g.id} hub={id} node={g} wired={wiredIds.has(g.id)} />
                    ))}
                  </ul>
                </>
              )}
              <div className="orch-section">{L('Konsollar', 'Consoles')}</div>
              {cards.length === 0 ? (
                <p className="orch-link-none">{L('Bu workspace-də konsol yoxdur. «+» ilə yarat.', 'No consoles in this workspace. Add one with «+».')}</p>
              ) : (
                <ul className="link-rows">
                  {cards.map((c) => (
                    <LinkRow key={c.id} hub={id} node={c} wired={wiredIds.has(c.id)} via={viaGroup.get(c.id)} />
                  ))}
                </ul>
              )}
            </div>
          ) : everyone.length === 0 ? (
            <div className="orch-empty" data-testid="orch-empty">
              <span className="orch-empty-mark">
                <Workflow size={22} strokeWidth={1.8} />
              </span>
              <strong>{L('Agent bağlı deyil', 'No agent wired')}</strong>
              <p>{L('Yeni agent yarat və ya «Bağla» bas, sonra lövhədə konsolları və qrupları seç.', 'Add a new agent, or press «Wire» and pick consoles and groups on the board.')}</p>
              <div className="orch-empty-actions">
                <button type="button" className="button button-accent" onClick={() => board.spawnFor(id)} data-testid="orch-spawn">
                  <Plus size={13} /> {L(`${board.nextAgentLabel} yarat`, `Add ${board.nextAgentLabel}`)}
                </button>
                <button type="button" className="button" onClick={() => board.setLinking(id)}>
                  <Cable size={13} /> {L('Bağla', 'Wire')}
                </button>
              </div>
            </div>
          ) : (
            <>
              {wiring.direct.length > 0 && (
                <ul className="members">
                  {wiring.direct.map((card) => (
                    <Member key={card.id} card={card} />
                  ))}
                </ul>
              )}
              {wiring.groups.map(({ group, members }) => (
                <div key={group.id} className="orch-group">
                  <GroupHead group={group} members={members} />
                  <ul className="members">
                    {members.map((card) => (
                      <Member key={card.id} card={card} />
                    ))}
                  </ul>
                </div>
              ))}
            </>
          )}
        </div>
        <div className="orch-input nodrag">
          <CommandInput
            placeholder={everyone.length ? L(`${everyone.length} agentə əmr · @ad birinə`, `A command to ${everyone.length} agents · @name for one`) : L('Sına: «spawn 2 claude»', 'Try: «spawn 2 claude»')}
            handles={board.shape.handles}
            onSubmit={(text) => board.orchestrate(id, text)}
            testId="orch-input"
            historyKey={`orch.history.${id}`}
          />
        </div>
      </div>
    </>
  )
}
