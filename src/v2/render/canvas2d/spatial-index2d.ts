import type { BoundsMm, PointMm } from '@sceneweave/core'

const CELL_SIZE_MM = 8000
const MAX_CELLS_PER_ITEM = 16
const INDEX_BATCH = 384
export const MIN_INDEXED_ITEMS = 48

export function boundsOfPlanPoints(points: readonly PointMm[], paddingMm = 0): BoundsMm | undefined {
  if (!points.length) return
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  for (const { x, y } of points) {
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
  }
  return { x: left - paddingMm, y: top - paddingMm, width: right - left + 2 * paddingMm, height: bottom - top + 2 * paddingMm }
}

export function pointBounds(point: PointMm, paddingMm = 0): BoundsMm {
  return { x: point.x - paddingMm, y: point.y - paddingMm, width: 2 * paddingMm, height: 2 * paddingMm }
}

export function overlapBounds(a: BoundsMm, b: BoundsMm, paddingMm = 0): boolean {
  return a.x <= b.x + b.width + paddingMm && a.x + a.width >= b.x - paddingMm
    && a.y <= b.y + b.height + paddingMm && a.y + a.height >= b.y - paddingMm
}

function cellsFor(bounds: BoundsMm, paddingMm = 0) {
  const left = Math.floor((bounds.x - paddingMm) / CELL_SIZE_MM)
  const top = Math.floor((bounds.y - paddingMm) / CELL_SIZE_MM)
  const right = Math.floor((bounds.x + bounds.width + paddingMm) / CELL_SIZE_MM)
  const bottom = Math.floor((bounds.y + bounds.height + paddingMm) / CELL_SIZE_MM)
  return { left, top, right, bottom, count: (right - left + 1) * (bottom - top + 1) }
}

/** Snapshot arrays share an index across frames. Queries return items in original paint order. */
export function spatialQuery<T>(boundsFor: (item: T, variant: number) => BoundsMm | undefined) {
  type Entry = { order: number; bounds: BoundsMm; item: T }
  type Grid = { cells: Map<string, Entry[]>; spanning: Entry[]; cursor: number }
  type Index = { length: number; variant: number; entries: Entry[]; grid?: Grid }
  const indices = new WeakMap<readonly T[], Index>()
  // A stamp usually appends to the last snapshot. Do not keep a closed map's
  // props and grid alive through a module-level query function.
  let previous: WeakRef<readonly T[]> | undefined

  function build(items: readonly T[], variant: number): Index {
    const entries: Entry[] = []
    items.forEach((item, order) => {
      const bounds = boundsFor(item, variant)
      if (bounds) entries.push({ order, bounds, item })
    })
    const index = { length: items.length, variant, entries }
    indices.set(items, index)
    return index
  }

  function buildFromPrefix(items: readonly T[], variant: number, prior?: readonly T[]): Index | undefined {
    if (!prior || items.length <= prior.length) return
    const source = indices.get(prior)
    if (!source || source.length !== prior.length || source.variant !== variant) return
    for (let i = 0; i < prior.length; i++) if (items[i] !== prior[i]) return
    const entries = source.entries.slice()
    for (let i = prior.length; i < items.length; i++) {
      const item = items[i]
      const bounds = boundsFor(item, variant)
      if (bounds) entries.push({ order: i, bounds, item })
    }
    const index = { length: items.length, variant, entries }
    indices.set(items, index)
    return index
  }

  // One stamp can trigger a snap, a hover and a new snapshot. Build the grid
  // incrementally so a one-off pick never partitions an entire large forest.
  function partition(entries: Entry[], grid: Grid) {
    const { cells, spanning } = grid
    const end = Math.min(entries.length, grid.cursor + INDEX_BATCH)
    for (; grid.cursor < end; grid.cursor++) {
      const entry = entries[grid.cursor]
      const area = cellsFor(entry.bounds)
      if (!(area.count <= MAX_CELLS_PER_ITEM)) {
        spanning.push(entry)
        continue
      }
      for (let y = area.top; y <= area.bottom; y++) for (let x = area.left; x <= area.right; x++) {
        const key = `${x},${y}`
        const cell = cells.get(key)
        if (cell) cell.push(entry)
        else cells.set(key, [entry])
      }
    }
  }

  return (items: readonly T[], bounds: BoundsMm, paddingMm = 0, variant = 0): T[] => {
    if (items.length < MIN_INDEXED_ITEMS) {
      previous = undefined
      return items.filter(item => {
        const itemBounds = boundsFor(item, variant)
        return itemBounds !== undefined && overlapBounds(itemBounds, bounds, paddingMm)
      })
    }
    const cached = indices.get(items)
    const prior = previous?.deref()
    const index = cached?.length === items.length && cached.variant === variant
      ? cached
      : buildFromPrefix(items, variant, prior) ?? build(items, variant)
    if (prior !== items) previous = new WeakRef(items)
    const area = cellsFor(bounds, paddingMm)
    const intersects = (entry: Entry) => overlapBounds(entry.bounds, bounds, paddingMm)
    // Wide overviews usually touch nearly every cell. Keep those in paint
    // order and only allocate the grid for a local query (zoom or picking).
    const scan = (start = 0, result: T[] = []) => {
      for (let i = start; i < index.entries.length; i++) {
        const entry = index.entries[i]
        if (intersects(entry)) result.push(entry.item)
      }
      return result
    }
    if (!(area.count <= index.entries.length / 2)) return scan()
    const grid = index.grid ??= { cells: new Map<string, Entry[]>(), spanning: [], cursor: 0 }
    if (grid.cursor < index.entries.length) partition(index.entries, grid)
    const { cells, spanning } = grid
    if (area.count > cells.size) return scan()
    const matches = new Set(spanning.filter(intersects))
    for (let y = area.top; y <= area.bottom; y++) for (let x = area.left; x <= area.right; x++) {
      const cell = cells.get(`${x},${y}`)
      if (cell) for (const entry of cell) if (intersects(entry)) matches.add(entry)
    }
    // Unindexed entries follow the indexed prefix in document paint order.
    return scan(grid.cursor, Array.from(matches).sort((a, b) => a.order - b.order).map(entry => entry.item))
  }
}

