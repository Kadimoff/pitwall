import { useCallback, useEffect, useState } from 'react'
import { Check, Copy, ExternalLink, KeyRound, Laptop, RefreshCw, Shield, Trash2, UserPlus, Users, X } from 'lucide-react'
import { api, describe, type CreatedMember, type MeInfo, type MemberInfo, type RunnerInfo } from '../api'
import { L } from '../i18n'
import { AuditLog } from './AuditLog'

const RELEASES_URL = 'https://github.com/Kadimoff/pitwall/releases/latest'

/** Whether runner `r` is open to `name` as a helper computer (D-020). */
export function helpsMe(r: RunnerInfo, name: string): boolean {
  return !!r.helper_for?.some((who) => who === '*' || who === name)
}

/** The runner's owner (or root) opens it to the whole team or to some, or closes it (D-020). */
function HelperSwitch({ runner, owner, people, onChanged }: { runner: RunnerInfo; owner: string; people: MemberInfo[]; onChanged: () => void }) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  // What was just chosen shows at once; the next list from the server replaces it.
  const saved = (runner.helper_for ?? []).join(',')
  const [chosen, setChosen] = useState<string[] | null>(null)
  useEffect(() => setChosen(null), [saved])
  const who = chosen ?? (saved ? saved.split(',') : [])
  const everyone = who.includes('*')
  const label = everyone ? L('köməkçi: hamıya', 'helper: everyone') : who.length ? L(`köməkçi: ${who.length} nəfər`, `helper: ${who.length}`) : L('köməkçi et', 'make it a helper')
  const save = async (next: string[]) => {
    setError('')
    setChosen(next)
    try {
      await api.setHelper(runner.id, next)
      onChanged()
    } catch (err) {
      setChosen(null)
      setError(describe(err))
    }
  }
  return (
    <span className="grants-anchor">
      <button type="button" className={`members-helper${who.length ? ' is-on' : ''}`} onClick={() => setOpen(!open)} data-testid="runner-helper">
        {label}
      </button>
      {open && (
        <span className="grants-menu" role="menu" data-testid="helper-menu">
          <span className="grants-head">{L(`${runner.host} kompüterində kim terminal aça bilər:`, `Who may open terminals on ${runner.host}:`)}</span>
          <label className="grants-row">
            <input type="checkbox" checked={everyone} onChange={(event) => void save(event.target.checked ? ['*'] : [])} data-name="*" />
            <span>{L('Bütün komanda', 'The whole team')}</span>
          </label>
          {!everyone &&
            people
              .filter((p) => p.name !== owner)
              .map((p) => (
                <label key={p.name} className="grants-row">
                  <input
                    type="checkbox"
                    checked={who.includes(p.name)}
                    onChange={(event) => void save(event.target.checked ? [...who, p.name] : who.filter((w) => w !== p.name))}
                    data-name={p.name}
                  />
                  <span>{p.display || p.name}</span>
                </label>
              ))}
          <span className="grants-warn">
            {L('Onlar bu kompüterdə öz terminallarını açacaq (GPU və s. üçün). Hər birini sən də görür və bağlaya bilərsən.', 'They open their own terminals on this computer (for a GPU and such). You see each one and can close it.')}
          </span>
          {error && <span className="grants-note">{error}</span>}
        </span>
      )}
    </span>
  )
}

export function runnerCommand(os: 'linux' | 'windows', token = '<token>'): string {
  // Run from the folder it was downloaded to: PowerShell and a Unix shell do not look in the current folder by themselves (T-158).
  const bin = os === 'windows' ? '.\\pitwall-runner.exe' : './pitwall-runner'
  return `${bin} --server ${window.location.origin} --token ${token}`
}

function CopyBtn({ text, label, testId }: { text: string; label?: string; testId?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className="button members-copy"
      onClick={() => {
        void navigator.clipboard?.writeText(text)
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1800)
      }}
      data-testid={testId}
      title={L('Kopyala', 'Copy')}
    >
      {copied ? <Check size={12} /> : <Copy size={12} />}
      {label ?? (copied ? L('Kopyalandı', 'Copied') : L('Kopyala', 'Copy'))}
    </button>
  )
}

function formatAdminLeft(until: number | null): string {
  if (!until) return ''
  const mins = Math.max(0, Math.round((until - Date.now()) / 60_000))
  if (mins < 60) return L(`${mins} dəq`, `${mins}m`)
  const hours = Math.round(mins / 60)
  return L(`${hours} saat`, `${hours}h`)
}

/**
 * Root/admin panel for managing team members, one-time tokens, temporary admin,
 * and runner setup commands (docs/server-rejimi.md §4).
 */
export function MembersPanel({ me, onClose, onChanged }: { me: MeInfo; onClose: () => void; onChanged: () => void }) {
  const [list, setList] = useState<MemberInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [display, setDisplay] = useState('')
  const [busy, setBusy] = useState(false)
  const [issued, setIssued] = useState<CreatedMember | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      setError('')
      const data = await api.members()
      setList(data)
    } catch (err) {
      setError(describe(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const isRoot = me.role === 'root'
  // Adding people and their tokens are root's and admins'; everyone lends their own computers (D-020).
  const manages = isRoot || me.role === 'admin'

  const handleAdd = async (event: React.FormEvent) => {
    event.preventDefault()
    const slug = name.trim().toLowerCase()
    const disp = display.trim() || slug
    if (!slug || busy) return
    setBusy(true)
    setError('')
    try {
      const created = await api.addMember(slug, disp)
      setIssued(created)
      setName('')
      setDisplay('')
      await refresh()
      onChanged()
    } catch (err) {
      setError(describe(err))
    } finally {
      setBusy(false)
    }
  }

  const handleRotate = async (memberName: string) => {
    setBusy(true)
    setError('')
    try {
      const created = await api.rotateMemberToken(memberName)
      setIssued(created)
    } catch (err) {
      setError(describe(err))
    } finally {
      setBusy(false)
    }
  }

  const handleAdmin = async (memberName: string, minutes: number | null) => {
    setBusy(true)
    setError('')
    try {
      await api.setMemberAdmin(memberName, minutes)
      await refresh()
      onChanged()
    } catch (err) {
      setError(describe(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (memberName: string) => {
    setBusy(true)
    setError('')
    try {
      await api.deleteMember(memberName)
      setConfirmDelete(null)
      await refresh()
      onChanged()
    } catch (err) {
      setError(describe(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="home" role="dialog" aria-label={L('Üzvlər', 'Members')} data-testid="members-panel">
      <div className="home-panel members-panel">
        <header className="home-head">
          <Users size={20} />
          <div className="home-titles">
            <h1 className="home-title">{L('Üzvlər', 'Members')}</h1>
            <p className="home-sub">
              {L(
                'Üzv əlavə et, token ver və kompüterə pitwall-runner qoş.',
                'Add members, issue tokens, and connect pitwall-runner from their machines.',
              )}
            </p>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={L('Bağla', 'Close')} data-testid="members-close">
            <X size={16} />
          </button>
        </header>

        {issued && (
          <div className="members-token-box" data-testid="member-token-box">
            <div className="members-token-head">
              <strong>
                <KeyRound size={13} /> {L(`${issued.name} üçün token (yalnız bir dəfə görünür):`, `Token for ${issued.name} (shown once):`)}
              </strong>
              <button type="button" className="icon-button" onClick={() => setIssued(null)} aria-label={L('Bağla', 'Close')}>
                <X size={13} />
              </button>
            </div>
            <div className="members-cmd-row">
              <code className="members-token-val" data-testid="member-token-value">{issued.token}</code>
              <CopyBtn text={issued.token} testId="member-token-copy" />
            </div>
            <div className="members-runner-cmds">
              <div className="members-cmd-label">Linux / macOS:</div>
              <div className="members-cmd-row">
                <code data-testid="runner-cmd-linux">{runnerCommand('linux', issued.token)}</code>
                <CopyBtn text={runnerCommand('linux', issued.token)} />
              </div>
              <div className="members-cmd-label">Windows:</div>
              <div className="members-cmd-row">
                <code data-testid="runner-cmd-windows">{runnerCommand('windows', issued.token)}</code>
                <CopyBtn text={runnerCommand('windows', issued.token)} />
              </div>
              <a className="members-release-link" href={RELEASES_URL} target="_blank" rel="noreferrer">
                <ExternalLink size={12} /> {L('pitwall-runner yüklə (GitHub Releases)', 'Download pitwall-runner (GitHub Releases)')}
              </a>
            </div>
          </div>
        )}

        {manages && (
        <form className="members-add" onSubmit={(e) => void handleAdd(e)}>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={L('ad (slug, məs. besir)', 'slug (e.g. besir)')}
            pattern="[a-z][a-z0-9-]{0,31}"
            aria-label={L('Üzvün adı (slug)', 'Member slug')}
            data-testid="member-add-name"
          />
          <input
            value={display}
            onChange={(e) => setDisplay(e.target.value)}
            placeholder={L('Görünən ad (məs. Bəşir)', 'Display name (e.g. Bashir)')}
            aria-label={L('Görünən ad', 'Display name')}
            data-testid="member-add-display"
          />
          <button type="submit" className="button button-accent" disabled={busy || !name.trim()} data-testid="member-add-submit">
            <UserPlus size={14} /> {L('Əlavə et', 'Add')}
          </button>
        </form>
        )}

        {error && (
          <p className="home-error" data-testid="members-error">
            {error}
          </p>
        )}

        <ul className="home-list members-list">
          {loading && <li className="members-empty">{L('Yüklənir…', 'Loading…')}</li>}
          {!loading && list.length === 0 && <li className="members-empty">{L('Üzv yoxdur.', 'No members.')}</li>}
          {list.map((m) => (
            <li key={m.name} className="home-row members-row" data-testid="member-row" data-member={m.name}>
              <span className={`member-online-dot${m.online ? ' is-on' : ''}`} title={m.online ? L('Onlayn', 'Online') : L('Offlayn', 'Offline')} />
              <span className="home-text">
                <span className="home-name">
                  {m.display || m.name}
                  <span className="members-slug">@{m.name}</span>
                  <span className={`home-badge members-role-${m.role}`}>{m.role}</span>
                  {m.role === 'admin' && m.admin_until && (
                    <span className="home-badge">{formatAdminLeft(m.admin_until)}</span>
                  )}
                  <span className={`home-badge${m.online ? ' is-online' : ' is-offline'}`}>
                    {m.online ? L('onlayn', 'online') : L('offlayn', 'offline')}
                  </span>
                </span>
                <span className="home-path">
                  {m.runners.length > 0
                    ? m.runners.map((r) => (
                        <span key={r.id} className="members-runner-tag">
                          <Laptop size={11} /> {r.host} ({r.os})
                          {r.version && (
                            <span className="members-runner-version" data-testid="runner-version" title={L('pitwall-runner versiyası', 'pitwall-runner version')}>
                              v{r.version}
                            </span>
                          )}
                          {(m.name === me.name || isRoot) && (
                            <HelperSwitch runner={r} owner={m.name} people={list} onChanged={() => void refresh()} />
                          )}
                          {m.name !== me.name && !isRoot && helpsMe(r, me.name) && (
                            <span className="home-badge is-online" data-testid="runner-helps-me">{L('sənə açıq', 'open to you')}</span>
                          )}
                        </span>
                      ))
                    : L('Qoşulu runner yoxdur', 'No connected runner')}
                </span>
              </span>
              {isRoot && m.role !== 'root' && (
                <span className="members-actions">
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => void handleRotate(m.name)}
                    title={L('Tokeni yenilə', 'Rotate token')}
                    data-testid={`member-rotate-${m.name}`}
                  >
                    <RefreshCw size={12} /> {L('Token yenilə', 'New token')}
                  </button>
                  {m.role === 'admin' ? (
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() => void handleAdmin(m.name, null)}
                      data-testid={`member-revoke-admin-${m.name}`}
                    >
                      <Shield size={12} /> {L('Admini geri al', 'Revoke admin')}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="button"
                        disabled={busy}
                        onClick={() => void handleAdmin(m.name, 60)}
                        data-testid={`member-admin-1h-${m.name}`}
                      >
                        {L('Admin 1 saat', 'Admin 1h')}
                      </button>
                      <button
                        type="button"
                        className="button"
                        disabled={busy}
                        onClick={() => void handleAdmin(m.name, 1440)}
                        data-testid={`member-admin-1d-${m.name}`}
                      >
                        {L('Admin 1 gün', 'Admin 1d')}
                      </button>
                    </>
                  )}
                  {confirmDelete === m.name ? (
                    <>
                      <button type="button" className="button" onClick={() => setConfirmDelete(null)}>
                        {L('Ləğv et', 'Cancel')}
                      </button>
                      <button
                        type="button"
                        className="button button-danger"
                        disabled={busy}
                        onClick={() => void handleDelete(m.name)}
                        data-testid={`member-delete-yes-${m.name}`}
                      >
                        {L('Sil', 'Delete')}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="button button-danger"
                      disabled={busy}
                      onClick={() => setConfirmDelete(m.name)}
                      data-testid={`member-delete-${m.name}`}
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>

        {manages && <AuditLog members={list} />}

        <div className="members-foot">
          <div className="members-cmd-label">{L('Runner quraşdırma əmri:', 'Runner command:')}</div>
          <div className="members-cmd-row">
            <code>{runnerCommand('linux')}</code>
            <CopyBtn text={runnerCommand('linux')} />
          </div>
          <div className="members-cmd-row">
            <code>{runnerCommand('windows')}</code>
            <CopyBtn text={runnerCommand('windows')} />
          </div>
          <a className="members-release-link" href={RELEASES_URL} target="_blank" rel="noreferrer">
            <ExternalLink size={12} /> {RELEASES_URL}
          </a>
        </div>
      </div>
    </div>
  )
}
