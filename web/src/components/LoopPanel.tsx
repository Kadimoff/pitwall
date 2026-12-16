import { useEffect, useState } from 'react'
import { useReactFlow, ViewportPortal } from '@xyflow/react'
import { Check, Repeat, Square, X } from 'lucide-react'
import { api, describe, type LoopInfo, type LoopTrigger } from '../api'
import type { TerminalNode } from '../board'
import { L } from '../i18n'

const POLL_MS = 1000

const REASONS: Record<string, string> = {
  goal: L('məqsədə çatdı', 'goal reached'),
  runs: L('say limiti doldu', 'run limit reached'),
  time: L('vaxt limiti doldu', 'time limit reached'),
  ended: L('konsol bitdi', 'console ended'),
  stopped: L('dayandırıldı', 'stopped'),
}

export function triggerLabel(trigger: LoopTrigger): string {
  if (trigger.kind === 'every') return L(`hər ${trigger.secs} s`, `every ${trigger.secs} s`)
  if (trigger.kind === 'idle') return L('boşalanda', 'when idle')
  return L(`«${trigger.text}» görünəndə`, `when «${trigger.text}» shows`)
}

const count = (loop: LoopInfo) => (loop.max_runs ? `${loop.runs}/${loop.max_runs}` : `${loop.runs}`)

/**
 * Loops on the board (T-054): above each console its loop (trigger, runs,
 * «Dayandır»), and above the one picked console «Loop» to start one. The
 * loop itself runs in the server; this only shows it and starts or stops it.
 */
export function LoopLayer({ cards }: { cards: TerminalNode[] }) {
  const flow = useReactFlow()
  const [loops, setLoops] = useState<LoopInfo[]>([])
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const [form, setForm] = useState<string | null>(null)
  const watching = cards.length > 0

  useEffect(() => {
    if (!watching) return
    let alive = true
    const load = () =>
      api.loops().then(
        (r) => alive && setLoops(r.loops),
        () => {},
      )
    load()
    const timer = window.setInterval(load, POLL_MS)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [watching])

  const picked = cards.filter((c) => c.selected)
  return (
    <ViewportPortal>
      {cards.map((card) => {
        const session = card.data.session
        if (!session) return null
        const node = flow.getInternalNode(card.id)
        if (!node) return null
        const { x, y } = node.internals.positionAbsolute
        const width = node.measured.width ?? card.width ?? 520
        const mine = loops.filter((l) => l.session === session)
        const loop = mine[mine.length - 1]
        const showLoop = loop && !hidden.has(loop.id)
        const canAdd = picked.length === 1 && picked[0].id === card.id && loop?.state !== 'running'
        if (!showLoop && !canAdd && form !== card.id) return null
        return (
          <div key={card.id} className="loop-anchor nodrag nopan" style={{ transform: `translate(${x + width}px, ${y}px)` }} data-testid="loop-anchor" data-card={card.data.name}>
            <div className="loop-row">
              {showLoop && (
                <div className={`loop-chip is-${loop.state}`} data-testid="loop-chip" data-state={loop.state} data-runs={loop.runs} title={loop.text}>
                  {loop.state === 'running' ? <Repeat size={12} className="loop-spin" /> : <Check size={12} />}
                  <span className="loop-what">{triggerLabel(loop.trigger)}</span>
                  <span className="loop-count">{count(loop)}</span>
                  {loop.state === 'running' ? (
                    <button
                      type="button"
                      className="loop-stop"
                      onClick={() => {
                        api.stopLoop(loop.id).then(
                          () => setLoops((all) => all.map((l) => (l.id === loop.id ? { ...l, state: 'stopped', reason: 'stopped' } : l))),
                          () => {},
                        )
                      }}
                      title={L('Loop-u dayandır', 'Stop the loop')}
                      data-testid="loop-stop"
                    >
                      <Square size={9} fill="currentColor" /> {L('Dayandır', 'Stop')}
                    </button>
                  ) : (
                    <>
                      <span className="loop-reason" data-testid="loop-reason">
                        {REASONS[loop.reason ?? ''] ?? loop.reason}
                      </span>
                      <button type="button" className="loop-x" onClick={() => setHidden((h) => new Set(h).add(loop.id))} aria-label={L('Gizlət', 'Hide')} data-testid="loop-hide">
                        <X size={11} />
                      </button>
                    </>
                  )}
                </div>
              )}
              {canAdd && form !== card.id && (
                <button type="button" className="loop-add" onClick={() => setForm(card.id)} title={L('Bu konsola təkrarlanan əmr qoy', 'Give this console a repeating command')} data-testid="loop-add">
                  <Repeat size={12} /> Loop
                </button>
              )}
            </div>
            {form === card.id && (
              <LoopForm
                session={session}
                onDone={(started) => {
                  setForm(null)
                  if (started) setLoops((all) => [...all, started])
                }}
              />
            )}
          </div>
        )
      })}
    </ViewportPortal>
  )
}

function LoopForm({ session, onDone }: { session: string; onDone: (started: LoopInfo | null) => void }) {
  const [text, setText] = useState('')
  const [kind, setKind] = useState<LoopTrigger['kind']>('every')
  const [secs, setSecs] = useState('30')
  const [match, setMatch] = useState('')
  const [goal, setGoal] = useState('')
  const [runs, setRuns] = useState('10')
  const [mins, setMins] = useState('')
  const [error, setError] = useState('')

  const start = async () => {
    const trigger: LoopTrigger = kind === 'every' ? { kind, secs: Number(secs) } : kind === 'idle' ? { kind } : { kind, text: match }
    const maxRuns = runs.trim() ? Number(runs) : undefined
    const maxSecs = mins.trim() ? Math.round(Number(mins) * 60) : undefined
    if (!maxRuns && !maxSecs) return setError(L('Say və ya vaxt limiti ver: limitsiz loop olmur.', 'Give a run or time limit: a loop cannot be endless.'))
    try {
      onDone(await api.startLoop({ session, text, trigger, goal: goal.trim() || undefined, max_runs: maxRuns, max_secs: maxSecs }))
    } catch (err) {
      setError(describe(err))
    }
  }

  return (
    <form
      className="loop-form"
      onSubmit={(e) => {
        e.preventDefault()
        void start()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onDone(null)
        e.stopPropagation()
      }}
      data-testid="loop-form"
    >
      <label>
        {L('Əmr', 'Command')}
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={L('məs. npm test', 'e.g. npm test')} autoFocus data-testid="loop-text" />
      </label>
      <label>
        {L('Nə vaxt', 'When')}
        <select value={kind} onChange={(e) => setKind(e.target.value as LoopTrigger['kind'])} data-testid="loop-trigger">
          <option value="every">{L('Hər N saniyədən bir', 'Every N seconds')}</option>
          <option value="idle">{L('Konsol boşalanda', 'When the console is idle')}</option>
          <option value="output">{L('Çıxışda mətn görünəndə', 'When text shows in the output')}</option>
        </select>
      </label>
      {kind === 'every' && (
        <label>
          {L('Saniyə', 'Seconds')}
          <input type="number" min={1} value={secs} onChange={(e) => setSecs(e.target.value)} data-testid="loop-secs" />
        </label>
      )}
      {kind === 'output' && (
        <label>
          {L('Mətn', 'Text')}
          <input value={match} onChange={(e) => setMatch(e.target.value)} placeholder={L('məs. Ready', 'e.g. Ready')} data-testid="loop-match" />
        </label>
      )}
      <label>
        {L('Məqsəd (istəyə görə)', 'Goal (optional)')}
        <input value={goal} onChange={(e) => setGoal(e.target.value)} placeholder={L('görünəndə dayan, məs. 0 failed', 'stop when it shows, e.g. 0 failed')} data-testid="loop-goal" />
      </label>
      <div className="loop-limits">
        <label>
          {L('Say limiti', 'Run limit')}
          <input type="number" min={1} value={runs} onChange={(e) => setRuns(e.target.value)} data-testid="loop-runs" />
        </label>
        <label>
          {L('Vaxt limiti, dəq', 'Time limit, min')}
          <input type="number" min={1} value={mins} onChange={(e) => setMins(e.target.value)} placeholder="—" data-testid="loop-mins" />
        </label>
      </div>
      {error && (
        <p className="loop-error" data-testid="loop-error">
          {error}
        </p>
      )}
      <div className="loop-actions">
        <button type="button" className="chip-button" onClick={() => onDone(null)}>
          {L('Ləğv et', 'Cancel')}
        </button>
        <button type="submit" className="chip-button is-primary" data-testid="loop-start">
          {L('Başlat', 'Start')}
        </button>
      </div>
    </form>
  )
}
