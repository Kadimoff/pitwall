import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal, type IMarker } from '@xterm/xterm'
import { Check, ChevronDown, CirclePlus, Clock, Copy, Eye, GitBranch, History, KeyRound, Laptop, Lock, Maximize2, MessageSquare, MessageSquareOff, Minimize2, MonitorPlay, RotateCcw, SquareTerminal, Unplug, X, Zap } from 'lucide-react'
import { agentOf, useCatalog } from '../agents'
import { api, sessionSocketUrl } from '../api'
import { MIN_H, MIN_W, type TerminalNode } from '../board'
import { phaseLabel, sessionPhase, takeBorn, takeFresh, useBoardApi, withLive, type Phase } from '../boardApi'
import { setWaiting, touch, useActive, useLive, watch } from '../motion'
import { asksPerson, bottomLines } from '../status'
import { useRenameRequest } from '../rename'
import { cleanOutput, LONG_LINES, LONG_MS, onSent } from '../output'
import { OutputViewer } from './OutputViewer'
import { ChangesPanel } from './ChangesPanel'
import { PixelKitty, phaseToKittyState } from './PixelKitty'
import { ChatFace } from './ChatFace'
import { SpeechBubble } from './SpeechBubble'
import { pickFace, tailLines } from '../chat'
import '../kitty-agent.css'
import { cancel, useHeldFor } from '../held'
import { theme, useTheme } from '../theme'
import { L } from '../i18n'
import { capped } from '../limit'
import { CONNECTABLE } from '../mainAgent'
import { addressesIn, devUrls, isLoopback, portUrl, publishDevUrls, shortUrl } from '../preview'

/** How far back a card looks for its dev server's address, in lines. */
const PREVIEW_LINES = 300
/** How often, at most, it looks while output streams. */
const PREVIEW_SCAN_MS = 500
import type { SessionInfo } from '../api'

const TERMINAL_FONT = '"JetBrainsMono Nerd Font Mono", "JetBrains Mono Variable", ui-monospace, monospace'

const THEMES = {
  dark: {
    background: '#0f0f12',
    foreground: '#e4e4e8',
    cursor: '#ff7a45',
    cursorAccent: '#0f0f12',
    selectionBackground: '#ff7a4555',
    black: '#1b1b20',
    brightBlack: '#5c5c66',
  },
  // On paper: dark text, and programs' pale colours darkened enough to read
  // (`minimumContrastRatio` below).
  light: {
    background: '#ffffff',
    foreground: '#1d1c1a',
    cursor: '#e5602a',
    cursorAccent: '#ffffff',
    selectionBackground: '#e5602a33',
    black: '#1d1c1a',
    brightBlack: '#77736b',
    white: '#77736b',
    brightWhite: '#3d3b37',
  },
} as const
const CONTRAST = { dark: 1, light: 4.5 } as const

type Link = 'connecting' | 'open' | 'closed'

const encoder = new TextEncoder()

/** The agent's icon; a click lists the agents, and a pick restarts the card with that CLI. */
/** How long the pointer rests on the badge before its menu opens, and stays after it leaves (T-164). */
const MENU_OPEN_MS = 300
const MENU_CLOSE_MS = 320

/**
 * The card's agent badge (T-164): resting on it or a click opens every
 * thing a card can do with its agent: restart (with or without yolo),
 * continue the last conversation, duplicate, another agent, another computer.
 * On a card one may only watch, it says whose it is and where it runs.
 * On a runner, anyone who sees the card may open what it changed (T-171).
 */
function AgentMenu({ id, current, info, writable, onChanges }: { id: string; current: TerminalNode['data']['agent']; info?: SessionInfo; writable: boolean; onChanges?: () => void }) {
  const board = useBoardApi()
  const agent = agentOf(current)
  const catalog = useCatalog()
  const [open, setOpen] = useState(false)
  const pinned = useRef(false)
  const timer = useRef<number | undefined>(undefined)
  const rootRef = useRef<HTMLSpanElement>(null)
  const server = board.me.mode === 'server'

  const close = () => {
    window.clearTimeout(timer.current)
    pinned.current = false
    setOpen(false)
  }

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return
      pinned.current = false
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      pinned.current = false
      setOpen(false)
    }
    window.addEventListener('mousedown', onDown, { capture: true })
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown, { capture: true })
      window.removeEventListener('keydown', onKey)
    }
  }, [open])
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const enter = () => {
    window.clearTimeout(timer.current)
    if (!open) timer.current = window.setTimeout(() => setOpen(true), MENU_OPEN_MS)
  }
  const leave = () => {
    window.clearTimeout(timer.current)
    if (open && !pinned.current) timer.current = window.setTimeout(() => setOpen(false), MENU_CLOSE_MS)
  }
  // A click opens it and keeps it open; on one opened by resting, it only keeps it; then it closes.
  const toggle = () => {
    window.clearTimeout(timer.current)
    if (open && pinned.current) return close()
    pinned.current = true
    setOpen(true)
  }
  const act = (run: () => void) => () => {
    close()
    run()
  }

  const runner = info?.runner ?? ''
  const on = board.computers.find((c) => c.id === runner)
  const why = (item: (typeof catalog)[number]) => {
    if (!server) return item.found ? null : L('PATH-da yoxdur', 'not on PATH')
    const where = on ?? board.computers.find((c) => c.mine)
    if (!where) return null
    return item.id === 'shell' || where.agents.includes(item.id) ? null : L(`${where.host}-da yoxdur`, `not on ${where.host}`)
  }
  const ready = catalog.filter((item) => item.id === current || !why(item))
  const missing = catalog.filter((item) => item.id !== current && why(item))
  const owner = info?.owner ? (board.members.find((m) => m.name === info.owner)?.display ?? info.owner) : ''

  return (
    <span className="agent-menu nodrag" ref={rootRef} onMouseEnter={enter} onMouseLeave={leave}>
      <button
        type="button"
        className={`agent-badge agent-switch${open ? ' is-on' : ''}`}
        style={{ '--tint': agent.tint } as React.CSSProperties}
        title={writable ? L(`${agent.label} · bütün seçimlər`, `${agent.label} · all the choices`) : agent.label}
        aria-label={L('Agent menyusu', 'Agent menu')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
        data-testid="agent-switch"
      >
        <agent.icon size={13} strokeWidth={2.2} />
        <ChevronDown size={9} strokeWidth={3} className="agent-switch-caret" />
      </button>
      {open && (
        <div className="agent-pop" data-testid="agent-pop">
          <div className="agent-pop-head">
            <span className="agent-badge" style={{ '--tint': agent.tint } as React.CSSProperties}>
              <agent.icon size={12} strokeWidth={2.2} />
            </span>
            <span className="agent-pop-title">
              {agent.label}
              {info?.yolo && <span className="agent-pop-tag">YOLO</span>}
            </span>
            {server && info?.host && (
              <span className="agent-pop-where">
                <Laptop size={11} /> {info.host}
              </span>
            )}
          </div>
          {server && info?.runner && onChanges && (
            <ul className="agent-actions" role="menu" aria-label={L('Kod', 'Code')}>
              <li>
                <button type="button" role="menuitem" onClick={act(onChanges)} data-testid="agent-act-changes">
                  <GitBranch size={13} /> {L('Dəyişikliklər', 'Changes')}
                  <span className="agent-list-hint">{L('branch, fayllar, commit-lər', 'branch, files, commits')}</span>
                </button>
              </li>
            </ul>
          )}
          {!writable ? (
            <p className="agent-pop-note" data-testid="agent-pop-readonly">
              {owner ? L(`${owner}-in kartıdır: yalnız baxa bilərsən.`, `${owner}’s card: you can only watch.`) : L('Bu karta yalnız baxa bilərsən.', 'You can only watch this card.')}
            </p>
          ) : (
            <>
              <ul className="agent-actions" role="menu" aria-label={L('Əməllər', 'Actions')}>
                <li>
                  <button type="button" role="menuitem" onClick={act(() => board.restart(id))} data-testid="agent-act-restart">
                    <RotateCcw size={13} /> {L('Yenidən başlat', 'Restart')}
                  </button>
                </li>
                {agent.yolo && (
                  <li>
                    <button type="button" role="menuitem" onClick={act(() => board.restartWith(id, { yolo: !info?.yolo }))} data-testid="agent-act-yolo">
                      <Zap size={13} /> {info?.yolo ? L('YOLO-suz yenidən başlat', 'Restart without yolo') : L('YOLO ilə yenidən başlat', 'Restart in yolo')}
                    </button>
                  </li>
                )}
                {agent.resume && (
                  <li>
                    <button type="button" role="menuitem" onClick={act(() => board.resume(id))} data-testid="agent-act-resume">
                      <History size={13} /> {L('Söhbəti davam etdir', 'Continue the conversation')}
                    </button>
                  </li>
                )}
                <li>
                  <button type="button" role="menuitem" onClick={act(() => board.duplicate(id))} data-testid="agent-act-duplicate">
                    <Copy size={13} /> {L('Dublikat', 'Duplicate')}
                  </button>
                </li>
              </ul>
              <div className="agent-pop-section">{L('Başqa agentlə yenidən başlat', 'Restart with another agent')}</div>
              <ul className="agent-list" role="menu" data-testid="agent-list">
                {ready.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      role="menuitem"
                      className={item.id === current ? 'is-current' : ''}
                      onClick={act(() => board.restartAs(id, item.id))}
                      data-testid={`agent-pick-${item.id}`}
                    >
                      <span className="agent-badge" style={{ '--tint': item.tint } as React.CSSProperties}>
                        <item.icon size={12} strokeWidth={2.2} />
                      </span>
                      <span className="agent-list-name">{item.label}</span>
                      {item.id === current ? <Check size={13} className="agent-list-check" /> : <span className="agent-list-hint">{L('yenidən başlat', 'restart')}</span>}
                    </button>
                  </li>
                ))}
              </ul>
              {missing.length > 0 && (
                <ul className="agent-missing" aria-label={L('Quraşdırılmayanlar', 'Not installed')} data-testid="agent-missing-list">
                  {missing.map((item) => (
                    <li key={item.id} title={why(item) ?? ''}>
                      <span className="agent-badge" style={{ '--tint': item.tint } as React.CSSProperties}>
                        <item.icon size={11} strokeWidth={2.2} />
                      </span>
                      <span className="agent-list-name">{item.label}</span>
                      <span className="agent-list-why">{why(item)}</span>
                    </li>
                  ))}
                </ul>
              )}
              {server && board.computers.length > 1 && (
                <>
                  <div className="agent-pop-section">{L('Başqa kompüterdə yenidən başlat', 'Restart on another computer')}</div>
                  <ul className="agent-actions" role="menu" aria-label={L('Kompüter', 'Computer')}>
                    {board.computers.map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          role="menuitem"
                          className={c.id === runner ? 'is-current' : ''}
                          disabled={c.id === runner || (current !== 'shell' && !c.agents.includes(current))}
                          onClick={act(() => board.restartWith(id, { runner: c.id }))}
                          data-testid={`agent-computer-${c.id}`}
                        >
                          <Laptop size={13} /> {c.mine ? c.host : `${c.host} · ${c.ownerDisplay}`}
                          {c.id === runner && <Check size={13} className="agent-list-check" />}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </div>
      )}
    </span>
  )
}

/** Type size for a terminal this wide: 13 px as usual, growing to keep about TYPE_COLS columns, at most 32 px. */
const TYPE_COLS = 96
/** Below this width (in the head's own pixels) the head drops words for marks (S-106). */
const TIGHT_HEAD = 480

function typeFor(width: number): number {
  return Math.max(13, Math.min(32, Math.floor(width / (TYPE_COLS * 0.6))))
}

/** Below this width the card's head leaves out its kitty, so its buttons stay inside (T-174). */
const NARROW_HEAD_W = 420

export function TerminalCard({ id, data, selected, width }: NodeProps<TerminalNode>) {
  // Re-render when the server's catalog arrives: an agent's look and abilities come from it.
  useCatalog()
  const board = useBoardApi()
  // Made in this page (not loaded): it grows in once.
  const [born] = useState(() => takeBorn(id))
  const [freshSpawn, setFreshSpawn] = useState(false)
  const [booting, setBooting] = useState(born)
  const agent = agentOf(data.agent)

  const bodyRef = useRef<HTMLDivElement | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const replayingRef = useRef(false)
  const exitedRef = useRef(false)
  const goneRef = useRef(false)

  const [link, setLink] = useState<Link>('connecting')
  const [exit, setExit] = useState<{ session: string; code: number | null } | null>(null)
  const [editing, setEditing] = useState(false)
  useRenameRequest(id, () => setEditing(true))
  const [confirmClose, setConfirmClose] = useState(false)
  const [grantsOpen, setGrantsOpen] = useState(false)
  const [changesOpen, setChangesOpen] = useState(false)

  // The output viewer (T-075): a mark where the last line was sent; a long
  // answer after it offers «Çıxışı gör».
  const markRef = useRef<IMarker | null>(null)
  const sentAt = useRef(0)
  const [longAnswer, setLongAnswer] = useState(false)
  const [viewing, setViewing] = useState<string | null>(null)
  const markNow = useRef(() => {})
  markNow.current = () => {
    const term = termRef.current
    if (!term) return
    markRef.current?.dispose()
    markRef.current = term.registerMarker(0) ?? null
    sentAt.current = Date.now()
    setLongAnswer(false)
  }

  // The loopback addresses its output named, the latest first (T-200).
  const [previews, setPreviews] = useState<string[]>([])
  const [previewOpen, setPreviewOpen] = useState(false)
  const canPreviewRef = useRef(false)
  const openPreviewRef = useRef<(url: string) => void>(() => {})
  const followRef = useRef<(url: string) => void>(() => {})
  // Output came live since the last scan, not the scrollback replayed on opening the page.
  const liveOutRef = useRef(false)
  const info = data.session ? board.sessions.get(data.session) : undefined
  const canWrite = board.canWrite(data.session, data.agent)
  const canWriteRef = useRef(canWrite)
  canWriteRef.current = canWrite
  const ownerDisplay = info?.owner
    ? (board.members.find((m) => m.name === info.owner)?.display || info.owner)
    : undefined
  // Server mode: the owner lets others type into it (D-020); one they let sees it says so.
  const mine = board.me.mode === 'server' && !!info?.owner && info.owner === board.me.name
  // Its dev server's page shows on the board (T-200): `localhost` is the owner's computer, so only for one's own.
  const canPreview = board.me.mode !== 'server' || mine
  canPreviewRef.current = canPreview
  openPreviewRef.current = (url) => board.openPreview(id, url)
  followRef.current = (url) => board.openPreview(id, url, true)
  // What it names is kept for a web card wired to it later (T-202).
  useEffect(() => publishDevUrls(id, previews), [id, previews])
  const grants = data.grants ?? []
  // An agent's face is its chat, a shell's its terminal (D-026). The choice is
  // the card's, in the board file; on another person's card it is only here.
  const [faceHere, setFaceHere] = useState<'chat' | 'terminal' | null>(null)
  const face = (data.theirs ? faceHere : null) ?? data.face ?? 'chat'
  const chat = data.agent !== 'shell' && face === 'chat'
  const showFace = (next: 'chat' | 'terminal') => (data.theirs ? setFaceHere(next) : pickFace(id, next))
  // «Cavab ver»: the cursor goes in once the terminal is shown.
  const [tail, setTail] = useState<string[]>([])
  const focusNext = useRef(false)
  const fitRef = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    if (chat) return
    fitRef.current?.()
    if (!focusNext.current) return
    focusNext.current = false
    termRef.current?.focus()
  }, [chat])
  const openTerminal = () => {
    focusNext.current = true
    showFace('terminal')
  }
  // The computer it runs on, when that says something: someone else's helper, or one of several of the owner's (D-020).
  const [runnerOwner, runnerHost] = (info?.runner ?? '').split('/')
  const ownersRunners = board.members.find((m) => m.name === info?.owner)?.runners.length ?? 0
  const showHost = board.me.mode === 'server' && !!runnerHost && (runnerOwner !== info?.owner || ownersRunners > 1)
  const hostLabel = runnerOwner !== info?.owner ? `${runnerHost} · ${board.members.find((m) => m.name === runnerOwner)?.display || runnerOwner}` : runnerHost
  const lentToMe = board.me.mode === 'server' && !!info?.owner && info.owner !== board.me.name && grants.includes(board.me.name)
  const known = sessionPhase(data.session, board)
  const gone = known === 'gone'
  const exitCode = exit && exit.session === data.session ? exit.code : info?.status === 'exited' ? info.exit_code : undefined
  const exited = exitCode !== undefined
  const live = useLive(data.session)
  // Commands held until this terminal's question is over (P-43), or until it has started (S-120).
  const held = useHeldFor(data.session)
  const phase: Phase = gone ? 'gone' : exited ? 'exited' : link !== 'open' ? 'connecting' : withLive(known, live)
  exitedRef.current = exited
  goneRef.current = gone

  // The terminal follows the board's theme, before the next paint: the theme
  // switch takes its new picture of the page then (S-42).
  const look = useTheme()
  useLayoutEffect(() => {
    const term = termRef.current
    if (!term) return
    term.options.theme = THEMES[look]
    term.options.minimumContrastRatio = CONTRAST[look]
  }, [look])

  useLayoutEffect(() => {
    const term = termRef.current
    if (!term) return
    term.options.disableStdin = !canWrite
  }, [canWrite])

  // One xterm per card, kept across reconnects.
  useEffect(() => {
    const body = bodyRef.current
    if (!body) return
    const term = new Terminal({
      fontFamily: TERMINAL_FONT,
      fontSize: 13,
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: 5000,
      allowProposedApi: false,
      theme: THEMES[theme()],
      minimumContrastRatio: CONTRAST[theme()],
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(body)
    termRef.current = term

    const send = (bytes: Uint8Array<ArrayBuffer>) => {
      if (!canWriteRef.current) return
      const ws = wsRef.current
      if (ws?.readyState === WebSocket.OPEN && !replayingRef.current) ws.send(bytes)
    }
    const typed = term.onData((text) => {
      if (!canWriteRef.current) return
      // Enter typed here sends a line too: its answer starts after it.
      if (text.includes('\r') && !replayingRef.current) markNow.current()
      send(encoder.encode(text))
    })
    const binary = term.onBinary((text) => send(Uint8Array.from(text, (c) => c.charCodeAt(0))))
    const resized = term.onResize(({ cols, rows }) => {
      if (!canWriteRef.current) return
      const ws = wsRef.current
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'resize', cols, rows }))
    })
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown' || !event.ctrlKey || !event.shiftKey) return true
      if (event.code === 'KeyC') {
        const selection = term.getSelection()
        if (selection) void navigator.clipboard?.writeText(selection)
        return false
      }
      if (event.code === 'KeyV') {
        if (canWriteRef.current) void navigator.clipboard?.readText().then((text) => term.paste(text))
        return false
      }
      return true
    })

    // A dev server's address in the output (T-200): looked for at most every PREVIEW_SCAN_MS while it streams.
    let scanTimer = 0
    let latest = ''
    const scan = () => {
      scanTimer = 0
      const live = liveOutRef.current
      liveOutRef.current = false
      const buffer = term.buffer.active
      const lines: string[] = []
      for (let i = Math.max(0, buffer.length - PREVIEW_LINES); i < buffer.length; i += 1) {
        const line = buffer.getLine(i)
        if (!line) continue
        const text = line.translateToString(true)
        // A long address wraps: its rest goes on the line before.
        if (line.isWrapped && lines.length) lines[lines.length - 1] += text
        else lines.push(text)
      }
      const last = tailLines(lines)
      setTail((now) => (now.join('\n') === last.join('\n') ? now : last))
      const found = devUrls(lines.join('\n'), window.location.origin)
      setPreviews((now) => (now.join(' ') === found.join(' ') ? now : found))
      // A new address, just printed: the web card wired to it opens it as a tab (T-202).
      const next = found[0] ?? ''
      if (live && next && next !== latest && canPreviewRef.current) followRef.current(next)
      latest = next
    }
    const parsed = term.onWriteParsed(() => {
      if (!scanTimer) scanTimer = window.setTimeout(scan, PREVIEW_SCAN_MS)
    })
    // Addresses in it are links: one on this computer opens on the board, any other in a browser tab.
    const links = term.registerLinkProvider({
      provideLinks(y, callback) {
        const line = term.buffer.active.getLine(y - 1)
        const found = line ? addressesIn(line.translateToString(true)) : []
        callback(
          found.length
            ? found.map(({ url, start, end }) => ({
                range: { start: { x: start, y }, end: { x: end, y } },
                text: url,
                decorations: { underline: true, pointerCursor: true },
                activate: (_event: MouseEvent, text: string) => {
                  if (!isLoopback(text)) window.open(text, '_blank', 'noopener,noreferrer')
                  else if (canPreviewRef.current) openPreviewRef.current(text)
                },
              }))
            : undefined,
        )
      },
    })

    let frame = 0
    const measure = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (body.clientWidth <= 0 || body.clientHeight <= 0) return
        // A wider card gets bigger type, not hundreds of tiny columns (T-078).
        const size = typeFor(body.clientWidth)
        if (term.options.fontSize !== size) term.options.fontSize = size
        // The header grows with it, so a big card's name and status read at the same zoom.
        const card = body.closest<HTMLElement>('[data-testid="terminal-card"]')
        card?.style.setProperty('--card-scale', String(size / 13))
        // A narrow head drops words for marks, so the name and the buttons keep their room (S-106).
        card?.setAttribute('data-head', body.clientWidth / (size / 13) < TIGHT_HEAD ? 'tight' : 'roomy')
        fit.fit()
      })
    }
    fitRef.current = measure
    const observer = new ResizeObserver(measure)
    observer.observe(body)

    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(scanTimer)
      parsed.dispose()
      links.dispose()
      observer.disconnect()
      typed.dispose()
      binary.dispose()
      resized.dispose()
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
  }, [])

  // Watch the card's session; come back after a dropped socket. Only once the
  // server has listed the session: a board saved before a server restart
  // names sessions that are gone, and asking for them only fills the
  // browser console with failed sockets.
  // Once listed, a session stays connectable: a poll answered just before
  // a spawn may briefly leave the new session out.
  const session = data.session
  const [listedFor, setListedFor] = useState<string | null>(null)
  if (session && board.sessionsKnown && info && listedFor !== session) setListedFor(session)
  const listed = !!session && listedFor === session
  useEffect(() => {
    const term = termRef.current
    if (!term || !session || !listed) return
    let disposed = false
    let socket: WebSocket | null = null
    let timer = 0
    let freshTimer = 0
    let bootTimer = 0
    let attempt = 0

    const connect = () => {
      const fresh = takeFresh(session)
      if (fresh) {
        setFreshSpawn(true)
        window.clearTimeout(freshTimer)
        freshTimer = window.setTimeout(() => setFreshSpawn(false), 900)
      }
      setLink('connecting')
      const ws = new WebSocket(sessionSocketUrl(session))
      ws.binaryType = 'arraybuffer'
      socket = ws
      wsRef.current = ws
      let first = true

      ws.onopen = () => {
        attempt = 0
        term.reset()
        markRef.current = null
        setLongAnswer(false)
        setLink('open')
        watch(session, true)
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }))
        window.clearTimeout(bootTimer)
        bootTimer = window.setTimeout(() => setBooting(false), 1500)
      }
      ws.onmessage = (event) => {
        if (typeof event.data === 'string') {
          try {
            const message = JSON.parse(event.data) as { type?: string; code?: number | null }
            if (message.type === 'exit') {
              exitedRef.current = true
              setBooting(false)
              setExit({ session, code: message.code ?? null })
            }
          } catch {
            // not a control message
          }
          return
        }
        const bytes = new Uint8Array(event.data as ArrayBuffer)
        if (bytes.length > 0) setBooting(false)
        if (first && !fresh) {
          replayingRef.current = true
          term.write(bytes, () => {
            replayingRef.current = false
            // An agent may have been asking before this page opened.
            setWaiting(session, asksPerson(bottomLines(term)))
          })
        } else {
          term.write(bytes)
          liveOutRef.current = true
          // Live output (not the replayed scrollback): its wires flow.
          touch(session)
        }
        first = false
      }
      ws.onclose = (event) => {
        if (wsRef.current === ws) wsRef.current = null
        watch(session, false)
        if (disposed) return
        setLink('closed')
        if (exitedRef.current || goneRef.current) return
        attempt += 1
        const delay = event.code === 4000 ? 0 : Math.min(5000, 400 * attempt)
        timer = window.setTimeout(connect, delay)
      }
    }

    connect()
    return () => {
      disposed = true
      window.clearTimeout(timer)
      window.clearTimeout(freshTimer)
      window.clearTimeout(bootTimer)
      replayingRef.current = false
      watch(session, false)
      socket?.close()
    }
  }, [session, listed])

  // Once the agent goes quiet, read the bottom of its screen: is it asking the person?
  const printing = useActive([session])
  useEffect(() => {
    const term = termRef.current
    if (!term || !session || printing || link !== 'open') return
    setWaiting(session, asksPerson(bottomLines(term)))
    // Quiet again: was the answer since the last send a long one?
    const mark = markRef.current
    if (!mark || mark.isDisposed || mark.line < 0) return
    const buffer = term.buffer.active
    const lines = buffer.baseY + buffer.cursorY - mark.line
    if (lines >= LONG_LINES || (lines > 1 && Date.now() - sentAt.current >= LONG_MS)) setLongAnswer(true)
  }, [printing, session, link])

  // Lines the board sends to this session mark too.
  useEffect(() => {
    if (!session) return
    return onSent(session, () => markNow.current())
  }, [session])

  /** The text after the mark: wrapped rows joined, frames and the prompt taken off. */
  const readAnswer = (): string => {
    const term = termRef.current
    if (!term) return ''
    const buffer = term.buffer.active
    const mark = markRef.current
    const start = mark && !mark.isDisposed && mark.line >= 0 ? mark.line + 1 : Math.max(0, buffer.length - 200)
    const rows: string[] = []
    for (let i = start; i < buffer.length; i++) {
      const line = buffer.getLine(i)
      if (!line) continue
      const text = line.translateToString(true)
      if (line.isWrapped) {
        // The rest of the sent line itself, or of a long output line.
        if (rows.length) rows[rows.length - 1] += text
        continue
      }
      rows.push(text)
    }
    return cleanOutput(rows)
  }

  const reply = (text: string) => {
    setViewing(null)
    if (!session) return
    void api
      .input(session, text, false)
      .then(() => new Promise((done) => window.setTimeout(done, 60)))
      .then(() => api.input(session, '', true))
      .catch(() => undefined)
  }

  useEffect(() => {
    if (!confirmClose) return
    const timer = window.setTimeout(() => setConfirmClose(false), 3000)
    return () => window.clearTimeout(timer)
  }, [confirmClose])

  const askClose = () => {
    if (gone || exited || confirmClose) board.close(id)
    else setConfirmClose(true)
  }

  const commitName = (value: string) => {
    setEditing(false)
    const name = value.trim()
    if (name && name !== data.name) board.rename(id, name)
  }

  const onNameKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') commitName(event.currentTarget.value)
    if (event.key === 'Escape') setEditing(false)
  }

  return (
    <>
      <NodeResizer minWidth={MIN_W} minHeight={MIN_H} handleClassName="card-handle" lineClassName="card-line" isVisible={!data.locked} />
      <Handle type="source" position={Position.Left} id="l" className="port" />
      <Handle type="source" position={Position.Right} id="r" className="port" />
      <SpeechBubble card={id} />
      <div
        className={`card${selected ? ' is-selected' : ''}${born ? ' is-born' : ''}${freshSpawn ? ' is-fresh' : ''}`}
        data-phase={phase}
        data-testid="terminal-card"
        data-agent={data.agent}
        data-session={data.session ?? ''}
        data-face={chat ? 'chat' : 'terminal'}
        onMouseDown={(event) => {
          if (!chat && !(event.target as HTMLElement).closest('button, input')) termRef.current?.focus()
        }}
      >
        <header className="card-head card-drag">
          <AgentMenu id={id} current={data.agent} info={info} writable={canWrite && !data.theirs} onChanges={() => setChangesOpen(true)} />
          {(width ?? NARROW_HEAD_W) >= NARROW_HEAD_W && (
            <PixelKitty
              state={phaseToKittyState(phase)}
              size={26}
              className="card-kitty"
              title={phaseLabel(phase)}
            />
          )}
          {editing ? (
            <input
              className="card-name-input nodrag"
              defaultValue={data.name}
              autoFocus
              {...capped(40)}
              onBlur={(event) => commitName(event.currentTarget.value)}
              onKeyDown={onNameKey}
              aria-label={L('Kartın adı', "The card's name")}
            />
          ) : (
            <span className="card-name" title={L('Adını dəyişmək üçün iki dəfə klik et', 'Double-click to rename')} onDoubleClick={() => setEditing(true)}>
              {data.name}
            </span>
          )}
          <span className="card-agent">{agent.label}</span>
          {board.me.mode === 'server' && ownerDisplay && (
            <span className="card-owner" data-testid="card-owner" title={info?.runner ?? info?.owner}>
              {ownerDisplay}
            </span>
          )}
          {info?.github && (
            <span
              className="card-github"
              title={L(`${ownerDisplay || 'Root'}-un GitHub terminalı: onun kompüterində, onun GitHub girişi ilə işləyir`, `${ownerDisplay || 'Root'}'s GitHub terminal: runs on their computer, with their GitHub sign-in`)}
              data-testid="card-github"
            >
              <GitBranch size={11} /> GitHub
            </span>
          )}
          {showHost && (
            <span className="card-host" data-testid="card-host" title={L(`${info?.runner} kompüterində işləyir`, `Runs on ${info?.runner}`)}>
              <Laptop size={11} /> {hostLabel}
            </span>
          )}
          {lentToMe && (
            <span className="card-lent" data-testid="card-lent" title={L(`${ownerDisplay} sənə bu terminala yazmağa icazə verib`, `${ownerDisplay} lets you type into this terminal`)}>
              <KeyRound size={11} /> {L('icazəli', 'allowed')}
            </span>
          )}
          {board.me.mode === 'server' && data.quiet && (
            <span
              className="card-quiet"
              title={L('Başqalarının agentləri bu karta mesaj yaza bilmir (sahibi bağlayıb)', 'Other people’s agents may not message this card (its owner turned that off)')}
              data-testid="card-quiet"
            >
              <MessageSquareOff size={11} /> {L('mesaj qəbul etmir', 'no messages')}
            </span>
          )}
          {mine && grants.length > 0 && (
            <span className="card-lent" data-testid="card-grants-count" title={grants.map((g) => board.members.find((m) => m.name === g)?.display || g).join(', ')}>
              <KeyRound size={11} /> {grants.length}
            </span>
          )}
          {!canWrite && (
            <span className="card-readonly" data-testid="card-readonly" title={L('Başqasının terminalıdır: yalnız baxmaq olar', "Another member's terminal: view only")}>
              <Eye size={11} /> {L('yalnız baxmaq', 'view only')}
            </span>
          )}
          {board.me.mode === 'server' && info && info.online === false && (
            <span className="card-offline" data-testid="card-offline" title={L('Runner bağlantısı kəsilib', 'Runner disconnected')}>
              <Unplug size={11} /> {L('bağlantı yoxdur', 'disconnected')}
            </span>
          )}
          {data.main && (
            <span className="card-main" title={L('Əsas agent: əmr sətrinə yazılan tapşırıqlar ona gedir', 'Main agent: tasks typed in the command bar go to it')} data-testid="card-main">
              MAIN
            </span>
          )}
          {data.main && <ToolsBadge agent={data.agent} tools={info?.tools} />}
          {data.locked && (
            <span className="locked-mark" title={L('Kilidlidir: Laylar panelindən aç', 'Locked: unlock it in the Layers panel')} data-testid="locked-mark">
              <Lock size={11} />
            </span>
          )}
          {info?.yolo && (
            <span className="yolo-badge" title={L('İcazə soruşmadan işləyir (yolo)', 'Works without asking for permission (yolo)')} data-testid="yolo-badge">
              YOLO
            </span>
          )}
          <span className={`phase phase-${phase}`} data-testid="card-phase" title={phaseLabel(phase)}>
            <span className="phase-dot" />
            <span className="phase-label">
              {phaseLabel(phase)}
              {phase === 'exited' && exitCode !== null ? ` · ${exitCode}` : ''}
            </span>
          </span>
          <span className="card-actions nodrag">
            {canPreview && previews.length > 0 && (
              <span className="preview-anchor">
                <button
                  type="button"
                  className={`card-preview${previewOpen ? ' is-on' : ''}`}
                  title={L(
                    `${shortUrl(previews[0])}: lövhədə, bu terminalın veb kartında tab kimi aç`,
                    `${shortUrl(previews[0])}: open on the board, as a tab of this terminal's web card`,
                  )}
                  aria-expanded={previews.length > 1 ? previewOpen : undefined}
                  onClick={() => (previews.length === 1 ? board.openPreview(id, previews[0]) : setPreviewOpen(!previewOpen))}
                  data-testid="card-preview"
                >
                  <MonitorPlay size={13} />
                  <span className="card-preview-label">{portUrl(previews[0])}</span>
                  {previews.length > 1 && <ChevronDown size={11} />}
                </button>
                {previewOpen && previews.length > 1 && (
                  <span className="preview-menu" role="menu" data-testid="preview-menu">
                    {previews.map((url) => (
                      <button
                        key={url}
                        type="button"
                        role="menuitem"
                        className="preview-row"
                        onClick={() => {
                          board.openPreview(id, url)
                          setPreviewOpen(false)
                        }}
                        data-testid="preview-row"
                      >
                        <MonitorPlay size={12} /> {shortUrl(url)}
                      </button>
                    ))}
                    <button
                      type="button"
                      role="menuitem"
                      className="preview-row preview-all"
                      onClick={() => {
                        for (const url of [...previews].reverse()) board.openPreview(id, url)
                        setPreviewOpen(false)
                      }}
                      data-testid="preview-all"
                    >
                      {L('Hamısını tab kimi aç', 'Open them all as tabs')}
                    </button>
                  </span>
                )}
              </span>
            )}
            {mine && (
              <span className="grants-anchor">
                <button
                  type="button"
                  className={`icon-button${grantsOpen ? ' is-on' : ''}`}
                  title={L('İcazə ver: kim bu terminala yaza bilər', 'Allow: who may type into this terminal')}
                  aria-label={L('İcazə ver', 'Allow')}
                  aria-expanded={grantsOpen}
                  onClick={() => setGrantsOpen(!grantsOpen)}
                  data-testid="card-grants"
                >
                  <KeyRound size={13} />
                </button>
                {grantsOpen && (
                  <span className="grants-menu" role="menu" data-testid="grants-menu">
                    <span className="grants-head">{L('Bu terminala kim yaza bilər:', 'Who may type into this terminal:')}</span>
                    {board.members
                      .filter((m) => m.name !== board.me.name)
                      .map((m) => (
                        <label key={m.name} className="grants-row" data-testid="grants-row">
                          <input
                            type="checkbox"
                            checked={grants.includes(m.name)}
                            onChange={(event) => board.setGrants(id, event.target.checked ? [...grants, m.name] : grants.filter((g) => g !== m.name))}
                            data-name={m.name}
                          />
                          <span>{m.display || m.name}</span>
                        </label>
                      ))}
                    {info?.github && (
                      <span className="grants-warn" data-testid="grants-warn-github">
                        {L('Bu GitHub terminalıdır: icazə verdiyin adam sənin GitHub girişinlə push edə bilər. Hər yazısı audit jurnalına düşür.', 'This is a GitHub terminal: whoever you allow can push with your GitHub sign-in. Everything they type is in the audit log.')}
                      </span>
                    )}
                    {data.agent === 'shell' && (
                      <span className="grants-warn" data-testid="grants-warn">
                        {L('Diqqət: bu shell-dir. İcazəli adam kompüterində istənilən əmri işlədə bilər.', 'Careful: this is a shell. Whoever you allow can run any command on your computer.')}
                      </span>
                    )}
                    <label className="grants-row grants-quiet" data-testid="card-quiet-toggle">
                      <input type="checkbox" checked={!!data.quiet} onChange={(event) => board.setQuiet(id, event.target.checked)} />
                      <span>
                        {L('Mesaj qəbul etmirəm', 'Take no messages')}
                        <small>{L('Başqalarının agentləri (root-unkular da) bu karta yaza bilməz; öz agentlərin yazır.', 'Other people’s agents (root’s too) may not write to it; your own agents still do.')}</small>
                      </span>
                    </label>
                    <span className="grants-note">{L('Bağlamaq yalnız sənə qalır.', 'Only you can close it.')}</span>
                  </span>
                )}
              </span>
            )}
            {data.agent !== 'shell' && (
              <button
                type="button"
                className="icon-button"
                title={chat ? L('Terminalı göstər', 'Show the terminal') : L('Söhbəti göstər', 'Show the chat')}
                aria-label={chat ? L('Terminalı göstər', 'Show the terminal') : L('Söhbəti göstər', 'Show the chat')}
                onClick={() => showFace(chat ? 'terminal' : 'chat')}
                data-testid="card-face"
              >
                {chat ? <SquareTerminal size={14} /> : <MessageSquare size={13} />}
              </button>
            )}
            <button
              type="button"
              className={`icon-button${board.maximized === id ? ' is-on' : ''}`}
              title={board.maximized === id ? L('Kiçilt: əvvəlki görünüşə qayıt', 'Restore: back to the previous view') : L('Böyüt: kartı ekrana yay', 'Maximize: fill the screen with the card')}
              aria-label={board.maximized === id ? L('Kiçilt', 'Restore') : L('Böyüt', 'Maximize')}
              onClick={() => board.maximize(id)}
              data-testid="card-maximize"
            >
              {board.maximized === id ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
            <button
              type="button"
              className="icon-button"
              title={L('Dublikat: eyni agentlə yeni kart', 'Duplicate: a new card with the same agent')}
              aria-label="Dublikat"
              onClick={() => board.duplicate(id)}
              data-testid="card-duplicate"
            >
              <Copy size={13} />
            </button>
            <button type="button" className="icon-button" disabled={!canWrite || !!data.theirs} title={L('Yenidən başlat', 'Restart')} aria-label={L('Yenidən başlat', 'Restart')} onClick={() => board.restart(id)}>
              <RotateCcw size={14} />
            </button>
            <button
              type="button"
              className={`icon-button${confirmClose ? ' is-danger' : ''}`}
              title={
                !canWrite
                  ? L('Yalnız baxmaq: başqasının terminalını bağlamaq olmaz', "View only: cannot close another member's terminal")
                  : data.locked
                    ? L('Kilidlidir: bağlamaq üçün əvvəl kilidi aç', 'Locked: unlock it first to close it')
                    : confirmClose
                      ? L('Bir də bas: proses dayanacaq', 'Press again: the process stops')
                      : L('Bağla', 'Close')
              }
              aria-label={L('Bağla', 'Close')}
              onClick={askClose}
              disabled={data.locked || !canWrite}
            >
              {confirmClose ? <span className="confirm-text">{L('Bağla?', 'Close?')}</span> : <X size={15} />}
            </button>
          </span>
        </header>
        {/* Under the chat the terminal keeps its size and its text; it only takes no keys or clicks. */}
        <div className="card-body nodrag nowheel nopan" ref={bodyRef} inert={chat} />
        {chat && (
          <ChatFace
            card={id}
            name={data.name}
            agent={agent.label}
            phase={phase}
            tail={tail}
            picked={!!selected}
            raised={held.length > 0 || (longAnswer && !printing) || phase === 'exited' || phase === 'gone'}
            onAnswer={canWrite ? openTerminal : undefined}
          />
        )}
        {(phase === 'connecting' || booting) && phase !== 'exited' && phase !== 'gone' && (
          <div className="kitty-loading" data-testid="kitty-loading" aria-live="polite">
            <div className="kitty-loading-stage">
              <PixelKitty state="thinking" size={44} className="kitty-loading-mascot" />
            </div>
            <div className="kitty-loading-bar" aria-hidden="true">
              <div className="kitty-loading-bar-fill" />
            </div>
            <span className="kitty-loading-text">
              {phase === 'connecting'
                ? L('Agentə qoşulur...', 'Connecting to agent...')
                : L('Terminal hazırlanır...', 'Preparing terminal...')}
            </span>
          </div>
        )}
        {/* Until the card is picked, its screen moves the card (drag) and the
            board (wheel); a click picks it and puts the cursor in it. */}
        {!chat && !selected && phase !== 'exited' && phase !== 'gone' && (
          <div
            className="card-shield card-drag"
            onClick={() => termRef.current?.focus()}
            title={L('Sürüklə: pəncərəni apar · təkər: lövhəni sürüşdür · klik: yaz', 'Drag: move the window · wheel: scroll the board · click: type')}
            data-testid="card-shield"
          />
        )}
        {held.length > 0 && data.session && (
          <div className="card-held nodrag" data-testid="card-held" data-why={held[held.length - 1].why} title={held.map((item) => item.text).join('\n')}>
            <Clock size={13} aria-hidden />
            <span className="card-held-what">
              {held.length > 1 ? L(`${held.length} əmr gözləyir`, `${held.length} commands wait`) : L('Əmr gözləyir', 'A command waits')}: <code>{held[held.length - 1].text}</code>
            </span>
            <span className="card-held-when">
              {held[held.length - 1].why === 'start' ? L('kart hazır olanda gedəcək', 'goes once the card is ready') : L('sual bitəndə gedəcək', 'goes once the question is answered')}
            </span>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                cancel(data.session as string)
              }}
            >
              {L('Ləğv et', 'Cancel')}
            </button>
          </div>
        )}
        {longAnswer && !printing && held.length === 0 && phase !== 'exited' && phase !== 'gone' && (
          <button
            type="button"
            className="output-chip nodrag"
            onClick={(event) => {
              event.stopPropagation()
              setViewing(readAnswer())
            }}
            title={L('Son cavabı tam oxu, kopyala, saxla və ya cavab ver', 'Read the last answer in full, copy it, save it or reply')}
            data-testid="output-open"
          >
            {L('Çıxışı gör', 'See the output')}
          </button>
        )}
        {changesOpen && data.session && <ChangesPanel session={data.session} onClose={() => setChangesOpen(false)} members={board.members} />}
        {viewing !== null && <OutputViewer name={data.name} text={viewing} onReply={reply} onClose={() => setViewing(null)} />}
        {board.linking && <LinkCover hub={board.linking} card={id} tab={data.tab} />}
        {(phase === 'exited' || phase === 'gone') && (
          <div className="card-overlay nodrag">
            <span>
              {phase === 'gone'
                ? data.session
                  ? L('Sessiya artıq yoxdur (server yenidən başladılıb).', 'The session is gone (the server was restarted).')
                  : L('Proses dayandırıldı.', 'The process was stopped.')
                : L(`Proses bitdi${exitCode !== null ? ` (kod ${exitCode})` : ''}.`, `The process ended${exitCode !== null ? ` (code ${exitCode})` : ''}.`)}
            </span>
            {!agent.resume ? (
              <button type="button" className="button button-accent" onClick={() => board.restart(id)}>
                <RotateCcw size={13} /> {L('Yenidən başlat', 'Restart')}
              </button>
            ) : (
              <>
                <span className="card-overlay-actions">
                  <button
                    type="button"
                    className="button button-accent"
                    onClick={() => board.resume(id)}
                    title={L(`${agent.label} bu qovluqdakı ən son söhbətini açır`, `Opens ${agent.label}'s latest conversation in this folder`)}
                    data-testid="card-resume"
                  >
                    <History size={13} /> {L('Söhbəti davam et', 'Continue the conversation')}
                  </button>
                  <button type="button" className="button" onClick={() => board.restart(id)} data-testid="card-fresh">
                    <RotateCcw size={13} /> {L('Yeni söhbət', 'New conversation')}
                  </button>
                </span>
                {board.shape.terminals.filter((t) => t.data.agent === data.agent).length > 1 && (
                  <small className="card-overlay-note" data-testid="card-resume-note">
                    {L(
                      `Bu qovluqdakı ən son ${agent.label} söhbəti açılır: bir neçə ${agent.label} kartı eyni söhbətə qayıda bilər.`,
                      `The latest ${agent.label} conversation in this folder opens: several ${agent.label} cards can return to the same one.`,
                    )}
                  </small>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </>
  )
}

/**
 * In «Bağla» mode a card is one big button: a click wires it to the
 * orchestrator or unwires it, and never reaches the terminal underneath.
 */
export function LinkCover({ hub, card, tab }: { hub: string; card: string; tab: string }) {
  const board = useBoardApi()
  const wiring = board.shape.wired.get(hub)
  if (board.linkingTab !== tab) return null
  const wired = !!wiring?.direct.some((c) => c.id === card)
  const via = wiring?.groups.find((g) => g.members.some((m) => m.id === card))
  return (
    <button
      type="button"
      className={`link-cover nodrag nopan${wired ? ' is-wired' : ''}`}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation()
        board.toggleLink(hub, card)
      }}
      data-testid="link-cover"
    >
      <span className="link-chip">
        {wired ? <Check size={13} strokeWidth={2.6} /> : <CirclePlus size={13} />}
        {wired
          ? L('Bağlıdır · ayırmaq üçün klik et', 'Wired · click to unwire')
          : via
            ? L(`«${via.group.data.name}» ilə bağlı · ayrıca bağla`, `Wired through «${via.group.data.name}» · wire it on its own`)
            : L('Bağlamaq üçün klik et', 'Click to wire')}
      </span>
    </button>
  )
}

/**
 * The Main's mark when its CLI has no board tools (S-46): it was never
 * connected to Pitwall (`pitwall connect <agent> --apply`), or the server has
 * no task folder. Without it the Main cannot see tasks or the other cards.
 * A click copies the command that fixes it.
 */
function ToolsBadge({ agent, tools }: { agent: string; tools: SessionInfo['tools'] }) {
  const [copied, setCopied] = useState(false)
  if (tools !== 'no' && tools !== 'off') return null
  const connectable = (CONNECTABLE as readonly string[]).includes(agent)
  const command = tools === 'off' ? 'pitwall init' : connectable ? `pitwall connect ${agent} --apply` : `${location.origin}/mcp`
  const hint =
    tools === 'off'
      ? L(
          `Lövhə alətləri sönülüdür: serverdə tapşırıq qovluğu yoxdur. Layihədə «${command}» işlət, sonra «pitwall serve»-i yenidən başlat.`,
          `The board tools are off: the server has no task folder. Run «${command}» in the project, then restart «pitwall serve».`,
        )
      : connectable
        ? L(
            `Bu Main lövhə alətlərinə qoşulmayıb: tapşırıqları və başqa kartları görmür. Terminalda «${command}» işlət, sonra kartı yenidən başlat.`,
            `This Main is not connected to the board tools: it cannot see tasks or the other cards. Run «${command}» in a terminal, then restart the card.`,
          )
        : L(
            `Bu Main lövhə alətlərinə qoşulmayıb. Bu CLI-ın ayarlarına Pitwall-ın MCP serverini (${command}, «pitwall token ${agent}» ilə Bearer token) əlavə et, sonra kartı yenidən başlat.`,
            `This Main is not connected to the board tools. Add Pitwall's MCP server (${command}, Bearer token from «pitwall token ${agent}») to this CLI's settings, then restart the card.`,
          )
  const copy = () => {
    void navigator.clipboard
      ?.writeText(command)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1500)
      })
      .catch(() => {})
  }
  return (
    <button
      type="button"
      className={`tools-badge nodrag${copied ? ' copied' : ''}`}
      title={`${hint} ${L('Klik: köçür.', 'Click: copy it.')}`}
      aria-label={hint}
      data-testid="tools-badge"
      data-tools={tools}
      onClick={copy}
    >
      <Unplug size={11} strokeWidth={2.4} className="tools-badge-icon" aria-hidden />
      <span className="tools-badge-label">{copied ? L('KÖÇÜRÜLDÜ', 'COPIED') : L('ALƏTSİZ', 'NO TOOLS')}</span>
    </button>
  )
}
