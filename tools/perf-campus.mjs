const propSizes = {
  'trestle-table': [1800, 850, 760],
  barrel: [580, 580, 850],
  crate: [700, 620, 630],
  lantern: [280, 280, 440],
  brazier: [650, 650, 900],
  'pine-tree': [1440, 1440, 3700],
  boulder: [1300, 1000, 820],
}
const indoorProps = ['trestle-table', 'barrel', 'crate', 'lantern', 'crate']
const gardenProps = ['pine-tree', 'boulder', 'crate', 'boulder', 'barrel', 'pine-tree', 'boulder', 'pine-tree', 'boulder']

function rectangle(x, y, width, height) {
  return [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }]
}

function campusProp(category, id, floorId, x, y, slot, roomId) {
  const [width, depth, height] = propSizes[category]
  const glows = category === 'lantern' || category === 'brazier'
  return {
    id, floorId, roomId, name: category.replaceAll('-', ' '), category,
    positionMm: { x: x + (slot * 37 % 251) - 125, y: y + (slot * 53 % 251) - 125 },
    elevationMm: 0, rotationDeg: (slot * 53) % 360, sizeMm: { width, depth, height },
    layer: category === 'pine-tree' ? 'canopy' : 'object', visibility: 'public',
    isDecoration: category === 'pine-tree' || category === 'boulder',
    ...(glows && { glow: { color: '#ffb365', radiusMm: 4500, intensity: 4, flicker: 0.13 } }),
  }
}

export function buildCampus(propCount) {
  const floorId = 'ground'
  const width = 190_000
  const height = 84_000
  // The smaller workload uses one quarter of the same placements and keeps the campus topology fixed.
  const stride = 2_000 / propCount
  const terrain = (id, material, priority, polygonMm, kind = 'ground') => ({
    id, floorId, kind, material, priority, polygonMm, elevationMm: 0, visibility: 'public',
  })
  const doc = {
    format: 'sceneweave-world', schemaVersion: 2, id: `perf-campus-${propCount}`,
    name: `Riverside trading campus (${propCount} props)`, packId: 'fantasy-medieval',
    environment: { timeOfDay: 'dusk', weather: 'clear', artStyle2D: 'original', sunAzimuthDeg: 235, sunElevationDeg: 14 },
    floors: [{ id: floorId, name: 'Ground floor', index: 0, elevationMm: 0, boundsMm: { x: 0, y: 0, width, height } }],
    buildings: [], rooms: [], walls: [], paths: [], props: [], lights: [], privacyMasks: [], notes: [], assets: {},
    terrainAreas: [
      terrain('meadow', 'ground-grass', 0, rectangle(0, 0, width, height)),
      terrain('river', 'water-stream', 1, rectangle(0, 39_500, width, 5_000), 'water'),
    ],
  }
  for (let site = 0; site < 10; site++) {
    const x = (site % 5) * 38_000
    const y = Math.floor(site / 5) * 46_000
    const buildingId = `hall-${site}`
    const building = {
      id: buildingId, floorId, name: `Trading hall ${site + 1}`, roomIds: [],
      wallStyle: 'tavern-masonry', visibility: 'public',
      roof: { style: 'gable', material: 'terracotta', overhangMm: 400, pitchDeg: 33, ridgeAxis: 'auto' },
    }
    doc.buildings.push(building)
    doc.terrainAreas.push(terrain(`yard-${site}`, 'ground-gravel', 1, rectangle(x + 20_500, y + 2_800, 15_000, 16_400)))
    const walls = new Map()
    for (const [index, purpose] of ['Mess hall', 'Storehouse', 'Lodge', 'Watch room'].entries()) {
      const roomId = `${buildingId}-room-${index}`
      const roomX = x + 3_400 + (index % 2) * 8_000
      const roomY = y + 2_300 + Math.floor(index / 2) * 8_500
      const polygonMm = rectangle(roomX, roomY, 8_000, 8_500)
      building.roomIds.push(roomId)
      doc.rooms.push({
        id: roomId, floorId, buildingId, name: purpose, purpose, polygonMm,
        floorMaterial: index === 1 ? 'stone-floor' : 'wood-floor', elevationMm: 0, visibility: 'public',
      })
      // Normalize edge direction so both adjoining rooms reference the same wall.
      polygonMm.forEach((a, edge) => {
        const b = polygonMm[(edge + 1) % polygonMm.length]
        const [startMm, endMm] = a.x < b.x || (a.x === b.x && a.y < b.y) ? [a, b] : [b, a]
        const key = `${startMm.x},${startMm.y}/${endMm.x},${endMm.y}`
        if (!walls.has(key)) {
          walls.set(key, {
            id: `${buildingId}-wall-${walls.size}`, floorId, buildingId, startMm, endMm,
            thicknessMm: 280, heightMm: 3_000, elevationMm: 0, style: building.wallStyle,
            roomIds: [], blocksSight: true, blocksMovement: true, openings: [],
          })
        }
        walls.get(key).roomIds.push(roomId)
      })
      for (let slot = 0; slot < 12; slot += stride) {
        const category = indoorProps[(slot + index + site) % indoorProps.length]
        doc.props.push(campusProp(category, `${roomId}-prop-${slot}`, floorId,
          roomX + 1_400 + (slot % 4) * 1_800, roomY + 1_600 + Math.floor(slot / 4) * 2_400, slot, roomId))
      }
      if (index === 0) {
        doc.lights.push({
          id: `${buildingId}-light`, floorId, roomId, positionMm: { x: roomX + 4_000, y: roomY + 4_250 },
          elevationMm: 2_400, color: '#ffc38b', radiusMm: 6_000, intensity: 6, visibility: 'public',
        })
      }
    }
    for (const wall of walls.values()) {
      const { startMm, endMm } = wall
      const door = wall.roomIds.length === 2 || (startMm.x === x + 3_400 && endMm.y === y + 2_300)
      wall.openings.push({
        id: `${wall.id}-opening`, wallId: wall.id, kind: door ? 'door' : 'window',
        centerOffsetMm: Math.hypot(endMm.x - startMm.x, endMm.y - startMm.y) / 2,
        widthMm: door ? 1_100 : 1_500, sillMm: door ? 0 : 850, heightMm: door ? 2_200 : 1_200,
        state: door ? 'open' : 'closed', locked: false, secret: false, revealed: true,
      })
      doc.walls.push(wall)
    }
    for (let cell = 0; cell < 152; cell += stride) {
      const slot = cell + (Math.floor(cell / 16) % stride)
      const category = slot % 37 === 0 ? 'brazier' : gardenProps[(slot + site) % gardenProps.length]
      doc.props.push(campusProp(category, `${buildingId}-garden-${slot}`, floorId,
        x + 2_300 + (slot % 16) * 2_150, y + 21_900 + Math.floor(slot / 16) * 1_625, slot))
    }
  }
  return doc
}
