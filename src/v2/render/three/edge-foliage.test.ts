import { readFileSync } from 'node:fs'
import { strFromU8, unzipSync } from 'fflate'
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterSceneForAudience, filterWorldForAudience, parseWorldBlueprint } from '@sceneweave/core'
import { prepareSpatialScene } from '@sceneweave/terrain'
import type {
  EdgeCascadeV3, EdgeEcologyClass, EdgeEcologyPlanV3, EdgePaletteV3, EdgePocketV3,
} from '@sceneweave/terrain'
import type { ThreeThemePack } from './architecture.js'
import { bindRockMassScene } from './rock-mass-render.js'
import { buildTerrain } from './terrain.js'
import { edgeEcologyUniforms, setEdgeEcologyFrame } from './edge-ecology-frame.js'
import { mountEdgeEcology, type EdgeEcologyMountResult } from './edge-foliage.js'
import { collectRockCustomTextures, rockPbrGpuBytes, rockPbrGpuBytesForTrackers } from './rock-pbr.js'
import { ResourceTracker } from './resource-tracker.js'

const view = filterWorldForAudience(createBlankWorld(), 'player')
const palette: EdgePaletteV3 = {
  soilRgb: [.075, .038, .022], innerFoliageRgb: [.039, .13, .082], mainFoliageRgb: [.11, .34, .094],
  tipFoliageRgb: [.34, .53, .13], mossRgb: [.145, .24, .079],
}
const outward = { x: 0, y: 1 }, tangent = { x: 1, y: 0 }
const hostId = 'rim'
const boundsMm = { minX: 0, minY: 0, minElevationMm: 0, maxX: 8000, maxY: 8000, maxElevationMm: 12000 }

function pocket(seed = 41, ecologyClass: EdgeEcologyClass = 'lush'): EdgePocketV3 {
  const lush = ecologyClass === 'lush'
  const sections = Array.from({ length: lush ? 9 : 5 }, (_, i) => ({
    pointMm: { x: 1500 + 395 * i, y: 2000 + i * i * 4, elevationMm: 9000 + i % 3 * 42 },
    outward, tangent, spillMm: 370 + 60 * (i % 3), thicknessMm: 310 - 18 * i,
    crownLiftMm: 209 - 9 * i, rockOutMm: 237 + i * 23,
  }))
  const widthMm = (sections.length - 1) * 395
  return {
    id: 'p' + seed, hostId, seed, ecologyClass, hostKind: 'floating-island', widthMm, arcLengthMm: widthMm,
    arcStartMm: seed * 5000, lushness: .81, moisture: .6, palette, sections, boundsMm,
    shrubs: Array.from({ length: lush ? 2 : 1 }, (_, i) => ({
      id: 's' + i, seed: seed * 2 + i, positionMm: sections[2 + i * 4].pointMm, outward,
      radiusMm: lush ? 540 : 270, heightMm: lush ? 880 : 400, leanOutMm: 90, maxSwayMm: 26, ecologyClass,
    })),
  }
}

function cascade(seed = 41): EdgeCascadeV3 {
  return {
    id: 'c' + seed, hostId, pocketId: 'p' + seed, seed, ecologyClass: 'lush', widthMm: 3160,
    lengthMm: 6000, depthMm: 840, palette, boundsMm,
    branches: Array.from({ length: 4 }, (_, i) => ({
      id: 'b' + i, seed: seed * 4 + i, primary: !i, lengthMm: 6000 - i * 540, leafVariant: (i % 4) as 0 | 1 | 2 | 3,
      stations: Array.from({ length: 13 }, (_, j) => {
        const u = j / 12, taper = 1 - .95 * u ** 1.4
        return {
          u, tangent, outward, positionMm: {
            x: 1920 + 770 * i + j * (i - 2) * 9, y: 2420 + Math.round(920 * (1 - Math.exp(-j))),
            elevationMm: 9000 - (500 - 45 * i) * j,
          },
          stemRadiusMm: 36 - 2 * j, halfWidthMm: Math.round(540 * taper),
          depthMm: Math.round(840 * taper), safeSwayMm: j * 10,
        }
      }),
    })),
  }
}

function plan(pockets = [pocket()], cascades = [cascade()]): EdgeEcologyPlanV3 {
  return {
    audience: view.audience, floorId: view.floor.id, sourceId: view.sourceId, pockets, cascades,
    runoffs: [], needsBotanicalAtlas: cascades.length > 0, signature: 'fixture', rejectedCount: 0,
  }
}

const trackers: ResourceTracker[] = []
function owner() {
  const tracker = new ResourceTracker()
  trackers.push(tracker)
  return tracker
}
afterEach(() => {
  for (const tracker of trackers.splice(0)) tracker.disposeAll()
  vi.restoreAllMocks()
})

type Mesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
function meshes(res: EdgeEcologyMountResult) {
  return res.group!.children as Mesh[]
}

function mount(source: EdgeEcologyPlanV3, tracker = owner(), quality: 'high' | 'balanced' = 'high', exportStatic = false) {
  return mountEdgeEcology(new THREE.Group(), source, view, tracker, quality, { exportStatic })
}

function frame(tracker: ResourceTracker, mesh: Mesh, detailScale: number, fast = false, shadow = false) {
  setEdgeEcologyFrame(tracker, { quality: 'high', purpose: 'viewport', detailScale, fast,
    windStrength: .7, windDirX: .6, windDirZ: .8, elapsedSeconds: 3.2 })
  const camera = new THREE.Camera(), renderer = {} as THREE.WebGLRenderer
  if (shadow) mesh.onBeforeShadow(renderer, new THREE.Scene(), camera, camera, mesh.geometry, mesh.customDepthMaterial!, new THREE.Group())
  else mesh.onBeforeRender(renderer, new THREE.Scene(), camera, mesh.geometry, mesh.material, new THREE.Group())
  expect(mesh.geometry.drawRange.start).toBe(0)
  return mesh.geometry.drawRange.count / 3
}

// A complete shoot maps one cell, beginning at the bottom gutter. Count
// connected strips in the live draw range, independent of tessellation.
function sprays(mesh: Mesh) {
  const { attributes: { uv, position, aEcoWind: wind }, index, drawRange } = mesh.geometry
  const visible = new Set(index!.array.slice(0, drawRange.count))
  const starts: number[] = []
  for (let i = 0; i < uv.count; i += 3) {
    if (uv.getY(i) % .5 === 14 / 512) starts.push(i)
  }
  return starts.map((start, i) => {
    const end = (starts[i + 1] ?? uv.count) - 1
    let length = 0
    for (let j = start + 1; j <= end; j += 3) {
      if (j > start + 1) length += new THREE.Vector3().fromBufferAttribute(position, j)
        .distanceTo(new THREE.Vector3().fromBufferAttribute(position, j - 3)) * 1000
      for (const k of [j - 1, j, j + 1]) if (visible.has(k) !== visible.has(start)) throw new Error('Partial shoot')
    }
    expect(uv.getY(end) % .5).toBe(242 / 512)
    return { start: wind.getY(start), end: wind.getY(end), length, visible: visible.has(start),
      variant: Math.floor(uv.getX(start) * 2) + 2 * Math.floor(uv.getY(start) * 2) }
  })
}

function checkGeometry(g: THREE.BufferGeometry, closed = false) {
  const n = g.getAttribute('normal'), pos = g.getAttribute('position'), tri = g.index!.array
  for (const attr of Object.values(g.attributes)) {
    expect(attr.count).toBe(pos.count)
    expect(attr.array.every(Number.isFinite)).toBe(true)
  }
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  let error = 0, minArea = Infinity
  for (let i = 0; i < n.count; i++) error = Math.max(error, Math.abs(a.fromBufferAttribute(n, i).length() - 1))
  expect(error).toBeLessThan(1e-5)
  const edges = new Set<string>()
  for (let i = 0; i < tri.length; i += 3) {
    const x = tri[i], y = tri[i + 1], z = tri[i + 2]
    a.fromBufferAttribute(pos, x)
    b.fromBufferAttribute(pos, y)
    c.fromBufferAttribute(pos, z)
    minArea = Math.min(minArea, b.sub(a).cross(c.sub(a)).lengthSq())
    if (closed) for (const [from, to] of [[x, y], [y, z], [z, x]]) edges.add(from + '/' + to)
  }
  expect(minArea).toBeGreaterThan(1e-18)
  if (closed) {
    expect(edges.size).toBe(tri.length)
    expect([...edges].every(edge => edges.has(edge.split('/').reverse().join('/')))).toBe(true)
  }
}

describe('edge ecology realization', () => {
  it('fails closed for other projections and never leases pixels for an empty, opaque or cutout-free plan', () => {
    const tracker = owner(), lease = vi.spyOn(tracker, 'trackSharedTexture')
    for (const source of [plan([], []), { ...plan(), sourceId: 'other' }, { ...plan(), floorId: 'other' },
      { ...plan(), audience: 'gm' as const }, plan([], [{ ...cascade(), branches: [] }])]) {
      expect(mount(source, tracker)).toMatchObject({
        group: undefined, usesBotanicalAtlas: false, drawCalls: 0, foliageTriangles: 0, opaqueTriangles: 0, hasWindMotion: false,
      })
      expect(tracker.getStats()).toEqual({ materials: 0, geometries: 0, textures: 0 })
    }
    for (const source of [{ ...plan(), needsBotanicalAtlas: false }, { ...plan([{ ...pocket(), shrubs: [] }], []), needsBotanicalAtlas: true }]) {
      const result = mount(source, tracker)
      expect(result).toMatchObject({ drawCalls: 1, usesBotanicalAtlas: false, foliageTriangles: 0 })
      expect(meshes(result)[0].material.map).toBeNull()
    }
    expect(collectRockCustomTextures(tracker)).toEqual([])
    expect(lease).not.toHaveBeenCalled()
  })

  it('closes both ends, grounds every turf seam and separates soil from the raised crown for either rim direction', () => {
    const { sections } = pocket()
    for (const knots of [sections, sections.slice(0, 2), [...sections].reverse()]) {
      const source = plan([{ ...pocket(), sections: knots, shrubs: [] }], [])
      const result = mount(source)
      const [mesh] = meshes(result)
      expect(mesh.material).toMatchObject({ roughness: .9, vertexColors: true, map: null, side: THREE.FrontSide })
      expect(result.hasWindMotion).toBe(false)
      checkGeometry(mesh.geometry, true)
      const { position, normal, color, aEcoWind } = mesh.geometry.attributes
      expect(aEcoWind.array.every(value => value === 0)).toBe(true)
      const c = new THREE.Vector3()
      for (const { pointMm: p } of knots) {
        const at = Array.from({ length: position.count }, (_, i) => i).filter(i => Math.abs(position.getX(i) * 1000 - p.x) < .01)
        const match = (i: number, rgb: readonly number[]) => c.fromBufferAttribute(color, i).distanceTo(new THREE.Vector3(...rgb)) < .0001
        expect(at.some(i => match(i, palette.mainFoliageRgb) && position.getY(i) * 1000 > p.elevationMm && normal.getY(i) > 0)).toBe(true)
        expect(at.some(i => match(i, palette.soilRgb) && position.getY(i) * 1000 < p.elevationMm && normal.getY(i) < 0)).toBe(true)
        expect(at.some(i => position.getZ(i) * 1000 < p.y && position.getY(i) * 1000 < p.elevationMm)).toBe(true)
      }
    }
  })

  it('keeps opaque volumes and broad folded fronds on every branch through shadow-first and fast frames', () => {
    const tracker = owner(), source = plan(), before = structuredClone(source)
    const result = mount(source, tracker)
    expect(source).toEqual(before)
    expect(result).toMatchObject({ drawCalls: 2, usesBotanicalAtlas: true, maxSwayMm: 120, hasWindMotion: true })
    expect(result.group!.name).toBe('edge-ecology')
    expect(result.group!.userData.edgeEcology).toBe(true)
    expect(meshes(result).map(m => m.name)).toEqual(['edge-ecology-opaque', 'edge-ecology-foliage'])
    const [opaque, leaves] = meshes(result)
    const wood = opaque.geometry.getAttribute('aEcoWind')
    for (const mesh of [leaves, opaque]) {
      const { geometry: g, material: mat } = mesh
      const cutout = !!mat.map
      checkGeometry(g, !cutout)
      expect(mesh.castShadow && mesh.receiveShadow).toBe(true)
      expect(mat).toMatchObject({ transparent: false, depthWrite: true, vertexColors: true,
        roughness: cutout ? .78 : .88, alphaTest: cutout ? .45 : 0, side: cutout ? THREE.DoubleSide : THREE.FrontSide })
      const index = g.index!, original = index.array.slice(), wind = g.getAttribute('aEcoWind')
      expect(wind.itemSize).toBe(4)
      const counts = [1, .85, .7, .55, .4].map(x => frame(tracker, mesh, x))
      expect(counts[0]).toBe(index.count / 3)
      expect(counts.every((count, i) => !i || count < counts[i - 1])).toBe(true)
      expect(counts[4]).toBeGreaterThanOrEqual(.45 * counts[0])
      expect(frame(tracker, mesh, 1, false, true)).toBe(counts[0])
      expect(frame(tracker, mesh, 1, true, true)).toBe(counts[4])
      expect(frame(tracker, mesh, 1, true)).toBe(counts[4])
      const phases = new Set<number>(), depth: number[] = [], z: number[] = []
      for (const k of original.slice(0, counts[4] * 3)) {
        if (wind.getY(k) === 1 && wind.getZ(k) > .10) phases.add(wind.getX(k))
        if (g.attributes.position.getY(k) < 8.65 && g.attributes.position.getY(k) > 7.5) {
          depth.push(wind.getW(k))
          z.push(g.attributes.position.getZ(k))
        }
      }
      if (cutout) {
        expect(phases.size).toBe(4)
        for (const phase of phases) {
          const vertices = Array.from({ length: wood.count }, (_, i) => i).filter(i => wood.getX(i) === phase)
          const end = Math.max(...vertices.map(i => wood.getY(i)))
          expect(end).toBeGreaterThanOrEqual(.65)
          expect(end).toBeLessThan(.78)
          const tips = vertices.filter(i => wood.getY(i) === end)
          expect(tips).toHaveLength(1)
          const incident = opaque.geometry.index!.array.filter(i => i === tips[0])
          expect(incident.length).toBeGreaterThanOrEqual(3)
        }
      } else expect(phases.size).toBe(0)
      expect(Math.max(...depth) - Math.min(...depth)).toBeGreaterThan(.5)
      expect(Math.max(...z) - Math.min(...z)).toBeGreaterThan(.3)
      expect(frame(tracker, mesh, 1)).toBe(counts[0])
      expect(index.array).toEqual(original)
      expect(index.version).toBe(0)
    }
  })

  it('rolls the green hem down to the planned drape, with a recessed soil ledge and a deep legacy fallback', () => {
    const p = pocket()
    const planned = p.sections.map((s, i) => ({ ...s, drapeMm: i === 4 ? 710 : 300 + i * 21, undercutMm: 120 }))
    for (const sections of [p.sections, planned]) {
      const [mesh] = meshes(mount(plan([{ ...p, shrubs: [], sections }], [])))
      checkGeometry(mesh.geometry, true)
      const { position, color } = mesh.geometry.attributes
      let undercuts = 0
      const drops = sections.map(({ pointMm: anchor, thicknessMm }, j) => {
        const vertices = Array.from({ length: position.count }, (_, i) => i)
          .filter(i => Math.abs(position.getX(i) * 1000 - anchor.x) < .01)
        const green = vertices.filter(i => color.getY(i) > color.getX(i) && color.getY(i) > color.getZ(i))
        const lowest = (indices: number[]) => indices.reduce((a, b) => position.getY(a) < position.getY(b) ? a : b)
        const hem = lowest(green), soil = lowest(vertices)
        const drop = (i: number) => anchor.elevationMm - position.getY(i) * 1000
        if (j > 0 && j < sections.length - 1) {
          const target = sections === planned ? planned[j].drapeMm : THREE.MathUtils.clamp(thicknessMm * 1.9, 250, 480)
          expect(drop(hem)).toBeCloseTo(target, 1)
          if (drop(soil) - drop(hem) > 59) {
            expect(position.getZ(soil)).toBeLessThan(position.getZ(hem))
            expect(color.getY(soil)).toBeLessThan(color.getY(hem))
            undercuts++
          }
        }
        return drop(hem)
      })
      expect(undercuts).toBeGreaterThan(0)
      expect(drops.sort((a, b) => a - b)[Math.floor(drops.length / 2)]).toBeGreaterThanOrEqual(220)
    }
  })

  it('shares one cutout batch across lush shrubs and cascades, retaining the opaque-only hardy profiles', () => {
    for (const quality of ['high', 'balanced'] as const) {
      const tracker = owner(), p = pocket()
      const render = (pockets: EdgePocketV3[], cascades: EdgeCascadeV3[]) =>
        mount({ ...plan(pockets, cascades), needsBotanicalAtlas: true }, tracker, quality)
      let shrubTriangles = 0
      for (const shrub of p.shrubs) {
        const result = render([{ ...p, shrubs: [shrub] }], [])
        expect(result.drawCalls).toBe(2)
        const [solid, leaves] = meshes(result)
        checkGeometry(solid.geometry, true)
        checkGeometry(leaves.geometry)
        const cards = sprays(leaves)
        expect(cards.length).toBeGreaterThanOrEqual(4)
        expect(cards.length).toBeLessThanOrEqual(8)
        expect(cards.some(c => c.variant === 2)).toBe(true)
        expect(cards.every(c => c.end === 1)).toBe(true)
        const depth = leaves.customDepthMaterial as THREE.MeshDepthMaterial
        expect(depth.map).toBe(leaves.material.map)
        expect(depth.alphaTest).toBe(.45)
        shrubTriangles += result.foliageTriangles
      }
      const hanging = render([], [cascade()]), mixed = render([p], [cascade()])
      expect(mixed.drawCalls).toBe(2)
      expect(mixed.foliageTriangles).toBe(hanging.foliageTriangles + shrubTriangles)
      expect(collectRockCustomTextures(tracker)).toEqual([meshes(mixed)[1].material.map])
      for (const kind of ['dry', 'coastal'] as const) {
        expect(render([pocket(11, kind)], [])).toMatchObject({ drawCalls: 1, foliageTriangles: 0, usesBotanicalAtlas: false })
      }
    }
  })

  it('clamps the crown sway of each shrub and preserves its forks and angular mass without a map', () => {
    for (const kind of ['dry', 'lush', 'coastal'] as const) {
      const p = pocket(11, kind)
      const result = mount(plan([{ ...p, shrubs: [{ ...p.shrubs[0], maxSwayMm: 9 }] }], []))
      expect(result).toMatchObject({ drawCalls: 1, maxSwayMm: 9, hasWindMotion: true, usesBotanicalAtlas: false })
      const [opaque] = meshes(result)
      checkGeometry(opaque.geometry, true)
      const { aEcoWind: wind, position } = opaque.geometry.attributes
      const tips = Array.from({ length: wind.count }, (_, i) => i).filter(i => wind.getY(i) === 1)
      expect(tips.length).toBeGreaterThanOrEqual(3)
      expect(tips.every(i => wind.getZ(i) <= .00901)).toBe(true)
      const shrub = p.shrubs[0]
      const height = Math.max(...tips.map(i => position.getY(i) * 1000)) - shrub.positionMm.elevationMm
      expect(height / shrub.heightMm).toBeCloseTo(kind === 'coastal' ? .71 : 1, 4)
    }
  })

  it('keeps only the closed wood beyond each compact crown and follows every exposed bend', () => {
    const c = cascade()
    for (const b of c.branches) {
      const exposedStartU = .065
      const branch = { ...b, exposedStartU }
      const [solid, leaf] = meshes(mount(plan([], [{ ...c, branches: [branch] }])))
      checkGeometry(solid.geometry, true)
      checkGeometry(leaf.geometry)
      const { aEcoWind: wood } = solid.geometry.attributes
      const apex = Math.max(...Array.from({ length: wood.count }, (_, i) => wood.getY(i)))
      expect(apex).toBeGreaterThanOrEqual(.65)
      expect(apex).toBeLessThanOrEqual(.76)
      const neighbours = Array.from({ length: wood.count }, () => new Set<number>())
      const index = solid.geometry.index!.array
      for (let i = 0; i < index.length; i += 3) {
        const [a, b, c] = index.slice(i, i + 3)
        neighbours[a].add(b)
        neighbours[b].add(c)
        neighbours[c].add(a)
      }
      const tip = neighbours.findIndex((_, i) => wood.getY(i) === apex)
      expect(neighbours[tip].size).toBe(b.primary ? 5 : 3)
      // Follow the closed component of the apex. No other opaque solid
      // may extend down the branch, even if it is extremely thin.
      const vertices = new Set([tip])
      for (const i of vertices) for (const j of neighbours[i]) vertices.add(j)
      expect(vertices.size).toBeLessThan(wood.count)
      for (const mesh of [solid, leaf]) {
        const { aEcoWind: wind, position } = mesh.geometry.attributes
        for (let i = 0; i < wind.count; i++) {
          const u = wind.getY(i)
          expect(u).toBeGreaterThanOrEqual(exposedStartU - 1e-6)
          const k = b.stations.findIndex(s => s.u >= u)
          const a = b.stations[k - 1], z = b.stations[k]
          const mix = (x: number, y: number) => THREE.MathUtils.lerp(x, y, (u - a.u) / (z.u - a.u))
          const dx = position.getX(i) * 1000 - mix(a.positionMm.x, z.positionMm.x)
          const dy = position.getZ(i) * 1000 - mix(a.positionMm.y, z.positionMm.y)
          const dz = position.getY(i) * 1000 - mix(a.positionMm.elevationMm, z.positionMm.elevationMm)
          expect(wind.getZ(i) * 1000).toBeLessThanOrEqual(mix(a.safeSwayMm, z.safeSwayMm) + .01)
          if (mesh === solid && vertices.has(i)) {
            expect(Math.hypot(dx, dy, dz)).toBeLessThanOrEqual(Math.min(b.primary ? 26 : 18, mix(a.stemRadiusMm, z.stemRadiusMm)) + .01)
          } else {
            expect(Math.abs(dx)).toBeLessThanOrEqual(mix(a.halfWidthMm, z.halfWidthMm) + .01)
            expect(Math.abs(dy)).toBeLessThanOrEqual(mix(a.depthMm, z.depthMm) / 2 + .01)
            expect(Math.abs(dz)).toBeLessThan(.01)
            if (mesh === solid) expect(u).toBeLessThanOrEqual(Math.min(.22, exposedStartU + .18 * (1 - exposedStartU)))
          }
        }
      }
    }
  })

  it('spaces whole physical shoots on the 3D arc and keeps a supported, split fork on every Fast branch', () => {
    const c = cascade(), tracker = owner()
    for (const quality of ['high', 'balanced'] as const) for (const b of c.branches) {
      // Include an uphill buried connector, then a steep outward turn.
      // A vertical drop, nominal branch length or u-based layout will fail.
      const stations = b.stations.map((s, i) => ({ ...s, positionMm: {
        ...s.positionMm, elevationMm: i ? 9000 - 400 * i : 8500, y: 2000 + Math.min(i, 4) * 630,
      } }))
      const branch = { ...b, stations, exposedStartU: stations[1].u }
      const result = mount(plan([], [{ ...c, branches: [branch] }]), tracker, quality)
      const leaf = meshes(result)[1]
      expect(frame(tracker, leaf, 1, true)).toBeGreaterThanOrEqual(.45 * result.foliageTriangles)
      const cards = sprays(leaf)
      expect(cards.filter(card => card.visible).length).toBeGreaterThanOrEqual(.45 * cards.length)
      expect(cards[0].start).toBeCloseTo(branch.exposedStartU)
      const drift = stations[1].positionMm.x - stations[0].positionMm.x
      const mm = (u: number) => Math.min(3, 12 * u - 1) * Math.hypot(400, 630, drift)
        + Math.max(0, 12 * u - 4) * Math.hypot(400, drift)
      const groups = [0]
      let far = 0
      for (const [i, card] of cards.entries()) {
        for (const length of [card.length, mm(card.end) - mm(card.start)]) {
          expect(length).toBeGreaterThanOrEqual(449.99)
          expect(length).toBeLessThanOrEqual(950.01)
        }
        if (i) {
          const step = mm(card.start) - mm(cards[i - 1].start)
          expect(step).toBeGreaterThanOrEqual(319.99)
          expect(step).toBeLessThanOrEqual(650.01)
          if (mm(card.start) - far > 50) groups.push(0)
        }
        groups[groups.length - 1]++
        far = Math.max(far, mm(card.end))
      }
      expect(groups.length).toBeGreaterThan(1)
      expect(groups.every(size => size >= 2 && size <= 4)).toBe(true)
      const [broad, split] = cards.slice(-2)
      expect(broad.visible && split.visible).toBe(true)
      expect(broad.variant).toBeLessThan(3)
      expect(broad.end).toBe(1)
      expect(split.variant).toBe(3)
      expect(split.end).toBeLessThan(broad.end)
      expect(split.length).toBeLessThan(broad.length)
    }
  })

  it('keeps the silhouette on each short branch even when most knots are in the connector', () => {
    const tracker = owner(), c = cascade()
    const b = c.branches[0]
    for (const [count, seed] of [[3, 0], [6, 32], [10, 94]]) {
      const stations = Array.from({ length: count }, (_, i) => ({
        ...b.stations[4], u: i / (count - 1), safeSwayMm: 10 * i,
        positionMm: { x: 1000, y: i ? 2500 : 2000, elevationMm: i ? 11100 - (i - 1) * 150 : 11000 },
      }))
      const branch = { ...b, stations, seed, lengthMm: count * 180 }
      const result = mount(plan([], [{ ...c, branches: [branch] }]), tracker)
      const [opaque, leaves] = meshes(result)
      checkGeometry(opaque.geometry, true)
      checkGeometry(leaves.geometry)
      expect(frame(tracker, leaves, 1, true)).toBeGreaterThanOrEqual(result.foliageTriangles * .45)
    }
  })

  it.each([
    ['lush', 40, 14, 80000, 40000], ['dry', 42, 0, 15000, 8000], ['coastal', 60, 0, 25000, 12000],
  ] as const)('fits the %s triangle and draw budgets with many pockets', (kind, count, groups, high, balanced) => {
    const source = plan(Array.from({ length: count }, (_, i) => pocket(i, kind)),
      Array.from({ length: groups }, (_, i) => cascade(i)))
    for (const quality of ['high', 'balanced'] as const) {
      const tracker = owner()
      const result = mount(source, tracker, quality)
      expect(result.opaqueTriangles + result.foliageTriangles).toBeLessThanOrEqual(quality === 'high' ? high : balanced)
      expect(result.drawCalls).toBe(groups ? 2 : 1)
      expect(result.usesBotanicalAtlas).toBe(!!groups)
      expect(meshes(result).every(m => m.geometry.groups.length === 0 && m.receiveShadow)).toBe(true)
      expect(meshes(result)[0].castShadow).toBe(true)
      if (groups) {
        const foliage = meshes(result)[1]
        expect(foliage.castShadow).toBe(true)
        const coarse = frame(tracker, foliage, .4)
        expect(coarse).toBeGreaterThanOrEqual(result.foliageTriangles * .45)
        const caster = frame(tracker, foliage, .4, false, true)
        expect(caster).toBeGreaterThan(0)
        if (quality === 'balanced') expect(caster).toBeLessThan(coarse)
        else expect(caster).toBe(coarse)
        expect(frame(tracker, foliage, .4)).toBe(coarse)
      } else expect(collectRockCustomTextures(tracker)).toEqual([])
    }
  })

  it.each([
    ['sky-island', 80000, 40000, 2], ['canyon-city', 15000, 8000, 1], ['cliff-fortress', 25000, 12000, 1],
  ] as const)('meets the published %s budgets on both selected terrain meshes', (name, high, balanced, draws) => {
    const url = new URL(`../../../../public/assets/home-scenes/projects/${name}.sceneweave2.zip`, import.meta.url)
    const doc = parseWorldBlueprint(strFromU8(unzipSync(readFileSync(url))['world.json']))
    const scene = prepareSpatialScene(filterSceneForAudience(doc, 'player'))
    const floor = scene.floors.find(v => v.floor.terrainDomain === 'patches' || v.escarpments?.length)!
    bindRockMassScene(floor, scene)
    const pack: ThreeThemePack = {
      id: floor.packId, name: 'Terrain', description: '',
      getSurfaceMaterial: () => ({ color: '#929295', roughness: .82, metalness: 0 }),
      getAtmosphere: vi.fn(), getRoofMaterial: vi.fn(), getWallMaterials: vi.fn(), buildProp: vi.fn(), disposeTextures: vi.fn(),
    }
    for (const quality of ['high', 'balanced'] as const) {
      const { edgeEcology: result } = buildTerrain(floor, pack, owner(), 'pure-3d', false, undefined, quality)
      expect(result!.drawCalls).toBe(draws)
      expect(result!.usesBotanicalAtlas).toBe(draws === 2)
      expect(result!.opaqueTriangles + result!.foliageTriangles).toBeLessThanOrEqual(quality === 'high' ? high : balanced)
      for (const mesh of meshes(result!)) checkGeometry(mesh.geometry, !mesh.material.map)
    }
  }, 30000)
})

describe('botanical atlas and wind', () => {
  it('leases one warmable sRGB atlas with padded, dilated, coverage-preserving mip chains', () => {
    const tracker = owner(), other = owner()
    const map = meshes(mount(plan(), tracker))[1].material.map as THREE.DataTexture
    expect(map).toMatchObject({
      format: THREE.RGBAFormat, type: THREE.UnsignedByteType, colorSpace: THREE.SRGBColorSpace, generateMipmaps: false,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
    })
    expect(map.image).toMatchObject({ width: 512, height: 512 })
    expect(meshes(mount(plan(), other))[1].material.map).toBe(map)
    expect(collectRockCustomTextures(tracker)).toEqual([map])
    expect(rockPbrGpuBytes(tracker)).toBe(1_398_100)
    expect(rockPbrGpuBytesForTrackers([tracker, other])).toBe(1_398_100)
    expect(map.userData.rockPbrRuntime).not.toBe(true)
    const levels = map.mipmaps as { width: number; height: number; data: Uint8Array }[]
    expect(levels.map(m => m.width)).toEqual([512, 256, 128, 64, 32, 16, 8, 4, 2, 1])
    const target: number[] = []
    for (const { data, width, height } of levels) {
      expect(data).toHaveLength(width * height * 4)
      expect(data.every(Number.isFinite)).toBe(true)
      expect(width).toBe(height)
      if (width === 1) continue
      const n = width / 2
      for (let tile = 0; tile < 4; tile++) {
        let passed = 0, clipped = 0, dark = 0, partial = 0
        for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
          const i = ((y + (tile >> 1) * n) * width + x + (tile % 2) * n) * 4
          const alpha = data[i + 3]
          if (alpha / 255 >= .45) passed++
          if (alpha > 0 && alpha < 255) partial++
          if (alpha === 0 && Math.min(data[i], data[i + 1], data[i + 2]) === 0) dark++
          if (width === 512 && (x < 15 || y < 15 || x >= 241 || y >= 241) && alpha) clipped++
        }
        expect(dark + clipped).toBe(0)
        const coverage = passed / (n * n)
        if (width === 512) {
          expect(partial).toBeGreaterThan(100)
          expect(coverage).toBeGreaterThan(.11)
          expect(coverage).toBeLessThan(.55)
          target.push(coverage)
        } else if (width > 2) {
          expect(Math.abs(coverage - target[tile])).toBeLessThanOrEqual(.005 + .5 / (n * n))
        }
      }
    }
    expect(new Set(target).size).toBe(4)
    const smallestCells = levels.at(-2)!.data.filter((a, i) => i % 4 === 3 && a >= 115)
    expect(smallestCells).toHaveLength(Math.round(target.reduce((sum, c) => sum + c, 0)))
    const dispose = vi.spyOn(map, 'dispose')
    tracker.disposeAll()
    expect(dispose).not.toHaveBeenCalled()
    other.disposeAll()
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('injects matching displacement, time and clipping into actual Three lit and packed depth programs', () => {
    const tracker = owner(), result = mount(plan(), tracker)
    const uniforms = edgeEcologyUniforms(tracker)
    function compile(material: THREE.Material, type: 'standard' | 'depth') {
      const shader = { ...THREE.ShaderLib[type], uniforms: {} } as Parameters<typeof material.onBeforeCompile>[0]
      material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
      expect(shader.uniforms.swEcologyWind).toBe(uniforms.swEcologyWind)
      expect(shader.vertexShader).toContain('attribute vec4 aEcoWind')
      expect(shader.vertexShader).toContain('pow(u, 1.7)')
      expect(shader.vertexShader).toContain('transformed.xz += swEcologyDisplacement(')
      return shader
    }
    for (const mesh of meshes(result)) {
      const depth = mesh.customDepthMaterial as THREE.MeshDepthMaterial
      expect(depth).toBeInstanceOf(THREE.MeshDepthMaterial)
      expect(depth.depthPacking).toBe(THREE.RGBADepthPacking)
      expect(depth.userData.ecologyShadowDepth).toBe(true)
      expect(depth.map).toBe(mesh.material.map)
      expect(depth.alphaTest).toBe(mesh.material.alphaTest)
      const lit = compile(mesh.material, 'standard'), shadow = compile(depth, 'depth')
      const code = (s: string) => [s.match(/vec2 swEcologyDisplacement[^}]*}/)![0], s.match(/transformed\.xz \+= [^;]*;/)![0]]
      expect(code(lit.vertexShader)).toEqual(code(shadow.vertexShader))
      expect(lit.fragmentShader.includes('swEcoDirect')).toBe(!!depth.map)
      if (depth.map) {
        expect(lit.vertexShader).toContain('vEcoTip = aEcoWind.w')
        expect(lit.fragmentShader).toContain('smoothstep(0.35, 0.92, vEcoTip)')
      }
      expect(shadow.fragmentShader).toContain('#include <alphatest_fragment>')
      frame(tracker, mesh, .4)
      expect(lit.uniforms.swEcologyWind.value.toArray()).toEqual([3.2, .6, .8, .7])
      expect(shadow.uniforms.swEcologyWind.value).toBe(lit.uniforms.swEcologyWind.value)
    }
  })

  it('exports full rest-pose solids and MASK leaves without mutating a live fast frame', () => {
    const source = plan(), tracker = owner()
    const live = meshes(mount(source, tracker))
    const counts = live.map(m => frame(tracker, m, .4))
    const result = mount(source, owner(), 'balanced', true)
    expect(result).toMatchObject({ hasWindMotion: false, maxSwayMm: 0, drawCalls: 2 })
    for (const [i, mesh] of meshes(result).entries()) {
      const { geometry, material } = mesh
      expect(geometry).not.toBe(live[i].geometry)
      expect(geometry.drawRange.count).toBe(geometry.index!.count)
      expect(geometry.attributes.position.array).toEqual(live[i].geometry.attributes.position.array)
      expect(geometry.getAttribute('aEcoWind')).toBeUndefined()
      expect(mesh.customDepthMaterial).toBeUndefined()
      expect(material.onBeforeCompile).toBe(THREE.Material.prototype.onBeforeCompile)
      expect(material.map).toBe(live[i].material.map)
      expect(material.alphaTest).toBe(i ? .45 : 0)
      expect(live[i].geometry.drawRange.count).toBe(counts[i] * 3)
    }
  })
})
