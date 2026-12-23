import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BoxGeometry, BufferGeometry, Color, DataTexture, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, PlaneGeometry, Vector3,
} from 'three'
import { createBlankWorld, filterSceneForAudience, type ResolvedMaskVolumeV2 } from '@sceneweave/core'
import { compileGeology, excavationWallSegments } from '@sceneweave/terrain'
import { exportThreeGroupToGlb } from './glb-plugin.js'
import { redactMaskedGeometry } from './glb-privacy.js'
import { buildUvttDocument } from './uvtt-exporter.js'

const rect = (x: number, y: number, width: number, height: number) => [
  { x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height },
]
const cover: ResolvedMaskVolumeV2 = { id: 'mask:0', floorId: 'base',
  outerMm: rect(1000, 1000, 4000, 4000), holesMm: [], bottomElevationMm: 0, topElevationMm: 3000 }

afterEach(() => { vi.unstubAllGlobals() })

describe('spatial player exports', () => {
  it('uses exact host sections on the editing floor and adds no lines for a private excavation', () => {
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 10000 })
    doc.terrainAreas = []
    const host = doc.floors[0]
    host.boundsMm = { x: 0, y: 0, width: 12000, height: 10000 }
    host.heightfield = { originMm: { x: 0, y: 0 }, cols: 13, rows: 11, cellSizeMm: 1000, rleMm: [143, 8500] }
    const edit = { ...host, id: 'caverns', terrainDomain: 'none' as const, heightfield: undefined, index: 1, elevationMm: 2000 }
    doc.floors.push(edit)
    doc.excavations = [{ id: 'passage', floorId: edit.id, terrainFloorId: host.id, visibility: 'public',
      bottomElevationMm: 2000, clearHeightMm: 3000, polygonMm: rect(3000, 2000, 6000, 3000) }]
    const visible = filterSceneForAudience(doc, 'player')
    compileGeology(visible)
    const [, view] = visible.floors
    expect(excavationWallSegments(view)).toHaveLength(4)
    expect(buildUvttDocument(view).line_of_sight).toHaveLength(4)
    expect(buildUvttDocument(visible.floors[0]).line_of_sight).toEqual([])
    doc.excavations[0].visibility = 'gm'
    const hidden = filterSceneForAudience(doc, 'player')
    compileGeology(hidden)
    expect(hidden.floors[1].excavations).toBeUndefined()
    expect(buildUvttDocument(hidden.floors[1]).line_of_sight).toEqual([])
  })

  it('clips hidden spans out of UVTT walls and closes the player mask perimeter', () => {
    const doc = createBlankWorld({ theme: 'indoor' })
    const floorId = doc.floors[0].id
    doc.relations = { enabled: false, spatialVersion: 1 }
    doc.privacyMasks.push({ id: 'mask', floorId, polygonMm: cover.outerMm, preservePublicRooms: false,
      bottomElevationMm: 0, topElevationMm: 3000 })
    doc.walls.push({ id: 'edge', floorId, startMm: { x: 0, y: 2000 }, endMm: { x: 6000, y: 2000 },
      heightMm: 2800, thicknessMm: 120, blocksSight: true, blocksMovement: true,
      elevationMm: 0, roomIds: [], openings: [], style: 'tavern-masonry' })
    const view = filterSceneForAudience(doc, 'player').floors[0]
    const result = buildUvttDocument(view, { gridSizeMm: 1000 })
    expect(result.line_of_sight).toHaveLength(6)
    expect(result.line_of_sight.slice(0, 2)).toEqual([
      [{ x: 0, y: 2 }, { x: 1, y: 2 }], [{ x: 5, y: 2 }, { x: 6, y: 2 }],
    ])
  })

  it('removes hidden vertices, names and helpers from the GLB while retaining the opaque cover and neighbouring storey', async () => {
    vi.stubGlobal('FileReader', class {
      result?: ArrayBuffer
      onloadend?: () => void
      readAsArrayBuffer(blob: Blob) {
        void blob.arrayBuffer().then(result => { this.result = result; this.onloadend?.() })
      }
    })
    const root = new Group(), inner = new Group()
    root.add(inner)
    inner.position.set(3, 1, 3)
    const secret = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial())
    secret.name = 'secret rock'
    secret.userData.rockSurface = true
    secret.material.name = 'secret rock material'
    const atlas = new DataTexture(new Uint8Array([65, 100, 43, 0]), 1, 1)
    atlas.name = 'secret leaf atlas'
    const leaves = new Mesh(new PlaneGeometry(1, 2), new MeshStandardMaterial({ map: atlas, alphaTest: .44 }))
    leaves.name = 'secret hanging leaves'
    inner.add(secret, leaves)
    const marker = new Mesh(new BoxGeometry(), new MeshStandardMaterial())
    marker.position.set(3, 1, 3)
    marker.name = 'secret imported extras'
    marker.userData.privacyMask = true
    const above = new Mesh(new BoxGeometry(), new MeshStandardMaterial())
    above.position.set(3, 6, 3)
    above.name = 'upper'
    const layer = above.clone()
    layer.name = 'overlapped surface'
    layer.userData.hideInStaticExport = true
    const plane = new Mesh(new PlaneGeometry(8, 2, 8, 2), new MeshStandardMaterial())
    plane.position.set(3, 1.5, 3)
    plane.name = 'wall'
    root.add(marker, above, layer, plane)
    const glb = await exportThreeGroupToGlb(root, { playerMasks: [cover] })
    const bytes = new DataView(glb.buffer, glb.byteOffset, glb.byteLength)
    const length = bytes.getUint32(12, true)
    const json = new TextDecoder().decode(glb.subarray(20, 20 + length))
    expect(json).not.toMatch(/secret|overlapped surface/)
    expect(json).toContain('player-privacy-mask')
    expect(json).toContain('upper')
    const model = JSON.parse(json)
    expect(model.images).toBeUndefined()
    const mesh = model.nodes.find((node: { name: string }) => node.name === 'wall').mesh
    const position = model.meshes[mesh].primitives[0].attributes.POSITION
    const accessor = model.accessors[position], buffer = model.bufferViews[accessor.bufferView]
    const offset = 28 + length + (buffer.byteOffset ?? 0) + (accessor.byteOffset ?? 0)
    expect(accessor.count).toBeGreaterThan(0)
    for (let i = 0; i < accessor.count; i++) {
      const x = bytes.getFloat32(offset + (buffer.byteStride ?? 12) * i, true)
      expect(Math.abs(x)).toBeGreaterThanOrEqual(2 - 1e-5)
    }
    expect(plane.geometry.index).not.toBeNull()
    expect(plane.geometry.boundingBox).toBeNull()
    expect(inner.children).toEqual([secret, leaves])
  })

  it('retains a public atrium inside a cover and removes a hidden instance and its colour', () => {
    const root = new Group()
    const mesh = new Mesh(new PlaneGeometry(6, 6), new MeshStandardMaterial())
    mesh.rotation.x = -Math.PI / 2
    mesh.position.set(3, 1, 3)
    const batch = new InstancedMesh(new BoxGeometry(.2, .2, .2), mesh.material, 3)
    batch.setMatrixAt(0, new Matrix4().makeTranslation(2, 1, 2))
    batch.setMatrixAt(1, new Matrix4().makeTranslation(10, 1, 2))
    batch.setMatrixAt(2, new Matrix4().makeTranslation(3, 1, 3))
    batch.setColorAt(0, new Color(1, 0, 0))
    batch.setColorAt(1, new Color(0, 1, 0))
    batch.setColorAt(2, new Color(0, 0, 1))
    root.add(mesh, batch)
    const owned = new Set<BufferGeometry>()
    const opaque = redactMaskedGeometry(root, [{ ...cover, holesMm: [rect(2500, 2500, 1000, 1000)] }], owned)
    expect(owned.size).toBe(2)
    expect(opaque?.material.transparent).toBe(false)
    // Eight triangles per cap, two per edge on each of two rings.
    expect(opaque?.geometry.getAttribute('position').count).toBe(32 * 3)
    const pos = mesh.geometry.getAttribute('position')
    let surface = 0
    const at = (i: number) => new Vector3().fromBufferAttribute(pos, i)
    for (let i = 0; i < pos.count; i += 3) {
      surface += at(i + 1).sub(at(i)).cross(at(i + 2).sub(at(i))).length() / 2
    }
    expect(surface).toBeCloseTo(36 - 16 + 1, 5)
    expect(batch.count).toBe(2)
    expect(batch.instanceColor?.count).toBe(2)
    expect(batch.instanceColor?.getY(0)).toBe(1)
    expect(batch.instanceMatrix.array[12]).toBe(10)
    expect(batch.instanceColor?.getZ(1)).toBe(1)
    expect(batch.instanceMatrix.array[28]).toBe(3)
  })

  it('clips a transformed wall through two covered storeys and preserves the visible gap between them', () => {
    const root = new Group(), floor = new Group()
    root.position.set(3, 0, 3)
    floor.position.y = 4
    floor.rotation.y = Math.PI / 4
    root.add(floor)
    const wall = new Mesh(new PlaneGeometry(1, 10, 1, 4), new MeshStandardMaterial())
    floor.add(wall)
    const other = { ...cover, floorId: 'upper', id: 'v2', bottomElevationMm: 5000, topElevationMm: 8000 }
    const mask = redactMaskedGeometry(root, [cover, other], new Set())
    expect(mask?.geometry.getAttribute('position').count).toBe(2 * 12 * 3)
    const p = wall.geometry.getAttribute('position')
    let area = 0
    const at = (i: number) => new Vector3().fromBufferAttribute(p, i).applyMatrix4(wall.matrixWorld)
    for (let i = 0; i < p.count; i += 3) {
      const a = at(i), b = at(i + 1), c = at(i + 2)
      const lo = Math.min(a.y, b.y, c.y), hi = Math.max(a.y, b.y, c.y)
      expect(hi <= 0 || (lo >= 3 && hi <= 5) || lo >= 8).toBe(true)
      area += b.sub(a).cross(c.sub(a)).length() / 2
    }
    expect(area).toBeCloseTo(4, 5)
  })
})
