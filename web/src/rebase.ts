/**
 * Two people saved one board at once (T-162, D-019): this page's save came
 * back 412. `rebase` puts this page's own changes, what `mine` changed since
 * `base` (the board this page last saved or took), onto `theirs` (the board
 * the server has now), so the page saves again instead of asking.
 *
 * Nodes, wires and workspaces go one by one, by id: one this page added,
 * changed or removed is as this page has it, any other is as the server has
 * it. A workspace's camera is this page's and does not count as a change.
 * The board's other fields go the same way, each as a whole. Wires whose end
 * is gone are dropped.
 *
 * All three are boards as `toCanvas` writes them (JSON Canvas).
 */

type Fields = Record<string, unknown>
type Item = Fields & { id?: unknown }

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

const fields = (value: unknown): Fields => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {})

const items = (list: unknown): Item[] => (Array.isArray(list) ? list.filter((item): item is Item => !!item && typeof item === 'object') : [])

function byId(list: unknown): Map<string, Item> {
  const map = new Map<string, Item>()
  for (const item of items(list)) if (typeof item.id === 'string' && !map.has(item.id)) map.set(item.id, item)
  return map
}

/** One list, item by item: `key` is what counts as a change. */
function mergeList(base: unknown, mine: unknown, theirs: unknown, key: (item: Item) => unknown = (item) => item): Item[] {
  const was = byId(base)
  const own = byId(mine)
  const changed = (id: string) => {
    const a = was.get(id)
    const b = own.get(id)
    return a === undefined || b === undefined ? a !== b : !same(key(a), key(b))
  }
  const out: Item[] = []
  const placed = new Set<string>()
  for (const item of items(theirs)) {
    if (typeof item.id !== 'string') {
      out.push(item)
      continue
    }
    if (placed.has(item.id)) continue
    placed.add(item.id)
    if (!changed(item.id)) out.push(item)
    else if (own.has(item.id)) out.push(own.get(item.id) as Item)
  }
  for (const [id, item] of own) if (!placed.has(id) && changed(id)) out.push(item)
  return out
}

/** The fields but `skip`: each is this page's if it changed it, else the server's. */
function mergeFields(base: Fields, mine: Fields, theirs: Fields, skip: string[]): Fields {
  const out: Fields = { ...theirs }
  for (const key of new Set([...Object.keys(base), ...Object.keys(mine)])) {
    if (skip.includes(key) || same(base[key], mine[key])) continue
    if (key in mine) out[key] = mine[key]
    else delete out[key]
  }
  return out
}

const withoutCamera = (tab: Item) => {
  const { viewport: _camera, ...rest } = tab
  return rest
}

export function rebase(base: unknown, mine: unknown, theirs: unknown): Fields {
  const [b, m, t] = [fields(base), fields(mine), fields(theirs)]
  const nodes = mergeList(b.nodes, m.nodes, t.nodes)
  const present = new Set(nodes.map((node) => node.id).filter((id): id is string => typeof id === 'string'))
  const edges = mergeList(b.edges, m.edges, t.edges).filter((edge) => present.has(edge.fromNode as string) && present.has(edge.toNode as string))
  const out: Fields = { ...mergeFields(b, m, t, ['nodes', 'edges', 'orch']), nodes, edges }

  const [bo, mo, to] = [fields(b.orch), fields(m.orch), fields(t.orch)]
  if ('orch' in m || 'orch' in t) {
    const orch = mergeFields(bo, mo, to, ['tabs'])
    if (Array.isArray(mo.tabs) || Array.isArray(to.tabs)) {
      const cameras = byId(mo.tabs)
      orch.tabs = mergeList(bo.tabs, mo.tabs, to.tabs, withoutCamera).map((tab) => {
        const camera = typeof tab.id === 'string' ? cameras.get(tab.id)?.viewport : undefined
        return camera === undefined ? tab : { ...tab, viewport: camera }
      })
    }
    out.orch = orch
  }
  return out
}
