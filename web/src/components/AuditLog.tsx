import { useCallback, useEffect, useState } from 'react'
import { RefreshCw, ScrollText } from 'lucide-react'
import { api, describe, type AuditEntry, type MemberInfo } from '../api'
import { L } from '../i18n'

/** What an entry did, in a few words. */
function did(e: AuditEntry): string {
  const bytes = e.bytes ? L(`${e.bytes} bayt`, `${e.bytes} bytes`) : ''
  switch (e.kind) {
    case 'keys': {
      const resizes = e.resizes ? L(`ölçü ${e.resizes} dəfə`, `resized ${e.resizes}×`) : ''
      return [L('yazdı', 'typed'), [bytes, resizes].filter(Boolean).join(', ')].filter(Boolean).join(' · ')
    }
    case 'input':
      return [L('göndərdi', 'sent input'), bytes].filter(Boolean).join(' · ')
    case 'message':
      return L(`${e.agent ?? 'agent'} mesajı`, `message from ${e.agent ?? 'an agent'}`)
    case 'signal':
      return L(`siqnal ${String(e.detail ?? '')}`, `signal ${String(e.detail ?? '')}`)
    case 'close':
      return L('bağladı', 'closed it')
    case 'grants': {
      const who = Array.isArray(e.detail) ? (e.detail as string[]) : []
      return who.length ? L(`icazə: ${who.join(', ')}`, `grants: ${who.join(', ')}`) : L('icazələri götürdü', 'took the grants away')
    }
    case 'quiet':
      return e.detail ? L('mesajları bağladı', 'stopped messages') : L('mesajları açdı', 'took messages again')
    default:
      return e.kind
  }
}

/** Today in UTC, as the server names its files. */
const today = () => new Date().toISOString().slice(0, 10)

/** Who wrote to someone else's terminal, for root and admins (D-021, T-189). */
export function AuditLog({ members }: { members: readonly MemberInfo[] }) {
  const [open, setOpen] = useState(false)
  const [day, setDay] = useState(today)
  const [days, setDays] = useState<string[]>([])
  const [entries, setEntries] = useState<AuditEntry[] | null>(null)
  const [error, setError] = useState('')
  const display = (name: string) => members.find((m) => m.name === name)?.display || name
  const load = useCallback(async (which: string) => {
    setError('')
    try {
      const log = await api.audit(which)
      setEntries(log.entries)
      setDays(log.days)
    } catch (err) {
      setEntries(null)
      setError(describe(err))
    }
  }, [])
  useEffect(() => {
    if (open) void load(day)
  }, [open, day, load])
  const choices = days.includes(day) ? days : [day, ...days]
  return (
    <details className="audit" onToggle={(event) => setOpen((event.target as HTMLDetailsElement).open)} data-testid="audit">
      <summary>
        <ScrollText size={13} aria-hidden /> {L('Audit: başqasının terminalına kim yazdı', "Audit: who wrote to someone else's terminal")}
      </summary>
      {open && (
        <div className="audit-body">
          <div className="audit-bar">
            <select value={day} onChange={(event) => setDay(event.target.value)} aria-label={L('Gün', 'Day')} data-testid="audit-day">
              {choices.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <button type="button" className="icon-button" onClick={() => void load(day)} title={L('Yenilə', 'Refresh')} data-testid="audit-refresh">
              <RefreshCw size={12} />
            </button>
            <span className="audit-note">{L('Klaviatura mətni saxlanmır, yalnız bayt sayı. 30 gün qalır.', 'What is typed is not kept, only how many bytes. Kept 30 days.')}</span>
          </div>
          {error && <p className="audit-error">{error}</p>}
          {entries && entries.length === 0 && <p className="audit-empty">{L('Bu gün qeyd yoxdur.', 'Nothing that day.')}</p>}
          {entries && entries.length > 0 && (
            <ul className="audit-list">
              {entries.map((e, i) => (
                <li key={`${e.at_ms}-${e.terminal}-${e.kind}-${i}`} className={e.open ? 'is-open' : undefined} data-testid="audit-entry" data-kind={e.kind}>
                  <time dateTime={new Date(e.at_ms).toISOString()}>{new Date(e.at_ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                  <span className="audit-who">{display(e.who)}</span>
                  <span className="audit-what">{did(e)}</span>
                  <span className="audit-where">
                    → {e.card ? `«${e.card}»` : e.terminal} ({display(e.owner)})
                  </span>
                  {e.text && <q className="audit-text">{e.text}</q>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </details>
  )
}
