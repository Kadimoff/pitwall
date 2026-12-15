// Is the agent waiting for the person? Read off the bottom of its screen.
// Each CLI asks in its own words; the phrases live here, in one place.

import type { Terminal } from '@xterm/xterm'

/** Lines that mean «answer me before I go on». */
export const WAITING_PATTERNS: readonly RegExp[] = [
  // Claude Code: «Do you want to proceed?», «Do you want to make this edit to …?»
  /\bdo you want to (proceed|make this edit|create|run|allow|continue|overwrite)\b/i,
  // Codex: «Would you like to run the following command?», «… make the following edits?»
  /\bwould you like to (run|make|apply|proceed|allow)\b/i,
  // Antigravity and other Gemini-style CLIs: «Allow execution of …?», «Yes, allow once»
  /\ballow (execution|this|command|once|always)\b/i,
  /\byes, (allow|proceed|and don'?t ask)\b/i,
  // Antigravity's tool menu: «Allow calling this tool?», «4. No, deny tool call»,
  // «5. No, and always deny tool 'tasks/send_message' in this conversation».
  /\ballow calling (this|the) tool\b/i,
  /\b(yes, allow|no, deny) tool call\b/i,
  /\b(yes|no), and always (allow|deny)( tool| access)?\b/i,
  // A numbered menu whose picked first answer is «Yes».
  /^[❯›>▶●]\s*1\.\s*yes\b/i,
  // Trusting a new folder, which all three ask first («Yes, I trust this folder»).
  /\btrust (this|the files in this) folder\b/i,
  // Menu footers: Claude «enter to confirm · esc to cancel», Antigravity «↑/↓ Navigate · enter Confirm»
  // or «↑/↓ Navigate · tab Amend».
  /\benter to (confirm|select|continue)\b/i,
  /\benter confirm\b/i,
  /↑\/↓ navigate\b.*\b(confirm|amend|select)\b/i,
  // Plain prompts.
  /\((y\/n|yes\/no)\)\s*\??\s*$|\[(y\/n|Y\/n|y\/N)\]\s*:?\s*$/,
  /\bpress enter to (continue|confirm)\b/i,
  /\bwaiting for (your )?(approval|confirmation)\b/i,
]

/** How many non-empty lines from the bottom of the screen are read. A long
 * menu is still caught by its last answers and its footer; more lines would
 * keep an answered menu that a plain shell leaves on screen counted as waiting. */
const NEAR = 8

/** The last few non-empty lines on the screen, bottom first. */
export function bottomLines(term: Terminal, count = NEAR): string[] {
  const buffer = term.buffer.active
  const lines: string[] = []
  const last = buffer.baseY + term.rows - 1
  for (let y = last; y >= 0 && y > last - term.rows - 1 && lines.length < count; y--) {
    const text = buffer.getLine(y)?.translateToString(true).trim()
    if (text) lines.push(text.replace(/^[│|┃]\s*/, '').replace(/\s*[│|┃]$/, ''))
  }
  return lines
}

export function asksPerson(lines: readonly string[]): boolean {
  return lines.some((line) => WAITING_PATTERNS.some((pattern) => pattern.test(line)))
}
