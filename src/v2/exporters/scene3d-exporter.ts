import { getTacticalGrid, getTokenFootprintMm, pointInResolvedMask, propFixtureGlow, propGlowPoint, propModuleKind, resolveFluidSettings, resolveWeathering } from '@sceneweave/core'
import { getFluidSurfaceElevationMm, mapClock, mapLight } from '@sceneweave/terrain'
import type {
  Audience, BuildingV2, EmbeddedAssetV2, EnvironmentV2, ExporterPlugin, FloorV2, LightV2, OpeningV2, PathV2,
  PointMm, PropGlowV2, PropV2, RoofSpecV2, RoomV2, TacticalGridV2, TerrainAreaV2, WallV2, WeatheringLevel, WorldViewV2,
} from '@sceneweave/core'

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
  grid?: { kind: TacticalGridV2['kind']; size: number; origin: Point3D }
  environment: EnvironmentV2 & { effectiveWeathering: WeatheringLevel }
  buildings: (Pick<BuildingV2, 'id' | 'name' | 'wallStyle' | 'roomIds' | 'facade' | 'packId'> & {
    roof: Pick<RoofSpecV2, 'style' | 'material' | 'pitchDeg' | 'hasChimney'> & {
      overhang: number; ridgeAxis: 'auto' | 'x' | 'z'; chimneyPosition?: Point3D
    }
  })[]
  rooms: (Pick<RoomV2, 'id' | 'buildingId' | 'name' | 'purpose' | 'floorMaterial' | 'floorTextureAssetId' | 'packId'> & {
    polygon: Point3D[]
    frontage?: Omit<NonNullable<RoomV2['frontage']>, 'roof'> & { roof: Scene3DBundleV1['buildings'][number]['roof'] }
  })[]
  walls: (Pick<WallV2, 'id' | 'buildingId' | 'style' | 'roomIds' | 'blocksSight' | 'blocksMovement' | 'packId'> & {
    start: Point3D; end: Point3D; thickness: number; height: number; openings: SceneOpening[]
  })[]
  terrainAreas: (Pick<TerrainAreaV2, 'id' | 'kind' | 'priority' | 'material' | 'textureAssetId' | 'fluidContact' | 'townSurface' | 'packId'> & {
    polygon: Point3D[]
    fluid?: ReturnType<typeof sceneFluid>
  })[]
  paths: (Pick<PathV2, 'id' | 'kind' | 'material' | 'townSurface' | 'packId' | 'railing' | 'bridgeProfile'> & { centerline: Point3D[]; width: number })[]
  props: (Pick<PropV2, 'id' | 'name' | 'category' | 'roomId' | 'volumeKind' | 'textureAssetId' | 'sideTextureAssetId' | 'modelAssetId' | 'tint' | 'modelSeed' | 'packId'> & {
    position: Point3D; yawRadians: number; size: Point3D; scale: number; glow?: SceneGlow & { position?: Point3D }
    moduleKind?: PropV2['moduleKind']; mountedAs?: PropV2['pinnedMount']; growth?: PropV2['pinnedGrowth']; mirrored?: boolean
    footprint?: { width: number; depth: number; columns?: number; rows?: number }
  })[]
  lights: (Pick<LightV2, 'id' | 'roomId'> & SceneGlow & { position: Point3D })[]
  privacyMasks: { id: string; outer: Point3D[]; holes: Point3D[][] }[]
  privacyVolumes?: { id: string; outer: Point3D[]; holes: Point3D[][]; bottom: number; top: number }[]
  assets: Record<string, EmbeddedAssetV2>
}

function point3D({ x, y }: PointMm, elevationMm: number): Point3D {
  return { x: x / 1000, y: elevationMm / 1000, z: y / 1000 }
}

/** Export the visual properties in metres. Guide points, brushes and random seeds stay in the editable project. */
function sceneFluid(view: WorldViewV2, area: TerrainAreaV2) {
  const settings = resolveFluidSettings(area)
  const { liquid, mode, bank, opacity, bedMaterial, erosion, wetness, ripple, glint, foam, decorationDensity } = settings
  const level = getFluidSurfaceElevationMm(view, area)
  return {
    liquid, mode, bank, opacity, bedMaterial, erosion, wetness, ripple, glint, foam, decorationDensity,
    surfaceElevation: level / 1000, depth: settings.depthMm / 1000,
    speed: mode === 'still' || !settings.centerlineMm?.length ? 0 : settings.speedMmPerSec / 1000,
    ...(settings.bankWidthMm !== undefined && { bankWidth: settings.bankWidthMm / 1000 }),
  }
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
  const grid = getTacticalGrid(view)
  const modelMedia = new Set([
    ...view.rooms.map(room => room.floorTextureAssetId), ...view.terrainAreas.map(area => area.textureAssetId),
    ...view.props.flatMap(prop => [prop.modelAssetId, prop.textureAssetId, prop.sideTextureAssetId]),
  ])
  function tokenFootprint(token: NonNullable<PropV2['token']>) {
    const { width, depth } = getTokenFootprintMm(token, grid)
    const footprint = token.footprint
    return { width: width / 1000, depth: depth / 1000,
      ...(footprint.mode === 'cells' && { columns: footprint.columns, rows: footprint.rows }) }
  }
  const { weather, weathering, artStyle2D } = view.environment
  const { light, period: timeOfDay } = mapClock(view.environment)
  const { azimuthDeg: sunAzimuthDeg, elevationDeg } = mapLight(view.environment, light)
  const sunElevationDeg = light.minute < 0 && !light.elevation ? view.environment.sunElevationDeg
    : elevationDeg
  function sceneGlow({ color, intensity, radiusMm, flicker }: PropGlowV2): SceneGlow {
    return { color, intensity: intensity * (light.lamps / 100), radius: radiusMm / 1000, flicker }
  }
  function fixtureGlow(prop: WorldViewV2['props'][number]) {
    const glow = propFixtureGlow(prop)
    if (!glow) return
    const point = propGlowPoint(prop)
    if (view.audience === 'player' && view.privacyMasks.some(mask => pointInResolvedMask(mask, point))) return
    if (propModuleKind(prop) !== 'lamp' || !(prop.mount || prop.pinnedMount || prop.moduleKind)) return sceneGlow(glow)
    const height = prop.mount || prop.pinnedMount ? .6 : .86
    const elevation = prop.mount?.lightPositionMm?.elevationMm ?? prop.elevationMm + Math.round(prop.sizeMm.height * (prop.scale ?? 1) * height)
    return { ...sceneGlow(glow), position: point3D(point, elevation) }
  }
  function sceneRoof(roof: RoofSpecV2): Scene3DBundleV1['buildings'][number]['roof'] {
    const { style, material, overhangMm, pitchDeg, ridgeAxis, hasChimney, chimneyPositionMm } = roof
    return {
      style, material, pitchDeg, hasChimney, overhang: overhangMm / 1000, ridgeAxis: ridgeAxis === 'y' ? 'z' : ridgeAxis,
      chimneyPosition: chimneyPositionMm && point3D(chimneyPositionMm, elevationMm),
    }
  }
  return {
    format: 'sceneweave-3d-bundle', version: 1, units: 'm', name: view.name, packId: view.packId, audience: view.audience,
    floor: { id, name, index, elevation: elevationMm / 1000 },
    bounds: { ...point3D(view.boundsMm, elevationMm), width: view.boundsMm.width / 1000, depth: view.boundsMm.height / 1000 },
    grid: { kind: grid.kind, size: grid.sizeMm / 1000, origin: point3D(grid.originMm, elevationMm) },
    environment: { timeOfDay, weather, artStyle2D, sunAzimuthDeg, sunElevationDeg,
      ...(weathering !== undefined && { weathering }), effectiveWeathering: resolveWeathering(view.environment, view.packId) },
    buildings: view.buildings.map(building => {
      return {
        id: building.id, name: building.name, wallStyle: building.wallStyle, roomIds: [...building.roomIds],
        ...(building.packId !== undefined && { packId: building.packId }),
        ...(building.facade && { facade: { seed: building.facade.seed, weathering: building.facade.weathering } }),
        roof: sceneRoof(building.roof),
      }
    }),
    rooms: view.rooms.map(room => ({
      id: room.id, buildingId: room.buildingId, name: room.name, purpose: room.purpose,
      ...(room.packId !== undefined && { packId: room.packId }),
      floorMaterial: room.floorMaterial, floorTextureAssetId: room.floorTextureAssetId,
      ...(room.frontage && { frontage: { ...room.frontage, roof: sceneRoof(room.frontage.roof) } }),
      polygon: room.polygonMm.map(point => point3D(point, room.elevationMm)),
    })),
    walls: view.walls.map(wall => {
      const length = Math.hypot(wall.endMm.x - wall.startMm.x, wall.endMm.y - wall.startMm.y)
      return {
        id: wall.id, buildingId: wall.buildingId, style: wall.style, roomIds: [...wall.roomIds],
        ...(wall.packId !== undefined && { packId: wall.packId }),
        blocksSight: wall.blocksSight, blocksMovement: wall.blocksMovement,
        start: point3D(wall.startMm, wall.elevationMm), end: point3D(wall.endMm, wall.elevationMm),
        thickness: wall.thicknessMm / 1000, height: wall.heightMm / 1000,
        openings: wall.openings.map(opening => wallOpening(wall, opening, length)),
      }
    }),
    terrainAreas: view.terrainAreas.map(area => ({
      id: area.id, kind: area.kind, priority: area.priority, material: area.material, textureAssetId: area.textureAssetId,
      ...(area.packId !== undefined && { packId: area.packId }),
      ...(area.townSurface && { townSurface: true }),
      polygon: area.polygonMm.map(point => point3D(point, area.elevationMm)),
      ...(area.kind === 'water' ? { fluid: sceneFluid(view, area) } : area.fluidContact && { fluidContact: area.fluidContact }),
    })),
    paths: view.paths.map(path => ({
      id: path.id, kind: path.kind, material: path.material, width: path.widthMm / 1000,
      ...(path.packId !== undefined && { packId: path.packId }),
      ...(path.railing !== undefined && { railing: path.railing }),
      ...(path.kind === 'bridge' && (path.bridgeProfile || view.derivedRelations?.byEntityId[path.id]?.kind === 'path-water-jetty') &&
        { bridgeProfile: path.bridgeProfile ?? 'jetty' as const }),
      ...(path.townSurface && { townSurface: true }),
      centerline: path.centerlineMm.map(point => point3D(point, path.elevationMm)),
    })),
    props: view.props.map(prop => ({
      id: prop.id, name: prop.name, category: prop.category, roomId: prop.roomId, volumeKind: prop.volumeKind,
      ...(prop.packId !== undefined && { packId: prop.packId }),
      textureAssetId: prop.textureAssetId, sideTextureAssetId: prop.sideTextureAssetId, modelAssetId: prop.modelAssetId, tint: prop.tint,
      ...(prop.modelSeed !== undefined && { modelSeed: prop.modelSeed }),
      position: point3D(prop.positionMm, prop.elevationMm), yawRadians: prop.rotationDeg * (-Math.PI / 180),
      size: { x: prop.sizeMm.width / 1000, y: prop.sizeMm.height / 1000, z: prop.sizeMm.depth / 1000 },
      scale: prop.scale ?? 1, glow: fixtureGlow(prop),
      ...(prop.mirrored && { mirrored: true }),
      ...((prop.moduleKind || prop.joint || prop.mount || prop.pinnedMount) && { moduleKind: propModuleKind(prop) }),
      ...((prop.mount || prop.pinnedMount) && { mountedAs: prop.mount?.kind ?? prop.pinnedMount }),
      ...(prop.growth && { growth: prop.growth }),
      ...(prop.token && { footprint: tokenFootprint(prop.token) }),
    })),
    lights: view.lights.map(light => ({
      id: light.id, roomId: light.roomId, position: point3D(light.positionMm, light.elevationMm), ...sceneGlow(light),
    })),
    privacyMasks: view.privacyMasks.map(mask => ({
      id: mask.id, outer: mask.outerMm.map(point => point3D(point, elevationMm)),
      holes: mask.holesMm.map(hole => hole.map(point => point3D(point, elevationMm))),
    })),
    ...(view.privacyVolumes?.length && (view.relations?.spatialVersion
      || view.privacyVolumes.some(mask => mask.bottomElevationMm !== elevationMm || mask.topElevationMm !== elevationMm + 2650))
      ? { privacyVolumes: view.privacyVolumes.map(mask => ({
        id: mask.id, outer: mask.outerMm.map(point => point3D(point, mask.bottomElevationMm)),
        holes: mask.holesMm.map(hole => hole.map(point => point3D(point, mask.bottomElevationMm))),
        bottom: mask.bottomElevationMm / 1000, top: mask.topElevationMm / 1000,
      })) } : {}),
    assets: Object.fromEntries(Object.entries(view.assets).filter(([id]) => modelMedia.has(id))
      .map(([key, { id, mimeType, dataUrl, pixelWidth, pixelHeight }]) => [key, {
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
