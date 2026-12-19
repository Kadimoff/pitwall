import { useCallback, useEffect, useState } from 'react'
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react'
import { FileCode2, FolderOpen, Lock, RotateCw, X } from 'lucide-react'
import { api, ApiError, type FsText } from '../api'
import type { CodeNode } from '../board'
import { useBoardApi } from '../boardApi'
import { CodeView } from './CodeView'
import { L } from '../i18n'

type Loaded = { state: 'loading' } | { state: 'ready'; file: FsText } | { state: 'error'; message: string }

/** Why a file could not be shown, in the board's words. */
export function fileProblem(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return L('Sirr ola bilər: bu fayl göstərilmir.', 'It may hold a secret: this file is not shown.')
    if (error.status === 404) return L('Fayl tapılmadı.', 'File not found.')
    if (error.status === 400) return L('Bu yol layihənin içində deyil.', 'This path is not inside the project.')
  }
  return error instanceof Error ? error.message : String(error)
}

/**
 * A project file pinned to the board: its path, coloured code with line
 * numbers, read again on «Yenilə». Selected, the code scrolls under the
 * wheel; otherwise the wheel moves the board.
 */
export function CodeCard({ id, data, selected }: NodeProps<CodeNode>) {
  const board = useBoardApi()
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' })
  const load = useCallback(() => {
    setLoaded({ state: 'loading' })
    // A file of a repo card's clone (D-024), else of the open project.
    api.fsRead(data.file, data.repo !== undefined ? { tab: data.tab, repo: data.repo } : undefined).then(
      (file) => setLoaded({ state: 'ready', file }),
      (error) => setLoaded({ state: 'error', message: fileProblem(error) }),
    )
  }, [data.file, data.repo, data.tab])
  useEffect(load, [load])

  const slash = data.file.lastIndexOf('/')
  const folder = slash >= 0 ? data.file.slice(0, slash + 1) : ''
  const name = data.file.slice(slash + 1)

  return (
    <>
      <NodeResizer minWidth={280} minHeight={160} handleClassName="card-handle" lineClassName="card-line" isVisible={!data.locked} />
      <Handle type="source" position={Position.Left} id="l" className="port note-port" isConnectable={false} />
      <Handle type="source" position={Position.Right} id="r" className="port note-port" isConnectable={false} />
      <div className={`card code-card${selected ? ' is-selected' : ''}`} data-testid="code-card" data-file={data.file} data-repo={data.repo}>
        <header className="card-head card-drag">
          <span className="code-icon">
            <FileCode2 size={13} />
          </span>
          <span className="code-path" title={data.file}>
            <span className="code-folder">{folder}</span>
            <span className="code-name">{name}</span>
          </span>
          {loaded.state === 'ready' && loaded.file.truncated && <span className="code-badge">{L('kəsilib', 'cut short')}</span>}
          {data.locked && (
            <span className="locked-mark" title={L('Kilidlidir: Laylar panelindən aç', 'Locked: unlock it in the Layers panel')} data-testid="locked-mark">
              <Lock size={11} />
            </span>
          )}
          <span className="card-actions nodrag">
            <button type="button" className="icon-button" onClick={load} title={L('Yenidən oxu', 'Read again')} aria-label={L('Yenidən oxu', 'Read again')} data-testid="code-reload">
              <RotateCw size={13} />
            </button>
            {data.repo === undefined && (
              <button type="button" className="icon-button" onClick={() => board.openFile(data.file)} title={L('Fayllar panelində aç', 'Open in the Files panel')} aria-label={L('Fayllar panelində aç', 'Open in the Files panel')} data-testid="code-open">
                <FolderOpen size={13} />
              </button>
            )}
            <button
              type="button"
              className="icon-button"
              onClick={() => board.close(id)}
              disabled={data.locked}
              title={data.locked ? L('Kilidlidir: bağlamaq üçün əvvəl kilidi aç', 'Locked: unlock it first to close it') : L('Bağla', 'Close')}
              aria-label={L('Bağla', 'Close')}
            >
              <X size={15} />
            </button>
          </span>
        </header>
        <div className={`code-body nodrag${selected ? ' nowheel' : ''}`}>
          {loaded.state === 'loading' && <div className="code-loading" />}
          {loaded.state === 'error' && (
            <p className="code-problem" data-testid="code-problem">
              {loaded.message}
            </p>
          )}
          {loaded.state === 'ready' &&
            (loaded.file.binary ? (
              <p className="code-problem">{L('İkili fayl: mətn kimi göstərilmir.', 'A binary file: not shown as text.')}</p>
            ) : (
              <CodeView text={loaded.file.text} path={data.file} />
            ))}
        </div>
      </div>
    </>
  )
}
