import { transformAttachmentPoint } from '../../../shared/attachments/contact.js'
import type { BoundsMm, PointMm } from '../../../shared/model/scene.js'
import { atHeight, rectangle, type MeshMaterial, type SpatialColor } from './oblique-mesh'
import { colorRgb, type SurfaceMeshes } from './oblique-surfaces'
import { addPaintedTree, makeCanopyShadow, makeEmberHalo, makeTentRoof } from './tabletop-handpainted-3d'

const scaleColor = (color: SpatialColor, ratio: number): SpatialColor => [color[0] * ratio, color[1] * ratio, color[2] * ratio]
const ellipse = (x: number, y: number, rx: number, ry: number, count = 18) =>
  Array.from({ length: count }, (_, i) => {
    const angle = 2 * Math.PI * i / count
    return { x: x + Math.cos(angle) * rx, y: y + Math.sin(angle) * ry }
  })

function textureProfile(image: HTMLCanvasElement | ImageBitmap, miniature: CanvasRenderingContext2D) {
  const { width, height } = miniature.canvas
  miniature.clearRect(0, 0, width, height)
  miniature.drawImage(image, 0, 0, width, height)
  const { data } = miniature.getImageData(0, 0, width, height)
  let left = width, right = 0, top = height, bottom = 0, count = 0
  const color: SpatialColor = [0, 0, 0]
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4
    if (data[i + 3] < 180) continue
    left = Math.min(left, x); right = Math.max(right, x + 1)
    top = Math.min(top, y); bottom = Math.max(bottom, y + 1)
    for (let k = 0; k < 3; k++) color[k] += data[i + k] / 255
    count++
  }
  const filled = (u: number, v: number) => data[4 * (Math.floor(top + v * (bottom - top)) * width + Math.floor(left + u * (right - left))) + 3] >= 180
  const round = count > 0 && count / ((right - left) * (bottom - top)) > .70
    && [.1, .9].every(u => [.1, .9].every(v => !filled(u, v)) && filled(u, .5) && filled(.5, u))
  return { crop: count ? { x: left / width, y: top / height, width: (right - left) / width, height: (bottom - top) / height } : { x: 0, y: 0, width: 1, height: 1 },
    color: count ? scaleColor(color, 1 / count) : colorRgb('#88735a'), round, pixels: data, width, height }
}

/** Heights follow the inked silhouette, including the gaps in a pile of rocks.
 * The same source UVs run from the upper facets down to the actual ground. */
function silhouetteHeights(profile: ReturnType<typeof textureProfile>, divisions: number) {
  const count = divisions + 1, values = new Float32Array(count * count)
  const gaps: [number, number][] = []
  for (let y = 0; y < count; y++) for (let x = 0; x < count; x++) {
    const ix = Math.min(profile.width - 1, Math.round(x / divisions * (profile.width - 1)))
    const iy = Math.min(profile.height - 1, Math.round(y / divisions * (profile.height - 1)))
    if (!x || !y || x === divisions || y === divisions || profile.pixels[(iy * profile.width + ix) * 4 + 3] < 110) gaps.push([x, y])
  }
  let summit = .01
  for (let y = 1; y < divisions; y++) for (let x = 1; x < divisions; x++) {
    let squared = divisions * divisions
    for (const [a, b] of gaps) squared = Math.min(squared, (x - a) ** 2 + (y - b) ** 2)
    const distance = Math.sqrt(squared)
    const height = Math.min(2.5, distance) + distance * .32 + Math.min(1, distance) * ((divisions - x) * .09 + y * .043)
    values[y * count + x] = height
    summit = Math.max(summit, height)
  }
  return values.map(value => value / summit)
}

function woodSide(profile: ReturnType<typeof textureProfile>, canvas: HTMLCanvasElement, painterly: boolean) {
  const ctx = canvas.getContext('2d')!, { crop, pixels, color, width, height } = profile
  const size = ctx.createImageData(canvas.width, canvas.height)
  const bottom = Math.floor((crop.y + crop.height * .93) * height)
  const count = Math.max(1, Math.round(crop.height * height * .14))
  for (let x = 0; x < canvas.width; x++) {
    const sourceX = Math.min(width - 1, Math.floor((crop.x + (x + .5) / canvas.width * crop.width) * width))
    const sums = [0, 0, 0]
    let samples = 0
    for (let y = Math.max(0, bottom - count); y < bottom; y++) {
      const i = (y * width + sourceX) * 4
      if (pixels[i + 3] < 180) continue
      for (let channel = 0; channel < 3; channel++) sums[channel] += pixels[i + channel]
      samples++
    }
    for (let y = 0; y < canvas.height; y++) {
      const v = y / (canvas.height - 1), i = (y * canvas.width + x) * 4
      const seam = painterly && (y % 21 < 2) ? .10 : 0
      const light = 1.05 - v * .19 - (v < .06 || v > .94 ? .10 : 0) - seam - (painterly ? .10 * v ** 3 : 0)
      for (let channel = 0; channel < 3; channel++) {
        const mean = color[channel] * 255, column = samples ? sums[channel] / samples : mean
        size.data[i + channel] = (column * .58 + mean * .42) * light
      }
      size.data[i + 3] = 255
    }
  }
  ctx.putImageData(size, 0, 0)
  return canvas
}

export async function addSpatialProps(input: SurfaceMeshes, decalIds: ReadonlySet<string>, signal?: AbortSignal, yieldControl?: () => Promise<void>) {
  const { projection, mesh, privacy, zOffset, images, ground, temporaryCanvas } = input
  const miniature = temporaryCanvas(32, 32).getContext('2d', { willReadFrequently: true })!
  const profiles = new Map<HTMLCanvasElement | ImageBitmap, ReturnType<typeof textureProfile>>()
  const woodSides = new Map<HTMLCanvasElement | ImageBitmap, HTMLCanvasElement>()
  const silhouetteProfiles = new Map<HTMLCanvasElement | ImageBitmap, Float32Array>()
  const shadow = temporaryCanvas(48, 48), shadowCtx = shadow.getContext('2d')!
  const gradient = shadowCtx.createRadialGradient(24, 24, 1, 24, 24, 24)
  gradient.addColorStop(0, '#1e190fe0'); gradient.addColorStop(.57, '#211c1598'); gradient.addColorStop(1, '#201a1100')
  shadowCtx.fillStyle = gradient; shadowCtx.fillRect(0, 0, 48, 48)
  const contact: MeshMaterial = { image: shadow, unlit: true, opacity: .42, privacy }
  const brushContact: MeshMaterial = { ...contact, opacity: .36, alphaCutoff: .008 }
  const { painterly } = mesh
  const rockContact: MeshMaterial = painterly ? { ...brushContact, opacity: .32 } : brushContact
  const { painterlyDetails } = input
  const canopyContact: MeshMaterial | undefined = painterlyDetails
    ? { image: makeCanopyShadow(temporaryCanvas(64, 64)), unlit: true, opacity: .64, alphaCutoff: .005, privacy } : undefined
  const emberHalo = painterlyDetails ? makeEmberHalo(temporaryCanvas(64, 64)) : undefined
  const foliage = new Map<HTMLCanvasElement | ImageBitmap, HTMLCanvasElement>()
  const tentRoofs = painterly ? new Map<HTMLCanvasElement | ImageBitmap, HTMLCanvasElement>() : undefined
  const bridgeColors = new Map<string, SpatialColor>()
  const divisions = projection.props.length > 1200 ? 4 : projection.props.length > 300 ? 6 : 10
  let nextYield = performance.now() + 16
  for (const [index, prop] of projection.props.entries()) {
    if (index % 32 === 0) {
      signal?.throwIfAborted()
      if (yieldControl && performance.now() > nextYield) {
        await yieldControl()
        signal?.throwIfAborted()
        nextYield = performance.now() + 16
      }
    }
    if (decalIds.has(prop.id)) continue
    const volume = projection.propVolumes?.[prop.id]
    if (!volume) continue
    const { appearance, visualBoundsMm: bounds, positionMm, rotationDeg } = prop
    const brush = appearance.kind === 'image' ? projection.materialBrushes?.[appearance.assetId] : undefined
    const image = appearance.kind === 'image' ? images.get(appearance.assetId) : undefined
    let profile = image && profiles.get(image)
    if (image && !profile) { profile = textureProfile(image, miniature); profiles.set(image, profile) }
    const pose = (point: PointMm) => transformAttachmentPoint(point, positionMm, rotationDeg)
    const crop = profile?.crop ?? { x: 0, y: 0, width: 1, height: 1 }
    const body = {
      x: bounds.x + crop.x * bounds.width, y: bounds.y + crop.y * bounds.height,
      width: bounds.width * crop.width, height: bounds.height * crop.height,
    }
    const footprint = { x: prop.footprintOffsetMm.x - prop.footprintMm.width / 2, y: prop.footprintOffsetMm.y - prop.footprintMm.height / 2,
      ...prop.footprintMm }
    const fitBody = appearance.kind === 'symbol' ? footprint : body
    const center = { x: fitBody.x + fitBody.width / 2, y: fitBody.y + fitBody.height / 2 }
    const identity = painterly ? [prop.id, prop.definitionRef?.id, appearance.kind === 'image' ? appearance.assetId : appearance.bridgeArt].join(' ') : ''
    const paintedRock = painterly && !!profile && (volume.kind === 'rock'
      || /(?:^|[^a-z])(?:boulders?|rocks?)(?:[^a-z]|$)|岩石|岩块|巨石|礁石/i.test(identity))
    const kind = paintedRock ? 'rock' : volume.kind
    const heightMm = paintedRock && !volume.heightMm
      ? Math.max(60, Math.min(2200, Math.min(body.width, body.height) * .36)) : volume.heightMm
    const groundZ = volume.baseMm + zOffset
    const base = groundZ + 13 + Math.min(index, 4000) * .04, top = base + heightMm
    const tint = appearance.tint ? colorRgb(appearance.tint) : undefined
    const wood = tint ?? profile?.color ?? bridgeColors.get(prop.supportRef.id) ?? colorRgb('#977750')
    if (kind === 'rail') bridgeColors.set(prop.supportRef.id, wood)
    const face: MeshMaterial = { image, color: tint ?? (image ? undefined : wood), opacity: appearance.opacity, privacy, unlit: !!appearance.glow }
    const furniture = painterly && (kind === 'box' || kind === 'table' || kind === 'seat' || kind === 'round' || kind === 'lamp')
    const grounding = painterly ? { base, depth: Math.max(1, heightMm * .25) } : undefined
    const timber: SpatialColor = furniture ? [wood[0] * 1.06, wood[1] * .99, wood[2] * .90] : wood
    const side: MeshMaterial = { color: scaleColor(timber, .94), opacity: appearance.opacity, privacy, grounding }
    let sideImage = volume.sideAssetId ? images.get(volume.sideAssetId) : undefined
    if (!sideImage && ((kind === 'box' && brush === 'wood') || (furniture && kind !== 'lamp')) && image && profile) {
      sideImage = woodSides.get(image)
      if (!sideImage) {
        sideImage = woodSide(profile, temporaryCanvas(64, 64), painterly)
        woodSides.set(image, sideImage)
      }
    }
    const sideTone: SpatialColor | undefined = furniture && !tint ? [1.06, .99, .90] : tint
    const sideTexture: MeshMaterial | undefined = sideImage ? { image: sideImage, color: sideTone, opacity: appearance.opacity, privacy, grounding } : undefined
    const trim: MeshMaterial = { ...side, color: scaleColor(timber, .64) }
    const layer = (material: MeshMaterial, rect: BoundsMm, a: number, b: number, cap = true) =>
      mesh.solid(material, rectangle(rect).map(pose), a, b, 800, cap, material === side ? sideTexture : undefined)
    const box = (x: number, y: number, width: number, height: number): BoundsMm => ({ x, y, width, height })
    const capQuad = (material: MeshMaterial, rect: BoundsMm, elevation: number, flip = false) => {
      const [a, b, c, d] = rectangle(rect).map(pose).map(p => atHeight(p, elevation))
      mesh.quad(material, [a, b, c, d], flip ? [[0, 1], [1, 1], [1, 0], [0, 0]] : undefined)
    }
    if (heightMm > 40 && !prop.waterAppearance && !projection.terrain.some(area => area.waterSurface && area.id === prop.supportRef.id)) {
      const shade = box((kind === 'tree' ? body.x : fitBody.x) - 100, fitBody.y - 70, fitBody.width + 280, fitBody.height + 240)
      // Attached items shade the same surface on which they sit.
      if (kind === 'tree' && canopyContact) {
        const canopyShade = box(body.x - body.width * .16, body.y - body.height * .13, body.width * 1.28, body.height * 1.29)
        capQuad(canopyContact, canopyShade, groundZ + 19)
      } else if (paintedRock) {
        const rockShade = box(body.x - body.width * .14, body.y - body.height * .14, body.width * 1.28, body.height * 1.28)
        capQuad(rockContact, rockShade, groundZ + 12)
      } else capQuad(brush ? brushContact : contact, shade, groundZ + 18)
    }
    if (kind === 'flat') {
      const rect = image ? bounds : footprint
      const points = rectangle(rect).map(pose)
      const z = (p: PointMm) => projection.terrain.some(area => area.id === prop.supportRef.id && area.relief)
        ? ground.groundAt(p) + 9 : top
      mesh.cap(face, [points], z, p => {
        const local = transformAttachmentPoint({ x: p.x - positionMm.x, y: p.y - positionMm.y }, { x: 0, y: 0 }, -rotationDeg)
        const v = (local.y - rect.y) / rect.height
        return [(local.x - rect.x) / rect.width, appearance.mirrorY ? 1 - v : v]
      })
      continue
    }
    if (kind === 'rock' && image && profile && (paintedRock || brush === 'stone' || brush === 'foliage')) {
      const count = divisions + 1
      let heights = silhouetteProfiles.get(image)
      if (!heights) { heights = silhouetteHeights(profile, divisions); silhouetteProfiles.set(image, heights) }
      const rockFace: MeshMaterial = paintedRock ? { ...face, grounding } : face
      const vertices = Array.from(heights, (_, i) => {
        const x = i % count, y = Math.floor(i / count), u = x / divisions, v = y / divisions
        const sourceY = appearance.mirrorY ? divisions - y : y
        return { point: atHeight(pose({ x: bounds.x + bounds.width * u, y: bounds.y + bounds.height * v }),
          base + heightMm * heights[sourceY * count + x]), uv: [u, sourceY / divisions] as [number, number] }
      })
      for (let y = 0; y < divisions; y++) for (let x = 0; x < divisions; x++) {
        const i = y * count + x, a = vertices[i], b = vertices[i + 1], c = vertices[i + count + 1], d = vertices[i + count]
        mesh.quad(rockFace, [a.point, b.point, c.point, d.point], [a.uv, b.uv, c.uv, d.uv])
      }
      continue
    }
    if (kind === 'tree' && painterlyDetails) {
      const conifer = /(?:^|[^a-z])(?:pine|spruce|evergreen|conifer|larch|fir)(?:[^a-z]|$)/i.test(identity)
      let canopyImage = image && foliage.get(image)
      if (image && profile && !canopyImage) {
        const size = projection.props.length > 300 ? 64 : 128
        canopyImage = temporaryCanvas(size, size)
        const ctx = canopyImage.getContext('2d')!
        const [r, g, b] = profile.color.map(channel => Math.round(channel * 255))
        ctx.fillStyle = `rgb(${r}, ${g}, ${b})`
        ctx.fillRect(0, 0, size, size)
        ctx.drawImage(image, crop.x * image.width, crop.y * image.height, crop.width * image.width, crop.height * image.height, 0, 0, size, size)
        foliage.set(image, canopyImage)
      }
      const crown: MeshMaterial = { ...face, image: canopyImage, canopy: positionMm, unlit: false,
        color: tint ?? (canopyImage ? undefined : colorRgb(conifer ? '#476c4b' : '#668347')) }
      const trunk: MeshMaterial = { color: colorRgb('#5c3e28'), grounding, opacity: appearance.opacity, privacy }
      addPaintedTree(mesh, { body: fitBody, base, height: heightMm, pose, crown, trunk, id: prop.id, conifer, compact: projection.props.length > 300 })
      continue
    }
    if (kind === 'tree') {
      const radius = Math.min(body.width, body.height)
      const trunkSize = Math.max(110, radius * .088)
      const trunk: MeshMaterial = { color: colorRgb('#66513d'), privacy }
      mesh.solid(trunk, ellipse(0, 0, trunkSize, trunkSize, 8).map(pose), base, base + heightMm * .83)
      const crown: MeshMaterial = { ...face, canopy: positionMm, unlit: false }
      if (!image) crown.color = colorRgb('#4a6239')
      // Two connected profiles use the same source UVs. The intact crown
      // silhouette can wrap over the canopy and still expose the trunk.
      const vertex = (i: number, j: number, underside: boolean) => {
        const u = i / divisions, v = j / divisions
        const p = { x: bounds.x + bounds.width * u, y: bounds.y + bounds.height * v }
        const radial = Math.min(1, Math.hypot((p.x - center.x) / (body.width * .62), (p.y - center.y) / (body.height * .62)))
        const dome = Math.sqrt(1 - radial * radial)
        const elevation = .71 + (underside ? -.22 : .29) * dome
        return { point: atHeight(pose(p), base + heightMm * elevation), uv: [u, appearance.mirrorY ? 1 - v : v] as [number, number] }
      }
      for (const underside of [false, true]) {
        const vertices = Array.from({ length: divisions + 1 }, (_, j) => Array.from({ length: divisions + 1 }, (_, i) => vertex(i, j, underside)))
        for (let j = 0; j < divisions; j++) for (let i = 0; i < divisions; i++) {
          const entries = [vertices[j][i], vertices[j][i + 1], vertices[j + 1][i + 1], vertices[j + 1][i]] as const
          const [a, b, c, d] = underside ? [entries[1], entries[0], entries[3], entries[2]] : entries
          mesh.quad(crown, [a.point, b.point, c.point, d.point], [a.uv, b.uv, c.uv, d.uv])
        }
      }
      continue
    }
    if (kind === 'tent') {
      const [a, b, c, d] = rectangle(body)
      const ridgeA = { x: a.x, y: center.y }, ridgeB = { x: b.x, y: center.y }
      const pa = atHeight(pose(a), base), pb = atHeight(pose(b), base), pc = atHeight(pose(c), base), pd = atHeight(pose(d), base)
      const ra = atHeight(pose(ridgeA), top), rb = atHeight(pose(ridgeB), top)
      if (tentRoofs) {
        let roofImage = image && tentRoofs.get(image)
        if (image && profile && !roofImage) {
          roofImage = makeTentRoof(temporaryCanvas(256, 256), image, profile.color)
          tentRoofs.set(image, roofImage)
        }
        const cream = colorRgb('#CEBC9F')
        const roof: MeshMaterial = { ...face, image: roofImage, color: tint ?? (roofImage ? undefined : cream) }
        const left = crop.x, right = left + crop.width, middle = crop.y + crop.height / 2
        const near = crop.y + (appearance.mirrorY ? crop.height : 0)
        const far = crop.y + (appearance.mirrorY ? 0 : crop.height)
        mesh.quad(roof, [pa, pb, rb, ra], [[left, near], [right, near], [right, middle], [left, middle]])
        mesh.quad(roof, [ra, rb, pc, pd], [[left, middle], [right, middle], [right, far], [left, far]])
        const canvasEnd: MeshMaterial = { ...side, color: cream, unlit: true }
        mesh.triangle(canvasEnd, [pd, pa, ra], [[0, 1], [1, 1], [.5, 0]])
        mesh.triangle({ ...canvasEnd, color: colorRgb('#BFA98A') }, [pb, pc, rb], [[0, 1], [1, 1], [.5, 0]])
        const pole = Math.min(95, heightMm * .044, body.height * .08)
        layer({ ...trim, color: colorRgb('#4B3020') }, box(ridgeA.x - pole / 2, center.y - pole / 2, body.width + pole, pole),
          top - pole * .22, top + pole * .62)
      } else {
        mesh.quad(face, [pa, pb, rb, ra], [[0, 0], [1, 0], [1, .5], [0, .5]])
        mesh.quad(face, [ra, rb, pc, pd], [[0, .5], [1, .5], [1, 1], [0, 1]])
        mesh.triangle(sideTexture ?? side, [pd, pa, ra], [[0, 1], [1, 1], [.5, 0]])
        mesh.triangle(sideTexture ?? side, [pb, pc, rb], [[0, 1], [1, 1], [.5, 0]])
      }
      continue
    }
    if (kind === 'table' || kind === 'seat') {
      const board = Math.min(110, heightMm * .25), leg = Math.min(fitBody.height, fitBody.width) * .14
      const round = !!brush && profile?.round
      if (round) mesh.solid(side, ellipse(center.x, center.y, fitBody.width / 2, fitBody.height / 2, 24).map(pose), top - board, top, 800, false, sideTexture)
      else layer(side, fitBody, top - board, top, !image)
      const inset = leg * (round ? 1.25 : .45)
      for (const x of [fitBody.x + inset, fitBody.x + fitBody.width - leg - inset]) {
        for (const y of [fitBody.y + inset, fitBody.y + fitBody.height - leg - inset]) layer(trim, box(x, y, leg, leg), base, top - board)
      }
    } else if (kind === 'rail') {
      const { x, y, width, height } = fitBody
      const alongX = width >= height, post = Math.min(115, Math.min(width, height))
      const rail = alongX ? box(x, center.y - post / 2, width, post) : box(center.x - post / 2, y, post, height)
      for (const t of [.06, .94]) layer(trim, box(alongX ? x + (width - post) * t : rail.x, alongX ? rail.y : y + (height - post) * t, post, post), base, top)
      layer(side, rail, top - 100, top)
      layer(side, rail, base + heightMm * .46, base + heightMm * .53)
    } else if (kind === 'round' || kind === 'rock' || kind === 'lamp') {
      const rx = fitBody.width * .45, ry = fitBody.height * .45
      const rim = ellipse(center.x, center.y, rx, ry, kind === 'rock' ? 7 : 16).map(pose)
      mesh.solid(side, rim, base, kind === 'rock' ? base + heightMm * .49 : top, 800, !image, sideTexture)
      if (kind === 'rock') {
        const peak = atHeight(pose({ x: center.x - rx * .22, y: center.y - ry * .15 }), top)
        for (let i = 0; i < rim.length; i++) mesh.triangle(side, [atHeight(rim[i], base + heightMm * .49), atHeight(rim[(i + 1) % rim.length], base + heightMm * .49), peak], [[0, 1], [1, 1], [.5, 0]])
      }
      if (kind === 'round' && heightMm > 420) for (const t of [.22, .79]) mesh.solid(trim, ellipse(center.x, center.y, rx * 1.012, ry * 1.012, 16).map(pose), base + heightMm * t, base + heightMm * t + 45, 800, false)
      if (kind === 'lamp' && appearance.glow) mesh.solid({ ...side, color: colorRgb(appearance.glow.color), unlit: true },
        ellipse(center.x, center.y, rx * 1.01, ry * 1.01, 16).map(pose), base + heightMm * .26, top - heightMm * .16, 800, false)
    } else {
      layer(side, fitBody, base, top - 1, !image)
      if (heightMm >= 550 && !sideTexture) {
        const edge = { x: fitBody.x - 5, y: fitBody.y - 5, width: fitBody.width + 10, height: fitBody.height + 10 }
        layer(trim, edge, base + heightMm * .075, base + heightMm * .13, false)
        layer(trim, edge, base + heightMm * .85, base + heightMm * .92, false)
      }
    }
    if (image) capQuad(face, bounds, top, !!appearance.mirrorY)
    const cold = /(?:^|[^a-z])(?:cold|unlit|extinguished)(?:[^a-z]|$)/i.test(identity)
    const fire = /campfire|firepit|hearth|brazier|篝火|营火|火盆/i.test(identity)
    const stove = /stove|炉灶/i.test(identity)
    if (emberHalo && !cold && (kind === 'lamp' || fire || stove)) {
      const radius = Math.min(530, Math.max(60, Math.min(fitBody.width, fitBody.height) * (stove ? .35 : .68)))
      const low = top - radius * .12, high = top + radius * (stove ? .38 : .94)
      const material: MeshMaterial = { image: emberHalo, opacity: (appearance.opacity ?? 1) * .62, unlit: true, alphaCutoff: .006, privacy }
      for (const angle of [Math.PI / 4, Math.PI * 3 / 4]) {
        const dx = radius * Math.cos(angle), dy = radius * Math.sin(angle)
        const left = pose({ x: center.x - dx, y: center.y - dy }), right = pose({ x: center.x + dx, y: center.y + dy })
        mesh.quad(material, [atHeight(left, low), atHeight(right, low), atHeight(right, high), atHeight(left, high)])
      }
      capQuad(material, box(center.x - radius, center.y - radius, radius * 2, radius * 2), top + 4)
    }
  }
  for (const [index, value] of (projection.decorations ?? []).entries()) {
    if (index % 128 === 0) {
      signal?.throwIfAborted()
      if (yieldControl && performance.now() > nextYield) { await yieldControl(); nextYield = performance.now() + 16 }
    }
    const image = images.get(value.assetId)
    if (!image) continue
    const { visualBoundsMm: bounds, moundHeightMm } = value
    const pose = (p: PointMm) => transformAttachmentPoint(p, value.positionMm, value.rotationDeg)
    const face = { image, opacity: value.opacity, privacy }
    const vertices = rectangle(bounds).map(pose)
    if (moundHeightMm) {
      const peak = pose({ x: bounds.x + bounds.width * .46, y: bounds.y + bounds.height * .47 })
      const rim = vertices.map(p => atHeight(p, ground.groundAt(p) + 8)), top = atHeight(peak, ground.groundAt(peak) + moundHeightMm)
      const uv: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]]
      for (let i = 0; i < rim.length; i++) {
        const next = (i + 1) % rim.length
        mesh.triangle(face, [rim[i], rim[next], top], [uv[i], uv[next], [.46, .47]])
      }
      continue
    }
    mesh.cap(face, [vertices], p => ground.groundAt(p) + 8, p => {
      const local = transformAttachmentPoint({ x: p.x - value.positionMm.x, y: p.y - value.positionMm.y }, { x: 0, y: 0 }, -value.rotationDeg)
      return [(local.x - bounds.x) / bounds.width, (local.y - bounds.y) / bounds.height]
    })
  }
}
