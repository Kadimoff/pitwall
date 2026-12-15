import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Check, Clock3, Copy, ListChecks, Send, Undo2, X } from 'lucide-react'
import { agentOf, knownAgent } from '../agents'
import { api, describe, type TaskMeta, type TaskText } from '../api'
import type { TerminalNode } from '../board'
import { COLUMNS, STATUS_LABEL, body, byId, takeCommand, waitingOn } from '../tasks'

export type TasksState =
  | { kind: 'loading' }
  | { kind: 'off' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; tasks: TaskMeta[]; problems: string[] }

/** A name from the board's agents gets its colour and icon; others stay plain. */
function Who({ name }: { name: string }) {
  const agent = knownAgent(name) ? agentOf(name) : null
  const Icon = agent?.icon
  return (
    <span className="who" style={agent ? { color: agent.tint } : undefined}>
      {Icon && <Icon size={11} strokeWidth={2.2} />}
      {name}
    </span>
  )
}

function TaskCard({ task, all, changed, onOpen, elsewhere }: { task: TaskMeta; all: TaskMeta[]; changed: boolean; onOpen: () => void; elsewhere: string | null }) {
  const waits = waitingOn(task, all)
  const worker = task.claimed_by ?? task.owner
  return (
    <button
      type="button"
      className={`task-card${changed ? ' is-changed' : ''}`}
      onClick={onOpen}
      data-testid="task-card"
      data-id={task.id}
      data-status={task.status}
    >
      <span className="task-card-top">
        <span className="task-id">{task.id}</span>
        <span className="task-role">{task.role}</span>
        {elsewhere && (
          <span className="task-ws" title={`Başqa workspace-in tapşırığı: ${elsewhere}`} data-testid="task-ws">
            {elsewhere}
          </span>
        )}
      </span>
      <span className="task-title">{task.title}</span>
      {(worker || waits.length > 0) && (
        <span className="task-card-foot">
          {worker && <Who name={worker} />}
          {waits.length > 0 && (
            <span className="task-waits" title={`Əvvəl bitməlidir: ${waits.join(', ')}`}>
              <Clock3 size={11} /> {waits.join(', ')}
            </span>
          )}
        </span>
      )}
    </button>
  )
}

/** `code` and **bold** inside a line; the rest is plain text. */
function inline(text: string): ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, i) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 1) return <code key={i}>{part.slice(1, -1)}</code>
    if (part.startsWith('**') && part.endsWith('**') && part.length > 3) return <strong key={i}>{part.slice(2, -2)}</strong>
    return <Fragment key={i}>{part.replace(/\[\[([^\]|]+)(\|([^\]]+))?\]\]/g, (_, target, __, label) => label ?? target)}</Fragment>
  })
}

/** Enough Markdown for a task file: headings, lists, check items, paragraphs. */
function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = []
  let list: ReactNode[] = []
  /** Index of a heading with nothing under it yet: an empty section is left out. */
  let bare = -1
  const flush = () => {
    if (list.length) {
      blocks.push(<ul key={`l${blocks.length}`}>{list}</ul>)
      bare = -1
    }
    list = []
  }
  const drop = () => {
    if (bare >= 0) blocks.splice(bare, 1)
    bare = -1
  }
  text.split('\n').forEach((raw, i) => {
    const line = raw.trimEnd()
    const heading = /^(#{1,4})\s+(.*)$/.exec(line)
    const check = /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/.exec(line)
    const item = /^\s*[-*]\s+(.*)$/.exec(line)
    if (heading) {
      flush()
      drop()
      bare = blocks.length
      blocks.push(<h4 key={i}>{inline(heading[2])}</h4>)
    } else if (check) {
      const done = check[1] !== ' '
      list.push(
        <li key={i} className={`check${done ? ' is-done' : ''}`}>
          <span className="check-box">{done && <Check size={10} strokeWidth={3} />}</span>
          <span>{inline(check[2])}</span>
        </li>,
      )
    } else if (item) {
      list.push(<li key={i}>{inline(item[1])}</li>)
    } else if (line.trim() === '') {
      flush()
    } else {
      flush()
      bare = -1
      blocks.push(<p key={i}>{inline(line)}</p>)
    }
  })
  flush()
  drop()
  return <div className="markdown">{blocks}</div>
}

function Detail({
  id,
  all,
  terminals,
  isLive,
  onBack,
  onGive,
  onDecided,
}: {
  id: string
  all: TaskMeta[]
  terminals: TerminalNode[]
  isLive: (session: string | null) => boolean
  onBack: () => void
  onGive: (card: TerminalNode, text: string) => Promise<boolean>
  onDecided: (id: string, approved: boolean) => void
}) {
  const [task, setTask] = useState<TaskText | null>(null)
  const [error, setError] = useState('')
  const listed = all.find((t) => t.id === id)
  const stamp = listed ? `${listed.status}:${listed.updated}:${listed.claimed_by ?? ''}` : ''

  useEffect(() => {
    let stale = false
    api.task(id).then(
      (loaded) => !stale && setTask(loaded),
      (err) => !stale && setError(describe(err)),
    )
    return () => {
      stale = true
    }
    // Read again when the list shows the task changed.
  }, [id, stamp])

  const live = terminals.filter((card) => isLive(card.data.session))
  const preferred = useMemo(() => {
    const wanted = listed?.claimed_by ?? listed?.owner
    return (
      live.find((card) => card.data.agent === wanted) ??
      live.find((card) => card.data.agent !== 'shell') ??
      live[0] ??
      null
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps -- choose once per task and set of cards
  }, [id, live.map((card) => card.id).join()])
  const [chosen, setChosen] = useState<string>('')
  useEffect(() => setChosen(preferred?.id ?? ''), [preferred])
  const [sent, setSent] = useState(false)
  const target = live.find((card) => card.id === chosen) ?? null

  const give = async () => {
    if (!target) return
    if (await onGive(target, takeCommand(id))) {
      setSent(true)
      window.setTimeout(() => setSent(false), 2400)
    }
  }

  const meta = task ?? listed
  return (
    <div className="task-detail" data-testid="task-detail">
      <div className="task-detail-head">
        <button type="button" className="icon-button" onClick={onBack} title="Lövhəyə qayıt" aria-label="Lövhəyə qayıt">
          <ArrowLeft size={15} />
        </button>
        <span className="task-id">{id}</span>
        {meta && <span className={`task-status status-${meta.status}`}>{STATUS_LABEL[meta.status]}</span>}
      </div>
      {meta && <h3 className="task-detail-title">{meta.title}</h3>}
      {meta && (
        <dl className="task-facts">
          <dt>Rol</dt>
          <dd>{meta.role}</dd>
          {meta.owner && (
            <>
              <dt>Sahibi</dt>
              <dd>
                <Who name={meta.owner} />
              </dd>
            </>
          )}
          {meta.claimed_by && (
            <>
              <dt>İşləyir</dt>
              <dd>
                <Who name={meta.claimed_by} />
              </dd>
            </>
          )}
          {meta.depends_on.length > 0 && (
            <>
              <dt>Əvvəl</dt>
              <dd className="task-files">
                {meta.depends_on.map((dep) => {
                  const done = all.find((t) => t.id === dep)?.status === 'done'
                  return (
                    <code key={dep} className={done ? 'is-done' : 'is-waiting'} title={done ? 'bitib' : 'hələ bitməyib'}>
                      {dep}
                    </code>
                  )
                })}
              </dd>
            </>
          )}
          {meta.files.length > 0 && (
            <>
              <dt>Fayllar</dt>
              <dd className="task-files">{meta.files.map((f) => <code key={f}>{f}</code>)}</dd>
            </>
          )}
          <dt>Yeniləndi</dt>
          <dd>{meta.updated}</dd>
        </dl>
      )}
      <div className="task-text">
        {task ? <Markdown text={body(task.text)} /> : error ? <p className="task-error">{error}</p> : <p className="task-muted">Yüklənir…</p>}
      </div>
      {meta?.status === 'review' && task && (
        <Decide
          id={id}
          onDone={(updated, approved) => {
            setTask(updated)
            onDecided(id, approved)
          }}
        />
      )}
      <div className="task-give">
        {live.length === 0 ? (
          <span className="task-muted">Lövhədə işləyən agent yoxdur: əvvəlcə birini yarat.</span>
        ) : (
          <>
            <select
              value={chosen}
              onChange={(event) => setChosen(event.target.value)}
              aria-label="Hansı agentə"
              data-testid="give-select"
            >
              {live.map((card) => (
                <option key={card.id} value={card.id}>
                  {card.data.name} · {agentOf(card.data.agent).label}
                </option>
              ))}
            </select>
            <button type="button" className="button button-accent" onClick={() => void give()} disabled={!target} data-testid="give-button">
              {sent ? <Check size={13} /> : <Send size={13} />} {sent ? 'Göndərildi' : 'Agentə ver'}
            </button>
          </>
        )}
        <span className="task-give-hint">
          yazılacaq: <code>{takeCommand(id)}</code>
        </span>
      </div>
    </div>
  )
}

/** Approve, or send back with a reason: the person's decision on a task in review. */
function Decide({ id, onDone }: { id: string; onDone: (task: TaskText, approved: boolean) => void }) {
  const [rejecting, setRejecting] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const decide = async (approved: boolean) => {
    setBusy(true)
    setError('')
    try {
      const note = text.trim()
      const updated = await api.review(id, approved ? { verdict: 'approve', ...(note ? { note } : {}) } : { verdict: 'reject', reason: note })
      onDone(updated, approved)
    } catch (err) {
      setError(describe(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={`task-decide${rejecting ? ' is-rejecting' : ''}`} data-testid="task-decide">
      <label className="task-decide-label">
        {rejecting ? 'Nə düzəlməlidir? (agent bunu görəcək)' : 'Qeyd (könüllü)'}
        <textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={rejecting ? 3 : 2}
          placeholder={rejecting ? 'Səbəb: nə çatmır, nə səhvdir' : 'Məs.: yoxladım, işləyir'}
          data-testid="review-text"
        />
      </label>
      {error && <p className="task-error">{error}</p>}
      <div className="task-decide-actions">
        {rejecting ? (
          <>
            <button key="cancel" type="button" className="button" onClick={() => setRejecting(false)} disabled={busy}>
              Ləğv et
            </button>
            <button
              key="send-back"
              type="button"
              className="button button-danger"
              onClick={() => void decide(false)}
              disabled={busy || !text.trim()}
              title={text.trim() ? 'Tapşırıq «Görüləcək»-ə qayıdır' : 'Əvvəl səbəbi yaz'}
              data-testid="review-reject-confirm"
            >
              <Undo2 size={13} /> Geri qaytar
            </button>
          </>
        ) : (
          <>
            <button key="reject" type="button" className="button" onClick={() => setRejecting(true)} disabled={busy} data-testid="review-reject">
              <Undo2 size={13} /> Rədd et
            </button>
            <button key="approve" type="button" className="button button-ok" onClick={() => void decide(true)} disabled={busy} data-testid="review-approve">
              <Check size={13} /> Qəbul et
            </button>
          </>
        )}
      </div>
    </div>
  )
}

const EMPTY_COLUMN: Record<TaskMeta['status'], string> = {
  todo: 'Növbədə iş yoxdur',
  in_progress: 'Hazırda heç kim işləmir',
  review: 'Yoxlanacaq iş yoxdur',
  done: 'Hələ bitən yoxdur',
}

/** Copies `text`; says so for a moment. */
function CopyButton({ text, label = 'Kopyala' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const timer = window.setTimeout(() => setDone(false), 1600)
    return () => window.clearTimeout(timer)
  }, [done])
  return (
    <button
      type="button"
      className={`chip-button${done ? ' is-done' : ''}`}
      onClick={() => void navigator.clipboard?.writeText(text).then(() => setDone(true))}
      data-testid="copy-command"
    >
      {done ? <Check size={13} /> : <Copy size={13} />}
      {done ? 'Kopyalandı' : label}
    </button>
  )
}

export function TasksPanel({
  state,
  terminals,
  isLive,
  onClose,
  onGive,
  onDecided,
  tab,
  tabs,
}: {
  state: TasksState
  /** The workspace on screen, and every workspace's name. */
  tab: string
  tabs: readonly { id: string; name: string }[]
  terminals: TerminalNode[]
  isLive: (session: string | null) => boolean
  onClose: () => void
  onGive: (card: TerminalNode, text: string) => Promise<boolean>
  onDecided: (id: string, approved: boolean) => void
}) {
  const [open, setOpen] = useState<string | null>(null)

  // Cards whose status just changed light up for a moment.
  const seen = useRef(new Map<string, string>())
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    if (state.kind !== 'ready') return
    const fresh = new Set<string>()
    for (const task of state.tasks) {
      const before = seen.current.get(task.id)
      if (before !== undefined && before !== task.status) fresh.add(task.id)
      seen.current.set(task.id, task.status)
    }
    if (fresh.size === 0) return
    setChanged(fresh)
    const timer = window.setTimeout(() => setChanged(new Set()), 1600)
    return () => window.clearTimeout(timer)
  }, [state])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || (event.target as HTMLElement | null)?.closest?.('.xterm, input, textarea')) return
      if (open) setOpen(null)
      else onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const tasks = state.kind === 'ready' ? [...state.tasks].sort(byId) : []
  // Each workspace has its own tasks; those of none belong everywhere.
  const [scope, setScope] = useState<'here' | 'all'>(() => (window.localStorage.getItem('orch.tasksScope') === 'all' ? 'all' : 'here'))
  const pickScope = (next: 'here' | 'all') => {
    setScope(next)
    window.localStorage.setItem('orch.tasksScope', next)
  }
  const here = tasks.filter((t) => !t.workspace || t.workspace === tab)
  const shown = scope === 'all' ? tasks : here
  const scoped = tasks.some((t) => t.workspace)
  const wsName = (t: TaskMeta) => (t.workspace && t.workspace !== tab ? (tabs.find((x) => x.id === t.workspace)?.name ?? 'silinmiş workspace') : null)
  const active = shown.filter((t) => t.status === 'in_progress').length

  return (
    <aside className="tasks-panel" data-testid="tasks-panel" aria-label="Tapşırıqlar">
      <header className="tasks-head">
        <ListChecks size={15} />
        <h2>Tapşırıqlar</h2>
        {state.kind === 'ready' && (
          <span className="tasks-sub">
            {shown.length} tapşırıq · {active} işdə
          </span>
        )}
        <span className="tasks-live" title="Hər 1,5 saniyədə yenilənir">
          <span className="live-dot" /> canlı
        </span>
        <button type="button" className="icon-button" onClick={onClose} title="Bağla (Esc)" aria-label="Bağla">
          <X size={15} />
        </button>
      </header>

      {state.kind === 'loading' && <p className="tasks-note">Yüklənir…</p>}
      {state.kind === 'off' && (
        <div className="tasks-empty" data-testid="tasks-off">
          <p>
            Bu server tapşırıq qovluğu olmadan işləyir. Layihənin kökündə <code>orch serve --local</code> ilə başlat: tapşırıqlar{' '}
            <code>obsidian/Tapşırıqlar</code>-dan oxunur.
          </p>
          <CopyButton text="orch serve --local" />
        </div>
      )}
      {state.kind === 'error' && <p className="tasks-note tasks-error">Tapşırıqları oxumaq olmadı: {state.message}</p>}

      {state.kind === 'ready' &&
        (tasks.length === 0 && state.problems.length === 0 ? (
          <div className="tasks-empty" data-testid="tasks-empty">
            <p>
              Hələ tapşırıq yoxdur. Planner agentə (məs. <code>claude</code>) de: «… üçün tapşırıqlar yarat». O,{' '}
              <code>create_task</code> ilə yaradacaq, burada dərhal görünəcək.
            </p>
            <CopyButton text="Bu layihə üçün tapşırıqlar yarat" label="Əmri kopyala" />
          </div>
        ) : open ? (
          <Detail id={open} all={tasks} terminals={terminals} isLive={isLive} onBack={() => setOpen(null)} onGive={onGive} onDecided={onDecided} />
        ) : (
          <>
            {scoped && (
              <div className="mission-filters tasks-scope" role="tablist" aria-label="Hansı workspace">
                <button type="button" role="tab" aria-selected={scope === 'here'} className={`mission-filter${scope === 'here' ? ' is-on' : ''}`} onClick={() => pickScope('here')} data-testid="tasks-scope-here">
                  Bu workspace <span className="col-count">{here.length}</span>
                </button>
                <button type="button" role="tab" aria-selected={scope === 'all'} className={`mission-filter${scope === 'all' ? ' is-on' : ''}`} onClick={() => pickScope('all')} data-testid="tasks-scope-all">
                  Hamısı <span className="col-count">{tasks.length}</span>
                </button>
              </div>
            )}
            {state.problems.length > 0 && (
              <p className="tasks-note tasks-error" title={state.problems.join('\n')}>
                {state.problems.length} fayl oxunmadı (üstünə gəl: səbəb)
              </p>
            )}
            <div className="kanban">
              {COLUMNS.map((column) => {
                const items = shown.filter((t) => t.status === column.status)
                return (
                  <section key={column.status} className={`kanban-col col-${column.status}`} data-testid={`col-${column.status}`}>
                    <h3>
                      <span className={`col-dot status-${column.status}`} />
                      {column.label}
                      <span className="col-count">{items.length}</span>
                    </h3>
                    <div className="kanban-list">
                      {items.map((task) => (
                        <TaskCard key={task.id} task={task} all={tasks} changed={changed.has(task.id)} onOpen={() => setOpen(task.id)} elsewhere={wsName(task)} />
                      ))}
                      {items.length === 0 && <span className="kanban-empty">{EMPTY_COLUMN[column.status]}</span>}
                    </div>
                  </section>
                )
              })}
            </div>
          </>
        ))}
    </aside>
  )
}
