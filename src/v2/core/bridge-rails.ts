import { measureFluidCenterlineMm, projectFluidCenterlineSegmentMm } from './fluid.js'
import type { PathV2, PropV2 } from './world.js'

/** Legacy bridges can have rows of object rails instead of integral railings.
 * Move only continuous rows unambiguously attached to one edge. A loose rail,
 * a token, or a second overlapping deck must remain independently editable. */
export function bridgeRailIds(paths: readonly PathV2[], props: readonly PropV2[], id: string): Set<string> {
  const result = new Set<string>()
  const bridge = paths.find(p => p.id === id)
  if (bridge?.kind !== 'bridge') return result
  const decks = paths.filter(p => p.kind === 'bridge' && p.floorId === bridge.floorId)
    .map(path => ({ path, spans: measureFluidCenterlineMm(path.centerlineMm) }))
  type Rail = { prop: PropV2; from: number; to: number; offset: number; depth: number; height: number }
  const sides: Rail[][] = [[], []]
  for (const prop of props) {
    if (prop.category !== 'bridge-rail' || prop.layer !== 'object' || prop.roomId || prop.token || prop.glow ||
      prop.modelAssetId || prop.floorId !== bridge.floorId || prop.visibility !== bridge.visibility ||
      (prop.volumeKind && prop.volumeKind !== 'rail')) continue
    const scale = prop.scale ?? 1
    const depth = prop.sizeMm.depth * scale, span = prop.sizeMm.width * scale
    const angle = prop.rotationDeg * Math.PI / 180
    let owner: string | undefined, match: Rail | undefined
    for (const { path, spans } of decks) {
      if (Math.abs(path.elevationMm - prop.elevationMm) > 20 || span < depth * 2 || depth > path.widthMm * 0.35) continue
      for (const s of spans) {
        const p = projectFluidCenterlineSegmentMm(s, prop.positionMm)
        const local = p.distanceMm - s.distanceMm
        if (local < span / 2 || local > s.lengthMm - span / 2) continue
        const gap = Math.abs(p.offsetMm) - path.widthMm / 2
        if (gap < -path.widthMm * 0.17 || gap > Math.min(340, Math.max(depth * 1.5, path.widthMm * 0.15)) ||
          Math.abs(p.flow.y * Math.cos(angle) - p.flow.x * Math.sin(angle)) > 0.17) continue
        if (owner) { owner = ''; break }
        owner = path.id
        match = { prop, from: p.distanceMm - span / 2, to: p.distanceMm + span / 2,
          offset: p.offsetMm, depth, height: prop.sizeMm.height * scale }
        break
      }
      if (owner === '') break
    }
    if (owner === id && match) sides[Number(match.offset > 0)].push(match)
  }
  for (const row of sides) {
    row.sort((a, b) => a.from - b.from)
    let start = 0
    for (let i = 1; i <= row.length; i++) {
      const a = row[i - 1], b = row[i]
      if (b && Math.abs(a.to - b.from) <= Math.min(160, Math.min(a.to - a.from, b.to - b.from) * 0.15)
        && Math.abs(a.offset - b.offset) <= Math.max(60, Math.min(a.depth, b.depth) * 0.35)
        && Math.abs(a.depth - b.depth) < 50 && Math.abs(a.height - b.height) <= 120) continue
      if (i - start >= (bridge.railing ? 3 : 2)) for (const rail of row.slice(start, i)) result.add(rail.prop.id)
      start = i
    }
  }
  return result
}
