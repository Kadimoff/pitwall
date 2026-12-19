// The task board as the kanban shows it (T-014).

import type { TaskMeta, TaskStatus } from './api'
import { L } from './i18n'

export const COLUMNS: { status: Exclude<TaskStatus, 'cancelled'>; label: string }[] = [
  { status: 'todo', label: L('Görüləcək', 'To do') },
  { status: 'in_progress', label: L('İşdə', 'In progress') },
  { status: 'review', label: 'Review' },
  { status: 'done', label: L('Bitib', 'Done') },
]

export const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: L('görüləcək', 'to do'),
  in_progress: L('işdə', 'in progress'),
  review: 'review',
  done: L('bitib', 'done'),
  cancelled: L('ləğv edildi', 'cancelled'),
}

/** Done or cancelled: a dependency in either no longer holds anyone up. */
export function settled(status: TaskStatus | undefined): boolean {
  return status === 'done' || status === 'cancelled'
}

/**
 * The accusative ending of a task ID read aloud: T-002-ni, T-009-u, T-013-ü,
 * T-020-ni. The number is read in Azerbaijani; its last word decides.
 */
export function accusative(id: string): string {
  const digits = /(\d+)$/.exec(id)?.[1]
  if (!digits) return 'i'
  const n = Number(digits)
  const ones = ['', 'i', 'ni', 'ü', 'ü', 'i', 'nı', 'ni', 'i', 'u']
  const tens = ['', 'u', 'ni', 'u', 'ı', 'ni', 'ı', 'i', 'i', 'ı']
  if (n % 10) return ones[n % 10]
  if (n % 100) return tens[(n % 100) / 10]
  if (n % 1000) return 'ü'
  return n ? 'i' : 'ı'
}

/** What an agent is told to take a task: «T-013-ü götür» (see AGENTS.md), «take T-013» in English. */
export function takeCommand(id: string): string {
  return L(`${id}-${accusative(id)} götür`, `take ${id}`)
}

/** Tasks a task waits on that are not done yet. */
export function waitingOn(task: TaskMeta, all: readonly TaskMeta[]): string[] {
  return task.depends_on.filter((id) => !settled(all.find((t) => t.id === id)?.status))
}

/** Same list, same order and same states: nothing to redraw. */
export function signature(tasks: readonly TaskMeta[]): string {
  return tasks.map((t) => `${t.id}:${t.status}:${t.claimed_by ?? ''}:${t.updated}:${t.title}`).join('|')
}

export function byId(a: TaskMeta, b: TaskMeta): number {
  return a.id.localeCompare(b.id, undefined, { numeric: true })
}

/** The file without its frontmatter, which the panel shows as chips. */
export function body(text: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text)
  return (match ? text.slice(match[0].length) : text).trim()
}
