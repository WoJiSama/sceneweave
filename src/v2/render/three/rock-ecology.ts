import * as THREE from 'three'
import {
  distancePointToSegmentMm, pointInResolvedMask, type AudienceSceneV2, type PointMm, type WorldViewV2,
} from '@sceneweave/core'
import type { EdgeRunoffV3, RockContactFieldV3 } from '@sceneweave/terrain'
import type { ResourceTracker } from './resource-tracker.js'

export const MAX_ROCK_ECOLOGY_RUNOFFS = 96
const perClass = MAX_ROCK_ECOLOGY_RUNOFFS / 3

export interface RockEcologyUniforms {
  /** Vec4[MAX_ROCK_ECOLOGY_RUNOFFS]: (centerX_m, centerZ_m, crownElev_m, radius_m) */
  readonly swRockEcoPos: { value: THREE.Vector4[] }
  /** (reach_m, intensity, range 0=lush/1=hardy/2=spray, active 0=off/1=on/2=dry spray/3=coastal spray) */
  readonly swRockEcoMeta: { value: THREE.Vector4[] }
  /** Counts (total, lush, dry, coastal). Dry occupies the first slots of the shared hardy range. */
  readonly swRockEcoFlags: { value: THREE.Vector4 }
  /** Vec3: dominant moss linear tint */
  readonly swRockEcoTint: { value: THREE.Vector3 }
}

interface Binding {
  readonly scene?: AudienceSceneV2
  readonly runoffs: readonly EdgeRunoffV3[]
  uniforms?: RockEcologyUniforms
}

// Use the same immutable projection identity as the atlas, including across undo/redo.
const bindings = new WeakMap<ResourceTracker, WeakMap<WorldViewV2, Binding & Projection>>()
const empty: readonly EdgeRunoffV3[] = Object.freeze([])

type Projection = Pick<RockContactFieldV3, 'sourceId' | 'floorId' | 'audience'>
export function matchesRockProjection(field: Projection, view: WorldViewV2) {
  return field.sourceId === view.sourceId && field.floorId === view.floor.id && field.audience === view.audience
}

function projectionBinding(tracker: ResourceTracker, view: WorldViewV2) {
  const binding = bindings.get(tracker)?.get(view)
  if (binding && matchesRockProjection(binding, view)) return binding
}

function setBinding(tracker: ResourceTracker, view: WorldViewV2, binding: Binding) {
  let floors = bindings.get(tracker)
  if (!floors) {
    bindings.set(tracker, floors = new WeakMap())
    tracker.onDispose(() => bindings.delete(tracker))
  }
  floors.set(view, { ...binding, sourceId: view.sourceId, floorId: view.floor.id, audience: view.audience })
}

/** The whole falling column must be public, including the fade above the crown.
 * A circle touching either side of a mask boundary is conservatively excluded. */
function publicFootprint(view: WorldViewV2, scene?: AudienceSceneV2) {
  if (view.audience !== 'player') return
  const floors = scene ? [...scene.floors, view] : [view]
  const masks = new Set(floors.flatMap(f => f.privacyMasks))
  const volumes = new Set([...(scene?.privacyVolumes ?? []), ...floors.flatMap(f => f.privacyVolumes ?? [])])
  const regions = [
    ...Array.from(masks, mask => ({ mask, low: -Infinity, high: Infinity })),
    ...Array.from(volumes, mask => ({ mask, low: mask.bottomElevationMm, high: mask.topElevationMm })),
  ]
  if (!regions.length) return
  return (centerMm: PointMm, radiusMm: number, crownElevationMm: number, reachMm: number) => {
    for (const { mask, low, high } of regions) {
      if (crownElevationMm + 180 < low || crownElevationMm - reachMm > high) continue
      if (pointInResolvedMask(mask, centerMm)) return false
      for (const ring of [mask.outerMm, ...mask.holesMm]) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          if (distancePointToSegmentMm(centerMm, ring[j], ring[i]).distMm <= radiusMm) return false
        }
      }
    }
    return true
  }
}

function group(r: EdgeRunoffV3) {
  return r.activeSpray === true ? 2 : r.ecologyClass === 'lush' ? 0 : 1
}

function selectRunoffs(list: EdgeRunoffV3[]) {
  const cascade = (r: EdgeRunoffV3) => Number(r.sourceKind === 'cascade')
  list.sort((a, b) => cascade(b) - cascade(a) || b.intensity - a.intensity || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  if (list.length <= perClass || !list.some(r => r.hostId !== undefined)) return list.slice(0, perClass)

  // Take each host's first candidate before its second, counting the heads
  // already reserved for that host. Stable ties retain intensity/id order.
  const counts = new Map<EdgeRunoffV3['hostId'], number>()
  const ranked = list.map(r => {
    const round = counts.get(r.hostId) ?? 0
    counts.set(r.hostId, round + 1)
    return { runoff: r, round, priority: cascade(r) }
  })
  ranked.sort((a, b) => b.priority - a.priority || a.round - b.round)
  return ranked.slice(0, perClass).map(item => item.runoff)
}

/** Register this projection's accepted pockets and verified spray before mounting its contact array. */
export function registerRockEcologyRunoffs(tracker: ResourceTracker, view: WorldViewV2,
  runoffs: readonly EdgeRunoffV3[], scene?: AudienceSceneV2): void {
  if (tracker.isDisposed() || tracker.staticScene || !runoffs.length || view.floor.terrainDomain === 'none' ||
    view.audience === 'player' && view.floor.visibility === 'gm') {
    bindings.get(tracker)?.delete(view)
    return
  }
  const current = projectionBinding(tracker, view)
  if (current?.runoffs === runoffs && current.scene === scene) return
  if (scene && (scene.sourceId !== view.sourceId || scene.audience !== view.audience ||
    !scene.floors.some(f => f.floor.id === view.floor.id) ||
    scene.floors.some(f => f.sourceId !== view.sourceId || f.audience !== view.audience))) {
    throw new Error('岩面径流与工程、楼层或受众不符。')
  }
  const visible = publicFootprint(view, scene)
  const groups: EdgeRunoffV3[][] = [[], [], []]
  for (const r of runoffs) {
    if (!(r.radiusMm > 0 && r.reachMm > 0 && r.intensity > 0)) continue
    if (!visible || visible(r.centerMm, r.radiusMm, r.crownElevationMm, r.reachMm)) groups[group(r)].push(r)
  }
  const selected = groups.flatMap((list, index) => {
    const chosen = selectRunoffs(list)
    if (index === 1) chosen.sort((a, b) => +(a.ecologyClass === 'coastal') - +(b.ecologyClass === 'coastal'))
    return chosen
  })
  const snapshot = selected.map(r => Object.freeze({ ...r, centerMm: Object.freeze({ ...r.centerMm }),
    mossRgb: Object.freeze([...r.mossRgb] as const) }))
  setBinding(tracker, view, { scene, runoffs: Object.freeze(snapshot) })
}

export function getRockEcologyRunoffs(tracker: ResourceTracker, view: WorldViewV2): readonly EdgeRunoffV3[] {
  return projectionBinding(tracker, view)?.runoffs ?? empty
}

export function rockEcologyUniforms(tracker: ResourceTracker, view: WorldViewV2): RockEcologyUniforms {
  const binding: Binding = projectionBinding(tracker, view) ?? { runoffs: empty }
  if (binding.uniforms) return binding.uniforms
  const table = () => Array.from({ length: MAX_ROCK_ECOLOGY_RUNOFFS }, () => new THREE.Vector4(0, 0, 0, 0))
  const pos = table(), meta = table(), next = [0, perClass, 2 * perClass]
  const flags = new THREE.Vector4(binding.runoffs.length, 0, 0, 0)
  const tint = new THREE.Vector3()
  let weight = 0
  for (const r of binding.runoffs) {
    const code = group(r), i = next[code]++
    pos[i].set(r.centerMm.x / 1000, r.centerMm.y / 1000, r.crownElevationMm / 1000, r.radiusMm / 1000)
    // Spray has its own slot range, but must retain the host's biome.
    const active = code !== 2 || r.ecologyClass === 'lush' ? 1 : r.ecologyClass === 'dry' ? 2 : 3
    meta[i].set(r.reachMm / 1000, Math.min(1, r.intensity), code, active)
    if (code === 1) {
      if (r.ecologyClass === 'dry') flags.z++
      else flags.w++
    } else if (r.ecologyClass === 'lush') {
      if (code === 0) flags.y++
      tint.addScaledVector(new THREE.Vector3(...r.mossRgb), r.intensity)
      weight += r.intensity
    }
  }
  if (weight) tint.divideScalar(weight)
  else tint.set(.18, .28, .12)
  binding.uniforms = {
    swRockEcoPos: { value: pos }, swRockEcoMeta: { value: meta },
    swRockEcoFlags: { value: flags }, swRockEcoTint: { value: tint },
  }
  if (!tracker.isDisposed() && !tracker.staticScene) setBinding(tracker, view, binding)
  return binding.uniforms
}

/** Rasterize one occupied row at a time. The winning strength is a double
 * just like the original comparison, and ties keep the earlier table slot. */
export function encodeEcologyContactPixels(upload: Uint8Array,
  { boundsMm, width, height }: Pick<RockContactFieldV3, 'boundsMm' | 'width' | 'height'>,
  tracker: ResourceTracker, view: WorldViewV2) {
  const uniforms = rockEcologyUniforms(tracker, view)
  const pos = uniforms.swRockEcoPos.value, meta = uniforms.swRockEcoMeta.value
  const x0 = boundsMm.x / 1000, z0 = boundsMm.y / 1000
  const dx = boundsMm.width / (1000 * width), dz = boundsMm.height / (1000 * height)
  const visible = publicFootprint(view, projectionBinding(tracker, view)?.scene)
  const cellRadiusMm = Math.ceil(500 * Math.hypot(dx, dz))
  // Rank by influence at the texel centre. If no disk covers the centre,
  // use peak influence on its boundary so sub-texel pockets still render.
  const rows: { i: number; left: number; right: number; nearMask: boolean }[][] = []
  let first = height, last = 0
  for (let i = 0; i < pos.length; i++) {
    if (!meta[i].w) continue
    const p = pos[i]
    // The nearest texel can extend beyond the physical disk. Reject touched
    // mask cells even if the shader would already fade out at those points.
    const nearMask = visible && !visible({ x: p.x * 1000, y: p.y * 1000 }, p.w * 1000 + 2 * cellRadiusMm,
      p.z * 1000, meta[i].x * 1000)
    const left = Math.max(0, Math.floor((p.x - p.w - x0) / dx)), right = Math.min(width, Math.ceil((p.x + p.w - x0) / dx))
    const top = Math.max(0, Math.floor((p.y - p.w - z0) / dz)), bottom = Math.min(height, Math.ceil((p.y + p.w - z0) / dz))
    if (left >= right || top >= bottom) continue
    const disk = { i, left, right, nearMask: !!nearMask }
    first = Math.min(first, top)
    last = Math.max(last, bottom)
    for (let row = top; row < bottom; row++) (rows[row] ??= []).push(disk)
  }
  if (first >= last) return
  const strength = new Float64Array(width)
  for (let row = first; row < last; row++) {
    const disks = rows[row]
    if (!disks) continue
    const z = z0 + (row + .5) * dz
    strength.fill(0)
    for (const { i, left, right, nearMask } of disks) {
      const p = pos[i], q = i + 1, r2 = p.w * p.w
      const v = Math.abs(z - p.y), edgeZ = Math.max(0, v - dz * .5) ** 2
      for (let col = left; col < right; col++) {
        const x = x0 + (col + .5) * dx, u = Math.abs(x - p.x), d2 = u * u + v * v
        const score = d2 < r2 ? 1 + meta[i].y * (1 - THREE.MathUtils.smoothstep(d2, 0, r2))
          : meta[i].y * (1 - THREE.MathUtils.smoothstep(Math.max(0, u - dx * .5) ** 2 + edgeZ, 0, r2))
        if (score <= strength[col]) continue
        if (nearMask && visible && !visible({ x: x * 1000, y: z * 1000 }, cellRadiusMm, p.z * 1000, meta[i].x * 1000)) continue
        strength[col] = score
        const k = 4 * (row * width + col) + 3
        upload[k] = upload[k] >= 128 ? 255 - q : q
      }
    }
  }
}
