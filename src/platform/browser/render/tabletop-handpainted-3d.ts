import type { BoundsMm, PointMm } from '../../../shared/model/scene.js'
import type { MeshMaterial, ObliqueMesh, SpatialColor, SpatialPoint } from './oblique-mesh'

const TAU = Math.PI * 2

function seedFromId(id: string) {
  let seed = 2166136261
  for (let i = 0; i < id.length; i++) seed = Math.imul(seed ^ id.charCodeAt(i), 16777619)
  return (seed >>> 0) / 4294967296
}

export function makeCanopyShadow(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')!, center = canvas.width / 2
  const dab = (x: number, y: number, radius: number, stops: [number, string][]) => {
    const paint = ctx.createRadialGradient(x, y, 0, x, y, radius)
    for (const [at, color] of stops) paint.addColorStop(at, color)
    ctx.fillStyle = paint
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2)
  }
  dab(center, center, center, [[0, '#27343b64'], [.52, '#2d3a4159'], [.78, '#2d3a4132'], [1, '#2d3a4100']])
  for (let i = 0; i < 8; i++) {
    const angle = i * 2.39996, offset = center * (.25 + .14 * (i % 4))
    dab(center + Math.cos(angle) * offset, center + Math.sin(angle) * offset, center * .30,
      [[0, '#26333a70'], [.54, '#26333a37'], [1, '#26333a00']])
  }
  dab(center, center, center * .27, [[0, '#222c33ba'], [1, '#222c3300']])
  return canvas
}

export function makeEmberHalo(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')!, center = canvas.width / 2
  const glow = ctx.createRadialGradient(center, center, 0, center, center, center)
  glow.addColorStop(0, '#fff2bacc')
  glow.addColorStop(.24, '#ffbd6f9e')
  glow.addColorStop(.56, '#e9793347')
  glow.addColorStop(1, '#e9793300')
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  return canvas
}

export function makeTentRoof(canvas: HTMLCanvasElement, image: HTMLCanvasElement | ImageBitmap, fabric: SpatialColor) {
  const ctx = canvas.getContext('2d')!
  // Preserve source UVs and match the fabric behind transparent pixels.
  const [r, g, b] = fabric.map(channel => Math.round(channel * 255))
  ctx.fillStyle = `rgb(${r}, ${g}, ${b})`
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}

// Each section uses shared ring vertices and smooth normals. The collapsed end
// rings emit one triangle per spoke, avoiding duplicate pole faces.
type Section = { z: number; radius: number }
function sculptTreeSection(mesh: ObliqueMesh, material: MeshMaterial, pose: (p: PointMm) => PointMm, center: PointMm,
  rx: number, ry: number, sections: Section[], phase: number, spokes: number, scallop: number, bark = false) {
  const origin = pose(center)
  const rings = sections.map(({ z, radius }, row) => {
    const low = sections[Math.max(0, row - 1)], high = sections[Math.min(sections.length - 1, row + 1)]
    return Array.from({ length: spokes }, (_, i) => {
      const angle = phase + TAU * i / spokes, cos = Math.cos(angle), sin = Math.sin(angle)
      const ripple = Math.sin(angle * 3 + phase)
      const bough = Math.cos((angle - phase) * 4)
      const offset = radius * (1 + scallop * (.68 * bough + .32 * ripple))
      const p = pose({ x: center.x + cos * rx * offset, y: center.y + sin * ry * offset })
      const tangent = pose({ x: center.x + cos / rx, y: center.y + sin / ry })
      const dz = high.z - low.z, dr = high.radius - low.radius
      const n: SpatialPoint = radius ? [(tangent.x - origin.x) * dz, (tangent.y - origin.y) * dz, -dr] : [0, 0, row ? 1 : -1]
      const length = Math.hypot(...n) || 1
      const uv: [number, number] = bark ? [i / spokes, 1 - row / (sections.length - 1)] : [.5 + cos * offset * .43, .5 + sin * offset * .43]
      const undulation = radius ? ripple * scallop * dz * .48 : 0
      return { point: [p.x, p.y, z + undulation] as SpatialPoint,
        normal: [n[0] / length, n[1] / length, n[2] / length] as SpatialPoint, uv }
    })
  })
  type Vertex = typeof rings[number][number]
  const triangle = (a: Vertex, b: Vertex, c: Vertex) => mesh.triangle(material, [a.point, b.point, c.point], [a.uv, b.uv, c.uv],
    undefined, [a.normal, b.normal, c.normal])
  for (let row = 0; row < rings.length - 1; row++) for (let i = 0; i < spokes; i++) {
    const next = (i + 1) % spokes, lower = rings[row], upper = rings[row + 1]
    if (sections[row].radius) triangle(lower[i], lower[next], upper[i])
    if (sections[row + 1].radius) triangle(lower[next], upper[next], upper[i])
  }
}

export function addPaintedTree(mesh: ObliqueMesh, { body, base, height, pose, crown, trunk, id, conifer, compact }: {
  body: BoundsMm; base: number; height: number; pose: (p: PointMm) => PointMm; crown: MeshMaterial; trunk: MeshMaterial
  id: string; conifer: boolean; compact: boolean
}) {
  const center = { x: body.x + body.width / 2, y: body.y + body.height / 2 }
  const z = (t: number) => base + height * t
  const radius = Math.min(body.width, body.height)
  const seed = seedFromId(id), phase = TAU * seed
  const trunkRadius = Math.max(32, radius * (conifer ? .067 : .077))
  sculptTreeSection(mesh, trunk, pose, { x: 0, y: 0 }, trunkRadius, trunkRadius,
    [{ z: base, radius: 1.55 }, { z: z(.14), radius: .88 }, { z: z(.46), radius: .64 }, { z: z(.80), radius: .36 }], phase, 8, .15, true)
  const spokes = conifer ? (compact ? 8 : 16) : (compact ? 6 : 10)
  const shape = (p: PointMm, rx: number, ry: number, rings: [number, number][], offset: number, scallop: number, tone: number) => {
    const [r, g, b] = crown.color ?? [1, 1, 1]
    sculptTreeSection(mesh, { ...crown, color: [r * tone, g * tone, b * tone] }, pose, p, rx, ry,
      rings.map(([t, radius]) => ({ z: z(t), radius })), phase + offset, spokes, scallop)
  }
  if (conifer) {
    const tiers = compact ? [[.27, .65, .55], [.47, .82, .42], [.65, 1, .29]]
      : [[.25, .56, .55], [.41, .70, .44], [.55, .84, .34], [.68, 1, .24]]
    for (const [i, [low, high, size]] of tiers.entries()) {
      const t = (f: number) => low + (high - low) * f
      shape(center, body.width * size, body.height * size,
        [[low, 0], [t(.09), .73], [t(.23), 1], [t(.43), .77], [t(.72), .40], [high, 0]], i * .71, .19, .88 + i * .05)
    }
    return
  }
  const dome = (p: PointMm, width: number, low: number, high: number, offset: number, tone: number) => {
    const t = (f: number) => low + (high - low) * f
    shape(p, body.width * width, body.height * width, [[low, 0], [t(.17), .76], [t(.49), 1], [t(.79), .78], [high, 0]], offset, .07, tone)
  }
  const spread = 1.20
  dome(center, .36 * spread, .42, 1, 0, 1.02)
  const lobes = compact || seed < .36 ? 3 : 4
  for (let i = 0; i < lobes; i++) {
    const angle = phase + TAU * i / lobes, lift = .026 * Math.sin(angle * 2 + phase)
    dome({ x: center.x + Math.cos(angle) * body.width * .26 * spread, y: center.y + Math.sin(angle) * body.height * .26 * spread },
      (.235 + .025 * Math.cos(angle + phase)) * spread, .42 + lift, .88 + lift, angle, .92 + i * .03)
  }
}
