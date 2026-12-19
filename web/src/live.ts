// The board live in server mode (T-208, `docs/server-rejimi.md` §5).
//
// Asking every two seconds (T-157) let a change reach the others in one to
// three seconds, and a dragged card only moved for them once it was let go.
// `/ws/board` brings each save at once, as this person's view, and the places
// of cards someone else is dragging while they drag them. Those cards are
// shown there ("ghosts") until the save with their new place comes; nothing
// of a ghost goes into the board or is saved. Asking stays as a fallback.

/** A card's place, as React Flow has it (relative to its group, if in one). */
export type LivePlace = { id: string; x: number; y: number }

export type LiveMessage =
  | { t: 'hello'; version: string }
  | { t: 'board'; version: string; board: unknown }
  | { t: 'move'; by: string; tab: string; nodes: LivePlace[] }
  | { t: 'behind' }

/** Cards someone else is dragging: where to show them, and until when. */
export type Ghosts = ReadonlyMap<string, { x: number; y: number; until: number }>

export const NO_GHOSTS: Ghosts = new Map()
/** A ghost not moved for this long goes: the drag ended without a save, or the socket dropped. */
export const GHOST_MS = 4000
/** How often this page sends where its dragged cards are: about 25 times a second. */
export const MOVE_EVERY_MS = 40

const isPlace = (value: unknown): value is LivePlace => {
  const p = value as LivePlace
  return !!p && typeof p.id === 'string' && Number.isFinite(p.x) && Number.isFinite(p.y)
}

/** A message from `/ws/board`, or null for anything else. */
export function parseLive(text: string): LiveMessage | null {
  let data: Record<string, unknown>
  try {
    data = JSON.parse(text) as Record<string, unknown>
  } catch {
    return null
  }
  if (!data || typeof data !== 'object') return null
  switch (data.t) {
    case 'hello':
      return typeof data.version === 'string' ? { t: 'hello', version: data.version } : null
    case 'board':
      return typeof data.version === 'string' && data.board && typeof data.board === 'object' ? { t: 'board', version: data.version, board: data.board } : null
    case 'move':
      return typeof data.by === 'string' && typeof data.tab === 'string' && Array.isArray(data.nodes)
        ? { t: 'move', by: data.by, tab: data.tab, nodes: data.nodes.filter(isPlace) }
        : null
    case 'behind':
      return { t: 'behind' }
    default:
      return null
  }
}

/** `ghosts` with the cards of a move, but not those in `skip` (the ones this page drags itself). */
export function withMove(ghosts: Ghosts, places: readonly LivePlace[], now: number, skip: ReadonlySet<string> = new Set()): Ghosts {
  const kept = places.filter((p) => !skip.has(p.id))
  if (kept.length === 0) return ghosts
  const next = new Map(ghosts)
  for (const p of kept) next.set(p.id, { x: p.x, y: p.y, until: now + GHOST_MS })
  return next
}

/** `ghosts` without those past their time; the same map when none is. */
export function expire(ghosts: Ghosts, now: number): Ghosts {
  if (ghosts.size === 0) return ghosts
  let changed = false
  const next = new Map(ghosts)
  for (const [id, ghost] of ghosts) {
    if (ghost.until <= now) {
      next.delete(id)
      changed = true
    }
  }
  return changed ? next : ghosts
}

/**
 * `ghosts` without the cards a board now has at their ghost's place: the save
 * of that drag came. A ghost the board does not agree with stays until its
 * time is up, so a save of something else does not throw back a card that is
 * still being dragged. The same map when none goes.
 */
export function settled(ghosts: Ghosts, nodes: readonly { id: string; position: { x: number; y: number } }[]): Ghosts {
  if (ghosts.size === 0) return ghosts
  const next = new Map(ghosts)
  for (const node of nodes) {
    const ghost = ghosts.get(node.id)
    if (ghost && Math.abs(ghost.x - node.position.x) < 0.5 && Math.abs(ghost.y - node.position.y) < 0.5) next.delete(node.id)
  }
  return next.size === ghosts.size ? ghosts : next
}

/**
 * The nodes as they show: a ghosted card at its ghost's place, gliding there
 * (moves come 25 times a second). The same array when no ghost applies.
 */
export function placeGhosts<T extends { id: string; position: { x: number; y: number }; style?: object }>(nodes: T[], ghosts: Ghosts): T[] {
  if (ghosts.size === 0) return nodes
  let changed = false
  const out = nodes.map((node) => {
    const ghost = ghosts.get(node.id)
    if (!ghost) return node
    changed = true
    return { ...node, position: { x: ghost.x, y: ghost.y }, style: { ...node.style, transition: `transform ${MOVE_EVERY_MS * 2}ms linear` } }
  })
  return changed ? out : nodes
}

/** `/ws/board` of the server this page came from. */
export function boardSocketUrl(location: { protocol: string; host: string }): string {
  return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws/board`
}

export type LiveLink = {
  /** Whether the socket is open now. */
  open(): boolean
  /** Sends where this page's dragged cards are; false when the socket is not open. */
  move(tab: string, nodes: readonly LivePlace[]): boolean
  close(): void
}

/** How long to wait before the `attempt`th reconnect: 0.5 s, doubling, at most 10 s. */
export function backoff(attempt: number): number {
  return Math.min(10_000, 500 * 2 ** Math.max(0, attempt))
}

/** Opens `/ws/board` and keeps it open, reconnecting after a drop. */
export function connectLive(onMessage: (message: LiveMessage) => void, onOpen: () => void = () => {}): LiveLink {
  let socket: WebSocket | null = null
  let closed = false
  let attempt = 0
  let timer: number | undefined
  const connect = () => {
    if (closed) return
    const ws = new WebSocket(boardSocketUrl(window.location))
    socket = ws
    ws.onopen = () => {
      attempt = 0
      onOpen()
    }
    ws.onmessage = (event) => {
      if (typeof event.data !== 'string') return
      const message = parseLive(event.data)
      if (message) onMessage(message)
    }
    ws.onclose = () => {
      if (socket === ws) socket = null
      if (closed) return
      timer = window.setTimeout(connect, backoff(attempt++))
    }
  }
  connect()
  return {
    open: () => socket?.readyState === WebSocket.OPEN,
    move(tab, nodes) {
      if (socket?.readyState !== WebSocket.OPEN || nodes.length === 0) return false
      socket.send(JSON.stringify({ t: 'move', tab, nodes: nodes.map(({ id, x, y }) => ({ id, x, y })) }))
      return true
    },
    close() {
      closed = true
      window.clearTimeout(timer)
      socket?.close()
      socket = null
    },
  }
}
