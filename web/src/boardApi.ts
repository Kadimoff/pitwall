import { createContext, useContext } from 'react'
import type { AgentId } from './agents'
import type { MeInfo, MemberInfo, SessionInfo } from './api'
import type { GroupNode, ImageNode, InkNode, NoteNode, OrchestratorNode, TerminalNode } from './board'
import type { Live } from './motion'
import { L, lang } from './i18n'

export type Phase = 'ready' | 'running' | 'waiting' | 'paused' | 'exited' | 'gone' | 'connecting'

export const PHASE_LABEL: Record<Phase, string> = {
  ready: L('hazır', 'ready'),
  running: L('işləyir', 'working'),
  waiting: L('səni gözləyir', 'waiting for you'),
  paused: L('dayandırılıb', 'paused'),
  exited: L('bitdi', 'ended'),
  gone: L('sessiya yoxdur', 'no session'),
  connecting: L('qoşulur', 'connecting'),
}

export const isAlive = (phase: Phase) => phase !== 'exited' && phase !== 'gone'

export type Wiring = {
  direct: TerminalNode[]
  groups: { group: GroupNode; members: TerminalNode[] }[]
}

/** Who belongs where: changes when cards, groups or wires change, not when they move. */
export type Shape = {
  members: ReadonlyMap<string, TerminalNode[]>
  wired: ReadonlyMap<string, Wiring>
  /** `@` names of every card, for suggestions. */
  handles: string[]
  /** Every terminal card and every group, in board order, for the «Bağla» lists. */
  terminals: TerminalNode[]
  groups: GroupNode[]
  orchestrators: OrchestratorNode[]
  notes: NoteNode[]
  inks: InkNode[]
  images: ImageNode[]
  webs: import('./board').WebNode[]
  codes: import('./board').CodeNode[]
}

/** What cards need from the board, without passing it through node data. */
export type BoardApi = {
  sessions: ReadonlyMap<string, SessionInfo>
  /** True once the session list has been read at least once. */
  sessionsKnown: boolean
  paused: ReadonlySet<string>
  shape: Shape
  rename: (nodeId: string, name: string) => void
  restart: (nodeId: string) => void
  /** Opens «Fayllar» at a project file. */
  openFile: (path: string) => void
  /** Changes a web tile's tabs or the tab it shows. */
  setWeb: (nodeId: string, patch: { urls?: string[]; active?: number }) => void
  /**
   * Shows a terminal's dev server page on the board (T-200): a tab of the
   * terminal's own web card, made beside it if there is none. `follow`: only
   * into a web card wired to it, a page it does not show yet, the camera
   * staying put (T-202).
   */
  openPreview: (cardId: string, url: string, follow?: boolean) => void
  /** Writes a caption on a picture; empty takes it away. */
  setCaption: (nodeId: string, caption: string) => void
  /** Changes a note's text, colour or size. */
  setNote: (nodeId: string, patch: { text?: string; tint?: string; size?: import('./board').NoteSize; grow?: number }) => void
  /** Hides or shows, locks or unlocks a node. */
  setLayer: (nodeId: string, patch: { off?: boolean; locked?: boolean }) => void
  /** Server mode: who may type into this card's terminal besides its owner (D-020). */
  setGrants: (nodeId: string, names: string[]) => void
  /** Server mode: «Mesaj qəbul etmirəm» on the owner's card (D-021). */
  setQuiet: (nodeId: string, on: boolean) => void
  /** Restarts an agent card continuing its last conversation in the folder. */
  resume: (nodeId: string) => void
  /** A group's colour and role; `undefined` clears one. */
  styleGroup: (groupId: string, patch: { tint?: string; role?: string }) => void
  /** Restarts the card with another CLI. */
  restartAs: (nodeId: string, agent: AgentId) => void
  /** Restarts the card with or without yolo, or on another computer (T-164). */
  restartWith: (nodeId: string, opts: { yolo?: boolean; runner?: string }) => void
  duplicate: (nodeId: string) => void
  /** Fills the screen with the card, or goes back if it already does. */
  maximize: (nodeId: string) => void
  maximized: string | null
  close: (nodeId: string) => void
  ungroup: (groupId: string) => void
  focus: (nodeId: string) => void
  removeWire: (edgeId: string) => void
  /** The orchestrator in «Bağla» mode, whose wires a click on a card or group toggles. */
  linking: string | null
  /** Workspace of the orchestrator in «Bağla» mode. */
  linkingTab: string | null
  setLinking: (orchestratorId: string | null) => void
  /** Wires `nodeId` (a card or a group) to the orchestrator, or unwires it. */
  toggleLink: (orchestratorId: string, nodeId: string) => void
  /** Starts a card of the last chosen agent and wires it to the orchestrator. */
  spawnFor: (orchestratorId: string) => void
  /** Label of the agent «+ Agent yarat» starts. */
  nextAgentLabel: string
  /** Runs a command typed into an orchestrator; true if it went out. */
  orchestrate: (orchestratorId: string, text: string) => Promise<boolean>
  refreshSessions: () => void
  /** Current user and mode (`/api/me`), plus team members in server mode. */
  me: MeInfo
  members: readonly MemberInfo[]
  /** Server mode: the computers a card can run on, own first, then helpers lent to this person (D-020). */
  computers: readonly import('./components/SpawnPanel').Computer[]
  /** Whether the current user may write to / control this terminal card. */
  canWrite: (sessionId: string | null, agentId: string) => boolean
}

export const BoardApiContext = createContext<BoardApi | null>(null)

export function useBoardApi(): BoardApi {
  const value = useContext(BoardApiContext)
  if (!value) throw new Error('useBoardApi outside BoardApiContext')
  return value
}

/**
 * Sharpens the server's view with what this page sees: a card attached here
 * knows at once whether its agent prints, sits quiet, or asks the person.
 */
export function withLive(phase: Phase, live: Live): Phase {
  if (live === null || (phase !== 'ready' && phase !== 'running')) return phase
  return live === 'working' ? 'running' : live === 'waiting' ? 'waiting' : 'ready'
}

/** Status words as cards show them: «HAZIR», «İŞLƏYİR», «SƏNİ GÖZLƏYİR». */
export function phaseLabel(phase: Phase): string {
  return PHASE_LABEL[phase].toLocaleUpperCase(lang)
}

/** The phase a session is in as far as the server and the board know. */
export function sessionPhase(session: string | null, board: Pick<BoardApi, 'sessions' | 'sessionsKnown' | 'paused'>): Phase {
  if (!session) return 'gone'
  const info = board.sessions.get(session)
  if (!info) return board.sessionsKnown ? 'gone' : 'connecting'
  if (info.status === 'exited') return 'exited'
  if (board.paused.has(session)) return 'paused'
  return info.status === 'running' ? 'running' : 'ready'
}

// Sessions this page started and has not attached to yet. On a first attach
// the terminal must answer the program's queries; on a reattach the replayed
// history holds queries that were answered long ago, and answering them again
// would type stray bytes into the program.
const fresh = new Set<string>()

export function markFresh(session: string): void {
  fresh.add(session)
}

export function takeFresh(session: string): boolean {
  return fresh.delete(session)
}

// Cards and orchestrators made in this page grow in; those loaded from the
// board file or shown by switching workspace just appear.
const born = new Set<string>()

export function markBorn(nodeId: string): void {
  born.add(nodeId)
}

export function takeBorn(nodeId: string): boolean {
  return born.delete(nodeId)
}
