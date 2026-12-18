import { useSyncExternalStore } from 'react'
import { Bot, Feather, Goal, MousePointer2, SquareTerminal, Waypoints } from 'lucide-react'
import { AntigravityLogo, ClaudeLogo, CodexLogo, GeminiLogo, OpenCodeLogo, type AgentIcon } from './logos'
import { L } from './i18n'

/** An agent's id in the server's catalog (`GET /api/agents`), or `shell`. */
export type AgentId = string

export type Agent = {
  id: AgentId
  label: string
  blurb: string
  /** A lucide icon, or the agent's own mark (logos.tsx). */
  icon: AgentIcon
  /** Tint of the agent's badge; the board's accent stays the same for all. */
  tint: string
  /** It has a flag for running without asking. */
  yolo: boolean
  /** It can continue its last conversation. */
  resume: boolean
  /** Its CLI is on the server's PATH (as far as the board knows). */
  found: boolean
  /** How the server starts it, from the catalog. */
  command?: string
  /** From the person's own `catalog.json`. */
  custom?: boolean
}

/** The four the rail, the composer and the empty board offer first. */
export const AGENTS: readonly Agent[] = [
  { id: 'shell', label: 'Shell', blurb: L('Adi terminal', 'A plain terminal'), icon: SquareTerminal, tint: '#9aa0aa', yolo: false, resume: false, found: true },
  { id: 'claude', label: 'Claude Code', blurb: 'Plan, review, backend', icon: ClaudeLogo, tint: '#d97757', yolo: true, resume: true, found: true },
  { id: 'agy', label: 'Antigravity', blurb: 'Frontend (agy)', icon: AntigravityLogo, tint: '#3186ff', yolo: true, resume: true, found: true },
  { id: 'codex', label: 'Codex', blurb: 'Backend', icon: CodexLogo, tint: '#7a9dff', yolo: true, resume: true, found: true },
  { id: 'opencode', label: 'OpenCode', blurb: 'OpenRouter & NVIDIA', icon: OpenCodeLogo, tint: '#efb45c', yolo: true, resume: true, found: true },
]

/** How the other catalog agents look on the board. */
const LOOKS: Record<string, { icon: AgentIcon; tint: string; blurb: string }> = {
  gemini: { icon: GeminiLogo, tint: '#3186ff', blurb: 'Google Gemini CLI' },
  qwen: { icon: Waypoints, tint: '#a78bfa', blurb: 'Qwen Code' },
  cursor: { icon: MousePointer2, tint: '#d4d4d8', blurb: L('Cursor-un terminal agenti', "Cursor's terminal agent") },
  opencode: { icon: OpenCodeLogo, tint: '#efb45c', blurb: 'OpenRouter & NVIDIA' },
  goose: { icon: Feather, tint: '#c4e86b', blurb: L('Block-un açıq agenti', "Block's open agent") },
  aider: { icon: Goal, tint: '#4cc38a', blurb: L('Git ilə cüt proqramlaşdırma', 'Pair programming with git') },
}

type Listed = { id: string; label: string; command: string; found: boolean; yolo: boolean; resume: boolean; custom: boolean }

let catalog: Agent[] | null = null
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

function fromListed(item: Listed): Agent {
  const core = AGENTS.find((a) => a.id === item.id)
  const look = LOOKS[item.id] ?? { icon: Bot, tint: '#9aa0aa', blurb: item.custom ? L('Öz əmrin (catalog.json)', 'Your own command (catalog.json)') : item.command }
  return {
    ...(core ?? { ...look, id: item.id, label: item.label }),
    yolo: item.yolo,
    resume: item.resume,
    found: item.found,
    command: item.command,
    custom: item.custom,
  }
}

/** Asks the server for its catalog; an old server without one keeps the four. */
export function loadCatalog(): Promise<void> {
  loading ??= fetch('/api/agents')
    .then(async (response) => {
      if (!response.ok) return
      const list = (await response.json()) as Listed[]
      if (!Array.isArray(list)) return
      catalog = list.filter((item) => typeof item?.id === 'string').map(fromListed)
      for (const listener of listeners) listener()
    })
    .catch(() => {})
    .finally(() => {
      loading = null
    })
  return loading
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (!catalog && !loading) void loadCatalog()
  return () => listeners.delete(listener)
}

/** The whole catalog, the shell first; the four until the server answers. */
export function useCatalog(): readonly Agent[] {
  return useSyncExternalStore(subscribe, () => catalog ?? AGENTS)
}

export function agentOf(id: string): Agent {
  return (
    catalog?.find((agent) => agent.id === id) ??
    AGENTS.find((agent) => agent.id === id) ?? {
      id,
      label: id,
      blurb: '',
      icon: Bot,
      tint: '#9aa0aa',
      yolo: false,
      resume: false,
      found: false,
    }
  )
}

/** Looks like an agent id; whether the server knows it is `knownAgent`. */
export function isAgentId(value: unknown): value is AgentId {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,23}$/.test(value)
}

/** In the server's catalog (or one of the four before it has answered). */
export function knownAgent(id: string): boolean {
  return (catalog ?? AGENTS).some((agent) => agent.id === id)
}

/** The ids the board can start, for messages. */
export function agentIds(): string[] {
  return (catalog ?? AGENTS).map((agent) => agent.id)
}
