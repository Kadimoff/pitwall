import { useEffect, useRef, useState } from 'react'
import { Bookmark, Play, Plus, Workflow, X } from 'lucide-react'
import { L } from '../i18n'
import { agentOf, isAgentId, useCatalog, type AgentId } from '../agents'

export type ComposerMode = 'spawn' | 'group'
type Slot = AgentId | null
type Preset = { name: string; slots: Slot[] }

/** «Spawn 4» fills four slots; «Qrup» six. */
export const SLOTS: Record<ComposerMode, number> = { spawn: 4, group: 6 }
const PRESETS_KEY = 'orch.presets'
const MAX_PRESETS = 8

function fit(slots: Slot[], size: number): Slot[] {
  return Array.from({ length: size }, (_, i) => slots[i] ?? null)
}

function readSlots(value: unknown): Slot[] | null {
  return Array.isArray(value) ? value.map((s) => (isAgentId(s) ? s : null)) : null
}

function storedPresets(): Preset[] {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(PRESETS_KEY) ?? '[]')
    if (!Array.isArray(raw)) return []
    return raw.flatMap((p) => {
      const slots = readSlots(p?.slots)
      return typeof p?.name === 'string' && slots ? [{ name: p.name.slice(0, 32), slots }] : []
    })
  } catch {
    return []
  }
}

function storedSlots(mode: ComposerMode, last: AgentId): Slot[] {
  try {
    const slots = readSlots(JSON.parse(window.localStorage.getItem(`orch.composer.${mode}`) ?? 'null'))
    if (slots?.some(Boolean)) return fit(slots, SLOTS[mode])
  } catch {
    // A broken value: start from the default.
  }
  return fit(Array(SLOTS[mode]).fill(last), SLOTS[mode])
}

/** Ready-made sets: all one agent, two agents taking turns, one of each. */
function builtIn(mode: ComposerMode, last: AgentId): Preset[] {
  const size = SLOTS[mode]
  const cycle = (agents: AgentId[]) => Array.from({ length: size }, (_, i) => agents[i % agents.length])
  return [
    { name: L(`Hamısı ${agentOf(last).label}`, `All ${agentOf(last).label}`), slots: cycle([last]) },
    { name: 'Claude + Codex', slots: cycle(['claude', 'codex']) },
    { name: L('Hər agentdən', 'One of each'), slots: cycle(['claude', 'codex', 'agy', 'shell']) },
  ]
}

/** «2 claude + 2 codex»: what a set starts, for the thread and the button. */
export function describeSet(agents: AgentId[]): string {
  const counts = new Map<AgentId, number>()
  for (const agent of agents) counts.set(agent, (counts.get(agent) ?? 0) + 1)
  return [...counts].map(([agent, n]) => `${n} ${agent}`).join(' + ')
}

type Props = {
  mode: ComposerMode
  lastAgent: AgentId
  onLaunch: (agents: AgentId[], withOrchestrator: boolean) => void
  onClose: () => void
}

/**
 * The set composer behind «Spawn 4» and «Qrup»: an agent in each slot, ready
 * sets and the person's own, one click to start them all. The last set and
 * the saved ones are remembered in this browser.
 */
export function Composer({ mode, lastAgent, onLaunch, onClose }: Props) {
  const size = SLOTS[mode]
  const catalog = useCatalog()
  const pickable = catalog.filter((a) => a.found)
  const [slots, setSlots] = useState<Slot[]>(() => storedSlots(mode, lastAgent))
  const [presets, setPresets] = useState<Preset[]>(storedPresets)
  const [naming, setNaming] = useState<string | null>(null)
  const [withHub, setWithHub] = useState(() => window.localStorage.getItem('orch.composer.hub') !== '0')
  const panel = useRef<HTMLDivElement>(null)
  const chosen = slots.filter((s): s is AgentId => s !== null)

  useEffect(() => window.localStorage.setItem(`orch.composer.${mode}`, JSON.stringify(slots)), [mode, slots])
  useEffect(() => window.localStorage.setItem(PRESETS_KEY, JSON.stringify(presets)), [presets])
  useEffect(() => window.localStorage.setItem('orch.composer.hub', withHub ? '1' : '0'), [withHub])
  useEffect(() => panel.current?.focus(), [])

  // Esc closes; a click outside closes.
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement
      if (!panel.current?.contains(target) && !target.closest('[data-composer-toggle]')) onClose()
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [onClose])

  const launch = () => {
    if (chosen.length === 0) return
    onLaunch(chosen, mode === 'group' && withHub)
    onClose()
  }
  const same = (a: Slot[], b: Slot[]) => fit(a, size).every((s, i) => s === fit(b, size)[i])
  const save = (name: string) => {
    const clean = name.trim().slice(0, 32)
    setNaming(null)
    if (!clean) return
    setPresets((list) => [{ name: clean, slots }, ...list.filter((p) => p.name !== clean)].slice(0, MAX_PRESETS))
  }

  return (
    <div
      ref={panel}
      className="composer"
      role="dialog"
      aria-label={mode === 'spawn' ? L('Spawn: slotlar', 'Spawn: slots') : L('Qrup: slotlar', 'Group: slots')}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          if (naming !== null) setNaming(null)
          else onClose()
        }
        if (event.key === 'Enter' && naming === null && !(event.target as HTMLElement).closest('input')) {
          event.preventDefault()
          launch()
        }
      }}
      data-testid="composer"
      data-mode={mode}
    >
      <header className="composer-head">
        <strong>{mode === 'spawn' ? `Spawn ${size}` : L(`Qrup · ${size} slot`, `Group · ${size} slots`)}</strong>
        <span className="composer-sub">
          {mode === 'spawn' ? L('Hər slota agent seç', 'Pick an agent for each slot') : L('Seçdiklərin bir qrupda işə düşür', 'The ones you pick start in one group')}
        </span>
        <button type="button" className="icon-button" onClick={onClose} title={L('Bağla (Esc)', 'Close (Esc)')} aria-label={L('Bağla', 'Close')}>
          <X size={14} />
        </button>
      </header>

      <div className="composer-presets" data-testid="composer-presets">
        {[...builtIn(mode, lastAgent), ...presets].map((preset, i) => {
          const own = i >= 3
          return (
            <span key={`${own}-${preset.name}`} className={`composer-preset${same(preset.slots, slots) ? ' is-on' : ''}${own ? ' is-own' : ''}`}>
              <button type="button" onClick={() => setSlots(fit(preset.slots, size))} title={describeSet(fit(preset.slots, size).filter((s): s is AgentId => s !== null))} data-testid="composer-preset">
                {own && <Bookmark size={11} />}
                {preset.name}
              </button>
              {own && (
                <button
                  type="button"
                  className="composer-preset-x"
                  onClick={() => setPresets((list) => list.filter((p) => p.name !== preset.name))}
                  aria-label={L(`${preset.name}: sil`, `${preset.name}: delete`)}
                  data-testid="composer-preset-delete"
                >
                  <X size={10} />
                </button>
              )}
            </span>
          )
        })}
        {naming === null ? (
          <button type="button" className="composer-save" onClick={() => setNaming('')} disabled={chosen.length === 0} data-testid="composer-save">
            <Plus size={11} /> {L('Yadda saxla', 'Save')}
          </button>
        ) : (
          <input
            className="composer-name"
            autoFocus
            value={naming}
            maxLength={32}
            placeholder={L('Preset adı, Enter', 'Preset name, Enter')}
            onChange={(event) => setNaming(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                save(naming)
              }
            }}
            onBlur={() => save(naming)}
            data-testid="composer-name"
          />
        )}
      </div>

      <ol className={`composer-slots is-${size}`}>
        {slots.map((slot, i) => {
          const agent = slot ? agentOf(slot) : null
          const Icon = agent?.icon
          return (
            <li
              key={i}
              className={`composer-slot${agent ? '' : ' is-empty'}`}
              style={agent ? ({ '--tint': agent.tint } as React.CSSProperties) : undefined}
              data-testid="composer-slot"
              data-agent={slot ?? ''}
            >
              <div className="composer-slot-head">
                <span className="composer-slot-n">{i + 1}</span>
                {Icon && <Icon size={14} />}
                <span className="composer-slot-name">{agent ? agent.label : L('Boş', 'Empty')}</span>
              </div>
              <div className="composer-picks" role="radiogroup" aria-label={`Slot ${i + 1}`}>
                {pickable.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    role="radio"
                    aria-checked={slot === a.id}
                    className={`composer-pick${slot === a.id ? ' is-on' : ''}`}
                    style={{ '--tint': a.tint } as React.CSSProperties}
                    onClick={() => setSlots((s) => s.map((x, j) => (j === i ? a.id : x)))}
                    title={a.label}
                    aria-label={a.label}
                    data-testid={`slot-${a.id}`}
                  >
                    <a.icon size={13} />
                  </button>
                ))}
                <button
                  type="button"
                  role="radio"
                  aria-checked={slot === null}
                  className={`composer-pick is-none${slot === null ? ' is-on' : ''}`}
                  onClick={() => setSlots((s) => s.map((x, j) => (j === i ? null : x)))}
                  title={L('Boş saxla', 'Leave empty')}
                  aria-label={L('Boş', 'Empty')}
                  data-testid="slot-none"
                >
                  <X size={12} />
                </button>
              </div>
            </li>
          )
        })}
      </ol>

      <footer className="composer-foot">
        {mode === 'group' && (
          <label className="composer-hub">
            <input type="checkbox" checked={withHub} onChange={(event) => setWithHub(event.target.checked)} data-testid="composer-hub" />
            <Workflow size={13} /> Orkestratorla
          </label>
        )}
        <span className="composer-summary" data-testid="composer-summary">
          {chosen.length ? describeSet(chosen) : L('Heç bir slot seçilməyib', 'No slot picked')}
        </span>
        <button type="button" className="composer-launch" onClick={launch} disabled={chosen.length === 0} data-testid="composer-launch">
          <Play size={13} /> {L('İşə sal', 'Start')} · {chosen.length}
        </button>
      </footer>
    </div>
  )
}
