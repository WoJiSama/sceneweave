import { createPublicSegmentClipper, effectiveOpeningBlocksSight, getTacticalGrid, pointInResolvedMask, propFixtureGlow, propGlowPoint, transformPropSightlinesToWorldMm } from '@sceneweave/core'
import { excavationWallSegments, mapClock } from '@sceneweave/terrain'
import type { BoundsMm, ExporterPlugin, PointMm, PropGlowV2, TimeOfDay, WorldViewV2 } from '@sceneweave/core'

interface GridPoint {
  x: number
  y: number
}

interface UvttPortal {
  position: GridPoint
  bounds: [GridPoint, GridPoint]
  rotation: number
  closed: boolean
  freestanding: false
}

interface UvttLight {
  position: GridPoint
  range: number
  intensity: number
  color: string
  shadows: true
}

export interface UvttDocumentV03 {
  format: 0.3
  resolution: { map_origin: GridPoint; map_size: GridPoint; pixels_per_grid: number }
  line_of_sight: [GridPoint, GridPoint][]
  objects_line_of_sight: [GridPoint, GridPoint][]
  portals: UvttPortal[]
  environment: { baked_lighting: true; ambient_light: string }
  lights: UvttLight[]
  image: string
}

type UvttColorFormat = 'argb' | 'rgba'

export interface UvttOptions {
  pixelsPerGrid?: number
  gridSizeMm?: number
  /** Output extent, including any whole-cell padding. */
  boundsMm?: BoundsMm
  imagePngBase64?: string
  /** Channel order for eight-digit colors. Defaults to ARGB. */
  colorFormat?: UvttColorFormat
}

const ambientColors: Record<TimeOfDay, string> = {
  dawn: '#d8a489', noon: '#ffffff', dusk: '#a089b4', night: '#46547e',
}

function formatColor(color: string, format: UvttColorFormat): string {
  const hex = color.trim().replace(/^#/, '').toLowerCase()
  if (!/^(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/.test(hex)) return 'ffffffff'
  const expanded = hex.length <= 4 ? [...hex].map(digit => digit + digit).join('') : hex
  const rgba = expanded.padEnd(8, 'f')
  return format === 'argb' ? rgba.slice(6) + rgba.slice(0, 6) : rgba
}

export function buildUvttDocument(view: WorldViewV2, options: UvttOptions = {}): UvttDocumentV03 {
  const { pixelsPerGrid = 140, gridSizeMm = getTacticalGrid(view).sizeMm, colorFormat = 'argb' } = options
  if (!Number.isSafeInteger(pixelsPerGrid) || pixelsPerGrid <= 0) throw new RangeError('Pixels per grid must be a positive integer')
  if (!Number.isSafeInteger(gridSizeMm) || gridSizeMm <= 0) throw new RangeError('Grid size must be a positive integer in millimetres')
  const bounds = options.boundsMm ?? view.boundsMm
  const { width, height } = bounds
  // In UVTT the image starts at map_origin. Vertices, portals and lights are in that same grid frame.
  // Legacy direct callers without an explicit grid used the top-left of the floor as zero.
  const origin = view.grid?.originMm ?? view.boundsMm
  const toGrid = (point: PointMm): GridPoint => ({ x: (point.x - origin.x) / gridSizeMm, y: (point.y - origin.y) / gridSizeMm })
  const lineOfSight: UvttDocumentV03['line_of_sight'] = []
  const portals: UvttPortal[] = []
  // Legacy exports have established portal and room-boundary conventions. Spatial
  // maps additionally close the mask perimeter and clip all geometry behind it.
  const masks = view.audience === 'player' && (view.relations?.spatialVersion || view.excavations?.length || view.escarpments?.length
    || view.privacyVolumes?.some(mask => mask.bottomElevationMm !== view.floor.elevationMm
      || mask.topElevationMm !== view.floor.elevationMm + 2650)) ? view.privacyMasks : []
  const clip = createPublicSegmentClipper(masks)
  const addSegment = (target: [GridPoint, GridPoint][], a: PointMm, b: PointMm) => {
    for (const [start, end] of clip(a, b)) target.push([toGrid(start), toGrid(end)])
  }
  for (const wall of view.walls) {
    const { startMm, endMm } = wall
    const dx = endMm.x - startMm.x
    const dy = endMm.y - startMm.y
    const length = Math.hypot(dx, dy)
    const rotation = Math.atan2(dy, dx)
    const start = toGrid(startMm)
    const atOffset = (offset: number): GridPoint => {
      if (offset === length) return toGrid(endMm)
      const fraction = offset / length / gridSizeMm
      return { x: start.x + dx * fraction, y: start.y + dy * fraction }
    }
    const worldAt = (offset: number) => ({ x: startMm.x + dx * offset / length, y: startMm.y + dy * offset / length })
    const wallSegment = (from: number, to: number) => {
      if (masks.length) addSegment(lineOfSight, worldAt(from), worldAt(to))
      else lineOfSight.push([atOffset(from), atOffset(to)])
    }
    const openings = wall.openings.map(opening => ({
      opening,
      from: Math.max(0, opening.centerOffsetMm - opening.widthMm / 2),
      to: Math.min(length, opening.centerOffsetMm + opening.widthMm / 2),
    })).filter(({ from, to }) => {
      if (!masks.length) return true
      const fragments = clip(worldAt(from), worldAt(to))
      return fragments.reduce((sum, [a, b]) => sum + Math.hypot(a.x - b.x, a.y - b.y), 0) >= to - from - 1e-6
    })
    for (const { opening, from, to } of openings) {
      portals.push({
        position: atOffset(opening.centerOffsetMm), bounds: [atOffset(from), atOffset(to)], rotation,
        closed: effectiveOpeningBlocksSight(opening), freestanding: false,
      })
    }
    if (!wall.blocksSight) continue
    openings.sort((a, b) => a.from - b.from)
    let nextStart = 0
    for (const { opening, from, to } of openings) {
      if (opening.secret && !opening.revealed) continue
      if (nextStart < from) wallSegment(nextStart, from)
      nextStart = Math.max(nextStart, to)
    }
    if (nextStart < length) wallSegment(nextStart, length)
  }
  for (const [a, b] of excavationWallSegments(view)) addSegment(lineOfSight, a, b)
  for (const mask of masks) {
    for (const ring of [mask.outerMm, ...mask.holesMm]) {
      for (let i = 0; i < ring.length; i++) lineOfSight.push([toGrid(ring[i]), toGrid(ring[(i + 1) % ring.length])])
    }
  }

  const objectSightlines: [GridPoint, GridPoint][] = []
  for (const prop of view.props) {
    for (const [a, b] of transformPropSightlinesToWorldMm(prop)) addSegment(objectSightlines, a, b)
  }

  const { from, to, t, light } = mapClock(view.environment)
  const ambient = [1, 3, 5].map(i => {
    const channel = (period: TimeOfDay) => parseInt(ambientColors[period].slice(i, i + 2), 16)
    return Math.round(channel(from) * (1 - t) + channel(to) * t).toString(16).padStart(2, '0')
  }).join('')
  const lightAt = (positionMm: PointMm, glow: PropGlowV2): UvttLight => ({
    position: toGrid(positionMm), range: glow.radiusMm / gridSizeMm, intensity: glow.intensity * (light.lamps / 100),
    color: formatColor(glow.color, colorFormat), shadows: true,
  })
  return {
    format: 0.3,
    resolution: { map_origin: toGrid(bounds), map_size: { x: width / gridSizeMm, y: height / gridSizeMm }, pixels_per_grid: pixelsPerGrid },
    line_of_sight: lineOfSight,
    objects_line_of_sight: objectSightlines,
    portals,
    environment: { baked_lighting: true, ambient_light: formatColor(ambient, colorFormat) },
    lights: [
      ...view.lights.filter(light => !masks.some(mask => pointInResolvedMask(mask, light.positionMm)))
        .map(light => lightAt(light.positionMm, light)),
      ...view.props.flatMap(prop => {
        const glow = propFixtureGlow(prop)
        if (!glow) return []
        const position = propGlowPoint(prop)
        if (view.audience === 'player' && view.privacyMasks.some(mask => pointInResolvedMask(mask, position))) return []
        return [lightAt(position, glow)]
      }),
    ],
    image: options.imagePngBase64 ?? '',
  }
}

export function createUvttExporter(getImagePngBase64?: (view: WorldViewV2) => Promise<string> | string): ExporterPlugin {
  const extension = '.dd2vtt'
  return {
    id: 'uvtt', name: 'Universal VTT', extension,
    async exportView(view) {
      const imagePngBase64 = await getImagePngBase64?.(view)
      return {
        filename: `${view.name}${extension}`, mimeType: 'application/json',
        data: JSON.stringify(buildUvttDocument(view, { imagePngBase64 })),
      }
    },
  }
}
