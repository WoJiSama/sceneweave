import { buildingRoofPieceFootprint, CARTOGRAPHY_STYLES, cartographyHash, isRoofAttachment, layoutBuildingDetails, pointInResolvedMask, TERRACE_GARDEN_MM, themePlanAppearance } from '@sceneweave/core'
import type { BuildingDetailLayout, BuildingDetailPlacement, BuildingFaceLayout, BuildingV2, CartographyStyleId, CartographyStyleRecipe, PointMm, RoomV2, WorldViewV2 } from '@sceneweave/core'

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

function fillPoly(ctx: Context, points: readonly PointMm[], fill: string, alpha = 1) {
  if (!points.length) return
  ctx.save()
  ctx.globalAlpha *= alpha
  ctx.beginPath()
  trace(ctx, points, true)
  ctx.fillStyle = fill
  ctx.fill()
  ctx.restore()
}

function strokeSeg(ctx: Context, a: PointMm, b: PointMm, color: string, width: number, alpha = 1) {
  ctx.save()
  ctx.globalAlpha *= alpha
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(a.x, a.y)
  ctx.lineTo(b.x, b.y)
  ctx.stroke()
  ctx.restore()
}

function strokeWobbledSeg(ctx: Context, a: PointMm, b: PointMm, color: string, width: number, alpha: number, wobbleMm: number, seed: number) {
  ctx.save()
  ctx.globalAlpha *= alpha
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(a.x, a.y)
  if (wobbleMm > 1) {
    const dx = b.x - a.x, dy = b.y - a.y
    const len = Math.hypot(dx, dy) || 1
    const nx = -dy / len, ny = dx / len
    const h = (cartographyHash(seed) / 4294967296 - 0.5) * 2 * wobbleMm
    ctx.quadraticCurveTo((a.x + b.x) * 0.5 + nx * h, (a.y + b.y) * 0.5 + ny * h, b.x, b.y)
  } else {
    ctx.lineTo(b.x, b.y)
  }
  ctx.stroke()
  ctx.restore()
}

function drawTimberBeam(ctx: Context, a: PointMm, b: PointMm, halfWidth: number, style: CartographyStyleRecipe, pixel: number) {
  const dx = b.x - a.x, dy = b.y - a.y
  const len = Math.hypot(dx, dy)
  if (len < 1) return
  const nx = -dy / len, ny = dx / len
  const quad: PointMm[] = [
    { x: a.x + nx * halfWidth, y: a.y + ny * halfWidth },
    { x: b.x + nx * halfWidth, y: b.y + ny * halfWidth },
    { x: b.x - nx * halfWidth, y: b.y - ny * halfWidth },
    { x: a.x - nx * halfWidth, y: a.y - ny * halfWidth },
  ]
  ctx.save()
  ctx.strokeStyle = style.ink.primary
  ctx.lineWidth = Math.max(24, 0.85 * pixel)
  ctx.lineJoin = 'round'
  path(ctx, quad, style.roof.ridgeBeam)
  // Warm sunlit top edge highlight along upper-left side of beam
  const litSign = (nx + ny) <= 0 ? 1 : -1
  const hiOffset = halfWidth * 0.42 * litSign
  strokeSeg(
    ctx,
    { x: a.x + nx * hiOffset, y: a.y + ny * hiOffset },
    { x: b.x + nx * hiOffset, y: b.y + ny * hiOffset },
    style.roof.litSlopeTint,
    Math.max(18, 0.55 * pixel),
    0.42,
  )
  ctx.restore()
}

function drawRidgeFinial(ctx: Context, center: PointMm, radius: number, style: CartographyStyleRecipe, pixel: number) {
  ctx.save()
  ctx.globalAlpha = 0.34
  fillDot(ctx, center.x + radius * 0.35, center.y + radius * 0.4, radius * 1.05, style.roof.shadeSlopeTint)
  ctx.globalAlpha = 1
  ctx.beginPath()
  ctx.arc(center.x, center.y, radius, 0, 2 * Math.PI)
  ctx.fillStyle = style.roof.ridgeBeam
  ctx.fill()
  ctx.strokeStyle = style.ink.primary
  ctx.lineWidth = Math.max(24, 0.85 * pixel)
  ctx.stroke()
  ctx.globalAlpha = 0.68
  fillDot(ctx, center.x - radius * 0.22, center.y - radius * 0.22, radius * 0.36, style.roof.litSlopeTint)
  ctx.restore()
}

function drawIllustratedRoofPiece(ctx: Context, placement: BuildingDetailPlacement, face: BuildingFaceLayout,
  palette: BuildingPalette2D, pixel: number, style: CartographyStyleRecipe) {
  const { kind } = placement
  const roofStyle = style.roof
  const ink = style.ink
  const lineW = Math.max(26, 0.9 * pixel)

  if (kind === 'chimney') {
    const points = buildingRoofPieceFootprint('chimney', placement.positionMm, face.normal)
    const { x, y } = placement.positionMm
    const stoneFill = drawingColor(
      placement.color,
      placement.style === 'brick' ? style.prop.fabricPrimary
        : placement.style === 'industrial' ? style.prop.metal : roofStyle.chimneyStone,
      false,
    )
    // Drop shadow cast onto the roof slope toward bottom-right
    fillPoly(ctx, points.map(p => ({ x: p.x + 95, y: p.y + 115 })), roofStyle.shadeSlopeTint, 0.34)

    // Outer dressed stone masonry collar
    ctx.strokeStyle = ink.primary
    ctx.lineWidth = lineW
    ctx.lineJoin = 'round'
    path(ctx, points, stoneFill)

    // Sunlit top-left masonry rim highlight
    strokeSeg(ctx, points[3], points[0], roofStyle.litSlopeTint, lineW * 0.85, 0.48)
    strokeSeg(ctx, points[0], points[1], roofStyle.litSlopeTint, lineW * 0.65, 0.34)

    // Stepped inner stone cap & corner mortar joints
    const inner = points.map(p => ({ x: x + (p.x - x) * 0.72, y: y + (p.y - y) * 0.72 }))
    ctx.strokeStyle = ink.soft
    ctx.lineWidth = Math.max(20, 0.65 * pixel)
    path(ctx, inner, style.prop.stoneHighlight)
    for (let i = 0; i < 4; i++) {
      strokeSeg(ctx, points[i], inner[i], ink.soft, Math.max(18, 0.55 * pixel), 0.62)
    }

    // Deep soot-dark recessed flue opening
    const flue = points.map(p => ({ x: x + (p.x - x) * 0.40, y: y + (p.y - y) * 0.40 }))
    fillPoly(ctx, flue, '#1b1612', 0.95)
    ctx.strokeStyle = ink.primary
    ctx.lineWidth = Math.max(22, 0.7 * pixel)
    ctx.beginPath()
    trace(ctx, flue, true)
    ctx.stroke()
  } else if (kind === 'dormer') {
    const points = buildingRoofPieceFootprint('dormer', placement.positionMm, face.normal)
    const [fl, fr, br, bl] = points
    const frontMid = { x: (fl.x + fr.x) * 0.5, y: (fl.y + fr.y) * 0.5 }
    const backMid = { x: (bl.x + br.x) * 0.5, y: (bl.y + br.y) * 0.5 }
    const baseFill = drawingColor(placement.color, style.prop.wood, false)

    // Eave shadow cast onto main roof slope
    fillPoly(ctx, points.map(p => ({ x: p.x + 80, y: p.y + 95 })), roofStyle.shadeSlopeTint, 0.28)
    fillPoly(ctx, points, baseFill, 1)

    // Split dormer into sunlit & shaded pitched mini slopes
    const slopeA = [fl, frontMid, backMid, bl]
    const slopeB = [frontMid, fr, br, backMid]
    const sideVec = { x: fl.x - fr.x, y: fl.y - fr.y }
    const len = Math.hypot(sideVec.x, sideVec.y) || 1
    const aLit = (-(sideVec.x / len) - (sideVec.y / len)) >= 0
    fillPoly(ctx, aLit ? slopeA : slopeB, roofStyle.litSlopeTint, Math.max(0.24, roofStyle.litSlopeAlpha))
    fillPoly(ctx, aLit ? slopeB : slopeA, roofStyle.shadeSlopeTint, Math.max(0.24, roofStyle.shadeSlopeAlpha))

    // Mini shingle course ticks on each slope
    for (const frac of [0.34, 0.68]) {
      const a0 = { x: fl.x + (bl.x - fl.x) * frac, y: fl.y + (bl.y - fl.y) * frac }
      const a1 = { x: frontMid.x + (backMid.x - frontMid.x) * frac, y: frontMid.y + (backMid.y - frontMid.y) * frac }
      const b1 = { x: fr.x + (br.x - fr.x) * frac, y: fr.y + (br.y - fr.y) * frac }
      strokeSeg(ctx, a0, a1, roofStyle.hatchColor, Math.max(18, 0.55 * pixel), 0.45)
      strokeSeg(ctx, a1, b1, roofStyle.hatchColor, Math.max(18, 0.55 * pixel), 0.45)
    }

    // Crisp outer eave outline + mini raised timber ridge beam
    ctx.strokeStyle = ink.primary
    ctx.lineWidth = lineW
    ctx.lineJoin = 'round'
    ctx.beginPath()
    trace(ctx, points, true)
    ctx.stroke()
    drawTimberBeam(ctx, frontMid, backMid, Math.max(44, 0.95 * pixel), style, pixel)
  } else if (kind === 'pennant') {
    const { x, y } = placement.positionMm
    const { x: nx, y: ny } = face.normal
    const flag = [
      { x, y },
      { x: x + nx * 560 + ny * 110, y: y + ny * 560 - nx * 110 },
      { x: x + nx * 140 - ny * 220, y: y + ny * 140 + nx * 220 },
    ]
    fillPoly(ctx, flag.map(p => ({ x: p.x + 55, y: p.y + 65 })), roofStyle.shadeSlopeTint, 0.24)
    ctx.strokeStyle = ink.primary
    ctx.lineWidth = lineW
    path(ctx, flag, drawingColor(placement.color, style.prop.fabricPrimary, false))
    strokeSeg(ctx, flag[0], flag[1], roofStyle.litSlopeTint, Math.max(18, 0.55 * pixel), 0.45)
    fillDot(ctx, x, y, 66, ink.primary)
    fillDot(ctx, x, y, 38, style.prop.ember)
  } else {
    void palette
  }
}

function drawRoofPiece(ctx: Context, placement: BuildingDetailPlacement, face: BuildingFaceLayout, palette: BuildingPalette2D,
  monochrome: boolean, pixel = 30, styleId?: CartographyStyleId) {
  if (styleId && styleId !== 'line-art' && !monochrome) {
    drawIllustratedRoofPiece(ctx, placement, face, palette, pixel, CARTOGRAPHY_STYLES[styleId])
    return
  }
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
  pixel: number, monochrome: boolean, roof: boolean, styleId?: CartographyStyleId) {
  if (pixel > 85) return
  ctx.save()
  ctx.strokeStyle = styleId && styleId !== 'line-art' && !monochrome ? CARTOGRAPHY_STYLES[styleId].ink.primary : palette.ink
  ctx.lineWidth = Math.max(30, pixel)
  for (const item of layout.attachments) {
    if (isRoofAttachment(item.kind) !== roof) continue
    const face = layout.faces[item.edgeIndex]
    if (!face) continue
    ctx.save()
    if (roof) drawRoofPiece(ctx, item, face, palette, monochrome, pixel, styleId)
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

function drawIllustratedRoofPattern2D(ctx: Context, room: RoomV2, layout: BuildingDetailLayout,
  palette: BuildingPalette2D, pixel: number, style: CartographyStyleRecipe) {
  const { roof, profile } = layout
  const ring = room.polygonMm
  const tower = room.footprintKind === 'circle' ? room.tower : undefined
  const roofStyle = style.roof
  const ink = style.ink
  const roomSeed = cartographyHash(room.id)
  const wobbleMm = Math.min(44, Math.max(10, pixel * 0.85)) * ink.wobbleStrength
  const courseW = Math.max(24, 0.85 * pixel)

  if (tower && roof.style === 'spire') {
    const { centerMm: center, radiusMm: radius } = tower
    const phase = (tower.phaseDeg ?? 0) * Math.PI / 180

    // Directional conical sunlit-vs-shaded wedges for instant 3D tower form
    const wedges = 16
    const wedgeStep = (2 * Math.PI) / wedges
    for (let w = 0; w < wedges; w++) {
      const a0 = w * wedgeStep
      const a1 = a0 + wedgeStep + 0.01
      const midA = (a0 + a1) * 0.5
      const sunDot = (-Math.cos(midA) - Math.sin(midA)) * 0.7071
      if (Math.abs(sunDot) < 0.06) continue
      ctx.save()
      ctx.beginPath()
      ctx.moveTo(center.x, center.y)
      ctx.arc(center.x, center.y, radius * 1.05, a0, a1)
      ctx.closePath()
      if (sunDot > 0) {
        ctx.fillStyle = roofStyle.litSlopeTint
        ctx.globalAlpha = roofStyle.litSlopeAlpha * (0.28 + sunDot * 0.85)
      } else {
        ctx.fillStyle = roofStyle.shadeSlopeTint
        ctx.globalAlpha = roofStyle.shadeSlopeAlpha * (0.28 + (-sunDot) * 0.95)
      }
      ctx.fill()
      ctx.restore()
    }

    // Concentric staggered shingle courses or radiating thatch straw ribs
    const courses = Math.min(18, Math.max(3, Math.floor(radius / Math.max(210, 4.4 * pixel))))
    ctx.strokeStyle = roofStyle.hatchColor
    ctx.lineWidth = courseW
    ctx.lineCap = 'round'
    for (let i = 1; i <= courses; i++) {
      const ringRadius = (i / courses) * radius
      const prevRadius = ((i - 1) / courses) * radius
      const columns = Math.max(6, 4 * Math.ceil(ringRadius / 310))
      const step = (2 * Math.PI) / columns
      ctx.beginPath()
      for (let col = 0; col < columns; col++) {
        const start = phase + (col + (i % 2) * 0.5) * step
        const end = start + step * (roof.material === 'thatch' ? 0.78 : 0.90)
        ctx.moveTo(center.x + Math.cos(start) * ringRadius, center.y + Math.sin(start) * ringRadius)
        ctx.arc(center.x, center.y, ringRadius, start, end)
        if (i > 1 && (roof.material === 'thatch' || (col + i) % 2 === 0)) {
          const tickA = start + step * 0.45
          const innerR = prevRadius + (ringRadius - prevRadius) * (roof.material === 'thatch' ? 0.1 : 0.25)
          ctx.moveTo(center.x + Math.cos(tickA) * innerR, center.y + Math.sin(tickA) * innerR)
          ctx.lineTo(center.x + Math.cos(tickA) * ringRadius, center.y + Math.sin(tickA) * ringRadius)
        }
      }
      ctx.globalAlpha = i === courses ? 0.62 : 0.40
      ctx.stroke()
    }

    // Subtle eave shadow halo around outer tower perimeter
    ctx.save()
    ctx.globalAlpha = 0.22
    ctx.strokeStyle = roofStyle.shadeSlopeTint
    ctx.lineWidth = Math.max(85, 2.2 * pixel)
    ctx.beginPath()
    ctx.arc(center.x, center.y, Math.max(10, radius - Math.max(40, pixel)), 0, 2 * Math.PI)
    ctx.stroke()
    ctx.restore()

    // Ornate central pinnacle finial
    ctx.globalAlpha = 1
    drawRidgeFinial(ctx, center, Math.max(92, 2.5 * pixel), style, pixel)
    return
  }

  if (roof.style === 'battlement' || roof.style === 'terrace' || roof.style === 'flat') {
    if (roof.style !== 'battlement' && room.frontage?.terrace === 'garden') drawTerraceGarden(ctx, layout, palette, false)
    if (roof.style === 'battlement') {
      const walkDepth = 255
      const recessDepth = 430
      // Dark inner recess shadow beneath the parapet walkway
      for (const face of layout.faces) {
        fillPoly(ctx, [
          facePoint(face, 0, -walkDepth),
          facePoint(face, face.lengthMm, -walkDepth),
          facePoint(face, face.lengthMm, -recessDepth),
          facePoint(face, 0, -recessDepth),
        ], roofStyle.shadeSlopeTint, 0.30)
      }
      // Dressed stone parapet walkway ring + paving joint ticks
      for (const face of layout.faces) {
        const strip = [
          facePoint(face, 0, 0),
          facePoint(face, face.lengthMm, 0),
          facePoint(face, face.lengthMm, -walkDepth),
          facePoint(face, 0, -walkDepth),
        ]
        fillPoly(ctx, strip, roofStyle.chimneyStone, 0.78)
        strokeSeg(ctx, facePoint(face, 0, -walkDepth), facePoint(face, face.lengthMm, -walkDepth), ink.primary, courseW, 0.78)
        const joints = Math.min(20, Math.max(2, Math.floor(face.lengthMm / 620)))
        for (let j = 1; j < joints; j++) {
          const along = (face.lengthMm * j) / joints
          strokeSeg(ctx, facePoint(face, along, -20), facePoint(face, along, -walkDepth + 15), ink.soft, Math.max(18, 0.55 * pixel), 0.45)
        }
      }
      // Alternating crenellation merlons with drop shadow, top highlight & masonry detail
      ctx.strokeStyle = ink.primary
      ctx.lineWidth = courseW
      ctx.lineJoin = 'round'
      for (const face of layout.faces) {
        const count = Math.min(20, Math.max(1, Math.round(face.lengthMm / 850)))
        for (let i = 0; i < count; i++) {
          const t = face.lengthMm * (i + 0.5) / count
          const half = Math.min(face.lengthMm / (count * 3.8), 185)
          const merlon = [
            facePoint(face, t - half),
            facePoint(face, t + half),
            facePoint(face, t + half, -245),
            facePoint(face, t - half, -245),
          ]
          fillPoly(ctx, merlon.map(p => ({ x: p.x + 55, y: p.y + 65 })), roofStyle.shadeSlopeTint, 0.28)
          path(ctx, merlon, roofStyle.chimneyStone)
          strokeSeg(ctx, merlon[0], merlon[1], roofStyle.litSlopeTint, Math.max(20, 0.6 * pixel), 0.50)
          if (half > 110) {
            strokeSeg(ctx, facePoint(face, t, -20), facePoint(face, t, -225), ink.soft, Math.max(16, 0.45 * pixel), 0.42)
          }
        }
      }
    } else if (roof.style === 'terrace') {
      for (const face of layout.faces) {
        const strip = [
          facePoint(face, 0, 0),
          facePoint(face, face.lengthMm, 0),
          facePoint(face, face.lengthMm, -165),
          facePoint(face, 0, -165),
        ]
        fillPoly(ctx, strip, roofStyle.chimneyStone, 0.55)
        strokeSeg(ctx, facePoint(face, 0, -165), facePoint(face, face.lengthMm, -165), ink.primary, courseW, 0.65)
      }
    } else {
      // Subtle roof membrane seam lines on flat roofs
      for (const face of layout.faces) {
        strokeSeg(ctx, facePoint(face, 0, -110), facePoint(face, face.lengthMm, -110), roofStyle.hatchColor, Math.max(18, 0.6 * pixel), 0.25)
      }
    }
    return
  }

  // Pitched roofs: gable, hip, saltbox, gambrel, polygonal spire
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
  const bias = roof.style === 'saltbox' ? profile.saltboxSide * (mirrored && !alongX ? -0.12 : 0.12) : 0
  const ridge = v0 + (v1 - v0) * (0.5 + bias)
  const inset = roof.style === 'hip' ? Math.min((u1 - u0) / 2, (v1 - v0) / 2) : 0
  const low = at(u0 + inset, ridge), high = at(u1 - inset, ridge)
  const ridgeHalf = Math.max(82, 1.85 * pixel)

  if (roof.style === 'spire') {
    const center = at(mid, ridge)
    for (let i = 0; i < ring.length; i++) {
      const p0 = ring[i], p1 = ring[(i + 1) % ring.length]
      const mx = (p0.x + p1.x) * 0.5 - center.x
      const my = (p0.y + p1.y) * 0.5 - center.y
      const mLen = Math.hypot(mx, my) || 1
      const sunDot = (-(mx / mLen) - (my / mLen)) * 0.7071
      if (sunDot >= 0) {
        fillPoly(ctx, [p0, p1, center], roofStyle.litSlopeTint, roofStyle.litSlopeAlpha * (0.35 + sunDot * 0.75))
      } else {
        fillPoly(ctx, [p0, p1, center], roofStyle.shadeSlopeTint, roofStyle.shadeSlopeAlpha * (0.35 + (-sunDot) * 0.85))
      }
      const steps = Math.min(10, Math.max(2, Math.floor(mLen / Math.max(260, 4.8 * pixel))))
      for (let s = 1; s < steps; s++) {
        const t = s / steps
        const c0 = { x: center.x + (p0.x - center.x) * t, y: center.y + (p0.y - center.y) * t }
        const c1 = { x: center.x + (p1.x - center.x) * t, y: center.y + (p1.y - center.y) * t }
        strokeWobbledSeg(ctx, c0, c1, roofStyle.hatchColor, courseW * 0.85, 0.36, wobbleMm * 0.6, roomSeed ^ (i * 97 + s))
      }
    }
    for (const point of ring) drawTimberBeam(ctx, point, center, ridgeHalf * 0.72, style, pixel)
    drawRidgeFinial(ctx, center, Math.max(85, 2.2 * pixel), style, pixel)
    return
  }

  // Sunlit slope vs cool shaded slope based on top-left sun (-0.707, -0.707)
  const slope0Lit = (v.x + v.y) >= 0
  const slope0 = [at(u0, v0), at(u1, v0), high, low]
  const slope1 = [low, high, at(u1, v1), at(u0, v1)]
  fillPoly(ctx, slope0Lit ? slope0 : slope1, roofStyle.litSlopeTint, Math.min(0.45, roofStyle.litSlopeAlpha * 1.18))
  fillPoly(ctx, slope0Lit ? slope1 : slope0, roofStyle.shadeSlopeTint, Math.min(0.42, roofStyle.shadeSlopeAlpha * 1.42))

  if (roof.style === 'hip' && inset > 1) {
    const end0Sun = (u.x + u.y) * 0.7071
    const end1Sun = (-u.x - u.y) * 0.7071
    const hip0 = [at(u0, v0), low, at(u0, v1)]
    const hip1 = [at(u1, v0), at(u1, v1), high]
    fillPoly(
      ctx,
      hip0,
      end0Sun >= 0 ? roofStyle.litSlopeTint : roofStyle.shadeSlopeTint,
      (end0Sun >= 0 ? roofStyle.litSlopeAlpha : roofStyle.shadeSlopeAlpha) * (0.35 + Math.abs(end0Sun) * 0.75),
    )
    fillPoly(
      ctx,
      hip1,
      end1Sun >= 0 ? roofStyle.litSlopeTint : roofStyle.shadeSlopeTint,
      (end1Sun >= 0 ? roofStyle.litSlopeAlpha : roofStyle.shadeSlopeAlpha) * (0.35 + Math.abs(end1Sun) * 0.75),
    )
  }

  // Hand-crafted roof material courses tailored to roof.material
  const spanV = Math.max(1, v1 - v0)
  const spanU = Math.max(1, u1 - u0)
  const rows = Math.min(36, Math.max(4, Math.floor(spanV / Math.max(255, 4.4 * pixel))))
  const rowStep = spanV / rows
  const colStep = Math.max(270, 4.6 * pixel)
  const cols = Math.min(44, Math.max(2, Math.floor(spanU / colStep)))
  const cellU = spanU / cols

  if (roof.material === 'thatch') {
    // Organic wobbled thatch straw courses & down-slope bundled straw hatches
    for (let r = 0; r < rows; r++) {
      const y0 = v0 + r * rowStep
      const isLitRow = slope0Lit ? (y0 + rowStep * 0.5) < ridge : (y0 + rowStep * 0.5) >= ridge
      if (r > 0) {
        strokeWobbledSeg(ctx, at(u0, y0), at(u1, y0), roofStyle.hatchColor, courseW * 0.9, 0.34, wobbleMm, roomSeed ^ (r * 31))
      }
      const strawCols = Math.min(64, Math.max(4, Math.floor(spanU / Math.max(150, 2.8 * pixel))))
      for (let c = 0; c < strawCols; c++) {
        const h = cartographyHash(roomSeed ^ (r * 137 + c * 29))
        if (!isLitRow && (h & 3) === 3) continue
        if (isLitRow && (h & 3) > 1) continue
        const uPos = u0 + ((c + ((h >> 4) & 15) / 16) / strawCols) * spanU
        const lenFrac = 0.52 + ((h >> 8) & 15) / 32
        const slant = (((h >> 12) & 7) - 3.5) * 14
        strokeSeg(
          ctx,
          at(uPos, y0 + rowStep * 0.08),
          at(uPos + slant, y0 + rowStep * lenFrac),
          isLitRow && (h & 7) === 0 ? roofStyle.litSlopeTint : roofStyle.hatchColor,
          Math.max(16, 0.55 * pixel),
          isLitRow ? 0.32 : 0.42,
        )
      }
    }
  } else if (roof.material === 'slate' || roof.material === 'stone') {
    // Clean slate courses with deterministic subtle tonal variation on select slates
    for (let r = 0; r < rows; r++) {
      const y0 = v0 + r * rowStep
      const y1 = y0 + rowStep
      const stagger = (r % 2) * 0.5
      for (let c = 0; c < cols; c++) {
        const h = cartographyHash(roomSeed ^ (r * 131 + c * 17))
        const tileU0 = Math.max(u0, u0 + (c + stagger - 0.5) * cellU)
        const tileU1 = Math.min(u1, tileU0 + cellU)
        if ((h % 9) === 0) {
          fillPoly(ctx, [at(tileU0, y0), at(tileU1, y0), at(tileU1, y1), at(tileU0, y1)], roofStyle.litSlopeTint, 0.14)
        } else if ((h % 9) === 1) {
          fillPoly(ctx, [at(tileU0, y0), at(tileU1, y0), at(tileU1, y1), at(tileU0, y1)], roofStyle.shadeSlopeTint, 0.14)
        }
        if (tileU0 > u0 + 4) {
          strokeSeg(ctx, at(tileU0, y0), at(tileU0, y1), roofStyle.hatchColor, courseW * 0.72, 0.30)
        }
      }
      if (r > 0) {
        strokeWobbledSeg(ctx, at(u0, y0), at(u1, y0), roofStyle.hatchColor, courseW * 0.9, 0.36, wobbleMm * 0.55, roomSeed ^ (r * 43))
      }
    }
  } else {
    // wood-shingle & terracotta: overlapping course lines with staggered tile/shingle notches
    const isClay = roof.material === 'terracotta'
    for (let r = 0; r < rows; r++) {
      const y0 = v0 + r * rowStep
      const y1 = y0 + rowStep
      const isLitRow = slope0Lit ? (y0 + rowStep * 0.5) < ridge : (y0 + rowStep * 0.5) >= ridge
      const stagger = (r % 2) * 0.5
      if (r > 0) {
        strokeWobbledSeg(ctx, at(u0, y0), at(u1, y0), roofStyle.hatchColor, courseW * 0.92, 0.38, wobbleMm * 0.75, roomSeed ^ (r * 53))
      }
      for (let c = 0; c < cols; c++) {
        const h = cartographyHash(roomSeed ^ (r * 149 + c * 23))
        const jitter = isClay ? 0 : (((h & 15) / 15) - 0.5) * cellU * 0.24
        const notchU = u0 + (c + stagger) * cellU + jitter
        if (notchU <= u0 + 12 || notchU >= u1 - 12) continue
        if (!isClay && (h % 11) === 0) {
          const nextU = Math.min(u1, notchU + cellU)
          fillPoly(ctx, [at(notchU, y0), at(nextU, y0), at(nextU, y1), at(notchU, y1)], roofStyle.shadeSlopeTint, 0.12)
        }
        strokeSeg(ctx, at(notchU, y0), at(notchU, y1), roofStyle.hatchColor, courseW * 0.75, isClay ? 0.34 : 0.36)
        if (isClay && isLitRow && (h & 3) === 0) {
          strokeSeg(ctx, at(notchU + cellU * 0.22, y0 + rowStep * 0.18), at(notchU + cellU * 0.22, y1 - rowStep * 0.18),
            roofStyle.litSlopeTint, Math.max(16, 0.5 * pixel), 0.26)
        }
      }
    }
  }

  // Gambrel slope break moldings
  if (roof.style === 'gambrel') {
    for (const edge of [v0, v1]) {
      const bend = (edge + ridge) * 0.5
      drawTimberBeam(ctx, at(u0, bend), at(u1, bend), ridgeHalf * 0.55, style, pixel)
    }
  }

  // Diagonal hip rafters
  if (roof.style === 'hip') {
    for (const end of [v0, v1]) {
      drawTimberBeam(ctx, at(u0, end), low, ridgeHalf * 0.76, style, pixel)
      drawTimberBeam(ctx, at(u1, end), high, ridgeHalf * 0.76, style, pixel)
    }
  }

  // Subtle cast shadow strip immediately along shaded side of main ridge beam
  const shadeSign = slope0Lit ? 1 : -1
  strokeSeg(
    ctx,
    { x: low.x + v.x * shadeSign * ridgeHalf * 1.45, y: low.y + v.y * shadeSign * ridgeHalf * 1.45 },
    { x: high.x + v.x * shadeSign * ridgeHalf * 1.45, y: high.y + v.y * shadeSign * ridgeHalf * 1.45 },
    roofStyle.shadeSlopeTint,
    ridgeHalf * 1.35,
    0.26,
  )

  // Prominent raised timber ridge beam + capped end finials
  drawTimberBeam(ctx, low, high, ridgeHalf, style, pixel)
  if (Math.hypot(high.x - low.x, high.y - low.y) > ridgeHalf * 3) {
    drawRidgeFinial(ctx, low, ridgeHalf * 1.15, style, pixel)
    drawRidgeFinial(ctx, high, ridgeHalf * 1.15, style, pixel)
  } else {
    drawRidgeFinial(ctx, low, ridgeHalf * 1.25, style, pixel)
  }
}

export function drawBuildingRoofPattern2D(ctx: Context, room: RoomV2, layout: BuildingDetailLayout,
  palette: BuildingPalette2D, pixel: number, monochrome: boolean, styleId?: CartographyStyleId) {
  const { roof, profile } = layout
  const ring = room.polygonMm
  const tower = room.footprintKind === 'circle' ? room.tower : undefined
  ctx.save()
  ctx.clip()
  if (styleId && styleId !== 'line-art' && !monochrome) {
    drawIllustratedRoofPattern2D(ctx, room, layout, palette, pixel, CARTOGRAPHY_STYLES[styleId])
    ctx.restore()
    ctx.beginPath()
    trace(ctx, ring, true)
    return
  }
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
