import { useState } from 'react'
import { KeyRound, LogIn } from 'lucide-react'
import { api, ApiError, describe } from '../api'
import { L } from '../i18n'
import { OrchMark } from './TopBar'

/**
 * Shown in server mode when `/api/me` returns 401. Submits the member's token
 * to `POST /api/login` (which sets the `pitwall` HttpOnly cookie) and hands
 * control back to `App` on success.
 */
export function LoginScreen({ onSuccess }: { onSuccess: () => void }) {
  const [token, setToken] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = token.trim()
    if (!trimmed || busy) return
    setBusy(true)
    setError('')
    try {
      await api.login(trimmed)
      onSuccess()
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 401
          ? L('Token yanlışdır və ya etibarsızdır.', 'The token is wrong or invalid.')
          : describe(err),
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login-screen" data-testid="login-screen">
      <form className="login-card" onSubmit={(e) => void submit(e)}>
        <div className="login-head">
          <OrchMark />
          <div>
            <h1 className="login-title">Pitwall</h1>
            <p className="login-sub">{L('Server rejimi · token ilə daxil ol', 'Server mode · sign in with your token')}</p>
          </div>
        </div>
        <label className="login-field">
          <span>
            <KeyRound size={13} /> {L('Giriş tokeni', 'Access token')}
          </span>
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="pitwall_m_…"
            autoFocus
            autoComplete="current-password"
            data-testid="login-token"
          />
        </label>
        {error && (
          <p className="login-error" role="alert" data-testid="login-error">
            {error}
          </p>
        )}
        <button type="submit" className="button button-accent login-submit" disabled={busy || !token.trim()} data-testid="login-submit">
          <LogIn size={14} /> {busy ? L('Yoxlanılır…', 'Signing in…') : L('Daxil ol', 'Sign in')}
        </button>
      </form>
    </div>
  )
}
