import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react'
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  ViewportPortal,
  useInternalNode,
  useReactFlow,
  type Connection,
  type FinalConnectionState,
  type EdgeChangeset,
  type FitViewOptions,
  type NodeChangeset,
  type Viewport,
} from '@xyflow/react'
import { RefreshCw, X } from 'lucide-react'
import { agentIds, agentOf, knownAgent, type AgentId } from './agents'
import { ApiError, api, describe, setBoardProject, type DeskAsk, type MeInfo, type MemberInfo, type ProjectInfo, type ProjectListing, type SessionInfo } from './api'
import { dropUnsaved, keepUnsaved, takeUnsaved } from './unsaved'
import {
  CARD_H,
  CARD_W,
  GAP,
  ORCH_H,
  ORCH_W,
  absolute,
  blocks,
  emptyBoard,
  estimateGrid,
  fitGroups,
  freeSlot,
  fromCanvas,
  isGroup,
  isImage,
  isInk,
  isWeb,
  isCode,
  CODE_DEFAULT,
  type CodeNode,
  isRepo,
  REPO_DEFAULT,
  type RepoNode,
  WEB_DEFAULT,
  WEB_TABS_MAX,
  type WebNode,
  isNote,
  isOrchestrator,
  isWire,
  inkFrom,
  isTerminal,
  makeGroup,
  newId,
  nextName,
  overlapsAny,
  rectOf,
  pruneWires,
  reparent,
  settle,
  snap,
  webUrlProblem,
  toCanvas,
  withVisibility,
  type Board,
  type BoardNode,
  type ImageNode,
  type InkNode,
  type NoteNode,
  type NoteSize,
  NOTE_DEFAULTS,
  NOTE_SIZES,
  noteName,
  type Rect,
  type OrchestratorNode,
  type TabProject,
  type TabRepo,
  type TerminalNode,
  type Wire,
} from './board'
import { devUrlsOf, isLoopback, normalUrl, samePage, shortUrl } from './preview'

/** A wire between a terminal and the web card that previews it gone: the card previews no terminal (T-202). */
function unlinkWebs(nodes: BoardNode[], gone: readonly Wire[]): BoardNode[] {
  const wires = gone.filter(isWire)
  if (!wires.length) return nodes
  let changed = false
  const next = nodes.map((n) => {
    if (!isWeb(n) || !n.data.from) return n
    const from = n.data.from
    if (!wires.some((e) => (e.source === n.id && e.target === from) || (e.target === n.id && e.source === from))) return n
    changed = true
    const { from: _from, ...data } = n.data
    return { ...n, data }
  })
  return changed ? next : nodes
}
import { rebase } from './rebase'
import { colorOf } from './people'
import { helpsMe } from './components/MembersPanel'
import { ProjectPanel, repoName, under } from './components/ProjectPanel'
import { GithubPanel } from './components/GithubPanel'
import type { Computer, LaunchRepo } from './components/SpawnPanel'
import type { LaunchChoice as Launch } from './components/Launcher'
import { BoardApiContext, markBorn, markFresh, phaseLabel, sessionPhase, withLive, type BoardApi, type Phase, type Shape, type Wiring } from './boardApi'
import { assign, glide, liveOf, pulse, useLives } from './motion'
import { allHeld, CLEAR_MS, hold, holdMs, isAnswer, isHeld, START_MS, take, useHeld } from './held'
import { asksPerson } from './status'
import { addToThread, openThread, syncThreadLive } from './thread'
import { addToChat, legsBetween, onFace, openChats, pickFace, sendBubble, showBubble } from './chat'
import { noteMainCommand, noteMainReadTerminal, noteMainSpawn, noteMainTool, noteWorkerDone, syncMainBoard, useMainMood } from './mainMood'
import { ThreadWatcher } from './components/ThreadWatcher'
import { handle, parseCommand } from './commands'
import type { Guess } from './components/CommandBar'
import { CommandBar } from './components/CommandBar'
import { NodeMenu, RadialMenu, type NodeAction, type RingAction } from './components/ContextMenu'
import { AlignGuides, boxOf, guidesFor, setGuides } from './components/Guides'
import { EmptyState, RightToolbar, Toasts, ZoomControls, type Toast } from './components/Controls'
import { GroupFrame } from './components/GroupFrame'
import { OrchestratorCard } from './components/OrchestratorCard'
import { RAIL_SPACE, SpawnPanel, TOOL_KEYS, isDrawTool, isNoteKind, labelOf, type NoteKind, type Placeable } from './components/SpawnPanel'
import { InkCard } from './components/InkCard'
import { ImageCard } from './components/ImageCard'
import { requestRename } from './rename'
import { useTheme } from './theme'
import { Refused, useDesk } from './desk'
import { mainAgent, setMainAgent } from './mainAgent'
import { cardNamed, describeBoard, hubsOf, mainBrief, mayTalk, reposWiredTo, stateOf, TEAM_GAP, teamLayout, tidyTeams, type Layout } from './team'
import { CodeCard } from './components/CodeCard'
import { RepoCard, RepoCardContext, type RepoCardApi } from './components/RepoCard'
import { FilesPanel } from './components/FilesPanel'
import { describeSet } from './components/Composer'
import { WebCard, focusAddressOnMount } from './components/WebCard'
import { InkLayer, storedPen, type Pen } from './components/InkLayer'
import { NoteCard, editOnMount } from './components/NoteCard'
import { ArrowEdge } from './components/ArrowEdge'
import { TasksPanel, type TasksState } from './components/TasksPanel'
import { MissionMap } from './components/MissionMap'
import { DocsPanel } from './components/DocsPanel'
import { NotesPanel } from './components/NotesPanel'
import { CronPanel } from './components/CronPanel'
import { PromptPanel } from './components/PromptPanel'
import { LoopLayer } from './components/LoopPanel'
import { HomeScreen } from './components/HomeScreen'
import { LoginScreen } from './components/LoginScreen'
import { MembersPanel, runnerCommand } from './components/MembersPanel'
import { Layers } from './components/Layers'
import { TerminalCard } from './components/TerminalCard'
import { OrchMark, TopBar } from './components/TopBar'
import { WireEdge } from './components/WireEdge'
import { signature as taskSignature } from './tasks'
import { setBoardZoom } from './zoomFix'
import { connectLive, expire, MOVE_EVERY_MS, NO_GHOSTS, placeGhosts, settled, withMove, type Ghosts, type LiveLink } from './live'
import { useBoardGestures } from './boardGestures'
import { L, lang } from './i18n'
import { useNewVersion } from './fresh'
import { RunnerBehind } from './components/RunnerBehind'

/** Default names of new nodes, in the interface's language. */
const GROUP_NAME = L('Qrup', 'Group')
const ORCH_NAME = L('Orkestrator', 'Orchestrator')

const nodeTypes = { terminal: TerminalCard, orchestrator: OrchestratorCard, group: GroupFrame, note: NoteCard, ink: InkCard, image: ImageCard, web: WebCard, code: CodeCard, repo: RepoCard }
const edgeTypes = { wire: WireEdge, arrow: ArrowEdge }

const POLL_MS = 1500
/** The kanban must show a change within 2 s (T-014); closed, it only feeds the badge. */
const TASKS_OPEN_MS = 1500
const TASKS_CLOSED_MS = 8000
const SAVE_DELAY_MS = 400
/** Server mode: saves go sooner, since the others see them at once (T-208). */
const SAVE_DELAY_TEAM_MS = 150
/** Gap between typed text and Enter, so TUIs do not take the Enter as part of a paste. */
const ENTER_DELAY_MS = 120
/** Where a handoff summary is written, how often it is looked for, and for how long. */
/** The board's snapping step, in board units. */
const GRID = 8
const HANDOFF_DIR = '.pitwall/handoff'
const HANDOFF_POLL_MS = 2000
/** Server mode: how often a page asks whether someone else saved the board (T-157). */
const BOARD_POLL_MS = 2000
/** …and, while `/ws/board` brings every save, only this often, as a check (T-208). */
const BOARD_CHECK_MS = 15_000

/** A saved board's text without each workspace's camera: what other people see of it. */
/** Whether the owner of terminal `session` let `name` type into it: a card of theirs lists them in `grants` (D-020). */
function grantedTo(nodes: readonly BoardNode[], session: string | null, owner: string, name: string): boolean {
  if (!session) return false
  return nodes.some((n) => isTerminal(n) && n.data.session === session && (n.data.owner ?? owner) === owner && !!n.data.grants?.includes(name))
}

/** Where the computer new cards open on is kept (D-020). */
const COMPUTER_KEY = 'pitwall.computer'

/** Two tries at putting this page's changes onto a board saved elsewhere (T-162); then the page asks. */
const MAX_REBASES = 2
/** The most cards the launcher opens at once (T-164). */
const MAX_LAUNCH = 8

/**
 * A board the server gave, in this page's own place: its workspace, each
 * workspace's camera, and its project name when the board has none (T-083).
 */
function inPlace(loaded: Board, raw: unknown, mine: Board): Board {
  const named = typeof raw === 'object' && raw !== null && typeof (raw as { orch?: { project?: unknown } }).orch?.project === 'string'
  if (!named) loaded.meta.project = mine.meta.project
  const cameras = new Map(mine.meta.tabs.map((tab) => [tab.id, tab.viewport]))
  loaded.meta.tabs = loaded.meta.tabs.map((tab) => (cameras.get(tab.id) ? { ...tab, viewport: cameras.get(tab.id) } : tab))
  if (loaded.meta.tabs.some((tab) => tab.id === mine.meta.active)) loaded.meta.active = mine.meta.active
  return loaded
}

function withoutCameras(text: string): string {
  try {
    const board = JSON.parse(text) as { orch?: { tabs?: Array<Record<string, unknown>> } }
    for (const tab of board.orch?.tabs ?? []) delete tab.viewport
    return JSON.stringify(board)
  } catch {
    return text
  }
}
const HANDOFF_WAIT_MS = 10 * 60_000

/**
 * A project file's size, or -1 while it is not there. Looked up through the
 * folder listings, so a missing file is no failed request in the console.
 */
async function fileSize(path: string): Promise<number> {
  const parts = path.split('/')
  let dir = ''
  for (let i = 0; i < parts.length; i++) {
    const listing = await api.fsList(dir).catch(() => null)
    const entry = listing?.entries.find((e) => e.name === parts[i])
    if (!entry) return -1
    if (i === parts.length - 1) return entry.dir ? -1 : (entry.size ?? 0)
    if (!entry.dir) return -1
    dir = dir ? `${dir}/${parts[i]}` : parts[i]
  }
  return -1
}
/** A second press within this confirms Delete on live terminals and «Lövhəni təmizlə». */
const ARMED_MS = 4000
/** Moves and resizes closer than this to the change before are one undo step (a drag). */
const UNDO_BURST_MS = 600
const UNDO_MAX = 100

/**
 * What undo counts as a change: nodes, wires and tab names, not viewports.
 * `shape` leaves out where nodes are and how big: a change of only those
 * (a drag, a resize) joins the step before it if it comes soon after.
 */
function undoSignature(board: Board): { all: string; shape: string } {
  const canvas = toCanvas(board) as { nodes?: Record<string, unknown>[]; edges?: unknown; orch?: { tabs?: { id: string; name: string }[] } }
  const tabs = (canvas.orch?.tabs ?? []).map((t) => [t.id, t.name])
  const nodes = canvas.nodes ?? []
  const placeless = nodes.map(({ x: _x, y: _y, width: _w, height: _h, ...rest }) => rest)
  return { all: JSON.stringify([nodes, canvas.edges, tabs]), shape: JSON.stringify([placeless, canvas.edges, tabs]) }
}

/**
 * Room the right side takes: the toolbar, or an open side panel (tasks,
 * mission map, layers, files) and the toolbar, as they are on screen now.
 */
function rightSpace(): number {
  const panel = document.querySelector('.tasks-panel, .mission, .layers, .files')?.getBoundingClientRect()
  return panel ? Math.max(68, Math.round(window.innerWidth - panel.left + 12)) : 68
}

/** Fit the cards between the floating panels, not under them. */
function fitOptions(): FitViewOptions<BoardNode> {
  return {
    padding: { top: '20px', bottom: '150px', right: `${rightSpace()}px`, left: `${RAIL_SPACE + 8}px` } as const,
    maxZoom: 1,
    duration: glide(220),
  }
}

type Side = 'tasks' | 'mission' | 'layers' | 'files' | 'docs' | 'notes' | 'prompt' | 'cron' | 'github' | null

/** The arrow being drawn: from the start node's centre to the pointer. */
function ArrowDraft({ from, to }: { from: string; to: { x: number; y: number } }) {
  const node = useInternalNode<BoardNode>(from)
  if (!node) return null
  const { x, y } = node.internals.positionAbsolute
  const cx = x + (node.measured.width ?? 0) / 2
  const cy = y + (node.measured.height ?? 0) / 2
  const left = Math.min(cx, to.x)
  const top = Math.min(cy, to.y)
  return (
    <ViewportPortal>
      <svg
        className="arrow-draft"
        style={{ transform: `translate(${left}px, ${top}px)`, width: Math.abs(to.x - cx) + 2, height: Math.abs(to.y - cy) + 2 }}
        data-testid="arrow-draft"
      >
        <line x1={cx - left} y1={cy - top} x2={to.x - left} y2={to.y - top} />
        <circle cx={cx - left} cy={cy - top} r="4" />
      </svg>
    </ViewportPortal>
  )
}

/** A question an agent asked the person (ask_human), waiting under the bell. */
export type Question = { id: string; card: string; name: string; text: string; options: string[]; at: number }

function storedQuestions(): Question[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem('orch.questions') ?? '[]')
    return Array.isArray(value) ? value.filter((q): q is Question => typeof q?.id === 'string' && typeof q?.text === 'string') : []
  } catch {
    return []
  }
}

function stored(key: string, fallback: boolean): boolean {
  const value = window.localStorage.getItem(key)
  return value === null ? fallback : value === '1'
}

const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))

/** How long a first «kill ad» waits for the Enter that confirms it. */
const KILL_CONFIRM_MS = 6000

/** Class of a card, wire or toast on its way out, and how long it takes to fade. */
const LEAVING = 'is-leaving'
/** Put on the system clipboard by Ctrl+C on the board (T-069). */
const CLIP_MARK = 'orch:nodes'
const LEAVE_MS = 180

export function App() {
  return (
    <ReactFlowProvider>
      <BoardScreen />
    </ReactFlowProvider>
  )
}

/** How far the board zooms out and in. */
const BOARD_ZOOM = { min: 0.15, max: 2 } as const
/** The board's zoom as it changes, for the terminals' mouse and the wire dots. */
const showZoom = (viewport: { zoom: number }) => setBoardZoom(viewport.zoom)

function BoardScreen() {
  const flow = useReactFlow<BoardNode, Wire>()
  const [agentsOpen, setAgentsOpen] = useState(() => stored('orch.agentsOpen', false))
  // «Yolo»: agents start with their flag for running without asking. Off unless the person turns it on.
  const [yolo, setYolo] = useState(() => stored('orch.yolo', false))
  const yoloRef = useRef(yolo)
  // Server mode: which computer new cards open on (D-020): one of the person's runners or a helper lent to them; '' = the latest of their own.
  const [computer, setComputerState] = useState(() => localStorage.getItem(COMPUTER_KEY) ?? '')
  const computerRef = useRef(computer)
  const computersRef = useRef<Computer[]>([])
  const setComputer = useCallback((id: string) => {
    computerRef.current = id
    setComputerState(id)
    if (id) localStorage.setItem(COMPUTER_KEY, id)
    else localStorage.removeItem(COMPUTER_KEY)
  }, [])
  yoloRef.current = yolo
  const fit = useMemo(() => fitOptions(), [])
  // Both are read by xyflow on every change: a fresh object, or `fitView` turning
  // false once the view is saved, would overwrite or cancel a fit still queued
  // (a «Böyüt» followed by a re-render fitted everything instead).
  const initialFit = useMemo(() => ({ padding: fit.padding, maxZoom: fit.maxZoom }), [fit])
  const fitOnMount = useRef<boolean | null>(null)

  // ── board state ──────────────────────────────────────────────
  const [board, setBoard] = useState<Board>(emptyBoard)
  const boardRef = useRef(board)
  /** Every change goes through here; wires whose ends are gone are dropped. */
  const update = useCallback((change: (b: Board) => Board) => {
    const changed = change(boardRef.current)
    if (changed === boardRef.current) return
    if (changed.nodes !== boardRef.current.nodes) {
      const before = new Set(boardRef.current.nodes.map((n) => n.id))
      for (const node of changed.nodes) if (!before.has(node.id)) markBorn(node.id)
    }
    const edges = pruneWires(changed.edges, changed.nodes)
    const next = edges === changed.edges ? changed : { ...changed, edges }
    boardRef.current = next
    setBoard(next)
  }, [])
  const [phase, setPhase] = useState<'loading' | 'auth' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState('')
  const [me, setMe] = useState<MeInfo>({ mode: 'local', name: 'local', display: '', role: 'root' })
  const meRef = useRef(me)
  meRef.current = me
  const [membersList, setMembersList] = useState<MemberInfo[]>([])
  const [membersOpen, setMembersOpen] = useState(false)
  const [runnerPrompt, setRunnerPrompt] = useState<string | null>(null)
  const [runnerCopied, setRunnerCopied] = useState<'linux' | 'windows' | null>(null)

  // ── toasts ───────────────────────────────────────────────────
  const [toasts, setToasts] = useState<Toast[]>([])
  const toastSeq = useRef(0)
  const killArmed = useRef<{ id: string; until: number } | null>(null)
  const toast = useCallback((text: string, kind: Toast['kind'] = 'error', ms?: number) => {
    const id = ++toastSeq.current
    setToasts((list) => [...list.slice(-3), { id, text, kind }])
    const shown = ms ?? (kind === 'error' ? 6000 : 2800)
    window.setTimeout(() => setToasts((list) => list.map((t) => (t.id === id ? { ...t, leaving: true } : t))), shown)
    window.setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), shown + LEAVE_MS)
  }, [])

  // ── sessions on the server ───────────────────────────────────
  const [sessions, setSessions] = useState<ReadonlyMap<string, SessionInfo>>(new Map())
  const sessionsRef = useRef(sessions)
  /** Server mode: whether a node is another person's, so this page may not change it (D-019, T-161). Set each render. */
  const theirsRef = useRef<(node: BoardNode) => boolean>(() => false)
  /** Not to be moved, resized, closed or deleted here: locked in Layers, or another person's. */
  const held = (node: BoardNode) => !!node.data.locked || theirsRef.current(node)
  sessionsRef.current = sessions
  const [sessionsKnown, setSessionsKnown] = useState(false)
  const [serverOk, setServerOk] = useState(true)
  const signature = useRef('')
  const poll = useRef<() => void>(() => {})

  useEffect(() => {
    let stopped = false
    let timer = 0
    const tick = async () => {
      try {
        const list = await api.sessions()
        if (stopped) return
        setServerOk(true)
        const sig = list.map((s) => `${s.id}:${s.status}:${s.exit_code}:${s.tools ?? ''}`).join('|')
        if (sig !== signature.current) {
          signature.current = sig
          setSessions(new Map(list.map((s) => [s.id, s])))
        }
        setSessionsKnown(true)
      } catch {
        if (!stopped) setServerOk(false)
      }
      if (stopped) return
      window.clearTimeout(timer)
      timer = window.setTimeout(tick, POLL_MS)
    }
    poll.current = () => void tick()
    void tick()
    const wake = () => document.visibilityState === 'visible' && void tick()
    document.addEventListener('visibilitychange', wake)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [])

  // When this page started each session: a command for one still starting waits for it (P-43).
  const bornRef = useRef(new Map<string, number>())
  const remember = useCallback((info: SessionInfo) => {
    bornRef.current.set(info.id, Date.now())
    setSessions((map) => new Map(map).set(info.id, info))
  }, [])

  const isLive = useCallback(
    (session: string | null): session is string =>
      !!session && sessionsRef.current.has(session) && sessionsRef.current.get(session)?.status !== 'exited',
    [],
  )

  // ── load and save the board ──────────────────────────────────
  const lastSaved = useRef('')
  const pending = useRef<string | null>(null)
  // The board on its way to the server: a reload can cut that save (T-080).
  const inFlight = useRef<string | null>(null)
  const projectRef = useRef('')
  // The version of the board this page last read or saved (T-083): saves go over it only.
  const versionRef = useRef<string | null>(null)
  // Another tab saved since: nothing is sent until the person picks (T-083).
  const [conflict, setConflict] = useState(false)
  const conflictRef = useRef(false)
  const channelRef = useRef<BroadcastChannel | null>(null)
  // Server mode: the board live (T-208). Cards someone else drags show at their ghosts.
  const liveRef = useRef<LiveLink | null>(null)
  const [ghosts, setGhosts] = useState<Ghosts>(NO_GHOSTS)
  /** `adopt`, for the save that runs into another person's save (it is made further down). */
  const adoptRef = useRef<(() => Promise<void>) | null>(null)
  const rebaseRef = useRef<(() => Promise<void>) | null>(null)
  /** Saves refused (412) and put onto the server's board since the last one that went through (T-162). */
  const rebases = useRef(0)
  const saving = useRef<Promise<void>>(Promise.resolve())
  const lastSaveError = useRef(0)
  const [repos, setRepos] = useState<ProjectListing | null>(null)
  const [home, setHome] = useState(false)

  const load = useCallback(async () => {
    setPhase('loading')
    try {
      const meInfo = await api.me().catch((err) => {
        if (err instanceof ApiError && err.status === 401) throw err
        return { mode: 'local' as const, name: 'local', display: '', role: 'root' as const }
      })
      setMe(meInfo)
      if (meInfo.mode === 'server') {
        void api.members().then(setMembersList, () => {})
      } else {
        setMembersList([])
      }
      // The open repo first: the board belongs to it, and its saves say so.
      const listing = await api.projects().catch(() => null)
      setRepos(listing)
      setBoardProject(listing?.current?.path ?? null)
      projectRef.current = listing?.current?.path ?? ''
      if (meInfo.mode === 'server' && listing && listing.current === null) setHome(true)
      const { board: served, version } = await api.board()
      versionRef.current = version
      // A change this tab made right before a reload, which the server may not have yet (T-080),
      // unless another tab saved since (T-083).
      let raw: unknown = served
      const kept = takeUnsaved(projectRef.current, version)
      if (kept !== null) {
        try {
          const keptBoard: unknown = JSON.parse(kept)
          if (JSON.stringify(toCanvas(fromCanvas(keptBoard))) !== JSON.stringify(toCanvas(fromCanvas(served)))) raw = keptBoard
        } catch {
          // Not a board: the server's stands.
        }
      }
      const restored = raw !== served
      const loaded = fromCanvas(raw)
      // A repo's first board is named after its folder.
      const named = typeof raw === 'object' && raw !== null && typeof (raw as { orch?: { project?: unknown } }).orch?.project === 'string'
      if (!named && listing?.current && !listing.current.home) loaded.meta.project = listing.current.name
      boardRef.current = loaded
      setBoard(loaded)
      // A restored board is not on the server yet: an empty «saved» makes the save effect send it.
      lastSaved.current = restored ? '' : JSON.stringify(toCanvas(loaded))
      if (restored) toast(L('Son dəyişiklik bərpa olundu: yeniləmədən əvvəl saxlanmamışdı', 'Your last change was restored: it had not been saved before the reload'), 'info')
      setPhase('ready')
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setPhase('auth')
        return
      }
      setLoadError(describe(error))
      setPhase('error')
    }
  }, [toast])
  useEffect(() => void load(), [load])

  useEffect(() => {
    if (phase !== 'ready' || me.mode !== 'server') return
    const timer = window.setInterval(() => {
      void api.members().then(setMembersList, () => {})
    }, 5000)
    return () => window.clearInterval(timer)
  }, [phase, me.mode])

  const logout = useCallback(async () => {
    await api.logout().catch(() => undefined)
    setMembersOpen(false)
    setPhase('auth')
  }, [])

  const saveNow = useCallback(
    async (keepalive = false) => {
      // Leaving the page: a save still on its way may be cut, so it is sent again with the page's last breath.
      const text = pending.current ?? (keepalive ? inFlight.current : null)
      if (!text || conflictRef.current) return
      pending.current = null
      // Leaving while this page's own save is on its way: the server's version is about to be that one's, so this goes without one.
      const racing = keepalive && inFlight.current !== null
      inFlight.current = text
      const base = racing ? null : versionRef.current
      // Until the server confirms it, the next load of this tab can take it back (T-080).
      if (keepalive) keepUnsaved(projectRef.current, text, base)
      try {
        const version = await api.saveBoard(JSON.parse(text), keepalive, base)
        versionRef.current = version
        lastSaved.current = text
        rebases.current = 0
        if (inFlight.current === text) inFlight.current = null
        dropUnsaved(text)
        // The other tabs of this browser take the new board (T-083).
        channelRef.current?.postMessage({ project: projectRef.current, version })
      } catch (error) {
        if (inFlight.current === text) inFlight.current = null
        if (error instanceof ApiError && error.status === 412) {
          // Another tab saved since this page read the board: ask, never write over it (T-083).
          if (pending.current === null) pending.current = text
          conflictRef.current = true
          // Only this page's camera moved: nothing to ask, take the server's board, which keeps this page's cameras (T-157).
          if (withoutCameras(pending.current) === withoutCameras(lastSaved.current) && adoptRef.current) {
            void adoptRef.current().catch(() => setConflict(true))
            return
          }
          // Someone else saved meanwhile: this page's own changes go onto their board and are sent again (T-162). Twice; then it asks.
          if (rebases.current < MAX_REBASES && lastSaved.current && rebaseRef.current) {
            rebases.current += 1
            void rebaseRef.current().catch(() => setConflict(true))
            return
          }
          setConflict(true)
          return
        }
        if (error instanceof ApiError && error.status === 409) {
          // Another repo was opened (another tab): this page's board is not the open one any more.
          toast(L('Başqa layihə açılıb: səhifə yenilənir', 'Another project is open: the page reloads'))
          window.setTimeout(() => window.location.reload(), 800)
          return
        }
        if (pending.current === null) pending.current = text
        if (Date.now() - lastSaveError.current > 10_000) {
          lastSaveError.current = Date.now()
          toast(L(`Lövhə saxlanmadı: ${describe(error)}`, `The board was not saved: ${describe(error)}`))
        }
      }
    },
    [toast],
  )
  // One save at a time: a second one sent before the first is answered would go over a version the server has left (T-083).
  const flush = useCallback(
    (keepalive = false): Promise<void> => {
      if (keepalive) return saveNow(true)
      const next = saving.current.then(() => saveNow(false))
      saving.current = next.catch(() => undefined)
      return next
    },
    [saveNow],
  )

  /**
   * Takes the board as the server has it (another tab or person saved it),
   * keeping this page's own place: its workspace and each workspace's camera
   * (T-083). `got`: the board already fetched.
   */
  const adopt = useCallback(async (got?: { board: unknown; version: string | null }) => {
    const { board: raw, version } = got ?? (await api.board())
    // A change made meanwhile is this page's: it goes to the server instead (and asks if it must).
    if (pending.current !== null && !conflictRef.current) return
    const loaded = inPlace(fromCanvas(raw), raw, boardRef.current)
    boardRef.current = loaded
    setBoard(loaded)
    // What this page shows now counts as saved, so it does not send it back (two tabs would echo forever).
    lastSaved.current = JSON.stringify(toCanvas(loaded))
    pending.current = null
    versionRef.current = version
    conflictRef.current = false
    rebases.current = 0
    setConflict(false)
  }, [])
  useEffect(() => {
    adoptRef.current = () => adopt()
  }, [adopt])

  /** After a 412: the server's board with this page's own changes on it, shown and sent again (T-162). */
  const rebaseOnServer = useCallback(async () => {
    const { board: raw, version } = await api.board()
    const mineText = pending.current
    const baseText = lastSaved.current
    if (!mineText || !baseText) throw new Error('nothing to put on the server board')
    const mine = boardRef.current
    const merged = inPlace(fromCanvas(rebase(JSON.parse(baseText), JSON.parse(mineText), raw)), raw, mine)
    boardRef.current = merged
    setBoard(merged)
    // The server's board as this page would show it: the base of what is sent next.
    lastSaved.current = JSON.stringify(toCanvas(inPlace(fromCanvas(raw), raw, mine)))
    pending.current = JSON.stringify(toCanvas(merged))
    versionRef.current = version
    conflictRef.current = false
    setConflict(false)
    void flush()
  }, [flush])
  useEffect(() => {
    rebaseRef.current = rebaseOnServer
  }, [rebaseOnServer])

  /** «Mənimkini saxla»: this page's board over the other tab's (T-083). */
  const keepMine = useCallback(async () => {
    const text = pending.current ?? JSON.stringify(toCanvas(boardRef.current))
    try {
      const version = await api.saveBoard(JSON.parse(text), false, null)
      versionRef.current = version
      lastSaved.current = text
      pending.current = null
      conflictRef.current = false
      rebases.current = 0
      setConflict(false)
      channelRef.current?.postMessage({ project: projectRef.current, version })
    } catch (error) {
      toast(L(`Lövhə saxlanmadı: ${describe(error)}`, `The board was not saved: ${describe(error)}`))
    }
  }, [toast])

  // Tabs of this browser on the same board hear each other's saves; one with nothing unsent takes the new board.
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel('pitwall.board')
    channelRef.current = channel
    channel.onmessage = (event: MessageEvent<{ project?: string; version?: string | null }>) => {
      const { project, version } = event.data ?? {}
      if (project !== projectRef.current || !version || version === versionRef.current) return
      if (pending.current !== null || inFlight.current !== null || conflictRef.current) return
      void adopt().catch(() => undefined)
    }
    return () => {
      channel.close()
      channelRef.current = null
    }
  }, [adopt])

  // Server mode: what other people save reaches this page at once (T-208): `/ws/board`
  // brings this person's view after every save, and the places of cards someone
  // else is dragging. Asking with the version (T-157; 304 while nothing this page
  // sees changed) is the fallback: every 2 s while the socket is down, else every 15 s.
  useEffect(() => {
    if (phase !== 'ready' || me.mode !== 'server') return
    let asking = false
    /** A save came while this page had changes of its own: it asks once it is quiet. */
    let owed = false
    let lastLook = 0
    const quiet = () => pending.current === null && inFlight.current === null && !conflictRef.current
    const look = async () => {
      const version = versionRef.current
      if (asking || !version || document.visibilityState !== 'visible' || !quiet()) return
      asking = true
      lastLook = Date.now()
      try {
        const news = await api.boardSince(version)
        // A change made or sent meanwhile is this page's: it goes to the server first.
        if (news && quiet() && versionRef.current === version) {
          await adopt(news)
          setGhosts((now) => settled(now, boardRef.current.nodes))
        }
        if (versionRef.current === version || news) owed = false
      } catch {
        // The sessions poll already shows when the server is away.
      } finally {
        asking = false
      }
    }
    const link = connectLive((message) => {
      switch (message.t) {
        case 'board':
          // This page's own save comes back with the version it already has.
          if (message.version === versionRef.current) return
          if (!quiet()) {
            owed = true
            return
          }
          // Given the board, `adopt` takes it at once: `boardRef` is the new board below.
          void adopt({ board: message.board, version: message.version })
          setGhosts((now) => settled(now, boardRef.current.nodes))
          lastLook = Date.now()
          owed = false
          return
        case 'hello':
          // Saves made before the socket opened.
          if (message.version !== versionRef.current) owed = true
          void look()
          return
        case 'behind':
          owed = true
          void look()
          return
        case 'move': {
          if (message.tab !== boardRef.current.meta.active) return
          const mine = new Set(dragFrom.current?.starts.keys() ?? [])
          setGhosts((now) => withMove(now, message.nodes, Date.now(), mine))
        }
      }
    })
    liveRef.current = link
    const timer = window.setInterval(() => {
      const now = Date.now()
      if (owed || now - lastLook >= (link.open() ? BOARD_CHECK_MS : BOARD_POLL_MS)) void look()
      setGhosts((ghosts) => expire(ghosts, now))
    }, 500)
    const wake = () => void look()
    document.addEventListener('visibilitychange', wake)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', wake)
      link.close()
      liveRef.current = null
      setGhosts(NO_GHOSTS)
    }
  }, [phase, me.mode, adopt])

  // Repos (T-066): opening another one saves this board first, then the page
  // reloads on that repo's board, so nothing of this one (undo included) leaks in.
  const openRepo = useCallback(
    async (path: string) => {
      await flush()
      await api.openProject(path)
      window.location.reload()
    },
    [flush],
  )
  const closeRepo = useCallback(
    async (project: ProjectInfo) => {
      const { ended } = await api.closeProject(project.path)
      if (ended > 0) toast(L(`${project.name} bağlandı: ${ended} terminal bitdi`, `${project.name} closed: ${ended} ${ended === 1 ? 'terminal' : 'terminals'} ended`))
      if (project.path === repos?.current?.path) {
        window.location.reload()
        return
      }
      setRepos(await api.projects())
    },
    [repos, toast],
  )
  const showHome = useCallback(() => {
    setHome(true)
    api.projects().then(setRepos, () => {})
  }, [])

  const canvasText = useMemo(() => (phase === 'ready' ? JSON.stringify(toCanvas(board)) : null), [board, phase])
  useEffect(() => {
    if (!canvasText) return
    if (canvasText === lastSaved.current) {
      // Back to what is saved: a change undone before it was sent must not be sent later (on `pagehide`).
      pending.current = null
      return
    }
    pending.current = canvasText
    const timer = window.setTimeout(() => void flush(), me.mode === 'server' ? SAVE_DELAY_TEAM_MS : SAVE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [canvasText, flush, me.mode])
  useEffect(() => {
    const hide = () => void flush(true)
    window.addEventListener('pagehide', hide)
    return () => window.removeEventListener('pagehide', hide)
  }, [flush])

  useEffect(() => {
    document.title = `${board.meta.project} · Pitwall`
  }, [board.meta.project])

  // ── viewport ─────────────────────────────────────────────────
  const fitAll = useCallback(() => {
    // Measured at the moment, so an open side panel is not fitted under.
    window.requestAnimationFrame(() => void flow.fitView({ ...fit, padding: fitOptions().padding }))
  }, [flow, fit])

  const keepViewport = useCallback(
    (viewport: Viewport) =>
      update((b) => ({
        ...b,
        meta: { ...b.meta, tabs: b.meta.tabs.map((t) => (t.id === b.meta.active ? { ...t, viewport } : t)) },
      })),
    [update],
  )

  /**
   * Brings `primary` into view if it is off screen, with `also` beside it when
   * they all fit at a readable zoom (an orchestrator and the cards it just
   * spawned); otherwise `primary` alone. Waits until React Flow has measured
   * the cards, so a slow agent's card is placed and sized before the camera moves.
   */
  const reveal = useCallback(
    (primary: string, also: readonly string[] = []) => {
      const started = performance.now()
      const attempt = () => {
        const nodes = boardRef.current.nodes
        const ids = [primary, ...also.filter((id) => id !== primary)]
        const pane = document.querySelector('.react-flow')?.getBoundingClientRect()
        if (!pane || !nodes.some((n) => n.id === primary)) return
        if (ids.some((id) => !flow.getInternalNode(id)?.measured.width) && performance.now() - started < 2000) {
          window.requestAnimationFrame(attempt)
          return
        }
        const rects = ids.flatMap((id) => {
          const node = nodes.find((n) => n.id === id)
          return node ? [rectOf(node, nodes)] : []
        })
        // The free area is narrowed by the rail (left), toolbar (right) and command bar (bottom).
        const free = { left: RAIL_SPACE, top: 12, right: rightSpace() - 12, bottom: 124 }
        const topLeft = flow.screenToFlowPosition({ x: pane.left + free.left, y: pane.top + free.top })
        const bottomRight = flow.screenToFlowPosition({ x: pane.right - free.right, y: pane.bottom - free.bottom })
        const inside = (r: Rect) => r.x >= topLeft.x && r.y >= topLeft.y && r.x + r.w <= bottomRight.x && r.y + r.h <= bottomRight.y
        if (rects.every(inside)) return
        // Below 60% the cards' text is too small to read: then go to `primary` alone.
        const box = (list: Rect[]) => {
          const x = Math.min(...list.map((r) => r.x))
          const y = Math.min(...list.map((r) => r.y))
          return { x, y, w: Math.max(...list.map((r) => r.x + r.w)) - x, h: Math.max(...list.map((r) => r.y + r.h)) - y }
        }
        const room = { w: pane.width - free.left - free.right - 48, h: pane.height - free.top - free.bottom - 48 }
        const all = box(rects)
        const fits = Math.min(room.w / all.w, room.h / all.h)
        const current = flow.getZoom()
        const [target, zoom] =
          rects.length > 1 && fits >= 0.6
            ? [all, Math.min(1, Math.max(Math.min(current, fits), 0.6))]
            : [rects[0], Math.min(1, Math.max(current, 0.6))]
        const dx = (free.left - free.right) / 2
        const dy = (free.top - free.bottom) / 2
        void flow.setCenter(target.x + target.w / 2 - dx / zoom, target.y + target.h / 2 - dy / zoom, { zoom, duration: glide(320) })
      }
      window.requestAnimationFrame(attempt)
    },
    [flow],
  )

  const focus = useCallback(
    (nodeId: string) => {
      const node = boardRef.current.nodes.find((n) => n.id === nodeId)
      if (!node) return
      const at = absolute(node, boardRef.current.nodes)
      void flow.setCenter(at.x + (node.width ?? CARD_W) / 2, at.y + (node.height ?? CARD_H) / 2, {
        zoom: flow.getZoom(),
        duration: glide(250),
      })
      update((b) => ({
        ...b,
        nodes: b.nodes.map((n) => (!!n.selected === (n.id === nodeId) ? n : { ...n, selected: n.id === nodeId })),
      }))
    },
    [flow, update],
  )

  // ── who belongs where ────────────────────────────────────────
  const shapeKey =
    board.nodes
      .map(
        (n) =>
          `${n.id}|${n.type}|${n.data.tab}|${n.parentId ?? ''}|${n.data.name}|${isTerminal(n) ? n.data.session : ''}|` +
          `${n.data.off ? 'off' : ''}|${n.data.locked ? 'lock' : ''}|${isGroup(n) ? `${n.data.tint ?? ''}|${n.data.role ?? ''}` : ''}`,
      )
      .join(';') +
    '#' +
    board.edges.map((e) => `${e.type}:${e.source}>${e.target}`).join(';')
  const shape = useMemo<Shape>(() => {
    const { nodes, edges } = boardRef.current
    const terminals = nodes.filter(isTerminal)
    const members = new Map<string, TerminalNode[]>()
    for (const card of terminals) {
      if (card.parentId) members.set(card.parentId, [...(members.get(card.parentId) ?? []), card])
    }
    const wired = new Map<string, Wiring>()
    for (const edge of edges.filter(isWire)) {
      const target = nodes.find((n) => n.id === edge.target)
      if (!target) continue
      const wiring = wired.get(edge.source) ?? { direct: [], groups: [] }
      if (isTerminal(target)) wiring.direct.push(target)
      else if (isGroup(target)) wiring.groups.push({ group: target, members: members.get(target.id) ?? [] })
      wired.set(edge.source, wiring)
    }
    return {
      members,
      wired,
      handles: [...new Set(terminals.map((card) => handle(card.data.name)))],
      terminals,
      groups: nodes.filter(isGroup),
      orchestrators: nodes.filter(isOrchestrator),
      notes: nodes.filter(isNote),
      inks: nodes.filter(isInk),
      images: nodes.filter(isImage),
      webs: nodes.filter(isWeb),
      codes: nodes.filter(isCode),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key says when the shape changes
  }, [shapeKey])

  /** What the bar offers to try: one step further than where this workspace is. */
  const hint = useMemo(() => {
    const tab = board.meta.active
    const cards = shape.terminals.filter((card) => card.data.tab === tab)
    if (cards.length === 0) return 'spawn 2 claude'
    const wired = board.nodes
      .filter(isOrchestrator)
      .filter((o) => o.data.tab === tab)
      .flatMap((o) => {
        const wiring = shape.wired.get(o.id)
        return wiring ? [...wiring.direct, ...wiring.groups.flatMap((g) => g.members)] : []
      })
    const task = (list: TerminalNode[]) =>
      list.some((card) => card.data.agent !== 'shell') ? L('növbəti tapşırığını götür', 'take your next task') : 'git status'
    if (wired.length) return task(wired)
    const agent = cards.find((card) => card.data.agent !== 'shell') ?? cards[0]
    return `@${handle(agent.data.name)} ${task([agent])}`
  }, [board.nodes, board.meta.active, shape])

  const wiredTo = useCallback((orchestratorId: string): TerminalNode[] => {
    const { nodes, edges } = boardRef.current
    const found = new Map<string, TerminalNode>()
    for (const edge of edges.filter((e) => e.source === orchestratorId)) {
      const target = nodes.find((n) => n.id === edge.target)
      if (target && isTerminal(target)) found.set(target.id, target)
      if (target && isGroup(target)) {
        for (const card of nodes.filter(isTerminal)) if (card.parentId === target.id) found.set(card.id, card)
      }
    }
    return [...found.values()]
  }, [])

  // ── cards ────────────────────────────────────────────────────
  // A dragged card stays under the point it was pressed at (S-40). xyflow
  // starts a drag once the pointer has gone `nodeDragThreshold` pixels and
  // measures from there, so the card trailed the pointer by that much, more
  // after a quick flick. Here the drag is measured from the press itself.
  const pressAt = useRef<{ x: number; y: number } | null>(null)
  const pointerAt = useRef({ x: 0, y: 0 })
  const dragFrom = useRef<{
    press: { x: number; y: number }
    lead: { x: number; y: number }
    starts: Map<string, { x: number; y: number }>
  } | null>(null)
  // Server mode (T-208): where the dragged cards are goes out about 25 times a
  // second, so the others see them move before they are let go.
  const dragIds = useRef<string[]>([])
  const moveTimer = useRef<number | null>(null)
  const moveSentAt = useRef(0)
  const sendMoves = useCallback(() => {
    moveTimer.current = null
    const link = liveRef.current
    if (!link || dragIds.current.length === 0) return
    const b = boardRef.current
    const ids = new Set(dragIds.current)
    const places = b.nodes.filter((n) => ids.has(n.id)).map((n) => ({ id: n.id, x: n.position.x, y: n.position.y }))
    if (link.move(b.meta.active, places)) moveSentAt.current = Date.now()
  }, [])
  const queueMoves = useCallback(
    (ids: string[]) => {
      if (!liveRef.current?.open()) return
      dragIds.current = ids
      if (moveTimer.current !== null) return
      moveTimer.current = window.setTimeout(sendMoves, Math.max(0, MOVE_EVERY_MS - (Date.now() - moveSentAt.current)))
    },
    [sendMoves],
  )
  /**
   * The dragged cards where the pointer has taken them from the press: each
   * one's start plus the pointer's way, the lead card snapped to the grid and
   * the others kept at their distance from it. `only`: just these cards.
   */
  const placeDragged = useCallback(
    (nodes: BoardNode[], only?: Set<string>): BoardNode[] => {
      const from = dragFrom.current
      if (!from) return nodes
      const now = flow.screenToFlowPosition(pointerAt.current, { snapToGrid: false })
      const step = (v: number) => Math.round(v / GRID) * GRID
      const shift = {
        x: step(from.lead.x + now.x - from.press.x) - from.lead.x,
        y: step(from.lead.y + now.y - from.press.y) - from.lead.y,
      }
      let changed = false
      const next = nodes.map((n) => {
        const start = !only || only.has(n.id) ? from.starts.get(n.id) : undefined
        if (!start) return n
        const position = { x: start.x + shift.x, y: start.y + shift.y }
        if (n.position.x === position.x && n.position.y === position.y) return n
        changed = true
        return { ...n, position } as BoardNode
      })
      return changed ? next : nodes
    },
    [flow],
  )
  const followPointer = useCallback(
    () =>
      update((b) => {
        const nodes = placeDragged(b.nodes)
        return nodes === b.nodes ? b : { ...b, nodes }
      }),
    [update, placeDragged],
  )
  useEffect(() => {
    const down = (event: PointerEvent) => {
      pressAt.current = { x: event.clientX, y: event.clientY }
      pointerAt.current = pressAt.current
    }
    // Moved here too, not only when xyflow says so: it says so only when its own (late) place changes.
    const move = (event: PointerEvent) => {
      pointerAt.current = { x: event.clientX, y: event.clientY }
      if (dragFrom.current) followPointer()
    }
    // After xyflow's own `mouseup` (on window, capturing): a drag it cancels says no «stop».
    const up = () => window.setTimeout(() => (dragFrom.current = null), 0)
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('pointermove', move, true)
    window.addEventListener('mouseup', up)
    return () => {
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('mouseup', up)
    }
  }, [followPointer])
  const onNodeDragStart = useCallback(
    (_event: unknown, node: BoardNode, dragged: BoardNode[]) => {
      const press = pressAt.current
      if (!press) return
      const current = new Map(boardRef.current.nodes.map((n) => [n.id, n.position]))
      const starts = new Map(dragged.map((n) => [n.id, { ...(current.get(n.id) ?? n.position) }]))
      // Snapping is to the board's grid, so the lead card's place on the board (not in its group) is what snaps.
      const lead = flow.getInternalNode(node.id)?.internals.positionAbsolute ?? node.position
      dragFrom.current = { press: flow.screenToFlowPosition(press, { snapToGrid: false }), lead: { ...lead }, starts }
      // The pointer is already past the threshold: the cards catch up at once.
      followPointer()
    },
    [flow, followPointer],
  )

  const onNodesChange = useCallback(
    (changes: NodeChangeset<BoardNode>) =>
      update((b) => {
        let nodes = changes.applyTo(b.nodes)
        // xyflow's place for a dragged card is late (S-40): the card goes where the pointer took it from the press.
        if (dragFrom.current) {
          const moved = new Set(changes.toArray().flatMap((c) => (c.type === 'position' ? [c.id] : [])))
          if (moved.size > 0) nodes = placeDragged(nodes, moved)
        }
        if (changes.toArray().some((c) => c.type === 'dimensions' && c.resizing === false)) nodes = fitGroups(nodes)
        return { ...b, nodes }
      }),
    [update, placeDragged],
  )

  // Alignment guides (T-070): the dragged box against what else shows in the tab.
  const onNodeDrag = useCallback(
    (_event: unknown, _node: BoardNode, dragged: BoardNode[]) => {
      queueMoves(dragged.map((n) => n.id))
      const b = boardRef.current
      // Where the cards are on the board (S-40), not where xyflow would have put them.
      const placed = new Map(b.nodes.map((n) => [n.id, n]))
      const moving = new Map(dragged.map((n) => [n.id, placed.get(n.id) ?? n]))
      const nodes = b.nodes.map((n) => moving.get(n.id) ?? n)
      // A card dragged with its group is inside the group's box.
      const tops = [...moving.values()].filter((n) => !(n.parentId && moving.has(n.parentId)))
      const box = boxOf(tops.map((n) => rectOf(n, nodes)))
      if (!box) return setGuides([])
      const parents = new Set(dragged.map((n) => n.parentId).filter(Boolean))
      const others = nodes
        .filter(
          (n) =>
            n.data.tab === b.meta.active &&
            !n.hidden &&
            n.className !== LEAVING &&
            !moving.has(n.id) &&
            !(n.parentId && moving.has(n.parentId)) &&
            !parents.has(n.id),
        )
        .map((n) => rectOf(n, nodes))
      // Three screen pixels, but under half a grid step, so the next step never shows.
      const zoom = flow.getViewport().zoom
      setGuides(guidesFor(box, others, Math.min(3 / zoom, 3.5)), zoom)
    },
    [flow, queueMoves],
  )

  const onNodeDragStop = useCallback(
    (_event: unknown, _node: BoardNode, dragged: BoardNode[]) => {
      dragFrom.current = null
      setGuides([])
      update((b) => {
        const nodes = settle(b.nodes, dragged.map((n) => n.id))
        return nodes === b.nodes ? b : { ...b, nodes }
      })
      // Where they settled goes out at once; the save follows.
      if (liveRef.current?.open()) {
        if (moveTimer.current !== null) window.clearTimeout(moveTimer.current)
        dragIds.current = dragged.map((n) => n.id)
        sendMoves()
      }
      dragIds.current = []
    },
    [update, sendMoves],
  )

  const patchData = useCallback(
    (nodeId: string, patch: Partial<TerminalNode['data']>) =>
      update((b) => ({
        ...b,
        nodes: b.nodes.map((n) => (n.id === nodeId ? ({ ...n, data: { ...n.data, ...patch } } as BoardNode) : n)),
      })),
    [update],
  )

  const [lastAgent, setLastAgent] = useState<AgentId>('shell')

  /**
   * Starts an agent, with its yolo flag when that is on (a shell has none),
   * and continuing its last conversation if asked.
   */
  const startAgent = useCallback(
    async (
      agent: AgentId,
      grid: { cols: number; rows: number },
      resume = false,
      yolo = yoloRef.current,
      name?: string,
      on?: string,
      extra: { cwd?: string; worktree?: boolean; github?: boolean } = {},
    ) => {
      const known = agentOf(agent)
      const wantYolo = yolo && known.yolo
      if (yolo && !known.yolo && agent !== 'shell') toast(L(`${known.label} üçün yolo bayrağı yoxdur: adi rejimdə başlayır.`, `${known.label} has no yolo flag: it starts in normal mode.`), 'info')
      // A card restarted stays on its computer while that is there; a new one opens on the chosen computer (D-020).
      const chosen = (on && computersRef.current.some((c) => c.id === on) ? on : computerRef.current) || undefined
      // A GitHub terminal opens only on one's own computer, where the GitHub sign-in is (D-022).
      const runner = extra.github && chosen && !computersRef.current.find((c) => c.id === chosen)?.mine ? undefined : chosen
      // It works in the checkout itself: a push goes from there.
      const worktree = agent !== 'shell' && !extra.github && (extra.worktree ?? true)
      const info = await api.start(agent, grid.cols, grid.rows, { yolo: wantYolo, resume, worktree, name, runner, cwd: extra.cwd?.trim() || undefined, github: extra.github })
      if (extra.github && !info.github) toast(L('Server GitHub terminalını tanımır: adi terminal açıldı.', 'The server does not know GitHub terminals: a plain one opened.'))
      if (wantYolo && !info.yolo) toast(L('Server yolo-nu tanımır: agent adi rejimdə başladı. `pitwall serve`-i yenidən başlat.', 'The server does not know yolo: the agent started in normal mode. Restart `pitwall serve`.'))
      if (resume && !info.resumed) toast(L('Server «davam et»-i tanımır: agent yeni söhbətlə başladı. `pitwall serve`-i yenidən başlat.', 'The server does not know «continue»: the agent started a new conversation. Restart `pitwall serve`.'))
      return info
    },
    [toast],
  )

  /**
   * Where a new card on workspace `tabId` opens (T-167): the person's folder
   * for its shared project, or for its other repo `repo` (T-190), unless it
   * opens on someone else's computer.
   */
  const folderFor = useCallback(
    (tabId: string, runner?: string, repo?: string) => {
      if (me.mode !== 'server') return undefined
      const tab = boardRef.current.meta.tabs.find((t) => t.id === tabId)
      const folder = repo ? tab?.repos?.find((r) => r.name === repo)?.folders?.[me.name] : tab?.folders?.[me.name]
      if (!folder) return undefined
      const on = runner || computerRef.current
      if (on && !computersRef.current.find((c) => c.id === on)?.mine) return undefined
      return folder
    },
    [me.mode, me.name],
  )

  const spawn = useCallback(
    async (
      agent: AgentId,
      at?: { x: number; y: number },
      opts: { tab?: string; name?: string; lead?: string; yolo?: boolean; quiet?: boolean; runner?: string; cwd?: string; worktree?: boolean; repo?: string; github?: boolean } = {},
    ): Promise<TerminalNode | null> => {
      if (!opts.lead) setLastAgent(agent)
      const tab = opts.tab ?? boardRef.current.meta.active
      const grid = estimateGrid()
      const currentAtStart = boardRef.current
      const cardName =
        opts.name && !currentAtStart.nodes.some((n) => n.data.name === opts.name)
          ? opts.name
          : nextName(currentAtStart.nodes, opts.name ?? agent)
      let info: SessionInfo
      try {
        info = await startAgent(agent, grid, false, opts.yolo ?? yoloRef.current, cardName, opts.runner, { cwd: opts.cwd || folderFor(tab, opts.runner, opts.repo), worktree: opts.worktree, github: opts.github })
      } catch (error) {
        // The board tools want the reason, not a toast.
        if (opts.quiet) throw error
        if (error instanceof ApiError && error.status === 409) setRunnerPrompt(error.message)
        toast(L(`${agentOf(agent).label} başlamadı: ${describe(error)}`, `${agentOf(agent).label} did not start: ${describe(error)}`))
        return null
      }
      markFresh(info.id)
      remember(info)
      const current = boardRef.current
      const node: TerminalNode = {
        id: newId('t'),
        type: 'terminal',
        position: at ?? freeSlot(blocks(current.nodes, tab)),
        width: CARD_W,
        height: CARD_H,
        dragHandle: '.card-drag',
        hidden: tab !== current.meta.active,
        data: {
          kind: 'terminal',
          tab,
          agent,
          name: cardName,
          session: info.id,
          ...(opts.lead ? { lead: opts.lead } : {}),
          ...(opts.repo ? { repo: opts.repo } : {}),
          ...(info.github ? { github: true } : {}),
        },
      }
      update((b) => ({ ...b, nodes: [...b.nodes, node] }))
      poll.current()
      return node
    },
    [remember, startAgent, toast, update, folderFor],
  )

  const addOrchestrator = useCallback(
    (at?: { x: number; y: number }, onTab?: string, name?: string): OrchestratorNode => {
      const b = boardRef.current
      const tab = onTab ?? b.meta.active
      const node: OrchestratorNode = {
        id: newId('o'),
        type: 'orchestrator',
        position: at ?? freeSlot(blocks(b.nodes, tab), ORCH_W, ORCH_H),
        width: ORCH_W,
        height: ORCH_H,
        dragHandle: '.card-drag',
        data: {
          kind: 'orchestrator',
          tab,
          name: name ?? (b.nodes.some((n) => n.data.name === ORCH_NAME) ? nextName(b.nodes, ORCH_NAME) : ORCH_NAME),
        },
        hidden: tab !== b.meta.active,
      }
      update((x) => ({ ...x, nodes: [...x.nodes, node] }))
      return node
    },
    [update],
  )

  const addNote = useCallback(
    (variant: NoteKind, at?: { x: number; y: number }, text = ''): NoteNode => {
      const b = boardRef.current
      const tab = b.meta.active
      const { w, h, name } = NOTE_DEFAULTS[variant]
      const node: NoteNode = {
        id: newId('n'),
        type: 'note',
        position: at ?? freeSlot(blocks(b.nodes, tab), w, h),
        width: w,
        height: h,
        data: { kind: 'note', tab, variant, text, name: text ? noteName(variant, text) : name },
      }
      // A note made with its text (pasted, S-39) is done; an empty one opens to be written.
      if (!text) editOnMount(node.id)
      update((x) => ({ ...x, nodes: [...x.nodes, node] }))
      return node
    },
    [update],
  )

  /**
   * Changes a note's text, colour or size; its name follows its first line.
   * A new text size scales the box with it, so the words wrap the same way;
   * `grow` makes it at least that tall, for text that no longer fits.
   */
  const setNote = useCallback(
    (nodeId: string, patch: { text?: string; tint?: string; size?: NoteSize; grow?: number }) =>
      update((b) => ({
        ...b,
        nodes: b.nodes.map((n) => {
          if (n.id !== nodeId || !isNote(n)) return n
          const { grow, ...change } = patch
          const data = { ...n.data, ...change }
          if ('tint' in change && !change.tint) delete data.tint
          data.name = noteName(data.variant, data.text)
          let { width, height } = n
          if (change.size && change.size !== (n.data.size ?? 'l')) {
            const ratio = NOTE_SIZES[change.size] / NOTE_SIZES[n.data.size ?? 'l']
            width = Math.round((width ?? NOTE_DEFAULTS.text.w) * ratio)
            height = Math.round((height ?? NOTE_DEFAULTS.text.h) * ratio)
          }
          if (grow && grow > (height ?? 0)) height = Math.ceil(grow)
          return { ...n, data, width, height }
        }),
      })),
    [update],
  )

  /** Writes a caption on a picture; it names the picture in lists too. */
  const setCaption = useCallback(
    (nodeId: string, caption: string) =>
      update((b) => ({
        ...b,
        nodes: b.nodes.map((n) => {
          if (n.id !== nodeId || !isImage(n)) return n
          const data = { ...n.data, name: caption ? caption.slice(0, 40) : L('Şəkil', 'Image') }
          if (caption) data.caption = caption
          else delete data.caption
          return { ...n, data }
        }),
      })),
    [update],
  )

  const addWeb = useCallback(
    (at?: { x: number; y: number }, opts: { tab?: string; url?: string; name?: string; from?: string } = {}): WebNode => {
      const b = boardRef.current
      const tab = opts.tab ?? b.meta.active
      const node: WebNode = {
        id: newId('w'),
        type: 'web',
        position: at ?? freeSlot(blocks(b.nodes, tab), WEB_DEFAULT.w, WEB_DEFAULT.h),
        width: WEB_DEFAULT.w,
        height: WEB_DEFAULT.h,
        dragHandle: '.card-drag',
        hidden: tab !== b.meta.active,
        data: { kind: 'web', tab, name: opts.name ?? 'Veb', urls: [opts.url ?? WEB_DEFAULT.url], active: 0, ...(opts.from ? { from: opts.from } : {}) },
      }
      if (!opts.url) focusAddressOnMount(node.id)
      update((x) => ({ ...x, nodes: [...x.nodes, node] }))
      return node
    },
    [update],
  )

  const setWeb = useCallback(
    (nodeId: string, patch: { urls?: string[]; active?: number }) =>
      update((b) => ({
        ...b,
        nodes: b.nodes.map((n) => (n.id === nodeId && isWeb(n) ? { ...n, data: { ...n.data, ...patch } } : n)),
      })),
    [update],
  )

  /**
   * A terminal's dev server page on the board (T-200): a tab of the
   * terminal's own web card (`from`), wired to it (T-202). The page there
   * already: that tab is shown; a new one: a new tab, or the shown tab when
   * all are taken. No card yet: one beside the terminal. `follow` (the
   * terminal named a new address): only into its card, only a page it does
   * not have, quietly. `quiet`: the camera stays. What it shows: the card,
   * and which tab.
   */
  const openPreview = useCallback(
    (cardId: string, raw: string, opts: { name?: string; follow?: boolean; quiet?: boolean } = {}): { web: WebNode; tab: number } | null => {
      const b = boardRef.current
      const card = b.nodes.find((n) => n.id === cardId)
      const url = normalUrl(raw)
      const problem = url ? webUrlProblem(url, window.location.origin) : L('Ünvan düzgün deyil', 'Not a valid address')
      if (!card || !url || problem) {
        if (problem && !opts.follow) toast(problem)
        return null
      }
      const tab = card.data.tab
      const own = b.nodes.find((n): n is WebNode => isWeb(n) && n.data.from === cardId && n.data.tab === tab)
      if (opts.follow && (!own || own.data.urls.some((u) => samePage(u, url)))) return null
      let shown: { web: WebNode; tab: number }
      if (own) {
        const at = own.data.urls.findIndex((u) => samePage(u, url))
        const index = at >= 0 ? at : own.data.urls.length < WEB_TABS_MAX ? own.data.urls.length : own.data.active
        const urls = at >= 0 ? own.data.urls : own.data.urls.length < WEB_TABS_MAX ? [...own.data.urls, url] : own.data.urls.map((u, i) => (i === index ? url : u))
        setWeb(own.id, { urls, active: index })
        shown = { web: own, tab: index }
      } else {
        const at = rectOf(card, b.nodes)
        const spot = freeSlot(blocks(b.nodes, tab).filter((r) => r.y + r.h > at.y - 1), WEB_DEFAULT.w, WEB_DEFAULT.h)
        const web = addWeb(spot, { tab, url, name: opts.name || L(`${card.data.name} · önizləmə`, `${card.data.name} · preview`), from: cardId })
        // The wire says which terminal it previews (T-202).
        const wire: Wire = { id: newId('e'), type: 'wire', source: cardId, target: web.id, sourceHandle: 'r', targetHandle: 'l' }
        update((x) => ({ ...x, edges: [...x.edges, wire] }))
        shown = { web, tab: 0 }
      }
      if (!opts.follow && !opts.quiet && tab === boardRef.current.meta.active) window.setTimeout(() => reveal(shown.web.id, [cardId]), 80)
      return shown
    },
    [addWeb, reveal, setWeb, toast, update],
  )

  /**
   * The launcher (D-020, T-164): `count` cards of one agent with its choices.
   * «Dərhal aç» puts them in free spots; «Lövhəyə qoy» waits for a click on
   * the board and lines them up from there.
   */
  const launchRef = useRef<Launch | null>(null)
  const launchMany = useCallback(
    async (l: Launch, at?: { x: number; y: number }) => {
      setLastAgent(l.agent)
      const count = Math.max(1, Math.min(MAX_LAUNCH, Math.round(l.count)))
      const base = l.name?.trim()
      let last: TerminalNode | null = null
      // One after another: each card's name counts the ones before it.
      for (let i = 0; i < count; i += 1) {
        const name = base ? (count > 1 ? `${base} ${i + 1}` : base) : undefined
        const spot = at ? { x: at.x + i * (CARD_W + 24), y: at.y } : undefined
        const made = await spawn(l.agent, spot, { name, yolo: l.yolo, runner: l.runner || undefined, cwd: l.cwd, worktree: l.worktree, repo: l.repo || undefined, github: l.github })
        if (!made) break
        last = made
      }
      if (last && !at) reveal(last.id)
    },
    [reveal, spawn],
  )
  const launch = useCallback(
    (l: Launch, how: 'now' | 'place') => {
      if (how === 'now') {
        launchRef.current = null
        void launchMany(l)
        return
      }
      launchRef.current = l
      setPlacing(l.agent)
      setGhost(null)
    },
    [launchMany],
  )

  const place = useCallback(
    async (what: Placeable, at?: { x: number; y: number }) => {
      if (what === 'arrow' || isDrawTool(what)) return
      // Picked in the launcher: its count and choices (T-164).
      const chosen = launchRef.current
      if (at && chosen && chosen.agent === what) {
        await launchMany(chosen, at)
        return
      }
      const node =
        what === 'orchestrator'
          ? addOrchestrator(at)
          : what === 'web'
            ? addWeb(at)
            : isNoteKind(what)
              ? addNote(what, at)
              : await spawn(what, at)
      if (node && !at) reveal(node.id)
    },
    [addOrchestrator, addWeb, addNote, spawn, reveal, launchMany],
  )

  const unpause = useCallback(
    (session: string | null) => {
      if (!session) return
      update((b) =>
        b.meta.paused.includes(session) ? { ...b, meta: { ...b.meta, paused: b.meta.paused.filter((s) => s !== session) } } : b,
      )
    },
    [update],
  )

  const restart = useCallback(
    async (nodeId: string, resume = false, opts: { yolo?: boolean; runner?: string } = {}) => {
      const node = boardRef.current.nodes.find((n) => n.id === nodeId)
      if (!node || !isTerminal(node)) return
      const old = node.data.session
      const was = opts.runner ?? (old ? sessionsRef.current.get(old)?.runner : undefined)
      if (old && sessionsRef.current.has(old)) await api.close(old).catch(() => undefined)
      unpause(old)
      const grid = estimateGrid(node.width, node.height)
      try {
        const info = await startAgent(node.data.agent, grid, resume && node.data.agent !== 'shell', opts.yolo ?? yoloRef.current, node.data.name, was, { cwd: folderFor(node.data.tab, was, node.data.repo), github: node.data.github })
        markFresh(info.id)
        remember(info)
        patchData(nodeId, { session: info.id })
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) setRunnerPrompt(error.message)
        toast(L(`${node.data.name} başlamadı: ${describe(error)}`, `${node.data.name} did not start: ${describe(error)}`))
      }
      poll.current()
    },
    [patchData, remember, startAgent, toast, unpause, folderFor],
  )

  const close = useCallback(
    async (nodeId: string) => {
      const node = boardRef.current.nodes.find((n) => n.id === nodeId)
      if (!node || node.className === LEAVING) return
      if (node.data.locked) {
        toast(L(`«${node.data.name}» kilidlidir: əvvəl Laylar panelindən kilidi aç.`, `«${node.data.name}» is locked: unlock it in the Layers panel first.`))
        return
      }
      if (theirsRef.current(node)) {
        toast(L(`«${node.data.name}» başqasınındır: yalnız o bağlaya bilər.`, `«${node.data.name}» is someone else's: only they can close it.`))
        return
      }
      // The card fades out (styles.css `.is-leaving`), then leaves the board.
      update((b) => ({ ...b, nodes: b.nodes.map((n) => (n.id === nodeId ? { ...n, className: LEAVING, selectable: false, draggable: false } : n)) }))
      await sleep(LEAVE_MS)
      // Undo may have brought the card back while it faded: then it stays.
      update((b) => ({ ...b, nodes: fitGroups(b.nodes.filter((n) => !(n.id === nodeId && n.className === LEAVING))) }))
      if (!isTerminal(node)) return
      const session = node.data.session
      unpause(session)
      if (session && sessionsRef.current.has(session)) {
        await api.close(session).catch((error) => toast(L(`${node.data.name} dayanmadı: ${describe(error)}`, `${node.data.name} did not stop: ${describe(error)}`)))
      }
      poll.current()
    },
    [toast, unpause, update],
  )

  const rename = useCallback((nodeId: string, name: string) => patchData(nodeId, { name }), [patchData])

  /** Hides or shows, locks or unlocks a node (Laylar). */
  const setLayer = useCallback(
    (nodeId: string, patch: { off?: boolean; locked?: boolean }) =>
      update((b) => {
        const nodes = b.nodes.map((n) => {
          if (n.id !== nodeId) return n
          const data = { ...n.data, ...patch }
          for (const key of ['off', 'locked'] as const) if (!data[key]) delete data[key]
          return { ...n, data, ...(patch.off ? { selected: false } : {}) } as BoardNode
        })
        return { ...b, nodes: withVisibility(nodes, b.meta.active) }
      }),
    [update],
  )

  // The owner says who else may type into their terminal (D-020); the server keeps anyone else from changing it.
  const setGrants = useCallback(
    (nodeId: string, names: string[]) =>
      update((b) => ({
        ...b,
        nodes: b.nodes.map((n) => {
          if (n.id !== nodeId || !isTerminal(n)) return n
          const { grants: _old, ...rest } = n.data
          const grants = [...new Set(names)]
          return { ...n, data: grants.length ? { ...rest, grants } : rest } as BoardNode
        }),
      })),
    [update],
  )

  // The owner turns other people's agents' messages off for their card (D-021); the server keeps anyone else from changing it.
  const setQuiet = useCallback(
    (nodeId: string, on: boolean) =>
      update((b) => ({
        ...b,
        nodes: b.nodes.map((n) => {
          if (n.id !== nodeId || !isTerminal(n)) return n
          const { quiet: _old, ...rest } = n.data
          return { ...n, data: on ? { ...rest, quiet: true } : rest } as BoardNode
        }),
      })),
    [update],
  )

  // Chat or terminal on an agent's card (D-026): chat is not written down.
  const setFace = useCallback(
    (nodeId: string, face: 'chat' | 'terminal') =>
      update((b) => ({
        ...b,
        nodes: b.nodes.map((n) => {
          if (n.id !== nodeId || !isTerminal(n)) return n
          const { face: _old, ...rest } = n.data
          return { ...n, data: face === 'terminal' ? { ...rest, face } : rest } as BoardNode
        }),
      })),
    [update],
  )
  useEffect(() => {
    onFace(setFace)
    return () => onFace(null)
  }, [setFace])

  const styleGroup = useCallback(
    (groupId: string, patch: { tint?: string; role?: string }) =>
      update((b) => ({
        ...b,
        nodes: b.nodes.map((n) => {
          if (n.id !== groupId || n.type !== 'group') return n
          const data = { ...n.data, ...patch }
          for (const key of ['tint', 'role'] as const) if (key in patch && patch[key] === undefined) delete data[key]
          return { ...n, data }
        }),
      })),
    [update],
  )

  /** Runs the card with another CLI; a default name («shell 1») follows the new agent. */
  const restartAs = useCallback(
    (nodeId: string, agent: AgentId) => {
      const node = boardRef.current.nodes.find((n) => n.id === nodeId)
      if (!node || !isTerminal(node)) return
      setLastAgent(agent)
      if (agent !== node.data.agent) {
        const plain = new RegExp(`^${node.data.agent} \\d+$`).test(node.data.name)
        patchData(nodeId, { agent, name: plain ? nextName(boardRef.current.nodes, agent) : node.data.name })
      }
      void restart(nodeId)
    },
    [patchData, restart],
  )

  /** Another card with the same agent, right beside this one if there is room. */
  const duplicate = useCallback(
    async (nodeId: string) => {
      const b = boardRef.current
      const node = b.nodes.find((n) => n.id === nodeId)
      if (!node || !isTerminal(node)) return
      const at = absolute(node, b.nodes)
      const w = node.width ?? CARD_W
      const h = node.height ?? CARD_H
      const beside = { x: at.x + w + 24, y: at.y }
      const room = !overlapsAny({ ...beside, w, h }, blocks(b.nodes, node.data.tab))
      const made = await spawn(node.data.agent, room ? beside : undefined)
      if (made) reveal(made.id)
    },
    [reveal, spawn],
  )

  // «Böyüt»: the camera fills the screen with one card; again, it goes back.
  const [maximized, setMaximized] = useState<string | null>(null)
  const beforeMaximize = useRef<{ x: number; y: number; zoom: number } | null>(null)
  const maximize = useCallback(
    (nodeId: string) => {
      if (maximized === nodeId && beforeMaximize.current) {
        void flow.setViewport(beforeMaximize.current, { duration: glide(260) })
        beforeMaximize.current = null
        setMaximized(null)
        return
      }
      if (!maximized) beforeMaximize.current = flow.getViewport()
      setMaximized(nodeId)
      void flow.fitView({
        nodes: [{ id: nodeId }],
        padding: { top: '56px', bottom: '150px', right: '68px', left: `${RAIL_SPACE + 8}px` },
        maxZoom: 2.5,
        duration: glide(260),
      })
    },
    [flow, maximized],
  )

  const ungroup = useCallback(
    (groupId: string) =>
      update((b) => {
        let nodes = b.nodes
        for (const member of nodes.filter((n) => n.parentId === groupId)) nodes = reparent(nodes, member.id, null)
        return { ...b, nodes: nodes.filter((n) => n.id !== groupId) }
      }),
    [update],
  )

  const groupSelected = useCallback(() => {
    const b = boardRef.current
    const ids = b.nodes.filter((n) => isTerminal(n) && n.selected && n.data.tab === b.meta.active).map((n) => n.id)
    if (ids.length === 0) {
      toast(L('Əvvəlcə kartları seç: Shift + sürüklə və ya Ctrl + klik', 'Select cards first: Shift + drag or Ctrl + click'), 'info')
      return
    }
    const made = makeGroup(b.nodes, ids, b.meta.active, nextName(b.nodes, GROUP_NAME))
    update((x) => ({ ...x, nodes: made.nodes }))
  }, [toast, update])

  const isStopped = useCallback(
    (node: BoardNode) => {
      if (!isTerminal(node)) return false
      const session = node.data.session
      if (!session) return true
      const info = sessions.get(session)
      return sessionsKnown ? !info || info.status === 'exited' : false
    },
    [sessions, sessionsKnown],
  )

  const startStopped = useCallback(async () => {
    for (const node of boardRef.current.nodes.filter(isStopped)) await restart(node.id)
  }, [isStopped, restart])

  // ── wires ────────────────────────────────────────────────────
  const onEdgesChange = useCallback(
    (changes: EdgeChangeset<Wire>) =>
      update((b) => {
        const edges = changes.applyTo(b.edges)
        const kept = new Set(edges.map((e) => e.id))
        return { ...b, edges, nodes: unlinkWebs(b.nodes, b.edges.filter((e) => !kept.has(e.id))) }
      }),
    [update],
  )

  const ends = useCallback((connection: Connection | Wire) => {
    const nodes = boardRef.current.nodes
    return [nodes.find((n) => n.id === connection.source), nodes.find((n) => n.id === connection.target)] as const
  }, [])

  const isValidConnection = useCallback(
    (connection: Connection | Wire) => {
      const [a, z] = ends(connection)
      if (!a || !z || a.id === z.id || a.data.tab !== z.data.tab) return false
      // A repo card (D-024): from an agent or an orchestrator.
      if (isRepo(a) || isRepo(z)) {
        const other = isRepo(a) ? z : a
        return isTerminal(other) || isOrchestrator(other)
      }
      // A web card (T-202): to the terminal whose localhost it shows.
      if (isWeb(a) || isWeb(z)) return isTerminal(isWeb(a) ? z : a)
      return isOrchestrator(a) !== isOrchestrator(z)
    },
    [ends],
  )

  const onConnect = useCallback(
    (connection: Connection) => {
      const [a, z] = ends(connection)
      if (!a || !z) return
      // A repo card (D-024): the agent or orchestrator is the wire's source, the repo its target.
      if (isRepo(a) || isRepo(z)) {
        const repoFirst = isRepo(a)
        const [hub, repo] = repoFirst ? [z, a] : [a, z]
        if (isRepo(hub) || !(isTerminal(hub) || isOrchestrator(hub))) {
          toast(L('Repo kartına xətt agentdən və ya orkestratordan çəkilir', 'A wire goes to a repo card from an agent or an orchestrator'), 'info')
          return
        }
        const wire: Wire = {
          id: newId('e'),
          type: 'wire',
          source: hub.id,
          target: repo.id,
          sourceHandle: (repoFirst ? connection.targetHandle : connection.sourceHandle) ?? 'r',
          targetHandle: (repoFirst ? connection.sourceHandle : connection.targetHandle) ?? 'l',
        }
        update((b) => (b.edges.some((e) => isWire(e) && ((e.source === hub.id && e.target === repo.id) || (e.source === repo.id && e.target === hub.id))) ? b : { ...b, edges: [...b.edges, wire] }))
        return
      }
      // A web card (T-202): it shows that terminal's localhost; one terminal per card, one card per terminal.
      if (isWeb(a) || isWeb(z)) {
        const webFirst = isWeb(a)
        const [term, web] = webFirst ? [z, a] : [a, z]
        if (!isTerminal(term) || !isWeb(web)) {
          toast(L('Veb karta xətt terminaldan çəkilir: kart onun localhost-unu göstərir', 'A wire goes to a web card from a terminal: the card shows its localhost'), 'info')
          return
        }
        const me = meRef.current
        const owner = term.data.session ? sessionsRef.current.get(term.data.session)?.owner : undefined
        if (me.mode === 'server' && owner && owner !== me.name) {
          toast(
            L(
              `«${term.data.name}» ${owner}-in kompüterindədir: onun localhost-u sənin brauzerində açılmır`,
              `«${term.data.name}» runs on ${owner}'s computer: its localhost does not open in your browser`,
            ),
            'info',
          )
          return
        }
        const wire: Wire = {
          id: newId('e'),
          type: 'wire',
          source: term.id,
          target: web.id,
          sourceHandle: (webFirst ? connection.targetHandle : connection.sourceHandle) ?? 'r',
          targetHandle: (webFirst ? connection.sourceHandle : connection.targetHandle) ?? 'l',
        }
        update((b) => {
          // The card's old terminal, and the terminal's old card, let go.
          const oldCards = new Set(b.nodes.filter((n) => isWeb(n) && n.data.from === term.id && n.id !== web.id).map((n) => n.id))
          const letGo = (e: Wire) =>
            isWire(e) &&
            (e.source === web.id || e.target === web.id || (e.source === term.id && oldCards.has(e.target)) || (e.target === term.id && oldCards.has(e.source)))
          return {
            ...b,
            edges: [...b.edges.filter((e) => !letGo(e)), wire],
            nodes: b.nodes.map((n) => {
              if (!isWeb(n)) return n
              if (n.id === web.id) return { ...n, data: { ...n.data, from: term.id } }
              if (n.data.from !== term.id) return n
              const { from: _from, ...data } = n.data
              return { ...n, data }
            }),
          }
        })
        const latest = devUrlsOf(term.id)[0]
        if (latest) openPreview(term.id, latest, { quiet: true })
        else
          toast(
            L(
              `«${term.data.name}» hələ localhost ünvanı yazmayıb: dev server-i işə düşəndə səhifəsi burada açılacaq`,
              `«${term.data.name}» has named no localhost address yet: its dev server's page opens here once it starts`,
            ),
            'info',
          )
        return
      }
      const flipped = !isOrchestrator(a)
      const [hub, card] = flipped ? [z, a] : [a, z]
      if (!isOrchestrator(hub) || isOrchestrator(card)) {
        toast(L('Xətt agentdən və ya qrupdan orkestratora çəkilir', 'A wire goes from an agent or a group to an orchestrator'), 'info')
        return
      }
      const wire: Wire = {
        id: newId('e'),
        type: 'wire',
        source: hub.id,
        target: card.id,
        sourceHandle: (flipped ? connection.targetHandle : connection.sourceHandle) ?? 'l',
        targetHandle: (flipped ? connection.sourceHandle : connection.targetHandle) ?? 'r',
      }
      update((b) => (b.edges.some((e) => isWire(e) && e.source === hub.id && e.target === card.id) ? b : { ...b, edges: [...b.edges, wire] }))
    },
    [ends, openPreview, toast, update],
  )

  /** The wire fades out first (styles.css `.is-leaving`), then leaves the board. */
  const removeWire = useCallback(
    (edgeId: string) => {
      update((b) => ({ ...b, edges: b.edges.map((e) => (e.id === edgeId ? { ...e, className: LEAVING, selectable: false } : e)) }))
      window.setTimeout(
        () =>
          update((b) => {
            const gone = b.edges.filter((e) => e.id === edgeId && e.className === LEAVING)
            return { ...b, edges: b.edges.filter((e) => !gone.includes(e)), nodes: unlinkWebs(b.nodes, gone) }
          }),
        LEAVE_MS,
      )
    },
    [update],
  )

  /** A wire from an orchestrator to a card or a group, unless there is one already. */
  const addWire = useCallback(
    (hubId: string, nodeId: string, hubSide = 'l', cardSide = 'r') =>
      update((b) => {
        const old = b.edges.find((e) => isWire(e) && e.source === hubId && e.target === nodeId)
        // Wired again while it was fading out: it stays.
        if (old?.className === LEAVING) return { ...b, edges: b.edges.map((e) => (e === old ? { ...e, className: undefined, selectable: true } : e)) }
        if (old) return b
        return { ...b, edges: [...b.edges, { id: newId('e'), type: 'wire', source: hubId, target: nodeId, sourceHandle: hubSide, targetHandle: cardSide }] }
      }),
    [update],
  )

  /**
   * Starts a set from the composer: each agent in turn, in free spots. A
   * group set is framed in one group, with an orchestrator wired to it if
   * asked. The thread notes what was started.
   */
  const launchSet = useCallback(
    async (agents: AgentId[], mode: 'spawn' | 'group', withHub: boolean) => {
      const made: string[] = []
      for (const agent of agents) {
        const card = await spawn(agent)
        if (!card) break
        made.push(card.id)
      }
      if (made.length === 0) return
      addToThread({ kind: 'command', who: L('Sən', 'You'), text: `${mode === 'group' ? L('qrup', 'group') : 'spawn'}: ${describeSet(agents.slice(0, made.length))}` })
      if (mode === 'spawn') {
        reveal(made.at(-1)!, made)
        return
      }
      const b = boardRef.current
      const group = makeGroup(b.nodes, made, b.meta.active, nextName(b.nodes, GROUP_NAME))
      update((x) => ({ ...x, nodes: group.nodes }))
      if (!withHub) {
        reveal(group.id)
        return
      }
      const hub = addOrchestrator()
      addWire(hub.id, group.id)
      reveal(group.id, [hub.id])
    },
    [spawn, update, reveal, addOrchestrator, addWire],
  )

  // «Bağla» mode: clicks on cards and groups wire them to one orchestrator.
  const [linking, setLinking] = useState<string | null>(null)
  useEffect(() => {
    if (!linking) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLinking(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [linking])
  useEffect(() => {
    const hub = linking ? board.nodes.find((n) => n.id === linking) : null
    if (linking && (!hub || hub.hidden)) setLinking(null)
  }, [linking, board.nodes])

  const linkingTab = useMemo(
    () => (linking ? (boardRef.current.nodes.find((n) => n.id === linking)?.data.tab ?? null) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a node's tab changes only with the shape
    [linking, shapeKey],
  )

  const toggleLink = useCallback(
    (hubId: string, nodeId: string) => {
      const b = boardRef.current
      const hub = b.nodes.find((n) => n.id === hubId)
      const target = b.nodes.find((n) => n.id === nodeId)
      if (!hub || !target || !isOrchestrator(hub) || isOrchestrator(target) || hub.data.tab !== target.data.tab) return
      const wire = b.edges.find((e) => isWire(e) && e.source === hubId && e.target === nodeId)
      if (wire && wire.className !== LEAVING) removeWire(wire.id)
      else addWire(hubId, nodeId)
    },
    [addWire, removeWire],
  )

  const spawnFor = useCallback(
    async (hubId: string) => {
      const node = await spawn(lastAgent)
      if (!node) return
      addWire(hubId, node.id)
      reveal(node.id, [hubId])
    },
    [addWire, lastAgent, reveal, spawn],
  )

  // The connection radius is in board units: keep it about 40 screen pixels at any zoom.
  const [radiusZoom, setRadiusZoom] = useState(1)
  // A pinch over a card zooms the board, not the page; three fingers on a touch screen too (T-194).
  const canvasRef = useRef<HTMLElement>(null)
  const settleView = useCallback(
    (viewport: Viewport) => {
      keepViewport(viewport)
      setRadiusZoom(viewport.zoom)
    },
    [keepViewport],
  )
  useBoardGestures(canvasRef, flow, BOARD_ZOOM, showZoom, settleView)

  /** A wire dropped on a card rather than on its dot still connects, if the pair is valid. */
  const onConnectEnd = useCallback(
    (event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
      if (state.isValid || !state.fromNode) return
      const point = 'changedTouches' in event ? event.changedTouches[0] : event
      if (!point) return
      const under = document
        .elementsFromPoint(point.clientX, point.clientY)
        .map((el) => el.closest<HTMLElement>('.react-flow__node'))
        .find((el) => el && el.dataset.id && el.dataset.id !== state.fromNode?.id)
      const toId = under?.dataset.id
      if (!toId) return
      const connection: Connection = {
        source: state.fromNode.id,
        sourceHandle: state.fromHandle?.id ?? 'r',
        target: toId,
        targetHandle: 'l',
      }
      if (isValidConnection(connection)) onConnect(connection)
    },
    [isValidConnection, onConnect],
  )

  // Ctrl+G (⌘G) groups the selected cards, as the «Qrup» button does; not while typing.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'g' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      if ((event.target as HTMLElement | null)?.closest?.('input, textarea, [contenteditable], .xterm')) return
      event.preventDefault()
      groupSelected()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [groupSelected])

  // ── undo ─────────────────────────────────────────────────────
  // Snapshots of the board before each change (a burst of changes, like a
  // drag, is one step). Viewports, selection and paused processes are not
  // steps. Undo never ends or restarts a process: a live terminal stays as it
  // is, and a card whose process has ended comes back with «davam et».
  const undoStack = useRef<Board[]>([])
  const redoStack = useRef<Board[]>([])
  const undoBase = useRef<{ sig: string; shape: string; board: Board } | null>(null)
  const undoAt = useRef(0)
  // Set by a restore: the board it makes is the new base, not a new step.
  const restoring = useRef(false)
  // One command that changes the board in several updates (clearing, Delete
  // on many, a merge) is one step: its changes until `until` join it.
  const undoGroup = useRef({ until: 0, pushed: false })
  const oneUndoStep = useCallback((ms = 1500) => {
    undoGroup.current = { until: Date.now() + ms, pushed: false }
  }, [])
  // The person's next press ends the group (S-126): what they do next is a step
  // of its own, even inside the time. Capture comes before the handler, so a
  // command opens its group after the press that started it has closed the last.
  // Arrows leave it: a run of them is one step (nudge keeps its own); so do the
  // modifier keys alone, the first half of a shortcut.
  useEffect(() => {
    const end = (event: Event) => {
      if (event instanceof KeyboardEvent && (/^Arrow|^(Shift|Control|Alt|Meta)$/.test(event.key) || event.repeat)) return
      undoGroup.current.until = 0
    }
    window.addEventListener('pointerdown', end, true)
    window.addEventListener('keydown', end, true)
    return () => {
      window.removeEventListener('pointerdown', end, true)
      window.removeEventListener('keydown', end, true)
    }
  }, [])
  const undoSig = useMemo(() => (phase === 'ready' ? undoSignature(board) : null), [board, phase])
  useEffect(() => {
    if (!undoSig) return
    const base = undoBase.current
    const here = { sig: undoSig.all, shape: undoSig.shape, board }
    if (!base || restoring.current || base.sig === undoSig.all) {
      restoring.current = false
      undoBase.current = here
      return
    }
    // Every change of what is on the board is its own step; moving and
    // resizing join the step before when they come close after it.
    const now = Date.now()
    const onlyMoved = base.shape === undoSig.shape
    const group = undoGroup.current
    const grouped = now < group.until
    const push = grouped ? !group.pushed : !onlyMoved || now - undoAt.current > UNDO_BURST_MS
    if (grouped) group.pushed = true
    if (push) {
      undoStack.current = [...undoStack.current.slice(1 - UNDO_MAX), base.board]
      redoStack.current = []
    }
    undoAt.current = now
    undoBase.current = here
  }, [undoSig, board])

  const restore = useCallback(
    (target: Board) => {
      const current = boardRef.current
      const now = new Map(current.nodes.map((n) => [n.id, n]))
      // A card keeps the process it has now; one that was closed comes back
      // without one (its process ended when it was closed): «davam et».
      let nodes: BoardNode[] = target.nodes.map((n) => {
        const was = now.get(n.id)
        let node = n
        if (isTerminal(n)) {
          const keeps = was && isTerminal(was) && was.className !== LEAVING
          node = { ...n, data: { ...n.data, session: keeps ? was.data.session : null, agent: keeps ? was.data.agent : n.data.agent } } as BoardNode
        }
        return { ...node, selected: false, className: undefined, selectable: undefined, draggable: undefined }
      })
      // A live terminal the step would take away stays on the board.
      const kept = current.nodes.filter((n) => isTerminal(n) && isLive(n.data.session) && !nodes.some((m) => m.id === n.id))
      for (const card of kept) {
        const free = card.parentId && !nodes.some((m) => m.id === card.parentId)
        const at = free ? rectOf(card, current.nodes) : null
        nodes = [...nodes, { ...card, selected: false, ...(at ? { parentId: undefined, position: { x: at.x, y: at.y } } : {}) }]
      }
      const next: Board = {
        ...target,
        nodes: withVisibility(fitGroups(nodes), target.meta.active),
        meta: {
          ...target.meta,
          paused: current.meta.paused,
          tabs: target.meta.tabs.map((t) => ({ ...t, viewport: current.meta.tabs.find((c) => c.id === t.id)?.viewport ?? t.viewport })),
        },
      }
      restoring.current = true
      undoGroup.current = { until: 0, pushed: false }
      update(() => next)
      if (kept.length) toast(
          L(
            `${kept.map((n) => n.data.name).join(', ')} işləyir: canlı terminal geri alınmır, bağlamaq üçün ×.`,
            `${kept.map((n) => n.data.name).join(', ')} still running: a live terminal is not undone, close it with ×.`,
          ),
          'info',
          4500,
        )
    },
    [isLive, toast, update],
  )
  const undo = useCallback(() => {
    const previous = undoStack.current.pop()
    if (!previous) return toast(L('Geri alınacaq addım yoxdur.', 'Nothing to undo.'), 'info')
    redoStack.current.push(boardRef.current)
    restore(previous)
  }, [restore, toast])
  const redo = useCallback(() => {
    const next = redoStack.current.pop()
    if (!next) return toast(L('Təkrarlanacaq addım yoxdur.', 'Nothing to redo.'), 'info')
    undoStack.current.push(boardRef.current)
    restore(next)
  }, [restore, toast])

  // ── keys: Delete, Ctrl+A, Ctrl+Z, Ctrl+Shift+Z / Ctrl+Y, F2 ──────
  // Closing live terminals with Delete takes a second Delete within a few seconds.
  const deleteArmed = useRef(0)
  const deleteSelected = useCallback((key = 'Delete'): boolean => {
    const b = boardRef.current
    const nodes = b.nodes.filter((n) => n.selected && n.data.tab === b.meta.active && n.className !== LEAVING)
    const edges = b.edges.filter((e) => e.selected && e.className !== LEAVING)
    if (nodes.length === 0 && edges.length === 0) return false
    const locked = nodes.filter((n) => n.data.locked)
    const theirs = nodes.filter((n) => !n.data.locked && theirsRef.current(n))
    const free = nodes.filter((n) => !held(n))
    const live = free.filter((n) => isTerminal(n) && isLive(n.data.session))
    if (live.length > 0 && Date.now() - deleteArmed.current > ARMED_MS) {
      deleteArmed.current = Date.now()
      toast(
        L(
          `Bir də ${key} bas: ${live.map((n) => n.data.name).join(', ')} bağlanacaq (proses bitəcək).`,
          `Press ${key} again: ${live.map((n) => n.data.name).join(', ')} will close (the process ends).`,
        ),
        'info',
        ARMED_MS,
      )
      return true
    }
    deleteArmed.current = 0
    oneUndoStep()
    // A wire between two of another person's cards is theirs (D-019).
    const byId = new Map(b.nodes.map((n) => [n.id, n]))
    const theirsEnd = (id: string) => { const end = byId.get(id); return !!end && theirsRef.current(end) }
    for (const edge of edges) if (!(theirsEnd(edge.source) && theirsEnd(edge.target))) removeWire(edge.id)
    for (const node of free) {
      // A group frame lets its cards go; selected cards go on their own.
      if (isGroup(node)) ungroup(node.id)
      else void close(node.id)
    }
    if (locked.length) toast(L(`${locked.length} kilidli element silinmədi: əvvəl Laylar panelindən kilidi aç.`, `${locked.length} locked ${locked.length === 1 ? 'item was' : 'items were'} not deleted: unlock in the Layers panel first.`), 'info')
    if (theirs.length) toast(L(`${theirs.length} element başqasınındır: silinmədi.`, `${theirs.length} ${theirs.length === 1 ? 'item is' : 'items are'} someone else's: not deleted.`), 'info')
    return true
  }, [close, isLive, oneUndoStep, removeWire, toast, ungroup])

  const selectAll = useCallback(
    () =>
      update((b) => ({
        ...b,
        nodes: b.nodes.map((n) => {
          const on = n.data.tab === b.meta.active && !n.hidden && n.className !== LEAVING
          return !!n.selected === on ? n : { ...n, selected: on }
        }),
      })),
    [update],
  )

  // ── copy, paste, duplicate, nudge (T-069) ──────────────────────
  /** What Ctrl+C took: the nodes as they were (cards of a copied group too) and the wires between them. */
  type Clip = { nodes: BoardNode[]; edges: Wire[]; pastes: number }
  const clip = useRef<Clip | null>(null)
  const clipOf = useCallback((): Clip | null => {
    const b = boardRef.current
    const picked = b.nodes.filter((n) => n.selected && n.data.tab === b.meta.active && !n.hidden && n.className !== LEAVING)
    if (picked.length === 0) return null
    const ids = new Set(picked.map((n) => n.id))
    // A group takes its cards along.
    for (const group of picked.filter(isGroup)) for (const n of b.nodes) if (n.parentId === group.id) ids.add(n.id)
    const nodes = b.nodes
      .filter((n) => ids.has(n.id))
      .map((n) => {
        const { selected: _selected, dragging: _dragging, measured: _measured, ...rest } = n
        // A card whose group stays behind keeps its place on the board.
        if (rest.parentId && !ids.has(rest.parentId)) return { ...rest, parentId: undefined, extent: undefined, position: absolute(n, b.nodes) }
        return rest
      }) as BoardNode[]
    const edges = b.edges.filter((e) => ids.has(e.source) && ids.has(e.target)).map(({ selected: _selected, ...e }) => e as Wire)
    return { nodes: structuredClone(nodes), edges: structuredClone(edges), pastes: 0 }
  }, [])

  /**
   * Puts `from` on the board again: with its top-left corner at `at`, or else a
   * step further each time; terminals start new sessions.
   */
  const pasteClip = useCallback(
    async (from: Clip | null, at?: { x: number; y: number }): Promise<boolean> => {
      if (!from || from.nodes.length === 0) return false
      from.pastes += 1
      const tops = from.nodes.filter((n) => !n.parentId)
      const offset = at
        ? { x: at.x - Math.min(...tops.map((n) => n.position.x)), y: at.y - Math.min(...tops.map((n) => n.position.y)) }
        : { x: 32 * from.pastes, y: 32 * from.pastes }
      const tab = boardRef.current.meta.active
      const fresh = new Map(from.nodes.map((n) => [n.id, newId(n.id.includes('-') ? n.id.slice(0, n.id.indexOf('-')) : 'n')]))
      // Terminals start their own sessions, all at once; one that does not start is left out.
      const grid = estimateGrid()
      const started = new Map<string, SessionInfo>()
      await Promise.all(
        from.nodes.filter(isTerminal).map(async (card) => {
          try {
            const info = await startAgent(card.data.agent, grid, false, yoloRef.current, card.data.name)
            markFresh(info.id)
            remember(info)
            started.set(card.id, info)
          } catch (error) {
            toast(L(`${card.data.name} başlamadı: ${describe(error)}`, `${card.data.name} did not start: ${describe(error)}`))
          }
        }),
      )
      const taken = [...boardRef.current.nodes]
      const named = (name: string) => {
        const made = nextName(taken, name.replace(/ \d+$/, ''))
        taken.push({ data: { name: made } } as BoardNode)
        return made
      }
      const made: BoardNode[] = []
      for (const n of from.nodes) {
        if (isTerminal(n) && !started.has(n.id)) continue
        if (n.parentId && !made.some((m) => m.id === fresh.get(n.parentId as string))) continue
        const id = fresh.get(n.id) as string
        const parentId = n.parentId ? fresh.get(n.parentId) : undefined
        const position = parentId ? n.position : { x: snap(n.position.x + offset.x), y: snap(n.position.y + offset.y) }
        let data = { ...n.data, tab }
        if (isTerminal(n)) {
          const lead = n.data.lead && fresh.has(n.data.lead) ? fresh.get(n.data.lead) : undefined
          data = { ...data, session: started.get(n.id)?.id ?? null, name: named(n.data.name), lead } as typeof data
          if (!lead) delete (data as { lead?: string }).lead
          // A pasted card starts a plain terminal: a GitHub one is opened from the launcher (D-022).
          delete (data as { github?: boolean }).github
        } else if (n.type === 'orchestrator') {
          data = { ...data, name: named(n.data.name) }
        }
        made.push({ ...n, id, parentId, position, data, selected: true, hidden: false } as BoardNode)
      }
      if (made.length === 0) return false
      const ids = new Set(made.map((n) => n.id))
      const edges = from.edges
        .map((e) => ({ ...e, id: newId('e'), source: fresh.get(e.source) as string, target: fresh.get(e.target) as string }))
        .filter((e) => ids.has(e.source) && ids.has(e.target))
      oneUndoStep()
      update((b) => ({
        ...b,
        nodes: [...b.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)), ...made],
        edges: [...b.edges, ...edges],
      }))
      if (started.size) poll.current()
      return true
    },
    [oneUndoStep, remember, startAgent, toast, update],
  )

  const copySelected = useCallback((): boolean => {
    const taken = clipOf()
    if (!taken) return false
    clip.current = taken
    // A mark on the system clipboard, so a picture copied later is pasted as one.
    void navigator.clipboard?.writeText(CLIP_MARK).catch(() => {})
    toast(L(`${taken.nodes.length} element kopyalandı · Ctrl+V`, `${taken.nodes.length} ${taken.nodes.length === 1 ? 'item' : 'items'} copied · Ctrl+V`), 'info', 1600)
    return true
  }, [clipOf, toast])

  /** Moves the picked nodes by a pixel or ten; a run of presses is one undo step. */
  const lastNudge = useRef(0)
  const nudge = useCallback(
    (dx: number, dy: number): boolean => {
      const b = boardRef.current
      const picked = b.nodes.filter((n) => n.selected && n.data.tab === b.meta.active && !held(n) && !n.hidden)
      if (picked.length === 0) return false
      const ids = new Set(picked.map((n) => n.id))
      // A card in a picked group moves with it.
      const moving = new Set(picked.filter((n) => !(n.parentId && ids.has(n.parentId))).map((n) => n.id))
      if (Date.now() - lastNudge.current > 800) oneUndoStep(800)
      lastNudge.current = Date.now()
      update((x) => ({ ...x, nodes: x.nodes.map((n) => (moving.has(n.id) ? { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } } : n)) }))
      return true
    },
    [oneUndoStep, update],
  )
  /** A Ctrl+V the paste event did not take (no event, or nothing in it) pastes the nodes. */
  const pasteTimer = useRef(0)

  /** Opens the main agent with the person's first task (T-072); set further down. */
  const startMainRef = useRef<(task: string) => Promise<boolean>>(async () => false)

  /** Goes to the next console that waits for the person (T-068); set further down. */
  const goWaitingRef = useRef<() => void>(() => {})
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable], .xterm')) return
      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      if (key === 'n' && !mod && !event.altKey && !event.shiftKey) {
        event.preventDefault()
        goWaitingRef.current()
      } else if (mod && !event.altKey && !event.shiftKey && key === 'c') {
        // Text picked on the page is copied as text.
        if (!window.getSelection()?.toString() && copySelected()) event.preventDefault()
      } else if (mod && !event.altKey && !event.shiftKey && key === 'x') {
        if (!window.getSelection()?.toString() && copySelected()) {
          event.preventDefault()
          // A cut group takes its cards along (Delete only lets them go).
          const groups = new Set(boardRef.current.nodes.filter((n) => isGroup(n) && n.selected).map((n) => n.id))
          if (groups.size) update((b) => ({ ...b, nodes: b.nodes.map((n) => (n.parentId && groups.has(n.parentId) && !n.selected ? { ...n, selected: true } : n)) }))
          deleteSelected('Ctrl+X')
        }
      } else if (mod && !event.altKey && !event.shiftKey && key === 'd') {
        const taken = clipOf()
        if (taken) {
          event.preventDefault()
          void pasteClip(taken)
        }
      } else if (mod && !event.altKey && !event.shiftKey && key === 'v') {
        // The paste event decides (a picture, or these nodes); if none comes, the nodes.
        if (clip.current) {
          window.clearTimeout(pasteTimer.current)
          pasteTimer.current = window.setTimeout(() => void pasteClip(clip.current), 120)
        }
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && !mod) {
        if (deleteSelected()) event.preventDefault()
      } else if (mod && !event.altKey && key === 'a') {
        event.preventDefault()
        selectAll()
      } else if (mod && !event.altKey && key === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
      } else if (mod && !event.altKey && key === 'y') {
        event.preventDefault()
        redo()
      } else if (event.key === 'F2') {
        const b = boardRef.current
        const picked = b.nodes.filter((n) => n.selected && n.data.tab === b.meta.active)
        if (picked.length === 1 && requestRename(picked[0].id)) event.preventDefault()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [deleteSelected, selectAll, undo, redo, copySelected, clipOf, pasteClip, update])

  // Arrows move the picked nodes 1 px (Shift: 10 px). Taken before React Flow,
  // whose own arrow step is the 8 px grid.
  useEffect(() => {
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
    const onArrow = (event: KeyboardEvent) => {
      const way = arrows[event.key]
      if (!way || event.ctrlKey || event.metaKey || event.altKey) return
      if ((event.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable], .xterm')) return
      const step = event.shiftKey ? 10 : 1
      if (nudge(way[0] * step, way[1] * step)) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener('keydown', onArrow, { capture: true })
    return () => window.removeEventListener('keydown', onArrow, { capture: true })
  }, [nudge])

  /** How much «Lövhəni təmizlə» would take; says so, false if the workspace is empty. */
  const askClear = useCallback((): boolean => {
    const b = boardRef.current
    const all = b.nodes.filter((n) => n.data.tab === b.meta.active && !held(n))
    if (all.length === 0) {
      toast(L('Bu workspace onsuz da boşdur.', 'This workspace is already empty.'), 'info')
      return false
    }
    const live = all.filter((n) => isTerminal(n) && isLive(n.data.session)).length
    toast(
      L(
        `Bir də bas: ${all.length} element silinəcək${live ? `, ${live} canlı terminal bağlanacaq` : ''}. Ctrl+Z qalanını qaytarır.`,
        `Press again: ${all.length} ${all.length === 1 ? 'item' : 'items'} will be deleted${live ? `, ${live} live ${live === 1 ? 'terminal' : 'terminals'} closed` : ''}. Ctrl+Z brings the rest back.`,
      ),
      'info',
      ARMED_MS,
    )
    return true
  }, [isLive, toast])

  /** Empties the workspace: groups let their cards go, everything not locked is closed. */
  const clearTab = useCallback(() => {
    const b = boardRef.current
    const all = b.nodes.filter((n) => n.data.tab === b.meta.active)
    oneUndoStep()
    for (const group of all.filter((n) => isGroup(n) && !held(n))) ungroup(group.id)
    for (const node of all.filter((n) => !isGroup(n) && !held(n))) void close(node.id)
    const locked = all.filter((n) => held(n)).length
    if (locked) toast(L(`${locked} kilidli element qaldı.`, `${locked} locked ${locked === 1 ? 'item stays' : 'items stay'}.`), 'info')
  }, [close, oneUndoStep, toast, ungroup])

  // ── commands ─────────────────────────────────────────────────
  /** Started from this page moments ago and not ready for a command yet: not listed, not attached, or still drawing. */
  const isStarting = useCallback((session: string | null): boolean => {
    if (!session) return false
    const born = bornRef.current.get(session)
    if (born === undefined || Date.now() - born > START_MS) return false
    const info = sessionsRef.current.get(session)
    if (info?.status === 'exited') return false
    return !info || liveOf(session) === null || Date.now() - born < 1200 || liveOf(session) === 'working'
  }, [])

  const canWriteCard = useCallback((sessionId: string | null, agentId: string): boolean => {
    const currentMe = meRef.current
    if (currentMe.mode !== 'server') return true
    const info = sessionId ? sessionsRef.current.get(sessionId) : undefined
    if (!info?.owner || info.owner === currentMe.name) return true
    if (currentMe.role === 'root' && agentId !== 'shell') return true
    return grantedTo(boardRef.current.nodes, sessionId, info.owner, currentMe.name)
  }, [])

  const send = useCallback(
    async (given: TerminalNode[], text: string, hubId?: string): Promise<boolean> => {
      let targets = given.filter((card) => canWriteCard(card.data.session, card.data.agent))
      if (targets.length === 0) {
        toast(L('Başqasının terminalına yazmaq olmaz', "Cannot write to another member's terminal"))
        return false
      }
      // A terminal still starting is waited for, up to START_MS (P-43). Its card
      // says so meanwhile, and its «Ləğv et» keeps the command from it (S-120).
      const starting = targets.filter((card) => isStarting(card.data.session))
      if (starting.length) {
        toast(L(`${starting.map((card) => card.data.name).join(', ')} başlayır: əmr hazır olanda gedəcək`, `${starting.map((card) => card.data.name).join(', ')} starting: the command goes once ready`), 'info')
        const waiting = starting.map((card) => hold(card.data.session as string, card.data.name, text, 'start'))
        const until = Date.now() + START_MS
        while (Date.now() < until && starting.some((card, i) => isHeld(waiting[i]) && isStarting(card.data.session))) {
          await sleep(250)
          poll.current()
        }
        const mine = new Set(waiting.map((item) => item.id))
        const kept = new Set(take((item) => !mine.has(item.id)).map((item) => item.session))
        const dropped = starting.filter((card) => !kept.has(card.data.session as string))
        if (dropped.length) {
          targets = targets.filter((card) => !dropped.includes(card))
          toast(L(`${dropped.map((card) => card.data.name).join(', ')}: əmr ləğv olundu`, `${dropped.map((card) => card.data.name).join(', ')}: the command was cancelled`), 'info')
          if (targets.length === 0) return false
        }
      }
      const reached = targets.filter((card) => isLive(card.data.session))
      if (reached.length === 0) {
        toast(L('Göndərmək üçün işləyən agent yoxdur', 'No running agent to send to'))
        return false
      }
      // One asking the person a question gets it once the question is over (P-43).
      // A reply like «1» or «y» answers the question and goes straight in.
      const asking = isAnswer(text) ? [] : reached.filter((card) => liveOf(card.data.session) === 'waiting')
      for (const card of asking) hold(card.data.session as string, card.data.name, text)
      if (asking.length) {
        const minutes = Math.max(1, Math.round(holdMs() / 60_000))
        toast(
          L(
            `${asking.map((card) => card.data.name).join(', ')} sual verir: əmr cavabdan sonra gedəcək (${minutes} dəqiqəyə qədər gözləyir)`,
            `${asking.map((card) => card.data.name).join(', ')} is asking: the command goes after the answer (waits up to ${minutes} min)`,
          ),
          'info',
          5000,
        )
      }
      const live = reached.filter((card) => !asking.includes(card))
      if (live.length === 0) return true
      // A light runs from the orchestrator along each wire the command takes.
      const b = boardRef.current
      const ends = new Set(live.flatMap((card) => (card.parentId ? [card.id, card.parentId] : [card.id])))
      const hubs = new Set(b.nodes.filter(isOrchestrator).map((o) => o.id))
      pulse(
        b.edges
          .filter((e) => isWire(e) && !e.className)
          .filter((e) => (hubs.has(e.source) && ends.has(e.target)) || (hubs.has(e.target) && ends.has(e.source)))
          .filter((e) => !hubId || e.source === hubId || e.target === hubId)
          .map((e) => e.id),
      )
      const results = await Promise.allSettled(
        live.map(async (card) => {
          const session = card.data.session as string
          assign(session)
          await api.input(session, text, false)
          await sleep(ENTER_DELAY_MS)
          await api.input(session, '', true)
          if (card.data.agent !== 'shell') addToChat(card.id, { kind: 'in', who: L('Sən', 'You'), text })
        }),
      )
      const failed = results.filter((r) => r.status === 'rejected').length
      const skipped = targets.length - reached.length
      const who = live.length === 1 ? live[0].data.name : L(`${live.length - failed} agent`, `${live.length - failed} agents`)
      toast(
        L(
          `${live.length === 1 ? `${who}-ə` : `${who}ə`} göndərildi${skipped ? ` · ${skipped} işləmir` : ''}${failed ? ` · ${failed} xəta` : ''}`,
          `Sent to ${who}${skipped ? ` · ${skipped} not running` : ''}${failed ? ` · ${failed} failed` : ''}`,
        ),
        failed ? 'error' : 'info',
      )
      if (failed < live.length && live.some((card) => card.data.main)) noteMainCommand()
      return failed < live.length
    },
    [canWriteCard, isLive, isStarting, toast],
  )

  /** P-25: a note's facts go only to the consoles picked on the board, never by themselves. */
  const pushFacts = useCallback(async (text: string): Promise<string> => {
    const b = boardRef.current
    const picked = b.nodes.filter(isTerminal).filter((n) => n.selected && n.data.tab === b.meta.active)
    if (picked.length === 0) return L('Əvvəl lövhədə göndəriləcək konsolları seç (bir neçəsi üçün Shift ilə).', 'Select the consoles to send to on the board first (Shift for several).')
    return (await send(picked, text)) ? '' : L('Seçilmiş konsollardan heç biri işləmir.', 'None of the selected consoles is running.')
  }, [send])

  const signalAll = useCallback(
    async (signal: 'STOP' | 'CONT') => {
      const b = boardRef.current
      const here = b.nodes
        .filter(isTerminal)
        .filter((n) => n.data.tab === b.meta.active)
        .map((n) => n.data.session)
        .filter(isLive)
      if (here.length === 0) {
        toast(L('Bu workspace-də işləyən proses yoxdur', 'No running process in this workspace'), 'info')
        return
      }
      const results = await Promise.allSettled(here.map((session) => api.signal(session, signal)))
      const done = here.filter((_, i) => results[i].status === 'fulfilled')
      update((x) => ({
        ...x,
        meta: {
          ...x.meta,
          paused: signal === 'STOP' ? [...new Set([...x.meta.paused, ...done])] : x.meta.paused.filter((s) => !done.includes(s)),
        },
      }))
      toast(signal === 'STOP' ? L(`${done.length} proses dayandırıldı`, `${done.length} paused`) : L(`${done.length} proses davam edir`, `${done.length} resumed`), 'info')
    },
    [isLive, toast, update],
  )

  /** Ends every live process in the workspace; the cards stay, ready to restart. */
  const killAll = useCallback(async () => {
    const b = boardRef.current
    const here = b.nodes.filter(isTerminal).filter((n) => n.data.tab === b.meta.active && isLive(n.data.session))
    if (here.length === 0) {
      toast(L('Bu workspace-də işləyən proses yoxdur', 'No running process in this workspace'), 'info')
      return
    }
    await Promise.allSettled(here.map((card) => api.close(card.data.session as string)))
    const ended = new Set(here.map((card) => card.data.session))
    update((x) => ({
      ...x,
      meta: { ...x.meta, paused: x.meta.paused.filter((p) => !ended.has(p)) },
      nodes: x.nodes.map((n) => (isTerminal(n) && ended.has(n.data.session) ? { ...n, data: { ...n.data, session: null } } : n)),
    }))
    poll.current()
    toast(L(`${here.length} proses bitirildi`, `${here.length} ended`), 'info')
  }, [isLive, toast, update])

  // `@ad handoff …` is carried out further down, where its helpers are.
  const handoffRef = useRef<(from: TerminalNode, agent: AgentId) => Promise<boolean>>(async () => false)

  // «Bunu nəzərdə tuturdun?» above the bar for a mistyped name (P-44).
  const [guess, setGuess] = useState<Guess | null>(null)

  const execute = useCallback(
    async (text: string, orchestratorId?: string, asWritten = false): Promise<boolean> => {
      const b = boardRef.current
      const command = parseCommand(text, b.nodes.filter(isTerminal), { noGuess: asWritten })
      switch (command.kind) {
        case 'error':
          toast(command.message)
          return false
        case 'guess':
          // The orchestrator card has no place for the question: it says it.
          if (orchestratorId) toast(command.message)
          else setGuess({ said: command.said, choices: command.choices.map(({ name, fixed }) => ({ name, fixed })), text: text.trim(), bare: command.bare })
          return false
        case 'spawn': {
          const made: string[] = []
          for (let i = 0; i < command.count; i++) {
            const card = await spawn(command.agent)
            if (!card) break
            made.push(card.id)
            // Typed into an orchestrator: the new card answers to it.
            if (orchestratorId) addWire(orchestratorId, card.id)
          }
          const last = made.at(-1)
          // The orchestrator stays in view with what it spawned.
          if (last) reveal(last, orchestratorId ? [orchestratorId, ...made] : made)
          return made.length === command.count
        }
        case 'mention':
          return send([command.target], command.text)
        case 'handoff':
          return handoffRef.current(command.from, command.agent)
        case 'all':
          return send(
            b.nodes.filter(isTerminal).filter((n) => n.data.tab === b.meta.active),
            command.text,
          )
        case 'pause':
        case 'resume': {
          const { session, name } = command.target.data
          if (!isLive(session)) {
            toast(L(`${name} işləmir`, `${name} is not running`))
            return false
          }
          const stop = command.kind === 'pause'
          try {
            await api.signal(session, stop ? 'STOP' : 'CONT')
          } catch (error) {
            toast(`${name}: ${describe(error)}`)
            return false
          }
          update((x) => ({
            ...x,
            meta: { ...x.meta, paused: stop ? [...new Set([...x.meta.paused, session])] : x.meta.paused.filter((p) => p !== session) },
          }))
          toast(stop ? L(`${name} dayandırıldı`, `${name} paused`) : L(`${name} davam edir`, `${name} resumed`), 'info')
          return true
        }
        case 'kill': {
          const card = command.target
          const armed = killArmed.current
          // The first Enter only asks; the text stays in the field for the second.
          if (!armed || armed.id !== card.id || performance.now() > armed.until) {
            killArmed.current = { id: card.id, until: performance.now() + KILL_CONFIRM_MS }
            toast(L(`«${card.data.name}» prosesi bitəcək. Təsdiq üçün yenidən Enter bas`, `«${card.data.name}» will end. Press Enter again to confirm`), 'info', KILL_CONFIRM_MS)
            return false
          }
          killArmed.current = null
          const session = card.data.session
          if (session && sessionsRef.current.has(session)) await api.close(session).catch(() => undefined)
          unpause(session)
          patchData(card.id, { session: null })
          poll.current()
          toast(L(`${card.data.name} dayandırıldı`, `${card.data.name} stopped`), 'info')
          return true
        }
        case 'pauseAll':
        case 'resumeAll':
          await signalAll(command.kind === 'pauseAll' ? 'STOP' : 'CONT')
          return true
        case 'killAll': {
          const armed = killArmed.current
          if (!armed || armed.id !== '*' || performance.now() > armed.until) {
            killArmed.current = { id: '*', until: performance.now() + KILL_CONFIRM_MS }
            toast(L('Bu workspace-dəki bütün proseslər bitəcək. Təsdiq üçün yenidən Enter bas', 'Every process in this workspace will end. Press Enter again to confirm'), 'info', KILL_CONFIRM_MS)
            return false
          }
          killArmed.current = null
          await killAll()
          return true
        }
        case 'status':
        case 'finished': {
          const known = { sessions: sessionsRef.current, sessionsKnown: true, paused: new Set(b.meta.paused) }
          const cards = b.nodes
            .filter(isTerminal)
            .filter((n) => n.data.tab === b.meta.active)
            .map((card) => {
              const { session } = card.data
              return { card, phase: withLive(sessionPhase(session, known), session ? liveOf(session) : null) }
            })
          if (cards.length === 0) {
            toast(L('Bu workspace-də kart yoxdur', 'No cards in this workspace'), 'info')
            return true
          }
          const named = (phase: Phase) => cards.filter((c) => c.phase === phase).map((c) => c.card.data.name)
          if (command.kind === 'status') {
            const parts = (['waiting', 'running', 'ready', 'paused', 'exited', 'gone'] as const).flatMap((phase) => {
              const names = named(phase)
              return names.length ? [`${phaseLabel(phase).toLocaleLowerCase(lang)}: ${names.join(', ')}`] : []
            })
            toast(`${L(`${cards.length} kart`, `${cards.length} ${cards.length === 1 ? 'card' : 'cards'}`)} · ${parts.join(' · ')}`, 'info', 8000)
            return true
          }
          const ready = named('ready')
          const ended = cards
            .filter((c) => c.phase === 'exited')
            .map((c) => {
              const code = c.card.data.session ? sessionsRef.current.get(c.card.data.session)?.exit_code : null
              return code === null || code === undefined ? c.card.data.name : L(`${c.card.data.name} (kod ${code})`, `${c.card.data.name} (code ${code})`)
            })
          const busy = named('running').length + named('waiting').length
          const said = [ready.length ? `${L('Hazır', 'Ready')}: ${ready.join(', ')}` : '', ended.length ? `${L('Bitib', 'Ended')}: ${ended.join(', ')}` : '']
            .filter(Boolean)
            .join(' · ')
          toast(said || L(`Hələ heç kim bitirməyib${busy ? ` · ${busy} işləyir` : ''}`, `Nobody has finished yet${busy ? ` · ${busy} working` : ''}`), 'info', 8000)
          return true
        }
        case 'broadcast': {
          const tab = b.meta.active
          let targets: TerminalNode[]
          if (orchestratorId) {
            targets = wiredTo(orchestratorId)
          } else {
            // The bar is Main's (T-203): the text goes to the workspace's main agent,
            // whichever card is picked or has the cursor; one is opened if there is
            // none (T-072). To one card: @name.
            const main = b.nodes.find((n): n is TerminalNode => isTerminal(n) && !!n.data.main && n.data.tab === tab)
            if (!main) return startMainRef.current(command.text)
            if (!isLive(main.data.session)) {
              toast(L(`«${main.data.name}» işləmir: kartında «Yenidən başlat» bas, sonra yenə yaz`, `«${main.data.name}» is not running: press «Restart» on its card, then write again`), 'info')
              reveal(main.id)
              return false
            }
            targets = [main]
          }
          if (targets.length === 0) {
            toast(orchestratorId ? L('Bu orkestratora heç bir agent bağlı deyil', 'No agent is wired to this orchestrator') : L('Kimə? Kart seç, orkestratora bağla və ya @ad yaz', 'To whom? Select a card, wire one to an orchestrator or write @name'), 'info')
            return false
          }
          return send(targets, command.text, orchestratorId)
        }
      }
    },
    [addWire, isLive, killAll, patchData, reveal, send, signalAll, spawn, toast, unpause, update, wiredTo],
  )

  /** Runs a command from the bar or an orchestrator; what went out is kept in the thread. */
  const run = useCallback(
    async (text: string, orchestratorId?: string, asWritten = false): Promise<boolean> => {
      if (!orchestratorId) setGuess(null)
      const ok = await execute(text, orchestratorId, asWritten)
      if (ok) {
        const hub = orchestratorId ? boardRef.current.nodes.find((n) => n.id === orchestratorId) : undefined
        addToThread({ kind: 'command', who: hub ? hub.data.name : L('Sən', 'You'), text: text.trim() })
      }
      return ok
    },
    [execute],
  )

  /**
   * A suggestion picked in the Thread (T-210) goes to the card that made it, as
   * plain text: an agent wrote it, so it is never read as a board command
   * («kill», «spawn 8», @name).
   */
  const sendSuggestion = useCallback(
    async (text: string, from?: string): Promise<boolean> => {
      const card = boardRef.current.nodes.find((n): n is TerminalNode => isTerminal(n) && n.id === from)
      if (!card) {
        toast(L('Bu təklifi verən kart artıq lövhədə yoxdur', 'The card that suggested this is no longer on the board'), 'info')
        return false
      }
      const ok = await send([card], text)
      if (ok) addToThread({ kind: 'command', who: L('Sən', 'You'), text: card.data.main ? text : `→ ${card.data.name}: ${text}` })
      return ok
    },
    [send, toast],
  )

  /**
   * A prompt written in the «Prompt» panel (T-218) goes to this workspace's
   * Main, or opens one with it. Always as plain text, never read as a board command.
   */
  const giveMain = useCallback(
    async (text: string): Promise<boolean> => {
      const b = boardRef.current
      const main = b.nodes.find((n): n is TerminalNode => isTerminal(n) && !!n.data.main && n.data.tab === b.meta.active)
      if (main && !isLive(main.data.session)) {
        toast(L(`«${main.data.name}» işləmir: kartında «Yenidən başlat» bas, sonra yenə göndər`, `«${main.data.name}» is not running: press «Restart» on its card, then send again`), 'info')
        reveal(main.id)
        return false
      }
      const ok = main ? await send([main], text) : await startMainRef.current(text)
      if (ok) addToThread({ kind: 'command', who: L('Sən', 'You'), text })
      return ok
    },
    [isLive, reveal, send, toast],
  )

  // The right side holds one panel at a time: the task board, the mission map or the layers.
  const [side, setSide] = useState<Side>(() => {
    const saved = window.localStorage.getItem('orch.side')
    if (saved === 'tasks' || saved === 'mission' || saved === 'layers' || saved === 'files' || saved === 'docs' || saved === 'notes' || saved === 'prompt' || saved === 'cron' || saved === 'github') return saved
    // Before the side panels shared one key, only the task board was remembered.
    return saved === null && stored('orch.tasksOpen', false) ? 'tasks' : null
  })
  useEffect(() => window.localStorage.setItem('orch.side', side ?? ''), [side])
  const toggleSide = useCallback((which: Exclude<Side, null>) => setSide((now) => (now === which ? null : which)), [])
  const tasksOpen = side === 'tasks'

  const closeSide = useCallback(() => setSide(null), [])
  // The file «Fayllar» shows when a card asks; a fresh object each time, so asking twice works.
  const [filesFocus, setFilesFocus] = useState<{ path: string } | null>(null)
  const openFile = useCallback((path: string) => {
    setSide('files')
    setFilesFocus({ path })
  }, [])

  /** Pins a project file to the board as a code card, in a free spot, and shows it. */
  const pinFile = useCallback(
    (path: string) => {
      const b = boardRef.current
      const tab = b.meta.active
      const node: CodeNode = {
        id: newId('c'),
        type: 'code',
        position: freeSlot(blocks(b.nodes, tab), CODE_DEFAULT.w, CODE_DEFAULT.h),
        width: CODE_DEFAULT.w,
        height: CODE_DEFAULT.h,
        dragHandle: '.card-drag',
        data: { kind: 'code', tab, name: path.split('/').pop() ?? path, file: path },
      }
      update((x) => ({ ...x, nodes: [...x.nodes, node] }))
      reveal(node.id)
    },
    [update, reveal],
  )

  /**
   * A workspace's repo on the board (D-024), in a free spot; the card already
   * there is shown instead of a second one. `repo` is empty for the
   * workspace's project, else the name of one of its other repos.
   */
  const addRepoCard = useCallback(
    (tab: string, repo: string, at?: { x: number; y: number }): RepoNode | null => {
      const b = boardRef.current
      const there = b.nodes.find((n): n is RepoNode => isRepo(n) && n.data.tab === tab && n.data.repo === repo)
      if (there) {
        if (tab === b.meta.active) reveal(there.id)
        return there
      }
      const t = b.meta.tabs.find((x) => x.id === tab)
      const address = repo ? t?.repos?.find((r) => r.name === repo)?.repo : t?.project?.repo
      if (!address) return null
      const node: RepoNode = {
        id: newId('r'),
        type: 'repo',
        position: at ?? freeSlot(blocks(b.nodes, tab), REPO_DEFAULT.w, REPO_DEFAULT.h),
        width: REPO_DEFAULT.w,
        height: REPO_DEFAULT.h,
        dragHandle: '.card-drag',
        data: { kind: 'repo', tab, repo, name: repo || repoName(address) },
      }
      update((x) => ({ ...x, nodes: [...x.nodes, node] }))
      if (tab === b.meta.active) reveal(node.id)
      return node
    },
    [update, reveal],
  )

  /** A file of a repo card's clone, pinned as a code card beside the repo card (D-024). */
  const pinRepoFile = useCallback(
    (cardId: string, path: string) => {
      const b = boardRef.current
      const card = b.nodes.find((n): n is RepoNode => n.id === cardId && isRepo(n))
      if (!card) return
      const tab = card.data.tab
      const there = b.nodes.find((n): n is CodeNode => isCode(n) && n.data.tab === tab && n.data.repo === card.data.repo && n.data.file === path)
      if (there) {
        reveal(there.id)
        return
      }
      const r = rectOf(card, b.nodes)
      const beside = { x: snap(r.x + r.w + GAP), y: snap(r.y) }
      const taken = blocks(b.nodes, tab)
      const clear = !taken.some((o) => beside.x < o.x + o.w && beside.x + CODE_DEFAULT.w > o.x && beside.y < o.y + o.h && beside.y + CODE_DEFAULT.h > o.y)
      const node: CodeNode = {
        id: newId('c'),
        type: 'code',
        position: clear ? beside : freeSlot(taken, CODE_DEFAULT.w, CODE_DEFAULT.h),
        width: CODE_DEFAULT.w,
        height: CODE_DEFAULT.h,
        dragHandle: '.card-drag',
        data: { kind: 'code', tab, name: path.split('/').pop() ?? path, file: path, repo: card.data.repo },
      }
      update((x) => ({ ...x, nodes: [...x.nodes, node] }))
      reveal(node.id)
    },
    [update, reveal],
  )

  const paused = useMemo(() => new Set(board.meta.paused), [board.meta.paused])

  const canWrite = useCallback(
    (sessionId: string | null, agentId: string): boolean => {
      if (me.mode !== 'server') return true
      const info = sessionId ? sessions.get(sessionId) : undefined
      if (!info?.owner || info.owner === me.name) return true
      if (me.role === 'root' && agentId !== 'shell') return true
      return grantedTo(board.nodes, sessionId, info.owner, me.name)
    },
    [me.mode, me.name, me.role, sessions, board.nodes],
  )

  // The computers new cards can open on (D-020): the person's runners, then helpers lent to them.
  const computers = useMemo<Computer[]>(
    () =>
      me.mode !== 'server'
        ? []
        : membersList.flatMap((m) =>
            m.runners
              .filter((r) => m.name === me.name || helpsMe(r, me.name))
              .map((r) => ({ id: r.id, host: r.host, owner: m.name, ownerDisplay: m.display || m.name, mine: m.name === me.name, agents: r.agents })),
          ).sort((a, b) => Number(b.mine) - Number(a.mine)),
    [me.mode, me.name, membersList],
  )
  computersRef.current = computers
  // The repos a new card can work in (T-190): the workspace's project, then its others; whether one's folder is set.
  const openTab = board.meta.tabs.find((t) => t.id === board.meta.active)
  const launchRepos = useMemo<LaunchRepo[]>(() => {
    if (me.mode !== 'server' || !openTab?.repos?.length) return []
    const main = { name: '', label: openTab.project ? repoName(openTab.project.repo) : L('əsas qovluq', 'main folder'), ready: !openTab.project || !!openTab.folders?.[me.name] }
    return [main, ...openTab.repos.map((r) => ({ name: r.name, label: r.name, ready: !!r.folders?.[me.name] }))]
  }, [me.mode, me.name, openTab])
  // Folders the launcher offers (T-164): the open project first, then recent ones.
  const folders = useMemo(() => {
    const list = [repos?.current?.path, ...(repos?.projects ?? []).map((p) => p.path)].filter((p): p is string => !!p)
    return [...new Set(list)].slice(0, 8)
  }, [repos])
  const boardApi = useMemo<BoardApi>(
    () => ({
      sessions,
      sessionsKnown,
      paused,
      shape,
      rename,
      setLayer,
      setGrants,
      setQuiet,
      setNote,
      setCaption,
      setWeb,
      openPreview: (cardId: string, url: string, follow?: boolean) => void openPreview(cardId, url, { follow }),
      openFile,
      restart: (id) => void restart(id),
      resume: (id) => void restart(id, true),
      restartWith: (id, opts) => void restart(id, false, opts),
      styleGroup,
      restartAs,
      duplicate: (id) => void duplicate(id),
      maximize,
      maximized,
      close: (id) => void close(id),
      ungroup,
      focus,
      removeWire,
      linking,
      linkingTab,
      setLinking,
      toggleLink,
      spawnFor: (id) => void spawnFor(id),
      nextAgentLabel: agentOf(lastAgent).label,
      orchestrate: (id, text) => run(text, id),
      refreshSessions: () => poll.current(),
      me,
      members: membersList,
      computers,
      canWrite,
    }),
    [sessions, sessionsKnown, paused, shape, rename, setLayer, setGrants, setQuiet, setNote, setCaption, setWeb, openPreview, openFile, styleGroup, restart, restartAs, duplicate, maximize, maximized, close, ungroup, focus, removeWire, linking, linkingTab, toggleLink, spawnFor, lastAgent, run, me, membersList, computers, canWrite],
  )

  // ── workspaces ───────────────────────────────────────────────
  const switchTab = useCallback(
    (id: string) => {
      const current = boardRef.current
      if (id === current.meta.active) return
      const viewport = flow.getViewport()
      update((b) => ({
        ...b,
        meta: {
          ...b.meta,
          active: id,
          tabs: b.meta.tabs.map((t) => (t.id === b.meta.active ? { ...t, viewport } : t)),
        },
        nodes: withVisibility(
          b.nodes.map((n) => ({ ...n, selected: false })),
          id,
        ),
      }))
      const target = boardRef.current.meta.tabs.find((t) => t.id === id)
      if (target?.viewport) void flow.setViewport(target.viewport)
      else fitAll()
    },
    [fitAll, flow, update],
  )

  const addTab = useCallback(() => {
    const numbers = boardRef.current.meta.tabs.map((t) => Number(/(\d+)$/.exec(t.name)?.[1] ?? 0))
    // Its own camera at 100%: without one, switchTab fitted nothing (the tab
    // is empty) and the new workspace kept the zoom of the last one (S-113).
    const tab = { id: newId('w'), name: `Workspace ${Math.max(0, ...numbers) + 1}`, viewport: { x: 0, y: 0, zoom: 1 } }
    update((b) => ({ ...b, meta: { ...b.meta, tabs: [...b.meta.tabs, tab] } }))
    switchTab(tab.id)
  }, [switchTab, update])

  const renameTab = useCallback(
    (id: string, name: string) =>
      update((b) => ({ ...b, meta: { ...b.meta, tabs: b.meta.tabs.map((t) => (t.id === id ? { ...t, name } : t)) } })),
    [update],
  )

  // Root or an admin shares a workspace with a person, or stops (T-163).
  // A workspace's shared project (D-020, T-167): its repo, and each person's folder for it.
  const [projectTab, setProjectTab] = useState<string | null>(null)

  const setTabProject = useCallback(
    (id: string, project: TabProject | null) =>
      update((b) => ({ ...b, meta: { ...b.meta, tabs: b.meta.tabs.map((t) => (t.id === id ? { ...t, project } : t)) } })),
    [update],
  )
  // Its other repos (T-190), and each person's folder for one of them.
  const setTabRepos = useCallback(
    (id: string, repos: TabRepo[] | null) =>
      update((b) => ({ ...b, meta: { ...b.meta, tabs: b.meta.tabs.map((t) => (t.id === id ? { ...t, repos } : t)) } })),
    [update],
  )
  // A repo from the GitHub panel is linked to the open workspace (D-023): its
  // project if it has none, else one of its other repos (T-190).
  /**
   * Links a GitHub repo to the open workspace: as its project if it has none,
   * else as another repo. Says which of the workspace's repos it is now
   * (empty: the project; else its name), or null without a workspace.
   */
  const linkRepo = useCallback(
    (fullName: string, quiet = false): string | null => {
      const tab = boardRef.current.meta.tabs.find((t) => t.id === boardRef.current.meta.active)
      if (!tab) return null
      const address = `git@github.com:${fullName}.git`
      const same = (repo?: string) => !!repo && new RegExp(`[:/]${fullName.replace(/\./g, '\\.')}(\\.git)?/?$`, 'i').test(repo.trim())
      const linked = same(tab.project?.repo) ? '' : (tab.repos ?? []).find((r) => same(r.repo))?.name
      if (linked !== undefined) {
        if (!quiet) toast(L(`${fullName} artıq «${tab.name}» workspace-inə bağlıdır`, `${fullName} is already linked to «${tab.name}»`), 'info')
        return linked
      }
      if (!tab.project?.repo) {
        setTabProject(tab.id, { repo: address })
        if (!quiet) toast(L(`${fullName} «${tab.name}»-in layihəsi oldu: layihə panelində qovluğunu klonla`, `${fullName} is now «${tab.name}»'s project: clone your folder in the project panel`), 'info')
        return ''
      }
      const taken = new Set((tab.repos ?? []).map((r) => r.name.toLowerCase()))
      const base = repoName(address).replace(/^\.+/, '').slice(0, 36) || 'repo'
      let name = base
      for (let i = 2; taken.has(name.toLowerCase()); i += 1) name = `${base}-${i}`
      setTabRepos(tab.id, [...(tab.repos ?? []), { name, repo: address }])
      if (!quiet) toast(L(`${fullName} «${tab.name}»-ə əlavə repo kimi bağlandı (${name})`, `${fullName} is linked to «${tab.name}» as another repo (${name})`), 'info')
      return name
    },
    [setTabProject, setTabRepos, toast],
  )

  const setTabRepoFolder = useCallback(
    (id: string, name: string, path: string | null) =>
      update((b) => ({
        ...b,
        meta: {
          ...b.meta,
          tabs: b.meta.tabs.map((t) => {
            if (t.id !== id) return t
            const repos = (t.repos ?? []).map((r) => {
              if (r.name !== name) return r
              const folders = { ...(r.folders ?? {}) }
              if (path) folders[me.name] = path
              else delete folders[me.name]
              return { ...r, folders }
            })
            return { ...t, repos }
          }),
        },
      })),
    [update, me.name],
  )
  const setTabFolder = useCallback(
    (id: string, path: string | null) =>
      update((b) => ({
        ...b,
        meta: {
          ...b.meta,
          tabs: b.meta.tabs.map((t) => {
            if (t.id !== id) return t
            const folders = { ...(t.folders ?? {}) }
            if (path) folders[me.name] = path
            else delete folders[me.name]
            return { ...t, folders }
          }),
        },
      })),
    [update, me.name],
  )

  // Clones under way or failed, by workspace and repo, for the repo cards (D-025).
  const [cloning, setCloning] = useState<Record<string, { busy: boolean; error?: string }>>({})
  const cloningRef = useRef(new Set<string>())
  /** Clones a workspace's repo to the person's own computer, under their home, and sets it as their folder (D-025). */
  const cloneRepo = useCallback(
    async (tabId: string, repo: string) => {
      const key = `${tabId}|${repo}`
      const tab = boardRef.current.meta.tabs.find((t) => t.id === tabId)
      const wanted = repo ? tab?.repos?.find((r) => r.name === repo) : tab?.project
      if (!wanted?.repo || cloningRef.current.has(key)) return
      const label = repo || repoName(wanted.repo)
      const failed = (error: string) => {
        setCloning((now) => ({ ...now, [key]: { busy: false, error } }))
        toast(L(`«${label}» klonlanmadı: ${error}`, `«${label}» was not cloned: ${error}`))
      }
      const runners = membersList.find((m) => m.name === me.name)?.runners ?? []
      const can = runners.filter((r) => r.features?.includes('clone') && r.home)
      const on = can.find((r) => r.id === computer) ?? can[0]
      if (!on?.home) return failed(L('kompüterin qoşulu deyil: pitwall-runner-i işə sal', 'your computer is not connected: start pitwall-runner'))
      cloningRef.current.add(key)
      setCloning((now) => ({ ...now, [key]: { busy: true } }))
      try {
        const done = await api.clone(wanted.repo, under(on.home, label), wanted.branch, on.id)
        if (repo) setTabRepoFolder(tabId, repo, done.path)
        else setTabFolder(tabId, done.path)
        setCloning(({ [key]: _done, ...rest }) => rest)
        toast(L(`«${label}» hazırdır: ${done.path}`, `«${label}» is ready: ${done.path}`), 'info')
      } catch (err) {
        failed(describe(err))
      } finally {
        cloningRef.current.delete(key)
      }
    },
    [membersList, me.name, computer, setTabFolder, setTabRepoFolder, toast],
  )

  /**
   * «Kanvaya qoy» in the GitHub panel (D-024, D-025): the repo is linked to
   * the open workspace, its card put on the board, and the repo cloned to
   * the person's computer if they have no folder for it.
   */
  const placeRepo = useCallback(
    (fullName: string) => {
      const key = linkRepo(fullName, true)
      if (key === null) return
      const active = boardRef.current.meta.active
      addRepoCard(active, key)
      const tab = boardRef.current.meta.tabs.find((t) => t.id === active)
      const mine = key ? tab?.repos?.find((r) => r.name === key)?.folders?.[me.name] : tab?.folders?.[me.name]
      if (!mine) void cloneRepo(active, key)
    },
    [linkRepo, addRepoCard, cloneRepo, me.name],
  )

  // What repo cards need beside the board API (D-024).
  const repoCardApi = useMemo<RepoCardApi>(
    () => ({
      repoOf: (tabId, repo) => {
        const tab = board.meta.tabs.find((t) => t.id === tabId)
        if (!tab) return undefined
        if (!repo) return tab.project?.repo ? { address: tab.project.repo, branch: tab.project.branch, folder: tab.folders?.[me.name] } : undefined
        const other = tab.repos?.find((r) => r.name === repo)
        return other ? { address: other.repo, branch: other.branch, folder: other.folders?.[me.name] } : undefined
      },
      pinFile: pinRepoFile,
      openProject: (tabId) => setProjectTab(tabId),
      clone: (tabId, repo) => void cloneRepo(tabId, repo),
      cloning: (tabId, repo) => cloning[`${tabId}|${repo}`],
      // The computer new cards open on, if it is one's own: a helper lent to one has no clone of one's own (T-199).
      runner: computer && computers.find((c) => c.id === computer)?.mine ? computer : undefined,
    }),
    [board.meta.tabs, me.name, pinRepoFile, computer, computers, cloneRepo, cloning],
  )

  const setTabMember = useCallback(
    (id: string, name: string, on: boolean) =>
      update((b) => ({
        ...b,
        meta: {
          ...b.meta,
          tabs: b.meta.tabs.map((t) => {
            if (t.id !== id) return t
            const members = (t.members ?? []).filter((m) => m !== name)
            if (!on && members.length === 0) return t
            return { ...t, members: on ? [...members, name] : members }
          }),
        },
      })),
    [update],
  )
  const invite = useMemo(
    () =>
      me.mode === 'server' && (me.role === 'root' || me.role === 'admin') && membersList.length > 0
        ? { people: membersList.map((m) => ({ name: m.name, display: m.display, role: m.role })), onToggle: setTabMember }
        : undefined,
    [me.mode, me.role, membersList, setTabMember],
  )

  const closeTab = useCallback(
    async (id: string) => {
      const current = boardRef.current
      if (current.meta.tabs.length < 2) return
      const index = current.meta.tabs.findIndex((t) => t.id === id)
      const neighbour = current.meta.tabs[index === 0 ? 1 : index - 1]
      if (current.meta.active === id) switchTab(neighbour.id)
      const doomed = current.nodes.filter(isTerminal).filter((n) => n.data.tab === id)
      update((b) => ({
        ...b,
        meta: { ...b.meta, tabs: b.meta.tabs.filter((t) => t.id !== id) },
        nodes: b.nodes.filter((n) => n.data.tab !== id),
      }))
      for (const node of doomed) {
        const session = node.data.session
        if (session && sessionsRef.current.has(session)) await api.close(session).catch(() => undefined)
      }
      poll.current()
    },
    [switchTab, update],
  )

  /**
   * Merges workspace `from` into `into`: its nodes move beside what is in
   * `into` (to the right, tops aligned), keeping their wires and groups;
   * `from` closes and `into` is shown. Ctrl+Z undoes it.
   */
  const mergeTab = useCallback(
    (from: string, into: string) => {
      const b = boardRef.current
      const source = b.meta.tabs.find((t) => t.id === from)
      const target = b.meta.tabs.find((t) => t.id === into)
      if (!source || !target || from === into) return
      oneUndoStep()
      const top = (tab: string) => b.nodes.filter((n) => n.data.tab === tab && !n.parentId).map((n) => rectOf(n, b.nodes))
      const moving = top(from)
      const staying = top(into)
      let dx = 0
      let dy = 0
      if (moving.length && staying.length) {
        const left = Math.min(...moving.map((r) => r.x))
        const right = Math.max(...staying.map((r) => r.x + r.w))
        dx = snap(right + 160 - left)
        dy = snap(Math.min(...staying.map((r) => r.y)) - Math.min(...moving.map((r) => r.y)))
      }
      const mergedMembers =
        source.members || target.members
          ? Array.from(new Set([...(target.members ?? []), ...(source.members ?? [])]))
          : undefined
      update((x) => ({
        ...x,
        nodes: withVisibility(
          x.nodes.map((n) => {
            if (n.data.tab !== from) return n
            const moved = { ...n, data: { ...n.data, tab: into } } as BoardNode
            return n.parentId ? moved : { ...moved, position: { x: n.position.x + dx, y: n.position.y + dy } }
          }),
          x.meta.active === from ? into : x.meta.active,
        ),
        meta: {
          ...x.meta,
          tabs: x.meta.tabs
            .filter((t) => t.id !== from)
            .map((t) => (t.id === into && mergedMembers ? { ...t, members: mergedMembers } : t)),
        },
      }))
      switchTab(into)
      toast(
        L(
          `«${source.name}» «${target.name}» ilə birləşdi${moving.length ? `: ${moving.length} element köçdü` : ''}. Ctrl+Z geri qaytarır.`,
          `«${source.name}» merged into «${target.name}»${moving.length ? `: ${moving.length} ${moving.length === 1 ? 'item' : 'items'} moved` : ''}. Ctrl+Z undoes it.`,
        ),
        'info',
        4000,
      )
      // After the switch has glided to the saved view of `into`.
      if (moving.length) window.setTimeout(fitAll, 360)
    },
    [fitAll, oneUndoStep, switchTab, toast, update],
  )

  // ── placing a new card ───────────────────────────────────────
  const [placing, setPlacing] = useState<Placeable | null>(null)
  const [ghost, setGhost] = useState<{ x: number; y: number } | null>(null)
  // The launcher's choices hold while its agent is being placed.
  useEffect(() => {
    if (placing !== launchRef.current?.agent) launchRef.current = null
  }, [placing])

  const pick = useCallback((what: Placeable) => {
    setPlacing((current) => (current === what ? null : what))
    setGhost(null)
  }, [])

  /**
   * Keeps pictures beside the board and puts them on it: at `at` (where they
   * were dropped), one below the other, or else in free spots. A picture is
   * at most 480 wide and keeps its proportions.
   */
  const addImages = useCallback(
    async (files: File[], at?: { x: number; y: number }) => {
      const pictures = files.filter((file) => file.type.startsWith('image/'))
      if (pictures.length === 0) {
        if (files.length) toast(L('Yalnız şəkil faylları (PNG, JPEG, GIF, WebP) lövhəyə qoyulur.', 'Only image files (PNG, JPEG, GIF, WebP) go on the board.'))
        return
      }
      let y = at?.y ?? 0
      const placed: string[] = []
      for (const picture of pictures) {
        try {
          const [{ file }, size] = await Promise.all([
            api.uploadImage(picture),
            createImageBitmap(picture).then((bitmap) => {
              const size = { w: bitmap.width, h: bitmap.height }
              bitmap.close()
              return size
            }),
          ])
          const w = Math.min(480, Math.max(60, size.w))
          const h = Math.max(40, Math.round((size.h / Math.max(1, size.w)) * w))
          const b = boardRef.current
          const tab = b.meta.active
          const node: ImageNode = {
            id: newId('p'),
            type: 'image',
            position: at ? { x: at.x, y } : freeSlot(blocks(b.nodes, tab), w, h),
            width: w,
            height: h,
            data: { kind: 'image', tab, name: L('Şəkil', 'Image'), file },
          }
          y += h + 24
          update((x) => ({ ...x, nodes: [...x.nodes, node] }))
          placed.push(node.id)
        } catch (error) {
          toast(L(`${picture.name} lövhəyə qoyulmadı: ${describe(error)}`, `${picture.name} did not go on the board: ${describe(error)}`))
        }
      }
      const last = placed.pop()
      if (last && !at) reveal(last, placed)
    },
    [update, toast, reveal],
  )

  // Pictures, text and links pasted with Ctrl+V go to the middle of the screen.
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if ((event.target as HTMLElement | null)?.closest?.('input, textarea, [contenteditable], .xterm')) return
      const files = [...(event.clipboardData?.files ?? [])].filter((file) => file.type.startsWith('image/'))
      window.clearTimeout(pasteTimer.current)
      const middle = flow.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
      const text = (event.clipboardData?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n').trim()
      if (files.length === 0 && text && text !== CLIP_MARK) {
        // Text copied elsewhere is newer than any nodes copied here (S-39):
        // a link opens as a web card, other text is a note, in the middle of the screen.
        event.preventDefault()
        // Its own undo step, even right after a command that groups its changes (a paste of nodes).
        oneUndoStep()
        const link = /^https?:\/\/\S+$/i.test(text) ? URL.parse(text) : null
        if (link) {
          addWeb({ x: snap(middle.x - WEB_DEFAULT.w / 2), y: snap(middle.y - WEB_DEFAULT.h / 2) }, { url: text, name: link.host })
          return
        }
        const variant: NoteKind = text.length > 240 || text.split('\n').length > 6 ? 'text' : 'sticky'
        const { w, h } = NOTE_DEFAULTS[variant]
        addNote(variant, { x: snap(middle.x - w / 2), y: snap(middle.y - h / 2) }, text)
        return
      }
      if (files.length === 0) {
        // No picture: the nodes copied on the board, if any (T-069).
        if (clip.current) {
          event.preventDefault()
          void pasteClip(clip.current)
        }
        return
      }
      event.preventDefault()
      void addImages(files, { x: snap(middle.x - 160), y: snap(middle.y - 100) })
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [addImages, addNote, addWeb, flow, oneUndoStep, pasteClip])

  // The pen draws strokes; the eraser rubs them out.
  const [pen, setPen] = useState<Pen>(storedPen)
  const addInk = useCallback(
    (points: { x: number; y: number }[], with_: Pen) => {
      const ink = inkFrom(points, with_.stroke)
      if (!ink) return
      const tab = boardRef.current.meta.active
      const node: InkNode = {
        id: newId('i'),
        type: 'ink',
        position: { x: ink.x, y: ink.y },
        width: ink.w,
        height: ink.h,
        data: { kind: 'ink', tab, name: L('Qələm', 'Pen'), points: ink.points, box: [ink.w, ink.h], tint: with_.tint, stroke: with_.stroke },
      }
      update((b) => ({ ...b, nodes: [...b.nodes, node] }))
    },
    [update],
  )

  // The arrow tool: a click on one node, then on another.
  const [arrowFrom, setArrowFrom] = useState<string | null>(null)
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null)
  useEffect(() => {
    if (placing !== 'arrow') setArrowFrom(null)
  }, [placing])

  const addArrow = useCallback(
    (source: string, target: string) =>
      update((b) =>
        b.edges.some((e) => e.type === 'arrow' && e.source === source && e.target === target)
          ? b
          : { ...b, edges: [...b.edges, { id: newId('a'), type: 'arrow', source, target, sourceHandle: 'r', targetHandle: 'l' }] },
      ),
    [update],
  )

  const onNodeClick = (event: ReactMouseEvent, node: BoardNode) => {
    if (placing !== 'arrow') return
    if (!arrowFrom) {
      setArrowFrom(node.id)
      return
    }
    if (node.id === arrowFrom) return
    addArrow(arrowFrom, node.id)
    setArrowFrom(null)
    if (!event.shiftKey) setPlacing(null)
  }

  // Single keys for the tools (T-081): never while typing in a terminal or a field.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.repeat) return
      if ((event.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable], .xterm')) return
      const key = event.key.toUpperCase()
      const tool: Placeable | null | undefined =
        key === TOOL_KEYS.select ? null : key === TOOL_KEYS.agent ? lastAgent : key === TOOL_KEYS.pen ? 'pen' : key === TOOL_KEYS.eraser ? 'eraser' : undefined
      if (key === TOOL_KEYS.mission) {
        event.preventDefault()
        toggleSide('mission')
        return
      }
      if (tool === undefined) return
      event.preventDefault()
      setPlacing(tool)
      setGhost(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lastAgent, toggleSide])

  useEffect(() => {
    if (!placing) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setPlacing(null)
        setGhost(null)
      }
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [placing])

  const ghostAt = (event: ReactMouseEvent) => {
    const point = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })
    return { x: snap(point.x - 28), y: snap(point.y - 18) }
  }

  const onPaneClick = (event: ReactMouseEvent) => {
    if (!placing) return
    if (placing === 'arrow') {
      // A click on empty board lets go of the start.
      setArrowFrom(null)
      return
    }
    void place(placing, ghostAt(event))
    if (!event.shiftKey) {
      setPlacing(null)
      setGhost(null)
    }
  }

  // ── right-click menus (T-074) ────────────────────────────────
  type Menu = { kind: 'pane'; x: number; y: number; at: { x: number; y: number } } | { kind: 'node'; x: number; y: number; ids: string[] }
  const [menu, setMenu] = useState<Menu | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])

  const onPaneContextMenu = (event: ReactMouseEvent | MouseEvent) => {
    event.preventDefault()
    setPlacing(null)
    setGhost(null)
    const point = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })
    setMenu({ kind: 'pane', x: event.clientX, y: event.clientY, at: { x: snap(point.x - 28), y: snap(point.y - 18) } })
  }

  /** On a node: it is picked (alone, unless it already was); a terminal keeps its own right click. */
  const onNodeContextMenu = (event: ReactMouseEvent, node: BoardNode) => {
    if ((event.target as HTMLElement | null)?.closest?.('.xterm, input, textarea, [contenteditable]')) return
    event.preventDefault()
    const b = boardRef.current
    const picked = b.nodes.filter((n) => n.selected && n.data.tab === b.meta.active)
    const ids = picked.some((n) => n.id === node.id) ? picked.map((n) => n.id) : [node.id]
    if (!picked.some((n) => n.id === node.id)) update((x) => ({ ...x, nodes: x.nodes.map((n) => (n.selected !== (n.id === node.id) ? { ...n, selected: n.id === node.id } : n)) }))
    setMenu({ kind: 'node', x: event.clientX, y: event.clientY, ids })
  }

  /** Brings the node (a group with its cards) over the others: last in the board's order. */
  const bringToFront = useCallback(
    (ids: string[]) =>
      update((b) => {
        const moving = new Set(ids)
        for (const n of b.nodes) if (n.parentId && moving.has(n.parentId)) moving.add(n.id)
        return { ...b, nodes: [...b.nodes.filter((n) => !moving.has(n.id)), ...b.nodes.filter((n) => moving.has(n.id))] }
      }),
    [update],
  )

  /** Makes the card the workspace's main agent; the one before stops being it (S-45). */
  const makeMain = useCallback(
    (id: string) => {
      const card = boardRef.current.nodes.find((n) => n.id === id)
      if (!card || !isTerminal(card)) return
      update((b) => ({
        ...b,
        nodes: b.nodes.map((n) => {
          if (!isTerminal(n) || n.data.tab !== card.data.tab) return n
          if (n.id === id) return { ...n, data: { ...n.data, main: true } }
          if (!n.data.main) return n
          const { main: _main, ...data } = n.data
          return { ...n, data }
        }),
      }))
      toast(L(`«${card.data.name}» indi Main-dir: əmr sətrinə yazılan tapşırıqlar ona gedir`, `«${card.data.name}» is now Main: tasks typed in the command bar go to it`), 'info')
    },
    [toast, update],
  )

  const onRing = (action: RingAction, files?: File[]) => {
    if (menu?.kind !== 'pane') return
    const at = menu.at
    setMenu(null)
    if (action === 'agent') void place(lastAgent, at)
    else if (action === 'note') void place('sticky', at)
    else if (action === 'shape') void place('rect', at)
    else if (action === 'web') void place('web', at)
    else if (action === 'image' && files) void addImages(files, at)
    else if (action === 'paste') void pasteClip(clip.current, at)
    else if (action === 'group') groupSelected()
  }

  const onNodeAction = (action: NodeAction) => {
    if (menu?.kind !== 'node') return
    const ids = menu.ids
    setMenu(null)
    if (action === 'duplicate') void pasteClip(clipOf())
    else if (action === 'copy') copySelected()
    else if (action === 'front') bringToFront(ids)
    else if (action === 'main') makeMain(ids[0])
    else if (action === 'delete') deleteSelected()
  }

  // ── chrome toggles ───────────────────────────────────────────
  const [minimap, setMinimap] = useState(() => stored('orch.minimap', false))
  const look = useTheme()

  // ── task board ───────────────────────────────────────────────
  const [tasks, setTasks] = useState<TasksState>({ kind: 'loading' })
  const tasksSig = useRef('')
  /** Reads the task list now, e.g. right after a review, instead of at the next tick. */
  const pollTasks = useRef<() => void>(() => {})
  useEffect(() => {
    let stopped = false
    let timer = 0
    const tick = async () => {
      try {
        const list = await api.tasks()
        if (stopped) return
        const sig = list.off ? 'off' : taskSignature(list.tasks) + '#' + list.problems.join('|')
        if (sig !== tasksSig.current) {
          tasksSig.current = sig
          setTasks(list.off ? { kind: 'off' } : { kind: 'ready', tasks: list.tasks, problems: list.problems })
        }
      } catch (error) {
        if (stopped) return
        tasksSig.current = ''
        setTasks(error instanceof ApiError && error.status === 404 ? { kind: 'off' } : { kind: 'error', message: describe(error) })
      }
      if (!stopped) timer = window.setTimeout(tick, tasksOpen ? TASKS_OPEN_MS : TASKS_CLOSED_MS)
    }
    void tick()
    pollTasks.current = () => {
      window.clearTimeout(timer)
      void tick()
    }
    const wake = () => document.visibilityState === 'visible' && (window.clearTimeout(timer), void tick())
    document.addEventListener('visibilitychange', wake)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [tasksOpen])
  const review = tasks.kind === 'ready' ? tasks.tasks.filter((t) => t.status === 'review').length : 0
  useEffect(() => window.localStorage.setItem('orch.agentsOpen', agentsOpen ? '1' : '0'), [agentsOpen])
  useEffect(() => window.localStorage.setItem('orch.yolo', yolo ? '1' : '0'), [yolo])
  useEffect(() => {
    openThread(board.meta.project)
    openChats(board.meta.project)
  }, [board.meta.project])
  useEffect(() => window.localStorage.setItem('orch.minimap', minimap ? '1' : '0'), [minimap])


  /** Moves nodes to `layout`'s places and sets its wire sides, as one undo step. */
  const applyLayout = useCallback(
    (layout: Layout) =>
      update((x) => ({
        ...x,
        nodes: x.nodes.map((n) => {
          const at = layout.positions.get(n.id)
          return at && (at.x !== n.position.x || at.y !== n.position.y) ? { ...n, position: at } : n
        }),
        edges: x.edges.map((e) => {
          const sides = layout.handles.get(e.id)
          return sides && (sides.sourceHandle !== e.sourceHandle || sides.targetHandle !== e.targetHandle) ? { ...e, ...sides } : e
        }),
      })),
    [update],
  )

  // «Səliqəyə sal»: each orchestrator in the middle of its team (team.ts).
  const tidyUp = useCallback(() => {
    const b = boardRef.current
    oneUndoStep()
    applyLayout(tidyTeams(b.nodes, b.edges, b.meta.active))
    window.setTimeout(fitAll, 60)
  }, [applyLayout, fitAll, oneUndoStep])

  // ── questions for the person (ask_human), under the bell ─────
  const [questions, setQuestions] = useState<Question[]>(storedQuestions)
  useEffect(() => {
    try {
      localStorage.setItem('orch.questions', JSON.stringify(questions))
    } catch {
      // Storage refused: the questions still show until a reload.
    }
  }, [questions])

  /** Types `text` into a session, then Enter a moment later (a TUI takes a quick Enter as part of a paste). */
  /** `from`: an agent's message to another agent (`send_message`); the server decides whether a workspace mate's agent takes it (D-019). */
  /**
   * `queue`: not the person's own typing (a message, a `[Pitwall]` note): the server types it, Enter included,
   * once nobody types there (T-186). Answers its place in that queue; 0: typed now.
   */
  const typeInto = useCallback(async (session: string, text: string, from?: string, queue = from !== undefined): Promise<number> => {
    const card = boardRef.current.nodes.filter(isTerminal).find((n) => n.data.session === session)
    if (card && !from && !canWriteCard(session, card.data.agent)) return 0
    assign(session)
    if (queue) return (await api.input(session, text, true, from, true))?.queued ?? 0
    await api.input(session, text, false, from)
    await sleep(ENTER_DELAY_MS)
    await api.input(session, '', true, from)
    return 0
  }, [canWriteCard])

  // Held commands (P-43): once a question has stayed gone for CLEAR_MS they
  // go, in the order they came; past their wait, or with their terminal
  // gone, they are dropped with a word.
  const heldNow = useHeld()
  const anyHeld = heldNow.length > 0
  useEffect(() => {
    if (!anyHeld) return
    const clearSince = new Map<string, number>()
    const timer = window.setInterval(() => {
      const now = Date.now()
      const wait = holdMs()
      // A card's start is waited for by `send` itself (S-120): not here.
      const gone = take((item) => item.why === 'start' || isLive(item.session))
      for (const item of gone) toast(L(`${item.name} bağlandı: gözləyən əmr ləğv olundu («${item.text}»)`, `${item.name} closed: the waiting command was dropped («${item.text}»)`), 'info')
      const late = take((item) => item.why === 'start' || now - item.at <= wait)
      for (const item of late) toast(L(`${item.name}: sual vaxtında bitmədi, gözləyən əmr ləğv olundu («${item.text}»)`, `${item.name}: the question was not answered in time, the waiting command was dropped («${item.text}»)`), 'error', 6000)
      for (const session of new Set(allHeld().filter((item) => item.why !== 'start').map((item) => item.session))) {
        const state = liveOf(session)
        if (state === 'waiting' || state === null) {
          clearSince.delete(session)
          continue
        }
        const since = clearSince.get(session)
        if (since === undefined) clearSince.set(session, now)
        else if (now - since >= CLEAR_MS) {
          clearSince.delete(session)
          const due = take((item) => item.session !== session || item.why === 'start')
          void (async () => {
            for (const item of due) {
              const sent = await typeInto(session, item.text).then(() => true, () => false)
              const card = boardRef.current.nodes.filter(isTerminal).find((n) => n.data.session === session)
              if (sent && card && card.data.agent !== 'shell') addToChat(card.id, { kind: 'in', who: L('Sən', 'You'), text: item.text })
            }
            const name = due[0]?.name ?? ''
            toast(L(`${name}-ə gözləyən ${due.length > 1 ? `${due.length} əmr` : 'əmr'} göndərildi`, `${due.length > 1 ? `${due.length} waiting commands` : 'The waiting command'} sent to ${name}`), 'info')
          })()
        }
      }
    }, 400)
    return () => window.clearInterval(timer)
  }, [anyHeld, isLive, toast, typeInto])

  const answerQuestion = useCallback(
    async (id: string, answer: string) => {
      const question = questions.find((q) => q.id === id)
      if (!question) return
      const card = boardRef.current.nodes.find((n) => n.id === question.card)
      // Just opened, the page may not know its sessions yet (T-176): ask the server once.
      if (card && isTerminal(card) && card.data.session && !sessionsRef.current.has(card.data.session)) {
        const list = await api.sessions().catch(() => null)
        const info = list?.find((s) => s.id === card.data.session)
        if (info) {
          // The ref at once (isLive reads it below), the state for the next render.
          sessionsRef.current = new Map(sessionsRef.current).set(info.id, info)
          setSessions((map) => new Map(map).set(info.id, info))
        }
      }
      if (!card || !isTerminal(card) || !isLive(card.data.session)) {
        toast(L(`«${question.name}» artıq işləmir: cavab çatmadı.`, `«${question.name}» is no longer running: the answer did not reach it.`))
        return
      }
      try {
        await typeInto(card.data.session as string, `[insan]: ${answer.replace(/\s*\n\s*/g, ' ⏎ ')}`)
      } catch (error) {
        toast(L(`Cavab göndərilmədi: ${describe(error)}`, `The answer was not sent: ${describe(error)}`))
        return
      }
      setQuestions((all) => all.filter((q) => q.id !== id))
      addToThread({ kind: 'command', who: L('Sən', 'You'), text: `→ ${card.data.name}: ${answer}` })
      addToChat(card.id, { kind: 'in', who: L('Sən', 'You'), text: answer })
    },
    [isLive, questions, toast, typeInto],
  )
  const dismissQuestion = useCallback((id: string) => setQuestions((all) => all.filter((q) => q.id !== id)), [])

  // ── board tools agents call (desk.ts) ────────────────────────
  /** Waits until a new agent has drawn its screen and gone quiet, then types `text` in. */
  const typeWhenReady = useCallback(
    async (session: string, text: string) => {
      const started = Date.now()
      for (;;) {
        await sleep(700)
        poll.current()
        const info = sessionsRef.current.get(session)
        if (info?.status === 'exited') return
        const waited = Date.now() - started
        if ((waited > 2500 && info && info.quiet_ms >= 1500) || waited > 25_000) break
      }
      await typeInto(session, text, undefined, true).catch(() => undefined)
    },
    [typeInto],
  )

  // The main agent (T-072): the CLI picked in the command bar (T-108, Claude
  // Code at first) without permission prompts, so it and the agents it starts
  // go on without asking; the person's task goes to it. It writes nothing to
  // the Thread: its only way in is `run` (bar → execute → broadcast), which
  // keeps the task there once, as written, when this returns true (T-212).
  const startMain = useCallback(
    async (task: string): Promise<boolean> => {
      const id = mainAgent()
      const entry = agentOf(id)
      if (!entry.found) {
        toast(
          L(
            `${entry.label} quraşdırılmayıb, Main açıla bilmir: əmr sətrinin solundakı «Main»dən başqa agent seç, kart seç və ya @ad yaz`,
            `${entry.label} is not installed, Main cannot open: pick another agent under «Main» left of the command bar, select a card or write @name`,
          ),
        )
        return false
      }
      toast(
        L(
          `Main açılır: ${entry.label}${entry.yolo ? ', icazə soruşmadan' : ''}. Tapşırığı hissələrə bölüb alt-agentlərə paylayacaq.`,
          `Main opens: ${entry.label}${entry.yolo ? ', without asking for permission' : ''}. It splits the task and hands the parts to sub-agents.`,
        ),
        'info',
        6000,
      )
      const card = await spawn(id, undefined, { name: 'Main', yolo: true })
      if (!card?.data.session) return false
      patchData(card.id, { main: true })
      noteMainCommand()
      window.setTimeout(() => reveal(card.id), 80)
      addToChat(card.id, { kind: 'in', who: L('Sən', 'You'), text: task.trim() })
      void typeWhenReady(card.data.session, mainBrief(task, id))
      return true
    },
    [patchData, reveal, spawn, toast, typeWhenReady],
  )
  startMainRef.current = startMain

  /**
   * A CLI picked for Main (T-108). A Main already in this workspace keeps its
   * CLI and keeps getting the tasks; the pick is for the next one.
   */
  const pickMain = useCallback(
    (id: AgentId) => {
      setMainAgent(id)
      const b = boardRef.current
      const main = b.nodes.find((n): n is TerminalNode => isTerminal(n) && !!n.data.main && n.data.tab === b.meta.active)
      if (!main || main.data.agent === id) return
      const was = agentOf(main.data.agent).label
      const now = agentOf(id).label
      toast(
        L(
          `Bu workspace-in Main-i artıq var: «${main.data.name}» (${was}), tapşırıqlar ona getməyə davam edir. ${now} yeni Main açılanda işləyəcək: indikini bağla və ya başqa workspace-də yaz.`,
          `This workspace already has a Main: «${main.data.name}» (${was}), and tasks keep going to it. ${now} is used when a new Main opens: close this one or write in another workspace.`,
        ),
        'info',
        8000,
      )
    },
    [toast],
  )
  const mainHere = board.nodes.find((n): n is TerminalNode => isTerminal(n) && !!n.data.main && n.data.tab === board.meta.active)
  const mood = useMainMood()

  useEffect(() => {
    const mainSession = mainHere?.data.session ? sessions.get(mainHere.data.session) : undefined
    const mainPaused = !!(mainHere?.data.session && board.meta.paused.includes(mainHere.data.session))
    const noTools = mainSession?.tools === 'no' || mainSession?.tools === 'off'
    const mainExitCode = mainSession?.status === 'exited' ? mainSession.exit_code : null
    const workers = mainHere
      ? board.nodes.filter((n): n is TerminalNode => isTerminal(n) && n.data.tab === board.meta.active && n.data.lead === mainHere.id)
      : []
    const exitedWorkers = workers.flatMap((w) => {
      const s = w.data.session ? sessions.get(w.data.session) : undefined
      return s?.status === 'exited' ? [{ id: w.id, exitCode: s.exit_code }] : []
    })
    syncMainBoard({
      mainId: mainHere?.id ?? null,
      paused: mainPaused,
      noTools,
      mainExitCode,
      exitedWorkers,
    })

    const running = workers.filter((w) => {
      const s = w.data.session ? sessions.get(w.data.session) : undefined
      return s?.status !== 'exited'
    })
    let status = ''
    if (questions.length === 1) status = L('Sual gözləyir', 'Waiting for answer')
    else if (questions.length > 1) status = L(`${questions.length} sual gözləyir`, `${questions.length} questions waiting`)
    else if (!mainHere) status = L('Main hələ işə düşməyib', 'Main is not running yet')
    else if (mainPaused) status = L('Main dayandırılıb', 'Main is paused')
    else if (noTools) status = L('Main alətlərə qoşulmayıb', 'Main has no tools')
    else if (running.length > 0) {
      const names = running.slice(0, 3).map((w) => w.data.name).join(', ')
      const more = running.length > 3 ? ` +${running.length - 3}` : ''
      status = L(
        `${running.length} agent işləyir: ${names}${more}`,
        `${running.length} ${running.length === 1 ? 'agent' : 'agents'} working: ${names}${more}`,
      )
    } else if (workers.length > 0) {
      const anyErr = exitedWorkers.some((w) => w.exitCode !== null && w.exitCode !== 0)
      status = anyErr ? L('Xəta ilə bitdi', 'Finished with error') : L('Hamısı bitdi', 'All done')
    } else if (mood === 'thinking') {
      status = L('Main düşünür…', 'Main is thinking…')
    } else if (mood === 'debug') {
      status = L('Main yoxlayır…', 'Main is checking…')
    } else {
      status = L('Main hazırdır', 'Main is ready')
    }
    syncThreadLive({
      status,
      questions,
      onAnswer: (id, answer) => void answerQuestion(id, answer),
      onDismiss: dismissQuestion,
    })
  }, [answerQuestion, board.meta.active, board.meta.paused, board.nodes, dismissQuestion, mainHere, mood, questions, sessions])

  /**
   * `@ad handoff <agent>`: the card is asked to write where its work stands
   * to a file; once the file is written and stops growing, a new agent starts
   * beside it, on its orchestrators, and is told to read it and go on.
   */
  const handoff = async (from: TerminalNode, agent: AgentId): Promise<boolean> => {
    const session = from.data.session
    if (!session || !isLive(session)) {
      toast(L(`«${from.data.name}» işləmir: işi ötürmək üçün işləyən agent lazımdır`, `«${from.data.name}» is not running: a handoff needs a running agent`))
      return false
    }
    const entry = agentOf(agent)
    if (!entry.found) {
      toast(L(`${entry.label} bu maşında quraşdırılmayıb`, `${entry.label} is not installed on this machine`))
      return false
    }
    const path = `${HANDOFF_DIR}/${handle(from.data.name)}-${Date.now().toString(36)}.md`
    await typeInto(
      session,
      L(
        `[Pitwall]: İşi ${entry.label}-ə ötürürük. Vəziyyəti ${path} faylına yaz: məqsəd, nə edildi, nə qalıb, toxunduğun fayllar, necə yoxlanır, açıq suallar. Yazıb bitirəndə başqa heç nə etmə.`,
        `[Pitwall]: We are handing the work to ${entry.label}. Write the state to ${path}: the goal, what was done, what is left, the files you touched, how to check it, open questions. Do nothing else once it is written.`,
      ),
    )
    toast(L(`«${from.data.name}» vəziyyəti ${path}-ə yazır; yazan kimi ${entry.label} davam edəcək`, `«${from.data.name}» is writing the state to ${path}; ${entry.label} goes on as soon as it is written`), 'info')
    addToThread({ kind: 'command', who: L('Sən', 'You'), text: `handoff: ${from.data.name} → ${entry.label} (${path})` })
    void (async () => {
      // The file is ready when two looks in a row find it the same size.
      const deadline = Date.now() + (Number(window.localStorage.getItem('orch.handoffWaitMs')) || HANDOFF_WAIT_MS)
      let seen = -1
      let ready = false
      while (!ready && Date.now() < deadline) {
        await sleep(HANDOFF_POLL_MS)
        const size = await fileSize(path)
        ready = size > 0 && size === seen
        seen = size
      }
      if (!ready) {
        toast(L(`«${from.data.name}» ${path} faylını yazmadı: handoff dayandı`, `«${from.data.name}» did not write ${path}: the handoff stopped`))
        return
      }
      const b = boardRef.current
      const now = b.nodes.find((n) => n.id === from.id)
      const tab = now?.data.tab ?? from.data.tab
      // A role name goes on («Backend» → «Backend 2»); a plain «claude 1» gives way to the new agent's.
      const base = from.data.name.replace(/\s+\d+$/, '')
      const taken = new Set(b.nodes.map((n) => n.data.name))
      let name = knownAgent(base.toLowerCase()) ? nextName(b.nodes, agent) : ''
      for (let n = 2; !name; n++) if (!taken.has(`${base} ${n}`)) name = `${base} ${n}`
      const card = await spawn(agent, undefined, { tab, name, lead: from.data.lead, quiet: true }).catch(() => null)
      if (!card) {
        toast(L(`${entry.label} başlamadı: handoff faylı ${path}-dədir`, `${entry.label} did not start: the handoff file is ${path}`))
        return
      }
      const hubs = hubsOf(from.id, boardRef.current.nodes, boardRef.current.edges)
      for (const hub of hubs) addWire(hub.id, card.id, 'r', 'l')
      // On a team the new card takes its place beside the orchestrator.
      const now2 = boardRef.current
      const hubNow = hubs[0] && now2.nodes.find((n) => n.id === hubs[0].id)
      if (hubNow && isOrchestrator(hubNow)) applyLayout(teamLayout(hubNow, now2.nodes, now2.edges))
      if (card.data.session) void typeWhenReady(
          card.data.session,
          L(
            `«${from.data.name}» işini sənə ötürdü. ${path} faylını oxu və işi oradan davam etdir.`,
            `«${from.data.name}» handed its work to you. Read ${path} and go on from there.`,
          ),
        )
      if (tab === boardRef.current.meta.active) window.setTimeout(() => reveal(card.id, [from.id]), 80)
      toast(L(`«${card.data.name}» işi «${from.data.name}»-dan götürdü`, `«${card.data.name}» took over from «${from.data.name}»`), 'info')
      addToThread({ kind: 'report', who: card.data.name, text: L(`handoff götürüldü: ${path}`, `handoff taken: ${path}`) })
    })()
    return true
  }
  handoffRef.current = handoff

  const handleAsk = useCallback(
    async (ask: DeskAsk): Promise<string> => {
      const b = boardRef.current
      const terminals = b.nodes.filter(isTerminal)
      const running = (n: TerminalNode) => !!n.data.session && sessionsRef.current.get(n.data.session)?.status !== 'exited'
      // Which workspace a task tool's caller is in: by its session, or when all
      // its agent's cards are in one workspace. Never a guess between two.
      // A message an agent sent while this page was closed (T-179): only the Thread's line.
      if (ask.tool === 'thread_note') {
        const { from, to, text, at } = ask.args as Record<string, unknown>
        if (typeof from === 'string' && typeof to === 'string' && typeof text === 'string' && text.trim()) {
          addToThread({ kind: 'command', who: from, text: `→ ${to}: ${text.slice(0, 4000)}`, at: typeof at === 'number' ? at : undefined })
          // It names its cards only; a name two cards share is nobody's.
          const when = typeof at === 'number' ? at : undefined
          const only = (name: string) => {
            const named = terminals.filter((n) => n.data.name === name)
            return named.length === 1 ? named[0] : undefined
          }
          const [sender, receiver] = [only(from), only(to)]
          if (sender) addToChat(sender.id, { kind: 'out', who: to, text: text.slice(0, 4000), at: when })
          if (receiver) addToChat(receiver.id, { kind: 'in', who: from, text: text.slice(0, 4000), at: when })
        }
        return 'noted'
      }
      // A reply said while this page was closed (T-210): shown with its own time, even if its card is gone since.
      const reply = (card: TerminalNode | undefined, at?: number) => {
        const words = typeof ask.args.text === 'string' ? ask.args.text.trim().slice(0, 4000) : ''
        if (!words) throw new Refused('the reply is empty')
        const raw: unknown[] = Array.isArray(ask.args.suggestions) ? ask.args.suggestions : []
        const suggestions = raw.filter((s): s is string => typeof s === 'string' && !!s.trim()).map((s) => s.replace(/\s+/g, ' ').trim().slice(0, 200)).slice(0, 4)
        const who = card?.data.name ?? ask.agent
        addToThread({ kind: 'reply', who, text: words, suggestions: suggestions.length ? suggestions : undefined, card: card?.id, at })
        if (card) {
          addToChat(card.id, { kind: 'reply', text: words, at })
          if (at === undefined) showBubble(card.id, words)
        }
        toast(`${who}: ${words.length > 160 ? `${words.slice(0, 160)}…` : words}`, 'info', 6000)
        return 'The person sees it in the Thread; a suggestion they pick is typed into your terminal as their command.'
      }
      if (ask.tool === 'reply' && typeof ask.args.at === 'number') {
        return reply(ask.session ? terminals.find((n) => n.data.session === ask.session) : undefined, ask.args.at)
      }
      if (ask.tool === 'workspace') {
        const own = ask.session ? terminals.find((n) => n.data.session === ask.session) : undefined
        if (own) return own.data.tab
        const tabs = new Set(terminals.filter((n) => n.data.agent === ask.agent && running(n)).map((n) => n.data.tab))
        if (tabs.size === 1) return [...tabs][0]
        throw new Refused(tabs.size ? `${ask.agent} has cards in ${tabs.size} workspaces` : `no card of ${ask.agent} on the board`)
      }
      // The caller: by its session if its client said, else its agent's card (the busy one first).
      let me = ask.session ? terminals.find((n) => n.data.session === ask.session) : undefined
      if (!me) {
        const mine = terminals.filter((n) => n.data.agent === ask.agent && running(n))
        const here = mine.filter((n) => n.data.tab === b.meta.active)
        const pool = here.length ? here : mine
        me = pool.find((n) => liveOf(n.data.session) === 'working') ?? pool.find((n) => terminals.some((t) => t.data.lead === n.id)) ?? pool[0]
      }
      if (!me) throw new Refused(`no card of ${ask.agent} on the board: the board tools work for agents running in a terminal Pitwall started`)
      const caller = me
      const tab = caller.data.tab
      const tabName = b.meta.tabs.find((t) => t.id === tab)?.name ?? tab
      const args = ask.args
      const text = (key: string, max = 4000) => (typeof args[key] === 'string' ? (args[key] as string).trim().slice(0, max) : '')
      const target = (key: 'name' | 'to'): BoardNode => {
        const card = cardNamed(args[key], tab, b.nodes)
        if (!card) throw new Refused(`no card named «${String(args[key] ?? '')}» in workspace «${tabName}»; board_status lists them`)
        return card
      }
      const startable = () => agentIds().map(agentOf).filter((a) => a.found)
      const leadYolo = !!caller.data.main || !!(caller.data.session && sessionsRef.current.get(caller.data.session)?.yolo)
      // Repo cards wired to the caller or its team (D-024), with this person's folder of each.
      const person = meRef.current
      const wiredRepos = reposWiredTo(caller.id, b.nodes, b.edges).map((card) => {
        const t = b.meta.tabs.find((x) => x.id === card.data.tab)
        const other = card.data.repo ? t?.repos?.find((x) => x.name === card.data.repo) : undefined
        return {
          card,
          name: card.data.name,
          address: (card.data.repo ? other?.repo : t?.project?.repo) ?? '',
          branch: card.data.repo ? other?.branch : t?.project?.branch,
          folder: person.mode === 'server' ? (card.data.repo ? other?.folders?.[person.name] : t?.folders?.[person.name]) : undefined,
        }
      })
      if (caller.data.main && tab === b.meta.active) noteMainTool()

      switch (ask.tool) {
        case 'board_status':
          return describeBoard({ me: caller, nodes: b.nodes, edges: b.edges, tabName, sessions: sessionsRef.current, startable: startable(), yolo: yoloRef.current, leadYolo, repos: wiredRepos })

        case 'resolve': {
          const card = target('name')
          if (!isTerminal(card) || !card.data.session) throw new Refused(`«${card.data.name}» is not a terminal with a process`)
          if (caller.data.main && tab === b.meta.active) noteMainReadTerminal()
          return card.data.session
        }

        case 'spawn_agent': {
          const agent = text('agent', 24).toLowerCase()
          if (!knownAgent(agent)) throw new Refused(`unknown agent «${agent}»; can start: ${startable().map((a) => a.id).join(', ')}`)
          const entry = agentOf(agent)
          if (!entry.found) throw new Refused(`${entry.label} is not installed here (${entry.command ?? agent} is not on PATH)`)
          // The board's YOLO, or a lead that runs without prompts itself (the main agent).
          const allowed = yoloRef.current || leadYolo
          const wantYolo = typeof args.yolo === 'boolean' ? args.yolo : allowed
          const yolo = wantYolo && allowed && entry.yolo
          // Which repo's folder it starts in (D-024): the one named, else the one wired, else the project.
          const asked = text('repo', 80)
          const fold = (x: string) => x.trim().toLowerCase()
          const into = asked
            ? wiredRepos.find((r) => fold(r.name) === fold(asked) || fold(r.card.data.repo) === fold(asked) || (!r.card.data.repo && fold(repoName(r.address)) === fold(asked)))
            : wiredRepos.length === 1
              ? wiredRepos[0]
              : undefined
          if (!asked && wiredRepos.length > 1)
            throw new Refused(`several repo cards are wired to you (${wiredRepos.map((r) => `«${r.name}»`).join(', ')}): pass repo to say which one it starts in`)
          if (asked && !into)
            throw new Refused(
              wiredRepos.length
                ? `no repo card «${asked}» is wired to you; wired: ${wiredRepos.map((r) => `«${r.name}»`).join(', ')}`
                : `no repo card is wired to you: the person wires one to you on the board (board_status lists them)`,
            )
          if (into && person.mode === 'server' && !into.folder)
            throw new Refused(`«${into.name}» has no folder on this computer yet: the person clones it in the project panel, then you can start agents in it`)
          let hub = hubsOf(caller.id, b.nodes, b.edges)[0]
          if (!hub) {
            const at = rectOf(caller, b.nodes)
            const team = L(`${caller.data.name} komandası`, `${caller.data.name}'s team`)
            const name = b.nodes.some((n) => n.data.name === team) ? nextName(b.nodes, team) : team
            hub = addOrchestrator({ x: snap(at.x + at.w + TEAM_GAP), y: snap(at.y + at.h / 2 - ORCH_H / 2) }, tab, name)
            addWire(hub.id, caller.id, 'l', 'r')
          }
          const card = await spawn(agent, undefined, { tab, name: text('name', 40) || entry.label, lead: caller.id, yolo, quiet: true, ...(into?.card.data.repo ? { repo: into.card.data.repo } : {}) })
          if (!card) throw new Refused(`${entry.label} did not start`)
          if (caller.data.main && tab === b.meta.active) noteMainSpawn(card.id)
          addWire(hub.id, card.id, 'r', 'l')
          const now = boardRef.current
          const hubNow = now.nodes.find((n) => n.id === hub.id)
          if (hubNow && isOrchestrator(hubNow)) applyLayout(teamLayout(hubNow, now.nodes, now.edges))
          if (tab === boardRef.current.meta.active) window.setTimeout(() => reveal(card.id, [hub.id, caller.id]), 80)
          toast(L(`«${caller.data.name}» «${card.data.name}» agentini açdı${yolo ? ' · YOLO' : ''}`, `«${caller.data.name}» opened the agent «${card.data.name}»${yolo ? ' · YOLO' : ''}`), 'info')
          addToThread({ kind: 'command', who: caller.data.name, text: `spawn: ${card.data.name} (${entry.label}${yolo ? ', yolo' : ''})` })
          showBubble(caller.id, L(`«${card.data.name}» agentini açdım`, `I opened «${card.data.name}»`))
          const prompt = text('prompt')
          if (prompt && card.data.session) {
            if (agent !== 'shell') addToChat(card.id, { kind: 'in', who: caller.data.name, text: prompt })
            void typeWhenReady(card.data.session, prompt)
          }
          const notes = [
            prompt ? 'Your prompt is typed in once it is ready.' : 'Give it work with send_message.',
            wantYolo && !yolo ? (allowed ? `${entry.label} has no yolo flag, so it may ask before acting.` : 'YOLO is off at the board, so it asks before acting; its questions come to you.') : '',
          ]
          return `Started «${card.data.name}» (${entry.label}${yolo ? ', no permission prompts' : ''})${into ? ` in «${into.name}»${into.folder ? ` (${into.folder})` : ''}` : ''}, wired to orchestrator «${hub.data.name}». ${notes.join(' ')}`.trim()
        }

        case 'stop_agent': {
          const card = target('name')
          if (card.id === caller.id) throw new Refused('you cannot stop your own card')
          if (!isTerminal(card)) throw new Refused(`«${card.data.name}» is not an agent`)
          if (card.data.locked) throw new Refused(`the person locked «${card.data.name}»`)
          if (theirsRef.current(card)) throw new Refused(`«${card.data.name}» is another person's card: only they can close it`)
          await close(card.id)
          if (card.data.lead && tab === b.meta.active) noteWorkerDone(card.id)
          addToThread({ kind: 'command', who: caller.data.name, text: `stop: ${card.data.name}` })
          return `Stopped «${card.data.name}» and took its card off the board.`
        }

        case 'send_message': {
          const card = target('to')
          if (!isTerminal(card)) throw new Refused(`«${card.data.name}» is not an agent`)
          if (!mayTalk(caller, card, b.nodes, b.edges)) throw new Refused(`«${card.data.name}» is not wired to you: messages go along the flow (board_status says whom you may message)`)
          if (!running(card)) throw new Refused(`«${card.data.name}» has no running process`)
          const body = text('text').replace(/\s*\n\s*/g, ' ⏎ ')
          if (!body) throw new Refused('the message is empty')
          // The light runs along the wires of the orchestrator they share.
          const shared = hubsOf(caller.id, b.nodes, b.edges).filter((h) => hubsOf(card.id, b.nodes, b.edges).some((x) => x.id === h.id))
          const ends = new Set([caller.id, caller.parentId, card.id, card.parentId].filter(Boolean) as string[])
          pulse(b.edges.filter((e) => isWire(e) && shared.some((h) => h.id === e.source) && ends.has(e.target)).map((e) => e.id))
          const queued = await typeInto(card.data.session as string, `[${caller.data.name}]: ${body}`, caller.data.session ?? undefined, true)
          if (card.data.main && caller.data.lead === card.id && tab === b.meta.active) noteWorkerDone(caller.id)
          addToThread({ kind: 'command', who: caller.data.name, text: `→ ${card.data.name}: ${body}` })
          const words = text('text')
          addToChat(caller.id, { kind: 'out', who: card.data.name, text: words })
          addToChat(card.id, { kind: 'in', who: caller.data.name, text: words })
          const by = (n: TerminalNode) => (n.parentId ? [n.id, n.parentId] : [n.id])
          showBubble(caller.id, `→ ${card.data.name}: ${words}`)
          sendBubble(legsBetween(by(caller), by(card), shared.map((h) => h.id), b.edges.filter(isWire)), card.id, words, caller.data.name)
          // Its person is typing there: the server types it once they stop (T-186).
          if (queued) return `Queued for «${card.data.name}»: its person is typing there; it is typed once they stop (${queued} waiting).`
          return `Sent to «${card.data.name}».`
        }

        case 'open_web': {
          const url = text('url', 2000)
          const problem = webUrlProblem(url, window.location.origin)
          if (problem) throw new Refused(problem)
          // A page on its own computer (its dev server): a tab of its preview card (T-200).
          if (isLoopback(url)) {
            const shown = openPreview(caller.id, url, { name: text('name', 40) })
            if (!shown) throw new Refused(`${url} did not open`)
            addToThread({ kind: 'command', who: caller.data.name, text: `veb: ${url}` })
            return `Showing ${shortUrl(normalUrl(url) ?? url)} in «${shown.web.data.name}» on the board, tab ${shown.tab + 1}; your other local pages open there as tabs too.`
          }
          const at = rectOf(caller, b.nodes)
          const spot = freeSlot(blocks(b.nodes, tab).filter((r) => r.y + r.h > at.y - 1), WEB_DEFAULT.w, WEB_DEFAULT.h)
          const web = addWeb(spot, { tab, url, name: text('name', 40) || new URL(url).host })
          if (tab === boardRef.current.meta.active) window.setTimeout(() => reveal(web.id, [caller.id]), 80)
          addToThread({ kind: 'command', who: caller.data.name, text: `veb: ${url}` })
          return `Showing ${url} in «${web.data.name}» on the board.`
        }

        case 'reply':
          return reply(caller)

        case 'say': {
          const words = text('text', 200).replace(/\s+/g, ' ')
          if (!words) throw new Refused('there is nothing to say: the text is empty')
          showBubble(caller.id, words)
          addToChat(caller.id, { kind: 'say', text: words })
          addToThread({ kind: 'say', who: caller.data.name, text: words, card: caller.id })
          return 'shown on the board'
        }

        case 'ask_human': {
          const question = text('question', 1000)
          if (!question) throw new Refused('the question is empty')
          const raw: unknown[] = Array.isArray(args.options) ? args.options : []
          const options = raw.filter((o): o is string => typeof o === 'string' && !!o.trim()).map((o) => o.trim().slice(0, 80)).slice(0, 6)
          setQuestions((all) => [...all, { id: newId('q'), card: caller.id, name: caller.data.name, text: question, options, at: Date.now() }])
          addToChat(caller.id, { kind: 'ask', text: question })
          showBubble(caller.id, question)
          toast(L(`«${caller.data.name}» soruşur: ${question.slice(0, 120)}`, `«${caller.data.name}» asks: ${question.slice(0, 120)}`), 'info', 6000)
          return 'The person sees your question under the bell; their answer is typed into your terminal as `[insan]: …`. Carry on with what does not depend on it.'
        }

        default:
          throw new Refused(`unknown board tool ${ask.tool}`)
      }
    },
    [addOrchestrator, addWeb, addWire, applyLayout, close, openPreview, reveal, spawn, toast, typeInto, typeWhenReady],
  )
  useDesk(handleAsk, phase === 'ready')
  // After a deploy, a tab left open offers to reload (T-182).
  const newVersion = useNewVersion()

  // A worker waiting for an answer (a question, a permission) is reported to its lead once.
  const reported = useRef(new Set<string>())
  useEffect(() => {
    const timer = window.setInterval(() => {
      const b = boardRef.current
      for (const card of b.nodes.filter(isTerminal)) {
        if (!card.data.lead) continue
        const waiting = stateOf(card, sessionsRef.current) === 'waiting for input'
        if (!waiting) {
          reported.current.delete(card.id)
          continue
        }
        if (reported.current.has(card.id)) continue
        const lead = b.nodes.find((n) => n.id === card.data.lead)
        if (!lead || !isTerminal(lead) || !isLive(lead.data.session)) continue
        reported.current.add(card.id)
        const name = JSON.stringify(card.data.name)
        void typeInto(
          lead.data.session as string,
          L(
            `[Pitwall]: «${card.data.name}» səni gözləyir (sual və ya icazə). Ekranına bax: read_terminal {"name": ${name}}; cavab ver: send_message {"to": ${name}, "text": "…"}. Qərarı yalnız insan verə bilərsə ask_human.`,
            `[Pitwall]: «${card.data.name}» is waiting for you (a question or a permission). Look at its screen: read_terminal {"name": ${name}}; answer: send_message {"to": ${name}, "text": "…"}. If only a human can decide, ask_human.`,
          ),
          undefined,
          true,
        ).catch(() => reported.current.delete(card.id))
      }
    }, 1500)
    return () => window.clearInterval(timer)
  }, [isLive, typeInto])

  // Consoles that wait for the person (T-068). Cards of this workspace say so
  // themselves; those of the others are not shown, so the bottom of their
  // screen is read from the server while they are quiet.
  const [awayWaiting, setAwayWaiting] = useState<ReadonlySet<string>>(() => new Set())
  const lookRef = useRef<() => Promise<void>>(async () => {})
  useEffect(() => {
    let stopped = false
    const look = async () => {
      const b = boardRef.current
      const away = b.nodes.filter(isTerminal).filter((n) => n.data.tab !== b.meta.active && n.data.session)
      // Only a quiet screen is read; one printing now keeps what it was (a
      // card that just left the view redraws), an ended one is not waiting.
      const seen = new Map<string, boolean>()
      await Promise.all(
        away.map(async (card) => {
          const session = card.data.session as string
          const status = sessionsRef.current.get(session)?.status
          if (status !== 'idle') {
            if (status !== 'running') seen.set(card.id, false)
            return
          }
          try {
            const { text } = await api.screen(session, 40)
            const lines = text.split('\n').filter((line) => line.trim() !== '').slice(-8)
            seen.set(card.id, asksPerson(lines))
          } catch {
            seen.set(card.id, false)
          }
        }),
      )
      if (stopped) return
      setAwayWaiting((before) => {
        const found = new Set(away.map((card) => card.id).filter((id) => seen.get(id) ?? before.has(id)))
        return before.size === found.size && [...found].every((id) => before.has(id)) ? before : found
      })
    }
    lookRef.current = look
    void look()
    const timer = window.setInterval(() => void look(), 2000)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [])
  const hereCards = board.nodes.filter(isTerminal).filter((n) => n.data.tab === board.meta.active)
  const hereLives = useLives(hereCards.map((card) => card.data.session))
  // A card not yet attached (just shown) is taken as the server last saw it.
  const hereWaiting = hereCards.filter((card, i) => hereLives[i] === 'waiting' || (hereLives[i] === null && awayWaiting.has(card.id)))
  // On a workspace switch the cards left behind stop saying they wait: keep
  // what they said until the server's screen is read again (at once).
  const lastHere = useRef<{ tab: string; ids: string[] }>({ tab: '', ids: [] })
  useEffect(() => {
    const { tab, ids } = lastHere.current
    if (tab && tab !== board.meta.active && ids.length) setAwayWaiting((before) => new Set([...before, ...ids]))
    void lookRef.current()
  }, [board.meta.active])
  useEffect(() => {
    lastHere.current = { tab: board.meta.active, ids: hereWaiting.map((card) => card.id) }
  })
  const tabOrder = new Map(board.meta.tabs.map((t, i) => [t.id, i]))
  /** Waiting consoles, workspace by workspace, then top to bottom and left to right. */
  const waitingCards = board.nodes
    .filter(isTerminal)
    .filter((card) => (card.data.tab === board.meta.active ? hereWaiting.includes(card) : awayWaiting.has(card.id)))
    .sort(
      (a, b) =>
        (tabOrder.get(a.data.tab) ?? 0) - (tabOrder.get(b.data.tab) ?? 0) ||
        Math.round(a.position.y / 40) - Math.round(b.position.y / 40) ||
        a.position.x - b.position.x,
    )
  const waitingIds = waitingCards.map((card) => card.id)
  const waitingRef = useRef<string[]>([])
  waitingRef.current = waitingIds
  goWaitingRef.current = () => {
    const list = waitingRef.current
    if (list.length === 0) {
      toast(L('Səni gözləyən konsol yoxdur', 'No console is waiting for you'), 'info')
      return
    }
    const b = boardRef.current
    const picked = b.nodes.find((n) => n.selected && list.includes(n.id))
    const next = picked ? list[(list.indexOf(picked.id) + 1) % list.length] : list[0]
    const card = b.nodes.find((n) => n.id === next)
    if (!card) return
    if (card.data.tab !== b.meta.active) switchTab(card.data.tab)
    update((x) => ({ ...x, nodes: x.nodes.map((n) => (!!n.selected === (n.id === next) ? n : { ...n, selected: n.id === next })) }))
    reveal(next)
    // The cursor goes into its terminal, to answer at once: its chat makes room (D-026).
    if (isTerminal(card) && card.data.agent !== 'shell' && !card.data.face && !theirsRef.current(card)) pickFace(card.id, 'terminal')
    let tries = 30
    const focus = () => {
      const input = document.querySelector<HTMLTextAreaElement>(`.react-flow__node[data-id="${next}"] .xterm-helper-textarea`)
      if (input && !input.closest('[inert]')) input.focus()
      else if (tries-- > 0) window.requestAnimationFrame(focus)
    }
    window.requestAnimationFrame(focus)
  }

  // ── derived ──────────────────────────────────────────────────
  const active = board.meta.active
  const activeNodes = board.nodes.filter((n) => n.data.tab === active)
  // Owners on a team board (D-019, T-161): each person's colour, their nodes framed in it, other people's locked here.
  const team = me.mode === 'server'
  const seesAll = me.role === 'root' || me.role === 'admin'
  const sessionOwners = [...sessions].map(([id, info]) => `${id}=${info.owner ?? ''}`).join(',')
  const ownerOfSession = useMemo(() => new Map(sessionOwners ? sessionOwners.split(',').map((pair) => pair.split('=') as [string, string]) : []), [sessionOwners])
  const ownerOf = (node: BoardNode) => node.data.owner ?? (isTerminal(node) && node.data.session ? ownerOfSession.get(node.data.session) || undefined : undefined)
  theirsRef.current = (node) => {
    if (!team || seesAll) return false
    const owner = ownerOf(node)
    return !!owner && owner !== me.name
  }
  const flowNodes = useMemo(() => {
    const shown = placeGhosts(board.nodes, ghosts)
    if (!team) return shown
    return shown.map((node) => {
      const owner = node.data.owner ?? (isTerminal(node) && node.data.session ? ownerOfSession.get(node.data.session) || undefined : undefined)
      if (!owner) return node
      const person = membersList.find((m) => m.name === owner)
      const label = (person?.display || owner).replace(/["\\]/g, '')
      const other = owner !== me.name
      const theirs = other && !seesAll
      const className = [node.className, 'has-owner', other ? 'by-other' : '', theirs ? 'is-theirs' : ''].filter(Boolean).join(' ')
      const style = { ...node.style, '--owner': colorOf(owner, membersList), '--owner-name': `"${label}"` } as CSSProperties
      return theirs
        ? ({ ...node, className, style, draggable: false, deletable: false, data: { ...node.data, locked: true, theirs: true } } as BoardNode)
        : ({ ...node, className, style } as BoardNode)
    })
  }, [team, seesAll, board.nodes, ghosts, ownerOfSession, membersList, me.name])
  const tabs = board.meta.tabs.map((t) => ({
    id: t.id,
    name: t.name,
    members: t.members,
    people:
      team && (t.members?.length ?? 0) > 1
        ? (t.members ?? []).map((name) => ({ name, display: membersList.find((m) => m.name === name)?.display || name, color: colorOf(name, membersList) }))
        : undefined,
    count: board.nodes.filter((n) => isTerminal(n) && n.data.tab === t.id).length,
    waiting: waitingCards.filter((card) => card.data.tab === t.id).length,
    project:
      team && t.project
        ? (() => {
            const people = t.members ?? membersList.map((m) => m.name)
            return { name: repoName(t.project.repo), repo: t.project.repo, ready: people.filter((name) => t.folders?.[name]).length, total: people.length }
          })()
        : undefined,
  }))
  const live = [...sessions.values()].filter((s) => s.status !== 'exited').length
  const stopped = board.nodes.filter(isStopped).length
  const selected = activeNodes.filter((n) => isTerminal(n) && n.selected).length
  const ghostSize =
    placing === 'orchestrator'
      ? { w: ORCH_W, h: ORCH_H }
      : placing === 'web'
        ? WEB_DEFAULT
        : placing && isNoteKind(placing)
          ? NOTE_DEFAULTS[placing]
          : { w: CARD_W, h: CARD_H }
  const ghostOverlaps = ghost ? overlapsAny({ ...ghost, ...ghostSize }, blocks(board.nodes, active)) : false
  const activeTab = board.meta.tabs.find((t) => t.id === active)
  // Decided once, when the loaded board first shows.
  if (phase === 'ready' && fitOnMount.current === null) fitOnMount.current = !activeTab?.viewport

  if (phase === 'auth') {
    return <LoginScreen onSuccess={() => void load()} />
  }

  if (phase !== 'ready') {
    return (
      <div className="splash">
        <OrchMark />
        {phase === 'loading' ? (
          <p>{L('Lövhə yüklənir…', 'Loading the board…')}</p>
        ) : (
          <>
            <p>
              {L('Lövhəni oxumaq olmadı', 'Could not read the board')}: {loadError}
            </p>
            <p className="splash-hint">
              {L('İşləyirmi:', 'Is it running:')} <code>pitwall serve --local</code>?
            </p>
            <button type="button" className="button button-accent" onClick={() => void load()}>
              <RefreshCw size={13} /> {L('Yenidən cəhd et', 'Try again')}
            </button>
          </>
        )}
      </div>
    )
  }

  return (
    <BoardApiContext.Provider value={boardApi}>
      <RepoCardContext.Provider value={repoCardApi}>
      <ThreadWatcher cards={shape.terminals} sessions={sessions} sessionsKnown={sessionsKnown} paused={paused} />
      <div className={`app${placing ? ' is-placing' : ''}${linking ? ' is-linking' : ''}`}>
        {home && <HomeScreen listing={repos} serverMode={me.mode === 'server'} onOpen={openRepo} onClose={closeRepo} onBack={() => setHome(false)} />}
        {projectTab && team && board.meta.tabs.some((t) => t.id === projectTab) && (
          <ProjectPanel
            tab={board.meta.tabs.find((t) => t.id === projectTab)!}
            me={me}
            members={membersList}
            onProject={(project) => setTabProject(projectTab, project)}
            onFolder={(path) => setTabFolder(projectTab, path)}
            onRepos={(repos) => setTabRepos(projectTab, repos)}
            onRepoFolder={(name, path) => setTabRepoFolder(projectTab, name, path)}
            onCard={(repo) => {
              const tab = projectTab
              setProjectTab(null)
              addRepoCard(tab, repo)
            }}
            onClose={() => setProjectTab(null)}
          />
        )}
        {membersOpen && me.mode === 'server' && (
          <MembersPanel me={me} onClose={() => setMembersOpen(false)} onChanged={() => void api.members().then(setMembersList, () => {})} />
        )}
        {runnerPrompt !== null && (
          <div className="home" role="dialog" aria-label={L('Runner qoşulu deyil', 'Runner not connected')} data-testid="runner-connect-prompt">
            <div className="home-panel runner-prompt">
              <header className="home-head">
                <OrchMark />
                <div className="home-titles">
                  <h1 className="home-title">{L('Runner qoşulu deyil', 'Runner not connected')}</h1>
                  <p className="home-sub">{runnerPrompt}</p>
                </div>
                <button type="button" className="icon-button" onClick={() => setRunnerPrompt(null)} aria-label={L('Bağla', 'Close')}>
                  <X size={16} />
                </button>
              </header>
              <div className="members-runner-cmds">
                <div className="members-cmd-label">Linux / macOS:</div>
                <div className="members-cmd-row">
                  <code>{runnerCommand('linux')}</code>
                  <button
                    type="button"
                    className="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(runnerCommand('linux'))
                      setRunnerCopied('linux')
                      window.setTimeout(() => setRunnerCopied(null), 1800)
                    }}
                    data-testid="runner-copy-linux"
                  >
                    {runnerCopied === 'linux' ? L('Kopyalandı', 'Copied') : L('Kopyala', 'Copy')}
                  </button>
                </div>
                <div className="members-cmd-label">Windows:</div>
                <div className="members-cmd-row">
                  <code>{runnerCommand('windows')}</code>
                  <button
                    type="button"
                    className="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(runnerCommand('windows'))
                      setRunnerCopied('windows')
                      window.setTimeout(() => setRunnerCopied(null), 1800)
                    }}
                    data-testid="runner-copy-windows"
                  >
                    {runnerCopied === 'windows' ? L('Kopyalandı', 'Copied') : L('Kopyala', 'Copy')}
                  </button>
                </div>
                <a className="members-release-link" href="https://github.com/Kadimoff/pitwall/releases/latest" target="_blank" rel="noreferrer">
                  {L('pitwall-runner yüklə (GitHub Releases)', 'Download pitwall-runner (GitHub Releases)')}
                </a>
              </div>
            </div>
          </div>
        )}
        <TopBar
          project={board.meta.project}
          onProject={(project) => update((b) => ({ ...b, meta: { ...b.meta, project } }))}
          repo={repos?.current ?? undefined}
          repos={repos?.projects ?? []}
          onHome={showHome}
          onOpenRepo={(path) => void openRepo(path).catch((error) => toast(L(`Layihə açılmadı: ${describe(error)}`, `The project did not open: ${describe(error)}`)))}
          waiting={waitingIds.length}
          onWaiting={() => goWaitingRef.current()}
          tabs={tabs}
          active={active}
          onSwitch={switchTab}
          onAdd={addTab}
          onRename={renameTab}
          onClose={(id) => void closeTab(id)}
          onMerge={mergeTab}
          invite={invite}
          onTabProject={team ? setProjectTab : undefined}
          questions={questions}
          onAnswer={(id, answer) => void answerQuestion(id, answer)}
          onDismiss={dismissQuestion}
          me={me}
          onLogout={() => void logout()}
          onMembers={() => setMembersOpen(true)}
          live={live}
          serverOk={serverOk}
          stopped={stopped}
          onStartStopped={() => void startStopped()}
          yolo={yolo}
          onYolo={setYolo}
        />
        <main
          ref={canvasRef}
          className="canvas"
          onMouseMove={(event) => {
            if (placing === 'arrow') setPointer(flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }))
            else if (placing) setGhost(ghostAt(event))
          }}
          onMouseLeave={() => setGhost(null)}
        >
          <ReactFlow<BoardNode, Wire>
            nodes={flowNodes}
            edges={board.edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            isValidConnection={isValidConnection}
            connectionMode={ConnectionMode.Loose}
            connectionRadius={40 / radiusZoom}
            onConnectEnd={onConnectEnd}
            connectionLineStyle={{ stroke: 'var(--accent)', strokeWidth: 1.6 }}
            onNodeDrag={onNodeDrag}
            onPaneContextMenu={onPaneContextMenu}
            onNodeContextMenu={onNodeContextMenu}
            onSelectionContextMenu={(event, nodes) => {
              event.preventDefault()
              setMenu({ kind: 'node', x: event.clientX, y: event.clientY, ids: nodes.map((n) => n.id) })
            }}
            onNodeDragStart={onNodeDragStart}
            onNodeDragStop={onNodeDragStop}
            onPaneClick={onPaneClick}
            onNodeClick={onNodeClick}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes('Files')) return
              event.preventDefault()
              event.dataTransfer.dropEffect = 'copy'
            }}
            onDrop={(event) => {
              if (event.dataTransfer.files.length === 0) return
              event.preventDefault()
              const at = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY })
              void addImages([...event.dataTransfer.files], { x: snap(at.x), y: snap(at.y) })
            }}
            onInit={(instance) => {
              setBoardZoom(instance.getZoom())
              setRadiusZoom(instance.getZoom())
            }}
            onMove={(_, viewport) => setBoardZoom(viewport.zoom)}
            onMoveStart={(event) => {
              // The person moved the board: a maximized card is no longer the view.
              if (event && maximized) {
                beforeMaximize.current = null
                setMaximized(null)
              }
            }}
            onMoveEnd={(_, viewport) => {
              keepViewport(viewport)
              setRadiusZoom(viewport.zoom)
            }}
            defaultViewport={activeTab?.viewport}
            fitView={fitOnMount.current ?? false}
            fitViewOptions={initialFit}
            minZoom={BOARD_ZOOM.min}
            maxZoom={BOARD_ZOOM.max}
            panOnScroll
            zoomOnScroll={false}
            zoomOnPinch
            zoomOnDoubleClick={false}
            panOnDrag={[0, 1]}
            selectionKeyCode="Shift"
            multiSelectionKeyCode="Control"
            deleteKeyCode={null}
            snapToGrid
            snapGrid={[GRID, GRID]}
            nodeDragThreshold={3}
            attributionPosition="bottom-left"
          >
            <Background variant={BackgroundVariant.Dots} gap={22} size={1.3} color={look === 'light' ? '#cdc9bf' : '#2b2b31'} />
            {minimap && (
              <MiniMap
                pannable
                zoomable
                position="bottom-right"
                nodeColor={(node) => {
                  const n = node as BoardNode
                  return isTerminal(n) ? agentOf(n.data.agent).tint : isOrchestrator(n) ? '#ff7a45' : 'rgba(255, 122, 69, 0.12)'
                }}
                nodeBorderRadius={4}
                maskColor="rgba(9, 9, 11, 0.72)"
              />
            )}
            {placing === 'arrow' && arrowFrom && pointer && <ArrowDraft from={arrowFrom} to={pointer} />}
            <AlignGuides />
            {placing && placing !== 'arrow' && !isDrawTool(placing) && ghost && (
              <ViewportPortal>
                <div
                  className={`ghost${ghostOverlaps ? ' is-overlap' : ''}`}
                  style={{ transform: `translate(${ghost.x}px, ${ghost.y}px)`, width: ghostSize.w, height: ghostSize.h }}
                  data-testid="ghost"
                >
                  <span className="ghost-label">
                    {labelOf(placing)}
                    {placing !== 'orchestrator' && placing !== 'web' && !isNoteKind(placing) && ` · ${nextName(board.nodes, placing)}`}
                  </span>
                </div>
              </ViewportPortal>
            )}
            <LoopLayer cards={activeNodes.filter(isTerminal)} />
          </ReactFlow>
          {isDrawTool(placing) && (
            <InkLayer
              tool={placing}
              pen={pen}
              onPen={setPen}
              onTool={setPlacing}
              onStroke={addInk}
              onErase={(id) => {
                const node = boardRef.current.nodes.find((n) => n.id === id)
                if (node && !held(node)) void close(id)
              }}
            />
          )}

          <SpawnPanel
            placing={placing}
            open={agentsOpen}
            onOpen={setAgentsOpen}
            onPick={pick}
            onQuick={(what) => void place(what)}
            onImages={(files) => void addImages(files)}
            onSelect={() => {
              setPlacing(null)
              setGhost(null)
            }}
            lastAgent={lastAgent}
            computers={computers}
            computer={computer}
            onComputer={setComputer}
            onLaunch={launch}
            folders={folders}
            repos={launchRepos}
            serverMode={me.mode === 'server'}
            yolo={yolo}
          />
          <RightToolbar
            onFit={fitAll}
            onTidy={tidyUp}
            onAskClear={askClear}
            onClear={clearTab}
            minimap={minimap}
            onMinimap={() => setMinimap(!minimap)}
            side={side}
            onSide={toggleSide}
            review={review}
            tab={active}
            github
            local={me.mode !== 'server'}
          />
          {side === 'mission' && <MissionMap tab={active} onClose={closeSide} />}
          {side === 'layers' && <Layers tab={active} onClose={closeSide} />}
          {side === 'files' && <FilesPanel focus={filesFocus} onPin={pinFile} onClose={closeSide} />}
          {side === 'docs' && <DocsPanel onClose={closeSide} onPush={pushFacts} />}
          {side === 'notes' && <NotesPanel workspace={active} name={activeTab?.name ?? active} onClose={closeSide} />}
          {side === 'prompt' && me.mode !== 'server' && <PromptPanel onMain={giveMain} onClose={closeSide} />}
          {side === 'cron' && me.mode !== 'server' && <CronPanel workspace={active} tabs={board.meta.tabs} onClose={closeSide} />}
          {side === 'github' && (
            <GithubPanel onClose={closeSide} onLink={me.mode === 'server' ? (name) => void linkRepo(name) : null} onPlace={me.mode === 'server' ? placeRepo : null} workspace={activeTab?.name ?? active} />
          )}
          {tasksOpen && (
            <TasksPanel
              state={tasks}
              terminals={board.nodes.filter(isTerminal)}
              isLive={isLive}
              onClose={closeSide}
              tab={active}
              tabs={board.meta.tabs}
              onGive={(card, text) => send([card], text)}
              onDecided={(id, approved) => {
                pollTasks.current()
                toast(approved ? L(`${id} qəbul edildi`, `${id} approved`) : L(`${id} geri qaytarıldı`, `${id} sent back`), 'info')
              }}
              canDecide={me.mode !== 'server' || me.role === 'root' || me.role === 'admin'}
              onApprovedMany={(approved, failed) => {
                pollTasks.current()
                if (approved.length > 0) toast(L(`${approved.length} tapşırıq qəbul edildi`, `${approved.length} ${approved.length === 1 ? 'task' : 'tasks'} approved`), 'info')
                if (failed.length > 0) toast(L(`Qəbul olunmadı: ${failed.join('; ')}`, `Not approved: ${failed.join('; ')}`), 'error')
              }}
              onCancelled={(id) => {
                pollTasks.current()
                toast(L(`${id} ləğv edildi`, `${id} cancelled`), 'info')
              }}
            />
          )}
          <ZoomControls onFit={fitAll} />

          {placing && (
            <div className="hint" role="status" data-testid="placing-hint">
              <strong>{labelOf(placing)}</strong>
              {placing === 'arrow'
                ? arrowFrom
                  ? L(' — indi hədəf node-a klik et', ' — now click the target node')
                  : L(' — başlanğıc node-a klik et', ' — click the start node')
                : placing === 'pen'
                  ? L(' — lövhəyə çək', ' — draw on the board')
                  : placing === 'eraser'
                    ? L(' — silmək üçün xəttin üstündən keç', ' — pass over a line to erase it')
                    : L(' — yerləşdirmək üçün lövhəyə klik et', ' — click the board to place it')}
              <span className="hint-keys">{isDrawTool(placing) ? L('Esc: bitir', 'Esc: finish') : L('Shift+klik: bir neçə · Esc: ləğv', 'Shift+click: several · Esc: cancel')}</span>
            </div>
          )}
          {!placing && activeNodes.length === 0 && (
            // A right click on the welcome card is a right click on the board (T-074).
            <div style={{ display: 'contents' }} onContextMenu={onPaneContextMenu}>
              <EmptyState onQuick={(agent) => void place(agent)} />
            </div>
          )}
          <CommandBar
            handles={shape.handles}
            lastAgent={lastAgent}
            selected={selected}
            // A side panel is glass and reaches down to the bar: the hint showed through it (S-80).
            hint={side ? null : hint}
            onRun={(text) => run(text)}
            onSuggestion={sendSuggestion}
            guess={guess}
            onGuessSend={(fixed) => run(fixed)}
            onGuessAsWritten={(text) => run(text, undefined, true)}
            onGuessClose={() => setGuess(null)}
            project={board.meta.project}
            onNewTerminal={() => void place('shell')}
            onLaunch={(agents, mode, withHub) => void launchSet(agents, mode, withHub)}
            onGroup={groupSelected}
            onOrchestrator={() => void place('orchestrator')}
            onStopAll={() => void signalAll('STOP')}
            onContinueAll={() => void signalAll('CONT')}
            onKillAll={() => void killAll()}
            mainRunning={mainHere?.data.agent ?? null}
            onMainPick={pickMain}
          />
          {conflict && (
            <div className="board-conflict" role="alert" data-testid="board-conflict">
              <span>
                <strong>{L('Lövhə başqa tabda dəyişib.', 'The board changed in another tab.')}</strong>{' '}
                {L('Sənin son dəyişikliyin hələ saxlanmayıb.', 'Your last change is not saved yet.')}
              </span>
              <button type="button" className="button" onClick={() => void adopt().catch(() => undefined)} data-testid="conflict-reload">
                {L('Yenilə', 'Reload')}
              </button>
              <button type="button" className="button button-accent" onClick={() => void keepMine()} data-testid="conflict-mine">
                {L('Mənimkini saxla', 'Keep mine')}
              </button>
            </div>
          )}
          <Toasts toasts={toasts} onDismiss={(id) => setToasts((list) => list.filter((t) => t.id !== id))} />
          <RunnerBehind me={me} members={membersList} />
          {newVersion && (
            <button type="button" className="new-version" onClick={() => window.location.reload()} data-testid="new-version">
              {L('Pitwall yeniləndi · Yenilə', 'Pitwall was updated · Reload')}
            </button>
          )}
          {menu?.kind === 'pane' && (
            <RadialMenu
              x={menu.x}
              y={menu.y}
              agentLabel={agentOf(lastAgent).label}
              agentIcon={agentOf(lastAgent).icon}
              canPaste={!!clip.current}
              canGroup={board.nodes.some((n) => isTerminal(n) && n.selected && n.data.tab === board.meta.active)}
              onPick={onRing}
              onClose={closeMenu}
            />
          )}
          {menu?.kind === 'node' &&
            (() => {
              const picked = board.nodes.filter((n) => menu.ids.includes(n.id))
              const first = picked[0]
              if (!first) return null
              const live = picked.some((n) => isTerminal(n) && isLive(n.data.session))
              const one = picked.length === 1 && isTerminal(first) ? first : null
              return (
                <NodeMenu
                  x={menu.x}
                  y={menu.y}
                  name={picked.length === 1 ? first.data.name : `${picked.length} element`}
                  canDelete={!live && !picked.every((n) => held(n))}
                  canMain={!!one && one.data.agent !== 'shell'}
                  isMain={!!one?.data.main}
                  onPick={onNodeAction}
                  onClose={closeMenu}
                />
              )
            })()}
        </main>
      </div>
      </RepoCardContext.Provider>
    </BoardApiContext.Provider>
  )
}
