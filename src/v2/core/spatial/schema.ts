import { z } from 'zod'
import type { ZodType } from 'zod'
import type { SurfaceAssetRefV2 } from '../world.js'
import { MAX_ESCARPMENTS, MAX_ESCARPMENT_GUIDE_POINTS, MAX_ESCARPMENT_STATIONS, validEscarpmentGuide } from './escarpment.js'
import { isSimpleRingMm } from '../drawing.js'
import {
  MAX_CAMERA_VIEWPOINTS, MAX_ENCLOSURES, MAX_SEALED_ENCLOSURES, MAX_TERRAIN_EXCAVATIONS,
} from './types.js'

const id = z.string().min(1)
const mm = z.int()
export const spatialElevation = mm.min(-1_000_000).max(1_000_000)
const point = z.strictObject({ x: mm.min(-1e8).max(1e8), y: mm.min(-1e8).max(1e8) })
const point3 = point.extend({ elevationMm: spatialElevation })
const degree = z.number().min(0).lt(360)
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/u)
const fraction = z.number().min(0).max(1)
const seed = z.uint32().optional()
const visibility = z.enum(['public', 'gm'])
const entity = { id, floorId: id, spaceId: id.optional(), layerId: id.optional(), visibility }
const composition = z.enum(['single', 'xray', 'world'])
const depthMm = mm.min(250).max(30_000).optional()
const dimensions = mm.min(500).max(120_000)
const heightMm = mm.min(500).max(60_000)
const ceiling = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['natural', 'flat']) }),
  z.strictObject({ kind: z.literal('arch'), axisDeg: degree, riseMm: mm.min(100).max(20_000) }),
])

export const floatingShellSchema = z.enum(['legacy', 'contour'])

export const groundSupportSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('grounded') }),
  z.strictObject({ mode: z.enum(['auto', 'floating']), depthMm, profile: z.enum(['terraced', 'rugged', 'weathered']).optional(), shell: floatingShellSchema.optional(),
    rootDensity: fraction.optional(), seed }),
  z.strictObject({ mode: z.literal('flat'), depthMm }),
])

export function escarpmentsSchema(surface: ZodType<SurfaceAssetRefV2>) {
  const displacement = mm.min(-120_000).max(120_000)
  const station = z.strictObject({
    distanceMm: mm.nonnegative(), bottomElevationMm: spatialElevation, topElevationMm: spatialElevation,
    offsetMm: displacement.optional(), overhangMm: displacement.optional(), recessMm: displacement.nonnegative().optional(),
  })
  return z.array(z.strictObject({
    ...entity, guideMm: z.array(point).min(2).max(MAX_ESCARPMENT_GUIDE_POINTS), closed: z.boolean().optional(),
    highSide: z.enum(['left', 'right']), stations: z.array(station).min(1).max(MAX_ESCARPMENT_STATIONS),
    seed, surfaceAssetRef: surface.optional(),
  }).refine(validEscarpmentGuide, '请检查崖线自交、控制站顺序与崖高。')).max(MAX_ESCARPMENTS).optional()
}

export const excavationSchema = z.strictObject({
  ...entity, terrainFloorId: id, bottomElevationMm: spatialElevation, clearHeightMm: mm.min(250).max(50_000),
  polygonMm: z.array(point).min(3).max(128).refine(ring => ring.length <= 128
    && ring.every(p => Number.isSafeInteger(p.x) && Number.isSafeInteger(p.y)) && isSimpleRingMm(ring, 1), '洞腔轮廓必须是无自交的简单多边形'),
  ceiling: ceiling.optional(), entranceFrame: z.enum(['none', 'rock', 'masonry', 'timber']).optional(),
  cutColor: color.optional(), seed,
})

export const enclosureSchema = z.strictObject({
  ...entity, centerMm: point, baseElevationMm: spatialElevation, rotationDeg: degree, sealMedium: z.boolean(),
  shape: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('dome'), radiusMm: dimensions.max(60_000), heightMm }),
    z.strictObject({ kind: z.literal('vault'), widthMm: dimensions, lengthMm: dimensions, heightMm }),
    z.strictObject({ kind: z.literal('glass-pavilion'), widthMm: dimensions, depthMm: dimensions, heightMm }),
  ]),
  frame: z.enum(['minimal', 'radial', 'geodesic', 'ribbed']), frameColor: color.optional(),
  glassColor: color.optional(), glassOpacity: z.number().min(0.02).max(0.65).optional(),
  ribSpacingMm: mm.min(500).max(12_000).optional(),
}).refine(e => e.frame !== 'geodesic' || e.shape.kind === 'dome', '测地骨架仅适用于圆顶')

export const viewpointSchema = z.strictObject({
  id, name: z.string().trim().min(1).max(80), floorId: id, spaceId: id.optional(),
  positionMm: point3, targetMm: point3, verticalFovDeg: z.number().min(20).max(100),
  composition, roofMode: z.enum(['exterior', 'cutaway', 'floor']), visibility,
  arrivalFeetMm: point3.optional(),
}).refine(({ positionMm: a, targetMm: b }) => Math.hypot(a.x - b.x, a.y - b.y, a.elevationMm - b.elevationMm) >= 100,
  '机位与目标须相距至少 0.1 米')

export const spatialWorldFields = {
  excavations: z.array(excavationSchema).max(MAX_TERRAIN_EXCAVATIONS).optional(),
  enclosures: z.array(enclosureSchema).max(MAX_ENCLOSURES).refine(
    items => items.filter(item => item.sealMedium).length <= MAX_SEALED_ENCLOSURES,
    '密封围护已达到渲染预算，请取消密封后添加普通玻璃').optional(),
  cameraViewpoints: z.array(viewpointSchema).max(MAX_CAMERA_VIEWPOINTS).optional(),
  opening3D: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('composition'), floorId: id, composition }),
    z.strictObject({ kind: z.literal('viewpoint'), viewpointId: id }),
  ]).optional(),
}

export const spatialEnvironmentFields = {
  globalWaterLevelMm: spatialElevation.optional(),
  underwater: z.strictObject({
    shallowColor: color.optional(), deepColor: color.optional(), visibilityMm: mm.min(2_000).max(300_000).optional(),
    depthFadeMm: mm.min(1_000).max(200_000).optional(), caustics: fraction.optional(),
    sunShafts: fraction.optional(), bubbles: fraction.optional(), waveStrength: fraction.optional(),
  }).optional(),
  sky: z.strictObject({
    cloudShape: z.enum(['soft', 'layered', 'wispy']).optional(),
    lowClouds: z.array(z.strictObject({
      baseElevationMm: spatialElevation, thicknessMm: mm.min(500).max(40_000), coverage: fraction.optional(),
      opacity: fraction.optional(), scaleMm: mm.min(2_000).max(200_000).optional(), seed,
    })).max(2).optional(),
    horizonMist: z.strictObject({
      nearMm: mm.nonnegative(), farMm: mm.positive().max(2_000_000), opacity: fraction.optional(), color: color.optional(),
    }).refine(mist => mist.farMm > mist.nearMm, '远雾终点须大于起点').optional(),
    sunVisible: z.boolean().optional(),
    moon: z.strictObject({
      visible: z.boolean(), angularDiameterDeg: z.number().min(0.1).max(80).optional(),
      azimuthDeg: degree.optional(), elevationDeg: z.number().min(-90).max(90).optional(), color: color.optional(),
    }).optional(),
    stars: fraction.optional(), aurora: fraction.optional(),
  }).optional(),
  landscape: z.strictObject({
    baseFloorId: id, extentMm: mm.min(50_000).max(2_000_000).optional(),
    horizon: z.enum(['auto', 'meadow', 'ocean', 'mountains']).optional(),
    reliefStrength: z.number().min(0).max(2).optional(), reliefDecayMm: mm.min(32_000).max(1_000_000).optional(), seed,
  }).optional(),
}
