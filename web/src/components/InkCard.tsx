import { useMemo } from 'react'
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react'
import { inkPath, type InkNode } from '../board'
import { inkColor } from '../theme'

/** A freehand stroke; resizing stretches it. */
export function InkCard({ data, selected }: NodeProps<InkNode>) {
  const d = useMemo(() => inkPath(data.points), [data.points])
  return (
    <>
      <NodeResizer minWidth={4} minHeight={4} handleClassName="card-handle" lineClassName="card-line" isVisible={!data.locked} />
      <Handle type="source" position={Position.Left} id="l" className="port note-port" isConnectable={false} />
      <Handle type="source" position={Position.Right} id="r" className="port note-port" isConnectable={false} />
      <svg
        className={`ink${selected ? ' is-selected' : ''}`}
        viewBox={`0 0 ${data.box[0]} ${data.box[1]}`}
        preserveAspectRatio="none"
        data-testid="ink"
      >
        <path className="ink-hit" d={d} strokeWidth={Math.max(14, data.stroke + 10)} vectorEffect="non-scaling-stroke" />
        <path className="ink-path" d={d} stroke={data.tint} style={{ stroke: inkColor(data.tint) }} strokeWidth={data.stroke} />
      </svg>
    </>
  )
}
