import { useCallback, useEffect, useState } from 'react'
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react'
import { FileCode2, FolderOpen, Lock, RotateCw, X } from 'lucide-react'
import { api, ApiError, type FsText } from '../api'
import type { CodeNode } from '../board'
import { useBoardApi } from '../boardApi'
import { CodeView } from './CodeView'

type Loaded = { state: 'loading' } | { state: 'ready'; file: FsText } | { state: 'error'; message: string }

/** Why a file could not be shown, in the board's words. */
export function fileProblem(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return 'Sirr ola bilər: bu fayl göstərilmir.'
    if (error.status === 404) return 'Fayl tapılmadı.'
    if (error.status === 400) return 'Bu yol layihənin içində deyil.'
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
    api.fsRead(data.file).then(
      (file) => setLoaded({ state: 'ready', file }),
      (error) => setLoaded({ state: 'error', message: fileProblem(error) }),
    )
  }, [data.file])
  useEffect(load, [load])

  const slash = data.file.lastIndexOf('/')
  const folder = slash >= 0 ? data.file.slice(0, slash + 1) : ''
  const name = data.file.slice(slash + 1)

  return (
    <>
      <NodeResizer minWidth={280} minHeight={160} handleClassName="card-handle" lineClassName="card-line" isVisible={!data.locked} />
      <Handle type="source" position={Position.Left} id="l" className="port note-port" isConnectable={false} />
      <Handle type="source" position={Position.Right} id="r" className="port note-port" isConnectable={false} />
      <div className={`card code-card${selected ? ' is-selected' : ''}`} data-testid="code-card" data-file={data.file}>
        <header className="card-head card-drag">
          <span className="code-icon">
            <FileCode2 size={13} />
          </span>
          <span className="code-path" title={data.file}>
            <span className="code-folder">{folder}</span>
            <span className="code-name">{name}</span>
          </span>
          {loaded.state === 'ready' && loaded.file.truncated && <span className="code-badge">kəsilib</span>}
          {data.locked && (
            <span className="locked-mark" title="Kilidlidir: Laylar panelindən aç" data-testid="locked-mark">
              <Lock size={11} />
            </span>
          )}
          <span className="card-actions nodrag">
            <button type="button" className="icon-button" onClick={load} title="Yenidən oxu" aria-label="Yenidən oxu" data-testid="code-reload">
              <RotateCw size={13} />
            </button>
            <button type="button" className="icon-button" onClick={() => board.openFile(data.file)} title="Fayllar panelində aç" aria-label="Fayllar panelində aç" data-testid="code-open">
              <FolderOpen size={13} />
            </button>
            <button
              type="button"
              className="icon-button"
              onClick={() => board.close(id)}
              disabled={data.locked}
              title={data.locked ? 'Kilidlidir: bağlamaq üçün əvvəl kilidi aç' : 'Bağla'}
              aria-label="Bağla"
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
              <p className="code-problem">İkili fayl: mətn kimi göstərilmir.</p>
            ) : (
              <CodeView text={loaded.file.text} path={data.file} />
            ))}
        </div>
      </div>
    </>
  )
}
