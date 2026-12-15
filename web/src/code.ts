import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import css from 'highlight.js/lib/languages/css'
import diff from 'highlight.js/lib/languages/diff'
import go from 'highlight.js/lib/languages/go'
import ini from 'highlight.js/lib/languages/ini'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import markdown from 'highlight.js/lib/languages/markdown'
import python from 'highlight.js/lib/languages/python'
import rust from 'highlight.js/lib/languages/rust'
import sql from 'highlight.js/lib/languages/sql'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'

for (const [name, language] of Object.entries({ bash, css, diff, go, ini, javascript, json, markdown, python, rust, sql, typescript, xml, yaml })) {
  hljs.registerLanguage(name, language)
}

const BY_EXTENSION: Record<string, string> = {
  rs: 'rust',
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  canvas: 'json',
  md: 'markdown',
  css: 'css',
  html: 'xml',
  xml: 'xml',
  svg: 'xml',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  py: 'python',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  cfg: 'ini',
  lock: 'ini',
  go: 'go',
  sql: 'sql',
  diff: 'diff',
  patch: 'diff',
}

/** The highlight.js language for a file, by its extension; null: plain text. */
export function languageOf(path: string): string | null {
  const name = path.split('/').pop() ?? ''
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''
  return BY_EXTENSION[ext] ?? null
}

/** The most lines a preview colours and shows. */
export const MAX_LINES = 2000

/**
 * The first `MAX_LINES` lines of `text`, coloured as HTML for `path`'s
 * language (highlight.js escapes the text), and how many lines there are.
 */
export function highlight(text: string, path: string): { html: string; lines: number; cut: boolean } {
  const all = text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n')
  const cut = all.length > MAX_LINES
  const shown = cut ? all.slice(0, MAX_LINES).join('\n') : all.join('\n')
  const language = languageOf(path)
  const html = language ? hljs.highlight(shown, { language, ignoreIllegals: true }).value : escapeHtml(shown)
  return { html, lines: Math.min(all.length, MAX_LINES), cut }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

/** A path the board may pin: relative, inside the project. */
export function isProjectPath(path: string): boolean {
  return path.length > 0 && !path.startsWith('/') && !path.includes('\0') && !path.split('/').some((part) => part === '..' || part === '')
}

export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
