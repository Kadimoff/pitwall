import { useMemo, useState } from 'react'
import { ArrowUpCircle, X } from 'lucide-react'
import type { MemberInfo, MeInfo } from '../api'
import { L } from '../i18n'
import { behindKey, runnerBehind, SELF_UPDATE_FROM, updatesItself } from '../versions'

/** Where a member reads how to update a runner. */
export const UPDATE_DOC_URL = 'https://github.com/Kadimoff/pitwall/blob/main/docs/coolify.md#yenil%C9%99'
const CLOSED_KEY = 'pitwall.runnerBehind.closed'

/**
 * Tells a member that one of their own runners is behind the server (D-021):
 * older, saying no version, or lacking what the board needs. Closed, it stays
 * closed for those runners at those versions; a newer server asks again.
 */
export function RunnerBehind({ me, members }: { me: MeInfo; members: MemberInfo[] }) {
  const server = me.version
  const behind = useMemo(() => {
    if (me.mode !== 'server' || !server) return []
    const mine = members.find((m) => m.name === me.name)
    return (mine?.runners ?? []).flatMap((r) => {
      const why = runnerBehind(r, server)
      return why ? [{ runner: r, why }] : []
    })
  }, [me.mode, me.name, members, server])
  const key = server ? behindKey(behind.map((b) => b.runner), server) : ''
  const [closed, setClosed] = useState(() => window.localStorage.getItem(CLOSED_KEY) ?? '')
  if (behind.length === 0 || closed === key) return null

  const close = () => {
    window.localStorage.setItem(CLOSED_KEY, key)
    setClosed(key)
  }
  // From 0.1.3 a runner updates itself; an older one is updated by hand (T-191).
  const itself = behind.every(({ runner }) => updatesItself(runner.version))
  const which = behind
    .map(({ runner, why }) => {
      const at = runner.version ? `v${runner.version}` : L('versiya demir', 'says no version')
      return why === 'features' ? `${runner.host} (${at}, ${L('yeni imkanlar yoxdur', 'lacks new features')})` : `${runner.host} (${at})`
    })
    .join(', ')
  return (
    <div className="runner-behind" role="status" data-testid="runner-behind">
      <ArrowUpCircle size={15} aria-hidden />
      <span>
        {behind.length === 1
          ? L(`Runner-in köhnədir: ${which} · server v${server}.`, `Your runner is behind: ${which} · server v${server}.`)
          : L(`Runner-lərin köhnədir: ${which} · server v${server}.`, `Your runners are behind: ${which} · server v${server}.`)}{' '}
        {L('Klonlama və kartın dəyişiklikləri işləməyə bilər.', 'Cloning and a card’s changes may not work.')}{' '}
        {itself ? (
          <>
            {L('Kompüterində:', 'On your computer:')} <code data-testid="runner-behind-cmd">pitwall-runner update</code>
          </>
        ) : (
          L(`v${SELF_UPDATE_FROM}-dən runner özü yenilənir (pitwall-runner update); bu dəfə əl ilə.`, `From v${SELF_UPDATE_FROM} a runner updates itself (pitwall-runner update); this time by hand.`)
        )}
      </span>
      <a href={UPDATE_DOC_URL} target="_blank" rel="noreferrer" data-testid="runner-behind-how">
        {L('Necə yeniləmək', 'How to update')}
      </a>
      <button type="button" className="runner-behind-close" onClick={close} aria-label={L('Bağla', 'Close')} data-testid="runner-behind-close">
        <X size={14} />
      </button>
    </div>
  )
}
