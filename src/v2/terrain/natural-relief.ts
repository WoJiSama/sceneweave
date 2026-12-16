import { expandedBoundsMm, type PointMm, type TerrainHeightfieldV2, type WorldViewV2 } from '@sceneweave/core'
import { mix, pointBounds, spatialIndex } from './fluid-geometry.js'
import { createEmptyHeightfield, decodeHeightfieldRle, encodeHeightfieldRle, sampleHeightfieldMm } from './heightfield.js'
import { createNaturalGroundPads, createNaturalReliefProtection, type FixedNaturalHeight } from './natural-contacts.js'
import { naturalNoise } from './natural-noise.js'
import { applyNaturalLock, createNaturalStrokeField } from './natural-strokes.js'

export function reliefBounds(view: WorldViewV2) {
  const { boundsMm, heightfield, underlay } = view.floor
  if (boundsMm.width > 0 && boundsMm.height > 0) return boundsMm
  // Auto-fitted view bounds may include privacy-mask outlines. Base persisted bounds on public geometry.
  let bounds = boundsMm
  // Legacy maps can have an authored heightfield larger than all remaining objects.
  if (heightfield) {
    const { originMm, cols, rows, cellSizeMm } = heightfield
    bounds = expandedBoundsMm(bounds, [originMm, {
      x: originMm.x + (cols - 1) * cellSizeMm, y: originMm.y + (rows - 1) * cellSizeMm,
    }])
  }
  if (underlay) {
    const { x, y, width, height } = underlay.boundsMm
    bounds = expandedBoundsMm(bounds, [{ x, y }, { x: x + width, y: y + height }])
  }
  for (const room of view.rooms) bounds = expandedBoundsMm(bounds, room.polygonMm)
  for (const wall of view.walls) bounds = expandedBoundsMm(bounds, [wall.startMm, wall.endMm])
  for (const area of view.terrainAreas) bounds = expandedBoundsMm(bounds, area.polygonMm)
  for (const path of view.paths) bounds = expandedBoundsMm(bounds, path.centerlineMm)
  for (const prop of view.props) bounds = expandedBoundsMm(bounds, [prop.positionMm])
  return bounds
}

export function reliefGrid({ x, y, width, height }: WorldViewV2['boundsMm'], old?: TerrainHeightfieldV2, scaleMm = 4000): TerrainHeightfieldV2 {
  const left = Math.min(x, old?.originMm.x ?? x), top = Math.min(y, old?.originMm.y ?? y)
  const right = Math.max(x + width, old ? old.originMm.x + (old.cols - 1) * old.cellSizeMm : x)
  const bottom = Math.max(y + height, old ? old.originMm.y + (old.rows - 1) * old.cellSizeMm : y)
  const minimumCellMm = Math.ceil(Math.max(right - left, bottom - top) / 256)
  if (minimumCellMm > 10000) throw new RangeError('高度场的宽度和深度最多为 2560 米。请缩小地图范围。')
  const cellSizeMm = Math.max(250, minimumCellMm, old?.cellSizeMm ?? Math.min(1000, Math.floor(scaleMm / 4)))
  // Keep the previous grid aligned wherever its vertex budget permits the expanded bounds.
  let originX = left, originY = top
  if (old && cellSizeMm === old.cellSizeMm) {
    const snap = (position: number, anchor: number) => anchor + Math.floor((position - anchor) / cellSizeMm) * cellSizeMm
    const alignedX = snap(left, old.originMm.x), alignedY = snap(top, old.originMm.y)
    if (right - alignedX <= 256 * cellSizeMm) originX = alignedX
    if (bottom - alignedY <= 256 * cellSizeMm) originY = alignedY
  }
  return createEmptyHeightfield({ x: originX, y: originY, width: right - originX, height: bottom - originY }, cellSizeMm)
}

/** Replace unrestricted height samples with seeded relief. Use the filtered player floor before saving. */
export function createNaturalRelief(view: WorldViewV2, amplitudeMm: number, scaleMm: number): TerrainHeightfieldV2 {
  if (view.audience !== 'player') throw new RangeError('Natural relief requires a player-filtered view')
  if (!Number.isSafeInteger(amplitudeMm) || amplitudeMm < 0 || amplitudeMm > 10000 ||
      !Number.isSafeInteger(scaleMm) || scaleMm < 1000 || scaleMm > 1000000000) throw new RangeError('Invalid natural relief amplitude or scale')
  const grid = reliefGrid(reliefBounds(view), view.floor.heightfield, scaleMm)
  const { cols, rows, cellSizeMm, originMm } = grid
  const { nature, heightfield } = view.floor
  const previous = heightfield && decodeHeightfieldRle(heightfield)
  const seed = nature?.seed ?? 1
  // Strength controls the effective size of the preserved height patch. Its core remains fixed on retries.
  const lockStrokes = nature?.strokes.filter(stroke => (stroke.kind === 'lock' || stroke.kind === 'unlock') && stroke.strength > 0)
    .map(stroke => ({ ...stroke, radiusMm: stroke.radiusMm * Math.sqrt(stroke.strength), strength: 1 })) ?? []
  const lockField = createNaturalStrokeField(lockStrokes, Math.SQRT2 * cellSizeMm)
  const protect = createNaturalReliefProtection(view, cellSizeMm)
  const mediumMm = Math.max(cellSizeMm * 2, scaleMm * 0.47)
  const smallMm = Math.max(cellSizeMm * 2, scaleMm * 0.22)
  function newHeight({ x, y }: PointMm) {
    const broad = naturalNoise(x / scaleMm, y / scaleMm, seed ^ 0x57ad852d)
    const medium = naturalNoise(x / mediumMm, y / mediumMm, seed ^ 0x1b7c34a5)
    const fine = naturalNoise(x / smallMm, y / smallMm, seed ^ 0x68bc21eb)
    return amplitudeMm * (2 * (0.65 * broad + 0.24 * medium + 0.11 * fine) - 1)
  }
  const samples = new Int32Array(cols * rows)
  const fixed: FixedNaturalHeight[] = []
  const editable: { index: number; point: PointMm; weight: number }[] = []
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const point = { x: originMm.x + col * cellSizeMm, y: originMm.y + row * cellSizeMm }
      const protectedWeight = protect(point)
      let locked = 0
      if (protectedWeight < 1) lockField(point, (stroke, weight) => { locked = applyNaturalLock(locked, stroke, weight) })
      const hold = Math.max(protectedWeight, locked)
      const index = row * cols + col
      if (hold === 1) {
        const heightMm = heightfield ? Math.round(sampleHeightfieldMm(heightfield, point.x, point.y, previous)) : 0
        fixed.push({ point, heightMm })
        samples[index] = heightMm
      } else editable.push({ index, point, weight: hold })
    }
  }
  // Blend from the fixed values so regenerating a shoulder with the same settings produces identical samples.
  const commonHeight = fixed[0]?.heightMm ?? 0
  const varyingAnchors = fixed.some(anchor => anchor.heightMm !== commonHeight)
  const anchors = spatialIndex(fixed, anchor => pointBounds(anchor.point))
  const pads = createNaturalGroundPads(view, cellSizeMm, newHeight, anchors)
  for (const { index, point, weight } of editable) {
    let previousHeight = commonHeight
    if (weight > 0 && varyingAnchors) {
      previousHeight = anchors.nearest(point, anchor => ({ heightMm: anchor.heightMm,
        separationMm: Math.hypot(point.x - anchor.point.x, point.y - anchor.point.y) }))?.heightMm ?? commonHeight
    }
    const generated = mix(newHeight(point), previousHeight, weight)
    samples[index] = Math.round(pads(point, generated))
  }
  return { ...grid, rleMm: encodeHeightfieldRle(samples) }
}
