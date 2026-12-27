import { createNaturalSurface } from './natural-surface.js'
import { addRoomWithSharedWalls, clampOpeningOnWall, distancePointToSegmentMm } from './topology.js'
import { assertSafeJsonKeys, tacticalGridSchema } from './validate.js'
import type { ArtStyle2D, EnvironmentV2, MaterialCategory, OpeningV2, PointMm, PropV2, TacticalGridV2, WorldDocumentV2 } from './world.js'

type StarterTheme = 'outdoor' | 'indoor' | 'cyberpunk'

interface BlankWorldOptions {
  name?: string
  theme?: StarterTheme
  packId?: string
  artStyle2D?: ArtStyle2D
  widthMm?: number
  heightMm?: number
  grid?: TacticalGridV2
}

const blankThemes = {
  outdoor: {
    name: '草地空白', floorName: '一层', widthMm: 24000, heightMm: 18000,
    packId: 'fantasy-medieval', material: 'ground-grass',
    environment: { timeOfDay: 'noon', weather: 'clear', artStyle2D: 'original', sunAzimuthDeg: 135, sunElevationDeg: 50 },
  },
  indoor: {
    name: '空白室内', floorName: '一层', widthMm: 18000, heightMm: 14000,
    packId: 'fantasy-medieval', material: 'wood-floor',
    environment: { timeOfDay: 'dusk', weather: 'clear', artStyle2D: 'original', sunAzimuthDeg: 235, sunElevationDeg: 34 },
  },
  cyberpunk: {
    name: '工业甲板', floorName: '主甲板', widthMm: 24000, heightMm: 18000,
    packId: 'cyberpunk-industrial', material: 'basalt-floor',
    environment: { timeOfDay: 'night', weather: 'rain', artStyle2D: 'original', sunAzimuthDeg: 250, sunElevationDeg: -18 },
  },
} satisfies Record<StarterTheme, {
  name: string; floorName: string; widthMm: number; heightMm: number; packId: string
  material: MaterialCategory; environment: EnvironmentV2
}>

function rectangle(x0: number, y0: number, x1: number, y1: number): PointMm[] {
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]
}

/** Each call returns a fresh blueprint with a stable template ID. */
export function createBlankWorld(options: BlankWorldOptions = {}): WorldDocumentV2 {
  const theme = options.theme ?? 'outdoor'
  const defaults = blankThemes[theme]
  const width = Math.round(options.widthMm ?? defaults.widthMm)
  const height = Math.round(options.heightMm ?? defaults.heightMm)
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError('Starter dimensions must be positive millimetres')
  }
  assertSafeJsonKeys(options.grid)
  const grid = options.grid === undefined ? undefined : tacticalGridSchema.parse(options.grid)
  const floorId = 'ground'
  return {
    format: 'sceneweave-world', schemaVersion: 2, id: `blank-${theme}`, name: options.name ?? defaults.name,
    ...(grid && { grid }),
    packId: options.packId ?? defaults.packId,
    environment: { ...defaults.environment, ...(options.artStyle2D ? { artStyle2D: options.artStyle2D } : {}) },
    floors: [{ id: floorId, name: defaults.floorName, index: 0, elevationMm: 0, boundsMm: { x: 0, y: 0, width, height } }],
    rooms: [], buildings: [], walls: [],
    terrainAreas: [{
      id: 'base-ground', floorId, kind: 'ground', polygonMm: rectangle(0, 0, width, height),
      elevationMm: 0, material: defaults.material, priority: 0, visibility: 'public',
    }],
    paths: [], props: [], lights: [], privacyMasks: [], notes: [], assets: {},
  }
}

/** Blank map projects start with the editing defaults for their chosen theme. */
export function createBlankMapProject(options: BlankWorldOptions = {}): WorldDocumentV2 {
  const doc = createBlankWorld(options)
  if ((options.theme ?? 'outdoor') === 'outdoor') {
    doc.floors[0].nature = createNaturalSurface()
    doc.environment.stageMode = 'landscape'
  }
  return doc
}

type HubProp = Pick<PropV2, 'id' | 'name' | 'category' | 'positionMm' | 'sizeMm'>
  & Partial<Pick<PropV2, 'roomId' | 'rotationDeg' | 'volumeKind' | 'tint' | 'glow' | 'visibility'>>

interface HubOpening {
  id: string
  positionMm: PointMm
  roomId: string
  widthMm: number
  kind?: OpeningV2['kind']
  secret?: boolean
}

export function createCyberpunkHubStarter(): WorldDocumentV2 {
  const blank = createBlankWorld({ name: '冷媒转运枢纽', theme: 'cyberpunk' })
  const floorId = blank.floors[0].id
  const dock = addRoomWithSharedWalls(blank, {
    floorId, name: 'Cargo Dock', purpose: 'loading', polygonMm: rectangle(2800, 6000, 9000, 12800),
    wallStyle: 'ruins-stone', floorMaterial: 'basalt-floor',
  })
  const control = addRoomWithSharedWalls(dock.doc, {
    floorId, name: 'Control Room', purpose: 'operations', polygonMm: rectangle(9000, 6000, 14500, 12800),
    floorMaterial: 'stone-floor',
  })
  const vault = addRoomWithSharedWalls(control.doc, {
    floorId, name: 'Server Vault', purpose: 'restricted servers', polygonMm: rectangle(10400, 2800, 13800, 6000),
    floorMaterial: 'basalt-floor', visibility: 'gm',
  })
  const openingPlacements: HubOpening[] = [
    { id: 'loading-door', roomId: dock.roomId, positionMm: { x: 2800, y: 9500 }, widthMm: 1800 },
    { id: 'dock-control-door', roomId: control.roomId, positionMm: { x: 9000, y: 10100 }, widthMm: 1150 },
    { id: 'bridge-access', roomId: control.roomId, positionMm: { x: 14500, y: 10000 }, widthMm: 1300 },
    { id: 'server-access', roomId: vault.roomId, positionMm: { x: 12100, y: 6000 }, widthMm: 950, secret: true },
    { id: 'control-viewport', roomId: control.roomId, positionMm: { x: 12000, y: 12800 }, widthMm: 1850, kind: 'window' },
  ]
  const walls = vault.doc.walls.map(wall => {
    const openings: OpeningV2[] = []
    for (const placement of openingPlacements) {
      if (!wall.roomIds.includes(placement.roomId)) continue
      const { distMm, offsetMm } = distancePointToSegmentMm(placement.positionMm, wall.startMm, wall.endMm)
      if (distMm > 1e-6 || offsetMm === 0) continue
      const fit = clampOpeningOnWall({ ...wall, openings }, offsetMm, placement.widthMm)
      if (!fit) throw new Error(`Invalid starter opening: ${placement.id}`)
      const kind = placement.kind ?? 'door'
      openings.push({
        ...fit, id: placement.id, wallId: wall.id, kind, sillMm: kind === 'window' ? 900 : 0,
        heightMm: kind === 'window' ? 1100 : 2200, state: kind === 'door' && !placement.secret ? 'open' : 'closed',
        locked: placement.secret ?? false,
        secret: placement.secret ?? false, revealed: false,
      })
    }
    return { ...wall, openings }
  })

  const prop = (input: HubProp): PropV2 => ({
    floorId, elevationMm: 0, rotationDeg: 0, layer: 'object', visibility: 'public', ...input,
  })
  const crates = [prop({
    id: 'cargo-crate-a', positionMm: { x: 4450, y: 7150 }, sizeMm: { width: 1400, depth: 1100, height: 950 },
    name: 'Cargo Crate', category: 'crate', tint: '#797b88', roomId: dock.roomId,
  }), prop({
    id: 'cargo-crate-b', positionMm: { x: 6400, y: 7250 }, sizeMm: { width: 1600, depth: 1100, height: 1150 },
    name: 'Cargo Crate', category: 'crate', tint: '#536577', roomId: dock.roomId, rotationDeg: 90,
  }), prop({
    id: 'east-pallet', positionMm: { x: 20800, y: 8400 }, sizeMm: { width: 1800, depth: 950, height: 850 },
    name: 'Transfer Pallet', category: 'crate', tint: '#8b775a',
  })]
  const consoles = [prop({
    id: 'flow-control', positionMm: { x: 10500, y: 7910 }, sizeMm: { width: 1400, depth: 740, height: 1180 },
    name: 'Flow Control Console', category: 'watch-table', volumeKind: 'box', tint: '#284b59', roomId: control.roomId,
    glow: { color: '#26e5ff', radiusMm: 1600, intensity: 1.6 },
  }), prop({
    id: 'sensor-console', positionMm: { x: 13200, y: 11300 }, sizeMm: { width: 1750, depth: 800, height: 1220 },
    name: 'Telemetry Console', category: 'counter-kitchen', volumeKind: 'box', tint: '#4a385c', roomId: control.roomId,
    rotationDeg: 180, glow: { color: '#ba5dff', radiusMm: 1800, intensity: 1.5 },
  })]
  const lamps = [prop({
    id: 'dock-lamp', positionMm: { x: 3450, y: 11800 }, sizeMm: { width: 380, depth: 380, height: 2100 },
    name: 'Dock Lamp', category: 'lantern', volumeKind: 'lamp', roomId: dock.roomId,
    glow: { color: '#ffab54', radiusMm: 4200, intensity: 8 },
  }), prop({
    id: 'bridge-lamp', positionMm: { x: 19350, y: 11300 }, sizeMm: { width: 320, depth: 320, height: 1700 },
    name: 'Bridge Lamp', category: 'lantern', volumeKind: 'lamp',
    glow: { color: '#58e7ff', radiusMm: 3900, intensity: 7 },
  })]
  const server = prop({
    id: 'vault-server', positionMm: { x: 12400, y: 3960 }, sizeMm: { width: 1600, depth: 840, height: 2100 },
    name: 'Encrypted Server Rack', category: 'stove-masonry', volumeKind: 'box', tint: '#333142',
    roomId: vault.roomId, visibility: 'gm', glow: { color: '#e13285', radiusMm: 2400, intensity: 4 },
  })

  return {
    ...vault.doc, id: 'cyberpunk-hub', walls,
    buildings: vault.doc.buildings.map(building => ({ ...building, name: '冷媒转运枢纽' })),
    terrainAreas: [...blank.terrainAreas, {
      id: 'coolant-canal', floorId, kind: 'water', polygonMm: rectangle(15800, 1300, 18700, 16700),
      fluid: { liquid: 'coolant', mode: 'canal', bank: 'metal', speedMmPerSec: 480, depthMm: 600,
        centerlineMm: [{ x: 17250, y: 1300 }, { x: 17250, y: 16700 }] },
      material: 'water-stream', elevationMm: -440, priority: 1, visibility: 'public',
    }],
    paths: [{
      id: 'steel-bridge', floorId, kind: 'bridge', material: 'bridge-timber', widthMm: 2200, elevationMm: 340,
      centerlineMm: [{ x: 14900, y: 10000 }, { x: 19600, y: 10000 }], visibility: 'public',
    }, {
      id: 'loading-lane', floorId, kind: 'road', material: 'path-cobble', widthMm: 2000, elevationMm: 0,
      centerlineMm: [{ x: 300, y: 9500 }, { x: 2750, y: 9500 }], visibility: 'public',
    }],
    props: [...crates, ...consoles, ...lamps, server],
    lights: [{
      id: 'coolant-light-north', floorId, positionMm: { x: 17250, y: 5400 }, color: '#0effd2',
      elevationMm: 250, radiusMm: 5200, intensity: 14, visibility: 'public',
    }, {
      id: 'coolant-light-south', floorId, positionMm: { x: 17250, y: 13700 }, color: '#29d7ff',
      elevationMm: 250, radiusMm: 5000, intensity: 12, visibility: 'public',
    }, {
      id: 'vault-light', floorId, positionMm: { x: 12000, y: 4100 }, color: '#ee3488',
      elevationMm: 1850, radiusMm: 3000, intensity: 5, visibility: 'gm', roomId: vault.roomId,
    }],
    privacyMasks: [{
      id: 'vault-mask', floorId, polygonMm: rectangle(9900, 2300, 14300, 6330), preservePublicRooms: true,
    }],
    notes: [{
      id: 'vault-clue', floorId, positionMm: { x: 11200, y: 4530 }, title: 'Offline Backup',
      text: 'The vault rack contains a local copy of the coolant routing logs.', kind: 'clue', visibility: 'gm',
    }],
  }
}
