// A workspace's brain (T-205): its shared notes as a graph, as Obsidian
// draws a vault. The server gives the nodes (notes, the tasks they name, the
// ones who wrote them, notes linked to but not written yet) and the lines;
// this lays them out, the same way each time for the same brain, so a poll
// that brings nothing new moves nothing.

export type BrainKind = 'note' | 'task' | 'author' | 'missing'
export type BrainNode = { id: string; kind: BrainKind; label: string; entries: number; updated_ms: number; degree: number }
export type BrainEdge = { from: string; to: string; kind: 'link' | 'task' | 'author' }
export type Brain = { nodes: BrainNode[]; edges: BrainEdge[] }
export type Placed = BrainNode & { x: number; y: number; r: number }

/** A node's size: a note grows with what meets it, the most linked the largest. */
export function radiusOf(node: Pick<BrainNode, 'kind' | 'degree'>): number {
  const grow = Math.sqrt(Math.max(0, node.degree))
  if (node.kind === 'note') return Math.min(20, 6 + 2.4 * grow)
  if (node.kind === 'missing') return 4.5
  return Math.min(12, 4 + 1.4 * grow)
}

/** A number from a string, the same each time: where a node starts. */
function hash(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) / 4294967296
}

/**
 * Where each node goes in a `width` × `height` box: lines pull their ends
 * together, every node pushes the others off, and a light pull to the middle
 * keeps the islands in sight (Fruchterman–Reingold). The same brain gives the
 * same places.
 */
export function layout(brain: Brain, width: number, height: number): Placed[] {
  const n = brain.nodes.length
  if (n === 0) return []
  // Room for the names left and right, and for the key below.
  const side = Math.min(64, width / 6)
  const top = 28
  const bottom = Math.min(48, height / 5)
  const w = Math.max(40, width - side * 2)
  const h = Math.max(40, height - top - bottom)
  const cx = side + w / 2
  const cy = top + h / 2
  const k = Math.sqrt((w * h) / n) * 0.6
  const index = new Map(brain.nodes.map((node, i) => [node.id, i]))
  const xs = new Float64Array(n)
  const ys = new Float64Array(n)
  brain.nodes.forEach((node, i) => {
    const angle = hash(node.id) * Math.PI * 2
    const dist = 0.2 + 0.8 * hash(`${node.id}·r`)
    xs[i] = cx + Math.cos(angle) * dist * (w / 2)
    ys[i] = cy + Math.sin(angle) * dist * (h / 2)
  })
  const edges = brain.edges.flatMap((e) => {
    const a = index.get(e.from)
    const b = index.get(e.to)
    return a === undefined || b === undefined || a === b ? [] : [[a, b] as const]
  })
  const steps = n > 150 ? 120 : 260
  const dx = new Float64Array(n)
  const dy = new Float64Array(n)
  let heat = Math.min(w, h) / 6
  for (let step = 0; step < steps; step++) {
    dx.fill(0)
    dy.fill(0)
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let ox = xs[i] - xs[j]
        let oy = ys[i] - ys[j]
        let d2 = ox * ox + oy * oy
        if (d2 < 0.01) {
          ox = 0.1 * (hash(`${i}-${j}`) - 0.5)
          oy = 0.1
          d2 = ox * ox + oy * oy
        }
        const push = (k * k) / d2
        dx[i] += ox * push
        dy[i] += oy * push
        dx[j] -= ox * push
        dy[j] -= oy * push
      }
    }
    for (const [a, b] of edges) {
      const ox = xs[a] - xs[b]
      const oy = ys[a] - ys[b]
      const d = Math.sqrt(ox * ox + oy * oy) || 0.01
      const pull = d / k
      dx[a] -= ox * pull
      dy[a] -= oy * pull
      dx[b] += ox * pull
      dy[b] += oy * pull
    }
    for (let i = 0; i < n; i++) {
      dx[i] += (cx - xs[i]) * 0.08 * (k / 40)
      dy[i] += (cy - ys[i]) * 0.08 * (k / 40)
      const len = Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i]) || 1
      const move = Math.min(len, heat)
      xs[i] = Math.min(side + w, Math.max(side, xs[i] + (dx[i] / len) * move))
      ys[i] = Math.min(top + h, Math.max(top, ys[i] + (dy[i] / len) * move))
    }
    heat = Math.max(0.5, heat * 0.975)
  }
  return brain.nodes.map((node, i) => ({ ...node, x: xs[i], y: ys[i], r: radiusOf(node) }))
}

/** The nodes one line away from `id`, and `id` itself. */
export function neighbours(brain: Brain, id: string): Set<string> {
  const near = new Set([id])
  for (const e of brain.edges) {
    if (e.from === id) near.add(e.to)
    if (e.to === id) near.add(e.from)
  }
  return near
}

/** A brain written as one string, to know when a poll brought something new. */
export const brainKey = (brain: Brain): string =>
  `${brain.nodes.map((n) => `${n.id}:${n.degree}:${n.entries}`).join('|')}#${brain.edges.map((e) => `${e.from}>${e.to}`).join('|')}`
