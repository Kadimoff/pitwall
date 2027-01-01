// Teams on the board: an orchestrator and the cards wired to it. The board
// tools (`desk.ts`) go along these wires: an agent talks to its teammates,
// a lead starts its workers beside its orchestrator, and «Səliqəyə sal»
// puts each orchestrator in the middle of its team.

import { CONNECTABLE } from './mainAgent'
import { agentOf, type AgentId } from './agents'
import type { SessionInfo } from './api'
import {
  CARD_H,
  CARD_W,
  isInk,
  isNote,
  isImage,
  isCode,
  isOrchestrator,
  isRepo,
  isTerminal,
  isWire,
  rectOf,
  type BoardNode,
  type OrchestratorNode,
  type Rect,
  type RepoNode,
  type TerminalNode,
  type Wire,
} from './board'
import { liveOf } from './motion'
import { L } from './i18n'
import { foldName } from './fold'

/** Room between an orchestrator and its team, and between cards. */
export const TEAM_GAP = 96
const ROW_GAP = 40
const CLUSTER_GAP = 200

/** The orchestrators a card (or its group) is wired to. */
export function hubsOf(cardId: string, nodes: readonly BoardNode[], edges: readonly Wire[]): OrchestratorNode[] {
  const card = nodes.find((n) => n.id === cardId)
  if (!card) return []
  const ends = new Set([card.id, card.parentId].filter(Boolean) as string[])
  const ids = edges.filter((e) => isWire(e) && ends.has(e.target)).map((e) => e.source)
  return nodes.filter((n): n is OrchestratorNode => isOrchestrator(n) && ids.includes(n.id))
}

/**
 * Repo cards wired to a card (D-024): to the card itself (or its group), or
 * to an orchestrator of its team. A wire may have been drawn either way.
 */
export function reposWiredTo(cardId: string, nodes: readonly BoardNode[], edges: readonly Wire[]): RepoNode[] {
  const card = nodes.find((n) => n.id === cardId)
  if (!card) return []
  const near = new Set([card.id, card.parentId, ...hubsOf(card.id, nodes, edges).map((h) => h.id)].filter(Boolean) as string[])
  const ids = new Set(edges.filter(isWire).flatMap((e) => (near.has(e.source) ? [e.target] : near.has(e.target) ? [e.source] : [])))
  return nodes.filter((n): n is RepoNode => isRepo(n) && n.data.tab === card.data.tab && ids.has(n.id))
}

/** A wired repo as `board_status` tells it: the card's name, the repo, and the folder it is in on the caller's computer. */
export type WiredRepo = { name: string; address: string; branch?: string; folder?: string }

/** Cards and groups wired to an orchestrator; a group stands for its cards. */
export function membersOf(hubId: string, nodes: readonly BoardNode[], edges: readonly Wire[]): BoardNode[] {
  const ids = edges.filter((e) => isWire(e) && e.source === hubId).map((e) => e.target)
  // A repo card wired to the hub is what the team works on, not one of it (T-199).
  return nodes.filter((n) => ids.includes(n.id) && !isRepo(n))
}

/** The terminal cards in a team, group members included. */
export function teamCards(hubId: string, nodes: readonly BoardNode[], edges: readonly Wire[]): TerminalNode[] {
  const members = membersOf(hubId, nodes, edges)
  const ids = new Set(members.map((m) => m.id))
  return nodes.filter((n): n is TerminalNode => isTerminal(n) && (ids.has(n.id) || (!!n.parentId && ids.has(n.parentId))))
}

/** May `from` message `to`: they share an orchestrator, or one leads the other. */
export function mayTalk(from: TerminalNode, to: TerminalNode, nodes: readonly BoardNode[], edges: readonly Wire[]): boolean {
  if (from.id === to.id) return false
  if (to.data.lead === from.id || from.data.lead === to.id) return true
  const mine = new Set(hubsOf(from.id, nodes, edges).map((h) => h.id))
  return hubsOf(to.id, nodes, edges).some((h) => mine.has(h.id))
}

/** A card in `tab` by its name, ignoring case, spaces at the ends and İ/i. */
export function cardNamed(name: unknown, tab: string, nodes: readonly BoardNode[]): BoardNode | undefined {
  const wanted = foldName(name)
  return nodes.find((n) => n.data.tab === tab && foldName(n.data.name) === wanted)
}

export type CardState = 'working' | 'waiting for input' | 'ready' | 'ended'

export function stateOf(card: TerminalNode, sessions: ReadonlyMap<string, SessionInfo>): CardState {
  const info = card.data.session ? sessions.get(card.data.session) : undefined
  if (!info || info.status === 'exited') return 'ended'
  const live = liveOf(card.data.session)
  if (live === 'waiting') return 'waiting for input'
  if (live === 'working' || info.status === 'running') return 'working'
  return 'ready'
}

// What `board_status` says of `say`: to the main agent, and to every other one
// (most have no `reply`). The server has the same words for when the page is
// closed (`SAY_MAIN` and `SAY` in `crates/pitwall-server/src/pageless.rs`, whose
// test compares them): change both (T-216).
const SAY_MAIN = 'At each step of your work call say with one short line about what you are doing now, e.g. «App.tsx oxuyuram» or «testlər keçdi». Answers, results and suggestions do not go in say: write them to the person with reply.'
const SAY = 'At each step of your work call say with one short line about what you are doing now, e.g. «App.tsx oxuyuram» or «testlər keçdi». Answers, results and suggestions do not go in say: send them to your lead with send_message.'

/** `board_status`: what an agent needs to know of the board, as plain text. */
export function describeBoard(input: {
  me: TerminalNode
  nodes: readonly BoardNode[]
  edges: readonly Wire[]
  tabName: string
  sessions: ReadonlyMap<string, SessionInfo>
  startable: { id: string; label: string; yolo: boolean }[]
  yolo: boolean
  /** The caller runs without permission prompts (the main agent does): its agents may too. */
  leadYolo?: boolean
  /** Repo cards wired to the caller or its team (D-024), with the caller's folder of each. */
  repos?: readonly WiredRepo[]
}): string {
  const { me, nodes, edges, sessions } = input
  const tab = me.data.tab
  const line = (card: TerminalNode) => {
    const lead = card.data.lead ? nodes.find((n) => n.id === card.data.lead)?.data.name : undefined
    const you = card.id === me.id ? ' (you)' : ''
    return `- «${card.data.name}»${you}: ${agentOf(card.data.agent).label}, ${stateOf(card, sessions)}${lead ? `, lead «${lead}»` : ''}`
  }
  const out: string[] = [`Workspace «${input.tabName}». You are «${me.data.name}» (${agentOf(me.data.agent).label}).`]
  if (me.data.main) {
    out.push(
      'You are the main agent of this workspace: the person gives you tasks from the board’s command bar.',
      'Do not do a task alone: split it into parts, start one agent per part with spawn_agent (its role as the name, its part as the prompt, and to report to you with send_message when done), follow them with read_terminal and send_message, then sum up for the person with reply: a short text for their Thread, and the next steps you suggest (at most 4). Ask the person with ask_human only for real decisions.',
    )
  }
  out.push(me.data.main ? SAY_MAIN : SAY)
  const hubs = nodes.filter((n): n is OrchestratorNode => isOrchestrator(n) && n.data.tab === tab)
  const seen = new Set<string>()
  for (const hub of hubs) {
    const team = teamCards(hub.id, nodes, edges)
    out.push('', `Orchestrator «${hub.data.name}»${team.some((c) => c.id === me.id) ? ' (your team)' : ''}:`)
    if (team.length === 0) out.push('- (nobody wired)')
    for (const card of team) {
      seen.add(card.id)
      out.push(line(card))
    }
  }
  const loose = nodes.filter((n): n is TerminalNode => isTerminal(n) && n.data.tab === tab && !seen.has(n.id))
  if (loose.length) {
    out.push('', 'Not wired to an orchestrator:')
    for (const card of loose) out.push(line(card))
  }
  const repos = input.repos ?? []
  if (repos.length) {
    out.push(
      '',
      repos.length === 1
        ? 'Repo wired to you: spawn_agent starts your agents in its folder (pass repo to name it).'
        : 'Repos wired to you: spawn_agent needs repo, the name of the one an agent starts in.',
    )
    for (const r of repos) {
      const where = r.folder ? `folder ${r.folder}` : 'no folder on this computer yet (the person clones it in the project panel)'
      out.push(`- «${r.name}»: ${r.address}${r.branch ? `, branch ${r.branch}` : ''}, ${where}`)
    }
  }
  out.push(
    '',
    `You may message: ${
      nodes
        .filter((n): n is TerminalNode => isTerminal(n) && n.data.tab === tab && mayTalk(me, n, nodes, edges))
        .map((n) => `«${n.data.name}»`)
        .join(', ') || 'nobody yet (spawn_agent wires the agents it starts to you)'
    }.`,
    `Agents that can be started: ${input.startable.map((a) => `${a.id} (${a.label}${a.yolo ? '' : ', no yolo'})`).join(', ')}.`,
    `YOLO at the board: ${
      input.yolo
        ? 'on — spawn_agent starts agents without permission prompts unless you pass yolo: false'
        : input.leadYolo
          ? 'off, but you run without permission prompts — so spawn_agent starts your agents without them too, unless you pass yolo: false'
          : 'off — agents start with their permission prompts; the person can turn YOLO on in the board settings'
    }.`,
  )
  return out.join('\n')
}

/** Laid-out places, and the sides each wire should use so none cross. */
export type Layout = {
  positions: Map<string, { x: number; y: number }>
  handles: Map<string, { sourceHandle: string; targetHandle: string }>
}

const size = (node: BoardNode, nodes: readonly BoardNode[]) => {
  const r = rectOf(node, nodes)
  return { w: r.w || CARD_W, h: r.h || CARD_H }
}

/**
 * One team around its orchestrator, which stays where it is: members in a
 * column on its left and one on its right (alternating, in their current
 * top-to-bottom order), centred on it.
 */
export function teamLayout(hub: OrchestratorNode, nodes: readonly BoardNode[], edges: readonly Wire[], at = hub.position): Layout {
  const positions = new Map<string, { x: number; y: number }>()
  const handles = new Map<string, { sourceHandle: string; targetHandle: string }>()
  const hubSize = size(hub, nodes)
  positions.set(hub.id, at)
  const members = membersOf(hub.id, nodes, edges)
    .filter((m) => !m.parentId)
    .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
  const left: BoardNode[] = []
  const right: BoardNode[] = []
  members.forEach((m, i) => (i % 2 === 0 ? right : left).push(m))
  const column = (cards: BoardNode[], side: 'l' | 'r') => {
    const heights = cards.map((c) => size(c, nodes).h)
    const total = heights.reduce((a, b) => a + b, 0) + ROW_GAP * Math.max(0, cards.length - 1)
    let y = at.y + hubSize.h / 2 - total / 2
    cards.forEach((card, i) => {
      const { w } = size(card, nodes)
      const x = side === 'l' ? at.x - TEAM_GAP - w : at.x + hubSize.w + TEAM_GAP
      positions.set(card.id, { x: Math.round(x / 8) * 8, y: Math.round(y / 8) * 8 })
      y += heights[i] + ROW_GAP
      for (const wire of edges.filter((e) => isWire(e) && e.source === hub.id && e.target === card.id)) {
        handles.set(wire.id, side === 'l' ? { sourceHandle: 'l', targetHandle: 'r' } : { sourceHandle: 'r', targetHandle: 'l' })
      }
    })
  }
  column(left, 'l')
  column(right, 'r')
  return { positions, handles }
}

const boxOf = (ids: Iterable<string>, positions: Map<string, { x: number; y: number }>, nodes: readonly BoardNode[]): Rect => {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const id of ids) {
    const node = nodes.find((n) => n.id === id)
    const at = positions.get(id)
    if (!node || !at) continue
    const { w, h } = size(node, nodes)
    x0 = Math.min(x0, at.x)
    y0 = Math.min(y0, at.y)
    x1 = Math.max(x1, at.x + w)
    y1 = Math.max(y1, at.y + h)
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/**
 * «Səliqəyə sal»: every orchestrator in the middle of its team, the teams
 * side by side from the left, and the cards of no team in a grid under them.
 * Notes, drawings, pictures and files stay where they are.
 */
export function tidyTeams(nodes: readonly BoardNode[], edges: readonly Wire[], tab: string): Layout {
  const positions = new Map<string, { x: number; y: number }>()
  const handles = new Map<string, { sourceHandle: string; targetHandle: string }>()
  // Repo cards stay where the person put them (T-199), like notes and code.
  const movable = nodes.filter((n) => n.data.tab === tab && !n.parentId && !isNote(n) && !isInk(n) && !isImage(n) && !isCode(n) && !isRepo(n))
  if (movable.length === 0) return { positions, handles }
  const left = Math.min(...movable.map((n) => n.position.x))
  const top = Math.min(...movable.map((n) => n.position.y))
  const hubs = movable
    .filter((n): n is OrchestratorNode => isOrchestrator(n))
    .sort((a, b) => a.position.x - b.position.x || a.position.y - b.position.y)
  const placed = new Set<string>()
  let cursor = left
  let bottom = top
  for (const hub of hubs) {
    // A card in two teams goes with the first.
    const team = teamLayout(hub, nodes.filter((n) => !placed.has(n.id) || n.id === hub.id), edges, { x: 0, y: 0 })
    const box = boxOf(team.positions.keys(), team.positions, nodes)
    const dx = cursor - box.x
    const dy = top - box.y
    for (const [id, at] of team.positions) {
      positions.set(id, { x: Math.round((at.x + dx) / 8) * 8, y: Math.round((at.y + dy) / 8) * 8 })
      placed.add(id)
    }
    for (const [id, h] of team.handles) handles.set(id, h)
    cursor += box.w + CLUSTER_GAP
    bottom = Math.max(bottom, top + box.h)
  }
  const rest = movable
    .filter((n) => !placed.has(n.id))
    .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
  if (rest.length) {
    const columns = Math.max(1, Math.ceil(Math.sqrt(rest.length)))
    const startY = hubs.length ? bottom + CLUSTER_GAP : top
    const widths = rest.map((n) => size(n, nodes).w)
    const cell = Math.max(...widths) + ROW_GAP
    let rowTop = startY
    for (let i = 0; i < rest.length; i += columns) {
      const row = rest.slice(i, i + columns)
      row.forEach((node, j) => positions.set(node.id, { x: Math.round((left + j * cell) / 8) * 8, y: Math.round(rowTop / 8) * 8 }))
      rowTop += Math.max(...row.map((n) => size(n, nodes).h)) + ROW_GAP
    }
  }
  return { positions, handles }
}

/**
 * What the main agent reads with the person's first task (T-072). One line,
 * so the Enter after it sends it whole.
 */
export function mainBrief(task: string, agent: AgentId): string {
  const said = task.replace(/\s+/g, ' ').trim()
  const connect = CONNECTABLE.includes(agent)
  return L(
    [
      'Sən bu lövhənin əsas agentisən (Main).',
      'İşi təkbaşına görmə: əvvəl board_status-a bax, sonra tapşırığı müstəqil hissələrə böl.',
      'Hər hissə üçün spawn_agent ilə bir agent aç: name onun rolu olsun (məsələn «Backend», «Frontend», «Test»), agent claude, codex və ya agy, prompt isə o hissənin dəqiq işi və bitəndə sənə send_message ilə hesabat verməsi.',
      'Agentlər icazə soruşmadan işləyir. Onları read_terminal və send_message ilə izlə, ilişəni istiqamətləndir, nəticələri birləşdir. İnsana cavabı, qısa yekunu və növbəti addım təkliflərini (ən çoxu 4) reply ilə yaz: o, terminala yox, Thread-ə baxır. Yalnız əsl qərar lazım olanda ask_human işlət.',
      'Hər addımda nə etdiyini say ilə bir qısa sətirdə de, açdığın agentlərə də bunu tapşır.',
      connect
        ? `spawn_agent alətin yoxdursa, bunu dərhal de: insan «pitwall connect ${agent} --apply» işlətməlidir.`
        : 'spawn_agent alətin yoxdursa, bunu dərhal de: «pitwall connect» bu CLI-ı tanımır, insan Pitwall-un MCP serverini (/mcp) ona özü qoşmalıdır.',
      `Tapşırıq: ${said}`,
    ].join(' '),
    [
      'You are the main agent of this board (Main).',
      'Do not do the work alone: look at board_status first, then split the task into independent parts.',
      'For each part open an agent with spawn_agent: name is its role (e.g. «Backend», «Frontend», «Test»), agent is claude, codex or agy, and prompt is the exact work of that part plus a report to you with send_message when done.',
      'The agents work without asking for permission. Watch them with read_terminal and send_message, steer the one that is stuck, put the results together. Give the human your answers, a short summary and the next steps you suggest (at most 4) with reply: they read the Thread, not your terminal. Use ask_human only when a real decision is needed.',
      'At each step say what you are doing with say, in one short line, and tell the agents you open to do the same.',
      connect
        ? `If you have no spawn_agent tool, say so at once: the human has to run «pitwall connect ${agent} --apply».`
        : 'If you have no spawn_agent tool, say so at once: «pitwall connect» does not know this CLI, so the human has to connect Pitwall’s MCP server (/mcp) to it by hand.',
      `Task: ${said}`,
    ].join(' '),
  )
}
