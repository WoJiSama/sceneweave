import type { FluidBoundarySegment, FluidProfile, FluidSample } from './fluid.js'

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const lerp = (a: number, b: number, t: number) => a * (1 - t) + b * t
function smoothstep(value: number, min: number, max: number) {
  const t = clamp((value - min) / (max - min), 0, 1)
  return t * t * (3 - 2 * t)
}

function bankTransitions(profile: FluidProfile) {
  const joins: { x: number; z: number; a: FluidBoundarySegment; b: FluidBoundarySegment; width: number; ix: number; iz: number }[] = []
  const cellSize = 3.2
  const shore = (segment: FluidBoundarySegment) => segment.visible && segment.kind !== 'open' && segment.kind !== 'seam'
  const segments = profile.boundaries
  for (let i = 0; i < segments.length; i++) {
    const a = segments[i], b = segments[(i + 1) % segments.length]
    if (!shore(a) || !shore(b) || a.bank === b.bank && a.hard === b.hard) continue
    if (Math.hypot(a.endMm.x - b.startMm.x, a.endMm.y - b.startMm.y) > 1) continue
    const x = a.endMm.x / 1000, z = a.endMm.y / 1000
    const width = clamp(Math.max(a.bedReachMm, b.bedReachMm) / 1000 * 0.63, 0.29, 1.27)
    joins.push({ x, z, a, b, width, ix: Math.floor(x / cellSize), iz: Math.floor(z / cellSize) })
  }
  // Index the few material transitions into their neighbouring cells once.
  // Row-major order preserves ties when two transitions overlap.
  const cells = new Map<string, typeof joins>()
  for (const join of joins.sort((a, b) => a.iz - b.iz || a.ix - b.ix)) {
    for (let j = join.iz - 1; j <= join.iz + 1; j++) for (let i = join.ix - 1; i <= join.ix + 1; i++) {
      const key = i + ',' + j
      if (!cells.has(key)) cells.set(key, [])
      cells.get(key)!.push(join)
    }
  }

  return (x: number, z: number, sample: FluidSample) => {
    if (!cells.size || !sample.bankPointMm) return undefined
    const ix = Math.floor(x / cellSize), iz = Math.floor(z / cellSize)
    let nearest: { a: FluidBoundarySegment; b: FluidBoundarySegment; weight: number; influence: number } | undefined
    const candidates = cells.get(ix + ',' + iz)
    if (!candidates) return
    for (const join of candidates) {
      const dx = x - join.x, dz = z - join.z
      const bX = sample.bankPointMm.x / 1000 - join.x, bZ = sample.bankPointMm.y / 1000 - join.z
      if (Math.hypot(bX, bZ) > join.width * 1.25) continue
      const normalX = (join.a.outward.x + join.b.outward.x) * 0.5
      const normalZ = (join.a.outward.y + join.b.outward.y) * 0.5
      const along = dx * -normalZ + dz * normalX
      const offset = Math.max(0, -dx * normalX - dz * normalZ)
      const influence = (1 - smoothstep(Math.abs(along), join.width * 0.55, join.width))
        * smoothstep(offset, 0.018, 0.17)
        * (1 - smoothstep(offset, join.width * 1.22, join.width * 2.12))
      if (influence <= (nearest?.influence ?? 0)) continue
      nearest = { a: join.a, b: join.b, weight: smoothstep(along, -join.width, join.width), influence }
    }
    return nearest
  }
}

export function fluidHeightSampler(profile: FluidProfile, groundHeight: (x: number, z: number) => number, sampleShore = profile.sample) {
  const level = profile.surfaceElevationMm / 1000
  const { erosion } = profile.settings
  const transitionAt = bankTransitions(profile)
  const edgeDepths = new WeakMap<FluidBoundarySegment, number>()
  function bankHeight(x: number, z: number, sample: FluidSample, support: typeof groundHeight) {
    const { bankWidthMm, bedReachMm, bankPointMm, bankHard, bank, depthMm } = sample
    const bed = level - depthMm / 1000
    if (bankHard || !bankPointMm) return bed
    const distance = sample.distanceToBankMm
    if (distance >= bedReachMm) return bed
    const shoulder = Math.max(bankWidthMm, 1) * (bank === 'sand' ? 0.77 : 0.51)
    const tread = clamp(distance / shoulder, 0, 1)
    const rise = tread === 1 ? 0 : Math.max(0.009, support(bankPointMm.x / 1000, bankPointMm.y / 1000) - level)
      * (1 - tread) ** (bank === 'sand' ? 1.14 : 1.58)
    const relief = 0.8 * Math.sin(4.85 * x + 3.53 * z) * Math.sin(4.13 * z - 2.44 * x)
      + 0.38 * Math.sin(11.7 * x + 6.3 * z) * Math.sin(8.8 * z - 3.1 * x)
    const wash = erosion * 0.076 * relief * Math.sin(Math.PI * smoothstep(distance, 0, bedReachMm))
    return bed + rise + wash
  }

  function bedSample(sample: FluidSample, segment: FluidBoundarySegment): FluidSample {
    let edgeDepth = edgeDepths.get(segment)
    if (edgeDepth === undefined) {
      edgeDepth = profile.sampleBoundary(segment, 0.5).depthMm
      edgeDepths.set(segment, edgeDepth)
    }
    const depthMm = lerp(edgeDepth, profile.settings.depthMm, smoothstep(sample.distanceToBankMm, 0, Math.max(segment.bedReachMm, 1)))
    return { ...sample, bank: segment.bank, bankHard: segment.hard, bankWidthMm: segment.bankWidthMm, bedReachMm: segment.bedReachMm,
      wetWidthMm: segment.wetWidthMm, depthMm }
  }

  function bedHeight(x: number, z: number, sample: FluidSample, join: ReturnType<typeof transitionAt>, support = groundHeight) {
    const y = bankHeight(x, z, sample, support)
    if (!join) return y
    const a = bankHeight(x, z, bedSample(sample, join.a), support), b = bankHeight(x, z, bedSample(sample, join.b), support)
    return lerp(y, lerp(a, b, join.weight), join.influence)
  }
  function heightAt(x: number, z: number, sample = sampleShore(x * 1000, z * 1000)) {
    return bedHeight(x, z, sample, transitionAt(x, z, sample))
  }
  return { level, heightAt, transitionAt, bedSample, bedHeight, groundHeight }
}

export type FluidHeightSampler = ReturnType<typeof fluidHeightSampler>
