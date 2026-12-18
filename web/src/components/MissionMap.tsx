import { useEffect, useRef, useState } from 'react'
import { Crosshair, LayoutGrid, Radar, Search, Workflow, X } from 'lucide-react'
import { agentOf, useCatalog } from '../agents'
import { api, type TaskMeta } from '../api'
import type { GroupNode, TerminalNode } from '../board'
import { phaseLabel, sessionPhase, useBoardApi, withLive, type Phase } from '../boardApi'
import { useLives } from '../motion'
import { lastSent } from '../output'
import { L, lang } from '../i18n'
import { usePanelWidth } from './PanelResize'

type Bucket = 'working' | 'waiting' | 'ready' | 'stopped'
type Filter = 'all' | Bucket

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: L('Hamısı', 'All') },
  { id: 'working', label: L('İşləyir', 'Working') },
  { id: 'waiting', label: L('Gözləyir', 'Waiting') },
  { id: 'ready', label: L('Hazır', 'Ready') },
  { id: 'stopped', label: L('Dayanıb', 'Stopped') },
]

const bucketOf = (phase: Phase): Bucket =>
  phase === 'running' ? 'working' : phase === 'waiting' ? 'waiting' : phase === 'ready' ? 'ready' : 'stopped'

/** Lower case the Azerbaijani way, for the search («İ» → «i», «I» → «ı»). */
const fold = (text: string) => text.toLocaleLowerCase('az')

/**
 * Who works, who rests, who waits for you: every orchestrator of the
 * workspace with its groups and consoles, then the consoles no one directs.
 * A search narrows the list; a click opens the console's inspector, a double
 * click takes the camera to the card (T-079).
 */
export function MissionMap({ tab, onClose }: { tab: string; onClose: () => void }) {
  // Its left edge widens it, remembered (S-122).
  const { panelRef, style: widthStyle, handle } = usePanelWidth<HTMLElement>('orch.missionWidth', 340, () => 340, 'mission-resize')
  const board = useBoardApi()
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const all = board.shape.terminals.filter((t) => t.data.tab === tab)
  const words = fold(query.trim())
  const cards = words ? all.filter((t) => fold(`${t.data.name} ${agentOf(t.data.agent).label} ${t.data.agent}`).includes(words)) : all
  const lives = useLives(cards.map((card) => card.data.session))
  const phases = new Map(cards.map((card, i) => [card.id, withLive(sessionPhase(card.data.session, board), lives[i] ?? null)]))
  const phaseOf = (card: TerminalNode) => phases.get(card.id) ?? 'connecting'
  const counts = new Map<Filter, number>([['all', cards.length]])
  for (const card of cards) {
    const bucket = bucketOf(phaseOf(card))
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1)
  }
  const shown = (list: readonly TerminalNode[]) => (filter === 'all' ? list : list.filter((card) => bucketOf(phaseOf(card)) === filter))

  const hubs = board.shape.orchestrators.filter((o) => o.data.tab === tab)
  const directed = new Set<string>()
  for (const hub of hubs) {
    const wiring = board.shape.wired.get(hub.id)
    for (const card of [...(wiring?.direct ?? []), ...(wiring?.groups.flatMap((g) => g.members) ?? [])]) directed.add(card.id)
  }
  const free = cards.filter((card) => !directed.has(card.id))
  const freeGroups = board.shape.groups
    .filter((g) => g.data.tab === tab)
    .map((group) => ({ group, members: free.filter((card) => card.parentId === group.id) }))
    .filter((g) => g.members.length > 0)
  const loose = free.filter((card) => !card.parentId)

  const row = (card: TerminalNode) => (
    <Row
      key={card.id}
      card={card}
      phase={phaseOf(card)}
      picked={picked === card.id}
      onPick={() => setPicked(card.id)}
      onGo={() => board.focus(card.id)}
    />
  )
  const inspected = picked ? all.find((card) => card.id === picked) : undefined
  const groupBlock = ({ group, members }: { group: GroupNode; members: TerminalNode[] }) => {
    const list = shown(members)
    if (list.length === 0) return null
    return (
      <div key={group.id} className="mission-group" style={group.data.tint ? ({ '--group-tint': group.data.tint } as React.CSSProperties) : undefined}>
        <div className="mission-group-head">
          <span className="group-dot" />
          {group.data.name}
          {group.data.role && <span className="group-role">{group.data.role}</span>}
          <span className="mission-count">{members.length}</span>
        </div>
        <ul className="mission-rows">{list.map(row)}</ul>
      </div>
    )
  }

  const blocks = [
    ...hubs.map((hub) => {
      const wiring = board.shape.wired.get(hub.id) ?? { direct: [], groups: [] }
      const direct = shown(wiring.direct)
      const groups = wiring.groups.map(groupBlock).filter(Boolean)
      if (direct.length === 0 && groups.length === 0) return null
      const total = wiring.direct.length + wiring.groups.reduce((n, g) => n + g.members.length, 0)
      return (
        <section key={hub.id} className="mission-section" data-testid="mission-hub">
          <button type="button" className="mission-section-head" onClick={() => board.focus(hub.id)} title={L('Orkestratora keç', 'Go to the orchestrator')}>
            <span className="orch-icon">
              <Workflow size={12} strokeWidth={2.2} />
            </span>
            {hub.data.name}
            <span className="mission-count">{total}</span>
          </button>
          {direct.length > 0 && <ul className="mission-rows">{direct.map(row)}</ul>}
          {groups}
        </section>
      )
    }),
    (shown(loose).length > 0 || freeGroups.some((g) => shown(g.members).length > 0)) && (
      <section key="free" className="mission-section" data-testid="mission-free">
        <div className="mission-section-head is-plain">
          <LayoutGrid size={13} />
          {L('Orkestratorsuz', 'No orchestrator')}
          <span className="mission-count">{free.length}</span>
        </div>
        {shown(loose).length > 0 && <ul className="mission-rows">{shown(loose).map(row)}</ul>}
        {freeGroups.map(groupBlock)}
      </section>
    ),
  ].filter(Boolean)

  return (
    <aside className="mission" aria-label={L('Missiya xəritəsi', 'Mission map')} data-testid="mission" ref={panelRef} style={widthStyle}>
      {handle}
      <header className="mission-head">
        <Radar size={15} />
        <span className="mission-title">{L('Missiya xəritəsi', 'Mission map')}</span>
        <span className="mission-sub">
          {L(`${hubs.length} orkestrator · ${all.length} konsol`, `${hubs.length} ${hubs.length === 1 ? 'orchestrator' : 'orchestrators'} · ${all.length} ${all.length === 1 ? 'console' : 'consoles'}`)}
        </span>
        <button type="button" className="icon-button" onClick={onClose} title={L('Bağla', 'Close')} aria-label={L('Bağla', 'Close')}>
          <X size={15} />
        </button>
      </header>
      <label className="mission-search">
        <Search size={13} aria-hidden />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query) {
              event.stopPropagation()
              setQuery('')
            }
          }}
          placeholder={L('Konsol axtar: ad və ya agent', 'Find a console: name or agent')}
          aria-label={L('Konsol axtar', 'Find a console')}
          data-testid="mission-search"
        />
        {query && (
          <button type="button" onClick={() => setQuery('')} aria-label={L('Axtarışı təmizlə', 'Clear the search')} title={L('Təmizlə (Esc)', 'Clear (Esc)')}>
            <X size={12} />
          </button>
        )}
      </label>
      <div className="mission-filters" role="tablist">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={filter === f.id}
            className={`mission-filter filter-${f.id}${filter === f.id ? ' is-on' : ''}`}
            onClick={() => setFilter(f.id)}
            data-testid={`mission-filter-${f.id}`}
          >
            {f.label}
            <span className="mission-filter-count">{counts.get(f.id) ?? 0}</span>
          </button>
        ))}
      </div>
      <div className="mission-body">
        {all.length === 0 ? (
          <p className="mission-empty">{L('Bu workspace-də konsol yoxdur.', 'No consoles in this workspace.')}</p>
        ) : cards.length === 0 ? (
          <p className="mission-empty" data-testid="mission-no-match">
            {L(`«${query.trim()}» adlı və ya agentli konsol yoxdur.`, `No console named «${query.trim()}» or running it.`)}
          </p>
        ) : blocks.length === 0 ? (
          <p className="mission-empty" data-testid="mission-none">
            {L(`«${FILTERS.find((f) => f.id === filter)?.label}» olan konsol yoxdur.`, `No console is «${FILTERS.find((f) => f.id === filter)?.label}».`)}
          </p>
        ) : (
          blocks
        )}
      </div>
      {inspected && (
        <Inspector key={inspected.id} card={inspected} phase={phaseOf(inspected)} onGo={() => board.focus(inspected.id)} onClose={() => setPicked(null)} />
      )}
    </aside>
  )
}

/** «3 dəq», «1 s 20 dəq», «12 san». */
function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return L(`${s} san`, `${s} s`)
  const m = Math.floor(s / 60)
  if (m < 60) return L(`${m} dəq`, `${m} min`)
  return L(`${Math.floor(m / 60)} s ${m % 60} dəq`, `${Math.floor(m / 60)} h ${m % 60} min`)
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })

/** One console up close: what it is doing, since when, what it was told last, its screen. */
function Inspector({ card, phase, onGo, onClose }: { card: TerminalNode; phase: Phase; onGo: () => void; onClose: () => void }) {
  useCatalog()
  const board = useBoardApi()
  const agent = agentOf(card.data.agent)
  const session = card.data.session
  const info = session ? board.sessions.get(session) : undefined
  const [screen, setScreen] = useState<string | null>(null)
  const [tasks, setTasks] = useState<TaskMeta[]>([])
  const [now, setNow] = useState(() => Date.now())
  const panel = useRef<HTMLDivElement>(null)

  // The screen and the clock every 2 s; the task board every 5 s.
  useEffect(() => {
    let gone = false
    const read = () => {
      setNow(Date.now())
      if (!session || info?.status === 'exited') return
      api
        .screen(session, 6)
        .then((answer) => !gone && setScreen(answer.text))
        .catch(() => !gone && setScreen(null))
    }
    read()
    const timer = window.setInterval(read, 2000)
    return () => {
      gone = true
      window.clearInterval(timer)
    }
  }, [session, info?.status])
  useEffect(() => {
    if (card.data.agent === 'shell') return
    let gone = false
    const read = () =>
      api
        .tasks()
        .then((list) => !gone && setTasks(list.tasks.filter((t) => t.status === 'in_progress' && t.claimed_by === card.data.agent)))
        .catch(() => undefined)
    read()
    const timer = window.setInterval(read, 5000)
    return () => {
      gone = true
      window.clearInterval(timer)
    }
  }, [card.data.agent])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || (event.target as HTMLElement | null)?.closest?.('input, textarea, .xterm')) return
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [onClose])

  const sent = lastSent(session)
  const lines = (screen ?? '').split('\n').map((line) => line.replace(/\s+$/, '')).filter(Boolean).slice(-5)
  const live = !!info && info.status !== 'exited'
  return (
    <div ref={panel} className="inspector" data-testid="inspector" data-phase={phase}>
      <header className="inspector-head">
        <span className="agent-badge agent-badge-lg" style={{ '--tint': agent.tint } as React.CSSProperties}>
          <agent.icon size={15} />
        </span>
        <span className="inspector-name">
          <strong>{card.data.name}</strong>
          <span>{agent.label}</span>
        </span>
        <span className={`phase phase-${phase}`} data-testid="inspector-phase">
          <span className="phase-dot" />
          {phaseLabel(phase)}
        </span>
        <button type="button" className="icon-button" onClick={onClose} aria-label={L('İnspektoru bağla', 'Close the inspector')} title={L('Bağla (Esc)', 'Close (Esc)')}>
          <X size={14} />
        </button>
      </header>
      <dl className="inspector-facts">
        <dt>{L('Cari iş', 'Current task')}</dt>
        <dd data-testid="inspector-task">
          {tasks.length > 0
            ? tasks.map((t) => (
                <span key={t.id} className="inspector-task">
                  <code>{t.id}</code> {t.title}
                </span>
              ))
            : card.data.agent === 'shell'
              ? L('Adi terminal', 'A plain terminal')
              : L('Götürülmüş tapşırıq yoxdur', 'No task taken')}
        </dd>
        <dt>{L('Vaxt', 'Time')}</dt>
        <dd data-testid="inspector-time">
          {info ? (
            <>
              {L(`${clock(info.started_ms)}-dan`, `from ${clock(info.started_ms)}`)} ·{' '}
              {live ? L(`${span(now - info.started_ms)} işləyir`, `running for ${span(now - info.started_ms)}`) : L('bitib', 'ended')}
              {live && <span className="inspector-quiet"> · {L(`son çıxış ${span(info.quiet_ms)} əvvəl`, `last output ${span(info.quiet_ms)} ago`)}</span>}
            </>
          ) : (
            L('Sessiya yoxdur', 'No session')
          )}
        </dd>
        <dt>{L('Son əmr', 'Last command')}</dt>
        <dd data-testid="inspector-sent">
          {sent ? (
            <>
              <code>{sent.text.length > 120 ? `${sent.text.slice(0, 120)}…` : sent.text}</code>
              <span className="inspector-quiet"> · {L(`${span(now - sent.at)} əvvəl`, `${span(now - sent.at)} ago`)}</span>
            </>
          ) : (
            L('Lövhədən hələ əmr getməyib', 'No command sent from the board yet')
          )}
        </dd>
      </dl>
      {lines.length > 0 && (
        <pre className="inspector-screen" data-testid="inspector-screen">
          {lines.join('\n')}
        </pre>
      )}
      <button type="button" className="button inspector-go" onClick={onGo} data-testid="inspector-go">
        <Crosshair size={13} /> {L('Karta keç', 'Go to the card')}
      </button>
    </div>
  )
}

/** How many consoles of the workspace wait for the person, on the toolbar button. */
export function WaitingBadge({ tab }: { tab: string }) {
  const board = useBoardApi()
  const cards = board.shape.terminals.filter((t) => t.data.tab === tab)
  const lives = useLives(cards.map((card) => card.data.session))
  const waiting = cards.filter((card, i) => withLive(sessionPhase(card.data.session, board), lives[i] ?? null) === 'waiting').length
  if (waiting === 0) return null
  return (
    <span className="toolbar-badge is-warn" title={L(`${waiting} konsol səni gözləyir`, `${waiting} ${waiting === 1 ? 'console waits' : 'consoles wait'} for you`)} data-testid="mission-waiting">
      {waiting}
    </span>
  )
}

function Row({ card, phase, picked, onPick, onGo }: { card: TerminalNode; phase: Phase; picked: boolean; onPick: () => void; onGo: () => void }) {
  // Re-render when the server's catalog arrives: an agent's look and abilities come from it.
  useCatalog()
  const board = useBoardApi()
  const agent = agentOf(card.data.agent)
  const info = card.data.session ? board.sessions.get(card.data.session) : undefined
  const member = info?.owner ? board.members.find((m) => m.name === info.owner) : undefined
  const ownerName = member?.display || info?.owner
  const offline = board.me.mode === 'server' && (info?.online === false || (member ? !member.online : false))
  return (
    <li>
      <button
        type="button"
        className={`mission-row${picked ? ' is-picked' : ''}${offline ? ' is-offline' : ''}`}
        data-phase={phase}
        aria-pressed={picked}
        onClick={onPick}
        onDoubleClick={onGo}
        title={L('Klik: inspektor · iki klik: karta keç', 'Click: inspector · double-click: go to the card')}
        data-testid="mission-row"
      >
        <span className="member-badge">
          <span className="agent-badge" style={{ '--tint': agent.tint } as React.CSSProperties}>
            <agent.icon size={12} />
          </span>
          <span className={`member-dot phase-${phase}`} />
        </span>
        <span className="member-text">
          <span className="member-name">{card.data.name}</span>
          <span className="member-agent">
            {agent.label}
            {board.me.mode === 'server' && ownerName && (
              <span className="member-owner" data-testid="mission-owner">
                {' '}· {ownerName}
                {info?.host ? ` (${info.host})` : ''}
              </span>
            )}
          </span>
        </span>
        {offline ? (
          <span className="phase phase-offline" data-testid="mission-offline">
            <span className="phase-dot" />
            {L('offlayn', 'offline')}
          </span>
        ) : (
          <span className={`phase phase-${phase}`}>
            <span className="phase-dot" />
            {phaseLabel(phase)}
          </span>
        )}
      </button>
    </li>
  )
}
