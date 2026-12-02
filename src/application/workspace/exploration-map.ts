import type { CompositionCommand } from '../../shared/model/appearance.js'
import type { BoundsMm, Floor, PointMm, SceneDocument, SizeMm, SurfaceRef } from '../../shared/model/scene.js'
import { CANVAS_GROUND_PRIORITY, canvasGroundId } from '../../shared/model/canvas-ground.js'
import { defaultMaterialPaint } from '../../shared/appearance/surface-paint.js'
import { pointInPolygon, polygonInside, polygonsOverlap } from '../../shared/geometry/geometry.js'
import { createSupportQuery } from '../../shared/geometry/support-sample.js'
import { checkRouteOnValidScene, terrainRouteBand, type TerrainTravelIssue } from '../../shared/geometry/terrain-travel.js'
import { splitNewTerrainJunctions } from '../../shared/geometry/terrain-junctions.js'
import { publicTerrainView } from '../../shared/geometry/visibility.js'
import { getPlayerCoverageDiagnostics, pointsBounds, projectScene } from '../../shared/projection/projection.js'
import { explorationAtmosphere, explorationMood, type ExplorationPurpose, type ExplorationRecipe } from '../../shared/generation/exploration.js'
import { band, between, explorationFailure, planExploration, rectangle, toward,
  type ExplorationPassagePlan, type ExplorationSpacePlan } from '../../shared/generation/exploration-layout.js'
import { explorationMaterialId, explorationPalette, explorationPropId, type ExplorationMaterial } from '../../shared/visual/exploration-art.js'
import { mapMoodEnvironment } from '../../shared/generation/map-mood.js'
import { assertTaskBudget, captureGeometryPairBudget, measureTaskBudget, type TaskBudgetProfile } from '../../shared/budget/task-budget.js'
import { commandSelectionLimit } from '../../shared/budget/command-budget.js'
import { defaultStaircase } from '../../shared/stairs/contracts.js'
import { withGeometryPairCounter } from '../../shared/geometry/edge-index.js'
import { VISUAL_LIMITS } from '../../shared/visual/types.js'
import { prepareCompositionCommands, type PrepareOptions } from './prepare.js'
import { coverageMaskCommands } from './privacy-mask-commands.js'
import { assertExplorationDesign, explorationKeyPosition, plannedWalkthroughs, reviewWalkthroughs } from './exploration-walkthrough.js'
import type { EditableProject } from './project.js'

type Plan = ReturnType<typeof planExploration>
type Area = Extract<CompositionCommand, { type: 'createTerrainArea' }>
type Fit = { key: string; x: number; y: number; rotation?: number; light?: 'cool' | 'warm' }
const roles: Partial<Record<ExplorationPurpose, Fit[]>> = {
  watch: [{ key: 'bench', x: .31, y: .35 }, { key: 'chair', x: .31, y: .58 }, { key: 'lamp', x: .69, y: .23, light: 'warm' }],
  storage: [{ key: 'shelf', x: .5, y: .22 }, { key: 'crate', x: .27, y: .53 }, { key: 'crate', x: .76, y: .64, rotation: 90 }],
  workshop: [{ key: 'bench', x: .51, y: .22 }, { key: 'shelf', x: .19, y: .50, rotation: 90 }, { key: 'crate', x: .75, y: .72 },
    { key: 'lamp', x: .76, y: .27, light: 'warm' }],
  pump: [{ key: 'pump', x: .43, y: .48 }, { key: 'grate', x: .31, y: .75 },
    { key: 'bench', x: .73, y: .72 }, { key: 'lamp', x: .49, y: .25, light: 'warm' }],
  shrine: [{ key: 'altar', x: .48, y: .34 }, { key: 'lamp', x: .64, y: .33, light: 'warm' }, { key: 'rubble', x: .23, y: .70 }],
  archive: [{ key: 'shelf', x: .16, y: .48, rotation: 90 }, { key: 'shelf', x: .83, y: .40, rotation: 90 },
    { key: 'shelf', x: .48, y: .57 },
    { key: 'rubble', x: .25, y: .68 }],
  junction: [{ key: 'basin', x: .62, y: .36 }, { key: 'crate', x: .72, y: .67 }],
  transfer: [{ key: 'ore-cart', x: .30, y: .68 }, { key: 'crate', x: .72, y: .77 }],
  'mine-face': [{ key: 'ore', x: .30, y: .27 }, { key: 'ore', x: .68, y: .76, rotation: 140 }, { key: 'lamp', x: .74, y: .23, light: 'warm' }],
  refuge: [{ key: 'bedroll', x: .72, y: .60, rotation: 90 }, { key: 'crate', x: .20, y: .60 }, { key: 'crate', x: .3, y: .24 },
    { key: 'lamp', x: .70, y: .22, light: 'warm' }],
  crypt: [{ key: 'coffin', x: .45, y: .60 }, { key: 'coffin', x: .70, y: .62 }, { key: 'lamp', x: .55, y: .26, light: 'warm' }],
  gallery: [{ key: 'rubble', x: .32, y: .28 }, { key: 'crate', x: .75, y: .67 }],
  collapse: [{ key: 'rubble', x: .70, y: .40 }, { key: 'rubble', x: .58, y: .66, rotation: 110 }, { key: 'rubble', x: .32, y: .49, rotation: 62 }],
}

const place = (box: BoundsMm, x: number, y: number) => ({ x: Math.round(box.x + box.width * x), y: Math.round(box.y + box.height * y) })
const ref = (id: string) => ({ id, version: 1 })
const surface = (id: string) => ({ kind: 'terrainArea', id } as const)
const areaOf = (space: ExplorationSpacePlan): SurfaceRef => space.walled ? { kind: 'room', id: space.id } : surface(space.groundId)
const spacesGround = 2
const fixtureOffsets = [[0, 0], [0, .13], [0, -.13], [.13, 0], [-.13, 0], [.19, .17], [-.17, .18], [0, .28]]
const fixturePositions = [.16, .27, .38, .50, .62, .73, .84].flatMap(x => [.16, .30, .50, .70, .84].map(y => [x, y]))
const closeFixturePositions = Array.from({ length: 17 }, (_, index) => (index + 2) / 20)
  .flatMap(x => Array.from({ length: 17 }, (_, index) => [x, (index + 2) / 20]))
const landmarkFixtures: Partial<Record<ExplorationPurpose, string>> = { watch: 'bench', workshop: 'bench', pump: 'pump',
  shrine: 'altar', archive: 'shelf', junction: 'basin', crypt: 'coffin', storage: 'shelf', transfer: 'ore-cart', 'mine-face': 'ore' }
const pumpRotation = { west: 0, north: 90, east: 180, south: 270 }

function findLayer(scene: SceneDocument, names: string[]) {
  return Object.fromEntries(names.map(name => {
    const layer = Object.values(scene.userLayers).find(row => row.name === name)
    if (!layer) throw new Error(`缺少生成所需图层「${name}」。`)
    return [name, layer.id]
  }))
}
function spaceMaterial(space: ExplorationSpacePlan, mood: ReturnType<typeof explorationMood>): ExplorationMaterial {
  if (space.input.pool || space.input.role === 'collapse') return 'cave'
  if (space.shape === 'cave') return mood === 'damp' ? 'mud' : 'cave'
  if (space.input.role === 'archive' || space.input.role === 'watch') return 'wood'
  return mood === 'abandoned' || ['walkway', 'refuge', 'transfer'].includes(space.input.role) ? 'worn' : 'flags'
}
function footprint(at: PointMm, size: SizeMm, rotation: number, padding: number) {
  const angle = rotation * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle)
  const w = size.width / 2 + padding, h = size.height / 2 + padding
  return [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => ({ x: at.x + c * x - s * y, y: at.y + s * x + c * y }))
}
function poolRing(space: ExplorationSpacePlan) {
  const pool = space.input.pool
  if (!pool) return undefined
  if (space.walled) throw explorationFailure(`「${space.input.name}」的下沉积水需要天然洞室或无墙地面，以便水位与房间支撑各自保持完整。`)
  const radius = pool.radiusMm, size = pool.side === 'east' || pool.side === 'west' ? space.bounds.width : space.bounds.height
  const center = toward(space.center, pool.side, Math.max(0, size / 2 - radius - 390))
  const ring = Array.from({ length: 10 }, (_, i) => {
    const theta = i * Math.PI / 5, factor = i % 3 ? .92 : 1
    return { x: Math.round(center.x + Math.cos(theta) * radius * factor), y: Math.round(center.y + Math.sin(theta) * radius * factor * .78) }
  })
  if (!polygonInside(ring, space.ring)) throw explorationFailure(`「${space.input.name}」的水池越过洞壁，请缩小半径。`)
  return ring
}

function planCommands(scene: SceneDocument, floor: Floor, recipe: ExplorationRecipe, plan: Plan) {
  const floorId = floor.id, mood = explorationMood(recipe), finish = recipe.finish, tone = explorationPalette[finish]
  const layers = findLayer(scene, ['地形与结构', '家具与植被', '光照与气氛', '边缘与细节'])
  const layerId = layers['地形与结构'], propLayer = layers['家具与植被'], effectLayer = layers['光照与气氛'], detailLayer = layers['边缘与细节']
  const areas: Area[] = [], rooms: CompositionCommand[] = [], connections: CompositionCommand[] = [], dressing: CompositionCommand[] = []
  const material = (key: ExplorationMaterial) => ref(explorationMaterialId(finish, key))
  const paint = (key: ExplorationMaterial) => ({ base: defaultMaterialPaint(scene.materials[material(key).id]), overlays: [] })
  const pools = new Map<string, PointMm[]>()
  const addArea = (id: string, boundaryMm: PointMm[], key: ExplorationMaterial, elevationMm: number, priority: number,
    visibility: 'public' | 'gm' = 'public', blocksMovement = false, movementCostMultiplier = 1) => {
    areas.push({ type: 'createTerrainArea', id, floorId, layerId, boundaryMm, groundElevationMm: elevationMm, coveragePriority: priority,
      materialRef: material(key), visibility, blocksMovement, movementCostMultiplier })
  }
  addArea(canvasGroundId(floor.id), rectangle(floor.boundsMm), 'bedrock', 0, CANVAS_GROUND_PRIORITY, 'public', true)
  for (const { id, ring, input } of plan.channels) addArea(id, ring, 'water', -input.dropMm, 1, 'public', true)
  for (const space of plan.spaces) {
    const { ring, id, input } = space, visibility = input.visibility
    const raisedRoom = space.walled && input.elevationMm !== 0
    const { x, y, width, height } = space.bounds, lip = 400
    const ground = raisedRoom ? rectangle({ x: x - lip, y: y - lip, width: width + lip * 2, height: height + lip * 2 }) : ring
    addArea(space.groundId, ground, raisedRoom ? 'bedrock' : spaceMaterial(space, mood), input.elevationMm, raisedRoom ? spacesGround + 1 : spacesGround, visibility)
    if (space.walled) rooms.push({ type: 'createRoom', id, floorId, layerId, boundaryMm: ring, thicknessMm: 230,
      purpose: input.name, visibility, supportRef: surface(space.groundId), materialRef: material(spaceMaterial(space, mood)) })
    const pool = poolRing(space)
    if (pool) {
      pools.set(id, pool)
      addArea(`${id}:pool`, pool, 'water', input.elevationMm - input.pool!.depthMm, spacesGround + 1, visibility, true)
    }
    dressing.push({ type: 'createNote', id: `${id}:caption`, floorId, layerId: detailLayer, kind: 'label', visibility: 'gm', text: input.name,
      anchor: space.walled ? { type: 'entity', entityKind: 'room', entityId: id } : { type: 'point', positionMm: space.center } })
  }

  const passageMaterial = (row: ExplorationPassagePlan): ExplorationMaterial =>
    row.input.condition === 'wet' ? 'mud' : row.input.kind === 'tunnel' ? 'cave' : 'worn'
  const terrainEnds = (row: ExplorationPassagePlan, id: string, ring: PointMm[], atStart: boolean) => {
    const [end, other] = atStart ? [row.from.space, row.to.space] : [row.to.space, row.from.space]
    const wet = row.input.condition === 'wet'
    const upperLanding = row.input.stairProfile && !wet && end.input.elevationMm > other.input.elevationMm
    addArea(id, ring, upperLanding ? spaceMaterial(end, mood) : passageMaterial(row),
      end.input.elevationMm, spacesGround, row.private ? 'gm' : 'public', false, wet ? 1.65 : 1)
  }
  const addProp = (id: string, key: string, positionMm: PointMm, supportRef: SurfaceRef, rotationDeg = 0) => {
    dressing.push({ type: 'addProp', id, floorId, layerId: propLayer, definitionRef: ref(explorationPropId(key)),
      positionMm, supportRef, rotationDeg })
  }
  for (const channel of plan.channels) {
    const first = channel.points[0], second = channel.points[1], last = channel.points.at(-1)!, before = channel.points.at(-2)!
    for (const [i, [a, b]] of [[first, second], [last, before]].entries()) {
      const length = Math.hypot(b.x - a.x, b.y - a.y), rotation = (Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI + 270) % 360
      const attempts = recipe.design ? [.35, .50, .68] : [Math.min(.3, 520 / length)]
      const at = attempts.map(t => between(a, b, t)).find(at =>
        polygonInside(footprint(at, scene.propDefinitions[explorationPropId('grate')].defaultFootprintMm, rotation, 80), channel.ring))
      if (at) addProp(`${channel.id}:grate:${i + 1}`, 'grate', at, surface(channel.id), rotation)
    }
  }
  for (const row of plan.passages) {
    const { id, input, from, to, width, ring, groundWidth, centerline } = row
    const visibility = row.private ? 'gm' : 'public', a = from.point, b = to.point
    if (input.reason || input.condition !== 'open' && input.condition !== 'secret') {
      const standard = { open: '此处可通行。', secret: '主持人可见的隐藏通路。', wet: '沿路渗水，湿滑地面增加移动代价。',
        exposed: '路线开敞。', barred: '铁栅锁闭。', collapsed: '裂石封住了尽头。' }[input.condition]
      const text = input.reason ?? standard
      dressing.push({ type: 'createNote', id: `${id}:clue`, floorId, layerId: detailLayer, kind: input.reason ? 'clue' : 'label',
        ...(input.reason && { title: `${from.space.input.name}至${to.space.input.name}` }), text, visibility: 'gm',
        anchor: { type: 'point', positionMm: between(a, b, .5) } })
    }
    if (input.kind === 'bridge') {
      connections.push({ type: 'setPathAssembly', id, floorId, layerId,
        centerlineMm: [toward(a, from.side, -190), toward(b, to.side, -190)], widthMm: width,
        recipe: { section: { kind: 'none' }, sides: 'both', shoulderMm: 160, endClearanceMm: 0 },
        bridge: { finish: input.deck === 'timber' ? 'timber' : 'steel', elevationMm: from.space.input.elevationMm, visibility } })
      connections.push({ type: 'updatePath', id, changes: { surfaceStyle: paint(input.deck === 'timber' ? 'wood' : 'deck'),
        movementCostMultiplier: input.condition === 'wet' ? 1.65 : 1 } })
      continue
    }
    const blocked = input.condition === 'barred', hasSolidEnd = from.space.walled || to.space.walled
    for (const [index, endpoint] of [from, to].entries()) {
      if (!endpoint.space.walled) continue
      const idPart = `${id}:opening:${index + 1}`, secret = input.condition === 'secret' && endpoint.space.input.visibility === 'public'
      const close = blocked && (index === 0 || !from.space.walled)
      connections.push({ type: 'addRoomOpening', id: idPart, roomId: endpoint.space.id, atMm: endpoint.point,
        widthMm: width + 260, kind: 'door', state: close ? 'closed' : 'open', layerId,
        presentation: close || secret ? { kind: 'double', side: 'left' } : { kind: 'frame' } })
      if (secret || close) connections.push({ type: 'updateOpening', id: idPart,
        changes: { ...(secret ? { secret: true, revealed: false } : {}), ...(close ? { locked: true } : {}) } })
    }
    if (input.kind === 'stairs') {
      const join = between(a, b, .5), leftId = `${id}:lower`, rightId = `${id}:upper`
      terrainEnds(row, leftId, band([a, join], groundWidth), true)
      terrainEnds(row, rightId, band([join, b], groundWidth), false)
      const rise = Math.abs(from.space.input.elevationMm - to.space.input.elevationMm)
      const length = Math.hypot(b.x - a.x, b.y - a.y), extent = Math.min(length - 420, Math.max(2100, rise * 1.46))
      connections.push({ type: 'createTerrainConnection', id, floorId, layerId, kind: 'stairs', widthMm: width + 260, visibility,
        surfaceStyle: paint('deck'), movementCostMultiplier: input.condition === 'wet' ? 1.65 : 1,
        ...(input.stairProfile && { staircase: { ...defaultStaircase(), preset: input.stairProfile,
          layout: { kind: 'stretch' as const, stepCount: Math.max(2, Math.ceil(rise / 180)) } } }),
        from: { surfaceRef: surface(leftId), positionMm: between(join, a, extent / length) },
        to: { surfaceRef: surface(rightId), positionMm: between(join, b, extent / length) } })
      continue
    }
    terrainEnds(row, id, ring, true)
    if (input.condition === 'collapsed' || blocked && !hasSolidEnd) {
      const i = centerline.length - 2, p = centerline[i], q = centerline[i + 1]
      const center = between(p, q, .52), region = band([between(p, q, .38), between(p, q, .78)], blocked ? width : groundWidth + 500)
      dressing.push({ type: 'createRegion', id: `${id}:obstruction`, floorId, layerId: detailLayer, kind: 'hazard',
        boundaryMm: region, visibility, blocksMovement: true, name: blocked ? '铁栅' : '坍塌岩堆', showOutlineInOutput: false })
      if (!blocked) {
        dressing.push({ type: 'setVisualSurface', id, kind: 'terrainArea', style: {
          ...paint(passageMaterial(row)),
          overlays: [{ id: `${id}:crushed-stone`, boundaryMm: region, paint: paint('scree').base, blendWidthMm: 95, renderOrder: 0 }],
        } })
      }
      const key = blocked ? 'grate' : 'scree', definition = scene.propDefinitions[explorationPropId(key)]
      const degrees = (Math.atan2(q.y - p.y, q.x - p.x) * 180 / Math.PI + 450) % 360
      const debris = blocked ? [center] : [between(p, q, .39), between(p, q, .61), between(p, q, .83)]
      for (const [index, position] of debris.entries()) if (polygonInside(footprint(position, definition.defaultFootprintMm, degrees, 0), ring)) {
        addProp(`${id}:debris:${index + 1}`, key, position, surface(id), degrees)
      }
    }
  }

  const routes = plan.passages.map(row => ({ private: row.private, ring: terrainRouteBand({ floorId, pointsMm: row.route, widthMm: row.width }) }))
  if (recipe.design) {
    const entryIds = new Set(recipe.design.walkthroughs.map(row => row.from))
    const gateRooms = new Map<string, string[]>()
    for (const row of plan.passages) if (row.input.keyAt && !row.private) {
      const key = row.input.keyAt, list = gateRooms.get(key) ?? []
      list.push(row.to.space.input.name)
      gateRooms.set(key, list)
    }
    for (const space of plan.spaces) {
      const names = gateRooms.get(space.input.id)
      if (names) dressing.push({ type: 'createNote', id: `${space.id}:keys`, floorId, layerId: detailLayer, kind: 'clue',
        title: '钥匙', text: `在此可找到钥匙，开启通往${names.join('、')}的铁栅。`, visibility: 'gm',
        anchor: { type: 'point', positionMm: explorationKeyPosition(space, plan.passages) } })
    }
    const entry = plan.spaces.find(space => entryIds.has(space.input.id))!
    dressing.push({ type: 'createNote', id: `${entry.id}:purpose`, floorId, layerId: detailLayer, kind: 'clue',
      title: '场所用途', text: recipe.design.activity, visibility: 'gm', anchor: { type: 'point', positionMm: entry.center } })
    // The two interior landings of each assigned walk need room to turn after props are placed.
    for (const route of plannedWalkthroughs(plan, recipe.design)) {
      for (const [index, space] of route.spaces.entries()) {
        const previous = route.steps[index - 1], next = route.steps[index]
        if (!next) continue
        const landing = (row: typeof next) => row.passage.from.space === space ? row.passage.route[0] : row.passage.route.at(-1)!
        const start = previous ? landing(previous) : space.center
        const end = landing(next)
        const through = [start, end].filter((point, i, points) => !i || point.x !== points[0].x || point.y !== points[0].y)
        const ring = terrainRouteBand({ floorId, pointsMm: through, widthMm: route.input.widthMm + 260 })
        if (ring.length) routes.push({ private: false, ring })
      }
    }
  }
  const lighting: { id: string; point: PointMm; source: Fit['light']; visibility: 'public' | 'gm' }[] = []
  const pumpFixtures = new Map<string, { point: PointMm; rotation: number }>()
  const pumpApproaches = plan.passages.filter(row => !row.private && row.input.kind === 'corridor' && row.centerline.length === 2)
    .flatMap(row => [[row.from, row.to], [row.to, row.from]] as const)
    .filter(([room, bank]) => room.space.input.role === 'pump' && bank.space.shape === 'open'
      && (!room.space.input.facing || room.space.input.facing === room.side))
  for (const space of plan.spaces) {
    const { input, id, ring, bounds } = space, blocked = pools.get(id)
    const { x, y, width, height } = bounds, aisle = Math.min(1500, width * .38, height * .38)
    const reserved = input.clearSides.map(side => rectangle({
      x: side === 'east' ? x + width - aisle : x, y: side === 'south' ? y + height - aisle : y,
      width: side === 'east' || side === 'west' ? aisle : width, height: side === 'north' || side === 'south' ? aisle : height,
    }))
    const firstWalk = recipe.design?.walkthroughs.find(row => row.from === input.id)
    const firstPassage = firstWalk && plan.passages.find(row => row.input.id === firstWalk.passages[0])
    const exit = firstPassage && (firstPassage.from.space === space ? firstPassage.from.side : firstPassage.to.side)
    const entryFit: Fit[] = input.entry ? [{ key: input.entry === 'ladder' ? 'hatch' : 'grate',
      x: exit ? exit === 'east' ? .20 : exit === 'west' ? .78 : .50 : input.entry === 'ladder' ? .73 : .82,
      y: exit ? exit === 'north' ? .75 : exit === 'south' ? .24 : .58 : input.entry === 'ladder' ? .30 : .48,
      rotation: input.entry === 'gate' && (!exit || exit === 'east' || exit === 'west') ? 90 : 0, light: 'cool' }] : []
    const furnishings = roles[input.role] ?? []
    const fits = exit ? [...entryFit, ...furnishings] : [...furnishings, ...entryFit]
    const footprints: PointMm[][] = []
    for (const [index, fit] of fits.entries()) {
      const definition = scene.propDefinitions[explorationPropId(fit.key)]
      const pumpSide = input.facing ?? pumpApproaches.find(([room]) => room.space === space)?.[0].side ?? 'west'
      const rotation = fit.key === 'pump' ? pumpRotation[pumpSide] : fit.rotation ?? 0
      const landmark = recipe.design && landmarkFixtures[input.role] === fit.key
      const rotations = landmark && ['shelf', 'bench', 'altar'].includes(fit.key) ? [rotation, (rotation + 90) % 180] : [rotation]
      const preferred = landmark && fit.key === 'basin' ? [.42, .246] : [fit.x, fit.y]
      const positions = [...fixtureOffsets.map(([x, y]) => [preferred[0] + x, preferred[1] + y]), ...fixturePositions,
        ...(landmark ? closeFixturePositions : [])]
      const fitted = rotations.flatMap(rotation => positions.map(([x, y]) => {
        const positionMm = place(bounds, x, y)
        return { positionMm, rotation, outline: footprint(positionMm, definition.defaultFootprintMm, rotation, 120) }
      })).find(({ outline }) => polygonInside(outline, ring) && (!blocked || !polygonsOverlap(outline, blocked))
        && footprints.every(other => !polygonsOverlap(other, outline))
        && (!definition.defaultBlocksMovement || reserved.every(strip => !polygonsOverlap(strip, outline)) && routes.every(route =>
          route.private !== (input.visibility === 'gm') || !route.ring.length || !polygonsOverlap(route.ring, outline))))
      if (!fitted) continue
      footprints.push(fitted.outline)
      const fixture = `${id}:fixture:${index + 1}`
      addProp(fixture, fit.key, fitted.positionMm, areaOf(space), fitted.rotation)
      if (fit.key === 'pump') pumpFixtures.set(id, { point: fitted.positionMm, rotation })
      if (fit.light) lighting.push({ id: `${fixture}:light`, point: fitted.positionMm, source: fit.light, visibility: input.visibility })
    }
  }
  const connectedPumps = new Set<string>()
  for (const [room, bank] of pumpApproaches) {
    const space = room.space, fixture = pumpFixtures.get(space.id)
    if (!fixture || fixture.rotation !== pumpRotation[room.side] || connectedPumps.has(space.id)) continue
    const bankBox = bank.space.bounds, horizontal = room.point.y === bank.point.y
    const intake = horizontal
      ? { x: room.point.x > bank.point.x ? bankBox.x : bankBox.x + bankBox.width, y: bank.point.y }
      : { x: bank.point.x, y: room.point.y > bank.point.y ? bankBox.y : bankBox.y + bankBox.height }
    const end = between(intake, room.point, -.052)
    const channel = plan.channels.find(row => pointInPolygon(end, row.ring, false))
    if (!channel) continue
    connectedPumps.add(space.id)
    const id = `${space.id}:feed`, base = { floorId, layerId: detailLayer, editLocked: false, visibility: 'public' as const }
    const lead = toward(room.point, room.side, -350), nozzle = toward(fixture.point, room.side, 1030)
    const angle = fixture.rotation * Math.PI / 180
    const start = { x: Math.round(nozzle.x + 290 * Math.sin(angle)), y: Math.round(nozzle.y - 290 * Math.cos(angle)) }
    const elbow = horizontal ? { x: lead.x, y: start.y } : { x: start.x, y: lead.y }
    const points = [start, elbow, room.point, end]
    dressing.push({ type: 'upsertVisualBoundary', boundary: { ...base, id, binding: { kind: 'decoration' }, closed: false,
      toleranceMm: 8, sampleSpacingMm: 280, segments: points.slice(1).flatMap((end, index) => {
        const start = points[index]
        return start.x === end.x && start.y === end.y ? [] : [{ id: `${id}:run:${index + 1}`, start,
          control1: between(start, end, 1 / 3), control2: between(start, end, 2 / 3), end }]
      }) } },
    { type: 'upsertVisualEdgeLook', edgeLook: { ...base, id: `${id}:finish`, boundaryId: id, kind: 'path', side: 'both', widthMm: 255,
      color: tone.metal, accentColor: tone.ink, opacity: .95, intensity: 1, seed: id, repeatMm: 830, enabled: true } })
  }
  if (finish === 'lit') {
    dressing.push({ type: 'setVisualEnvironment', environment: mapMoodEnvironment(explorationAtmosphere[mood]) })
    // Hidden fixtures cannot change which public emitters are allocated.
    const publicLights = lighting.filter(row => row.visibility === 'public').slice(0, VISUAL_LIMITS.lights)
    const privateLights = lighting.filter(row => row.visibility === 'gm').slice(0, VISUAL_LIMITS.lights - publicLights.length)
    for (const fixture of [...publicLights, ...privateLights]) dressing.push({ type: 'upsertVisualLight', light: { id: fixture.id, floorId, layerId: effectLayer,
      visibility: fixture.visibility, editLocked: false, positionMm: fixture.point, radiusMm: fixture.source === 'cool' ? 3300 : 4300,
      intensity: fixture.source === 'cool' ? .62 : .83, color: fixture.source === 'cool' ? '#BBD6D9' : '#FFD197', wallOcclusion: true, enabled: true } })
  }
  const split = new Map(splitNewTerrainJunctions(areas.map(area => ({ id: area.id, points: area.boundaryMm }))).map(row => [row.id, row.points]))
  return { geometry: [...areas.map(area => ({ ...area, boundaryMm: split.get(area.id)! })), ...rooms, ...connections], dressing }
}

export async function prepareExplorationMap(base: EditableProject, floor: Floor, recipe: ExplorationRecipe, options: PrepareOptions & { budget: TaskBudgetProfile }) {
  const geometry = captureGeometryPairBudget(options.budget)
  const plan = withGeometryPairCounter(geometry.add, () => planExploration(recipe, floor.boundsMm))
  assertExplorationDesign(recipe, plan)
  const commands = withGeometryPairCounter(geometry.add, () => planCommands(base.document, floor, recipe, plan))
  const preparation = { ...options, terrainPairAccounting: 'map-spatial-v2' as const, onGeometryPairs: geometry.add }
  const limit = commandSelectionLimit(options.budget)
  const split = commands.geometry.length + commands.dressing.length > limit
  let project = await prepareCompositionCommands(base, split ? commands.geometry : [...commands.geometry, ...commands.dressing], preparation)
  for (let i = 0; split && i < commands.dressing.length; i += limit) {
    project = await prepareCompositionCommands(project, commands.dressing.slice(i, i + limit), preparation)
  }
  const issues = withGeometryPairCounter(geometry.add, () => getPlayerCoverageDiagnostics(project.document, project.appearance, { floorId: floor.id }))
  if (issues.length) {
    const player = publicTerrainView(project.document)
    const publicRooms = plan.spaces.filter(space => space.walled && space.input.visibility === 'public').map(space => space.groundId)
    const protectedRings = Object.values(player.terrainAreas).filter(area => area.floorId === floor.id
      && area.id !== canvasGroundId(floor.id) && !publicRooms.includes(area.id))
    const intruded = protectedRings.find(area => {
      const ring = area.boundaryMm.map(row => row.positionMm)
      return issues.some(issue => issue.missingBoundsMm.some(box => polygonsOverlap(rectangle(box), ring)))
    })
    if (intruded) {
      const label = plan.spaces.find(row => row.groundId === intruded.id)?.input.name ?? intruded.id
      throw explorationFailure(`秘密空间的遮罩会切进公开区域「${label}」。请把秘密空间移入更厚的岩体或另选进门方向。`)
    }
  }
  let nextMask = 1
  if (issues.length) project = await prepareCompositionCommands(project, coverageMaskCommands(issues, floor.id, undefined,
    () => `exploration-mask:${nextMask++}`, undefined, true), preparation)
  withGeometryPairCounter(geometry.add, () => projectScene(project.document, 'player', project.appearance, { floorId: floor.id }))
  const usage = assertTaskBudget(options.budget, measureTaskBudget(base.document, project.document, { before: base, after: project },
    { intersectionPairs: geometry.count(), candidateAttempts: 1 }, 'map-spatial-v2'))
  return { project, usage }
}

export function reviewExploration(document: SceneDocument, floor: Floor, recipe: ExplorationRecipe, enforce: boolean,
  projection?: ReturnType<typeof projectScene>, signal?: AbortSignal) {
  const plan = planExploration(recipe, floor.boundsMm), view = publicTerrainView(document)
  const check = (scene: SceneDocument, pointsMm: PointMm[], widthMm: number) => {
    signal?.throwIfAborted()
    return checkRouteOnValidScene(scene, { floorId: floor.id, pointsMm, widthMm })
  }
  let privateRoutesOk = true
  for (const row of plan.passages.filter(row => row.input.condition === 'secret')) {
    const checked = check(document, row.route, row.width)
    const opening = [1, 2].some(index => document.openings[`${row.id}:opening:${index}`]?.secret
      && !document.openings[`${row.id}:opening:${index}`].revealed)
    if (checked.ok && opening) continue
    privateRoutesOk = false
    if (enforce) throw explorationFailure(checked.issues.some(issue => issue.code === 'TERRAIN_TRAVEL_OBSTACLE')
      ? '一条主持人通路受摆件影响。可在公开房间的通路一侧留出无摆件通行带。'
      : '一条主持人通路的秘密入口或净宽未通过。请核对入口侧、途经点和门的状态。')
  }
  const result = plan.passages.filter(row => !row.private && row.input.condition !== 'secret').map(row => {
    const result = check(view, row.route, row.width)
    const blocked = row.input.condition === 'barred' || row.input.condition === 'collapsed'
    const gateWalls = [1, 2].flatMap(i => {
      const opening = view.openings[`${row.id}:opening:${i}`]
      return opening?.locked && opening.state === 'closed' ? [opening.id, opening.wallId] : []
    })
    const expected = blocked ? result.issues.some(issue =>
      issue.code === 'TERRAIN_TRAVEL_WALL' && !!issue.entityId && gateWalls.includes(issue.entityId)
      || issue.code === 'TERRAIN_TRAVEL_OBSTACLE' && issue.entityId === `${row.id}:obstruction`)
      : result.ok
    const bridge = view.paths[row.id]?.assembly?.bridge
    const connection = view.terrainConnections[row.id]
    const feature = row.input.kind === 'bridge' ? bridge?.finish === (row.input.deck === 'timber' ? 'timber' : 'steel')
      : row.input.kind === 'stairs' ? result.connectionIds.includes(row.id)
        && (!row.input.stairProfile || connection?.staircase?.preset === row.input.stairProfile) : true
    const cost = row.input.condition !== 'wet' || result.movementCostMm > result.lengthMm + .01
    const ok = expected && feature && cost
    const issues: TerrainTravelIssue[] = result.issues.length || ok ? result.issues : [{ code: 'EXPLORATION_LINK_FEATURE', message: '实际地图缺少指定的连接、障碍或移动代价。' }]
    if (!ok && enforce) throw explorationFailure(`通路「${row.input.id}」没有通过${blocked ? '阻断' : '净宽'}复核。 ${issues.map(issue => issue.message).join('；')}`)
    return { id: row.input.id, kind: row.input.kind, from: row.input.from, to: row.input.to, condition: row.input.condition,
      widthMm: row.width, blocked, ok, ...(row.input.tunnelProfile && !row.input.outlineMm && { tunnelProfile: row.natural ? 'natural' as const : 'standard' as const }), ...(!ok ? { issues } : {}),
      lengthMm: result.lengthMm, movementCostMm: result.movementCostMm, connectionIds: result.connectionIds }
  })
  const publicSpaces = plan.spaces.filter(space => space.input.visibility === 'public')
  const support = createSupportQuery(view, floor.id)
  const waters = [
    ...plan.channels.map(row => ({ id: row.id, elevationMm: -row.input.dropMm, points:
      row.points.slice(1).flatMap((p, i) => [.19, .40, .60, .81].map(t => between(row.points[i], p, t))) })),
    ...publicSpaces.flatMap(row => {
      const ring = poolRing(row)
      return ring ? [{ id: `${row.id}:pool`, elevationMm: row.input.elevationMm - row.input.pool!.depthMm, points: [between(ring[0], ring[5], .5)] }] : []
    }),
  ].map(row => {
    const actual = view.terrainAreas[row.id]
    const clear = row.points.map(p => support.sample(p))
    const exposedWater = clear.some(sample => sample?.rootSupportRef.id === row.id && !sample.walkable)
    const ok = !!actual?.blocksMovement && actual.groundElevationMm === row.elevationMm && exposedWater
    if (!ok && enforce) throw explorationFailure(`水域「${row.id}」高度或水中阻行未通过复核。`)
    return { id: row.id, expectedElevationMm: row.elevationMm, actualElevationMm: actual?.groundElevationMm ?? null, ok }
  })
  const missingFixtures = publicSpaces.flatMap(space => {
    const key = landmarkFixtures[space.input.role]
    if (!key || Object.values(view.props).some(prop => prop.supportRef.id === areaOf(space).id && prop.definitionRef?.id === explorationPropId(key))) return []
    return [{ id: space.input.id, name: space.input.name, fixture: key }]
  })
  const links = new Map(publicSpaces.map(space => [space.input.id, [] as string[]]))
  for (const link of result) if (!link.blocked && link.ok) {
    links.get(link.from)?.push(link.to); links.get(link.to)?.push(link.from)
  }
  const entries = publicSpaces.filter(space => space.input.entry).map(space => space.input.id)
  const seen = new Set<string>(), queue = entries.length ? [...entries] : publicSpaces.slice(0, 1).map(space => space.input.id)
  for (const id of queue) if (!seen.has(id)) {
    seen.add(id)
    for (const neighbor of links.get(id) ?? []) if (!seen.has(neighbor)) queue.push(neighbor)
  }
  const design = recipe.design && reviewWalkthroughs(view, floor, recipe, plan, new Set(result.filter(row => row.ok).map(row => row.id)), projection, check)
  if (enforce && design && !design.ok) {
    const details = [...design.walkthroughs.filter(row => !row.ok).map(row => row.name), ...design.gates.filter(row => !row.ok).map(row => row.id),
      ...design.inaccessible.map(row => row.id), ...design.comparisons.filter(row => !row.ok).map(row => row.id)]
    throw explorationFailure(`探索设计复核失败：${details.join('、')}。请核对入口至目标的完整通路、钥匙和路线差异。`)
  }
  return { finish: recipe.finish, mood: explorationMood(recipe), routes: result, waters, missingFixtures, privateRoutesOk, entries, reachable: [...seen],
    isolated: publicSpaces.filter(space => !seen.has(space.input.id)).map(space => space.input.id),
    passages: plan.passages.filter(row => !row.private && row.input.condition !== 'secret').map(row => ({
      id: row.input.id, boundsMm: pointsBounds(row.ring),
    })), ...(design && { design }), ok: result.every(route => route.ok) && waters.every(water => water.ok) && privateRoutesOk && (!design || design.ok) }
}
