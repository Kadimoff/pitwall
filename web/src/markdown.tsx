// Enough Markdown for the vault's notes (T-052): frontmatter, headings,
// lists and check items, quotes, code blocks, tables, rules, and links,
// [[wiki links]] included. Text only: no raw HTML is ever rendered.

import { Fragment, type ReactNode } from 'react'
import { L } from './i18n'

/** The `---` block at the top as key/value pairs, and the rest. */
export function splitFrontmatter(text: string): { meta: [string, string][]; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(text)
  if (!match) return { meta: [], body: text }
  const meta = match[1]
    .split('\n')
    .map((line) => /^([\w-]+):\s*(.*)$/.exec(line))
    .filter((m): m is RegExpExecArray => !!m && m[2].trim() !== '')
    .map((m): [string, string] => [m[1], m[2].trim()])
  return { meta, body: text.slice(match[0].length) }
}

type Links = { onLink: (target: string) => void; exists: (target: string) => boolean }

function inline(text: string, links: Links, key: string): ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[\[[^\]]+\]\]|\[[^\]]+\]\([^)\s]+\))/g).map((part, i) => {
    const k = `${key}-${i}`
    if (part.startsWith('`') && part.endsWith('`') && part.length > 1) return <code key={k}>{part.slice(1, -1)}</code>
    if (part.startsWith('**') && part.endsWith('**') && part.length > 3) return <strong key={k}>{part.slice(2, -2)}</strong>
    const wiki = /^\[\[([^\]|#]+)(#[^\]|]*)?(\|([^\]]+))?\]\]$/.exec(part)
    if (wiki) {
      const target = wiki[1].trim()
      const label = wiki[4] ?? target
      return links.exists(target) ? (
        <button key={k} type="button" className="wiki" onClick={() => links.onLink(target)} data-testid="wiki-link">
          {label}
        </button>
      ) : (
        <span key={k} className="wiki is-missing" title={L('Belə qeyd yoxdur', 'No such note')} data-testid="wiki-missing">
          {label}
        </span>
      )
    }
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part)
    if (link && /^https?:\/\//.test(link[2])) {
      return (
        <a key={k} href={link[2]} target="_blank" rel="noreferrer">
          {link[1]}
        </a>
      )
    }
    return <Fragment key={k}>{part}</Fragment>
  })
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())

export function NoteView({ text, onLink, exists }: { text: string } & Links) {
  const links = { onLink, exists }
  const lines = text.split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i].trimEnd()
    const key = `b${i}`
    if (line.startsWith('```')) {
      const code: string[] = []
      i++
      while (i < lines.length && !lines[i].startsWith('```')) code.push(lines[i++])
      i++
      blocks.push(
        <pre key={key}>
          <code>{code.join('\n')}</code>
        </pre>,
      )
      continue
    }
    if (line.startsWith('|')) {
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        if (!/^\|?\s*:?-{2,}/.test(lines[i].trim())) rows.push(cells(lines[i]))
        i++
      }
      const [head, ...body] = rows
      blocks.push(
        <table key={key}>
          <thead>
            <tr>{head.map((c, j) => <th key={j}>{inline(c, links, `${key}h${j}`)}</th>)}</tr>
          </thead>
          <tbody>
            {body.map((row, r) => (
              <tr key={r}>{row.map((c, j) => <td key={j}>{inline(c, links, `${key}${r}-${j}`)}</td>)}</tr>
            ))}
          </tbody>
        </table>,
      )
      continue
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const items: ReactNode[] = []
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
        const item = lines[i].trimEnd()
        const depth = Math.min(3, Math.floor((item.length - item.trimStart().length) / 2))
        const check = /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/.exec(item)
        const rest = item.replace(/^\s*([-*]|\d+\.)\s+/, '')
        items.push(
          check ? (
            <li key={i} className={`check${check[1] !== ' ' ? ' is-done' : ''}`} style={{ marginLeft: depth * 16 }}>
              <span className="check-box">{check[1] !== ' ' ? '✓' : ''}</span>
              <span>{inline(check[2], links, `l${i}`)}</span>
            </li>
          ) : (
            <li key={i} style={{ marginLeft: depth * 16 }}>
              {inline(rest, links, `l${i}`)}
            </li>
          ),
        )
        i++
      }
      blocks.push(<ul key={key}>{items}</ul>)
      continue
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line)
    if (heading) blocks.push(<div key={key} className={`note-h note-h${heading[1].length}`}>{inline(heading[2], links, key)}</div>)
    else if (/^-{3,}$/.test(line)) blocks.push(<hr key={key} />)
    else if (line.startsWith('>')) blocks.push(<blockquote key={key}>{inline(line.replace(/^>\s?/, ''), links, key)}</blockquote>)
    else if (line.trim()) blocks.push(<p key={key}>{inline(line, links, key)}</p>)
    i++
  }
  return <div className="note-view markdown">{blocks}</div>
}
