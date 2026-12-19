// The command language of the board's command bar and the orchestrator card:
//
//   mətn              → from the bar: to the workspace's Main (T-203), opened if
//                       there is none; from an orchestrator: to the cards wired to it
//   @ad mətn          → only to the card called «ad» («claude 1» is @claude-1)
//   ad: mətn          → the same without @ (also «ad, mətn», and «shell-1 mətn»
//                       for a name with a number in it)
//   @hamı mətn        → every live card in the workspace (also @all)
//   spawn 2 codex     → two new codex cards
//   pause ad          → stop the card's process for now; resume ad → go on
//   kill ad           → end the card's process (asks to confirm)
//   pause/resume/kill hamı → the same for every card in the workspace
//   status            → who works, who waits, who is ready
//   kim bitirdi       → who is done (also «who finished»)

import { type AgentId, agentIds, knownAgent } from './agents'
import type { TerminalNode } from './board'
import { L } from './i18n'

export type Command =
  | { kind: 'spawn'; count: number; agent: AgentId }
  | { kind: 'mention'; target: TerminalNode; text: string }
  | { kind: 'all'; text: string }
  | { kind: 'pause' | 'resume' | 'kill'; target: TerminalNode }
  | { kind: 'pauseAll' | 'resumeAll' | 'killAll' }
  | { kind: 'status' }
  | { kind: 'finished' }
  | { kind: 'broadcast'; text: string }
  /** `@ad handoff codex`: the card's work goes to a new agent through a summary file. */
  | { kind: 'handoff'; from: TerminalNode; agent: AgentId }
  /** A name that is no card's, close to one that is: the bar asks «Bunu nəzərdə tuturdun?». */
  | { kind: 'guess'; said: string; choices: { target: TerminalNode; name: string; fixed: string }[]; message: string; bare: boolean }
  | { kind: 'error'; message: string }

const ALL = ['hamı', 'hami', 'all']
const VERBS: Record<string, 'pause' | 'resume' | 'kill'> = { pause: 'pause', resume: 'resume', kill: 'kill' }

export const MAX_SPAWN = 8

/** How a card is written after `@`: lower case, spaces as dashes. */
export function handle(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '-')
}

export function parseCommand(input: string, terminals: readonly TerminalNode[], options: { noGuess?: boolean } = {}): Command {
  const text = input.trim()
  if (!text) return { kind: 'error', message: L('Əmr boşdur', 'The command is empty') }

  const spawn = /^spawn(?:\s+(\d+))?\s+(\S+)$/i.exec(text)
  if (spawn) {
    const agent = spawn[2].toLowerCase()
    if (!knownAgent(agent)) {
      return { kind: 'error', message: L(`«${spawn[2]}» agenti yoxdur: ${agentIds().join(', ')}`, `No agent «${spawn[2]}»: ${agentIds().join(', ')}`) }
    }
    const count = Number(spawn[1] ?? 1)
    if (count < 1 || count > MAX_SPAWN) return { kind: 'error', message: L(`Bir dəfəyə 1–${MAX_SPAWN} agent`, `1–${MAX_SPAWN} agents at a time`) }
    return { kind: 'spawn', count, agent }
  }

  const lower = text.toLowerCase()
  if (lower === 'status' || lower === 'vəziyyət') return { kind: 'status' }
  if (/^(kim bitirdi|who finished)\??$/.test(lower)) return { kind: 'finished' }

  // pause / resume / kill: a card's name, with or without @. Anything else
  // (`kill 1234`, `kill %1`) is a shell command and goes out as written.
  const verb = /^(pause|resume|kill)\s+(.+)$/i.exec(text)
  if (verb) {
    const kind = VERBS[verb[1].toLowerCase()]
    const name = verb[2].trim().replace(/^@/, '')
    if (ALL.includes(name.toLowerCase())) return { kind: `${kind}All` }
    const found = findCard(name, terminals)
    if (found && !found.rest) return { kind, target: found.terminal }
    if (!/^[\d%-]/.test(name)) return { kind: 'error', message: unknownCard(name, terminals) }
  }

  if (text.startsWith('@')) {
    const rest = text.slice(1)
    const everyone = ALL.find((word) => rest.toLowerCase().startsWith(word) && /^(\s|$)/.test(rest.slice(word.length)))
    if (everyone) {
      const body = rest.slice(everyone.length).trim()
      if (!body) return { kind: 'error', message: L(`@${everyone} üçün mətn yaz`, `Write the text for @${everyone}`) }
      return { kind: 'all', text: body }
    }
    const found = findCard(rest, terminals)
    if (!found) {
      const said = rest.split(/\s/)[0].replace(/[:,]$/, '')
      return guessCard(said, rest.slice(rest.split(/\s/)[0].length), terminals, false) ?? { kind: 'error', message: unknownCard(said, terminals) }
    }
    if (!found.rest) return { kind: 'error', message: L(`@${handle(found.terminal.data.name)} üçün mətn yaz`, `Write the text for @${handle(found.terminal.data.name)}`) }
    const handoff = /^handoff(?:\s+(\S+))?$/i.exec(found.rest)
    if (handoff) {
      const who = `@${handle(found.terminal.data.name)}`
      if (!handoff[1]) return { kind: 'error', message: L(`Kimə? Məsələn: ${who} handoff codex`, `To whom? E.g.: ${who} handoff codex`) }
      const agent = handoff[1].toLowerCase()
      if (agent === 'shell' || !knownAgent(agent)) {
        return { kind: 'error', message: L(`«${handoff[1]}» agenti yoxdur: ${agentIds().filter((a) => a !== 'shell').join(', ')}`, `No agent «${handoff[1]}»: ${agentIds().filter((a) => a !== 'shell').join(', ')}`) }
      }
      return { kind: 'handoff', from: found.terminal, agent }
    }
    return { kind: 'mention', target: found.terminal, text: found.rest }
  }

  // A name without @ (P-44): «shell-1: ls», «Main, bunu böl», «claude 2 testləri yaz».
  const bare = findCard(text, terminals)
  if (bare && bare.rest && (bare.mark || /\d/.test(bare.form))) {
    if (/^handoff\b/i.test(bare.rest)) return parseCommand(`@${handle(bare.terminal.data.name)} ${bare.rest}`, terminals)
    return { kind: 'mention', target: bare.terminal, text: bare.rest }
  }
  // …and one mistyped: «sheel-1: ls», «shel-1 ls».
  const first = /^(\S+?)([:,])?\s+(\S.*)$/s.exec(text)
  if (first && !bare && !options.noGuess && (first[2] || /\d/.test(first[1]))) {
    const guess = guessCard(first[1], ` ${first[3]}`, terminals, true)
    if (guess) return guess
  }

  return { kind: 'broadcast', text }
}

/** «Bunu nəzərdə tuturdun?»: the close names (all equally close, S-59), and the command written with each. */
function guessCard(said: string, after: string, terminals: readonly TerminalNode[], bare: boolean): Command | null {
  const body = after.replace(/^[:,]/, '').trim()
  if (!body) return null
  const wanted = handle(said)
  const choices = closest(wanted, terminals.map((t) => handle(t.data.name))).flatMap((name) => {
    const target = terminals.find((t) => handle(t.data.name) === name)
    return target ? [{ target, name, fixed: `@${name} ${body}` }] : []
  })
  if (choices.length === 0) return null
  const named = orList(choices.map((c) => `@${c.name}`))
  return {
    kind: 'guess',
    said: wanted,
    choices,
    message: L(`«${wanted}» adlı kart yoxdur. Bunu nəzərdə tuturdun: ${named.az}?`, `No card named «${wanted}». Did you mean ${named.en}?`),
    bare,
  }
}

/** «a, b və ya c» / «a, b or c». */
export function orList(items: readonly string[]): { az: string; en: string } {
  if (items.length <= 1) return { az: items.join(''), en: items.join('') }
  const head = items.slice(0, -1).join(', ')
  const last = items[items.length - 1]
  return { az: `${head} və ya ${last}`, en: `${head} or ${last}` }
}

/**
 * The card whose name `text` starts with, and what follows the name; `mark`
 * says a «:» or «,» came right after it.
 */
function findCard(text: string, terminals: readonly TerminalNode[]): { terminal: TerminalNode; rest: string; form: string; mark: boolean } | null {
  const lower = text.toLowerCase()
  // The longest name wins, so «@claude-10» is not read as «@claude-1» + «0».
  const forms = terminals
    .flatMap((terminal) => [handle(terminal.data.name), terminal.data.name.toLowerCase()].map((form) => ({ terminal, form })))
    .sort((a, b) => b.form.length - a.form.length)
  for (const { terminal, form } of forms) {
    if (!lower.startsWith(form)) continue
    const after = text.slice(form.length)
    const mark = /^[:,]/.test(after)
    if (after && !mark && !/^\s/.test(after)) continue
    if (mark && after.length > 1 && !/^.\s/.test(after)) continue
    return { terminal, rest: (mark ? after.slice(1) : after).trim(), form, mark }
  }
  return null
}

/** «No such card», with the closest name when there is a likely one. */
function unknownCard(name: string, terminals: readonly TerminalNode[]): string {
  const said = handle(name.split(/\s/)[0])
  const guesses = closest(said, terminals.map((t) => handle(t.data.name)))
  const named = orList(guesses.map((g) => `@${g}`))
  return L(`«@${said}» adlı kart yoxdur${guesses.length ? `. Bunu nəzərdə tuturdun: ${named.az}?` : ''}`, `No card named «@${said}»${guesses.length ? `. Did you mean ${named.en}?` : ''}`)
}

/**
 * The names within two edits of `word` (typos, a swapped pair) that are
 * nearest, in the order given: all of them when several are equally near
 * (S-59: «shell-3» is as near «shell-1» as «shell-2»).
 */
export function closest(word: string, names: readonly string[]): string[] {
  let best = Infinity
  let found: string[] = []
  for (const name of new Set(names)) {
    const cost = distance(word, name)
    if (cost > Math.min(2, Math.floor(name.length / 3))) continue
    if (cost < best) {
      best = cost
      found = [name]
    } else if (cost === best) found.push(name)
  }
  return found
}

/** Edit distance, counting a swap of two neighbours as one edit. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
    }
  }
  return d[a.length][b.length]
}

/**
 * Names to offer while the cursor is in the first word, an unfinished
 * `@mention`; the command may already go on after it (S-125). A whole name
 * with a command after it is done: no list, so Enter sends it.
 */
export function suggestions(input: string, handles: readonly string[], caret = input.length): string[] {
  const typing = /^@(\S*)/.exec(input)
  if (!typing || caret < 1 || caret > typing[0].length) return []
  const prefix = typing[1].toLowerCase()
  if (input.slice(typing[0].length).trim() && handles.includes(prefix)) return []
  return handles.filter((h) => h.startsWith(prefix) && h !== prefix).slice(0, 6)
}

/** What all the names start with: «shell-» for shell-1, shell-2 and shell-3. */
export function sharedStart(names: readonly string[]): string {
  if (names.length === 0) return ''
  let start = names[0]
  for (const name of names) while (!name.startsWith(start)) start = start.slice(0, -1)
  return start
}
