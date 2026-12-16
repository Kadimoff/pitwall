import { useMemo } from 'react'
import { highlight } from '../code'
import { L } from '../i18n'

/** Coloured code with line numbers; the first 2000 lines. */
export function CodeView({ text, path, className = '' }: { text: string; path: string; className?: string }) {
  const { html, lines, cut } = useMemo(() => highlight(text, path), [text, path])
  return (
    <div className={`code-view ${className}`} data-testid="code-view">
      <pre className="code-gutter" aria-hidden="true">
        {Array.from({ length: lines }, (_, i) => i + 1).join('\n')}
      </pre>
      {/* highlight.js escapes the file's text; only its own spans are HTML. */}
      <pre className="code-text hljs">
        <code dangerouslySetInnerHTML={{ __html: html }} />
        {cut && <span className="code-cut">{L(`… ilk ${lines} sətir göstərilir`, `… the first ${lines} lines are shown`)}</span>}
      </pre>
    </div>
  )
}
