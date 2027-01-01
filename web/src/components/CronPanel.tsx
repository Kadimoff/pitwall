import { useCallback, useEffect, useState } from 'react'
import { CalendarClock, Pencil, Play, Plus, Power, PowerOff, Square, Trash2, X } from 'lucide-react'
import { api, describe, type CronJob, type CronOutcome, type CronSpec } from '../api'
import type { Tab } from '../board'
import { L } from '../i18n'
import { usePanelWidth } from './PanelResize'
import '../tools.css'

const POLL_MS = 2000

const PRESETS: [string, string][] = [
  ['*/15 * * * *', L('15 dəqiqədən bir', 'Every 15 min')],
  ['0 * * * *', L('Hər saat', 'Hourly')],
  ['0 9 * * *', L('Hər gün 09:00', 'Daily 09:00')],
  ['0 9 * * 1-5', L('İş günləri 09:00', 'Weekdays 09:00')],
  ['0 9 * * 1', L('Bazar ertəsi 09:00', 'Mondays 09:00')],
]

const OUTCOMES: Record<CronOutcome, [string, 'ok' | 'bad' | 'left']> = {
  ok: [L('alındı', 'ok'), 'ok'],
  failed: [L('xəta', 'failed'), 'bad'],
  timeout: [L('30 dəqiqədə bitmədi, kəsildi', 'not done in 30 min, ended'), 'bad'],
  stopped: [L('dayandırıldı', 'stopped'), 'left'],
  no_main: [L('buraxıldı: Main işləmirdi', 'skipped: no Main was running'), 'left'],
  asking: [L('buraxıldı: Main sual verirdi', 'skipped: Main was asking a question'), 'left'],
}

function when(ms: number): string {
  const at = new Date(ms)
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
  return at.toDateString() === new Date().toDateString() ? time : `${at.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`
}

const specOf = ({ name, schedule, action, text, workspace, enabled }: CronJob): CronSpec => ({ name, schedule, action, text, workspace, enabled })

/**
 * «Cron» (T-219): jobs by the clock. Each types a text into its workspace's
 * Main or runs a shell command in the project's folder. The server keeps the
 * jobs and runs them, with this page closed too; here they are made, turned
 * off, tried and deleted.
 */
export function CronPanel({ workspace, tabs, onClose }: { workspace: string; tabs: Tab[]; onClose: () => void }) {
  const { panelRef, style: widthStyle, handle } = usePanelWidth<HTMLElement>('pitwall.cronWidth', 440, () => 440, 'cron-resize')
  const [jobs, setJobs] = useState<CronJob[] | null>(null)
  const [folder, setFolder] = useState('')
  const [error, setError] = useState('')
  const [form, setForm] = useState<{ id: string | null; spec: CronSpec } | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [doomed, setDoomed] = useState<string | null>(null)

  const load = useCallback(
    () =>
      api.cron().then(
        (got) => {
          setJobs(got.jobs)
          setFolder(got.folder)
          setError(got.broken ?? '')
        },
        (err: unknown) => setError(describe(err)),
      ),
    [],
  )
  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), POLL_MS)
    return () => window.clearInterval(timer)
  }, [load])
  // The first click on «Sil» only arms it.
  useEffect(() => {
    if (!doomed) return
    const timer = window.setTimeout(() => setDoomed(null), 4000)
    return () => window.clearTimeout(timer)
  }, [doomed])

  const act = (what: Promise<unknown>) => what.then(load, (err: unknown) => load().then(() => setError(describe(err))))
  const placeOf = (job: CronJob) => {
    const project = job.folder === folder ? '' : (job.folder.split('/').filter(Boolean).pop() ?? job.folder)
    if (job.action === 'shell') return ['Shell', project].filter(Boolean).join(' · ')
    return ['Main', project || (tabs.find((t) => t.id === job.workspace)?.name ?? L('silinmiş workspace', 'deleted workspace'))].join(' · ')
  }

  return (
    <aside className="files tool-panel" aria-label="Cron" data-testid="cron-panel" ref={panelRef} style={widthStyle}>
      {handle}
      <header className="mission-head">
        <CalendarClock size={15} />
        <span className="mission-title">Cron</span>
        <button type="button" className="icon-button" style={{ marginLeft: 'auto' }} onClick={onClose} title={L('Bağla', 'Close')} aria-label={L('Bağla', 'Close')} data-testid="cron-close">
          <X size={15} />
        </button>
      </header>
      <div className="tool-body">
        {error && (
          <p className="tool-error" role="alert" data-testid="cron-error">
            {error}
          </p>
        )}
        {form ? (
          <CronForm
            key={form.id ?? 'new'}
            start={form.spec}
            isNew={!form.id}
            onCancel={() => setForm(null)}
            onSave={async (spec) => {
              await (form.id ? api.editCron(form.id, spec) : api.addCron(spec))
              setForm(null)
              await load()
            }}
          />
        ) : (
          <div className="tool-row">
            <button
              type="button"
              className="chip-button is-primary"
              onClick={() => setForm({ id: null, spec: { name: '', schedule: '0 9 * * *', action: 'main', text: '', workspace, enabled: true } })}
              data-testid="cron-new"
            >
              <Plus size={13} /> {L('Yeni iş', 'New job')}
            </button>
          </div>
        )}
        {jobs?.length === 0 && !form && (
          <p className="tool-hint">
            {L(
              'Hələ iş yoxdur. İş vaxtı gələndə Main-ə tapşırıq yazır və ya layihə qovluğunda əmr işlədir. Bu səhifə bağlı olanda da işləyir; kompüter və Pitwall açıq olmalıdır.',
              'No jobs yet. At its time a job gives Main a task or runs a command in the project folder. It runs with this page closed too; the computer and Pitwall must be on.',
            )}
          </p>
        )}
        <ul className="tool-list">
          {jobs?.map((job) => {
            const last = job.last ? OUTCOMES[job.last.outcome] : null
            return (
              <li key={job.id} className={`cron-job${job.enabled ? '' : ' is-off'}`} data-testid="cron-job" data-outcome={job.last?.outcome} data-running={job.running}>
                <div className="cron-head">
                  <span className="cron-name" title={job.name}>
                    {job.name}
                  </span>
                  {job.running ? (
                    <button type="button" className="icon-button" onClick={() => void act(api.stopCron(job.id))} title={L('Dayandır', 'Stop')} aria-label={L('Dayandır', 'Stop')} data-testid="cron-stop">
                      <Square size={12} fill="currentColor" />
                    </button>
                  ) : (
                    <button type="button" className="icon-button" onClick={() => void act(api.runCron(job.id))} title={L('İndi işlət', 'Run now')} aria-label={L('İndi işlət', 'Run now')} data-testid="cron-run">
                      <Play size={13} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-button"
                    aria-pressed={job.enabled}
                    onClick={() => void act(api.editCron(job.id, { ...specOf(job), enabled: !job.enabled }))}
                    title={job.enabled ? L('Söndür', 'Turn off') : L('Yandır', 'Turn on')}
                    aria-label={job.enabled ? L('Söndür', 'Turn off') : L('Yandır', 'Turn on')}
                    data-testid="cron-toggle-job"
                  >
                    {job.enabled ? <Power size={13} /> : <PowerOff size={13} />}
                  </button>
                  <button type="button" className="icon-button" onClick={() => setForm({ id: job.id, spec: specOf(job) })} title={L('Düzəlt', 'Edit')} aria-label={L('Düzəlt', 'Edit')} data-testid="cron-edit">
                    <Pencil size={13} />
                  </button>
                  <button
                    type="button"
                    className={`icon-button clear-button${doomed === job.id ? ' is-armed' : ''}`}
                    onClick={() => {
                      if (doomed !== job.id) return setDoomed(job.id)
                      setDoomed(null)
                      void act(api.removeCron(job.id))
                    }}
                    title={doomed === job.id ? L('Bir də bas: silinəcək', 'Press again to delete') : L('Sil (iki klik)', 'Delete (two clicks)')}
                    aria-label={L('Sil', 'Delete')}
                    data-testid="cron-delete"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
                <p className="cron-what" title={job.text}>
                  {job.text}
                </p>
                <div className="cron-meta">
                  <span>{placeOf(job)}</span>
                  <span>{job.schedule}</span>
                  <span>{job.next_ms ? L(`növbəti: ${when(job.next_ms)}`, `next: ${when(job.next_ms)}`) : L('sönülüdür', 'off')}</span>
                  {job.running ? (
                    <span>{L('indi işləyir…', 'running…')}</span>
                  ) : (
                    job.last &&
                    last && (
                      <span className={`cron-last is-${last[1]}`} data-testid="cron-last">
                        {when(job.last.at_ms)}: {last[0]}
                        {job.last.outcome === 'failed' && job.last.code != null ? L(` (kod ${job.last.code})`, ` (code ${job.last.code})`) : ''}
                      </span>
                    )
                  )}
                  {job.last?.output && (
                    <button type="button" className="notes-entry-note" aria-expanded={open === job.id} onClick={() => setOpen(open === job.id ? null : job.id)} data-testid="cron-output-toggle">
                      {open === job.id ? L('çıxışı gizlət', 'hide output') : L('çıxış', 'output')}
                    </button>
                  )}
                </div>
                {open === job.id && job.last?.output && (
                  <pre className="cron-output" data-testid="cron-output">
                    {job.last.output}
                  </pre>
                )}
              </li>
            )
          })}
        </ul>
      </div>
    </aside>
  )
}

function CronForm({ start, isNew, onSave, onCancel }: { start: CronSpec; isNew: boolean; onSave: (spec: CronSpec) => Promise<void>; onCancel: () => void }) {
  const [spec, setSpec] = useState(start)
  const [times, setTimes] = useState<number[]>([])
  const [wrong, setWrong] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const change = (patch: Partial<CronSpec>) => setSpec((now) => ({ ...now, ...patch }))

  // When it comes, as it is typed.
  useEffect(() => {
    let current = true
    const timer = window.setTimeout(() => {
      api.cronNext(spec.schedule).then(
        (got) => {
          if (!current) return
          setTimes(got.next_ms)
          setWrong('')
        },
        (err: unknown) => {
          if (!current) return
          setTimes([])
          setWrong(describe(err))
        },
      )
    }, 250)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [spec.schedule])

  const save = async () => {
    setBusy(true)
    setError('')
    try {
      await onSave(spec)
    } catch (err) {
      setError(describe(err))
      setBusy(false)
    }
  }

  return (
    <form
      className="tool-list"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
      data-testid="cron-form"
    >
      <label className="tool-label">
        {L('Ad', 'Name')}
        <input className="tool-field" value={spec.name} maxLength={80} autoFocus placeholder={L('məs. Səhər testləri', 'e.g. Morning tests')} onChange={(e) => change({ name: e.target.value })} data-testid="cron-name" />
      </label>
      <div className="tool-picks" role="group" aria-label={L('Nə etsin', 'What it does')}>
        <button type="button" className={`chip-button${spec.action === 'main' ? ' is-on' : ''}`} aria-pressed={spec.action === 'main'} onClick={() => change({ action: 'main' })} data-testid="cron-main">
          {L('Main-ə tapşırıq yaz', 'Give Main a task')}
        </button>
        <button type="button" className={`chip-button${spec.action === 'shell' ? ' is-on' : ''}`} aria-pressed={spec.action === 'shell'} onClick={() => change({ action: 'shell' })} data-testid="cron-shell">
          {L('Shell əmri işlət', 'Run a shell command')}
        </button>
      </div>
      <label className="tool-label">
        {spec.action === 'main' ? L('Tapşırıq', 'Task') : L('Əmr (layihə qovluğunda, ən çoxu 30 dəqiqə)', 'Command (in the project folder, 30 min at most)')}
        <textarea
          className={`tool-field${spec.action === 'shell' ? ' is-mono' : ''}`}
          value={spec.text}
          maxLength={4000}
          placeholder={spec.action === 'main' ? L('məs. Review gözləyən tapşırıqları yoxla', 'e.g. Look at the tasks waiting for review') : 'npm test'}
          onChange={(e) => change({ text: e.target.value })}
          data-testid="cron-text"
        />
      </label>
      <label className="tool-label">
        {L('Vaxt: dəqiqə saat gün ay həftə-günü', 'When: minute hour day month weekday')}
        <input className="tool-field is-mono" value={spec.schedule} spellCheck={false} aria-invalid={!!wrong} onChange={(e) => change({ schedule: e.target.value })} data-testid="cron-schedule" />
      </label>
      <div className="tool-picks">
        {PRESETS.map(([schedule, label]) => (
          <button key={schedule} type="button" className={`chip-button${spec.schedule === schedule ? ' is-on' : ''}`} onClick={() => change({ schedule })}>
            {label}
          </button>
        ))}
      </div>
      <p className={wrong ? 'tool-error' : 'tool-hint'} role="status" data-testid="cron-next">
        {wrong || (times.length > 0 ? L(`Növbəti: ${times.map(when).join(' · ')}`, `Next: ${times.map(when).join(' · ')}`) : '')}
      </p>
      {error && (
        <p className="tool-error" role="alert">
          {error}
        </p>
      )}
      <div className="tool-row">
        <button type="submit" className="chip-button is-primary" disabled={busy || !spec.name.trim() || !spec.text.trim() || !!wrong} data-testid="cron-save">
          {isNew ? L('Əlavə et', 'Add') : L('Yadda saxla', 'Save')}
        </button>
        <button type="button" className="chip-button" onClick={onCancel} data-testid="cron-cancel">
          {L('Ləğv et', 'Cancel')}
        </button>
      </div>
    </form>
  )
}
