import type { ExporterPlugin } from '../core/pack.js'
import type {
  Audience, BuildingV2, EmbeddedAssetV2, EnvironmentV2, FloorV2, LightV2, OpeningV2, PathV2, PointMm,
  PropGlowV2, PropV2, RoofSpecV2, RoomV2, TerrainAreaV2, WallV2, WorldViewV2,
} from '../core/world.js'

interface Point3D {
  x: number
  y: number
  z: number
}

type SceneGlow = Pick<PropGlowV2, 'color' | 'intensity' | 'flicker'> & { radius: number }

type SceneOpening = Pick<OpeningV2, 'id' | 'kind' | 'state' | 'locked'> & {
  position: Point3D
  centerOffset: number
  width: number
  sill: number
  height: number
}

export interface Scene3DBundleV1 {
  format: 'sceneweave-3d-bundle'
  version: 1
  units: 'm'
  name: string
  packId: string
  audience: Audience
  floor: Pick<FloorV2, 'id' | 'name' | 'index'> & { elevation: number }
  bounds: Point3D & { width: number; depth: number }
  environment: EnvironmentV2
  buildings: (Pick<BuildingV2, 'id' | 'name' | 'wallStyle' | 'roomIds'> & {
    roof: Pick<RoofSpecV2, 'style' | 'material' | 'pitchDeg' | 'hasChimney'> & {
      overhang: number; ridgeAxis: 'auto' | 'x' | 'z'; chimneyPosition?: Point3D
    }
  })[]
  rooms: (Pick<RoomV2, 'id' | 'buildingId' | 'name' | 'purpose' | 'floorMaterial' | 'floorTextureAssetId'> & {
    polygon: Point3D[]
  })[]
  walls: (Pick<WallV2, 'id' | 'buildingId' | 'style' | 'roomIds' | 'blocksSight' | 'blocksMovement'> & {
    start: Point3D; end: Point3D; thickness: number; height: number; openings: SceneOpening[]
  })[]
  terrainAreas: (Pick<TerrainAreaV2, 'id' | 'kind' | 'priority' | 'material' | 'textureAssetId'> & { polygon: Point3D[] })[]
  paths: (Pick<PathV2, 'id' | 'kind' | 'material'> & { centerline: Point3D[]; width: number })[]
  props: (Pick<PropV2, 'id' | 'name' | 'category' | 'roomId' | 'volumeKind' | 'textureAssetId' | 'sideTextureAssetId' | 'modelAssetId' | 'tint'> & {
    position: Point3D; yawRadians: number; size: Point3D; scale: number; glow?: SceneGlow
  })[]
  lights: (Pick<LightV2, 'id' | 'roomId'> & SceneGlow & { position: Point3D })[]
  privacyMasks: { id: string; outer: Point3D[]; holes: Point3D[][] }[]
  assets: Record<string, EmbeddedAssetV2>
}

function point3D({ x, y }: PointMm, elevationMm: number): Point3D {
  return { x: x / 1000, y: elevationMm / 1000, z: y / 1000 }
}

function sceneGlow({ color, intensity, radiusMm, flicker }: PropGlowV2): SceneGlow {
  return { color, intensity, radius: radiusMm / 1000, flicker }
}

function wallOpening(wall: WallV2, opening: OpeningV2, length: number): SceneOpening {
  const fraction = opening.centerOffsetMm / length
  return {
    id: opening.id, kind: opening.kind, state: opening.state, locked: opening.locked,
    position: point3D({
      x: wall.startMm.x + (wall.endMm.x - wall.startMm.x) * fraction,
      y: wall.startMm.y + (wall.endMm.y - wall.startMm.y) * fraction,
    }, wall.elevationMm + opening.sillMm),
    centerOffset: opening.centerOffsetMm / 1000, width: opening.widthMm / 1000,
    sill: opening.sillMm / 1000, height: opening.heightMm / 1000,
  }
}

export function buildScene3DBundle(view: WorldViewV2): Scene3DBundleV1 {
  const { id, name, index, elevationMm } = view.floor
  const { timeOfDay, weather, artStyle2D, sunAzimuthDeg, sunElevationDeg } = view.environment
  return {
    format: 'sceneweave-3d-bundle', version: 1, units: 'm', name: view.name, packId: view.packId, audience: view.audience,
    floor: { id, name, index, elevation: elevationMm / 1000 },
    bounds: { ...point3D(view.boundsMm, elevationMm), width: view.boundsMm.width / 1000, depth: view.boundsMm.height / 1000 },
    environment: { timeOfDay, weather, artStyle2D, sunAzimuthDeg, sunElevationDeg },
    buildings: view.buildings.map(building => {
      const { style, material, overhangMm, pitchDeg, ridgeAxis, hasChimney, chimneyPositionMm } = building.roof
      return {
        id: building.id, name: building.name, wallStyle: building.wallStyle, roomIds: [...building.roomIds],
        roof: {
          style, material, pitchDeg, hasChimney, overhang: overhangMm / 1000, ridgeAxis: ridgeAxis === 'y' ? 'z' : ridgeAxis,
          // The roof builder projects this plan anchor to its roof surface.
          chimneyPosition: chimneyPositionMm && point3D(chimneyPositionMm, elevationMm),
        },
      }
    }),
    rooms: view.rooms.map(room => ({
      id: room.id, buildingId: room.buildingId, name: room.name, purpose: room.purpose,
      floorMaterial: room.floorMaterial, floorTextureAssetId: room.floorTextureAssetId,
      polygon: room.polygonMm.map(point => point3D(point, room.elevationMm)),
    })),
    walls: view.walls.map(wall => {
      const length = Math.hypot(wall.endMm.x - wall.startMm.x, wall.endMm.y - wall.startMm.y)
      return {
        id: wall.id, buildingId: wall.buildingId, style: wall.style, roomIds: [...wall.roomIds],
        blocksSight: wall.blocksSight, blocksMovement: wall.blocksMovement,
        start: point3D(wall.startMm, wall.elevationMm), end: point3D(wall.endMm, wall.elevationMm),
        thickness: wall.thicknessMm / 1000, height: wall.heightMm / 1000,
        openings: wall.openings.map(opening => wallOpening(wall, opening, length)),
      }
    }),
    terrainAreas: view.terrainAreas.map(area => ({
      id: area.id, kind: area.kind, priority: area.priority, material: area.material, textureAssetId: area.textureAssetId,
      polygon: area.polygonMm.map(point => point3D(point, area.elevationMm)),
    })),
    paths: view.paths.map(path => ({
      id: path.id, kind: path.kind, material: path.material, width: path.widthMm / 1000,
      centerline: path.centerlineMm.map(point => point3D(point, path.elevationMm)),
    })),
    props: view.props.map(prop => ({
      id: prop.id, name: prop.name, category: prop.category, roomId: prop.roomId, volumeKind: prop.volumeKind,
      textureAssetId: prop.textureAssetId, sideTextureAssetId: prop.sideTextureAssetId, modelAssetId: prop.modelAssetId, tint: prop.tint,
      position: point3D(prop.positionMm, prop.elevationMm), yawRadians: prop.rotationDeg * (-Math.PI / 180),
      size: { x: prop.sizeMm.width / 1000, y: prop.sizeMm.height / 1000, z: prop.sizeMm.depth / 1000 },
      scale: prop.scale ?? 1, glow: prop.glow ? sceneGlow(prop.glow) : undefined,
    })),
    lights: view.lights.map(light => ({
      id: light.id, roomId: light.roomId, position: point3D(light.positionMm, light.elevationMm), ...sceneGlow(light),
    })),
    privacyMasks: view.privacyMasks.map(mask => ({
      id: mask.id, outer: mask.outerMm.map(point => point3D(point, elevationMm)),
      holes: mask.holesMm.map(hole => hole.map(point => point3D(point, elevationMm))),
    })),
    assets: Object.fromEntries(Object.entries(view.assets).map(([key, { id, mimeType, dataUrl, pixelWidth, pixelHeight }]) => [key, {
      id, mimeType, dataUrl: dataUrl?.startsWith('data:') ? dataUrl : undefined, pixelWidth, pixelHeight,
    }])),
  }
}

export function createScene3DJsonExporter(): ExporterPlugin {
  const extension = '.scene3d.json'
  return {
    id: 'scene3d-json', name: 'Sceneweave 3D Bundle', extension,
    exportView(view) {
      return { filename: `${view.name}${extension}`, mimeType: 'application/json', data: JSON.stringify(buildScene3DBundle(view)) }
    },
  }
}
