import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy, ExternalLink, LogIn } from 'lucide-react'
import { api, describe, type GithubLogin } from '../api'
import { L } from '../i18n'

/** How often a sign-in under way is asked about. */
const LOGIN_POLL_MS = 2500
/** `gh`'s install page, for a computer the commands below do not fit. */
const GH_URL = 'https://cli.github.com'

/** How `gh` is installed on a computer. */
function installCommand(os: string | undefined): string {
  if (os === 'windows') return 'winget install --id GitHub.cli'
  if (os === 'macos') return 'brew install gh'
  return 'sudo pacman -S github-cli   # Debian/Ubuntu: sudo apt install gh'
}

/**
 * Signing in to GitHub from the board (D-025): the person's own runner runs
 * `gh auth login`; this shows the one-time code and the page to type it on,
 * and says when it is done. The token stays in `gh` on their computer.
 */
export function GithubConnect({ missing, os, onDone }: { missing: boolean; os?: string; onDone: () => void }) {
  const [login, setLogin] = useState<GithubLogin | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => void (alive.current = false)
  }, [])

  const take = useCallback(
    (now: GithubLogin) => {
      if (!alive.current) return
      setLogin(now)
      if (now.state === 'done') onDone()
    },
    [onDone],
  )

  const waiting = login?.state === 'waiting'
  useEffect(() => {
    if (!waiting) return
    const timer = window.setInterval(() => {
      // One poll lost to the network is not the end of the sign-in.
      api.githubLoginState().then(take, () => {})
    }, LOGIN_POLL_MS)
    return () => window.clearInterval(timer)
  }, [waiting, take])

  const connect = async () => {
    setBusy(true)
    setError('')
    try {
      take(await api.githubLogin())
    } catch (err) {
      if (alive.current) setError(describe(err))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  if (missing)
    return (
      <section className="gh-connect" data-testid="gh-missing-cli">
        <p>{L('Kompüterində GitHub CLI (gh) yoxdur. Onu bir dəfə quraşdır, sonra «Yoxla» düyməsini bas:', 'Your computer has no GitHub CLI (gh). Install it once, then press «Check»:')}</p>
        <code className="gh-command">{installCommand(os)}</code>
        <div className="gh-connect-actions">
          <button type="button" className="button button-accent" onClick={onDone} data-testid="gh-check">
            <Check size={13} /> {L('Yoxla', 'Check')}
          </button>
          <a className="button" href={GH_URL} target="_blank" rel="noreferrer">
            <ExternalLink size={13} /> cli.github.com
          </a>
        </div>
      </section>
    )

  const code = waiting ? login.code : null
  return (
    <section className="gh-connect" data-testid="gh-connect">
      {code ? (
        <>
          <p>{L('Bu kodu GitHub-da yaz və icazə ver:', 'Type this code on GitHub and allow it:')}</p>
          <div className="gh-code-row">
            <strong className="gh-code" data-testid="gh-code">
              {code}
            </strong>
            <button
              type="button"
              className="icon-button"
              onClick={() => {
                void navigator.clipboard?.writeText(code).then(() => alive.current && setCopied(true), () => {})
              }}
              title={L('Kodu kopyala', 'Copy the code')}
              aria-label={L('Kodu kopyala', 'Copy the code')}
              data-testid="gh-code-copy"
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </button>
          </div>
          <a className="button button-accent" href="https://github.com/login/device" target="_blank" rel="noreferrer" data-testid="gh-open-login">
            <ExternalLink size={13} /> {L('GitHub-ı aç', 'Open GitHub')}
          </a>
          <p className="gh-connect-note" role="status">
            {L('İcazə gözlənilir. Təsdiqləyəndən sonra repo-ların burada açılacaq.', 'Waiting for you to allow it. Your repos then open here.')}
          </p>
        </>
      ) : (
        <>
          <p>{L('GitHub hesabını qoş: repo-larını görürsən, bir kliklə kanvaya qoyub klonlayırsan.', 'Connect your GitHub account to see your repos, and put one on the board and clone it with one click.')}</p>
          <button type="button" className="button button-accent" disabled={busy} onClick={() => void connect()} data-testid="gh-login-start">
            <LogIn size={13} /> {busy ? L('Kod alınır…', 'Getting the code…') : L('GitHub-a qoşul', 'Connect GitHub')}
          </button>
          <p className="gh-connect-note">{L('Giriş sənin kompüterindəki gh-da saxlanır, lövhənin serverinə getmir.', 'The sign-in is kept in gh on your computer; it does not reach the board’s server.')}</p>
        </>
      )}
      {(error || login?.state === 'failed') && (
        <p className="tasks-note tasks-error" data-testid="gh-login-error">
          {error || login?.error}
        </p>
      )}
    </section>
  )
}
