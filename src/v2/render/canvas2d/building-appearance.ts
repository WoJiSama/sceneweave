import { buildingRoofPieceFootprint, isRoofAttachment, layoutBuildingDetails, pointInResolvedMask, TERRACE_GARDEN_MM, themePlanAppearance } from '@sceneweave/core'
import type { BuildingDetailLayout, BuildingDetailPlacement, BuildingFaceLayout, BuildingV2, PointMm, RoomV2, WorldViewV2 } from '@sceneweave/core'

type Context = CanvasRenderingContext2D
interface BuildingPalette2D {
  ink: string
  softInk: string
  paper: string
  wood: string
  lightWood: string
  stone: string
  metal: string
  cloth: string
  leaf: string
  glass: string
  fire: string
}

const layouts = new WeakMap<WorldViewV2, { owners: Map<string, BuildingV2>; rooms: Map<string, BuildingDetailLayout> }>()

export function getBuildingDetails2D(view: WorldViewV2, room: RoomV2, exterior = false): BuildingDetailLayout | undefined {
  let cached = layouts.get(view)
  if (!cached) {
    cached = { owners: new Map(view.buildings.flatMap(building => building.roomIds.map(id => [id, building] as const))), rooms: new Map() }
    layouts.set(view, cached)
  }
  const building = cached.owners.get(room.id)
  if (!building || (!exterior && !building.profile && !room.tower && room.purpose !== 'district-exterior')) return
  const existing = cached.rooms.get(room.id)
  if (existing) return existing
  const layout = layoutBuildingDetails(view, room, building)
  cached.rooms.set(room.id, layout)
  return layout
}

export function previewBuildingPlan2D(view: WorldViewV2, room: RoomV2, polygonMm: PointMm[], delta?: PointMm): WorldViewV2 {
  const building = view.buildings.find(item => item.roomIds.includes(room.id))
  const nextRoom = { ...room, polygonMm }
  if (!delta) {
    if (room.tower) {
      nextRoom.tower = undefined
      nextRoom.footprintKind = 'polygon'
    }
    return { ...view, rooms: view.rooms.map(item => item.id === room.id ? nextRoom : item) }
  }
  const move = (p: PointMm) => ({ x: p.x + delta.x, y: p.y + delta.y })
  const moveRoof = (roof: BuildingV2['roof']) => roof.chimneyPositionMm
    ? { ...roof, chimneyPositionMm: move(roof.chimneyPositionMm) } : roof
  if (room.tower) nextRoom.tower = { ...room.tower, centerMm: move(room.tower.centerMm) }
  if (room.frontage) nextRoom.frontage = { ...room.frontage, roof: moveRoof(room.frontage.roof) }
  let buildings = view.buildings
  if (building) {
    const profile = building.profile
    const own = profile?.roomOverrides?.[room.id]
    const update = (items: NonNullable<BuildingV2['profile']>['attachmentOverrides']) => items?.map(item =>
      item.positionMm ? { ...item, positionMm: move(item.positionMm) } : item)
    const changed = { ...building, roof: building.roomIds.length === 1 ? moveRoof(building.roof) : building.roof,
      ...(profile && { profile: { ...profile,
        ...(building.roomIds[0] === room.id && profile.attachmentOverrides && { attachmentOverrides: update(profile.attachmentOverrides) }),
        ...(own?.attachmentOverrides && { roomOverrides: { ...profile.roomOverrides,
          [room.id]: { ...own, attachmentOverrides: update(own.attachmentOverrides) },
        } }),
      } }),
    }
    buildings = view.buildings.map(item => item.id === building.id ? changed : item)
  }
  return { ...view, buildings, rooms: view.rooms.map(item => item.id === room.id ? nextRoom : item),
    walls: view.walls.map(wall => wall.roomIds.length === 1 && wall.roomIds[0] === room.id
      ? { ...wall, startMm: move(wall.startMm), endMm: move(wall.endMm) } : wall),
  }
}

function trace(ctx: Context, points: readonly PointMm[], closed = false) {
  if (!points.length) return
  ctx.moveTo(points[0].x, points[0].y)
  for (const point of points.slice(1)) ctx.lineTo(point.x, point.y)
  if (closed) ctx.closePath()
}

function path(ctx: Context, points: readonly PointMm[], fill?: string) {
  ctx.beginPath()
  trace(ctx, points, fill !== undefined)
  if (fill) {
    ctx.fillStyle = fill
    ctx.fill()
  }
  ctx.stroke()
}

function fillDot(ctx: Context, x: number, y: number, radius: number, color: string) {
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, 2 * Math.PI)
  ctx.fillStyle = color
  ctx.fill()
}

function facePoint(face: BuildingFaceLayout, alongMm: number, outsetMm = 0): PointMm {
  const t = alongMm / Math.max(1, face.lengthMm)
  return { x: face.startMm.x + (face.endMm.x - face.startMm.x) * t + face.normal.x * outsetMm,
    y: face.startMm.y + (face.endMm.y - face.startMm.y) * t + face.normal.y * outsetMm }
}

function drawingColor(value: string | undefined, fallback: string, monochrome: boolean) {
  return !monochrome && value && /^(?:#[0-9a-f]{3,8}|[a-z]{3,20})$/i.test(value) ? value : fallback
}

/** Plan marks sit outside exposed wall runs and leave authored openings clear. */
export function drawBuildingFacade2D(ctx: Context, view: WorldViewV2, layout: BuildingDetailLayout,
  palette: BuildingPalette2D, pixel: number, monochrome: boolean, showBays: boolean, tower: boolean) {
  if (pixel > 85) return
  const visible = (point: PointMm) => view.audience === 'gm' || !view.privacyMasks.some(mask => pointInResolvedMask(mask, point))
  for (const face of layout.faces) {
    if (!face.spans.length) continue
    const wallStyle = face.override?.wallStyle
    const wallColor = wallStyle === 'ruins-stone' || wallStyle === 'tavern-masonry' ? palette.stone
      : wallStyle === 'timber-cabin' || wallStyle === 'plaster-timber' ? palette.wood : palette.softInk
    ctx.save()
    ctx.strokeStyle = drawingColor(face.override?.tint, wallColor, monochrome)
    ctx.lineWidth = Math.max(pixel, 44)
    if (face.override?.tint || wallStyle || face.style === 'half-timber' || tower) {
      for (const span of face.spans) {
        let from = span.fromMm
        for (const { opening, alongMm } of face.openings) {
          const before = alongMm - opening.widthMm / 2 - 35
          const after = alongMm + opening.widthMm / 2 + 35
          if (before >= span.toMm) break
          if (after <= from) continue
          if (before > from) path(ctx, [facePoint(face, from, 100), facePoint(face, before, 100)])
          from = after
        }
        if (from < span.toMm) path(ctx, [facePoint(face, from, 100), facePoint(face, span.toMm, 100)])
      }
    }
    if (tower && pixel <= 38 && face.lengthMm >= 450) {
      const count = Math.min(24, Math.max(1, Math.round(face.lengthMm / 440)))
      ctx.strokeStyle = palette.softInk
      for (let i = 0; i < count; i++) {
        const along = face.lengthMm * (i + .5) / count
        if (!face.spans.some(span => along > span.fromMm && along < span.toMm)
          || face.openings.some(({ opening, alongMm }) => Math.abs(alongMm - along) <= opening.widthMm / 2 + 100)) continue
        path(ctx, [facePoint(face, along, 100), facePoint(face, along, 240)])
      }
    }
    if (showBays && pixel < 55) for (const along of face.baysMm) {
      const anchor = facePoint(face, along)
      if (!visible(anchor)) continue
      const left = facePoint(face, along - 220, 120), right = facePoint(face, along + 220, 120)
      const architectural = face.style === 'arched-stone' ? 295 : face.style === 'shopfront' || face.style === 'bay-balcony' ? 215 : 170
      path(ctx, [left, facePoint(face, along, architectural), right])
      if (face.style === 'shuttered' || face.style === 'half-timber') {
        path(ctx, [facePoint(face, along, 110), facePoint(face, along, 235)])
      }
    }
    ctx.restore()
  }
}

function drawRoofPiece(ctx: Context, placement: BuildingDetailPlacement, face: BuildingFaceLayout, palette: BuildingPalette2D, monochrome: boolean) {
  const { kind } = placement
  if (kind === 'chimney' || kind === 'dormer') {
    const masonry = placement.style === 'brick' ? palette.cloth : placement.style === 'industrial' ? palette.metal : palette.stone
    const points = buildingRoofPieceFootprint(kind, placement.positionMm, face.normal)
    path(ctx, points, drawingColor(placement.color, kind === 'chimney' ? masonry : palette.wood, monochrome))
    if (kind === 'dormer') {
      const { x, y } = placement.positionMm
      path(ctx, [{ x: x + face.normal.x * 430, y: y + face.normal.y * 430 },
        { x: x - face.normal.x * 515, y: y - face.normal.y * 515 }])
    } else {
      const { x, y } = placement.positionMm
      fillDot(ctx, x, y, 109, palette.ink)
    }
  } else if (kind === 'pennant') {
    const { x, y } = placement.positionMm
    const { x: nx, y: ny } = face.normal
    path(ctx, [{ x, y }, { x: x + nx * 560 + ny * 110, y: y + ny * 560 - nx * 110 },
      { x: x + nx * 140 - ny * 220, y: y + ny * 140 + nx * 220 }],
    drawingColor(placement.color, palette.cloth, monochrome))
    fillDot(ctx, x, y, 66, palette.ink)
  }
}

function drawFacadePiece(ctx: Context, placement: BuildingDetailPlacement, face: BuildingFaceLayout, palette: BuildingPalette2D, monochrome: boolean) {
  const center = placement.positionMm
  const { x: nx, y: ny } = face.normal
  const at = (u: number, v: number) => ({ x: center.x - ny * u + nx * v, y: center.y + nx * u + ny * v })
  const box = (half: number, near: number, far: number, fill: string) =>
    path(ctx, [at(-half, near), at(half, near), at(half, far), at(-half, far)], fill)
  const half = Math.min(face.lengthMm / 5, 580)
  const accent = (fallback: string) => drawingColor(placement.color, fallback, monochrome)
  switch (placement.kind) {
    case 'awning':
      box(half, 20, 470, accent(palette.cloth))
      ctx.strokeStyle = palette.paper
      for (const fraction of [-.6, -.2, .2, .6]) path(ctx, [at(half * fraction, 45), at(half * fraction, 445)])
      break
    case 'balcony':
      box(half, 30, 510, accent(palette.lightWood))
      path(ctx, [at(-half, 430), at(half, 430)])
      break
    case 'flowerbox': {
      const width = Math.min(half, 355)
      box(width, 70, 280, palette.wood)
      const flower = accent(placement.style === 'ivory' ? palette.paper : placement.style === 'herbs' ? palette.leaf
        : placement.style === 'wild' ? palette.glass : palette.cloth)
      for (const fraction of [-.62, 0, .62]) {
        const p = at(fraction * width, 180)
        fillDot(ctx, p.x, p.y, 57, flower)
      }
      break
    }
    case 'ivy':
      for (const [u, v, radius] of [[-140, 155, 95], [-55, 225, 80], [55, 165, 110], [165, 200, 70]]) {
        const p = at(u, v)
        fillDot(ctx, p.x, p.y, radius, accent(palette.leaf))
      }
      break
    case 'door-lantern': {
      const p = at(0, 135)
      fillDot(ctx, p.x, p.y, 100, palette.ink)
      fillDot(ctx, p.x, p.y, 68, accent(palette.fire))
      break
    }
  }
}

export function drawBuildingAttachments2D(ctx: Context, layout: BuildingDetailLayout, palette: BuildingPalette2D,
  pixel: number, monochrome: boolean, roof: boolean) {
  if (pixel > 85) return
  ctx.save()
  ctx.strokeStyle = palette.ink
  ctx.lineWidth = Math.max(30, pixel)
  for (const item of layout.attachments) {
    if (isRoofAttachment(item.kind) !== roof) continue
    const face = layout.faces[item.edgeIndex]
    if (!face) continue
    ctx.save()
    if (roof) drawRoofPiece(ctx, item, face, palette, monochrome)
    else drawFacadePiece(ctx, item, face, palette, monochrome)
    ctx.restore()
  }
  ctx.restore()
}

function drawTerraceGarden(ctx: Context, layout: BuildingDetailLayout, palette: BuildingPalette2D, monochrome: boolean) {
  const { faces, packId } = layout
  const lawn = themePlanAppearance(packId).terraceGarden
  if (!lawn || faces.length !== 4) return
  const entrance = faces.find(face => face.openings.some(({ opening }) => opening.kind === 'door')) ?? faces[0]
  const { edgeIndex: i, lengthMm: width } = entrance
  const depth = faces[(i + 3) % 4].lengthMm
  // The plan is clipped to the wall centreline. Keep the paving inside this outline.
  const back = faces[(i + 2) % 4]
  const cornerError = (along: number, p: PointMm) => {
    const corner = facePoint(entrance, along, -depth)
    return Math.hypot(corner.x - p.x, corner.y - p.y)
  }
  if (width < 2700 || depth < 2700 || cornerError(0, back.endMm) > 40 || cornerError(width, back.startMm) > 50) return
  const { side, front, rear } = TERRACE_GARDEN_MM
  path(ctx, [facePoint(entrance, side, -front), facePoint(entrance, width - side, -front),
    facePoint(entrance, width - side, rear - depth), facePoint(entrance, side, rear - depth)], monochrome ? palette.paper : lawn)
}

export function drawBuildingRoofPattern2D(ctx: Context, room: RoomV2, layout: BuildingDetailLayout,
  palette: BuildingPalette2D, pixel: number, monochrome: boolean) {
  const { roof, profile } = layout
  const ring = room.polygonMm
  const tower = room.footprintKind === 'circle' ? room.tower : undefined
  ctx.save()
  ctx.clip()
  ctx.strokeStyle = palette.ink
  ctx.lineWidth = Math.max(32, pixel)
  if (tower && roof.style === 'spire') {
    const { centerMm: center, radiusMm: radius } = tower
    const phase = (tower.phaseDeg ?? 0) * Math.PI / 180
    const courses = Math.min(16, Math.floor(radius / Math.max(230, 5 * pixel)))
    for (let i = 1; i <= courses; i++) {
      const ringRadius = (i / courses) * radius
      const columns = Math.max(4, 4 * Math.ceil(ringRadius / 330))
      const step = 2 * Math.PI / columns
      ctx.beginPath()
      for (let column = 0; column < columns; column++) {
        const start = phase + (column + (i % 2) * .5) * step
        ctx.moveTo(center.x + Math.cos(start) * ringRadius, center.y + Math.sin(start) * ringRadius)
        ctx.arc(center.x, center.y, ringRadius, start, start + step * .87)
      }
      ctx.globalAlpha = i === courses ? .68 : .34
      ctx.stroke()
    }
    ctx.globalAlpha = 1
    fillDot(ctx, center.x, center.y, Math.max(75, 2 * pixel), palette.softInk)
  } else if (roof.style === 'battlement' || roof.style === 'terrace' || roof.style === 'flat') {
    if (roof.style !== 'battlement' && room.frontage?.terrace === 'garden') drawTerraceGarden(ctx, layout, palette, monochrome)
    ctx.globalAlpha = .65
    if (roof.style !== 'flat') for (const face of layout.faces) {
      const outline = [facePoint(face, 0, -155), facePoint(face, face.lengthMm, -155)]
      path(ctx, outline)
      if (roof.style === 'battlement') {
        const count = Math.min(20, Math.max(1, Math.round(face.lengthMm / 850)))
        for (let i = 0; i < count; i++) {
          const t = face.lengthMm * (i + .5) / count
          const half = Math.min(face.lengthMm / (count * 4), 170)
          path(ctx, [facePoint(face, t - half), facePoint(face, t + half), facePoint(face, t + half, -245),
            facePoint(face, t - half, -245)], palette.stone)
        }
      }
    }
  } else {
    const mirrored = !!profile.mirroredX !== !!profile.mirroredY
    const oriented = mirrored ? ring.toReversed() : ring
    const a = oriented[0], b = oriented[1]
    const dx = b.x - a.x, dy = b.y - a.y
    const length = Math.hypot(dx, dy) || 1
    const xAxis = { x: dx / length, y: dy / length }, yAxis = { x: -xAxis.y, y: xAxis.x }
    const dot = (p: PointMm, axis: PointMm) => (p.x - a.x) * axis.x + (p.y - a.y) * axis.y
    const xs = ring.map(p => dot(p, xAxis)), ys = ring.map(p => dot(p, yAxis))
    const alongX = roof.ridgeAxis === 'auto' ? Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys) : roof.ridgeAxis === 'x'
    const [u, v, us, vs] = alongX ? [xAxis, yAxis, xs, ys] : [yAxis, xAxis, ys, xs]
    const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)]
    const at = (x: number, y: number) => ({ x: a.x + u.x * x + v.x * y, y: a.y + u.y * x + v.y * y })
    const mid = (u0 + u1) / 2
    const bias = roof.style === 'saltbox' ? profile.saltboxSide * (mirrored && !alongX ? -.12 : .12) : 0
    const ridge = v0 + (v1 - v0) * (.5 + bias)
    const inset = roof.style === 'hip' ? Math.min((u1 - u0) / 2, (v1 - v0) / 2) : 0
    const low = at(u0 + inset, ridge), high = at(u1 - inset, ridge)
    ctx.globalAlpha = .14
    path(ctx, [at(u0, v0), at(u1, v0), high, low], palette.paper)
    ctx.globalAlpha = .27
    const rows = Math.min(32, Math.floor((v1 - v0) / Math.max(320, 5 * pixel)))
    for (let i = 1; i < rows; i++) {
      const y = v0 + (v1 - v0) * i / rows
      path(ctx, [at(u0, y), at(u1, y)])
    }
    ctx.globalAlpha = .74
    if (roof.style === 'spire') {
      const center = at(mid, ridge)
      for (const point of ring) path(ctx, [point, center])
    } else {
      if (roof.style === 'hip') {
        for (const end of [v0, v1]) {
          path(ctx, [at(u0, end), low])
          path(ctx, [at(u1, end), high])
        }
      }
      if (roof.style === 'gambrel') for (const edge of [v0, v1]) {
        const bend = (edge + ridge) / 2
        path(ctx, [at(u0, bend), at(u1, bend)])
      }
      path(ctx, [low, high])
    }
  }
  ctx.restore()
  ctx.beginPath()
  trace(ctx, ring, true)
}
