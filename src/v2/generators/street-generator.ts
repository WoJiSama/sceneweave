import {
  computeClearanceWarnings, distancePointToSegmentMm, FILL_MODEL_SEEDS, filterWorldForAudience, isSimplePolygonMm, pointInPolygonMm, WorldStore,
  type PathV2, type PointMm, type PropV2, type TerrainAreaV2, type WorldDocumentV2,
} from '@sceneweave/core'
import type { ScenePlan } from './index.js'
import { furnishStreetInteriors } from './street-interiors.js'
import { nameRiverside } from './street-labels.js'
import { planStreet, type StreetLot, type StreetOptions } from './street-planner.js'
import { planWoodland } from './woodland-planner.js'

function nearestOnStreet(point: PointMm, street: PathV2) {
  return street.centerlineMm.slice(1).map((end, i) =>
    distancePointToSegmentMm(point, street.centerlineMm[i], end)).reduce((a, b) => a.distMm < b.distMm ? a : b)
}

function entrancePath(lot: StreetLot, street: PathV2, material: PathV2['material'] = 'path-gravel'): PathV2 {
  const [a, b] = lot.room.polygonMm
  const door = lot.openings.find(o => o.kind === 'door')!
  const t = door.centerOffsetMm / Math.hypot(b.x - a.x, b.y - a.y)
  const entry = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) }
  const { projectedMm, distMm } = nearestOnStreet(entry, street)
  const towardRoad = (offset: number) => ({
    x: Math.round(entry.x + (projectedMm.x - entry.x) * offset / distMm),
    y: Math.round(entry.y + (projectedMm.y - entry.y) * offset / distMm),
  })
  // Stop just outside the actual threshold. The terrain renderer finishes the join to the door.
  return { ...street, id: 'porch-' + lot.key, material, widthMm: door.widthMm,
    centerlineMm: [towardRoad((lot.room.wallThicknessMm ?? 200) / 2 + 80), towardRoad(distMm - street.widthMm / 2)] }
}

function pavements(lots: StreetLot[], street: PathV2, material: PathV2['material']): TerrainAreaV2[] {
  if (!lots.length) return []
  const paving: TerrainAreaV2[] = []
  let start = lots[0].room.polygonMm[0]
  for (let i = 0; i < lots.length; i++) {
    const end = lots[i].room.polygonMm[1]
    const next = lots[i + 1]?.room.polygonMm[0]
    if (next?.x === end.x && next.y === end.y) continue
    const atEnd = nearestOnStreet(end, street).projectedMm
    const atNext = next && nearestOnStreet(next, street).projectedMm
    // Continue the walk between adjacent rows on the same side. The opposite
    // side starts a fresh strip, even on the narrow market lane.
    const sameSide = next && atNext && (end.x - atEnd.x) * (next.x - atNext.x) + (end.y - atEnd.y) * (next.y - atNext.y) > 0
    const polygonMm = [start, end, ...(sameSide ? [next, atNext] : [atEnd]), nearestOnStreet(start, street).projectedMm]
    if (isSimplePolygonMm(polygonMm)) paving.push({
      id: 'pavement-' + lots[i].key, floorId: street.floorId, kind: 'ground', material,
      elevationMm: 0, priority: 2, visibility: street.visibility, polygonMm,
    })
    if (next) start = next
  }
  return paving
}

function distanceToGreenEdge(point: PointMm, court: PointMm[]): number {
  return Math.min(...court.map((start, i) => distancePointToSegmentMm(point, start, court[(i + 1) % court.length]).distMm))
}

function sceneryRadius({ sizeMm, scale = 1 }: Pick<PropV2, 'sizeMm' | 'scale'>): number {
  return Math.hypot(sizeMm.width, sizeMm.depth) * scale / 2
}

function bridgeGreenScenery(floorId: string, court: PointMm[], paths: PathV2[]): Omit<PropV2, 'id'>[] {
  const [northwest, northeast, southeast, southwest] = court
  const mix = (a: number, b: number, t: number) => a + (b - a) * t
  // Group the trees toward the west end and leave the bridge-facing corner open.
  const planting = [
    { u: 0.25, v: 0.30, category: 'broadleaf-tree', name: '绿庭阔叶树', size: [2250, 1850, 3200], rotationDeg: 18, modelSeed: 5 },
    { u: 0.23, v: 0.72, category: 'broadleaf-tree', name: '绿庭幼树', size: [1550, 1370, 2300], rotationDeg: 123, modelSeed: 19 },
    { u: 0.58, v: 0.46, category: 'pine-tree', name: '绿庭幼松', size: [1320, 1190, 2600], rotationDeg: 36, modelSeed: 1 },
    { u: 0.72, v: 0.76, category: 'stone-bench', name: '观河石凳', size: [1650, 490, 460], rotationDeg: 3, modelSeed: undefined },
  ] as const
  const props: Omit<PropV2, 'id'>[] = []
  for (const { u, v, category, name, size: [width, depth, height], rotationDeg, modelSeed } of planting) {
    const positionMm = {
      x: Math.round(mix(mix(northwest.x, northeast.x, u), mix(southwest.x, southeast.x, u), v)),
      y: Math.round(mix(mix(northwest.y, northeast.y, u), mix(southwest.y, southeast.y, u), v)),
    }
    const sizeMm = { width, depth, height }
    const radius = sceneryRadius({ sizeMm })
    if (!pointInPolygonMm(positionMm, court) || distanceToGreenEdge(positionMm, court) <= radius + 140
      || paths.some(path => nearestOnStreet(positionMm, path).distMm <= radius + path.widthMm / 2 + 300)
      || props.some(other => Math.hypot(other.positionMm.x - positionMm.x, other.positionMm.y - positionMm.y)
        <= radius + sceneryRadius(other) + 140)) continue
    props.push({
      floorId, category, name, positionMm, sizeMm, elevationMm: 0, rotationDeg, visibility: 'public',
      ...(modelSeed === undefined ? { layer: 'object' } : { layer: 'canopy', volumeKind: 'tree', modelSeed }),
    })
  }
  return props
}

function addRiversideScenery(district: WorldStore, floorId: string, width: number, height: number,
  waterY: number, court?: PointMm[]): void {
  const snapshot = district.getSnapshot()
  const river = snapshot.terrainAreas.find(area => area.id === 'riverside')!
  const selected: Omit<PropV2, 'id'>[] = []
  const types: readonly {
    category: PropV2['category']
    name: string
    sizeMm: PropV2['sizeMm']
    target: number
    layer?: PropV2['layer']
    isDecoration?: boolean
    seed?: number
  }[] = [
    { category: 'stone-well', name: '河畔石井', sizeMm: { width: 1350, depth: 1350, height: 2150 }, target: 0.34 },
    { category: 'notice-board', name: '河畔告示栏', sizeMm: { width: 1350, depth: 360, height: 2050 }, target: 0.74 },
    { category: 'handcart', name: '河畔手推车', sizeMm: { width: 1750, depth: 1050, height: 980 }, target: 0.20, seed: 3 },
    { category: 'market-stall', name: '河畔摊位', sizeMm: { width: 2200, depth: 1300, height: 2550 }, target: 0.62, seed: 11 },
    { category: 'barrel', name: '河岸木桶', sizeMm: { width: 650, depth: 650, height: 900 }, target: 0.42, seed: 5 },
    { category: 'crate', name: '河岸货箱', sizeMm: { width: 820, depth: 640, height: 620 }, target: 0.44, seed: 13 },
    { category: 'crate', name: '河岸果蔬箱', sizeMm: { width: 820, depth: 640, height: 620 }, target: 0.58, seed: 29 },
    { category: 'barrel', name: '桥畔木桶', sizeMm: { width: 650, depth: 650, height: 900 }, target: 0.60, seed: 7 },
    { category: 'boulder', name: '河岸青石', sizeMm: { width: 1150, depth: 980, height: 780 }, target: 0.46, layer: 'ground', isDecoration: true, seed: 2 },
    { category: 'shrub', name: '桥畔花灌木', sizeMm: { width: 1300, depth: 1300, height: 1000 }, target: 0.56, layer: 'ground', isDecoration: true, seed: 3 },
    { category: 'wooden-fence', name: '河岸木栅栏', sizeMm: { width: 2000, depth: 220, height: 1020 }, target: 0.28, seed: 2 },
    { category: 'wooden-fence', name: '河岸木栅栏', sizeMm: { width: 2000, depth: 220, height: 1020 }, target: 0.70, seed: 4 },
    { category: 'shrub', name: '河岸灌木', sizeMm: { width: 1350, depth: 1350, height: 1050 }, target: 0.31, layer: 'ground', isDecoration: true, seed: 1 },
    { category: 'shrub', name: '河岸花灌木', sizeMm: { width: 1450, depth: 1450, height: 1100 }, target: 0.48, layer: 'ground', isDecoration: true, seed: 2 },
    { category: 'shrub', name: '河岸灌木', sizeMm: { width: 1250, depth: 1250, height: 950 }, target: 0.66, layer: 'ground', isDecoration: true, seed: 5 },
    { category: 'shrub', name: '河岸花灌木', sizeMm: { width: 1400, depth: 1400, height: 1080 }, target: 0.78, layer: 'ground', isDecoration: true, seed: 8 },
    { category: 'flower-patch', name: '野花丛', sizeMm: { width: 1100, depth: 1100, height: 420 }, target: 0.38, layer: 'ground', isDecoration: true, seed: 3 },
    { category: 'flower-patch', name: '野花丛', sizeMm: { width: 1100, depth: 1100, height: 420 }, target: 0.54, layer: 'ground', isDecoration: true, seed: 9 },
    { category: 'grass-tuft', name: '草丛', sizeMm: { width: 1100, depth: 1100, height: 520 }, target: 0.36, layer: 'ground', isDecoration: true, seed: 4 },
    { category: 'grass-tuft', name: '草丛', sizeMm: { width: 1200, depth: 1200, height: 560 }, target: 0.52, layer: 'ground', isDecoration: true, seed: 12 },
    { category: 'grass-tuft', name: '草丛', sizeMm: { width: 1050, depth: 1050, height: 480 }, target: 0.68, layer: 'ground', isDecoration: true, seed: 17 },
  ]
  for (const [index, { category, name, sizeMm, target, layer = 'object', isDecoration, seed }] of types.entries()) {
    const radius = sceneryRadius({ sizeMm })
    const candidates: PointMm[] = []
    if (court && index === 0) {
      const xs = court.map(point => point.x), ys = court.map(point => point.y)
      for (let x = Math.min(...xs) + 500; x < Math.max(...xs); x += 350) {
        for (let y = Math.min(...ys) + 500; y < Math.max(...ys); y += 350) candidates.push({ x, y })
      }
      const center = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }
      candidates.sort((a, b) => Math.hypot(a.x - center.x, a.y - center.y) - Math.hypot(b.x - center.x, b.y - center.y))
    } else {
      for (const bankY of [waterY - 5200, waterY + 5200]) for (let dx = -5400; dx <= 5400; dx += 900) {
        for (let dy = -1800; dy <= 1800; dy += 600) candidates.push({ x: Math.round(width * target + dx), y: bankY + dy })
      }
      candidates.sort((a, b) => Math.abs(a.x - width * target) + Math.abs(a.y - (waterY - 5200))
        - Math.abs(b.x - width * target) - Math.abs(b.y - (waterY - 5200)))
    }
    for (const positionMm of candidates) {
      if (positionMm.x < radius + 400 || positionMm.x > width - radius - 400
        || positionMm.y < radius + 400 || positionMm.y > height - radius - 400) continue
      if (court && index === 0 && (!pointInPolygonMm(positionMm, court) || distanceToGreenEdge(positionMm, court) <= radius + 140)) continue
      if (court && index > 0 && pointInPolygonMm(positionMm, court) && distanceToGreenEdge(positionMm, court) <= radius + 140) continue
      if (pointInPolygonMm(positionMm, river.polygonMm) || distanceToGreenEdge(positionMm, river.polygonMm) <= radius + 350) continue
      if (snapshot.paths.some(path => nearestOnStreet(positionMm, path).distMm <= radius + path.widthMm / 2 + 350)) continue
      if ([...snapshot.props, ...selected].some(other => Math.hypot(other.positionMm.x - positionMm.x, other.positionMm.y - positionMm.y)
        <= radius + sceneryRadius(other) + 200)) continue
      if (snapshot.rooms.some(room => pointInPolygonMm(positionMm, room.polygonMm))) continue
      if (snapshot.walls.some(wall => distancePointToSegmentMm(positionMm, wall.startMm, wall.endMm).distMm <= radius + 1100)) continue
      const aligned = category === 'wooden-fence' || category === 'wooden-bench' || category === 'market-stall' || category === 'notice-board'
      const prop: Omit<PropV2, 'id'> = { floorId, category, name, nameOrigin: 'generated', positionMm, sizeMm,
        elevationMm: 0, rotationDeg: aligned ? (positionMm.y < waterY ? 0 : 180) : (index * 37) % 360,
        visibility: 'public', layer, ...(isDecoration && { isDecoration: true }), modelSeed: seed ?? 19 }
      const trial = { ...snapshot, props: [...snapshot.props, ...selected.map((item, i) => ({ ...item, id: `candidate-${i}` })),
        { ...prop, id: `candidate-${selected.length}` }] }
      if (computeClearanceWarnings(filterWorldForAudience(trial, 'gm', floorId)).length) continue
      selected.push(prop)
      break
    }
  }
  if (selected.length && district.addPropsBatch(selected, { requireAll: true }).length !== selected.length) {
    throw new Error('河畔街景无法落地。')
  }
}

function withoutStreetDetail(world: WorldDocumentV2): WorldDocumentV2 {
  return {
    ...world,
    buildings: world.buildings.map(({ facade: _facade, ...building }) => ({
      ...building, roof: { style: 'none', material: building.roof.material, overhangMm: 0, pitchDeg: 0, ridgeAxis: 'auto' },
    })),
    rooms: world.rooms.map(({ frontage: _frontage, ...room }) => room),
    walls: world.walls.map(wall => ({ ...wall, openings: [] })),
    props: [],
    lights: [],
  }
}

function generateTerracedDistrict(scene: ScenePlan) {
  const { rng, doc, floorId } = scene
  const modern = doc.packId === 'modern-urban'
  const storybook = doc.packId === 'fairytale-riverside'
  const size = {
    small: { width: 36_000, height: 43_000, streets: [10_200, 25_800], trees: 6 },
    medium: { width: 54_800, height: 46_400, streets: [10_600, 27_800], trees: 9 },
    large: { width: 73_600, height: 65_700, streets: [10_400, 27_800, 43_800], trees: 13 },
  }[scene.size]
  const { width, height } = size
  scene.ground(width, height, 'ground-grass')
  const mid = Math.round(width * 0.53 / 100) * 100 + rng.int(-12, 12) * 100
  const waterY = height - 7500
  const bank = 1650
  const stream = [0, Math.round(width * 0.23), mid - 3700, mid + 3700, Math.round(width * 0.81), width]
    .map((x, i) => ({ x, y: waterY + (i === 2 || i === 3 ? 0 : rng.int(-8, 8) * 100) }))
  const lastStreet = size.streets[size.streets.length - 1]
  const southPavingMm = lastStreet + (scene.size === 'large' ? 10_600 : 5900)
  doc.terrainAreas.push(
    { id: 'district-paving', floorId, kind: 'ground', material: modern ? 'ground-gravel' : 'ground-grass', elevationMm: 0, priority: 1, visibility: 'public',
      polygonMm: [{ x: 900, y: 1900 }, { x: width - 1800, y: 1300 }, { x: width - 600, y: southPavingMm },
        { x: mid + 3300, y: southPavingMm + 450 }, { x: mid - 5500, y: southPavingMm + 350 }, { x: 1000, y: southPavingMm - 1000 }] },
    { id: 'riverside', floorId, kind: 'water', material: 'water-stream', elevationMm: -370, priority: 4, visibility: 'public',
      fluid: { liquid: 'water', mode: 'river', bank: 'auto', centerlineMm: stream, widthMm: bank * 2 },
      polygonMm: [...stream.map(point => ({ x: point.x, y: point.y - bank })),
        ...stream.toReversed().map(point => ({ x: point.x, y: point.y + bank }))] },
  )
  const road = { floorId, kind: 'road', material: modern ? 'path-gravel' : 'path-cobble', widthMm: 2600, elevationMm: 0, visibility: 'public' } as const
  const head = { x: mid, y: waterY - bank - 950 }, tail = { x: mid, y: waterY + bank + 950 }
  doc.paths.push(
    { ...road, id: 'bridge-lane', centerlineMm: [{ x: mid - 550, y: 1200 }, { x: mid, y: lastStreet - 2900 }, head] },
    { ...road, id: 'river-bridge', kind: 'bridge', material: modern ? 'stone-floor' : 'bridge-timber',
      centerlineMm: [head, tail], elevationMm: 200, widthMm: 2900, railing: true },
    { ...road, id: 'southern-road', centerlineMm: [tail, { x: mid + 300, y: height - 700 }] },
  )
  const marketX = Math.round(width * 0.285)
  const [north, center] = size.streets
  const marketLane: PathV2 | undefined = scene.size === 'small' ? undefined : {
    ...road, id: 'crooked-lane', widthMm: 1900,
    centerlineMm: [{ x: marketX - 300, y: north - 380 }, { x: marketX + 700, y: north + 7600 }, { x: marketX + 700, y: center + 550 }],
  }
  if (marketLane) doc.paths.push(marketLane)
  const artisanLane: PathV2 | undefined = scene.size === 'large' ? {
    ...road, id: 'artisan-lane', widthMm: 1770,
    centerlineMm: [{ x: width - 15_500, y: center - 300 }, { x: width - 14_400, y: center + 6900 },
      { x: width - 13_600, y: lastStreet + 400 }],
  } : undefined
  if (artisanLane) doc.paths.push(artisanLane)
  const mainStreets = size.streets.map((y, index): PathV2 => {
    const bow = rng.int(-6, 6) * 100
    return {
      ...road, id: 'high-street-' + index, widthMm: index === 0 ? 3200 : 2900,
      centerlineMm: [{ x: 1700, y: y - bow }, { x: mid, y }, { x: width - 1700, y: y + bow }],
    }
  })
  doc.paths.push(...mainStreets)
  const quayMm = waterY + bank + 1750
  doc.paths.push({
    ...road, id: 'quay-walk', widthMm: 1550,
    centerlineMm: [{ x: 5000, y: quayMm + 400 }, { x: mid, y: quayMm }, { x: width - 4200, y: quayMm + 250 }],
  })
  const quayStreets: PathV2[] = scene.size === 'large' ? [
    { ...road, id: 'quay-front-west', widthMm: 1550, centerlineMm: [
      { x: 6500, y: waterY - 4310 }, { x: 21_000, y: waterY - 4450 }] },
    { ...road, id: 'quay-front-spur', widthMm: 1450, centerlineMm: [
      { x: 22_400, y: lastStreet }, { x: 21_000, y: waterY - 4450 }] },
    { ...road, id: 'quay-front-east', widthMm: 1450, centerlineMm: [
      { x: mid, y: waterY - 4600 }, { x: width - 15_500, y: waterY - 4420 }] },
  ] : []
  doc.paths.push(...quayStreets)
  const court = scene.size === 'large' ? [
    { x: mid - 10_900, y: lastStreet + 4700 }, { x: mid - 3300, y: lastStreet + 4450 },
    { x: mid - 3300, y: waterY - 3250 }, { x: mid - 10_500, y: waterY - 3470 },
  ] : undefined
  if (court) doc.terrainAreas.push({
    id: 'bridge-green', floorId, kind: 'ground', material: 'ground-grass', elevationMm: 0, priority: 3, visibility: 'public',
    polygonMm: court,
  })
  for (const [i, point] of [head, tail].entries()) {
    const lamp = scene.prop('street-lamp', mid + (i ? 1850 : -1850), point.y, undefined, '桥头街灯')
    lamp.nameOrigin = 'generated'
    lamp.glow = { color: '#ffba73', radiusMm: 3600, intensity: 1.0, flicker: 0.07 }
  }
  const store = new WorldStore(doc)
  const approaches: PathV2[] = [], sidewalks: TerrainAreaV2[] = []
  const frontages: { street: PathV2; side: StreetOptions['side']; setbackMm: number; quay?: boolean }[] = [
    ...quayStreets.map((street, index) => ({ street, side: index === 1 ? 'right' as const : 'left' as const, setbackMm: 320, quay: true })),
    ...[marketLane, artisanLane].flatMap(street => street ? [{ street, side: 'left' as const, setbackMm: 580 }] : []),
    ...mainStreets.map(street => ({ street, side: 'both' as const, setbackMm: 670 })),
  ]
  for (const { street, side, setbackMm, quay } of frontages) {
    const snapshot = store.getSnapshot()
    const planningDoc = court ? { ...snapshot, privacyMasks: [...snapshot.privacyMasks,
      { id: 'reserve-bridge-green', floorId, polygonMm: court, preservePublicRooms: false }] } : snapshot
    const lots = planStreet(planningDoc, street.id, { seed: rng.int(0, 0xffffffff), layout: 'terraced', side, setbackMm, quayside: quay })
    if (!lots.length) continue
    if (store.addBuildingsBatch(lots).length !== lots.length) throw new Error('连排街区建筑布局无法落地。')
    // Door access stays editable, but belongs to the same paving as the rest of the frontage.
    const paving = modern ? 'path-cobble' : street.material
    approaches.push(...lots.map(lot => entrancePath(lot, street, paving)))
    sidewalks.push(...pavements(lots, street, paving))
  }
  const built = store.getSnapshot()
  if (!built.rooms.length) throw new Error('连排街区没有可用地块。')
  let result = { ...built, terrainAreas: [...built.terrainAreas, ...sidewalks], paths: [...built.paths, ...approaches] }
  if (scene.depth !== 'basic') {
    const district = new WorldStore(result)
    const snapshot = district.getSnapshot()
    const trees = planWoodland(snapshot, doc.terrainAreas[0].id, { seed: rng.int(0, 0xffffffff), count: size.trees - 2, species: 'mixed' })
    // Keep riverside greenery even where the dense district leaves little room for large trees.
    for (const x of [Math.round(width * 0.29), Math.round(width * 0.77)]) {
      const y = height - 2140
      if (trees.some(tree =>
        Math.hypot(tree.positionMm.x - x, tree.positionMm.y - y) < 1100 + sceneryRadius(tree))) continue
      const willow = storybook && x > mid
      trees.push({
        floorId, category: willow ? 'willow-tree' : 'broadleaf-tree', name: willow ? '河堤金叶柳' : '河堤阔叶树',
        positionMm: { x, y }, sizeMm: { width: 1450, depth: 1330, height: 2600 },
        elevationMm: 0, rotationDeg: rng.int(0, 359), layer: 'canopy', visibility: 'public', volumeKind: 'tree', modelSeed: rng.pick(FILL_MODEL_SEEDS),
      })
    }
    const greenery = court
      ? [...trees.filter(tree => !pointInPolygonMm(tree.positionMm, court)
        && distanceToGreenEdge(tree.positionMm, court) > sceneryRadius(tree) + 300), ...bridgeGreenScenery(floorId, court, snapshot.paths)]
      : trees
    if (district.addPropsBatch(greenery, { requireAll: true }).length !== greenery.length) throw new Error('街区景物无法落地。')
    addRiversideScenery(district, floorId, width, height, waterY, court)
    result = district.getSnapshot()
  }
  scene.doc = {
    ...result,
    ...(result.environment.timeOfDay === 'noon' && {
      environment: { ...result.environment, sunAzimuthDeg: 207, sunElevationDeg: 48 },
    }),
    terrainAreas: result.terrainAreas.map(area => area.kind === 'ground' ? { ...area, townSurface: true } : area),
    paths: result.paths.map(path => path.kind === 'road' ? { ...path, townSurface: true } : path),
  }
}

function generateDetachedDistrict(scene: ScenePlan) {
  const { rng, theme, doc, floorId } = scene
  const [width, height, trees] = { small: [36000, 38000, 16], medium: [54000, 41000, 38], large: [74000, 62000, 76] }[scene.size]
  const industrial = theme.industrial
  scene.ground(width, height, theme.wilderness?.ground ?? (industrial ? 'ground-gravel' : 'ground-grass'))
  const mid = width / 2 + rng.int(-5, 5) * 100
  const waterY = height - 7500
  const reach = (x: number, offset: number) => ({ x, y: waterY + offset })
  const bend = () => rng.int(-12, 12) * 100
  const stream = [reach(0, bend()), reach(width / 5, bend()), reach(mid - 3400, 0),
    reach(mid + 3400, 0), reach(width * 4 / 5, bend()), reach(width, bend())]
  const bank = rng.int(15, 20) * 100
  doc.terrainAreas.push({
    id: 'riverside', floorId, kind: 'water', material: 'water-stream', elevationMm: -350, priority: 2, visibility: 'public',
    fluid: { liquid: 'water', mode: 'river', bank: 'auto', centerlineMm: stream, widthMm: bank * 2 },
    polygonMm: [...stream.map(p => ({ x: p.x, y: p.y - bank })), ...stream.toReversed().map(p => ({ x: p.x, y: p.y + bank }))],
  })
  const road = { floorId, kind: 'road', material: theme.wilderness?.road ?? 'path-cobble', widthMm: 2600, elevationMm: 0,
    visibility: 'public' } as const
  const head = { x: mid, y: waterY - bank - 900 }
  const tail = { x: mid, y: waterY + bank + 900 }
  doc.paths.push(
    { ...road, id: 'bridge-lane', centerlineMm: [{ x: mid, y: 1500 }, head] },
    { ...road, id: 'river-bridge', kind: 'bridge', material: doc.packId === 'modern-urban' ? 'stone-floor' : 'bridge-timber',
      centerlineMm: [head, tail], elevationMm: 200, widthMm: 2900 },
    { ...road, id: 'southern-road', centerlineMm: [tail, { x: mid, y: height - 1500 }] },
  )
  const streets = scene.size === 'large' ? [13600, 35300] : [14200]
  const streetIds = streets.map((y, i) => {
    const id = 'high-street-' + i
    const at = (x: number, dy: number): PointMm => ({ x, y: y + dy })
    const turn = rng.chance(.5) ? 1 : -1
    const bow = rng.int(5, scene.size === 'small' ? 9 : 14) * turn * 100
    doc.paths.push({ ...road, id, widthMm: 3200, centerlineMm: [
      at(1800, -bow / 2), at(width / 4, bow), at(mid, 0), at(width * 3 / 4, -bow), at(width - 1800, bow / 2),
    ] })
    return id
  })
  for (const [i, point] of [head, tail].entries()) {
    const lamp = scene.prop('lantern', mid + (i ? 1860 : -1860), point.y, undefined, '桥头路灯')
    scene.illuminate(lamp)
  }
  const store = new WorldStore(doc)
  const approaches: PathV2[] = []
  for (const id of streetIds) {
    const lots = planStreet(store.getSnapshot(), id, { seed: rng.int(0, 0xffffffff), side: 'both', setbackMm: rng.int(6, 10) * 100 })
    if (!lots.length || store.addBuildingsBatch(lots).length !== lots.length) throw new Error('街区建筑布局无法落地。')
    const road = doc.paths.find(path => path.id === id)!
    approaches.push(...lots.map(lot => entrancePath(lot, road)))
  }
  const built = store.getSnapshot()
  const layout = { ...built, paths: [...built.paths, ...approaches] }
  if (scene.depth === 'basic') {
    scene.doc = layout
    return
  }
  const district = new WorldStore(layout)
  const forest = planWoodland(district.getSnapshot(), doc.terrainAreas[0].id,
    { seed: rng.int(0, 0xffffffff), count: trees, species: 'mixed' })
  if (district.addPropsBatch(forest, { requireAll: true }).length !== forest.length) throw new Error('街区树木无法落地。')
  scene.doc = district.getSnapshot()
}

/** Keep the same reservations (including bridge lamps) and layout random draws at every depth. */
export function generateStreet(scene: ScenePlan) {
  if (scene.streetLayout === 'terraced') generateTerracedDistrict(scene)
  else generateDetachedDistrict(scene)
  if (scene.depth === 'basic') scene.doc = withoutStreetDetail(scene.doc)
  scene.doc = nameRiverside(scene.doc, scene.depth === 'basic')
  if (scene.depth === 'detailed') scene.doc = furnishStreetInteriors(scene.doc, scene.seed, scene.theme.colors)
}
