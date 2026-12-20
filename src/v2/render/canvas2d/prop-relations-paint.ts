import { propModuleKind, propRotationAxes, type PointMm, type ResolvedPropV2 } from '@sceneweave/core'

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
export type ModuleAppearance = Pick<ResolvedPropV2, 'category' | 'moduleKind' | 'pinnedMount' | 'joint' | 'mount' | 'growth' | 'positionMm'
  | 'rotationDeg' | 'mirrored' | 'tint' | 'packAssetId' | 'modelAssetId' | 'textureAssetId' | 'sideTextureAssetId' | 'token' | 'volumeKind'>

type Colors = { wood: string; lightWood: string; metal: string; cargo: string; lamp: string; ink: string; leaf: string }

export function hasModuleSymbol(prop: ModuleAppearance) {
  return !!(prop.moduleKind || prop.joint || prop.mount || prop.pinnedMount || prop.growth) && !prop.token && !prop.packAssetId && !prop.modelAssetId
    && !prop.textureAssetId && !prop.sideTextureAssetId && prop.volumeKind !== 'flat'
}

function local(prop: ModuleAppearance, p: PointMm) {
  const { cos, sin } = propRotationAxes(prop.rotationDeg)
  const x = p.x - prop.positionMm.x, y = p.y - prop.positionMm.y
  return { x: cos * x + sin * y, y: (cos * y - sin * x) * (prop.mirrored ? -1 : 1) }
}

export function drawModuleSymbol(ctx: Context, prop: ModuleAppearance, width: number, depth: number, colors: Colors, lineArt: boolean) {
  const kind = propModuleKind(prop)
  if (prop.growth) {
    ctx.save()
    ctx.fillStyle = colors.leaf
    const depthRadius = depth * .45, spacing = width / 6
    for (let i = 0; i < 6; i++) {
      ctx.beginPath()
      ctx.ellipse(spacing * (i - 2.5), depth * ((i % 3) - 1) * .05, spacing * .64, depthRadius * (.7 + i % 2 * .3), 0, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
    return
  }
  if (!kind) return
  const edge = Math.min(width, depth) * .045
  const line = (a: PointMm, b: PointMm) => { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y) }
  const shape = (points: readonly PointMm[]) => {
    ctx.beginPath()
    ctx.moveTo(points[0].x, points[0].y)
    for (const point of points.slice(1)) ctx.lineTo(point.x, point.y)
    ctx.closePath()
    ctx.fill()
  }
  ctx.save()
  ctx.lineCap = 'butt'
  ctx.lineJoin = 'round'
  ctx.lineWidth = edge
  ctx.strokeStyle = colors.ink
  if (kind === 'lamp' || kind === 'sign' || kind === 'flag' || kind === 'flower-box') {
    const mounted = prop.mount?.kind ?? prop.pinnedMount
    ctx.fillStyle = colors.metal
    if (mounted) ctx.fillRect(-width * .26, -depth * .5, width * .52, depth * (mounted === 'bridge-post' ? .3 : .18))
    if (kind === 'lamp') {
      const center = mounted ? depth * .18 : 0
      const radius = Math.min(width * .40, depth * .37)
      if (mounted) ctx.fillRect(-width * .095, -depth * .40, width * .19, center + depth * .4)
      ctx.beginPath(); ctx.arc(0, center, radius, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
      ctx.fillStyle = colors.lamp
      ctx.beginPath(); ctx.arc(0, center, radius * .58, 0, Math.PI * 2); ctx.fill()
    } else if (kind === 'sign') {
      ctx.fillStyle = colors.lightWood
      ctx.fillRect(-width * .49, -depth * .18, width * .98, depth * .66)
      ctx.strokeRect(-width * .49, -depth * .18, width * .98, depth * .66)
      ctx.beginPath(); line({ x: -width * .29, y: depth * .15 }, { x: width * .29, y: depth * .15 }); ctx.stroke()
    } else if (kind === 'flag') {
      ctx.fillStyle = lineArt ? colors.cargo : prop.tint ?? colors.cargo
      shape([{ x: -width * .46, y: -depth * .22 }, { x: width * .46, y: -depth * .22 }, { x: width * .35, y: depth * .47 },
        { x: 0, y: depth * .25 }, { x: -width * .35, y: depth * .47 }]); ctx.stroke()
    } else {
      ctx.fillStyle = colors.wood
      ctx.fillRect(-width / 2, -depth * .34, width, depth * .83)
      ctx.strokeRect(-width / 2, -depth * .34, width, depth * .83)
      ctx.fillStyle = colors.leaf
      for (let i = 0; i < 5; i++) {
        ctx.beginPath(); ctx.arc(width * (i / 5 - .4), depth * (.05 + .08 * (i % 2)), Math.min(width * .115, depth * .30), 0, Math.PI * 2); ctx.fill()
      }
    }
    ctx.restore()
    return
  }
  const start = prop.joint?.ends.start, end = prop.joint?.ends.end
  const left = -width / 2 + (start?.trimMm ?? 0), right = width / 2 - (end?.trimMm ?? 0)
  const bottom = -depth / 2, top = depth / 2
  ctx.fillStyle = lineArt ? colors.lightWood : prop.tint ?? (kind === 'stall' ? colors.cargo : colors.lightWood)
  ctx.fillRect(left, bottom, right - left, depth)
  for (const joint of [start, end]) {
    if (joint?.polygonMm?.length) shape(joint.polygonMm.map(point => local(prop, point)))
  }
  ctx.beginPath()
  line({ x: left, y: bottom }, { x: right, y: bottom })
  line({ x: left, y: top }, { x: right, y: top })
  if (!start) line({ x: left, y: bottom }, { x: left, y: top })
  if (!end) line({ x: right, y: bottom }, { x: right, y: top })
  for (const joint of [start, end]) for (const [a, b] of joint?.exposedEdgesMm ?? []) line(local(prop, a), local(prop, b))
  ctx.stroke()
  ctx.fillStyle = colors.wood
  const rail = depth * .12
  if (kind === 'bookcase' || kind === 'counter' || kind === 'shelf') ctx.fillRect(left, bottom, right - left, rail)
  if (!start) ctx.fillRect(left, bottom, rail, depth)
  if (!end) ctx.fillRect(right - rail, bottom, rail, depth)
  if (kind === 'stall') for (let i = 1; i < 6; i += 2) {
    ctx.fillStyle = colors.wood
    ctx.fillRect(left + (right - left) * i / 6, bottom, (right - left) / 6, depth * .47)
  }
  ctx.restore()
}
