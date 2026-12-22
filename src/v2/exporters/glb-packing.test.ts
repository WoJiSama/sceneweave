import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BoxGeometry, Color, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, PlaneGeometry } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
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

describe('static GLB resource sharing', () => {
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
