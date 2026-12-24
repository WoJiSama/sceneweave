import { afterEach, describe, expect, it, vi } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import {
  BoxGeometry, BufferGeometry, Color, DataTexture, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, PlaneGeometry, Raycaster, Vector3,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createBlankWorld, filterSceneForAudience, type OpeningV2, type PropV2, type ResolvedMaskVolumeV2,
  type WallV2, type WorldDocumentV2 } from '@sceneweave/core'
import { compileGeology, compileSpatialQuery, excavationWallSegments } from '@sceneweave/terrain'
import { exportWorldKitPackZip } from '@sceneweave/worldkit-bridge'
import { createFantasyMedievalPack } from '../packs/fantasy-medieval/index.js'
import { buildArchitecture, buildPropNode, ResourceTracker } from '@sceneweave/render-three'
import { projectForExport } from '../studio/spatial-scene.js'
import { exportThreeGroupToGlb } from './glb-plugin.js'
import { redactMaskedGeometry } from './glb-privacy.js'
import { buildUvttDocument, createUvttExporter } from './uvtt-exporter.js'

const rect = (x: number, y: number, width: number, height: number) => [
  { x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height },
]
const cover: ResolvedMaskVolumeV2 = { id: 'mask:0', floorId: 'base',
  outerMm: rect(1000, 1000, 4000, 4000), holesMm: [], bottomElevationMm: 0, topElevationMm: 3000 }

afterEach(() => { vi.unstubAllGlobals() })

function stubGlbFileReader() {
  vi.stubGlobal('FileReader', class {
    result?: ArrayBuffer
    onloadend?: () => void
    readAsArrayBuffer(blob: Blob) {
      void blob.arrayBuffer().then(result => { this.result = result; this.onloadend?.() })
    }
  })
}

function privacyTwins() {
  const publicDoc = createBlankWorld({ name: 'Harbour approach', theme: 'indoor', widthMm: 10000, heightMm: 9000 })
  const floor = publicDoc.floors[0], floorId = floor.id
  publicDoc.relations = { enabled: false, spatialVersion: 1 }
  publicDoc.floors.push({ ...floor, id: 'upper', name: 'Upper gallery', index: 1, terrainDomain: 'none', elevationMm: 6000 })
  publicDoc.privacyMasks = [{ id: 'shared-cover', floorId, polygonMm: cover.outerMm, preservePublicRooms: false }]
  const door: OpeningV2 = { id: 'public-door', wallId: 'quay-wall', kind: 'door', centerOffsetMm: 8000, widthMm: 1000,
    sillMm: 0, heightMm: 2000, state: 'open', locked: false, secret: false, revealed: false }
  const wall: WallV2 = { id: door.wallId, floorId, roomIds: [], startMm: { x: 0, y: 2000 }, endMm: { x: 9000, y: 2000 },
    heightMm: 2600, thicknessMm: 120, elevationMm: 0, style: 'tavern-masonry', blocksSight: true, blocksMovement: true, openings: [door] }
  publicDoc.walls = [wall, { ...wall, id: 'upper-balcony', floorId: 'upper', elevationMm: 6000, openings: [] }]
  const prop: PropV2 = { id: 'bollard', name: 'Bollard', category: 'generic', floorId, positionMm: { x: 6000, y: 7000 },
    elevationMm: 0, rotationDeg: 0, sizeMm: { width: 600, depth: 600, height: 1000 }, layer: 'object', visibility: 'public',
    sightlineSegmentsMm: [[{ x: -300, y: 0 }, { x: 300, y: 0 }]] }
  publicDoc.props = [prop]
  const light = { id: 'quay-light', floorId, positionMm: { x: 5600, y: 3200 }, elevationMm: 1600, color: '#ffa45a',
    intensity: 1, radiusMm: 2100, visibility: 'public' as const }
  publicDoc.lights = [light]

  const privateDoc: WorldDocumentV2 = {
    ...structuredClone(publicDoc),
    // The common authored cover contains the automatic room mask in both twins.
    rooms: [{ id: 'twin-private-room', floorId, name: 'Smuggler records', purpose: 'vault', visibility: 'gm',
      polygonMm: rect(1800, 2600, 2200, 1800), elevationMm: 0, floorMaterial: 'stone-floor' }],
    walls: [{ ...wall, openings: [door, { ...door, id: 'twin-private-door', centerOffsetMm: 6200, secret: true,
      gmNote: 'Hidden quay entrance' }] }, publicDoc.walls[1], { ...wall, id: 'twin-private-wall', roomIds: ['twin-private-room'],
      startMm: { x: 1800, y: 2600 }, endMm: { x: 4000, y: 2600 }, openings: [] }],
    props: [prop, { ...prop, id: 'twin-private-prop', name: 'contraband-crane.glb', modelAssetId: 'twin-private-model',
      positionMm: { x: 8100, y: 6600 }, sizeMm: { width: 1800, depth: 1800, height: 4100 }, visibility: 'gm' }],
    lights: [light, { ...light, id: 'twin-private-light', positionMm: { x: 8400, y: 5900 }, intensity: 9, visibility: 'gm' }],
    notes: [{ id: 'twin-private-note', floorId, positionMm: { x: 7800, y: 6000 }, text: 'Payment is under the crane', kind: 'clue', visibility: 'gm' }],
    assets: { 'twin-private-model': { id: 'twin-private-model', mimeType: 'model/gltf-binary',
      dataUrl: 'data:model/gltf-binary;base64,Z2xURgIAAABIAAAANAAAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmUiOjAsInNjZW5lcyI6W3t9XX0g' } },
  }
  return { publicDoc, privateDoc, floorId }
}

describe('spatial player exports', () => {
  it('delivers identical player files when a privacy twin adds private geometry, a secret entrance and GM metadata', async () => {
    stubGlbFileReader()
    const { publicDoc, privateDoc, floorId } = privacyTwins()
    const privateText = /twin-private|Smuggler records|Hidden quay entrance|contraband-crane\.glb|Payment is under the crane/
    const gm = filterSceneForAudience(privateDoc, 'gm').floors[0]
    expect(gm.rooms[0].id).toBe('twin-private-room')
    expect(gm.walls[0].openings[1].id).toBe('twin-private-door')
    expect(gm.props[1].modelAssetId).toBe('twin-private-model')
    expect(gm.lights[1].id).toBe('twin-private-light')
    expect(gm.notes[0].id).toBe('twin-private-note')
    const a = projectForExport(publicDoc, 'player', floorId, true)
    const b = projectForExport(privateDoc, 'player', floorId, true)
    expect(b).toStrictEqual(a)
    expect(JSON.stringify(b)).not.toMatch(privateText)
    expect(b.scene!.privacyVolumes).toHaveLength(1)
    expect(compileSpatialQuery(b.scene!).traceSegment(
      { x: 6200, y: 1600, elevationMm: 1200 }, { x: 6200, y: 2400, elevationMm: 1200 }, 'sight',
    )).toMatchObject({ entityId: 'quay-wall' })

    const uvtt = createUvttExporter()
    const [uvttA, uvttB] = await Promise.all([uvtt.exportView(a.view), uvtt.exportView(b.view)])
    expect(uvttB).toEqual(uvttA)
    const map = JSON.parse(String(uvttB.data))
    expect(map.portals).toHaveLength(1)
    expect(map.lights).toHaveLength(1)
    expect(map.objects_line_of_sight).toHaveLength(1)
    expect(map.line_of_sight).toContainEqual([{ x: 1, y: 1 }, { x: 5, y: 1 }])

    const glbs: Uint8Array[] = []
    const packs: Awaited<ReturnType<typeof exportWorldKitPackZip>>[] = []
    for (const { scene, view } of [a, b]) {
      const tracker = new ResourceTracker()
      const pack = createFantasyMedievalPack()
      try {
        const root = new Group()
        for (const floor of scene!.floors) {
          const layer = new Group()
          layer.name = floor.floor.id
          layer.add(buildArchitecture(floor, pack, tracker, 'pure-3d').group)
          for (const item of floor.props) layer.add(buildPropNode(item, floor, pack, tracker, 'balanced'))
          root.add(layer)
        }
        glbs.push(await exportThreeGroupToGlb(root, { playerMasks: scene!.privacyVolumes }))
        packs.push(await exportWorldKitPackZip(view, { rootObject: root.getObjectByName(floorId)! }))
      } finally {
        tracker.disposeAll()
        pack.disposeTextures()
      }
    }
    expect(glbs[1]).toEqual(glbs[0])
    expect(new TextDecoder().decode(glbs[1])).not.toMatch(privateText)
    expect(packs[1].filename).toBe(packs[0].filename)
    expect(packs[1].compiled).toEqual(packs[0].compiled)
    const entries = unzipSync(packs[1].bytes)
    expect(entries).toEqual(unzipSync(packs[0].bytes))
    expect(Object.keys(entries).join('\n')).not.toMatch(privateText)
    expect(strFromU8(entries['zone-pack.js'])).not.toMatch(privateText)
    const staticMesh = new TextDecoder().decode(entries[packs[1].compiled.staticGlbAssetName])
    expect(staticMesh).toContain('player-privacy-mask')
    expect(staticMesh).not.toMatch(privateText)

    const { scene: model } = await new GLTFLoader().parseAsync(glbs[1].slice().buffer, '')
    const mask = model.getObjectByName('player-privacy-mask') as Mesh
    expect(mask.material).toMatchObject({ transparent: false, opacity: 1 })
    mask.removeFromParent()
    model.updateMatrixWorld(true)
    const wallHits = (x: number, elevation: number) => new Raycaster(new Vector3(x, elevation, 1.6), new Vector3(0, 0, 1), 0, .8)
      .intersectObject(model)
    expect(wallHits(3, 1.2)).toEqual([])
    expect(wallHits(6.2, 1.2).length).toBeGreaterThan(0)
    expect(wallHits(3, 7.2).length).toBeGreaterThan(0)
  })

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
    stubGlbFileReader()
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
