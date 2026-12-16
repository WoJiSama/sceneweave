import type { ScenePlan } from './index.js'

/** A gallery connects staggered side chambers. The optional annex has just one shared wall. */
export function generateDungeon(scene: ScenePlan) {
  const { rng, theme, size } = scene
  const { dungeon } = theme
  const publicCount = { small: 3, medium: 4, large: 6 }[size]
  const bayCount = Math.ceil(publicCount / 2)
  const canal = rng.chance(0.75)
  const west = canal ? 6500 : 1500
  const gap = rng.int(2, 4) * 500
  const widths = Array.from({ length: bayCount }, () => rng.int(10, 13) * 500)
  const depths = Array.from({ length: publicCount }, () => rng.int(10, 13) * 500)
  const vaultDepth = 3500
  const galleryY = 1500 + Math.max(...depths) + (scene.reserveVaultSpace ? vaultDepth : 0)
  const galleryDepth = rng.int(5, 7) * 500
  const foyerEnd = west + 3500
  const firstBay = foyerEnd + 1000
  const length = widths.reduce((sum, width) => sum + width, 0) + gap * (bayCount - 1)
  const height = galleryY + galleryDepth + Math.max(...depths) + 1500
  scene.ground(firstBay + length + 1500, height, theme.industrial ? 'basalt-floor' : 'ground-rock')
  const south = galleryY + galleryDepth
  const east = firstBay + length
  // The guard chamber and its gallery are one continuous walkable floor polygon.
  const wallStyle = dungeon?.wallStyle ?? 'ruins-stone'
  const gallery = scene.polygonRoom({
    name: dungeon?.galleryName ?? (theme.industrial ? '巡检前厅与检修廊' : '守墓前厅与长廊'), purpose: 'corridor',
    wallStyle, floorMaterial: dungeon?.floor ?? 'stone-floor', polygonMm: [
      { x: west, y: galleryY - 1500 }, { x: foyerEnd, y: galleryY - 1500 }, { x: foyerEnd, y: galleryY },
      { x: east, y: galleryY }, { x: east, y: south }, { x: foyerEnd, y: south },
      { x: foyerEnd, y: south + 1500 }, { x: west, y: south + 1500 },
    ] })
  scene.prop(dungeon?.galleryProp ?? (theme.industrial ? 'watch-table' : 'stone-altar'), west + 1750, galleryY - 550, gallery)
  scene.illuminate(scene.prop('lantern', west + 850, south + 500, gallery))
  const focalProps = theme.industrial ? ['iron-cage', 'tool-rack', 'crate', 'rubble-pile'] as const
    : ['sarcophagus', 'stone-altar', 'rubble-pile', 'candle-cluster'] as const
  const names = theme.industrial ? ['隔离舱', '维修站', '冷藏库', '废料池'] : ['棺室', '祭室', '石窟', '守夜室']
  const chamberFloor = dungeon?.floor ?? (theme.industrial ? 'basalt-floor' : 'stone-floor')
  let x = firstBay
  for (const [bay, width] of widths.entries()) {
    for (const side of [0, 1]) {
      const index = bay * 2 + side
      if (index >= publicCount) continue
      const depth = depths[index]
      const y = side ? galleryY + galleryDepth : galleryY - depth
      const chamber = dungeon && dungeon.chambers[index % dungeon.chambers.length]
      const room = scene.room(x, y, width, depth, chamber?.name ?? names[index % names.length], 'chamber', wallStyle, chamberFloor)
      scene.prop(chamber?.prop ?? focalProps[index % focalProps.length], x + width / 2, y + depth / 2, room)
      scene.prop('column-base', x + 800, y + 800, room)
      scene.prop('column-base', x + width - 800, y + 800, room)
      scene.illuminate(scene.prop(dungeon?.chamberLight ?? 'brazier', x + 850, y + depth - 850, room))
    }
    x += width + gap
  }
  if (scene.secret) scene.vault(firstBay, galleryY - depths[0] - vaultDepth, widths[0], vaultDepth)
  scene.sharedDoors()
  const foyerWalls = scene.doc.walls.filter(wall => wall.roomIds.length === 1 && wall.roomIds[0] === gallery.id)
  const entrance = foyerWalls.find(wall => wall.startMm.x === west && wall.endMm.x === west)!
  scene.opening(entrance, 'door')
  if (dungeon) {
    const foyerNorth = galleryY - 1500
    const window = foyerWalls.find(wall => wall.startMm.y === foyerNorth && wall.endMm.y === foyerNorth)!
    scene.opening(window, 'window')
  }
  const building = scene.doc.buildings[0]
  building.name = scene.doc.name
  building.roof.style = 'none'
  if (canal) {
    const y = galleryY + galleryDepth / 2
    scene.doc.terrainAreas.push({ id: 'channel', floorId: scene.floorId, kind: 'water', priority: 1, elevationMm: -450,
      material: 'water-stream', visibility: 'public', polygonMm: [{ x: 2000, y: 0 }, { x: 4300, y: 0 },
        { x: 4300, y: height }, { x: 2000, y: height }] })
    scene.doc.paths.push({ id: 'channel-crossing', floorId: scene.floorId, kind: 'bridge', visibility: 'public',
      widthMm: 1750, elevationMm: 250, material: 'bridge-timber', centerlineMm: [{ x: 1300, y }, { x: 5000, y }] })
  }
}
