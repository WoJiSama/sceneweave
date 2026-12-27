import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createBlankWorld, filterSceneForAudience, type EnclosureV2, type EnvironmentV2 } from '@sceneweave/core'
import { encodeHeightfieldRle, prepareSpatialScene } from '@sceneweave/terrain'
import { buildEnclosureGroup, buildStaticOcean } from './enclosure-mesh.js'
import { finishBuild } from './build-steps.js'
import { WorldMedium, applyWorldMediumPresentation } from './world-medium.js'
import { makeHull } from './enclosure-geometry.js'
import { ResourceTracker } from './resource-tracker.js'

const hall: EnclosureV2 = {
  id: 'hall', floorId: 'floor', visibility: 'public', sealMedium: true, rotationDeg: 0,
  baseElevationMm: 0, centerMm: { x: 0, y: 0 }, frame: 'minimal',
  shape: { kind: 'glass-pavilion', widthMm: 6000, depthMm: 4000, heightMm: 3000 },
}
const dome: EnclosureV2 = { ...hall, id: 'dome', frame: 'geodesic', shape: { kind: 'dome', radiusMm: 4000, heightMm: 5000 } }
const tunnel: EnclosureV2 = {
  ...hall, id: 'tunnel', centerMm: { x: 5000, y: 0 }, rotationDeg: 90,
  shape: { kind: 'vault', widthMm: 3000, lengthMm: 8000, heightMm: 3000 },
}
function surfaceArea(children: THREE.Object3D[]) {
  const triangle = new THREE.Triangle()
  let area = 0
  for (const mesh of children) if (mesh instanceof THREE.Mesh) {
    const geom = mesh.geometry
    const points = geom.getAttribute('position')
    const index = geom.index
    const get = (i: number) => index ? index.getX(i) : i
    for (let i = 0; i < (index?.count ?? points.count); i += 3)
      area += triangle.setFromAttributeAndIndices(points, get(i), get(i + 1), get(i + 2)).getArea()
  }
  return area
}
const glass = (group: THREE.Group) => group.children.filter(child => child.name === 'enclosure-glass')
const atmosphere: EnvironmentV2 = {
  timeOfDay: 'noon', weather: 'clear', sunAzimuthDeg: 0, sunElevationDeg: 45,
  artStyle2D: 'original', globalWaterLevelMm: 0,
}

describe('standalone static glass without shader dependencies', () => {
  it('rebuilds changed neighbours while retaining unrelated buffers only in their own projection', () => {
    const tracker = new ResourceTracker(), other = new ResourceTracker()
    const remote = { ...hall, id: 'isolated', centerMm: { x: 20000, y: 4000 }, sealMedium: false }
    const mesh = (group: THREE.Group, id: string) => group.children.find(m => m.userData.pickTarget.id === id) as THREE.Mesh
    try {
      const before = buildEnclosureGroup([dome, tunnel, remote], tracker)
      const oldDome = mesh(before, dome.id), oldTunnel = mesh(before, tunnel.id)
      const oldRemote = mesh(before, remote.id)
      const retire = vi.spyOn(oldDome.geometry, 'dispose'), keep = vi.spyOn(oldRemote.geometry, 'dispose')
      const changed = { ...tunnel, centerMm: { x: 6000, y: 0 } }
      const after = buildEnclosureGroup([dome, changed, remote], tracker, false, before)
      tracker.disposeDetached([before], after)
      expect(retire).toHaveBeenCalledOnce()
      expect(keep).not.toHaveBeenCalled()
      expect(mesh(after, dome.id).geometry).not.toBe(oldDome.geometry)
      expect(mesh(after, tunnel.id).geometry).not.toBe(oldTunnel.geometry)
      expect(mesh(after, remote.id).geometry).toBe(oldRemote.geometry)
      expect(mesh(after, remote.id).material).toBe(oldRemote.material)
      expect(mesh(after, remote.id)).not.toBe(oldRemote)
      const filtered = buildEnclosureGroup([dome, remote], tracker, false, after)
      tracker.disposeDetached([after], filtered)
      expect(mesh(filtered, tunnel.id)).toBeUndefined()
      expect(mesh(filtered, dome.id).geometry).not.toBe(mesh(after, dome.id).geometry)
      expect(mesh(filtered, remote.id).geometry).toBe(oldRemote.geometry)
      expect(tracker.getStats()).toMatchObject({ geometries: 3, materials: 3 })
      const separate = buildEnclosureGroup([dome, remote], other, false, filtered)
      expect(mesh(separate, remote.id).geometry).not.toBe(oldRemote.geometry)
      const exported = buildEnclosureGroup([dome, remote], other, true, filtered)
      expect(glass(exported)).toHaveLength(2)
      oldRemote.visible = false
      mesh(filtered, remote.id).visible = false
      const restored = buildEnclosureGroup([dome, remote], tracker, false, filtered)
      tracker.disposeDetached([filtered], restored)
      expect(keep).toHaveBeenCalledOnce()
      expect(mesh(restored, remote.id).geometry).not.toBe(oldRemote.geometry)
      expect(mesh(restored, remote.id).visible).toBe(true)
    } finally {
      tracker.disposeAll()
      other.disposeAll()
    }
  })

  it('draws sealed glass only in the optical pass and batches each structure', () => {
    const tracker = new ResourceTracker()
    const group = buildEnclosureGroup([hall, dome, { ...tunnel, sealMedium: false }], tracker)
    expect(group.children.filter(child => child.name === 'enclosure-frame')).toHaveLength(3)
    expect(glass(group)).toHaveLength(1)
    expect(glass(group)[0].userData.pickTarget.id).toBe(tunnel.id)
    expect(tracker.getStats().geometries).toBe(4)
    tracker.disposeAll()
    expect(tracker.getStats().geometries).toBe(0)
  })

  it('adapts subpixel ribs to the active target without widening the picked or exported frame', () => {
    const tracker = new ResourceTracker()
    const frame = (scene: THREE.Group) => scene.getObjectByName('enclosure-frame') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
    try {
      const live = frame(buildEnclosureGroup([hall], tracker))
      const exported = frame(buildEnclosureGroup([hall], tracker, true))
      const directions = live.geometry.getAttribute('swRibDirection')
      expect(directions.normalized).toBe(true)
      expect(directions.count).toBe(live.geometry.getAttribute('position').count)
      expect(new THREE.Vector3().fromBufferAttribute(directions, 0).length()).toBeCloseTo(1, 2)
      expect(exported.geometry.hasAttribute('swRibDirection')).toBe(false)
      let height = 900
      const renderer = { getCurrentViewport: (v: THREE.Vector4) => v.set(0, 0, 1440, height) } as THREE.WebGLRenderer
      const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader } as Parameters<typeof live.material.onBeforeCompile>[0]
      live.material.onBeforeCompile(shader, renderer)
      expect(shader.vertexShader).toContain('transformed += swRibDirection.xyz')
      const draw = () => live.material.onBeforeRender(renderer, new THREE.Scene(), new THREE.PerspectiveCamera(), live.geometry, live, new THREE.Group())
      const uniform = shader.uniforms.swRibCoverage.value as THREE.Vector2
      draw()
      const initial = uniform.clone()
      height /= 2
      draw()
      expect(uniform.x).toBe(initial.x)
      expect(uniform.y).toBeCloseTo(initial.y * 2, 8)
      expect(live.geometry.getAttribute('position').array).toEqual(exported.geometry.getAttribute('position').array)
    } finally { tracker.disposeAll() }
  })

  it('clips intersecting half spaces without overlapping faces at a shared roof, wall or floor', () => {
    const tracker = new ResourceTracker()
    for (const shift of [0, 1000, 2750, 6000]) {
      const group = buildEnclosureGroup([hall, { ...hall, id: 'second', centerMm: { x: shift, y: 0 } }], tracker, true)
      expect(surfaceArea(glass(group))).toBeCloseTo(2 * ((6 + shift / 1000) * 7 + 12))
    }
    tracker.disposeAll()
  })

  it('retains one complete frame when a seal is duplicated in place', () => {
    const tracker = new ResourceTracker()
    try {
      const reference = buildEnclosureGroup([hall], tracker)
      for (const bake of [true, false]) {
        const copy = { ...hall, id: 'second' }
        const group = buildEnclosureGroup([copy, hall], tracker, bake)
        const frames = group.children.filter(m => m.name === 'enclosure-frame')
        expect(frames.map(m => m.userData.pickTarget.id)).toEqual([hall.id])
        expect(surfaceArea(frames)).toBeCloseTo(surfaceArea(reference.children))
      }
    } finally { tracker.disposeAll() }
  })

  it('keeps an unobstructed static passage through a dome, a vault and a glass pavilion', () => {
    const tracker = new ResourceTracker()
    const group = buildEnclosureGroup([hall, tunnel, dome], tracker, true)
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 1.25, .1), new THREE.Vector3(1, 0, 0))
    const hits = ray.intersectObjects(group.children)
    expect(hits[0]?.distance).toBeCloseTo(9)
    for (const item of [hall, tunnel, dome]) {
      const { faces } = makeHull(item)
      const vertices = faces.flatMap(f => f.loop)
      expect(faces.every(face => vertices.every(p => face.plane.distanceToPoint(p) < 1e-7))).toBe(true)
    }
    tracker.disposeAll()
  })

  it('adds load-bearing profiles in one draw and clears the full width of a skew vault, including the plinth', () => {
    const tracker = new ResourceTracker()
    const pavilion: EnclosureV2 = { ...hall, id: 'a', ribSpacingMm: 4000,
      shape: { kind: 'glass-pavilion', widthMm: 20000, depthMm: 16000, heightMm: 18000 } }
    const tube: EnclosureV2 = { ...tunnel, id: 'z', rotationDeg: 72, centerMm: { x: 10000, y: 0 },
      shape: { kind: 'vault', widthMm: 5000, lengthMm: 12000, heightMm: 5200 } }
    try {
      const live = buildEnclosureGroup([pavilion, tube], tracker)
      const baked = buildEnclosureGroup([pavilion, tube], tracker, true)
      const frame = (g: THREE.Group) => g.children.filter(n =>
        n.name === 'enclosure-frame' && n.userData.pickTarget.id === 'a') as THREE.Mesh[]
      expect(frame(live)).toHaveLength(1)
      const structure = frame(live)[0]
      const style = structure.geometry.getAttribute('color')
      expect(style.count).toBe(structure.geometry.getAttribute('position').count)
      expect(style.normalized).toBe(true)
      expect(new Set(style.array).size).toBeGreaterThan(4)
      expect(structure.geometry.getAttribute('position').array).toEqual(frame(baked)[0].geometry.getAttribute('position').array)
      const top = new THREE.Raycaster(new THREE.Vector3(13, 17.74, -2), new THREE.Vector3(-1, 0, 0))
      expect(top.intersectObject(structure)[0].point.x).toBeGreaterThan(10.22)
      const a = THREE.MathUtils.degToRad(tube.rotationDeg)
      const dir = new THREE.Vector3(Math.sin(a), 0, -Math.cos(a))
      for (const mesh of [structure, frame(baked)[0]]) {
        for (const side of [-2.15, -1.3, -.15, .2, .91, 1.8, 2.15]) for (const h of [.06, .37, .79, 1.35, 2.05]) {
          const at = new THREE.Vector3(10 + side * Math.cos(a), h, side * Math.sin(a))
          const ray = new THREE.Raycaster(at.addScaledVector(dir, -3), dir, 0, 6)
          expect(ray.intersectObject(mesh), 'blocked at ' + side + ', ' + h).toHaveLength(0)
        }
      }
    } finally { tracker.disposeAll() }
  })

  it('closes clipped vault ribs along the curved dome junction without blocking the opening', () => {
    const tracker = new ResourceTracker()
    try {
      for (const staticGlass of [false, true]) {
        const group = buildEnclosureGroup([dome, tunnel], tracker, staticGlass)
        const frame = group.children.find(m => m.userData.pickTarget.id === tunnel.id && m.name === 'enclosure-frame')!
        // At the 3m high crown, the outer ellipse is 3.2m from its centre.
        // Sample off the crown to avoid hitting a longitudinal support rib.
        const angle = Math.PI * 9 / 28
        const h = 3 * Math.sin(angle), z = 1.5 * Math.cos(angle)
        const x = Math.sqrt(16 * (1 - (h / 5) ** 2) - z * z)
        const ray = new THREE.Raycaster(new THREE.Vector3(x, h + 1, z), new THREE.Vector3(0, -1, 0))
        expect(ray.intersectObject(frame)[0]?.distance).toBeCloseTo(1, 1)
        const corridor = new THREE.Raycaster(new THREE.Vector3(.1, 1.2, .21), new THREE.Vector3(1, 0, 0), 0, 8.8)
        expect(corridor.intersectObjects(group.children)).toHaveLength(0)
      }
    } finally { tracker.disposeAll() }
  })

  it('exports a clipped zero-level ocean and does not mask non-sealing glass', () => {
    const bounds = { x: -10000, y: -10000, width: 20000, height: 20000 }
    const tracker = new ResourceTracker()
    const make = (item: EnclosureV2, level?: number) => buildStaticOcean(
      { ...atmosphere, globalWaterLevelMm: level }, bounds, [item], tracker)
    expect(make(hall).children).toHaveLength(0)
    expect(surfaceArea(make(hall, 0).children)).toBeCloseTo(400 - 24)
    expect(surfaceArea(make(hall, 3001).children)).toBeCloseTo(400)
    expect(surfaceArea(make({ ...hall, sealMedium: false }, 1000).children)).toBeCloseTo(400)
    expect(surfaceArea(make(tunnel, 0).children)).toBeCloseTo(400 - 24)
    expect(surfaceArea(make(dome, 3000).children)).toBeCloseTo(400 - Math.PI * 3.2 ** 2, 0)
    tracker.disposeAll()
  })

  it('exports water inside a half-flooded excavation after subtracting rock and the projected dry room', () => {
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 12000 })
    doc.environment.globalWaterLevelMm = 2200
    doc.floors[0].heightfield = { originMm: { x: 0, y: 0 }, cellSizeMm: 1000, cols: 13, rows: 13,
      rleMm: encodeHeightfieldRle(new Array(13 * 13).fill(8000)) }
    doc.excavations = [{ id: 'gallery', floorId: 'ground', terrainFloorId: 'ground', visibility: 'public',
      bottomElevationMm: 0, clearHeightMm: 5000, polygonMm: [
        { x: 1000, y: 2000 }, { x: 11000, y: 2000 }, { x: 11000, y: 10000 }, { x: 1000, y: 10000 },
      ] }]
    doc.enclosures = [{ ...hall, floorId: 'ground', centerMm: { x: 6000, y: 6000 }, visibility: 'gm' }]
    const tracker = new ResourceTracker()
    try {
      for (const audience of ['player', 'gm'] as const) {
        const scene = prepareSpatialScene(filterSceneForAudience(doc, audience))
        const ocean = buildStaticOcean(scene.environment, doc.floors[0].boundsMm, scene.enclosures, tracker, scene.floors)
        expect(surfaceArea(ocean.children)).toBeCloseTo(audience === 'gm' ? 80 - 24 : 80)
      }
    } finally { tracker.disposeAll() }
  })
})

describe('simple world medium', () => {
  const bounds = { x: -10000, y: -10000, width: 20000, height: 20000 }

  it('reuses a static sea and sealed glass through mode changes with one stable frame', () => {
    const tracker = new ResourceTracker()
    const open = { ...hall, id: 'open', sealMedium: false }
    const items = [hall, open]
    const ordinary = buildEnclosureGroup(items, tracker)
    const medium = new WorldMedium(tracker)
    const scene = new THREE.Group().add(ordinary, medium.group)
    const frame = ordinary.children.find(node => node.name === 'enclosure-frame')
    try {
      finishBuild(medium.build(atmosphere, bounds, items, [], 'simple'))
      const ocean = medium.group.getObjectByName('ocean')!
      const seal = medium.group.getObjectByName('enclosure-glass')!
      expect(surfaceArea(ocean.children)).toBeCloseTo(376)
      expect(seal.userData.pickTarget.id).toBe(hall.id)
      expect(medium.group.getObjectByName('enclosure-frame')).toBeUndefined()
      const count = tracker.getStats()
      for (const mode of ['off', 'full', 'simple'] as const) {
        applyWorldMediumPresentation(scene, mode)
        finishBuild(medium.setMode(mode))
        expect(medium.group.visible).toBe(mode === 'simple')
        expect(glass(ordinary)[0].visible).toBe(mode !== 'off')
        expect(frame?.visible).toBe(true)
        expect(tracker.getStats()).toEqual(count)
      }
      expect(medium.group.getObjectByName('ocean')).toBe(ocean)
      expect(medium.group.getObjectByName('enclosure-glass')).toBe(seal)
    } finally { tracker.disposeAll() }
  })

  it('releases cancelled presentation resources and does not publish stale shells', () => {
    const tracker = new ResourceTracker()
    const medium = new WorldMedium(tracker)
    try {
      finishBuild(medium.build(atmosphere, bounds, [], [], 'off'))
      const pending = medium.build(atmosphere, bounds, [hall, tunnel], [], 'simple')
      for (let step = 0; step < 6; step++) expect(pending.next().done).toBe(false)
      expect(tracker.getStats().geometries).toBeGreaterThan(0)
      finishBuild(medium.build(atmosphere, bounds, [], [], 'off'))
      finishBuild(pending)
      expect(medium.group.children).toHaveLength(0)
      expect(tracker.getStats().geometries).toBe(0)
      finishBuild(medium.setMode('simple'))
      expect(medium.group.getObjectByName('enclosure-glass')).toBeUndefined()
      expect(surfaceArea(medium.group.getObjectByName('ocean')!.children)).toBeCloseTo(400)
    } finally { tracker.disposeAll() }
  })
})
