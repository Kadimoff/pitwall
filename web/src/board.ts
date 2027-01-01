// The board: workspace tabs and the cards on them, kept by the server as a
// JSON Canvas file (D-009). Pitwall's own fields sit under `orch` (the key
// kept from the old name, D-012, so boards stay readable); nodes and
// edges Pitwall does not know (say, a note added in Obsidian) are kept as they are.
//
// In memory a card inside a group is placed relative to the group (that is
// how React Flow moves them together); in the file every node has absolute
// coordinates, as JSON Canvas expects, and names its group in `orch.group`.

import type { Edge, Node, Viewport } from '@xyflow/react'
import { type AgentId, agentOf, isAgentId } from './agents'
import { isProjectPath } from './code'
import { L } from './i18n'

export const CARD_W = 560
export const CARD_H = 340
export const MIN_W = 360
export const MIN_H = 220
export const ORCH_W = 380
export const ORCH_H = 440
export const GAP = 24
export const SNAP = 8
export const GROUP_PAD = 16
export const GROUP_HEAD = 34

/** A workspace's shared repo (D-020, T-167). */
export type TabProject = { repo: string; branch?: string }

/** Another repo of a workspace (T-190): its name there, and where each person has it (name → folder). */
export type TabRepo = TabProject & { name: string; folders?: Record<string, string> }

export type Tab = {
  id: string
  name: string
  viewport?: Viewport
  members?: string[]
  /** Server mode: the repo the workspace works on; `null` clears it on the next save. */
  project?: TabProject | null
  /** Server mode: where each person has that repo on their own computer (name → folder). */
  folders?: Record<string, string>
  /** Server mode: its other repos (T-190); `null` clears them on the next save. */
  repos?: TabRepo[] | null
}

export type Meta = {
  project: string
  tabs: Tab[]
  active: string
  /** Sessions stopped with «Hamısını dayandır», until «Davam et». */
  paused: string[]
}

type Common = {
  tab: string
  name: string
  /** Hidden from the board by the person (Laylar); a hidden group hides its cards. */
  off?: boolean
  /** Cannot be moved, resized or deleted until unlocked. */
  locked?: boolean
  /** Server mode: who made it (`orch.owner`, D-019); the server writes it. */
  owner?: string
  /** Server mode, only on the board drawn (never saved): another person's, so this page may not change it (T-161). */
  theirs?: boolean
}

export type TerminalData = Common & {
  kind: 'terminal'
  agent: AgentId
  /** Server session id; `null` until one is started. */
  session: string | null
  /** The card of the agent that started this one (`spawn_agent`): its lead. */
  lead?: string
  /** The workspace's main agent: what the person writes in the command bar goes to it (T-072). */
  main?: boolean
  /** Server mode: the people its owner lets type into it (`orch.grants`, D-020); only the owner changes it. */
  grants?: string[]
  /** Server mode: «Mesaj qəbul etmirəm»: other people's agents may not message it (`orch.quiet`, D-021); only the owner changes it. */
  quiet?: boolean
  /** An agent card that shows its terminal; none: its chat (`orch.face`, D-026). */
  face?: 'terminal'
  /** Server mode: the workspace's other repo it works in (`orch.repo`, T-190); none: its project. */
  repo?: string
  /** A GitHub terminal (`orch.github`, D-022): a restart opens it as one again. */
  github?: boolean
}
export type OrchestratorData = Common & { kind: 'orchestrator' }
export type GroupData = Common & {
  kind: 'group'
  /** The frame's colour, `#rrggbb` (JSON Canvas `color`). */
  tint?: string
  /** What the group does, shown beside its name. */
  role?: string
}

/**
 * Whether a node shows: in the active workspace, not hidden, and not in a
 * hidden group.
 */
export function shown(node: BoardNode, nodes: readonly BoardNode[], active: string): boolean {
  if (node.data.tab !== active || node.data.off) return false
  return !node.parentId || !nodes.find((n) => n.id === node.parentId)?.data.off
}

/** Sets each node's `hidden`, `draggable` and `deletable` from its data and the active workspace. */
export function withVisibility<T extends BoardNode>(nodes: readonly T[], active: string): T[] {
  return nodes.map((node) => {
    const hidden = !shown(node, nodes, active)
    const locked = !!node.data.locked
    if (node.hidden === hidden && (node.draggable === false) === locked && (node.deletable === false) === locked) return node
    const next = { ...node, hidden }
    if (locked) Object.assign(next, { draggable: false, deletable: false })
    else {
      delete next.draggable
      delete next.deletable
    }
    return next
  })
}

/** The layer flags and the owner, as they are read from and written to the canvas. */
const layerOf = (data: Json): Pick<Common, 'off' | 'locked' | 'owner'> => ({
  ...(data.off === true ? { off: true } : {}),
  ...(data.locked === true ? { locked: true } : {}),
  ...(typeof data.owner === 'string' && data.owner ? { owner: data.owner } : {}),
})

/** Colours a group can take. */
export const GROUP_TINTS = ['#ff7a45', '#efb45c', '#4cc38a', '#4fb3d9', '#8b7cf6', '#e7689b'] as const

/** How a note looks: big free text, a sticky note, or a checklist (Markdown `- [ ]`). */
export type NoteVariant = 'text' | 'sticky' | 'checklist' | ShapeVariant
/** Shapes are notes too: a frame with a centred label. */
export type ShapeVariant = 'rect' | 'ellipse' | 'diamond'
export const SHAPES: readonly ShapeVariant[] = ['rect', 'ellipse', 'diamond']
export const isShape = (variant: NoteVariant): variant is ShapeVariant => (SHAPES as readonly string[]).includes(variant)
const VARIANTS: readonly NoteVariant[] = ['text', 'sticky', 'checklist', ...SHAPES]
/** Text size of a free-text note. */
export type NoteSize = 's' | 'm' | 'l' | 'xl'
export type NoteData = Common & {
  kind: 'note'
  variant: NoteVariant
  /** The note's Markdown, JSON Canvas `text`. */
  text: string
  /** Its colour, `#rrggbb` (JSON Canvas `color`). */
  tint?: string
  size?: NoteSize
}

export const NOTE_SIZES: Record<NoteSize, number> = { s: 22, m: 36, l: 60, xl: 96 }
export const NOTE_DEFAULTS: Record<NoteVariant, { w: number; h: number; name: string }> = {
  text: { w: 520, h: 110, name: L('Mətn', 'Text') },
  sticky: { w: 260, h: 240, name: L('Qeyd', 'Note') },
  checklist: { w: 300, h: 260, name: 'Checklist' },
  rect: { w: 220, h: 130, name: L('Düzbucaqlı', 'Rectangle') },
  ellipse: { w: 220, h: 140, name: L('Ellips', 'Ellipse') },
  diamond: { w: 200, h: 200, name: L('Romb', 'Diamond') },
}

/** A note's name for lists: its first line without Markdown marks, or what it is. */
export function noteName(variant: NoteVariant, text: string): string {
  const first = text
    .split('\n')
    .map((line) => line.replace(/^\s*(#+|[-*]\s*\[[ xX]\]|[-*])\s*/, '').trim())
    .find(Boolean)
  return first ? first.slice(0, 40) : NOTE_DEFAULTS[variant].name
}

/** The items of a checklist note, with the line each is on. */
export function checklistItems(text: string): { line: number; text: string; done: boolean }[] {
  return text.split('\n').flatMap((raw, line) => {
    const match = /^\s*[-*]\s*\[([ xX])\]\s?(.*)$/.exec(raw)
    return match ? [{ line, text: match[2], done: match[1] !== ' ' }] : []
  })
}

/** A freehand stroke: points relative to the box it was drawn in, stretched with the node. */
export type InkData = Common & {
  kind: 'ink'
  /** «x,y x,y …» inside `box`. */
  points: string
  /** The size the stroke was drawn at, its SVG viewBox. */
  box: [number, number]
  tint: string
  /** Stroke width at `box` scale. */
  stroke: number
}

/** A picture kept beside the board (`files/<name>`), with a caption on it. */
export type ImageData = Common & {
  kind: 'image'
  /** Path beside the board, JSON Canvas `file`. */
  file: string
  caption?: string
}

/** Where the browser loads a kept image from. */
export const imageUrl = (file: string) => `/api/files/${encodeURIComponent(file.replace(/^files\//, ''))}`

/** A web page on the board, with tabs; the first tab is JSON Canvas `url`. */
export type WebData = Common & {
  kind: 'web'
  urls: string[]
  /** The tab shown. */
  active: number
  /** The terminal card whose dev server it previews (T-200): its addresses open here, as tabs. */
  from?: string
}

export const WEB_DEFAULT = { w: 640, h: 440, url: 'http://localhost:3000' }

/** The most tabs a web card holds. */
export const WEB_TABS_MAX = 8

/** An address the board will show: http(s) only, never the board's own origin. */
export function webUrlProblem(raw: string, own: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return L('Ünvan düzgün deyil', 'Not a valid address')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return L('Yalnız http və https ünvanları açılır', 'Only http and https addresses open')
  const self = new URL(own)
  const loopback = (host: string) => ['localhost', '127.0.0.1', '[::1]'].includes(host)
  const port = (u: URL) => u.port || (u.protocol === 'https:' ? '443' : '80')
  if (url.origin === self.origin || (loopback(url.hostname) && loopback(self.hostname) && port(url) === port(self)))
    return L('Pitwall-un özü burada açılmır: ikinci lövhə birincinin üstünə yazardı', 'Pitwall itself does not open here: a second board would write over the first')
  return null
}

/**
 * A project file pinned to the board: JSON Canvas `file`, the path relative to the project.
 * With `repo` it is a file of a repo card's clone (D-024): the tab's project when empty,
 * else its other repo by that name; without it, of the open project («Fayllar»).
 */
export type CodeData = Common & {
  kind: 'code'
  file: string
  repo?: string
}

/**
 * A workspace's repo on the board (D-024): each person sees their own clone
 * of it there (git state, files). `repo` is empty for the workspace's
 * project, else the name of one of its other repos (T-190). JSON Canvas
 * `text`, so Obsidian shows its name.
 */
export type RepoData = Common & {
  kind: 'repo'
  repo: string
}

export const REPO_DEFAULT = { w: 420, h: 560 }

export const CODE_DEFAULT = { w: 560, h: 380 }

export type TerminalNode = Node<TerminalData, 'terminal'>
export type CodeNode = Node<CodeData, 'code'>
export type RepoNode = Node<RepoData, 'repo'>
export type WebNode = Node<WebData, 'web'>
export type ImageNode = Node<ImageData, 'image'>
export type NoteNode = Node<NoteData, 'note'>
export type InkNode = Node<InkData, 'ink'>
export type OrchestratorNode = Node<OrchestratorData, 'orchestrator'>
export type GroupNode = Node<GroupData, 'group'>
export type BoardNode = TerminalNode | OrchestratorNode | GroupNode | NoteNode | InkNode | ImageNode | WebNode | CodeNode | RepoNode

/** A wire from an orchestrator (source) to a card or a group (target). */
/**
 * A wire from an orchestrator (source) to a card or a group (target), or an
 * arrow drawn between any two nodes (JSON Canvas `toEnd: "arrow"`).
 */
export type Wire = Edge<Record<string, never>, 'wire' | 'arrow'>
export const isWire = (edge: Wire) => edge.type === 'wire'

export type Board = {
  meta: Meta
  nodes: BoardNode[]
  edges: Wire[]
  /** Canvas content Pitwall does not show, written back unchanged. */
  foreign: { nodes: unknown[]; edges: unknown[] }
}

export const isTerminal = (node: BoardNode): node is TerminalNode => node.type === 'terminal'
export const isOrchestrator = (node: BoardNode): node is OrchestratorNode => node.type === 'orchestrator'
export const isGroup = (node: BoardNode): node is GroupNode => node.type === 'group'
export const isNote = (node: BoardNode): node is NoteNode => node.type === 'note'
export const isInk = (node: BoardNode): node is InkNode => node.type === 'ink'
export const isImage = (node: BoardNode): node is ImageNode => node.type === 'image'
export const isWeb = (node: BoardNode): node is WebNode => node.type === 'web'
export const isCode = (node: BoardNode): node is CodeNode => node.type === 'code'
export const isRepo = (node: BoardNode): node is RepoNode => node.type === 'repo'

/**
 * A stroke from points on the board: the node sits at their bounding box,
 * padded by half the stroke, and keeps the points relative to it.
 */
export function inkFrom(points: { x: number; y: number }[], stroke: number): { x: number; y: number; w: number; h: number; points: string } | null {
  if (points.length === 0) return null
  const pad = stroke / 2 + 2
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const x = Math.min(...xs) - pad
  const y = Math.min(...ys) - pad
  const w = Math.max(...xs) - x + pad
  const h = Math.max(...ys) - y + pad
  const r = (n: number) => Math.round(n * 10) / 10
  return { x, y, w: r(w), h: r(h), points: points.map((p) => `${r(p.x - x)},${r(p.y - y)}`).join(' ') }
}

/** A smooth SVG path through the points: quadratic curves between their midpoints. */
export function inkPath(points: string): string {
  const list = points
    .trim()
    .split(/\s+/)
    .map((pair) => pair.split(',').map(Number))
    .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
  if (list.length === 0) return ''
  if (list.length === 1) return `M ${list[0][0]} ${list[0][1]} l 0.01 0`
  let d = `M ${list[0][0]} ${list[0][1]}`
  for (let i = 1; i < list.length - 1; i++) {
    const [x, y] = list[i]
    const [nx, ny] = list[i + 1]
    d += ` Q ${x} ${y} ${(x + nx) / 2} ${(y + ny) / 2}`
  }
  const last = list[list.length - 1]
  return `${d} L ${last[0]} ${last[1]}`
}

export function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export function emptyBoard(): Board {
  const tab = { id: 'w1', name: 'Workspace 1' }
  return {
    meta: { project: 'Pitwall', tabs: [tab], active: tab.id, paused: [] },
    nodes: [],
    edges: [],
    foreign: { nodes: [], edges: [] },
  }
}

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const num = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)
const str = (value: unknown, fallback: string) => (typeof value === 'string' && value.trim() ? value : fallback)

/** `{name: folder}` with string folders only. */
function folderMap(value: unknown): Record<string, string> | undefined {
  return isObject(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : undefined
}

/** One of a workspace's other repos (T-190), or none if it is not one. */
function parseRepo(value: unknown): TabRepo[] {
  if (!isObject(value) || typeof value.name !== 'string' || !value.name || typeof value.repo !== 'string' || !value.repo) return []
  const folders = folderMap(value.folders)
  return [
    {
      name: value.name,
      repo: value.repo,
      ...(typeof value.branch === 'string' && value.branch ? { branch: value.branch } : {}),
      ...(folders && Object.keys(folders).length ? { folders } : {}),
    },
  ]
}

function parseViewport(value: unknown): Viewport | undefined {
  if (!isObject(value)) return undefined
  const { x, y, zoom } = value
  if (typeof x !== 'number' || typeof y !== 'number' || typeof zoom !== 'number' || zoom <= 0) return undefined
  return { x, y, zoom }
}

const SIDES = { l: 'left', r: 'right' } as const
const handleOf = (side: unknown) => (side === 'left' ? 'l' : 'r')

/** Reads a board from the server's JSON Canvas, keeping what it can. */
export function fromCanvas(raw: unknown): Board {
  const board = emptyBoard()
  if (!isObject(raw)) return board

  const orch = isObject(raw.orch) ? raw.orch : {}
  const tabs: Tab[] = Array.isArray(orch.tabs)
    ? orch.tabs.filter(isObject).map((tab, i) => {
        const members = Array.isArray(tab.members) ? tab.members.filter((m): m is string => typeof m === 'string') : undefined
        const project = isObject(tab.project) && typeof tab.project.repo === 'string' && tab.project.repo ? { repo: tab.project.repo, ...(typeof tab.project.branch === 'string' && tab.project.branch ? { branch: tab.project.branch } : {}) } : undefined
        const folders = folderMap(tab.folders)
        const repos = Array.isArray(tab.repos) ? tab.repos.flatMap(parseRepo) : undefined
        return {
          id: str(tab.id, `w${i + 1}`),
          name: str(tab.name, `Workspace ${i + 1}`),
          viewport: parseViewport(tab.viewport),
          ...(members ? { members } : {}),
          ...(project ? { project } : {}),
          ...(folders && Object.keys(folders).length ? { folders } : {}),
          ...(repos?.length ? { repos } : {}),
        }
      })
    : []
  if (tabs.length > 0) board.meta.tabs = tabs
  board.meta.project = str(orch.project, board.meta.project)
  const active = str(orch.active, board.meta.tabs[0].id)
  board.meta.active = board.meta.tabs.some((tab) => tab.id === active) ? active : board.meta.tabs[0].id
  board.meta.paused = Array.isArray(orch.paused) ? orch.paused.filter((s): s is string => typeof s === 'string') : []
  const tabIds = new Set(board.meta.tabs.map((tab) => tab.id))
  const tabOf = (data: Json) => (tabIds.has(String(data.tab)) ? String(data.tab) : board.meta.tabs[0].id)

  const groups: GroupNode[] = []
  const others: BoardNode[] = []
  const memberOf = new Map<string, string>()

  for (const node of Array.isArray(raw.nodes) ? raw.nodes : []) {
    const data = isObject(node) && isObject(node.orch) ? node.orch : null
    if (!isObject(node) || !data || typeof node.id !== 'string') {
      board.foreign.nodes.push(node)
      continue
    }
    const tab = tabOf(data)
    const base = {
      id: node.id,
      position: { x: num(node.x, 0), y: num(node.y, 0) },
      hidden: tab !== board.meta.active,
    }
    if (data.kind === 'terminal' && isAgentId(data.agent)) {
      if (typeof data.group === 'string') memberOf.set(node.id, data.group)
      others.push({
        ...base,
        type: 'terminal',
        width: Math.max(MIN_W, num(node.width, CARD_W)),
        height: Math.max(MIN_H, num(node.height, CARD_H)),
        dragHandle: '.card-drag',
        data: {
          kind: 'terminal',
          tab,
          agent: data.agent,
          name: str(data.name, agentOf(data.agent).label),
          session: typeof data.session === 'string' ? data.session : null,
          ...(typeof data.lead === 'string' ? { lead: data.lead } : {}),
          ...(data.main === true ? { main: true } : {}),
          ...(Array.isArray(data.grants) && data.grants.length ? { grants: data.grants.filter((g): g is string => typeof g === 'string') } : {}),
          ...(data.quiet === true ? { quiet: true } : {}),
          ...(data.face === 'terminal' ? { face: 'terminal' as const } : {}),
          ...(typeof data.repo === 'string' && data.repo ? { repo: data.repo } : {}),
          ...(data.github === true ? { github: true } : {}),
          ...layerOf(data),
        },
      })
    } else if (data.kind === 'orchestrator') {
      others.push({
        ...base,
        type: 'orchestrator',
        width: Math.max(300, num(node.width, ORCH_W)),
        height: Math.max(260, num(node.height, ORCH_H)),
        dragHandle: '.card-drag',
        data: { kind: 'orchestrator', tab, name: str(data.name, str(node.text, L('Orkestrator', 'Orchestrator'))), ...layerOf(data) },
      })
    } else if (data.kind === 'note' && node.type === 'text') {
      const variant: NoteVariant = VARIANTS.includes(data.variant as NoteVariant) ? (data.variant as NoteVariant) : 'text'
      const text = typeof node.text === 'string' ? node.text : ''
      const fallback = NOTE_DEFAULTS[variant]
      others.push({
        ...base,
        type: 'note',
        width: Math.max(120, num(node.width, fallback.w)),
        height: Math.max(48, num(node.height, fallback.h)),
        data: {
          kind: 'note',
          tab,
          variant,
          text,
          name: noteName(variant, text),
          ...(typeof node.color === 'string' && /^#[0-9a-f]{6}$/i.test(node.color) ? { tint: node.color } : {}),
          ...(variant === 'text' && (data.size === 's' || data.size === 'm' || data.size === 'l' || data.size === 'xl') ? { size: data.size } : {}),
          ...layerOf(data),
        },
      })
    } else if (data.kind === 'code' && node.type === 'file' && typeof node.file === 'string' && isProjectPath(node.file)) {
      others.push({
        ...base,
        type: 'code',
        width: Math.max(280, num(node.width, CODE_DEFAULT.w)),
        height: Math.max(160, num(node.height, CODE_DEFAULT.h)),
        dragHandle: '.card-drag',
        data: {
          kind: 'code',
          tab,
          name: node.file.split('/').pop() ?? node.file,
          file: node.file,
          ...(typeof data.repo === 'string' ? { repo: data.repo } : {}),
          ...layerOf(data),
        },
      })
    } else if (data.kind === 'repo' && typeof data.repo === 'string') {
      others.push({
        ...base,
        type: 'repo',
        width: Math.max(300, num(node.width, REPO_DEFAULT.w)),
        height: Math.max(220, num(node.height, REPO_DEFAULT.h)),
        dragHandle: '.card-drag',
        data: { kind: 'repo', tab, repo: data.repo, name: str(data.name, data.repo || 'project'), ...layerOf(data) },
      })
    } else if (data.kind === 'web' && node.type === 'link' && typeof node.url === 'string') {
      const urls = [node.url, ...(Array.isArray(data.tabs) ? data.tabs.filter((t): t is string => typeof t === 'string') : [])].slice(0, WEB_TABS_MAX)
      others.push({
        ...base,
        type: 'web',
        width: Math.max(320, num(node.width, WEB_DEFAULT.w)),
        height: Math.max(220, num(node.height, WEB_DEFAULT.h)),
        dragHandle: '.card-drag',
        data: {
          kind: 'web',
          tab,
          name: str(data.name, 'Veb'),
          urls,
          active: Math.min(urls.length - 1, Math.max(0, Math.round(num(data.active, 0)))),
          ...(typeof data.from === 'string' && data.from ? { from: data.from } : {}),
          ...layerOf(data),
        },
      })
    } else if (data.kind === 'image' && node.type === 'file' && typeof node.file === 'string' && /^files\/[0-9a-f]{16}\.(png|jpg|gif|webp)$/.test(node.file)) {
      others.push({
        ...base,
        type: 'image',
        width: Math.max(60, num(node.width, 360)),
        height: Math.max(40, num(node.height, 240)),
        data: {
          kind: 'image',
          tab,
          name: typeof data.caption === 'string' && data.caption.trim() ? data.caption.trim().slice(0, 40) : L('Şəkil', 'Image'),
          file: node.file,
          ...(typeof data.caption === 'string' && data.caption.trim() ? { caption: data.caption } : {}),
          ...layerOf(data),
        },
      })
    } else if (data.kind === 'ink' && typeof data.points === 'string' && Array.isArray(data.box)) {
      const box: [number, number] = [num(data.box[0], 1), num(data.box[1], 1)]
      others.push({
        ...base,
        type: 'ink',
        width: Math.max(4, num(node.width, box[0])),
        height: Math.max(4, num(node.height, box[1])),
        data: {
          kind: 'ink',
          tab,
          name: L('Qələm', 'Pen'),
          points: data.points,
          box,
          tint: typeof node.color === 'string' && /^#[0-9a-f]{6}$/i.test(node.color) ? node.color : '#ececf0',
          stroke: Math.min(24, Math.max(1, num(data.stroke, 3))),
          ...layerOf(data),
        },
      })
    } else if (data.kind === 'group' && node.type === 'group') {
      groups.push({
        ...base,
        type: 'group',
        width: num(node.width, CARD_W),
        height: num(node.height, CARD_H),
        dragHandle: '.group-drag',
        zIndex: -1,
        data: {
          kind: 'group',
          tab,
          name: str(node.label, L('Qrup', 'Group')),
          ...(typeof node.color === 'string' && /^#[0-9a-f]{6}$/i.test(node.color) ? { tint: node.color } : {}),
          ...(typeof data.role === 'string' && data.role.trim() ? { role: data.role.trim().slice(0, 24) } : {}),
          ...layerOf(data),
        },
      })
    } else {
      board.foreign.nodes.push(node)
    }
  }

  // Cards inside a group are placed relative to it; groups come first.
  const byId = new Map(groups.map((group) => [group.id, group]))
  for (const node of others) {
    const group = byId.get(memberOf.get(node.id) ?? '')
    if (group && group.data.tab === node.data.tab) {
      node.parentId = group.id
      node.position = { x: node.position.x - group.position.x, y: node.position.y - group.position.y }
    }
  }
  board.nodes = [...groups, ...others]

  const known = new Set(board.nodes.map((node) => node.id))
  for (const edge of Array.isArray(raw.edges) ? raw.edges : []) {
    const data = isObject(edge) && isObject(edge.orch) ? edge.orch : null
    if (
      isObject(edge) &&
      (data?.kind === 'wire' || data?.kind === 'arrow') &&
      typeof edge.id === 'string' &&
      typeof edge.fromNode === 'string' &&
      typeof edge.toNode === 'string' &&
      known.has(edge.fromNode) &&
      known.has(edge.toNode)
    ) {
      board.edges.push({
        id: edge.id,
        type: data.kind === 'arrow' ? 'arrow' : 'wire',
        source: edge.fromNode,
        target: edge.toNode,
        sourceHandle: handleOf(edge.fromSide),
        targetHandle: handleOf(edge.toSide),
      })
    } else {
      board.foreign.edges.push(edge)
    }
  }
  board.nodes = withVisibility(fitGroups(board.nodes), board.meta.active)
  return board
}

/** Where a node is on the board, whether or not it is in a group. */
export function absolute(node: BoardNode, nodes: readonly BoardNode[]): { x: number; y: number } {
  if (!node.parentId) return node.position
  const parent = nodes.find((n) => n.id === node.parentId)
  return parent ? { x: parent.position.x + node.position.x, y: parent.position.y + node.position.y } : node.position
}

const size = (node: BoardNode) => ({
  w: node.width ?? (isOrchestrator(node) ? ORCH_W : CARD_W),
  h: node.height ?? (isOrchestrator(node) ? ORCH_H : CARD_H),
})

/** The board as JSON Canvas: absolute integer geometry, Pitwall's fields under `orch`. */
export function toCanvas(board: Board): Json {
  const round = Math.round
  const nodes = board.nodes.map((node) => {
    const { x, y } = absolute(node, board.nodes)
    const { w, h } = size(node)
    const geometry = { x: round(x), y: round(y), width: round(w), height: round(h) }
    if (isGroup(node)) {
      return {
        id: node.id,
        type: 'group',
        label: node.data.name,
        ...geometry,
        ...(node.data.tint ? { color: node.data.tint } : {}),
        orch: { kind: 'group', tab: node.data.tab, ...(node.data.role ? { role: node.data.role } : {}), ...layerOf(node.data) },
      }
    }
    if (isCode(node)) {
      return {
        id: node.id,
        type: 'file',
        file: node.data.file,
        ...geometry,
        orch: { kind: 'code', tab: node.data.tab, ...(node.data.repo !== undefined ? { repo: node.data.repo } : {}), ...layerOf(node.data) },
      }
    }
    if (isRepo(node)) {
      return {
        id: node.id,
        type: 'text',
        text: `# ${node.data.name}`,
        ...geometry,
        orch: { kind: 'repo', tab: node.data.tab, repo: node.data.repo, name: node.data.name, ...layerOf(node.data) },
      }
    }
    if (isWeb(node)) {
      const [first, ...rest] = node.data.urls
      return {
        id: node.id,
        type: 'link',
        url: first ?? '',
        ...geometry,
        orch: {
          kind: 'web',
          tab: node.data.tab,
          name: node.data.name,
          ...(rest.length ? { tabs: rest } : {}),
          ...(node.data.active ? { active: node.data.active } : {}),
          ...(node.data.from ? { from: node.data.from } : {}),
          ...layerOf(node.data),
        },
      }
    }
    if (isImage(node)) {
      return {
        id: node.id,
        type: 'file',
        file: node.data.file,
        ...geometry,
        orch: { kind: 'image', tab: node.data.tab, ...(node.data.caption ? { caption: node.data.caption } : {}), ...layerOf(node.data) },
      }
    }
    if (isInk(node)) {
      return {
        id: node.id,
        type: 'text',
        text: '',
        ...geometry,
        color: node.data.tint,
        orch: { kind: 'ink', tab: node.data.tab, points: node.data.points, box: node.data.box, stroke: node.data.stroke, ...layerOf(node.data) },
      }
    }
    if (isNote(node)) {
      return {
        id: node.id,
        type: 'text',
        text: node.data.text,
        ...geometry,
        ...(node.data.tint ? { color: node.data.tint } : {}),
        orch: { kind: 'note', tab: node.data.tab, variant: node.data.variant, ...(node.data.size ? { size: node.data.size } : {}), ...layerOf(node.data) },
      }
    }
    if (isOrchestrator(node)) {
      return {
        id: node.id,
        type: 'text',
        text: node.data.name,
        ...geometry,
        orch: { kind: 'orchestrator', tab: node.data.tab, name: node.data.name, ...layerOf(node.data) },
      }
    }
    return {
      id: node.id,
      type: 'text',
      text: `${agentOf(node.data.agent).label}: ${node.data.name}`,
      ...geometry,
      orch: {
        kind: 'terminal',
        tab: node.data.tab,
        agent: node.data.agent,
        name: node.data.name,
        session: node.data.session,
        ...(node.data.lead ? { lead: node.data.lead } : {}),
        ...(node.data.main ? { main: true } : {}),
        ...(node.data.grants?.length ? { grants: node.data.grants } : {}),
        ...(node.data.quiet ? { quiet: true } : {}),
        ...(node.data.face ? { face: node.data.face } : {}),
        ...(node.data.repo ? { repo: node.data.repo } : {}),
        ...(node.data.github ? { github: true } : {}),
        group: node.parentId ?? null,
        ...layerOf(node.data),
      },
    }
  })
  const edges = board.edges.map((edge) =>
    edge.type === 'arrow'
      ? { id: edge.id, fromNode: edge.source, toNode: edge.target, toEnd: 'arrow', orch: { kind: 'arrow' } }
      : {
          id: edge.id,
          fromNode: edge.source,
          fromSide: SIDES[edge.sourceHandle === 'l' ? 'l' : 'r'],
          toNode: edge.target,
          toSide: SIDES[edge.targetHandle === 'l' ? 'l' : 'r'],
          color: '2',
          orch: { kind: 'wire' },
        },
  )
  return {
    nodes: [...nodes, ...board.foreign.nodes],
    edges: [...edges, ...board.foreign.edges],
    orch: {
      version: 1,
      project: board.meta.project,
      active: board.meta.active,
      paused: board.meta.paused,
      tabs: board.meta.tabs.map((tab) => ({
        id: tab.id,
        name: tab.name,
        ...(tab.members ? { members: tab.members } : {}),
        ...(tab.project !== undefined ? { project: tab.project } : {}),
        ...(tab.folders ? { folders: tab.folders } : {}),
        ...(tab.repos !== undefined ? { repos: tab.repos } : {}),
        ...(tab.viewport && {
          viewport: {
            x: round(tab.viewport.x),
            y: round(tab.viewport.y),
            zoom: round(tab.viewport.zoom * 1000) / 1000,
          },
        }),
      })),
    },
  }
}

// ── geometry ─────────────────────────────────────────────────

export type Rect = { x: number; y: number; w: number; h: number }

export function rectOf(node: BoardNode, nodes: readonly BoardNode[]): Rect {
  return { ...absolute(node, nodes), ...size(node) }
}

const overlaps = (a: Rect, b: Rect, margin: number) =>
  a.x < b.x + b.w + margin && b.x < a.x + a.w + margin && a.y < b.y + b.h + margin && b.y < a.y + a.h + margin

export const snap = (value: number) => Math.round(value / SNAP) * SNAP

/** Rectangles of what stands on its own in a tab: cards outside groups, and the groups. */
export function blocks(nodes: readonly BoardNode[], tab: string): Rect[] {
  return nodes.filter((n) => n.data.tab === tab && !n.parentId).map((n) => rectOf(n, nodes))
}

export function overlapsAny(rect: Rect, rects: Rect[]): boolean {
  return rects.some((r) => overlaps(rect, r, 0))
}

/**
 * The first free cell of a grid that starts at the top-left block, so new
 * cards fill gaps next to the others instead of drifting away.
 */
export function freeSlot(rects: Rect[], w = CARD_W, h = CARD_H): { x: number; y: number } {
  if (rects.length === 0) return { x: 0, y: 0 }
  const left = Math.min(...rects.map((r) => r.x))
  const top = Math.min(...rects.map((r) => r.y))
  const columns = Math.max(2, Math.ceil(Math.sqrt(rects.length + 1)))
  for (let row = 0; row < 200; row++) {
    for (let column = 0; column < columns; column++) {
      const cell = { x: left + column * (CARD_W + GAP), y: top + row * (CARD_H + GAP), w, h }
      if (!rects.some((r) => overlaps(cell, r, GAP / 2 - 1))) return { x: cell.x, y: cell.y }
    }
  }
  return { x: left, y: Math.max(...rects.map((r) => r.y + r.h)) + GAP }
}

/** New positions that lay the blocks of a tab out in rows, in reading order, `GAP` apart. */
export function tidy(nodes: readonly BoardNode[], tab: string): Map<string, { x: number; y: number }> {
  const sorted = nodes
    .filter((n) => n.data.tab === tab && !n.parentId && !isNote(n) && !isInk(n) && !isImage(n) && !isCode(n))
    .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
  const columns = Math.max(1, Math.ceil(Math.sqrt(sorted.length)))
  const left = sorted.length ? Math.min(...sorted.map((n) => n.position.x)) : 0
  const top = sorted.length ? Math.min(...sorted.map((n) => n.position.y)) : 0
  const positions = new Map<string, { x: number; y: number }>()
  let y = snap(top)
  for (let start = 0; start < sorted.length; start += columns) {
    const row = sorted.slice(start, start + columns)
    let x = snap(left)
    for (const node of row) {
      positions.set(node.id, { x, y })
      x += size(node).w + GAP
    }
    y += Math.max(...row.map((node) => size(node).h)) + GAP
  }
  return positions
}

// ── groups ───────────────────────────────────────────────────

/**
 * Fits every group around its cards and drops groups left empty. Returns
 * the same array when nothing changes.
 */
export function fitGroups(nodes: BoardNode[]): BoardNode[] {
  let next = nodes
  for (const group of nodes.filter(isGroup)) {
    const members = next.filter((n) => n.parentId === group.id)
    if (members.length === 0) {
      next = next.filter((n) => n.id !== group.id)
      continue
    }
    const left = Math.min(...members.map((n) => n.position.x))
    const top = Math.min(...members.map((n) => n.position.y))
    const right = Math.max(...members.map((n) => n.position.x + size(n).w))
    const bottom = Math.max(...members.map((n) => n.position.y + size(n).h))
    const dx = GROUP_PAD - left
    const dy = GROUP_HEAD + GROUP_PAD - top
    const width = right - left + 2 * GROUP_PAD
    const height = bottom - top + GROUP_HEAD + 2 * GROUP_PAD
    if (dx === 0 && dy === 0 && group.width === width && group.height === height) continue
    next = next.map((n) => {
      if (n.id === group.id) return { ...n, position: { x: n.position.x - dx, y: n.position.y - dy }, width, height }
      if (n.parentId === group.id) return { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } }
      return n
    })
  }
  return next
}

/** Moves a card into a group, or out of any group with `null`, keeping it where it is on screen. */
export function reparent(nodes: BoardNode[], id: string, groupId: string | null): BoardNode[] {
  const node = nodes.find((n) => n.id === id)
  if (!node || (node.parentId ?? null) === groupId) return nodes
  const at = absolute(node, nodes)
  const group = groupId ? nodes.find((n) => n.id === groupId) : undefined
  const position = group ? { x: at.x - group.position.x, y: at.y - group.position.y } : at
  return nodes.map((n) => (n.id === id ? { ...n, parentId: group?.id, position, extent: undefined } : n))
}

/**
 * Puts the given cards in a new group: packed in rows at the place of the
 * first of them, and moved to free space if the frame would cover other cards.
 */
export function makeGroup(nodes: BoardNode[], ids: string[], tab: string, name: string): { nodes: BoardNode[]; id: string } {
  let next = nodes
  for (const id of ids) next = reparent(next, id, null)
  const members = next
    .filter((n) => ids.includes(n.id))
    .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
  const group: GroupNode = {
    id: newId('g'),
    type: 'group',
    position: { x: snap(members[0].position.x - GROUP_PAD), y: snap(members[0].position.y - GROUP_HEAD - GROUP_PAD) },
    width: 0,
    height: 0,
    dragHandle: '.group-drag',
    zIndex: -1,
    data: { kind: 'group', tab, name },
  }

  const columns = Math.ceil(Math.sqrt(members.length))
  const inside = new Map<string, { x: number; y: number }>()
  let y = GROUP_HEAD + GROUP_PAD
  for (let start = 0; start < members.length; start += columns) {
    const row = members.slice(start, start + columns)
    let x = GROUP_PAD
    for (const member of row) {
      inside.set(member.id, { x, y })
      x += size(member).w + GAP
    }
    y += Math.max(...row.map((member) => size(member).h)) + GAP
  }

  next = [group, ...next.map((n) => (inside.has(n.id) ? { ...n, parentId: group.id, position: inside.get(n.id)! } : n))]
  next = fitGroups(next)

  const frame = next.find((n) => n.id === group.id)!
  const others = next.filter((n) => n.data.tab === tab && !n.parentId && n.id !== group.id).map((n) => rectOf(n, next))
  const box = rectOf(frame, next)
  if (overlapsAny(box, others)) {
    const spot = freeSlot(others, box.w, box.h)
    next = next.map((n) => (n.id === group.id ? { ...n, position: spot } : n))
  }
  return { nodes: next, id: group.id }
}

/** After cards were dragged: each joins the group it was dropped on, or leaves its group. */
export function settle(nodes: BoardNode[], dragged: string[]): BoardNode[] {
  let next = nodes
  for (const id of dragged) {
    const node = next.find((n) => n.id === id)
    if (!node || !isTerminal(node)) continue
    const r = rectOf(node, next)
    const cx = r.x + r.w / 2
    const cy = r.y + r.h / 2
    const home = next
      .filter(isGroup)
      .filter((g) => g.data.tab === node.data.tab)
      .find((g) => {
        const box = rectOf(g, next)
        return cx >= box.x && cx <= box.x + box.w && cy >= box.y && cy <= box.y + box.h
      })
    next = reparent(next, id, home?.id ?? null)
  }
  return fitGroups(next)
}

/** Drops wires whose ends are gone. */
export function pruneWires(edges: Wire[], nodes: readonly BoardNode[]): Wire[] {
  const ids = new Set(nodes.map((n) => n.id))
  const kept = edges.filter((e) => ids.has(e.source) && ids.has(e.target))
  return kept.length === edges.length ? edges : kept
}

// ── sizes and names ──────────────────────────────────────────

/** Terminal size that roughly fits a card, until xterm measures it. */
export function estimateGrid(width = CARD_W, height = CARD_H): { cols: number; rows: number } {
  return {
    cols: Math.max(20, Math.floor((width - 26) / 7.8)),
    rows: Math.max(5, Math.floor((height - 48) / 15.6)),
  }
}

/** «claude 3»: a base name with the next free number. */
export function nextName(nodes: readonly BoardNode[], base: string): string {
  const taken = new Set(nodes.map((node) => node.data.name))
  for (let n = 1; ; n++) {
    const name = `${base} ${n}`
    if (!taken.has(name)) return name
  }
}
