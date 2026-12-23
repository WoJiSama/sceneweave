import { hasNonZeroHeightfield, isLayerHidden, type WorldViewV2 } from '@sceneweave/core'
import { terrainRange } from './analysis.js'

export const SLOPE_SEED = Math.tan(38 * Math.PI / 180)
export const SLOPE_RELIEF_MM = 3000

// Same A-D split as the host grid. Both partial derivatives contribute
// even when neither grid edge alone is steep enough to seed a slope.
export function slopeRiseSquared(a: number, b: number, d: number) {
  return (b - a) ** 2 + (d - b) ** 2
}

/**
 * Inexpensive screening check for steep continuous-heightfield rock hosts.
 * Avoids eager terrain triangulation on flat maps during interactive editing.
 */
export function hasSteepHeightfieldHost(view: WorldViewV2): boolean {
  const { terrainDomain, heightfield: hf, visibility, elevationMm } = view.floor
  if (!hf || terrainDomain === 'none' || terrainDomain === 'patches'
    || view.audience === 'player' && visibility === 'gm') return false
  const { cols, rows, cellSizeMm, rleMm } = hf
  if (cols < 2 || rows < 2 || cellSizeMm <= 0) return false
  const { min, max } = terrainRange(hf)
  const sea = (view.environment.globalWaterLevelMm ?? -Infinity) - elevationMm
  if (max - Math.max(min, sea) < SLOPE_RELIEF_MM) return false

  // Stream one row of the projected runs. Constant fields exit above
  // without expanding even one row or asking geology for a surface.
  const row = new Int32Array(cols)
  const threshold = (SLOPE_SEED * cellSizeMm) ** 2
  let run = 0, end = rleMm[0], a = 0
  for (let i = 0; i < cols * rows; i++) {
    if (i === end) {
      run += 2
      end += rleMm[run]
    }
    const x = i % cols, b = row[x], d = rleMm[run + 1]
    if (i >= cols && x && (slopeRiseSquared(a, b, d) >= threshold
      || slopeRiseSquared(a, row[x - 1], d) >= threshold)) return true
    row[x] = d
    a = b
  }
  return false
}

/**
 * Shared universal eligibility predicate for rock-mass planning, spatial collision,
 * and Three.js mounting across escarpments, contour floating islands, and steep heightfields.
 */
export function hasRockMassHosts(view: WorldViewV2): boolean {
  const floorId = view.floor.id
  if (view.floor.terrainDomain === 'none' || view.audience === 'player' && view.floor.visibility === 'gm') return false
  const patches = view.floor.terrainDomain === 'patches'
  const ground = (area: WorldViewV2['terrainAreas'][number]) => area.floorId === floorId && area.kind === 'ground'
    && !isLayerHidden(view.layers, area.layerId) && (view.audience !== 'player' || area.visibility === 'public')
  if ((view.escarpments ?? []).some(cliff =>
    cliff.floorId === floorId
    && cliff.seed !== undefined
    && cliff.stations.length > 0
    && cliff.guideMm.length >= 2
    && !isLayerHidden(view.layers, cliff.layerId)
    && (view.audience !== 'player' || cliff.visibility === 'public')
    && (!patches || view.terrainAreas.some(area => area.id === cliff.spaceId && ground(area)))
  )) return true
  if (!patches) return hasSteepHeightfieldHost(view)

  // An unpainted sculpted patch is a possible island shell. Once painted,
  // groundPatches uses the visible paint and its support mode instead.
  let painted = false
  for (const area of view.terrainAreas) {
    if (!ground(area)) continue
    painted = true
    const support = area.groundSupport
    if (support && (support.mode === 'auto' || support.mode === 'floating') && support.shell !== 'legacy') return true
  }
  return !painted && view.floor.floatingShell !== 'legacy' && hasNonZeroHeightfield(view.floor.heightfield)
}
