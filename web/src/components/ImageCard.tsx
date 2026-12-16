import { useState } from 'react'
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react'
import { ImageOff, Lock } from 'lucide-react'
import { imageUrl, type ImageNode } from '../board'
import { useBoardApi } from '../boardApi'
import { useRenameRequest } from '../rename'
import { L } from '../i18n'

/**
 * A picture on the board. It keeps its proportions when resized; two clicks
 * write a caption on it.
 */
export function ImageCard({ id, data, selected }: NodeProps<ImageNode>) {
  const board = useBoardApi()
  const [state, setState] = useState<'loading' | 'ready' | 'missing'>('loading')
  const [editing, setEditing] = useState(false)
  useRenameRequest(id, () => !data.locked && setEditing(true))

  const commit = (value: string) => {
    setEditing(false)
    const caption = value.trim()
    if (caption !== (data.caption ?? '')) board.setCaption(id, caption)
  }

  return (
    <>
      <NodeResizer minWidth={60} minHeight={40} keepAspectRatio handleClassName="card-handle" lineClassName="card-line" isVisible={!data.locked} />
      <Handle type="source" position={Position.Left} id="l" className="port note-port" isConnectable={false} />
      <Handle type="source" position={Position.Right} id="r" className="port note-port" isConnectable={false} />
      <figure
        className={`picture is-${state}${selected ? ' is-selected' : ''}`}
        data-testid="image"
        onDoubleClick={() => !data.locked && setEditing(true)}
      >
        <img
          src={imageUrl(data.file)}
          alt={data.caption ?? L('Şəkil', 'Image')}
          draggable={false}
          onLoad={() => setState('ready')}
          onError={() => setState('missing')}
        />
        {state === 'missing' && (
          <span className="picture-missing">
            <ImageOff size={18} />
            {L('Şəkil tapılmadı', 'Image not found')}: {data.file}
          </span>
        )}
        {data.locked && (
          <span className="locked-mark note-lock" title={L('Kilidlidir: Laylar panelindən aç', 'Locked: unlock it in the Layers panel')} data-testid="locked-mark">
            <Lock size={11} />
          </span>
        )}
        {editing ? (
          <input
            className="picture-caption-input nodrag"
            defaultValue={data.caption ?? ''}
            autoFocus
            maxLength={120}
            placeholder={L('Şəkil haqqında qeyd…', 'A note about the image…')}
            onBlur={(event) => commit(event.currentTarget.value)}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === 'Enter') commit(event.currentTarget.value)
              if (event.key === 'Escape') setEditing(false)
            }}
            data-testid="image-caption-input"
          />
        ) : (
          data.caption && (
            <figcaption className="picture-caption" data-testid="image-caption">
              {data.caption}
            </figcaption>
          )
        )}
      </figure>
    </>
  )
}
