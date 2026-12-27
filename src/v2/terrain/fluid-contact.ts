import {
  WATERFRONT_DECK_THICKNESS_MM, bridgeRailIds, createGroundSamplerMm, effectiveFluidBridgeProfile, getTacticalGrid, getTokenFootprintMm, measureFluidCenterlineMm, projectFluidCenterlineMm, projectFluidCenterlineSegmentMm, propRotationAxes,
  type BoundsMm, type FluidCenterlineSegmentMm, type FluidContactBankV2, type MaterialCategory, type PathV2, type PointMm, type WorldViewV2,
} from '@sceneweave/core'
import { bridgePlankCornersMm, measureFluidBridgeDeckMm, sliceBridgePlankMm, type FluidBridgeDeck, type FluidBridgeGroundSampler } from './fluid-bridge.js'
import { advance, difference, fluidRing, mix, padBounds, pointBounds, segmentBounds, smoothstep01, spatialIndex, unit, type FluidRing } from './fluid-geometry.js'
import { hasNonZeroHeightfield } from './heightfield.js'

export function materialBank(material: MaterialCategory): FluidContactBankV2 {
  switch (material) {
    case 'wood-floor': case 'bridge-timber': return 'wood'
    case 'path-cobble': case 'stone-floor': return 'masonry'
    case 'basalt-floor': case 'ground-rock': return 'rock'
    case 'ground-gravel': case 'path-gravel': return 'sand'
    default: return 'soil'
  }
}

interface SolidContact {
  shape: FluidRing
  lowMm: number
  highMm: number
  bank?: FluidContactBankV2
  rank: number
  protected: boolean
  contactLevelMm?: number
  obstacle?: { center: PointMm; radiusMm: number; minExposureMm?: number; ellipse?: RockEllipse }
}

interface RockEllipse {
  cos: number
  sin: number
  halfWidthMm: number
  halfDepthMm: number
}

interface FluidContactOptions {
  nearby(bounds: BoundsMm): boolean
  isFullyMasked(ring: FluidRing): boolean
  bridgeGroundHeightMm?: (point: PointMm, path: PathV2) => number | undefined
  flatGroundHeightMm: FluidBridgeGroundSampler
  pierBottomMm: number
  liquidLevelsAt(bounds: BoundsMm, lowMm: number, highMm: number): number[]
}

const CONTACT_REACH_MM = 120
const ZERO_REACTION = { obstacle01: 0, wake01: 0, turn: 0 }

function rectangle(center: PointMm, axis: PointMm, alongMm: number, acrossMm: number) {
  const across = { x: -axis.y, y: axis.x }
  const at = (a: number, b: number) => advance(advance(center, axis, a * alongMm / 2), across, b * acrossMm / 2)
  return fluidRing([at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)])
}

function ringDistance(shape: FluidRing, point: PointMm, limitMm = Infinity): number {
  if (shape.contains(point)) return 0
  return shape.index.nearest(point, edge => projectFluidCenterlineSegmentMm(edge, point), limitMm)?.separationMm ?? Infinity
}

function rockDistanceMm({ cos, sin, halfWidthMm, halfDepthMm }: RockEllipse, offset: PointMm): number {
  const x = (offset.x * cos + offset.y * sin) / halfWidthMm
  const y = (offset.y * cos - offset.x * sin) / halfDepthMm
  const scaled = Math.hypot(x, y)
  // Outside the ellipse, convert the normalized distance using the local gradient.
  return scaled <= 1 ? 0 : scaled * (scaled - 1) / Math.hypot(x / halfWidthMm, y / halfDepthMm)
}

function rockExtentMm({ cos, sin, halfWidthMm, halfDepthMm }: RockEllipse, x: number, y: number): number {
  return Math.min(2500, Math.hypot((x * cos + y * sin) * halfWidthMm, (y * cos - x * sin) * halfDepthMm))
}

type ContactView = Pick<WorldViewV2, 'grid' | 'floor' | 'environment' | 'terrainAreas' | 'rooms' | 'props' |
  'paths' | 'walls' | 'relations' | 'derivedRelations' | 'excavations'>

export function createFluidContacts(view: ContactView, options: FluidContactOptions) {
  const { nearby, isFullyMasked, pierBottomMm, liquidLevelsAt } = options
  const grid = getTacticalGrid(view)
  const solids: SolidContact[] = []
  const add = (solid: SolidContact) => { if (!isFullyMasked(solid.shape)) solids.push(solid) }
  const waterfronts = view.derivedRelations?.waterfronts ?? []
  const suspended = new Set(waterfronts.map(pier => pier.roomId))
  for (const room of view.rooms) {
    if (room.polygonMm.length < 3) continue
    const shape = fluidRing(room.polygonMm)
    if (nearby(shape.bounds)) add({ shape, lowMm: suspended.has(room.id) ? room.elevationMm - WATERFRONT_DECK_THICKNESS_MM : -Infinity, highMm: room.elevationMm, rank: 6,
      bank: materialBank(room.floorMaterial), protected: true })
  }
  for (const pier of waterfronts) for (const { positionMm, sizeMm } of pier.supports) {
    if (!nearby(pointBounds(positionMm, sizeMm))) continue
    add({ shape: rectangle(positionMm, { x: 1, y: 0 }, sizeMm, sizeMm), lowMm: pierBottomMm,
      highMm: pier.elevationMm - WATERFRONT_DECK_THICKNESS_MM, rank: 5, protected: false,
      obstacle: { center: positionMm, radiusMm: sizeMm * Math.SQRT1_2, minExposureMm: 0 } })
  }
  for (const wall of view.walls) {
    const length = Math.hypot(wall.endMm.x - wall.startMm.x, wall.endMm.y - wall.startMm.y)
    if (!length || !nearby(padBounds(segmentBounds(wall.startMm, wall.endMm), wall.thicknessMm / 2))) continue
    const axis = unit(difference(wall.endMm, wall.startMm))
    const shape = rectangle(advance(wall.startMm, axis, length / 2), axis, length, wall.thicknessMm)
    add({ shape, lowMm: wall.elevationMm - CONTACT_REACH_MM, highMm: wall.elevationMm + wall.heightMm,
      bank: wall.style === 'timber-cabin' ? 'wood' : 'masonry', rank: 7, protected: true })
  }

  const datumMm = view.floor.elevationMm
  // Match the authored elevation offset used for grounded 3D props on sculpted floors.
  const sculpted = hasNonZeroHeightfield(view.floor.heightfield)
  let terrain = sculpted || (!options.bridgeGroundHeightMm && view.environment.stageMode === 'landscape') ? createGroundSamplerMm(view) : undefined
  const legacyGroundMm = terrain ?? options.flatGroundHeightMm
  const bridgeGroundHeightMm = options.bridgeGroundHeightMm
  // Attached rails rest on the arched deck. Grounding them on the riverbed
  // creates a row of fictitious obstacles downstream of the real piers.
  const decks = new Map<string, FluidBridgeDeck>()
  const railFeet = new Map<string, { center: PointMm; elevation: number }>()
  const rails = view.props.filter(prop => prop.category === 'bridge-rail')
  for (const path of view.paths) {
    if (path.kind !== 'bridge' || !path.centerlineMm.some((point, i, all) =>
      i > 0 && nearby(padBounds(segmentBounds(all[i - 1], point), path.widthMm / 2)))) continue
    const profile = effectiveFluidBridgeProfile(view, path)
    const groundAt = bridgeGroundHeightMm ? (point: PointMm) => bridgeGroundHeightMm(point, path)
      : profile ? (terrain ??= createGroundSamplerMm(view)) : legacyGroundMm
    const deck = measureFluidBridgeDeckMm(path, groundAt, profile === 'jetty')
    if (!deck) continue
    decks.set(path.id, deck)
    if (!rails.length) continue
    const attached = bridgeRailIds(view.paths, rails, path.id)
    for (const rail of rails) {
      if (!attached.has(rail.id)) continue
      const projection = projectFluidCenterlineMm(path.centerlineMm, rail.positionMm)
      if (!projection) continue
      const scale = rail.scale ?? 1
      const halfSpan = rail.sizeMm.width * scale / 2
      const foot = (d: number) => {
        const distance = Math.max(0, Math.min(deck.lengthMm, d))
        const offset = (deck.widthAt(distance) - rail.sizeMm.depth * scale) / 2 - 12
        return deck.pointAt(distance, Math.sign(projection.offsetMm) * offset, 9)
      }
      const a = foot(projection.distanceMm - halfSpan), b = foot(projection.distanceMm + halfSpan)
      railFeet.set(rail.id, { center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, elevation: Math.min(a.elevationMm, b.elevationMm) })
    }
  }
  for (const prop of view.props) {
    const { width, depth } = prop.token ? getTokenFootprintMm(prop.token, grid) : prop.sizeMm
    const scale = prop.scale ?? 1
    const radiusMm = Math.min(2500, Math.hypot(width, depth) * scale / 2)
    const rail = railFeet.get(prop.id)
    const center = rail?.center ?? prop.positionMm
    if (!nearby(pointBounds(center, Math.hypot(width, depth) * scale / 2))) continue
    const { cos, sin } = propRotationAxes(prop.rotationDeg)
    const shape = rectangle(center, { x: cos, y: sin }, width * scale, depth * scale)
    const ground = sculpted && terrain && !prop.roomId ? terrain(prop.positionMm) : datumMm
    const lowMm = rail?.elevation ?? (prop.elevationMm + ground - datumMm)
    const highMm = lowMm + prop.sizeMm.height * scale
    const rock = prop.volumeKind === 'rock' || prop.category === 'boulder'
    const bank = prop.fluidContact ?? (rock ? 'rock' : undefined)
    // Keep the solid footprint for spatial checks. Only the fluid response uses the rock silhouette.
    const ellipse = rock ? { cos, sin, halfWidthMm: Math.max(0.5, width * scale / 2), halfDepthMm: Math.max(0.5, depth * scale / 2) } : undefined
    add({ shape, lowMm, highMm, bank, rank: 5, protected: false,
      obstacle: prop.sizeMm.height > 0 && prop.volumeKind !== 'flat' && !prop.token ? { center, radiusMm, ellipse } : undefined })
  }

  function addPathStrip(span: FluidCenterlineSegmentMm, startMm: number, endMm: number, width: number, highMm: number, bank: FluidContactBankV2) {
    if (endMm <= startMm || !nearby(padBounds(spanBounds(span), width / 2))) return
    const center = advance(span.startMm, span.flow, (startMm + endMm) / 2 - span.distanceMm)
    const shape = rectangle(center, span.flow, endMm - startMm, width)
    add({ shape, lowMm: -Infinity, highMm, bank, rank: 4, protected: true })
  }

  function addBridge(path: WorldViewV2['paths'][number], bank: FluidContactBankV2) {
    const deck = decks.get(path.id)
    if (!deck) return
    const { lengthMm, approachMm } = deck
    const addApproach = (startMm: number, endMm: number) => {
      const a = deck.widthAt(startMm) / 2, b = deck.widthAt(endMm) / 2
      const corners = [deck.pointAt(startMm, a), deck.pointAt(startMm, -a), deck.pointAt(endMm, -b), deck.pointAt(endMm, b)]
      const shape = fluidRing(corners)
      const highMm = Math.max(...corners.map(point => point.elevationMm))
      if (nearby(shape.bounds)) add({ shape, lowMm: -Infinity, highMm, bank, rank: 4, protected: true })
    }

    const rampSteps = Math.max(2, Math.ceil(approachMm / 230))
    const rampStep = approachMm / rampSteps
    for (const base of [0, lengthMm - approachMm]) {
      for (let i = 0; i < rampSteps; i++) addApproach(base + i * rampStep, base + (i + 1) * rampStep)
    }
    for (const corners of bridgePlankCornersMm(deck)) {
      let x = Infinity, y = Infinity, maxX = -Infinity, maxY = -Infinity, lowMm = Infinity, highMm = -Infinity
      for (const corner of corners) {
        x = Math.min(x, corner.x)
        y = Math.min(y, corner.z)
        maxX = Math.max(maxX, corner.x)
        maxY = Math.max(maxY, corner.z)
        lowMm = Math.min(lowMm, corner.y)
        highMm = Math.max(highMm, corner.y)
      }
      for (const level of liquidLevelsAt({ x, y, width: maxX - x, height: maxY - y }, lowMm, highMm)) {
        const slice = sliceBridgePlankMm(corners, level)
        if (slice.length < 3) continue
        add({ shape: fluidRing(slice), lowMm: level, highMm: level, contactLevelMm: level, bank, rank: 4, protected: true })
      }
    }
    for (const { centerMm, topMm, widthMm } of deck.piers) {
      if (topMm <= pierBottomMm || !nearby(pointBounds(centerMm, widthMm / 2))) continue
      add({ shape: rectangle(centerMm, { x: 1, y: 0 }, widthMm, widthMm), lowMm: pierBottomMm,
        highMm: topMm, rank: 5, bank, protected: false, obstacle: { center: centerMm, radiusMm: widthMm * Math.SQRT1_2, minExposureMm: 0 } })
    }
  }

  for (const path of view.paths) {
    const bank = materialBank(path.material)
    if (path.kind === 'bridge') {
      addBridge(path, bank)
      continue
    }
    const spans = measureFluidCenterlineMm(path.centerlineMm)
    const last = spans.at(-1)
    if (!last) continue
    const lengthMm = last.distanceMm + last.lengthMm
    const elevationAt = (distanceMm: number) => mix(path.fromElevationMm ?? path.elevationMm,
      path.toElevationMm ?? path.elevationMm, distanceMm / lengthMm)
    for (const span of spans) addPathStrip(span, span.distanceMm, span.distanceMm + span.lengthMm, path.widthMm,
      elevationAt(span.distanceMm + span.lengthMm / 2), bank)
  }

  const index = spatialIndex(solids, contact => contact.shape.bounds)
  const wakeBounds = (solid: SolidContact) =>
    padBounds(solid.shape.bounds, Math.min(6000, solid.obstacle!.radiusMm * 5 + 400))
  const obstacleIndex = spatialIndex(solids.filter(solid => solid.obstacle), wakeBounds)

  // Only obstacles crossing this water level affect the horizontal flow.
  // Moving a dry rock up a hill must not invalidate every sample in the river.
  function intersectsSurface(solid: SolidContact, levelMm: number) {
    return solid.lowMm <= levelMm && solid.highMm >= levelMm + (solid.obstacle!.minExposureMm ?? 12)
  }

  function at(point: PointMm, surfaceMm: number): SolidContact | undefined {
    let best: SolidContact | undefined, bestDistance = Infinity
    index.search(pointBounds(point, CONTACT_REACH_MM), contact => {
      if ((!contact.bank && !contact.protected) || contact.lowMm > surfaceMm + 1 || contact.highMm < surfaceMm - 35) return
      if (contact.contactLevelMm !== undefined && contact.contactLevelMm !== surfaceMm) return
      const reachMm = contact.contactLevelMm === undefined ? CONTACT_REACH_MM : 0.001
      const distance = ringDistance(contact.shape, point, reachMm)
      if (distance > reachMm) return
      if (!best || contact.rank > best.rank || contact.rank === best.rank && distance < bestDistance) {
        best = contact
        bestDistance = distance
      }
    })
    return best
  }

  function cuts(span: FluidCenterlineSegmentMm, insert: (distance: number) => void) {
    index.search(padBounds(spanBounds(span), CONTACT_REACH_MM), solid => {
      if (solid.bank || solid.protected) solid.shape.cuts(span, insert)
    })
  }

  function blocksDecoration(point: PointMm, radiusMm: number): boolean {
    return index.search(pointBounds(point, radiusMm), solid => ringDistance(solid.shape, point, radiusMm + 1e-6) <= radiusMm)
  }

  // Unlike a wake, dry footprints and elevated decks also exclude plants.
  // Match blocksDecoration's full index, including unprotected contacts.
  function decorationInputs(bounds: BoundsMm) {
    const shapes: PointMm[][] = []
    index.search(bounds, solid => { shapes.push(solid.shape.points) })
    return shapes
  }

  function reaction(point: PointMm, levelMm: number, flow: PointMm) {
    let obstacle01 = 0, wake01 = 0, turn = 0
    obstacleIndex.search(pointBounds(point), solid => {
      if (!intersectsSurface(solid, levelMm)) return
      const { center, radiusMm, ellipse } = solid.obstacle!
      const offset = difference(point, center)
      const side = offset.y * flow.x - offset.x * flow.y
      const crossMm = ellipse ? rockExtentMm(ellipse, -flow.y, flow.x) : radiusMm
      const fringeMm = ellipse ? Math.min(radiusMm, ellipse.halfWidthMm, ellipse.halfDepthMm) : radiusMm
      const distance = ellipse ? rockDistanceMm(ellipse, offset) : ringDistance(solid.shape, point, radiusMm + 150)
      const obstacle = 1 - smoothstep01(distance / (fringeMm * 0.7 + 100))
      if (obstacle > obstacle01) {
        obstacle01 = obstacle
        turn = Math.sign(side) * obstacle * smoothstep01(Math.abs(side) / Math.max(1, crossMm)) * 0.85
      }
      if (!flow.x && !flow.y) return
      const longMm = ellipse ? rockExtentMm(ellipse, flow.x, flow.y) : radiusMm
      const along = offset.x * flow.x + offset.y * flow.y - (ellipse ? longMm * 0.45 : 0)
      const lengthMm = Math.min(5500, longMm * 2 + crossMm * 3 + 300)
      if (along <= 0 || along >= lengthMm) return
      const width = crossMm * (0.65 + 0.65 * along / lengthMm) + 30
      const wake = smoothstep01(along / Math.max(crossMm, 1)) * (1 - smoothstep01(along / lengthMm)) * (1 - smoothstep01(Math.abs(side) / width))
      wake01 = Math.max(wake01, wake)
    })
    return obstacle01 || wake01 ? { obstacle01, wake01, turn } : ZERO_REACTION
  }

  // Match the same spatial query as reaction(). Preserve traversal order for overlapping wakes.
  function obstacleInputs(bounds: BoundsMm, levelMm: number) {
    const inputs: { key: string; bounds: BoundsMm }[] = []
    obstacleIndex.search(bounds, solid => {
      if (!intersectsSurface(solid, levelMm)) return
      inputs.push({ key: JSON.stringify([solid.shape.points, solid.obstacle]), bounds: wakeBounds(solid) })
    })
    return inputs
  }

  return { at, cuts, blocksDecoration, decorationInputs, reaction, obstacleInputs }
}

function spanBounds({ startMm, endMm }: FluidCenterlineSegmentMm) { return segmentBounds(startMm, endMm) }
