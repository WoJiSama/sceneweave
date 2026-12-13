import { distancePointToSegmentMm, pointInPolygonMm } from '@sceneweave/core'
import type { PointMm, TerrainAreaV2 } from '@sceneweave/core'
import type { GeneratedProp, ScenePlan } from './index.js'

function edgeDistance(point: PointMm, ring: PointMm[]) {
  return Math.min(...ring.map((p, i) => distancePointToSegmentMm(point, p, ring[(i + 1) % ring.length]).distMm))
}

function scatter(scene: ScenePlan, width: number, height: number, water: TerrainAreaV2, patches: TerrainAreaV2[]) {
  const { rng, doc } = scene
  const clusters = [[0.16, 0.80], [0.80, 0.18], [0.30, 0.22], [0.68, 0.78], [0.90, 0.33]]
  const species: readonly GeneratedProp[] = scene.theme.industrial
    ? ['dead-tree', 'boulder', 'rubble-pile', 'shrub', 'fern']
    : ['pine-tree', 'broadleaf-tree', 'shrub', 'fern', 'boulder']
  const goal = { small: 20, medium: 32, large: 46 }[scene.size]
  function tryPlace(category: GeneratedProp): boolean {
    const [cx, cy] = rng.pick(clusters)
    const p = { x: rng.snap(cx * width + rng.int(-3200, 3200)), y: rng.snap(cy * height + rng.int(-2400, 2400)) }
    const radius = scene.radius(category) + 150
    if (p.x < radius || p.x > width - radius || p.y < radius || p.y > height - radius) return false
    if (pointInPolygonMm(p, water.polygonMm) || edgeDistance(p, water.polygonMm) <= radius) return false
    if (doc.rooms.some(room => pointInPolygonMm(p, room.polygonMm) || edgeDistance(p, room.polygonMm) <= radius + 650)) return false
    if (doc.paths.some(path => path.centerlineMm.slice(1).some((end, i) =>
      distancePointToSegmentMm(p, path.centerlineMm[i], end).distMm <= path.widthMm / 2 + radius + 200))) return false
    if (doc.props.some(prop => Math.hypot(p.x - prop.positionMm.x, p.y - prop.positionMm.y)
      <= radius + Math.hypot(prop.sizeMm.width, prop.sizeMm.depth) / 2)) return false
    if (patches.some(patch => edgeDistance(p, patch.polygonMm) <= radius)) return false
    const prop = scene.prop(category, p.x, p.y)
    prop.rotationDeg = rng.int(0, 359)
    prop.elevationMm = patches.findLast(patch => pointInPolygonMm(p, patch.polygonMm))?.elevationMm ?? 0
    return true
  }

  const before = doc.props.length
  // Place the larger silhouettes first, while the clearings still have room for them.
  for (const category of species) {
    for (let i = 0; i < 200; i++) if (tryPlace(category)) break
  }
  for (let i = 0; doc.props.length - before < goal && i < goal * 100; i++) tryPlace(rng.pick(species))
}

export function generateWilderness(scene: ScenePlan) {
  const { rng, theme, floorId, doc } = scene
  const { wilderness } = theme
  const coastal = wilderness?.coastal ?? false
  const [width, height] = { small: [18000, 14000], medium: [24000, 18000], large: [30000, 22000] }[scene.size]
  const point = (u: number, v: number) => ({ x: rng.snap(width * u), y: rng.snap(height * v) })
  scene.ground(width, height, wilderness?.ground ?? (theme.industrial ? 'ground-loam' : 'ground-grass'))
  const hills: Pick<TerrainAreaV2, 'id' | 'material' | 'elevationMm' | 'polygonMm'>[] = [
    { id: coastal ? 'sand-bank' : 'moss-bank', material: coastal ? 'ground-gravel' : 'ground-moss', elevationMm: 300,
      polygonMm: [point(0, 0.70), point(0.18, 0.72), point(0.32, 0.84), point(0.36, 1), point(0, 1)] },
    { id: 'gravel-shelf', material: 'ground-gravel', elevationMm: 300,
      polygonMm: [point(0.66, 0), point(1, 0), point(1, 0.31), point(0.86, 0.34), point(0.72, 0.24)] },
    { id: 'rock-crest', material: 'ground-rock', elevationMm: 600,
      polygonMm: [point(0.78, 0), point(1, 0), point(1, 0.17), point(0.90, 0.22), point(0.81, 0.15)] },
  ]
  const patches: TerrainAreaV2[] = hills.map((patch, i) => ({ ...patch,
    floorId, priority: i + 1, kind: 'ground', visibility: 'public', ...(patch.id === 'sand-bank' && { fluidContact: 'sand' }) }))
  doc.terrainAreas.push(...patches)

  const crossX = rng.snap(width * 0.5 + rng.int(-450, 450))
  const crossY = rng.snap(height * 0.50 + rng.int(-300, 300))
  const halfWidth = rng.int(8, 12) * 100 + (coastal ? 600 : 0)
  const bend = rng.int(10, 18) * 100
  // A straight reach under the deck supplies two parallel banks and dry abutments.
  const reaches = [{ x: crossX - bend, y: 0 }, { x: crossX + bend, y: rng.snap(height * 0.24) },
    { x: crossX, y: crossY - 1500 }, { x: crossX, y: crossY + 1500 },
    { x: crossX - bend, y: rng.snap(height * 0.78) }, { x: crossX + bend, y: height }]
  const water: TerrainAreaV2 = { id: coastal ? 'tidal-channel' : 'stream', floorId, kind: 'water', material: 'water-stream', priority: 4,
    elevationMm: -350, visibility: 'public', fluid: { liquid: 'water', mode: 'river', bank: 'auto', centerlineMm: reaches, widthMm: halfWidth * 2 },
    polygonMm: [...reaches.map(({ x, y }) => ({ x: x - halfWidth, y })),
      ...reaches.toReversed().map(({ x, y }) => ({ x: x + halfWidth, y }))] }
  doc.terrainAreas.push(water)
  const west = { x: crossX - halfWidth - 950, y: crossY }
  const east = { x: crossX + halfWidth + 950, y: crossY }
  const road = { floorId, kind: 'road', material: wilderness?.road ?? (theme.industrial ? 'path-cobble' : 'path-gravel'),
    widthMm: 1500, elevationMm: 0, visibility: 'public' } as const
  doc.paths.push({ ...road, id: 'west-trail', centerlineMm: [point(0, 0.59), point(0.18, 0.52), point(0.29, 0.55), west] },
    { ...road, id: 'east-trail', centerlineMm: [east, point(0.73, 0.47), point(0.84, 0.51), point(1, 0.60)] },
    { ...road, id: `${water.id}-bridge`, kind: 'bridge', material: 'bridge-timber', centerlineMm: [west, east], elevationMm: 240, widthMm: 1900 })

  if (wilderness || scene.size !== 'small' || rng.chance(0.6)) {
    const name = wilderness?.shelterName ?? (theme.industrial ? '巡检站' : '巡林小屋')
    const cabin = scene.room(1000, 1000, 4100, 3200, name, 'shelter', theme.cabin)
    scene.roof()
    const doorWall = scene.doc.walls.find(wall => wall.startMm.y === 4200 && wall.endMm.y === 4200)!
    scene.opening(doorWall, 'door')
    scene.prop(theme.table, 2350, 1850, cabin)
    scene.illuminate(scene.prop('lantern', 4450, 1650, cabin))
  }
  const tentName = wilderness?.tentName ?? (theme.industrial ? '作业帐篷' : '巡林帐篷')
  scene.prop('tent', width - 2200, height - 2300, undefined, tentName)
  const campLight = scene.prop(wilderness?.campLight ?? (theme.industrial ? 'brazier' : 'campfire'), width - 4700, height - 2400)
  scene.illuminate(campLight, wilderness ? undefined : theme.industrial ? '#ff9b3d' : '#ff8c3a')
  scene.prop(theme.industrial ? 'bridge-rail' : 'fallen-log', width - 4700, height - 900)
  scene.prop(theme.industrial ? 'crate' : 'rucksack', width - 1150, height - 750)
  scatter(scene, width, height, water, patches)
}
