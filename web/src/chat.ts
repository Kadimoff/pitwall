// What the agents say, in short (D-026): the chat each agent card shows, the
// bubbles over the cards, and the ones that travel along the wires between
// them. The chats are kept in the browser per project (`orch.chat.<project>`),
// like the Thread; bubbles and travels only live on the page.

import { useSyncExternalStore } from 'react'

export type ChatLine = {
  id: number
  /** Milliseconds since the Unix epoch. */
  at: number
  /** `say`: what it is doing; `reply`: to the person; `ask`: its question; `out`, `in`: a message it sent or got. */
  kind: 'say' | 'reply' | 'ask' | 'out' | 'in'
  text: string
  /** `out`: to whom; `in`: from whom («Sən»: the person). */
  who?: string
}

/** Lines kept per card. */
export const CHAT_MAX = 50
/** Cards kept per project, the ones that talked last. */
const CARDS_MAX = 100

type Chats = Readonly<Record<string, readonly ChatLine[]>>

const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const emit = () => listeners.forEach((listener) => listener())

// ── chats ────────────────────────────────────────────────────────

let key = ''
let chats: Chats = {}
const NONE: readonly ChatLine[] = []

function load(storageKey: string): Chats {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}')
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {}
    return Object.fromEntries(
      Object.entries(saved)
        .filter(([, lines]) => Array.isArray(lines))
        .map(([card, lines]) => [card, (lines as ChatLine[]).filter((l) => l && typeof l.text === 'string').slice(-CHAT_MAX)]),
    )
  } catch {
    return {}
  }
}

/** Switches to the chats of `project`. */
export function openChats(project: string): void {
  const next = `orch.chat.${project || 'Orch'}`
  if (next === key) return
  key = next
  chats = load(key)
  emit()
}

/** Adds a line to a card's chat; `at` for one said earlier. */
export function addToChat(card: string, line: Omit<ChatLine, 'id' | 'at'> & { at?: number }): void {
  if (!key) return
  const before = chats[card] ?? NONE
  const next = [...before, { ...line, id: (before.at(-1)?.id ?? 0) + 1, at: line.at ?? Date.now() }].slice(-CHAT_MAX)
  const all = Object.entries({ ...chats, [card]: next })
  if (all.length > CARDS_MAX) all.sort(([, a], [, b]) => (b.at(-1)?.at ?? 0) - (a.at(-1)?.at ?? 0)).splice(CARDS_MAX)
  chats = Object.fromEntries(all)
  try {
    window.localStorage.setItem(key, JSON.stringify(chats))
  } catch {
    // Storage refused: the chats still show until a reload.
  }
  emit()
}

export const chatOf = (card: string): readonly ChatLine[] => chats[card] ?? NONE

export function useChat(card: string): readonly ChatLine[] {
  return useSyncExternalStore(subscribe, () => chatOf(card))
}

// ── bubbles ──────────────────────────────────────────────────────

/** How long a bubble stays over its card. */
export const BUBBLE_MS = 6000

export type Bubble = { id: number; text: string; /** The card it came from, for a message. */ from?: string }

const bubbles = new Map<string, Bubble>()
let lastId = 0

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 200)

/** Shows a line over a card; a newer one takes its place. */
export function showBubble(card: string, text: string, from?: string): void {
  const words = oneLine(text)
  if (!words) return
  const id = (lastId += 1)
  bubbles.set(card, { id, text: words, from })
  emit()
  setTimeout(() => {
    if (bubbles.get(card)?.id !== id) return
    bubbles.delete(card)
    emit()
  }, BUBBLE_MS)
}

export const bubbleOf = (card: string): Bubble | undefined => bubbles.get(card)

export function useBubble(card: string): Bubble | undefined {
  return useSyncExternalStore(subscribe, () => bubbleOf(card))
}

// ── along the wires ──────────────────────────────────────────────

/** How long a message takes along one wire. */
export const LEG_MS = 900

/** One wire of a message's way; `reverse`: against the way the wire was drawn. */
export type Leg = { wire: string; reverse: boolean }
export type Travel = { id: number; text: string; reverse: boolean }

type WireEnds = { id: string; source: string; target: string }

/**
 * The wires from one card to another over the orchestrator they share: the
 * sender's to the hub, then the hub's to the receiver. `from` and `to` are the
 * nodes each may be wired by (the card, or its group). Empty when they share none.
 */
export function legsBetween(from: readonly string[], to: readonly string[], hubs: readonly string[], wires: readonly WireEnds[]): Leg[] {
  for (const hub of hubs) {
    const out = wires.find((w) => (w.source === hub && from.includes(w.target)) || (w.target === hub && from.includes(w.source)))
    const into = wires.find((w) => (w.source === hub && to.includes(w.target)) || (w.target === hub && to.includes(w.source)))
    // Two cards of one group hang on the same wire: nothing to travel.
    if (out && into && out.id !== into.id) {
      return [
        { wire: out.id, reverse: out.source === hub },
        { wire: into.id, reverse: into.target === hub },
      ]
    }
  }
  return []
}

const travels = new Map<string, Travel>()

const calm = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** Sends a message's bubble along `legs`, one after another, then shows it over `card`. */
export function sendBubble(legs: readonly Leg[], card: string, text: string, from: string): void {
  const words = oneLine(text)
  const step = (i: number) => {
    const leg = legs[i]
    if (!leg) return showBubble(card, words, from)
    const id = (lastId += 1)
    travels.set(leg.wire, { id, text: words, reverse: leg.reverse })
    emit()
    setTimeout(() => {
      if (travels.get(leg.wire)?.id === id) {
        travels.delete(leg.wire)
        emit()
      }
      step(i + 1)
    }, LEG_MS)
  }
  step(calm() ? legs.length : 0)
}

export function useTravel(wire: string): Travel | undefined {
  return useSyncExternalStore(subscribe, () => travels.get(wire))
}

// ── the terminal's last lines ────────────────────────────────────

/** Frames, rules and an empty prompt say nothing. */
const SILENT = /^[\s─-▟>❯›$#%]*$/

/** The last `count` lines that say something, top first, without their frames. */
export function tailLines(rows: readonly string[], count = 2): string[] {
  const said: string[] = []
  for (let i = rows.length - 1; i >= 0 && said.length < count; i--) {
    const text = rows[i].replace(/[─-▟]/g, ' ').trim()
    if (!SILENT.test(text)) said.unshift(text)
  }
  return said
}

// ── which face a card shows ──────────────────────────────────────

let faceHandler: ((card: string, face: 'chat' | 'terminal') => void) | null = null

/** The board keeps the choice in its file. */
export function onFace(handler: typeof faceHandler): void {
  faceHandler = handler
}

export function pickFace(card: string, face: 'chat' | 'terminal'): void {
  faceHandler?.(card, face)
}
