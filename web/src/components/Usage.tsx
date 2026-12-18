import { useCallback, useEffect, useMemo, useState } from 'react'
import { Gauge, X } from 'lucide-react'
import { api, describe, type UsageAgent, type UsageReport, type UsageTokens } from '../api'
import { L, lang } from '../i18n'

/**
 * Usage (T-067, P-31): a label per CLI in the top bar, and a panel with
 * today, the CLIs' limits and the last days by day and agent. The server
 * reads the CLIs' own logs and gives hours; days here are the page's own.
 */

const NAMES: Record<UsageAgent['agent'], string> = { claude: 'Claude', codex: 'Codex', agy: 'agy', opencode: 'OpenCode' }
/** Chart steps of the agents' hues, checked for contrast and colour blindness on both themes. */
const SERIES = [
  { agent: 'claude' as const, color: '#d9733f' },
  { agent: 'codex' as const, color: '#3aa57a' },
]
const TINT: Record<UsageAgent['agent'], string> = { claude: '#e8875b', codex: '#5cc59a', agy: '#6f9cf0', opencode: '#efb45c' }
const LOGS: Record<UsageAgent['agent'], string> = {
  claude: '~/.claude/projects',
  codex: '~/.codex/sessions',
  agy: '~/.gemini/antigravity-cli/history.jsonl',
  opencode: '~/.local/share/opencode',
}

const compact = new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: 1 })
const plain = new Intl.NumberFormat(lang)
export const fmt = (n: number) => (n < 10_000 ? plain.format(n) : compact.format(n))
const total = (t: UsageTokens) => t.input + t.output + t.cache_read + t.cache_write
const zero = (): UsageTokens => ({ input: 0, output: 0, cache_read: 0, cache_write: 0, messages: 0 })
const add = (a: UsageTokens, b: UsageTokens) => {
  a.input += b.input
  a.output += b.output
  a.cache_read += b.cache_read
  a.cache_write += b.cache_write
  a.messages += b.messages
}

const pad = (n: number) => String(n).padStart(2, '0')
const dayKey = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const hhmm = (ms: number) => {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
// Browsers do not all carry Azerbaijani month names; these are the short ones.
const MONTHS =
  lang === 'en'
    ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    : ['yan', 'fev', 'mar', 'apr', 'may', 'iyn', 'iyl', 'avq', 'sen', 'okt', 'noy', 'dek']
const dayLabel = { format: (d: Date) => `${d.getDate()} ${MONTHS[d.getMonth()]}` }
/** «18:00» today, else «22 dek 14:00». */
export function resetsAt(ms: number, now = Date.now()) {
  return dayKey(ms) === dayKey(now) ? hhmm(ms) : `${dayLabel.format(new Date(ms))} ${hhmm(ms)}`
}

export type Day = { key: string; label: string; by: Record<UsageAgent['agent'], UsageTokens> }

/** The last `days` local days, oldest first, each with every agent's usage. */
export function byDay(report: UsageReport, days: number): Day[] {
  const out: Day[] = []
  const index = new Map<string, Day>()
  const start = new Date(report.now_ms)
  start.setHours(0, 0, 0, 0)
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(start)
    d.setDate(start.getDate() - i)
    const day: Day = { key: dayKey(d.getTime()), label: dayLabel.format(d), by: { claude: zero(), codex: zero(), agy: zero(), opencode: zero() } }
    out.push(day)
    index.set(day.key, day)
  }
  for (const agent of report.agents) {
    for (const hour of agent.hours) {
      const day = index.get(dayKey(hour.h))
      if (day) add(day.by[agent.agent], hour)
    }
  }
  return out
}

/** The report, fetched now and every minute. */
export function useUsage(days: number) {
  const [report, setReport] = useState<UsageReport | null>(null)
  const [error, setError] = useState('')
  const refresh = useCallback(() => {
    api.usage(days).then(
      (r) => {
        setReport(r)
        setError('')
      },
      (e) => setError(describe(e)),
    )
  }, [days])
  useEffect(() => {
    refresh()
    const timer = window.setInterval(refresh, 60_000)
    return () => window.clearInterval(timer)
  }, [refresh])
  return { report, error, refresh }
}

type Label = { agent: UsageAgent['agent']; value: string; resets?: string; title: string }

/** One label per CLI that has something to show. */
export function labelsOf(report: UsageReport): Label[] {
  const today = byDay(report, 1)[0]
  const labels: Label[] = []
  for (const a of report.agents) {
    if (!a.found) continue
    const name = NAMES[a.agent]
    const used = today.by[a.agent]
    if (a.agent === 'claude') {
      if (a.window) {
        const resets = resetsAt(a.window.resets_ms, report.now_ms)
        labels.push({ agent: a.agent, value: fmt(total(a.window.tokens)), resets, title: L(
            `${name}: bu 5 saatlıq pəncərədə ${fmt(total(a.window.tokens))} token, ${a.window.tokens.messages} cavab (təxmini). Sıfırlanır ${resets}.`,
            `${name}: ${fmt(total(a.window.tokens))} tokens, ${a.window.tokens.messages} answers in this 5-hour window (estimate). Resets ${resets}.`,
          ),
        })
      } else if (a.hours.length) {
        labels.push({ agent: a.agent, value: fmt(total(used)), title: L(`${name}: bu gün ${fmt(total(used))} token. Açıq pəncərə yoxdur.`, `${name}: ${fmt(total(used))} tokens today. No open window.`) })
      }
    } else if (a.agent === 'codex') {
      const primary = a.limits?.primary
      if (primary?.resets_ms && primary.resets_ms > report.now_ms) {
        const resets = resetsAt(primary.resets_ms, report.now_ms)
        labels.push({ agent: a.agent, value: `${Math.round(primary.used_percent)}%`, resets, title: L(
            `${name}: limitin ${Math.round(primary.used_percent)}%-i işlənib. Sıfırlanır ${resets}.`,
            `${name}: ${Math.round(primary.used_percent)}% of the limit used. Resets ${resets}.`,
          ),
        })
      } else if (a.hours.length) {
        labels.push({ agent: a.agent, value: fmt(total(used)), title: L(`${name}: bu gün ${fmt(total(used))} token.`, `${name}: ${fmt(total(used))} tokens today.`) })
      }
    } else if (a.hours.length) {
      labels.push({
        agent: a.agent,
        value: L(`${used.messages} sorğu`, `${used.messages} prompts`),
        title: L(
          `${name}: bu gün ${used.messages} sorğu. Token sayı agy-nin logunda açıq formatda yoxdur.`,
          `${name}: ${used.messages} prompts today. agy's log has no plain token count.`,
        ),
      })
    }
  }
  return labels
}

/** The labels in the top bar; a click opens the panel. */
export function UsageLabels() {
  const { report, refresh } = useUsage(14)
  const [open, setOpen] = useState(false)
  const labels = report ? labelsOf(report) : []
  return (
    <>
      <button
        type="button"
        className="usage-labels"
        onClick={() => {
          setOpen(true)
          refresh()
        }}
        title={L('İstifadə: CLI-ların lokal loglarından', 'Usage: from the CLIs’ local logs')}
        aria-label={L('İstifadə', 'Usage')}
        data-testid="usage-open"
      >
        {labels.length === 0 && <Gauge size={14} />}
        {labels.map((label) => (
          <span key={label.agent} className="usage-label" title={label.title} data-testid="usage-label" data-agent={label.agent}>
            <span className="usage-dot" style={{ background: TINT[label.agent] }} />
            <span className="usage-name">{NAMES[label.agent]}</span>
            <span className="usage-value">{label.value}</span>
            {label.resets && <span className="usage-resets">{L('sıfırlanır', 'resets')} {label.resets}</span>}
          </span>
        ))}
      </button>
      {open && <UsagePanel onClose={() => setOpen(false)} />}
    </>
  )
}

function LimitBar({ label, limit, now }: { label: string; limit: NonNullable<UsageAgent['limits']>['primary']; now: number }) {
  if (!limit) return null
  const live = limit.resets_ms === undefined || limit.resets_ms > now
  const used = Math.max(0, Math.min(100, limit.used_percent))
  return (
    <div className="usage-limit" data-testid="usage-limit">
      <div className="usage-limit-head">
        <span>{label}</span>
        <span className="usage-limit-value">{live ? `${Math.round(used)}%` : L('sıfırlanıb', 'reset')}</span>
      </div>
      <div className="usage-meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={live ? used : 0} aria-label={label}>
        <span className={`usage-meter-fill${used >= 90 ? ' is-high' : ''}`} style={{ width: `${live ? used : 0}%` }} />
      </div>
      {limit.resets_ms !== undefined && (
        <div className="usage-limit-foot">
          {live ? `${L('sıfırlanır', 'resets')} ${resetsAt(limit.resets_ms, now)}` : `${L('sıfırlanıb', 'reset')}: ${resetsAt(limit.resets_ms, now)}`}
          {limit.window_minutes
            ? ` · ${L('pəncərə', 'window')} ${
                limit.window_minutes >= 1440
                  ? `${Math.round(limit.window_minutes / 1440)} ${L('gün', 'days')}`
                  : `${Math.round(limit.window_minutes / 60)} ${L('saat', 'h')}`
              }`
            : ''}
        </div>
      )}
    </div>
  )
}

const W = 640
const H = 180
const PAD = { top: 10, right: 8, bottom: 22, left: 44 }

/** Tokens a day, Claude and Codex stacked; agy has prompts, not tokens, so it is in the table. */
function DayChart({ days }: { days: Day[] }) {
  const [hover, setHover] = useState<number | null>(null)
  const sums = days.map((d) => SERIES.map((s) => total(d.by[s.agent])))
  const max = Math.max(1, ...sums.map((v) => v.reduce((a, b) => a + b, 0)))
  // A round top for the scale: 1, 2 or 5 times a power of ten.
  const step = (() => {
    const raw = max / 3
    const p = 10 ** Math.floor(Math.log10(raw))
    return [1, 2, 5, 10].map((m) => m * p).find((v) => v >= raw) ?? raw
  })()
  const top = step * Math.ceil(max / step)
  const plotW = W - PAD.left - PAD.right
  const plotH = H - PAD.top - PAD.bottom
  const slot = plotW / days.length
  const barW = Math.max(4, Math.min(26, slot * 0.62))
  const y = (v: number) => PAD.top + plotH - (v / top) * plotH
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step)
  const every = Math.ceil(days.length / 7)
  const shown = hover === null ? null : days[hover]

  return (
    <div className="usage-chart" data-testid="usage-chart">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={L('Günə görə tokenlər: Claude və Codex', 'Tokens by day: Claude and Codex')}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="usage-grid" />
            <text x={PAD.left - 6} y={y(t)} className="usage-axis" textAnchor="end" dominantBaseline="middle">
              {fmt(t)}
            </text>
          </g>
        ))}
        {days.map((d, i) => {
          const x = PAD.left + i * slot + (slot - barW) / 2
          let base = 0
          const values = sums[i]
          const last = values.reduce((idx, v, k) => (v > 0 ? k : idx), -1)
          return (
            <g key={d.key} data-testid="usage-bar" data-day={d.key}>
              {SERIES.map((s, k) => {
                const v = values[k]
                if (v <= 0) return null
                const y0 = y(base)
                base += v
                const y1 = y(base)
                // A 2px surface gap above the segment below; the top segment has round ends.
                const gap = values.slice(0, k).some((p) => p > 0) ? 2 : 0
                const yTop = y1
                const h = Math.max(1, y0 - y1 - gap)
                const r = k === last ? Math.min(4, barW / 2, h) : 0
                const path =
                  r > 0
                    ? `M${x},${yTop + h} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + barW - r} Q${x + barW},${yTop} ${x + barW},${yTop + r} V${yTop + h} Z`
                    : `M${x},${yTop + h} V${yTop} H${x + barW} V${yTop + h} Z`
                return <path key={s.agent} d={path} fill={s.color} opacity={hover === null || hover === i ? 1 : 0.45} />
              })}
              {i % every === (days.length - 1) % every && (
                <text x={x + barW / 2} y={H - 6} className="usage-axis" textAnchor="middle">
                  {d.label}
                </text>
              )}
              <rect
                x={PAD.left + i * slot}
                y={PAD.top}
                width={slot}
                height={plotH}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
              />
            </g>
          )
        })}
        <line x1={PAD.left} x2={W - PAD.right} y1={y(0)} y2={y(0)} className="usage-baseline" />
      </svg>
      {shown && hover !== null && (
        <div
          className={`usage-tip${hover > days.length * 0.7 ? ' is-left' : hover < days.length * 0.3 ? ' is-right' : ''}`}
          style={{ left: `${((PAD.left + hover * slot + slot / 2) / W) * 100}%` }}
          data-testid="usage-tip"
        >
          <div className="usage-tip-day">{shown.label}</div>
          {SERIES.map((s) => (
            <div key={s.agent} className="usage-tip-row">
              <span className="usage-swatch" style={{ background: s.color }} />
              {NAMES[s.agent]}
              <b>{fmt(total(shown.by[s.agent]))}</b>
            </div>
          ))}
          <div className="usage-tip-row">
            <span className="usage-swatch" style={{ background: TINT.agy }} />
            agy
            <b>
              {shown.by.agy.messages} {L('sorğu', 'prompts')}
            </b>
          </div>
        </div>
      )}
    </div>
  )
}

/** Today, the limits, and the last days by day and agent. */
export function UsagePanel({ onClose }: { onClose: () => void }) {
  const [days, setDays] = useState(14)
  const { report, error } = useUsage(days)
  const list = useMemo(() => (report ? byDay(report, days) : []), [report, days])
  const today = list.at(-1)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="usage-scrim" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="usage-panel" role="dialog" aria-label={L('İstifadə', 'Usage')} data-testid="usage-panel">
        <header className="usage-head">
          <div>
            <h2 className="usage-title">{L('İstifadə', 'Usage')}</h2>
            <p className="usage-sub">
              {L('CLI-ların öz lokal loglarından. Yalnız rəqəmlər oxunur, söhbətin mətni oxunmur.', 'From the CLIs’ own local logs. Only numbers are read, never what was said.')}
            </p>
          </div>
          <div className="usage-period" role="group" aria-label={L('Dövr', 'Period')}>
            {[7, 14, 30].map((d) => (
              <button key={d} type="button" className={d === days ? 'is-on' : ''} onClick={() => setDays(d)} data-testid={`usage-days-${d}`}>
                {d} {L('gün', 'days')}
              </button>
            ))}
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={L('Bağla', 'Close')} title={L('Bağla (Esc)', 'Close (Esc)')}>
            <X size={16} />
          </button>
        </header>

        {error && <p className="usage-error">{error}</p>}
        {!report && !error && <p className="usage-wait">{L('Loglar oxunur… İlk dəfə bir neçə saniyə çəkə bilər.', 'Reading the logs… The first time can take a few seconds.')}</p>}

        {report && today && (
          <>
            <section className="usage-today">
              {report.agents.map((a) => {
                const used = today.by[a.agent]
                return (
                  <div key={a.agent} className={`usage-card${a.found ? '' : ' is-missing'}`} data-testid="usage-card" data-agent={a.agent}>
                    <div className="usage-card-name">
                      <span className="usage-dot" style={{ background: TINT[a.agent] }} />
                      {NAMES[a.agent]} · {L('bu gün', 'today')}
                    </div>
                    {!a.found ? (
                      <div className="usage-card-note">
                        {L('Log tapılmadı', 'No log found')}: {LOGS[a.agent]}
                      </div>
                    ) : a.tokens ? (
                      <>
                        <div className="usage-card-big" data-testid="usage-today">
                          {fmt(total(used))}
                          <span> {L('token', 'tokens')}</span>
                        </div>
                        <div className="usage-card-note">
                          {L('giriş', 'in')} {fmt(used.input)} · {L('çıxış', 'out')} {fmt(used.output)} · {L('keşdən', 'cache read')} {fmt(used.cache_read)} ·{' '}
                          {L('keşə', 'cache write')} {fmt(used.cache_write)}
                        </div>
                        <div className="usage-card-note">
                          {used.messages} {L('cavab', 'answers')}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="usage-card-big" data-testid="usage-today">
                          {used.messages}
                          <span> {L('sorğu', 'prompts')}</span>
                        </div>
                        <div className="usage-card-note">{L('Token sayı agy-nin logunda açıq formatda yoxdur.', 'agy’s log has no plain token count.')}</div>
                      </>
                    )}
                  </div>
                )
              })}
            </section>

            <section className="usage-limits">
              {report.agents
                .filter((a) => a.window || a.limits)
                .map((a) => (
                  <div key={a.agent} className="usage-limit-group" data-agent={a.agent}>
                    <div className="usage-limit-title">{NAMES[a.agent]}</div>
                    {a.window && (
                      <div className="usage-limit" data-testid="usage-window">
                        <div className="usage-limit-head">
                          <span>{L('5 saatlıq pəncərə (təxmini)', '5-hour window (estimate)')}</span>
                          <span className="usage-limit-value">{fmt(total(a.window.tokens))} {L('token', 'tokens')}</span>
                        </div>
                        <div className="usage-limit-foot">
                          {L(`başlanğıc ${hhmm(a.window.started_ms)}`, `from ${hhmm(a.window.started_ms)}`)} · {a.window.tokens.messages} {L('cavab', 'answers')} ·{' '}
                          {L('sıfırlanır', 'resets')} {resetsAt(a.window.resets_ms, report.now_ms)}
                        </div>
                      </div>
                    )}
                    {a.limits && (
                      <>
                        <LimitBar label={L('Əsas limit', 'Main limit')} limit={a.limits.primary} now={report.now_ms} />
                        <LimitBar label={L('İkinci limit', 'Second limit')} limit={a.limits.secondary} now={report.now_ms} />
                        <div className="usage-limit-foot">
                          {a.limits.plan ? `Plan: ${a.limits.plan} · ` : ''}
                          {L('son məlumat', 'last seen')} {resetsAt(a.limits.seen_ms, report.now_ms)}
                        </div>
                      </>
                    )}
                  </div>
                ))}
            </section>

            <section>
              <div className="usage-chart-head">
                <span className="usage-chart-title">{L('Günə görə tokenlər', 'Tokens by day')}</span>
                <span className="usage-legend">
                  {SERIES.map((s) => (
                    <span key={s.agent}>
                      <span className="usage-swatch" style={{ background: s.color }} />
                      {NAMES[s.agent]}
                    </span>
                  ))}
                </span>
              </div>
              <DayChart days={list} />
              <details className="usage-table-wrap">
                <summary>{L('Cədvəl kimi', 'As a table')}</summary>
                <table className="usage-table" data-testid="usage-table">
                  <thead>
                    <tr>
                      <th>{L('Gün', 'Day')}</th>
                      <th>Claude, {L('token', 'tokens')}</th>
                      <th>Codex, {L('token', 'tokens')}</th>
                      <th>agy, {L('sorğu', 'prompts')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...list].reverse().map((d) => (
                      <tr key={d.key} data-day={d.key}>
                        <td>{d.label}</td>
                        <td>{fmt(total(d.by.claude))}</td>
                        <td>{fmt(total(d.by.codex))}</td>
                        <td>{d.by.agy.messages}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            </section>
          </>
        )}
      </div>
    </div>
  )
}
