import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Ban, Check, CheckCheck, Clock3, Copy, ListChecks, Send, ShieldCheck, Undo2, X } from 'lucide-react'
import { agentOf, knownAgent } from '../agents'
import { api, describe, type TaskMeta, type TaskText } from '../api'
import type { TerminalNode } from '../board'
import { COLUMNS, STATUS_LABEL, body, byId, settled, takeCommand, waitingOn } from '../tasks'
import { L, lang } from '../i18n'
import { usePanelWidth } from './PanelResize'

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
          <span className="task-ws" title={L(`Başqa workspace-in tapşırığı: ${elsewhere}`, `A task of another workspace: ${elsewhere}`)} data-testid="task-ws">
            {elsewhere}
          </span>
        )}
      </span>
      <span className="task-title">{task.title}</span>
      {task.status === 'review' && task.reviewed_by && (
        <span className="task-checked" title={L(`${task.reviewed_by} yoxlayıb qəbul etməyi təklif edir; son söz sənindir`, `${task.reviewed_by} checked it and suggests approving; the last word is yours`)} data-testid="task-checked">
          <ShieldCheck size={11} /> {L(`${task.reviewed_by} yoxladı`, `checked by ${task.reviewed_by}`)}
        </span>
      )}
      {(worker || waits.length > 0) && (
        <span className="task-card-foot">
          {worker && <Who name={worker} />}
          {waits.length > 0 && (
            <span className="task-waits" title={L(`Əvvəl bitməlidir: ${waits.join(', ')}`, `Must finish first: ${waits.join(', ')}`)}>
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

/**
 * The sections the server writes into a task file, in Azerbaijani, and what an
 * English interface calls them (S-95). The file stays as it is; a heading not
 * named here shows as written.
 */
const SECTION_EN: Record<string, string> = {
  Tapşırıq: 'Task',
  Meyar: 'Criteria',
  Kontekst: 'Context',
  Nəticə: 'Result',
  Review: 'Review',
  Qeyd: 'Note',
}

/** A section heading in the interface's language. */
function sectionName(heading: string): string {
  return lang === 'en' ? (SECTION_EN[heading.trim()] ?? heading) : heading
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
      blocks.push(<h4 key={i}>{inline(sectionName(heading[2]))}</h4>)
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
  canDecide,
  onCancelled,
}: {
  id: string
  all: TaskMeta[]
  terminals: TerminalNode[]
  isLive: (session: string | null) => boolean
  onBack: () => void
  onGive: (card: TerminalNode, text: string) => Promise<boolean>
  onDecided: (id: string, approved: boolean) => void
  canDecide: boolean
  onCancelled: (id: string) => void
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
        <button type="button" className="icon-button" onClick={onBack} title={L('Siyahıya qayıt', 'Back to the list')} aria-label={L('Siyahıya qayıt', 'Back to the list')}>
          <ArrowLeft size={15} />
        </button>
        <span className="task-id">{id}</span>
        {meta && <span className={`task-status status-${meta.status}`}>{STATUS_LABEL[meta.status]}</span>}
      </div>
      {meta && <h3 className="task-detail-title">{meta.title}</h3>}
      {meta && (
        <dl className="task-facts">
          <dt>{L('Rol', 'Role')}</dt>
          <dd>{meta.role}</dd>
          {meta.owner && (
            <>
              <dt>{L('Sahibi', 'Owner')}</dt>
              <dd>
                <Who name={meta.owner} />
              </dd>
            </>
          )}
          {meta.claimed_by && (
            <>
              <dt>{L('İşləyir', 'Working')}</dt>
              <dd>
                <Who name={meta.claimed_by} />
              </dd>
            </>
          )}
          {meta.depends_on.length > 0 && (
            <>
              <dt>{L('Əvvəl', 'After')}</dt>
              <dd className="task-files">
                {meta.depends_on.map((dep) => {
                  const status = all.find((t) => t.id === dep)?.status
                  const done = settled(status)
                  return (
                    <code key={dep} className={done ? 'is-done' : 'is-waiting'} title={done ? STATUS_LABEL[status!] : L('hələ bitməyib', 'not done yet')}>
                      {dep}
                    </code>
                  )
                })}
              </dd>
            </>
          )}
          {meta.files.length > 0 && (
            <>
              <dt>{L('Fayllar', 'Files')}</dt>
              <dd className="task-files">{meta.files.map((f) => <code key={f}>{f}</code>)}</dd>
            </>
          )}
          <dt>{L('Yeniləndi', 'Updated')}</dt>
          <dd>{meta.updated}</dd>
        </dl>
      )}
      <div className="task-text">
        {task ? <Markdown text={body(task.text)} /> : error ? <p className="task-error">{error}</p> : <p className="task-muted">{L('Yüklənir…', 'Loading…')}</p>}
      </div>
      {canDecide && meta?.status === 'review' && task && (
        <Decide
          id={id}
          onDone={(updated, approved) => {
            setTask(updated)
            onDecided(id, approved)
          }}
        />
      )}
      {canDecide && meta && !settled(meta.status) && task && (
        <CancelTask
          id={id}
          onDone={(updated) => {
            setTask(updated)
            onCancelled(id)
          }}
        />
      )}
      <div className="task-give">
        {live.length === 0 ? (
          <span className="task-muted">{L('Lövhədə işləyən agent yoxdur: əvvəlcə birini yarat.', 'No agent is running on the board: add one first.')}</span>
        ) : (
          <>
            <select
              value={chosen}
              onChange={(event) => setChosen(event.target.value)}
              aria-label={L('Hansı agentə', 'To which agent')}
              data-testid="give-select"
            >
              {live.map((card) => (
                <option key={card.id} value={card.id}>
                  {card.data.name} · {agentOf(card.data.agent).label}
                </option>
              ))}
            </select>
            <button type="button" className="button button-accent" onClick={() => void give()} disabled={!target} data-testid="give-button">
              {sent ? <Check size={13} /> : <Send size={13} />} {sent ? L('Göndərildi', 'Sent') : L('Agentə ver', 'Give to the agent')}
            </button>
          </>
        )}
        <span className="task-give-hint">
          {L('yazılacaq', 'types')}: <code>{takeCommand(id)}</code>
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
        {rejecting ? L('Nə düzəlməlidir? (agent bunu görəcək)', 'What must be fixed? (the agent sees this)') : L('Qeyd (könüllü)', 'Note (optional)')}
        <textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={rejecting ? 3 : 2}
          placeholder={rejecting ? L('Səbəb: nə çatmır, nə səhvdir', 'Why: what is missing, what is wrong') : L('Məs.: yoxladım, işləyir', 'E.g.: checked, it works')}
          data-testid="review-text"
        />
      </label>
      {error && <p className="task-error">{error}</p>}
      <div className="task-decide-actions">
        {rejecting ? (
          <>
            <button key="cancel" type="button" className="button" onClick={() => setRejecting(false)} disabled={busy}>
              {L('Ləğv et', 'Cancel')}
            </button>
            <button
              key="send-back"
              type="button"
              className="button button-danger"
              onClick={() => void decide(false)}
              disabled={busy || !text.trim()}
              title={text.trim() ? L('Tapşırıq «Görüləcək»-ə qayıdır', 'The task goes back to «To do»') : L('Əvvəl səbəbi yaz', 'Write the reason first')}
              data-testid="review-reject-confirm"
            >
              <Undo2 size={13} /> {L('Geri qaytar', 'Send back')}
            </button>
          </>
        ) : (
          <>
            <button key="reject" type="button" className="button" onClick={() => setRejecting(true)} disabled={busy} data-testid="review-reject">
              <Undo2 size={13} /> {L('Rədd et', 'Reject')}
            </button>
            <button key="approve" type="button" className="button button-ok" onClick={() => void decide(true)} disabled={busy} data-testid="review-approve">
              <Check size={13} /> {L('Qəbul et', 'Approve')}
            </button>
          </>
        )}
      </div>
    </div>
  )
}

/** Cancel a task not done yet, with the reason; asked for before it is sent (D-021). */
function CancelTask({ id, onDone }: { id: string; onDone: (task: TaskText) => void }) {
  const [asking, setAsking] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const cancel = async () => {
    setBusy(true)
    setError('')
    try {
      onDone(await api.cancelTask(id, reason.trim()))
    } catch (err) {
      setError(describe(err))
    } finally {
      setBusy(false)
    }
  }

  if (!asking) {
    return (
      <div className="task-cancel">
        <button type="button" className="button" onClick={() => setAsking(true)} data-testid="task-cancel">
          <Ban size={13} /> {L('Tapşırığı ləğv et', 'Cancel the task')}
        </button>
      </div>
    )
  }
  return (
    <div className="task-decide is-rejecting" data-testid="task-cancel-form">
      <label className="task-decide-label">
        {L('Niyə ləğv edilir? (tapşırığın Review bölməsinə yazılır)', 'Why is it cancelled? (written to the task’s Review section)')}
        <textarea
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          rows={2}
          placeholder={L('Məs.: T-161 bu işi gördü', 'E.g.: T-161 did this work')}
          data-testid="task-cancel-reason"
        />
      </label>
      {error && <p className="task-error">{error}</p>}
      <div className="task-decide-actions">
        <button type="button" className="button" onClick={() => setAsking(false)} disabled={busy}>
          {L('Saxla', 'Keep it')}
        </button>
        <button
          type="button"
          className="button button-danger"
          onClick={() => void cancel()}
          disabled={busy || !reason.trim()}
          title={reason.trim() ? L('Heç kim onu götürə bilməyəcək', 'Nobody will be able to take it') : L('Əvvəl səbəbi yaz', 'Write the reason first')}
          data-testid="task-cancel-confirm"
        >
          <Ban size={13} /> {L('Ləğv et', 'Cancel it')}
        </button>
      </div>
    </div>
  )
}

const EMPTY_COLUMN: Record<Exclude<TaskMeta['status'], 'cancelled'>, string> = {
  todo: L('Növbədə iş yoxdur', 'Nothing queued'),
  in_progress: L('Hazırda heç kim işləmir', 'Nobody is working now'),
  review: L('Yoxlanacaq iş yoxdur', 'Nothing to review'),
  done: L('Hələ bitən yoxdur', 'Nothing done yet'),
}

/** Copies `text`; says so for a moment. */
function CopyButton({ text, label = L('Kopyala', 'Copy') }: { text: string; label?: string }) {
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
      {done ? L('Kopyalandı', 'Copied') : label}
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
  onApprovedMany,
  canDecide,
  onCancelled,
  tab,
  tabs,
}: {
  state: TasksState
  /** Whether the person decides on tasks (approve, reject, cancel): in server mode root and admins only. */
  canDecide: boolean
  onCancelled: (id: string) => void
  /** Several tasks approved at once: which went through, and which did not (with why). */
  onApprovedMany: (approved: string[], failed: string[]) => void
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
  const wsName = (t: TaskMeta) => (t.workspace && t.workspace !== tab ? (tabs.find((x) => x.id === t.workspace)?.name ?? L('silinmiş workspace', 'deleted workspace')) : null)
  const active = shown.filter((t) => t.status === 'in_progress').length
  const cancelled = shown.filter((t) => t.status === 'cancelled')

  // Several tasks in review approved with one click (D-021).
  const inReview = shown.filter((t) => t.status === 'review').map((t) => t.id)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [approving, setApproving] = useState(false)
  const reviewKey = inReview.join()
  useEffect(() => {
    // A task that left review (approved elsewhere, sent back) is no longer picked.
    setPicked((now) => {
      const kept = [...now].filter((id) => inReview.includes(id))
      return kept.length === now.size ? now : new Set(kept)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the ids in review
  }, [reviewKey])
  const pick = (id: string, on: boolean) =>
    setPicked((now) => {
      const next = new Set(now)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  const approvePicked = async () => {
    setApproving(true)
    const approved: string[] = []
    const failed: string[] = []
    for (const id of [...picked].sort()) {
      try {
        await api.review(id, { verdict: 'approve' })
        approved.push(id)
      } catch (err) {
        failed.push(`${id}: ${describe(err)}`)
      }
    }
    setApproving(false)
    setPicked(new Set())
    onApprovedMany(approved, failed)
  }

  // The panel's width, dragged from its left edge and remembered (S-109); until then as wide as the screen allows, up to 780.
  const { panelRef, style: widthStyle, handle } = usePanelWidth<HTMLElement>('orch.tasksWidth', 520, () => Math.min(780, Math.max(520, window.innerWidth - 360)), 'tasks-resize')

  return (
    <aside className="tasks-panel" data-testid="tasks-panel" aria-label={L('Tapşırıqlar', 'Tasks')} ref={panelRef} style={widthStyle}>
      {handle}
      <header className="tasks-head">
        <ListChecks size={15} />
        <h2>{L('Tapşırıqlar', 'Tasks')}</h2>
        {state.kind === 'ready' && (
          <span className="tasks-sub">
            {L(`${shown.length - cancelled.length} tapşırıq · ${active} işdə`, `${shown.length - cancelled.length} ${shown.length - cancelled.length === 1 ? 'task' : 'tasks'} · ${active} in progress`)}
          </span>
        )}
        <span className="tasks-live" title={L('Hər 1,5 saniyədə yenilənir', 'Refreshes every 1.5 seconds')}>
          <span className="live-dot" /> {L('canlı', 'live')}
        </span>
        <button type="button" className="icon-button" onClick={onClose} title={L('Bağla (Esc)', 'Close (Esc)')} aria-label={L('Bağla', 'Close')}>
          <X size={15} />
        </button>
      </header>

      {state.kind === 'loading' && <p className="tasks-note">{L('Yüklənir…', 'Loading…')}</p>}
      {state.kind === 'off' && (
        <div className="tasks-empty" data-testid="tasks-off">
          {lang === 'en' ? (
            <p>
              This project has no task folder, so the task tools are off. Run <code>pitwall init</code> at the project's root: it
              makes <code>obsidian/Tapşırıqlar</code>, <code>Jurnal</code> and the agents' rules. Then start the server there
              again: <code>pitwall serve --local</code>.
            </p>
          ) : (
            <p>
              Bu layihədə tapşırıq qovluğu yoxdur, ona görə tapşırıq alətləri sönülüdür. Layihənin kökündə{' '}
              <code>pitwall init</code> işlət: <code>obsidian/Tapşırıqlar</code>, <code>Jurnal</code> və agentlərin qaydaları
              yaranır. Sonra serveri orada yenidən başlat: <code>pitwall serve --local</code>.
            </p>
          )}
          <CopyButton text="pitwall init" />
        </div>
      )}
      {state.kind === 'error' && <p className="tasks-note tasks-error">
          {L('Tapşırıqları oxumaq olmadı', 'Could not read the tasks')}: {state.message}
        </p>}

      {state.kind === 'ready' &&
        (tasks.length === 0 && state.problems.length === 0 ? (
          <div className="tasks-empty" data-testid="tasks-empty">
            {lang === 'en' ? (
              <p>
                No tasks yet. Tell the planner agent (e.g. <code>claude</code>): «make tasks for …». It makes them with{' '}
                <code>create_task</code> and they show here at once.
              </p>
            ) : (
              <p>
                Hələ tapşırıq yoxdur. Planner agentə (məs. <code>claude</code>) de: «… üçün tapşırıqlar yarat». O,{' '}
                <code>create_task</code> ilə yaradacaq, burada dərhal görünəcək.
              </p>
            )}
            <CopyButton text={L('Bu layihə üçün tapşırıqlar yarat', 'Make tasks for this project')} label={L('Əmri kopyala', 'Copy the command')} />
          </div>
        ) : open ? (
          <Detail id={open} all={tasks} terminals={terminals} isLive={isLive} onBack={() => setOpen(null)} onGive={onGive} onDecided={onDecided} canDecide={canDecide} onCancelled={onCancelled} />
        ) : (
          <>
            {scoped && (
              <div className="mission-filters tasks-scope" role="tablist" aria-label={L('Hansı workspace', 'Which workspace')}>
                <button type="button" role="tab" aria-selected={scope === 'here'} className={`mission-filter${scope === 'here' ? ' is-on' : ''}`} onClick={() => pickScope('here')} data-testid="tasks-scope-here">
                  {L('Bu workspace', 'This workspace')} <span className="col-count">{here.length}</span>
                </button>
                <button type="button" role="tab" aria-selected={scope === 'all'} className={`mission-filter${scope === 'all' ? ' is-on' : ''}`} onClick={() => pickScope('all')} data-testid="tasks-scope-all">
                  {L('Hamısı', 'All')} <span className="col-count">{tasks.length}</span>
                </button>
              </div>
            )}
            {state.problems.length > 0 && (
              <p className="tasks-note tasks-error" title={state.problems.join('\n')}>
                {L(`${state.problems.length} fayl oxunmadı (üstünə gəl: səbəb)`, `${state.problems.length} files not read (hover for why)`)}
              </p>
            )}
            <div className="kanban">
              {COLUMNS.map((column) => {
                const items = shown.filter((t) => t.status === column.status)
                const picking = column.status === 'review' && canDecide && items.length > 0
                const allPicked = picking && items.every((t) => picked.has(t.id))
                return (
                  <section key={column.status} className={`kanban-col col-${column.status}`} data-testid={`col-${column.status}`}>
                    <h3>
                      <span className={`col-dot status-${column.status}`} />
                      {column.label}
                      <span className="col-count">{items.length}</span>
                    </h3>
                    {picking && (
                      <div className="review-bulk" data-testid="review-bulk">
                        <label className="review-bulk-all">
                          <input
                            type="checkbox"
                            checked={allPicked}
                            onChange={(event) => setPicked(event.target.checked ? new Set(items.map((t) => t.id)) : new Set())}
                            data-testid="review-pick-all"
                          />
                          {L('Hamısı', 'All')}
                        </label>
                        <button
                          type="button"
                          className="button button-ok"
                          disabled={picked.size === 0 || approving}
                          onClick={() => void approvePicked()}
                          data-testid="review-approve-picked"
                        >
                          <CheckCheck size={13} /> {approving ? L('Qəbul edilir…', 'Approving…') : L(`Qəbul et (${picked.size})`, `Approve (${picked.size})`)}
                        </button>
                      </div>
                    )}
                    <div className="kanban-list">
                      {items.map((task) =>
                        picking ? (
                          <div key={task.id} className={`task-pick${picked.has(task.id) ? ' is-picked' : ''}`}>
                            <input
                              type="checkbox"
                              checked={picked.has(task.id)}
                              onChange={(event) => pick(task.id, event.target.checked)}
                              aria-label={L(`${task.id} seç`, `Pick ${task.id}`)}
                              data-testid="review-pick"
                              data-id={task.id}
                            />
                            <TaskCard task={task} all={tasks} changed={changed.has(task.id)} onOpen={() => setOpen(task.id)} elsewhere={wsName(task)} />
                          </div>
                        ) : (
                          <TaskCard key={task.id} task={task} all={tasks} changed={changed.has(task.id)} onOpen={() => setOpen(task.id)} elsewhere={wsName(task)} />
                        ),
                      )}
                      {items.length === 0 && <span className="kanban-empty">{EMPTY_COLUMN[column.status]}</span>}
                    </div>
                  </section>
                )
              })}
            </div>
            {cancelled.length > 0 && (
              <details className="tasks-cancelled" data-testid="tasks-cancelled">
                <summary>
                  {L('Ləğv edilmiş', 'Cancelled')} <span className="col-count">{cancelled.length}</span>
                </summary>
                <div className="kanban-list">
                  {cancelled.map((task) => (
                    <TaskCard key={task.id} task={task} all={tasks} changed={changed.has(task.id)} onOpen={() => setOpen(task.id)} elsewhere={wsName(task)} />
                  ))}
                </div>
              </details>
            )}
          </>
        ))}
    </aside>
  )
}
