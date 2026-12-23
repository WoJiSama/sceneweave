import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BoxGeometry, Color, DataArrayTexture, DataTexture, DoubleSide, Float32BufferAttribute, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial,
  PlaneGeometry, RGFormat, SRGBColorSpace } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { windowGlazing } from '../render/three/building-detail-meshes.js'
import { ResourceTracker } from '../render/three/resource-tracker.js'
import { exportThreeGroupToGlb } from './glb-plugin.js'

beforeEach(() => {
  vi.stubGlobal('FileReader', class {
    result?: ArrayBuffer
    onloadend?: () => void
    readAsArrayBuffer(blob: Blob) {
      void blob.arrayBuffer().then(result => { this.result = result; this.onloadend?.() })
    }
  })
})
afterEach(() => vi.unstubAllGlobals())

function documentOf(bytes: Uint8Array) {
  const header = new DataView(bytes.buffer, bytes.byteOffset)
  expect(header.getUint32(8, true)).toBe(bytes.byteLength)
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + header.getUint32(12, true))))
}

async function read(bytes: Uint8Array) {
  return (await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(bytes.slice().buffer, '')).scene
}

// Stand in for the browser's codecs, carrying the exact RGBA bytes through
// GLTFExporter, the packed BIN and GLTFLoader's embedded-image path.
function textureCanvas(webp = false) {
  class Canvas {
    width = 0
    height = 0
    pixels: Uint8ClampedArray = new Uint8ClampedArray()
    getContext() {
      return {
        canvas: this,
        createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
        putImageData: (pixels: { data: Uint8ClampedArray }) => { this.pixels = pixels.data.slice() },
        getImageData: () => ({ data: this.pixels.slice() }),
        drawImage: (other: Canvas) => { this.pixels = other.pixels.slice() },
      }
    }
    toDataURL() { return webp ? 'data:image/webp;base64,' : 'data:image/png;base64,' }
    toBlob(resolve: (blob: Blob) => void, type: string) {
      expect(this.pixels).toHaveLength(this.width * this.height * 4)
      resolve(new Blob([new Uint16Array([this.width, this.height]), new Uint8Array(this.pixels)], { type }))
    }
  }
  vi.stubGlobal('HTMLCanvasElement', Canvas)
  vi.stubGlobal('document', { createElement: () => new Canvas() })
  vi.stubGlobal('self', { URL })
  const decode = vi.fn(async (blob: Blob) => {
    const bytes = await blob.arrayBuffer()
    const [width, height] = new Uint16Array(bytes, 0, 2)
    return { width, height, data: new Uint8Array(bytes, 4) }
  })
  vi.stubGlobal('createImageBitmap', decode)
  return decode
}

describe('static GLB resource sharing', () => {
  it('exports the complete ecology rest pose with one MASK PNG and clips it to the player projection', async () => {
    textureCanvas(true)
    const root = new Group(), ecology = new Group()
    ecology.name = 'edge-ecology'
    ecology.userData = { edgeEcology: true, runtime: 'private-runoff-uniform-table' }
    root.add(ecology)
    const geometry = new BoxGeometry(.6, .6, .6)
    const vertexCount = geometry.getAttribute('position').count
    geometry.setAttribute('aEcoWind', new Float32BufferAttribute(new Float32Array(vertexCount * 4).fill(.14), 4))
    const rest = geometry.getAttribute('position').array.slice()
    geometry.setDrawRange(0, 3)
    const atlas = new DataTexture(new Uint8Array(512 * 512 * 4).fill(180), 512, 512)
    atlas.name = 'Edge botanical atlas'
    atlas.colorSpace = SRGBColorSpace
    const foliage = new MeshStandardMaterial({ map: atlas, side: DoubleSide, alphaTest: .43 })
    const opaque = new MeshStandardMaterial({ color: 0x4a392c })
    const leaf = new Mesh(geometry, foliage), hanging = new Mesh(geometry, foliage.clone()), stem = new Mesh(geometry, opaque)
    leaf.name = 'edge-shrub'
    hanging.name = 'edge-cascade'
    stem.name = 'edge-stem'
    leaf.position.x = 2
    hanging.position.x = 4
    stem.position.x = 5
    leaf.onBeforeRender = () => { throw new Error('Static export rendered the live wind mesh') }
    const privateLeaf = new Mesh(geometry, foliage)
    privateLeaf.name = 'masked-foliage'
    const helper = new Mesh(geometry, foliage)
    helper.name = 'runoff-runtime-helper'
    helper.userData.exportExclude = true
    ecology.add(leaf, hanging, stem, privateLeaf, helper)
    const playerMasks = [{ id: 'private-pocket', floorId: 'base', bottomElevationMm: -1000, topElevationMm: 1000,
      outerMm: [{ x: -1000, y: -1000 }, { x: 1000, y: -1000 }, { x: 1000, y: 1000 }, { x: -1000, y: 1000 }], holesMm: [] }]
    const exported = await exportThreeGroupToGlb(root, { compact: true, playerMasks })
    const doc = documentOf(exported)
    expect(doc.images).toEqual([expect.objectContaining({ mimeType: 'image/png' })])
    expect(JSON.stringify(doc)).not.toMatch(/aEco|_AECO|private-runoff|runoff-runtime-helper|masked-foliage/)
    const scene = await read(exported)
    const first = scene.getObjectByName(leaf.name) as Mesh<BoxGeometry, MeshStandardMaterial>
    const second = scene.getObjectByName(hanging.name) as Mesh<BoxGeometry, MeshStandardMaterial>
    const core = scene.getObjectByName(stem.name) as Mesh<BoxGeometry, MeshStandardMaterial>
    expect(first.material.map).toBe(second.material.map)
    expect(first.material).toMatchObject({ transparent: false, alphaTest: .43 })
    expect(core.material).toMatchObject({ map: null, transparent: false, alphaTest: 0 })
    expect(first.geometry.index!.count).toBe(36)
    expect(first.position.x).toBe(2)
    expect(first.geometry.getAttribute('position').getX(0)).toBeCloseTo(geometry.getAttribute('position').getX(0), 4)
    expect((scene.getObjectByName('player-privacy-mask') as Mesh).material).toMatchObject({ transparent: false })
    expect(geometry.drawRange).toEqual({ start: 0, count: 3 })
    expect(geometry.getAttribute('aEcoWind').count).toBe(vertexCount)
    expect(geometry.getAttribute('position').array).toEqual(rest)
  })

  it('separates packed runtime glazing into exact sRGB base and emissive PNGs', async () => {
    textureCanvas(true)
    const tracker = new ResourceTracker(), root = new Group()
    const original = new MeshStandardMaterial({ emissive: '#ffbb88', emissiveIntensity: .7 })
    const glazing = windowGlazing(tracker, original, 'modern-panel')
    const map = glazing.map as DataTexture
    const bytes = map.image.data!.slice()
    const emission = map.userData.glazingEmissiveSrgb as Uint8Array
    const facade = tracker.trackObject(new Mesh(new PlaneGeometry(), glazing))
    facade.name = 'glazing'
    root.add(facade)
    try {
      const exported = await exportThreeGroupToGlb(root, { compact: true })
      const doc = documentOf(exported)
      expect(doc.images.map(({ mimeType }: { mimeType: string }) => mimeType)).toEqual(['image/png', 'image/png'])
      const scene = await read(exported)
      const { material } = scene.getObjectByName(facade.name) as Mesh<PlaneGeometry, MeshStandardMaterial>
      const albedo = (material.map!.image as { data: Uint8Array }).data
      const emissive = (material.emissiveMap!.image as { data: Uint8Array }).data
      expect(material.transparent).toBe(false)
      for (const i of [0, 220, 2500, 4095]) {
        const offset = i * 4
        expect([...albedo.slice(offset, offset + 4)]).toEqual([...bytes.slice(offset, offset + 3), 255])
        expect([...emissive.slice(offset, offset + 4)]).toEqual([emission[i], emission[i], emission[i], 255])
      }
      expect(glazing.emissiveMap).toBe(map)
      expect(map.image.data).toEqual(bytes)
    } finally {
      tracker.disposeAll()
      original.dispose()
    }
  })

  it.each([false, true])('keeps the filtered rock instances and discards runtime geology in compact=%s', async compact => {
    textureCanvas()
    const geometry = new BoxGeometry(1, 1, 1)
    const group = new Group()
    group.name = 'rock-masses'
    geometry.userData = { private: 'rock-private-geometry' }
    const library = new DataTexture(null, 1024, 1024)
    const xy = new DataTexture(null, 1024, 1024, RGFormat)
    const controls = new DataTexture(new Uint8Array(4).fill(203), 512, 512)
    const contact = new DataArrayTexture(null, 128, 128, 4)
    for (const map of [library, xy, controls]) map.userData.rockPbrRuntime = true
    library.name = 'runtime-triplanar'
    contact.name = 'rock-contact-atlas'
    const palette = [0xa17c52, 0x5b666f, 0xc8c7c4]
    const families = ['sandstone', 'basalt', 'granite']
    for (const [i, name] of families.entries()) {
      const stone = new MeshStandardMaterial({ color: palette[i], roughness: .92, map: library, normalMap: xy,
        metalness: .9, roughnessMap: controls, metalnessMap: controls, aoMap: contact })
      stone.userData = { private: 'rock-private-material' }
      stone.onBeforeCompile = () => { throw new Error('Static export called a rock shader') }
      const mass = new InstancedMesh(geometry, stone, 2)
      mass.name = name + '-mass'
      mass.userData = { rockMassHosts: ['private-rock-host'] }
      mass.setMatrixAt(0, new Matrix4().makeTranslation(i + 3, 0, 0))
      mass.setMatrixAt(1, new Matrix4())
      mass.setColorAt(0, new Color(1.08, .75, .5))
      mass.setColorAt(1, new Color(.25, .25, .25))
      group.add(mass)
    }
    const playerMasks = [{ id: 'rock-private-mask', floorId: 'base', bottomElevationMm: -2000, topElevationMm: 2000,
      outerMm: [{ x: -1000, y: -1000 }, { x: 1000, y: -1000 }, { x: 1000, y: 1000 }, { x: -1000, y: 1000 }], holesMm: [] }]
    const bytes = await exportThreeGroupToGlb(group, { compact, playerMasks })
    const doc = documentOf(bytes)
    expect(bytes.byteLength).toBeLessThan(25_000_000)
    expect(doc.extensionsUsed).toContain('EXT_mesh_gpu_instancing')
    expect(doc.images).toHaveLength(3)
    expect(doc.images.every((image: { uri?: string }) => !image.uri)).toBe(true)
    expect(JSON.stringify(doc)).not.toMatch(/runtime-triplanar|rock-contact-atlas|rock-private-|private-rock-host/)
    const scene = await read(bytes)
    expect((scene.getObjectByName('player-privacy-mask') as Mesh).material).toMatchObject({ transparent: false })
    const masses = families.map(name => scene.getObjectByName(name + '-mass') as InstancedMesh<BoxGeometry, MeshStandardMaterial>)
    expect(masses.map(mass => mass.material.color.getHex())).toEqual(palette)
    for (const [i, mass] of masses.entries()) {
      expect(mass).toBeInstanceOf(InstancedMesh)
      expect(mass.count).toBe(1)
      const transform = new Matrix4()
      mass.getMatrixAt(0, transform)
      expect(transform.elements[12]).toBe(i + 3)
      expect([...mass.instanceColor!.array]).toEqual([1, .75, .5])
      expect(mass.material.metalness).toBe(0)
      expect(mass.material.aoMap).toBeNull()
      expect(mass.material.map).toBe(masses[0].material.map)
      expect(mass.material.map?.image).toMatchObject({ width: 64, height: 64 })
      const rough = mass.material.roughnessMap!.image as { width: number; data: Uint8Array }
      expect(rough.width).toBe(64)
      expect(rough.data.every((v, index) => index % 4 !== 2 || v === 0)).toBe(true)
    }
    const source = group.children[0] as InstancedMesh<BoxGeometry, MeshStandardMaterial>
    expect(source.count).toBe(2)
    expect(source.material.metalnessMap).toBe(controls)
    expect(source.instanceColor!.getX(0)).toBeCloseTo(1.08)
  })

  it('isolates the default rock PBR maps and clamps only the export copy before 8-bit colour quantization', async () => {
    textureCanvas()
    const root = new Group(), geometry = new PlaneGeometry(8, 4, 32, 16)
    const uv = geometry.getAttribute('uv'), normal = geometry.getAttribute('normal')
    uv.setXY(0, 4, 2)
    normal.setXYZ(0, 1, 0, 0)
    const colors = new Float32BufferAttribute(new Float32Array(uv.count * 3).fill(.6), 3)
    colors.setXYZ(0, 1.15, -.1, .42)
    geometry.setAttribute('color', colors)
    const stone = new MeshStandardMaterial({ color: 0xb3a18a, vertexColors: true, roughness: .91 })
    const shader = vi.fn()
    stone.onBeforeCompile = shader
    const rock = new Mesh(geometry, stone)
    rock.name = 'rock'
    rock.userData = { rockSurface: true, weldedTerrain: true }
    const other = new Mesh(geometry, stone.clone())
    other.name = 'other-rock'
    other.userData.rockSurface = true
    const atlas = new DataTexture(new Uint8Array([57, 111, 186, 255]), 1, 1)
    atlas.colorSpace = SRGBColorSpace
    const customMaterial = new MeshStandardMaterial({ map: atlas })
    customMaterial.userData.surfaceAssetRef = { source: 'embedded', assetId: 'user-stone' }
    const custom = new Mesh(new PlaneGeometry(), customMaterial)
    custom.name = 'painted-rock'
    custom.userData.rockSurface = true
    const ordinary = new Mesh(new PlaneGeometry(), stone)
    ordinary.name = 'ordinary'
    root.add(rock, other, custom, ordinary)
    const sourceVersion = atlas.source.version

    const bytes = await exportThreeGroupToGlb(root, { compact: true })
    const doc = documentOf(bytes)
    expect(doc.images).toHaveLength(4)
    const node = doc.nodes.find((n: { name: string }) => n.name === 'rock')
    const prim = doc.meshes[node.mesh].primitives[0]
    expect(doc.accessors[prim.attributes.COLOR_0]).toMatchObject({ componentType: 5121, normalized: true })
    expect(doc.materials[prim.material].pbrMetallicRoughness).toHaveProperty('metallicRoughnessTexture')
    expect(doc.materials[prim.material]).toHaveProperty('normalTexture')
    expect(node.extras).toBeUndefined()
    const scene = await read(bytes)
    const loaded = scene.getObjectByName('rock') as Mesh<PlaneGeometry, MeshStandardMaterial>
    const rgba = loaded.geometry.getAttribute('color')
    expect([rgba.getX(0), rgba.getY(0), rgba.getZ(0)]).toEqual([1, 0, 107 / 255])
    expect(rgba.array.every((value: number) => value >= 0 && value <= 255)).toBe(true)
    expect(loaded.geometry.getAttribute('normal').getX(0)).toBe(1)
    expect(loaded.geometry.getAttribute('uv').getX(0)).toBe(4)
    expect(loaded.material.map?.image).toMatchObject({ width: 64, height: 64 })
    const loadedOther = scene.getObjectByName('other-rock') as Mesh<PlaneGeometry, MeshStandardMaterial>
    expect(loadedOther.material.map).toBe(loaded.material.map)
    const painted = scene.getObjectByName('painted-rock') as Mesh<PlaneGeometry, MeshStandardMaterial>
    expect(painted.material.map?.image).toMatchObject({ data: new Uint8Array([57, 111, 186, 255]) })
    expect(painted.material.normalMap).toBeNull()
    expect((scene.getObjectByName('ordinary') as Mesh<PlaneGeometry, MeshStandardMaterial>).material.map).toBeNull()

    expect(rock.geometry).toBe(geometry)
    expect(geometry.getAttribute('color')).toBe(colors)
    expect(colors.getX(0)).toBeCloseTo(1.15)
    expect(colors.getY(0)).toBeCloseTo(-.1)
    expect(stone.onBeforeCompile).toBe(shader)
    expect([stone.map, stone.normalMap, stone.roughnessMap]).toEqual([null, null, null])
    expect(custom.material).toBe(customMaterial)
    expect(customMaterial.map).toBe(atlas)
    expect(atlas.source.version).toBe(sourceVersion)
  })

  it.each([false, true])('round-trips a shared alpha-cutout atlas as one embedded PNG (compact %s)', async compact => {
    const decode = textureCanvas(true)
    const pixels = new Uint8Array(256 * 256 * 4)
    for (let i = 0; i < pixels.length; i += 4) pixels.set([86, 127, 31, [0, 112, 113, 255][(i / 4) % 4]], i)
    const atlas = new DataTexture(pixels, 256, 256)
    atlas.colorSpace = SRGBColorSpace
    const source = atlas.source
    const first = new MeshStandardMaterial({ map: atlas, alphaTest: .44, transparent: false, side: DoubleSide })
    const second = new MeshStandardMaterial({ map: atlas.clone(), alphaTest: .46, transparent: false, side: DoubleSide })
    const root = new Group()
    const a = new Mesh(new PlaneGeometry(), first), b = new Mesh(new PlaneGeometry(), second)
    a.name = 'first-leaves'
    b.name = 'second-leaves'
    root.add(a, b)
    const version = source.version

    const bytes = await exportThreeGroupToGlb(root, { compact })
    const doc = documentOf(bytes)
    expect(bytes.length).toBeLessThan(25_000_000)
    expect(doc.images).toEqual([expect.objectContaining({ mimeType: 'image/png' })])
    expect(doc.images[0].uri).toBeUndefined()
    expect(doc.textures).toHaveLength(1)
    expect(doc.materials).toEqual([.44, .46].map(alphaCutoff => expect.objectContaining({ alphaMode: 'MASK', alphaCutoff,
      pbrMetallicRoughness: expect.objectContaining({ baseColorTexture: { index: 0, texCoord: 0 } }) })))
    const scene = await read(bytes)
    const materials = ['first-leaves', 'second-leaves'].map(name => (scene.getObjectByName(name) as Mesh<PlaneGeometry, MeshStandardMaterial>).material)
    expect(materials.map(mat => mat.alphaTest)).toEqual([.44, .46])
    expect(materials.every(mat => !mat.transparent && mat.side === DoubleSide)).toBe(true)
    expect(materials[0].map).toBe(materials[1].map)
    expect(materials[0].map?.image).toMatchObject({ width: 256, height: 256 })
    const decoded = (materials[0].map!.image as { data: Uint8Array }).data
    for (let i = 3; i < pixels.length; i += 4) if (decoded[i] !== pixels[i]) throw new Error('Leaf atlas alpha changed')
    expect(decode).toHaveBeenCalledTimes(1)
    expect(first.map).toBe(atlas)
    expect(source.version).toBe(version)
  })

  it('normalizes export-only normals, including degenerate vertices, without changing the source', async () => {
    const root = new Group(), geometry = new PlaneGeometry()
    const normal = geometry.getAttribute('normal')
    normal.setXYZ(0, 0, 0, 0)
    normal.setXYZ(1, 0, 0, 2)
    root.add(new Mesh(geometry, new MeshStandardMaterial()))
    const model = await read(await exportThreeGroupToGlb(root))
    const decoded = (model.children[0].children[0] as Mesh).geometry.getAttribute('normal')
    expect(decoded.getX(0)).toBe(1)
    expect(decoded.getZ(1)).toBe(1)
    expect(geometry.getAttribute('normal')).toBe(normal)
    expect(normal.getX(0)).toBe(0)
    expect(normal.getZ(1)).toBe(2)
  })

  it('welds full vertex tuples without merging UVs or normals across seams, and shares only matching meshes', async () => {
    const root = new Group(), wall = new BoxGeometry(1, 2, 3, 6, 6, 6).toNonIndexed()
    const paint = new MeshStandardMaterial({ color: 0x754432 })
    paint.userData.internal = 'do-not-serialize'
    wall.userData.internal = 'do-not-serialize'
    root.add(new Mesh(wall, paint), new Mesh(wall.clone(), paint.clone()),
      new Mesh(wall.clone(), new MeshStandardMaterial({ color: 0x332211 })))
    const bytes = await exportThreeGroupToGlb(root)
    const doc = documentOf(bytes)
    expect(doc.meshes).toHaveLength(2)
    expect(doc.materials).toHaveLength(2)
    expect(JSON.stringify(doc)).not.toContain('do-not-serialize')
    const [a, b] = doc.meshes.map((entry: { primitives: object[] }) => entry.primitives[0])
    expect(a.attributes).toEqual(b.attributes)
    const reload = await read(bytes)
    const mesh = reload.children[0].children[0] as Mesh
    expect(mesh.geometry.index).toBeTruthy()
    const expanded = mesh.geometry.toNonIndexed()
    for (const attr of ['position', 'normal', 'uv']) {
      expect(expanded.getAttribute(attr).array).toEqual(wall.getAttribute(attr).array)
    }
    expect(wall.index).toBeNull()
    expect(paint.userData.internal).toBe('do-not-serialize')
  })

  it('encodes only on request, preserves instance transforms and round-trips with the actual Three decoder', async () => {
    const root = new Group()
    const geometry = new PlaneGeometry(11.1263, 5.003, 48, 48)
    const mesh = new InstancedMesh(geometry, new MeshStandardMaterial(), 2)
    mesh.setMatrixAt(0, new Matrix4().makeTranslation(1, 4, 5))
    mesh.setMatrixAt(1, new Matrix4().makeTranslation(4, 6, 7))
    mesh.setColorAt(0, new Color(0, 1, 0))
    mesh.setColorAt(1, new Color(1, 0, 0))
    root.add(mesh)
    const large = await exportThreeGroupToGlb(root)
    const small = await exportThreeGroupToGlb(root, { compact: true })
    expect(documentOf(large).extensionsRequired).not.toContain('EXT_meshopt_compression')
    expect(documentOf(small).extensionsRequired).toContain('EXT_meshopt_compression')
    expect(small.length).toBeLessThan(large.length / 2)
    const scene = await read(small)
    const result = scene.children[0].children[0] as InstancedMesh
    expect(result.instanceMatrix.array).toEqual(mesh.instanceMatrix.array)
    expect(result.instanceColor?.array).toEqual(mesh.instanceColor?.array)
    const position = result.geometry.getAttribute('position')
    expect(position.count).toBe(geometry.getAttribute('position').count)
    expect(position.getX(0)).toBeCloseTo(-11.1263 / 2, 4)
    expect(result.geometry.getAttribute('normal').getZ(24)).toBeCloseTo(1, 4)
    expect(result.geometry.index?.count).toEqual(geometry.index?.count)
  })

  it('keeps all clipped position bits and an opaque seal, without reintroducing private nodes', async () => {
    const root = new Group()
    const wall = new Mesh(new PlaneGeometry(6, 3, 80, 20), new MeshStandardMaterial())
    wall.name = 'wall'
    const hidden = new Mesh(new BoxGeometry(.5, .5, .5), wall.material)
    hidden.name = 'concealed'
    root.add(wall, hidden)
    const playerMasks = [{ id: 'mask', floorId: 'base', bottomElevationMm: -2000, topElevationMm: 2000,
      outerMm: [{ x: -987, y: -1000 }, { x: 1357, y: -1000 }, { x: 1357, y: 1000 }, { x: -987, y: 1000 }], holesMm: [] }]
    const plain = await read(await exportThreeGroupToGlb(root, { playerMasks }))
    const bytes = await exportThreeGroupToGlb(root, { playerMasks, compact: true })
    expect(JSON.stringify(documentOf(bytes))).not.toContain('concealed')
    const compact = await read(bytes)
    const cover = compact.getObjectByName('player-privacy-mask') as Mesh
    expect((cover.material as MeshStandardMaterial).transparent).toBe(false)
    const position = (compact.getObjectByName('wall') as Mesh).geometry.getAttribute('position')
    expect(position.array).toEqual((plain.getObjectByName('wall') as Mesh).geometry.getAttribute('position').array)
    for (let i = 0; i < position.count; i++) {
      expect(position.getX(i) <= -.98699 || position.getX(i) >= 1.35699).toBe(true)
    }
    expect(root.children).toContain(hidden)
    expect(JSON.stringify(documentOf(await exportThreeGroupToGlb(root)))).toContain('concealed')
  })
})
