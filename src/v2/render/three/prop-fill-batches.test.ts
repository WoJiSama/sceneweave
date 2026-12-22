import { readFile } from 'node:fs/promises'
import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { createBlankWorld, filterWorldForAudience, type PropCategory, type PropV2, type WorldDocumentV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ThreeThemePack } from './architecture.js'
import { buildPropNode } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { StaticPropBatches } from './static-prop-batches.js'
import { TransparentFloorBatches } from './transparent-floor-batches.js'
import { finishBuild } from './build-steps.js'
import { LampShadows, plainLampShader } from './lamp-shadows.js'
import { MediumTransparency } from './medium-transparent.js'
import { opticalUniforms } from './medium-optics.js'
import { buildEmissiveBatch } from './emissive-batches.js'
import { mergePropMeshKey } from './merged-prop-mesh.js'
import { attachSurfaceDetail } from './surface-detail.js'

const assetUrl = 'data:model/gltf-binary;base64,Z2xURg=='
const trackers: ResourceTracker[] = []
const mounted: StaticPropBatches[] = []

afterEach(() => {
  for (const batches of mounted.splice(0)) batches.dispose()
  for (const tracker of trackers.splice(0)) tracker.disposeAll()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const prop = (index: number, patch: Partial<PropV2> = {}): PropV2 => ({
  id: `prop-${index}`, name: 'Scattered prop', floorId: 'ground', category: 'crate', layer: 'object', visibility: 'public',
  positionMm: { x: 2000 + index * 1650, y: 3000 }, elevationMm: 150, rotationDeg: index * 31,
  sizeMm: { width: 850, height: 620, depth: 650 }, scale: 0.7 + index * 0.04,
  ...patch,
})

function fixture(buildProp: ThreeThemePack['buildProp'] = () => null): ThreeThemePack {
  const surface = { color: '#958066', roughness: 0.86, metalness: 0 }
  return {
    id: 'fill-fixture', name: 'Fill fixture', description: 'Static prop draw resources', buildProp,
    getAtmosphere() { throw new Error('unused') },
    getSurfaceMaterial: () => surface,
    getRoofMaterial: () => surface,
    getWallMaterials: () => ({ exterior: surface, interior: surface, cap: surface, trimColor: '#725740' }),
    disposeTextures() {},
  }
}

function mount(doc: WorldDocumentV2, pack = fixture(), player = false, interactive = false) {
  const view = filterWorldForAudience(doc, player ? 'player' : 'gm')
  const tracker = new ResourceTracker()
  trackers.push(tracker)
  const root = new THREE.Group()
  const scene = new THREE.Scene().add(root)
  const scope = {}
  const nodes = view.props.map(source => buildPropNode(source, view, pack, tracker, 'balanced', undefined, undefined, undefined, scope))
  root.add(...nodes)
  const batches = new StaticPropBatches(root, new Map(nodes.map(node => [node.userData.entity.id, node])), interactive)
  mounted.push(batches)
  scene.add(batches.group)
  scene.updateMatrixWorld()
  return { batches, nodes, root, scene, tracker, view }
}

function meshes(root: THREE.Object3D): THREE.Mesh[] {
  const result: THREE.Mesh[] = []
  root.traverse(node => { if (node instanceof THREE.Mesh) result.push(node) })
  return result
}

describe('bulk placement draw resources', () => {
  it('keeps interleaved models together across dense block splits without reordering the picking scene', () => {
    const doc = createBlankWorld()
    doc.props = Array.from({ length: 512 }, (_, i) => prop(i, {
      category: i % 2 ? 'barrel' : 'crate', scale: 1, positionMm: { x: i % 32 * 1000, y: Math.floor(i / 32) * 1000 },
    }))
    const box = new THREE.BoxGeometry(), cylinder = new THREE.CylinderGeometry()
    const material = new THREE.MeshStandardMaterial()
    const pack = fixture((_three, source) => ({
      object: new THREE.Mesh(source.category === 'barrel' ? cylinder : box, material),
    }))
    const { batches, nodes, root } = mount(doc, pack, false, true)
    batches.renderStable(() => expect(root.children).toHaveLength(0))
    const copies = meshes(batches.group).filter(part => part instanceof THREE.InstancedMesh)
    expect(copies.map(part => part.count)).toEqual([256, 256])
    expect(new Set(copies.map(part => part.geometry))).toEqual(new Set([box, cylinder]))
    expect(root.children.every((child, i) => child === nodes[i])).toBe(true)
  })

  it('visits the hidden detail proxies and sparse source meshes once, keeping the original scene intact', () => {
    const doc = createBlankWorld()
    doc.props = Array.from({ length: 4 }, (_, i) => prop(i))
    const geometry = new THREE.BoxGeometry(), material = new THREE.MeshStandardMaterial()
    const pack = fixture(() => ({ object: new THREE.Mesh(geometry, material) }))
    const { batches, nodes, root } = mount(doc, pack, false, true)
    nodes[3].userData.staticBatchingDisabled = true
    finishBuild(batches.prepare())
    batches.group.visible = false
    const detail: THREE.Mesh[] = []
    batches.visitDetail(node => { if (node instanceof THREE.Mesh) detail.push(node) })
    expect(detail.some(m => m instanceof THREE.InstancedMesh && m.geometry === geometry)).toBe(true)
    expect(detail).toContain(meshes(nodes[3]).find(m => m.geometry === geometry))
    expect(detail).not.toContain(meshes(nodes[0]).find(m => m.geometry === geometry))
    expect(new Set(detail).size).toBe(detail.length)
    const original = root.children
    const plugin = new THREE.Group()
    batches.renderStable(() => expect(root.children).not.toBe(original))
    root.add(plugin)
    expect(() => batches.renderStable(() => {
      expect(root.children).toContain(plugin)
      throw Error('cancelled draw')
    })).toThrow('cancelled draw')
    expect(root.children).toBe(original)
    expect(root.children).toEqual([...nodes, plugin])
  })

  it('retains both painted vertices and material tint on a dimmed floor', () => {
    const doc = createBlankWorld()
    doc.props = Array.from({ length: 5 }, (_, i) => prop(i))
    const pack = fixture(() => {
      const geometry = new THREE.BoxGeometry()
      const colors = new Float32Array(geometry.getAttribute('position').count * 3).fill(0.75)
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
      const material = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.8, 0.4, 0.2), vertexColors: true })
      return { object: new THREE.Mesh(geometry, material) }
    })
    const { batches, root } = mount(doc, pack, false, true)
    batches.renderStable(() => expect(root.children).toHaveLength(0))
    const merged = batches.group.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
    const colors = merged.geometry.getAttribute('color')
    expect(merged.material.color.getHex()).toBe(0xffffff)
    expect(colors.getX(0)).toBeCloseTo(0.6)
    expect(colors.getY(0)).toBeCloseTo(0.3)
    expect(colors.getZ(0)).toBeCloseTo(0.15)
    expect(meshes(root)[0].geometry.getAttribute('color').getX(0)).toBe(0.75)
  })

  it('batches UV0 surfaces only with identical maps and bump strength, preserving projected coordinates', () => {
    const doc = createBlankWorld()
    doc.props = Array.from({ length: 8 }, (_, i) => prop(i))
    const map = new THREE.Texture(), bumpMap = new THREE.Texture(), roughnessMap = new THREE.Texture()
    const pack = fixture((_three, source) => {
      const i = Number(source.id.at(-1))
      const surface = new THREE.MeshStandardMaterial({ map, bumpMap, roughnessMap, bumpScale: 0.014, color: new THREE.Color(1, i / 8, 0.1) })
      const geometry = new THREE.BoxGeometry()
      geometry.getAttribute('uv').setXY(0, 1.5, i)
      if (i === 4) surface.bumpScale *= 2
      if (i === 5) surface.map = map.clone()
      if (i === 6) surface.roughnessMap = null
      if (i === 7) geometry.deleteAttribute('uv')
      return { object: new THREE.Mesh(geometry, surface) }
    })
    const { batches, nodes, root } = mount(doc, pack, false, true)
    batches.renderStable(() => expect(root.children).toEqual(nodes.slice(4)))
    const [part] = meshes(batches.group)
    expect(part.material).toMatchObject({ map, bumpMap, roughnessMap, bumpScale: 0.014, vertexColors: true })
    for (let i = 0; i < 4; i++) {
      expect(part.geometry.getAttribute('uv').getY(i * 24)).toBe(i)
      expect(part.geometry.getAttribute('color').getY(i * 24)).toBe(i / 8)
    }
  })

  it('depth sorts upper floor instances, restores originals and retires a late replacement', () => {
    const doc = createBlankWorld()
    doc.props = Array.from({ length: 12 }, (_, i) => prop(i))
    const glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.28, depthWrite: false })
    const { nodes, root } = mount(doc, fixture(() => ({ object: new THREE.Mesh(new THREE.BoxGeometry(), glass) })))
    root.position.y = 4.2
    const source = meshes(nodes[0])[0]
    const ghosts = new TransparentFloorBatches()
    try {
      finishBuild(ghosts.prepare(new Map(nodes.map(node => [node.userData.entity.id, node]))))
      const proxy = ghosts.group.children[0] as THREE.BatchedMesh
      expect(proxy).toBeInstanceOf(THREE.BatchedMesh)
      expect(proxy.sortObjects).toBe(true)
      const pose = new THREE.Matrix4()
      proxy.getMatrixAt(0, pose)
      expect(pose.elements[13]).toBeCloseTo(source.matrixWorld.elements[13])
      expect(() => ghosts.render(() => {
        expect(source.layers.mask).toBe(0)
        expect(ghosts.group.visible).toBe(true)
        throw new Error('interrupted')
      })).toThrow('interrupted')
      expect(source.layers.mask).toBe(1)
      expect(ghosts.group.visible).toBe(false)
      nodes[0].clear()
      expect(proxy.getVisibleAt(0)).toBe(false)
      expect(proxy.getVisibleAt(1)).toBe(true)
    } finally { ghosts.dispose() }
  })

  it('preserves normalized upper-floor colours and separates moving parts from their rigid frames', () => {
    const doc = createBlankWorld()
    doc.props = Array.from({ length: 16 }, (_, i) => prop(i))
    const glass = new THREE.MeshStandardMaterial({ transparent: true, vertexColors: true, opacity: 0.28, depthWrite: false })
    const shapes = [new THREE.BoxGeometry(), new THREE.BoxGeometry()]
    shapes[0].setAttribute('color', new THREE.Uint16BufferAttribute(new Uint16Array(96).fill(44321), 4, true))
    shapes[1].setAttribute('color', new THREE.Uint8BufferAttribute(new Uint8Array(96).fill(179), 4, true))
    let index = 0
    const { nodes } = mount(doc, fixture(() => {
      const frame = new THREE.Mesh(shapes[index++ % 2], glass)
      const fire = frame.clone()
      frame.userData.staticPart = true
      return { object: new THREE.Group().add(frame, fire), animators: [() => {}] }
    }))
    const ghosts = new TransparentFloorBatches()
    try {
      finishBuild(ghosts.prepare(new Map(nodes.map(node => [node.userData.entity.id, node]))))
      const proxies = meshes(ghosts.group)
      expect(proxies).toHaveLength(2)
      for (const [index, proxy] of proxies.entries()) {
        const color = proxy.geometry.getAttribute('color')
        expect(color.normalized).toBe(true)
        expect(color.array).toEqual(shapes[index].getAttribute('color').array)
      }
      ghosts.render(() => expect(meshes(nodes[0]).map(mesh => mesh.layers.mask)).toEqual([0, 1]))
    } finally { ghosts.dispose() }
  })

  it('draws all upper wall faces, excludes masks and follows late door-frame visibility', () => {
    const architecture = new THREE.Group()
    const wall = new THREE.Group()
    wall.userData.wallId = 'w'
    architecture.add(wall)
    const face = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.28, depthWrite: false })
    const cap = face.clone()
    const shape = new THREE.BoxGeometry()
    shape.clearGroups()
    shape.addGroup(0, 24, 0)
    shape.addGroup(24, 12, 1)
    const parts = Array.from({ length: 8 }, () => {
      const part = new THREE.Mesh(shape, [cap, face])
      part.userData = { wallId: 'w', wallPart: 'wall-solid' }
      const frame = new THREE.Mesh(shape, face)
      frame.userData.wallId = 'w'
      const parent = new THREE.Group().add(frame)
      wall.add(part, parent)
      return { part, parent, frame }
    })
    const mask = parts[0].part.clone(), mixed = parts[0].part.clone()
    mask.userData.privacyMask = true
    mixed.material = [cap, new THREE.MeshStandardMaterial()]
    wall.add(mask, mixed)
    const ghosts = new TransparentFloorBatches()
    try {
      finishBuild(ghosts.prepare(new Map(), architecture))
      const proxies = ghosts.group.children as THREE.BatchedMesh[]
      expect(proxies.map(p => p.geometry.index?.count)).toEqual([24, 12, 36])
      expect(proxies.map(p => p.material)).toEqual([cap, face, face])
      expect(proxies.every(p => p.instanceCount === 8 && p.sortObjects && p.perObjectFrustumCulled)).toBe(true)
      expect(shape.index?.count).toBe(36)
      expect(shape.groups).toHaveLength(2)
      parts[0].parent.visible = false
      ghosts.render(() => {
        expect(proxies[2].getVisibleAt(0)).toBe(false)
        expect(proxies[2].getVisibleAt(1)).toBe(true)
        expect(parts[1].part.layers.mask).toBe(0)
        expect(mask.layers.mask).toBe(1)
        expect(mixed.layers.mask).toBe(1)
      })
      expect(parts[1].part.layers.mask).toBe(1)
      expect(parts[0].frame.layers.mask).toBe(1)
    } finally { ghosts.dispose() }
  })

  it('bakes plain colours and updates just the moved vertices without replacing a neighbouring model', () => {
    const doc = createBlankWorld()
    doc.props = Array.from({ length: 6 }, (_, i) => prop(i, { floorId: doc.floors[0].id }))
    const pack = fixture((_three, source) => {
      const i = Number(source.id.at(-1))
      const material = new THREE.MeshStandardMaterial({ color: new THREE.Color(i / 8, 0.4, 0.15) })
      return { object: new THREE.Mesh(new THREE.BoxGeometry(1 + i / 16), material) }
    })
    const { root, batches, nodes } = mount(doc, pack, false, true)
    batches.renderStable(() => expect(root.children).toHaveLength(0))
    const originals = meshes(root)
    expect(originals).toHaveLength(6)
    expect(batches.group.children).toHaveLength(1)
    const merged = batches.group.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
    const { position, color, normal } = merged.geometry.attributes
    const start = position.array.slice()
    expect(merged.material.vertexColors).toBe(true)
    expect(merged.material.color.getHex()).toBe(0xffffff)
    expect(merged.geometry.index!.count).toBe(6 * 36)
    expect(merged.geometry.index!.getX(36)).toBe(24)
    for (const [i, part] of originals.entries()) {
      expect(part.geometry.hasAttribute('color')).toBe(false)
      expect(color.getX(i * 24)).toBeCloseTo(i / 8)
    }
    const old = nodes[1].position.clone()
    const rotation = nodes[1].quaternion.clone()
    nodes[1].position.y += 0.7
    nodes[1].rotateY(0.23)
    batches.move(nodes[1])
    batches.renderStable(() => expect(root.children).toHaveLength(0))
    expect(batches.group.children[0]).toBe(merged)
    expect(position.array.slice(0, 72)).toEqual(start.slice(0, 72))
    expect(position.array.slice(144)).toEqual(start.slice(144))
    expect(position.getY(24)).toBeCloseTo(start[73] + 0.7)
    const expected = new THREE.Vector3().fromBufferAttribute(originals[1].geometry.attributes.normal, 0)
      .applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(originals[1].matrixWorld))
    expect(new THREE.Vector3().fromBufferAttribute(normal, 24).distanceTo(expected)).toBeLessThan(0.00001)
    nodes[1].position.copy(old)
    nodes[1].quaternion.copy(rotation)
    batches.move(nodes[1])
    batches.renderStable(() => {})
    expect(position.array).toEqual(start)
    const released = vi.spyOn(merged.material, 'dispose')
    const retained = vi.spyOn(originals[0].material as THREE.Material, 'dispose')
    batches.dispose()
    expect(released).toHaveBeenCalledOnce()
    expect(retained).not.toHaveBeenCalled()
  })

  it('batches lit wood without changing local grain, source colours, picking geometry or lamp uniforms on move', () => {
    const doc = createBlankWorld()
    doc.props = Array.from({ length: 6 }, (_, i) => prop(i))
    const recipe = { relief: .6, staining: .4, moss: .25, importedWeight: .2 }
    const pack = { ...fixture((_three, source) => {
      const i = Number(source.id.at(-1))
      return { object: new THREE.Mesh(new THREE.BoxGeometry(1 + i / 10, .5, .6),
        new THREE.MeshStandardMaterial({ color: new THREE.Color(.1 + i / 10, .4, .2) })) }
    }), renderRecipe: { surface: { wood: recipe } } }
    const { root, view, tracker, batches, nodes } = mount(doc, pack, false, true)
    const lamps = new LampShadows(view, tracker)
    lamps.attach(root)
    batches.renderStable(() => expect(root.children).toHaveLength(0))
    expect(batches.group.children).toHaveLength(1)
    const merged = batches.group.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
    const originals = meshes(root)
    const { swOriginalPosition: local, position, color } = merged.geometry.attributes
    expect(merged.material.defines?.SW_BATCH_LOCAL_GRAIN).toBe('')
    expect(merged.geometry.index!.count).toBe(36 * 6)
    expect(originals).toHaveLength(6)
    for (const [i, mesh] of originals.entries()) {
      expect(local.array.slice(i * 72, i * 72 + 72)).toEqual(mesh.geometry.attributes.position.array)
      expect(color.getX(i * 24)).toBeCloseTo(.1 + i / 10)
      expect(mesh.geometry.hasAttribute('swOriginalPosition')).toBe(false)
    }
    const localStart = local.array.slice(), worldStart = position.array.slice()
    nodes[2].rotateY(.7)
    nodes[2].position.x += .4
    batches.move(nodes[2])
    batches.renderStable(() => expect(root.children).toHaveLength(0))
    expect(batches.group.children[0]).toBe(merged)
    expect(local.array).toEqual(localStart)
    expect(position.array).not.toEqual(worldStart)
    const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader } as Parameters<THREE.Material['onBeforeCompile']>[0]
    merged.material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
    expect(shader.vertexShader).toContain('swDetailLocal = swOriginalPosition')
    expect(shader.uniforms.lampDepth.value).toBeInstanceOf(THREE.DataTexture)
    expect(shader.uniforms.swDetailRecipe.value.x).toBe(.6)
    const released = vi.spyOn(merged.material, 'dispose')
    const retained = vi.spyOn(originals[0].material as THREE.Material, 'dispose')
    batches.dispose()
    expect(released).toHaveBeenCalledOnce()
    expect(retained).not.toHaveBeenCalled()
  })

  it('separates draw batches across surface recipes, UV textures, lamp atlases and unverified hooks', () => {
    const view = filterWorldForAudience(createBlankWorld(), 'gm')
    const tracker = new ResourceTracker()
    trackers.push(tracker)
    const first = new LampShadows(view, tracker), second = new LampShadows(view, tracker)
    const geometry = new THREE.BoxGeometry()
    const key = (lamp: LampShadows, moss = .5, map: THREE.Texture | null = null, custom = false, lampsFirst = false) => {
      const source = new THREE.MeshStandardMaterial({ map })
      if (custom) source.onBeforeCompile = shader => { shader.uniforms.privateTint = { value: .37 } }
      if (lampsFirst) lamp.attachMaterial(source)
      const material = attachSurfaceDetail(source, tracker, { kind: 'stone', elevationMm: 0,
        recipe: { relief: .5, staining: .3, moss, importedWeight: .4 } })
      if (!lampsFirst) lamp.attachMaterial(material)
      return mergePropMeshKey(new THREE.Mesh(geometry, material), true)
    }
    expect(key(first)).toBeTruthy()
    expect(key(first)).toBe(key(first))
    expect(key(first)).not.toBe(key(second))
    expect(key(first, .5, null, false, true)).not.toBe(key(second, .5, null, false, true))
    expect(key(first)).not.toBe(key(first, .6))
    expect(key(first, .5, new THREE.Texture())).not.toBe(key(first, .5, new THREE.Texture()))
    expect(key(first, .5, null, true)).toBeUndefined()
  })

  it('loads a repeated rigid GLB once per filtered mount and shares it over independent fitted nodes', async () => {
    vi.stubGlobal('ProgressEvent', Event)
    const doc = createBlankWorld()
    const bytes = await readFile(new URL('../../../../public/assets/models/crate.glb', import.meta.url))
    doc.assets.model = { id: 'model', mimeType: 'model/gltf-binary', dataUrl: `data:model/gltf-binary;base64,${bytes.toString('base64')}` }
    doc.assets.private = { ...doc.assets.model, id: 'private' }
    doc.props = Array.from({ length: 12 }, (_, i) => prop(i, {
      modelAssetId: i === 11 ? 'private' : 'model', visibility: i === 11 ? 'gm' : 'public',
      ...(i % 2 && { sizeMm: { width: 1500, height: 1230, depth: 1260 } }),
    }))
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync')
    const { batches, nodes, root, tracker, view } = mount(doc, fixture(), true)
    expect(nodes).toHaveLength(11)
    expect(Object.keys(view.assets)).toEqual(['model'])
    expect(tracker.getStats()).toEqual({ geometries: 2, materials: 2, textures: 0 })
    const placeholder = nodes[0].getObjectByName('glb-loading-placeholder')!
    const disposePlaceholder = vi.spyOn(meshes(placeholder)[0].geometry, 'dispose')
    await vi.waitFor(() => expect(nodes.every(node => node.getObjectByName('hero-crate'))).toBe(true))
    expect(load).toHaveBeenCalledOnce()
    expect(disposePlaceholder).toHaveBeenCalledOnce()
    const models = nodes.map(node => meshes(node))
    expect(models[0].length).toBeGreaterThan(2)
    expect(new Set(models.flatMap(model => model.map(part => part.geometry))).size).toBe(models[0].length)
    expect(models[1][0]).not.toBe(models[0][0])
    expect(models[1][0].material).toBe(models[0][0].material)
    expect(new THREE.Box3().setFromObject(nodes[0]).min.y).toBeCloseTo(0.15)
    expect(new THREE.Box3().setFromObject(nodes[1]).getSize(new THREE.Vector3()).y)
      .toBeGreaterThan(new THREE.Box3().setFromObject(nodes[0]).getSize(new THREE.Vector3()).y)

    const sources = root.children
    batches.renderStable(() => {
      expect(root.children).toEqual([])
      const proxies = batches.group.children as THREE.InstancedMesh[]
      expect(proxies).toHaveLength(models[0].length)
      expect(proxies.every(proxy => proxy.isInstancedMesh && proxy.count === nodes.length)).toBe(true)
      const first = proxies.find(proxy => proxy.geometry === models[0][0].geometry)!
      const actual = new THREE.Matrix4()
      first.getMatrixAt(1, actual)
      expect(actual.elements).toEqual(models[1][0].matrixWorld.elements.map(Math.fround))
      expect(new THREE.Raycaster(new THREE.Vector3(2, 10, 3), new THREE.Vector3(0, -1, 0)).intersectObject(batches.group)).toEqual([])
    })
    expect(root.children).toBe(sources)
    expect(root.getObjectsByProperty('isInstancedMesh', true)).toEqual([])

    const alreadyLoaded = buildPropNode(view.props[0], view, fixture(), tracker, 'balanced')
    expect(alreadyLoaded.getObjectByName('hero-crate')).toBeDefined()
    expect(meshes(alreadyLoaded)[0].geometry).toBe(models[0][0].geometry)
    const second = mount(doc, fixture(), true)
    await vi.waitFor(() => expect(second.nodes[0].getObjectByName('hero-crate')).toBeDefined())
    expect(load).toHaveBeenCalledTimes(2)
    const otherGeometry = meshes(second.nodes[0])[0].geometry
    expect(otherGeometry).not.toBe(models[0][0].geometry)
    const release = vi.spyOn(otherGeometry, 'dispose')
    batches.dispose()
    tracker.disposeAll()
    expect(release).not.toHaveBeenCalled()
  })

  it('leaves animated GLB actors as individual draws', async () => {
    const doc = createBlankWorld()
    doc.assets.model = { id: 'model', mimeType: 'model/gltf-binary', dataUrl: assetUrl }
    doc.props = [prop(0, { modelAssetId: 'model' }), prop(1, { modelAssetId: 'model' })]
    const geometry = new THREE.BoxGeometry()
    const material = new THREE.MeshStandardMaterial()
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(async () => {
      const part = new THREE.Mesh(geometry, material)
      part.name = 'animated-part'
      const scene = new THREE.Group().add(part)
      return { scene, scenes: [scene], animations: [new THREE.AnimationClip('Move', 1)] } as GLTF
    })
    const { batches, nodes, root } = mount(doc)
    await vi.waitFor(() => expect(nodes.every(node => node.getObjectByName('animated-part'))).toBe(true))
    expect(load).toHaveBeenCalledTimes(2)
    expect(nodes[1].getObjectByName('animated-part')).not.toBe(nodes[0].getObjectByName('animated-part'))
    batches.renderStable(() => {
      expect(root.children).toEqual(nodes)
      expect(batches.group.children).toHaveLength(0)
    })
  })

  it('shares owned procedural templates for bounded seeds across placed scales and rotations', () => {
    const doc = createBlankWorld()
    const categories: PropCategory[] = ['flower-patch', 'boulder', 'crate', 'trestle-table']
    const seeds = [1, 5, 19]
    doc.props = Array.from({ length: 24 }, (_, index) => prop(index % 12, {
      id: `fill-${index}`, category: categories[index % categories.length],
      modelSeed: seeds[index % seeds.length], rotationDeg: index * 19, scale: 0.65 + index * 0.025,
    }))
    const build = vi.fn<ThreeThemePack['buildProp']>((_three, _prop, context) => ({
      object: new THREE.Mesh(new THREE.BoxGeometry(context.rand(), 1, 1), new THREE.MeshStandardMaterial()),
      ownsDrawResources: true,
    }))
    const pack = { ...fixture(build), canShareSeededModel: () => true }
    const { batches, nodes } = mount(doc, pack)
    expect(build).toHaveBeenCalledTimes(categories.length * seeds.length)
    expect(meshes(nodes[0])[0].geometry).toBe(meshes(nodes[12])[0].geometry)
    expect(meshes(nodes[0])[0].geometry).not.toBe(meshes(nodes[4])[0].geometry)
    batches.renderStable(() => {
      const proxies = batches.group.children as THREE.InstancedMesh[]
      expect(proxies).toHaveLength(categories.length * seeds.length)
      expect(proxies.every(proxy => proxy.isInstancedMesh && proxy.count === 2)).toBe(true)
    })
    expect(nodes[12].scale.x).not.toBe(nodes[0].scale.x)
    expect(nodes[12].rotation.y).not.toBe(nodes[0].rotation.y)
  })

  it('uses full fantasy palette templates alongside independent animated lights', () => {
    const doc = createBlankWorld()
    const categories: PropCategory[] = ['flower-patch', 'grass-tuft', 'boulder', 'tent', 'barrel', 'crate', 'trestle-table', 'wooden-bench']
    const seeds = [1, 5, 19]
    doc.props = categories.flatMap((category, i) => seeds.flatMap((modelSeed, j) => [0, 1].map(copy => prop(0, {
      id: `${category}-${modelSeed}-${copy}`, category, modelSeed, rotationDeg: 31 + copy * 78, scale: 0.82 + copy * 0.34,
      positionMm: { x: 1000 + 2200 * i, y: 1000 + j * 3000 + copy * 1400 },
    }))))
    doc.props.push(...[0, 1].map(index => prop(index, { id: `fire-${index}`, category: 'campfire', modelSeed: 5 })))
    const pack = createFantasyMedievalPack()
    const build = vi.spyOn(pack, 'buildProp')
    try {
      const { batches, nodes, root } = mount(doc, pack)
      expect(build).toHaveBeenCalledTimes(categories.length * seeds.length + 2)
      const staticNodes = nodes.slice(0, -2)
      for (let i = 0; i < staticNodes.length; i += 2) {
        const a = meshes(staticNodes[i]), b = meshes(staticNodes[i + 1])
        expect(a.map(mesh => mesh.geometry)).toEqual(b.map(mesh => mesh.geometry))
        expect(a[0]).not.toBe(b[0])
      }
      const live = nodes.slice(-2)
      expect(live.every(node => node.userData.animators.length > 0 && node.getObjectByProperty('isPointLight', true))).toBe(true)
      expect(meshes(live[0]).some(mesh => Array.isArray(mesh.material) ? false : mesh.material.transparent)).toBe(true)
      batches.renderStable(() => {
        expect(root.children).toEqual(live)
        expect(batches.group.children.every(proxy => proxy instanceof THREE.InstancedMesh)).toBe(true)
        expect(batches.group.children.length).toBeLessThan(staticNodes.flatMap(meshes).length / 2 + 1)
        expect(live.every(node => Boolean(node.getObjectByProperty('isPointLight', true)))).toBe(true)
      })
      expect(root.children).toEqual(nodes)
    } finally { pack.disposeTextures() }
  })

  it('merges rigid hearth and street-light supports while keeping each emitter and its light controls live', () => {
    const doc = createBlankWorld()
    doc.props = [prop(0, { category: 'stove-masonry' }), prop(1, { category: 'street-lamp' }),
      prop(2, { category: 'campfire' }), prop(3, { category: 'street-lamp', glow: null })]
    const pack = createFantasyMedievalPack()
    try {
      const { batches, scene, nodes } = mount(doc, pack, false, true)
      const frames = nodes.map(n => meshes(n).filter(part => part.userData.staticPart))
      expect(frames.every(frame => frame.length > 1)).toBe(true)
      expect(nodes.slice(0, 3).every(node => node.getObjectByProperty('isPointLight', true))).toBe(true)
      expect(nodes[3].getObjectByProperty('isPointLight', true)).toBeUndefined()
      const animated = meshes(nodes[0]).filter((part): part is THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> =>
        part.material instanceof THREE.MeshStandardMaterial && part.material.userData.pulsing === true)
      expect(animated.length).toBeGreaterThan(0)
      expect(animated.some(p => p.userData.staticPart)).toBe(false)
      const before = animated.map(p => p.material.emissiveIntensity)
      batches.renderStable(() => {
        scene.updateMatrixWorld()
        for (const fn of nodes[0].userData.animators) fn(.87, 1 / 60)
        batches.updateEmissiveParts()
        expect(frames[0].filter(p => !p.layers.mask).length).toBeGreaterThan(frames[0].length / 2)
        expect(animated.map(p => p.material.emissiveIntensity)).not.toEqual(before)
      })
      expect(frames.flat().every(p => p.layers.mask === 1)).toBe(true)
    } finally { pack.disposeTextures() }
  })

  it('keeps individual poses, opacity and emission in animated batches, leaving glass and picking intact', () => {
    const doc = createBlankWorld()
    doc.props = Array.from({ length: 16 }, (_, i) => prop(i, { category: i % 2 ? 'lantern' : 'brazier' }))
    const pack = createFantasyMedievalPack()
    const optics = new MediumTransparency(opticalUniforms())
    try {
      const { batches, scene, nodes } = mount(doc, pack, false, true)
      optics.stage(scene)
      const parts = nodes.flatMap(meshes).filter((m): m is THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> =>
        m.material instanceof THREE.MeshStandardMaterial && m.material.userData.pulsing === true)
      const glass = meshes(nodes[1]).find(m => m.material instanceof THREE.MeshStandardMaterial && m.material.transparent && m.renderOrder === 0)!
      expect(parts.length).toBeGreaterThan(32)
      expect(parts.every(p => plainLampShader(p.material))).toBe(true)
      expect(glass).toBeDefined()
      const render = (t: number) => {
        for (const node of nodes) for (const animate of node.userData.animators) animate(t, 1 / 60)
        batches.renderStable(() => {
          scene.updateMatrixWorld()
          batches.updateEmissiveParts()
          expect(parts.every(part => !part.layers.mask)).toBe(true)
          expect(glass.layers.mask).toBe(1)
        })
        expect(parts.every(part => part.layers.mask === 1)).toBe(true)
      }
      render(0)
      const proxies = meshes(batches.group).filter(m => m.name === 'emissive-parts')
      expect(proxies.map(p => p.renderOrder).sort()).toEqual([0, 0, 1, 2])
      const solids = proxies.filter(p => p.renderOrder === 0)
      expect(solids.every(p => !(p instanceof THREE.BatchedMesh) && p.geometry.hasAttribute('swPulse'))).toBe(true)
      const positions = solids.map(p => p.geometry.attributes.position as THREE.BufferAttribute)
      const revisions = positions.map(p => p.version)
      render(.5)
      expect(positions.map(p => p.version)).toEqual(revisions)
      const core = proxies.find(p => p.renderOrder === 1)!
      expect(proxies.some(p => p instanceof THREE.BatchedMesh)).toBe(false)
      const sources = parts.filter(part => part.renderOrder === 1)
      const old = core.geometry.attributes.swPulse.getX(0)
      const moved = nodes[0]
      moved.position.x += 1.5
      batches.move(moved)
      render(0.75)
      expect(core.geometry.attributes.swPulse.getX(0)).not.toBeCloseTo(old, 4)
      for (const proxy of proxies) {
        const { material } = proxy
        if (!(material instanceof THREE.MeshStandardMaterial)) throw new Error('Missing animated material')
        const members = parts.filter(p => p.renderOrder === proxy.renderOrder && p.material.color.equals(material.color))
        const pulse = proxy.geometry.attributes.swPulse
        let start = 0
        for (const source of members) {
          const sourceVertex = new THREE.Vector3().fromBufferAttribute(source.geometry.attributes.position, 0)
          const world = sourceVertex.applyMatrix4(source.matrixWorld)
          const copied = new THREE.Vector3().fromBufferAttribute(proxy.geometry.attributes.position, start)
          expect(world.distanceTo(copied)).toBeLessThan(.00001)
          expect(pulse.getX(start)).toBeCloseTo(source.material.emissiveIntensity, 5)
          expect(pulse.getY(start)).toBeCloseTo(source.material.opacity, 5)
          start += source.geometry.attributes.position.count
        }
        expect(pulse.count).toBe(start)
      }
      const release = vi.spyOn(core.geometry, 'dispose')
      const shared = vi.spyOn(sources[0].geometry, 'dispose')
      batches.exclude(moved, true)
      batches.renderStable(() => expect(sources[0].layers.mask).toBe(1))
      expect(release).toHaveBeenCalledOnce()
      expect(shared).not.toHaveBeenCalled()
    } finally { optics.dispose(); pack.disposeTextures() }
  })

  it('only accepts exact optical overlays on standard lamp shaders', () => {
    const optics = new MediumTransparency(opticalUniforms())
    const ordinary = new THREE.MeshStandardMaterial({ transparent: true })
    const custom = ordinary.clone(), clipped = ordinary.clone()
    custom.onBeforeCompile = () => {}
    clipped.userData.globalWaterClip = true
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), [ordinary, custom, clipped])
    try {
      optics.stage(mesh)
      expect([ordinary, custom, clipped].map(plainLampShader)).toEqual([true, false, false])
      const key = ordinary.customProgramCacheKey()
      ordinary.customProgramCacheKey = () => key
      expect(plainLampShader(ordinary)).toBe(false)
      optics.reset()
      expect(plainLampShader(ordinary)).toBe(true)
    } finally {
      optics.dispose()
      mesh.geometry.dispose()
      for (const material of mesh.material) material.dispose()
    }
  })

  it('culls per flame and redraws sorted ranges for each camera without texture indirection', () => {
    const material = new THREE.MeshStandardMaterial({ transparent: true, depthWrite: false })
    const g = new THREE.BoxGeometry(1, 1, 1)
    const parts = [-3, -8, -5].map(z => {
      const mesh = new THREE.Mesh(g, material)
      mesh.position.z = z
      mesh.renderOrder = 1
      mesh.updateMatrixWorld()
      return mesh
    })
    const batch = buildEmissiveBatch(parts)
    const mesh = batch.proxy
    const camera = new THREE.PerspectiveCamera(50, 1, .1, 30)
    const render = (z: number, reverse: boolean) => {
      camera.position.z = z
      camera.rotation.y = reverse ? Math.PI : 0
      camera.updateMatrixWorld()
      mesh.onBeforeRender({} as THREE.WebGLRenderer, new THREE.Scene(), camera, mesh.geometry, material, new THREE.Group())
      const { drawRange, index } = mesh.geometry
      return Array.from({ length: drawRange.count / g.index!.count }, (_, i) =>
        Math.floor(index!.getX(i * g.index!.count) / g.attributes.position.count))
    }
    try {
      expect(render(0, false)).toEqual([1, 2, 0])
      expect(render(-4, false)).toEqual([1, 2])
      expect(render(-9, false)).toEqual([])
      expect(render(-9, true)).toEqual([0, 2, 1])
      expect(render(0, false)).toEqual([1, 2, 0])
      const index = mesh.geometry.index!
      const version = index.version
      expect(render(0, false)).toEqual([1, 2, 0])
      expect(index.version).toBe(version)
    } finally { batch.dispose(); g.dispose(); material.dispose() }
  })

  it('balances overview cells without leaving thin edge strips in their own draw batches', () => {
    const doc = createBlankWorld({ widthMm: 134_000, heightMm: 134_000 })
    const positions = [1500, 32_000, 64_000, 66_000, 97_000, 133_000]
    doc.props = positions.flatMap((x, column) => positions.map((y, row) => prop(0, {
      id: `site-${column}-${row}`, positionMm: { x, y },
    })))
    const geometry = new THREE.BoxGeometry()
    const material = new THREE.MeshStandardMaterial()
    const { batches, nodes, root } = mount(doc, fixture(() => ({ object: new THREE.Mesh(geometry, material) })))
    batches.renderStable(() => {
      const proxies = batches.group.children as THREE.InstancedMesh[]
      expect(proxies.map(proxy => proxy.count).sort((a, b) => a - b)).toEqual([4, 8, 8, 16])
      expect(root.children).toEqual([])
      for (const proxy of proxies) {
        proxy.computeBoundingBox()
        expect(proxy.boundingBox!.getSize(new THREE.Vector3()).x).toBeLessThan(72)
      }
    })
    expect(root.children).toEqual(nodes)
  })

  it('groups multi-material meshes only with the same ordered material identities', () => {
    const doc = createBlankWorld()
    doc.props = Array.from({ length: 4 }, (_, i) => prop(i))
    const geometry = new THREE.BoxGeometry()
    geometry.groups.forEach((group, i) => { group.materialIndex = i % 2 })
    const wood = new THREE.MeshStandardMaterial({ color: '#bd945a' })
    const metal = new THREE.MeshStandardMaterial({ color: '#606468', metalness: 0.65 })
    const glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.7 })
    const material = [[wood, metal], [wood, metal], [metal, wood], [wood, glass]]
    const pack = fixture((_three, source) => ({ object: new THREE.Mesh(geometry, material[Number(source.id.slice(5))]) }))
    const { batches, nodes } = mount(doc, pack)
    const originals = nodes.map(node => meshes(node)[0])
    const masks = () => originals.map(mesh => mesh.layers.mask)
    batches.render(() => {
      const [batch] = batches.group.children as THREE.InstancedMesh[]
      expect(batches.group.children).toHaveLength(1)
      expect(batch.geometry).toBe(geometry)
      expect(batch.material).toEqual([wood, metal])
      expect(batch.count).toBe(2)
      expect(masks()).toEqual([0, 0, 1, 1])
    })
    expect(masks()).toEqual([1, 1, 1, 1])
    material[1].reverse()
    batches.render(() => {
      expect((batches.group.children[0] as THREE.InstancedMesh).material).toEqual([metal, wood])
      expect(masks()).toEqual([1, 0, 0, 1])
    })
    expect(masks()).toEqual([1, 1, 1, 1])
  })
})
