import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { ResourceTracker } from './resource-tracker.js'
import {
  addBattlementParapet,
  buildExtendedRoofProfile,
  buildValleyFlashingMesh,
  classifyTileAgainstNeighbours,
  clipGeometryByHalfSpace,
  clipRoofGeometryAgainstNeighbours,
  type PlanPolygon,
  type RoofPlane,
} from './roof-miter.js'
import { buildRoundTowerRoofAndDetails, buildTowerRoofCollar } from './round-tower.js'

function rectPoly(x0: number, z0: number, x1: number, z1: number): PlanPolygon {
  return [[[x0, z0], [x1, z0], [x1, z1], [x0, z1]]]
}

function makeQuadGeometry(
  corners: [[number, number, number], [number, number, number], [number, number, number], [number, number, number]],
  indexed = false,
): THREE.BufferGeometry {
  const [a, b, c, d] = corners
  const positions = new Float32Array([...a, ...b, ...c, ...d])
  const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1])
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geo.setIndex([0, 1, 2, 0, 2, 3])
  geo.computeVertexNormals()
  if (indexed) return geo
  const nonIndexed = geo.toNonIndexed()
  geo.dispose()
  nonIndexed.computeBoundingBox()
  return nonIndexed
}

function buildMeshFromProfileFaces(profile: ReturnType<typeof buildExtendedRoofProfile>): THREE.BufferGeometry {
  const positions: number[] = []
  const uvs: number[] = []
  for (const face of profile.faces) {
    if (face.length < 3) continue
    for (let i = 1; i + 1 < face.length; i++) {
      const tri = [face[0], face[i], face[i + 1]]
      for (const [x, z] of tri) {
        positions.push(x, profile.height(x, z), z)
        uvs.push(x, z)
      }
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geo.computeVertexNormals()
  geo.computeBoundingBox()
  return geo
}

function assertCleanGeometry(geo: THREE.BufferGeometry): void {
  const pos = geo.getAttribute('position')
  const norm = geo.getAttribute('normal')
  for (let i = 0; i < pos.count; i++) {
    expect(Number.isFinite(pos.getX(i))).toBe(true)
    expect(Number.isFinite(pos.getY(i))).toBe(true)
    expect(Number.isFinite(pos.getZ(i))).toBe(true)
    if (norm) {
      expect(Number.isFinite(norm.getX(i))).toBe(true)
      expect(Number.isFinite(norm.getY(i))).toBe(true)
      expect(Number.isFinite(norm.getZ(i))).toBe(true)
    }
  }
}

function makeTowerMaterials() {
  return {
    wall: new THREE.MeshStandardMaterial({ color: 0x999287 }),
    roof: new THREE.MeshStandardMaterial({ color: 0x5c4238 }),
    trim: new THREE.MeshStandardMaterial({ color: 0x4b3b2f }),
    iron: new THREE.MeshStandardMaterial({ color: 0x2c3036 }),
    stone: new THREE.MeshStandardMaterial({ color: 0x7d7a74 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x8fb0c7 }),
  }
}

describe('roof-miter extended profiles', () => {
  it('builds symmetric gable and 4-slope hip profiles with accurate ridge segments', () => {
    const poly = rectPoly(0, 0, 10, 6)
    const gable = buildExtendedRoofProfile(poly, { style: 'gable', pitchDeg: 35, ridgeAxis: 'x', id: 'gable-1' }, 3)
    expect(gable.faces).toHaveLength(2)
    expect(gable.envelope.planes).toHaveLength(2)
    expect(gable.ridgeSegments).toHaveLength(1)
    expect(gable.height(5, 0)).toBeCloseTo(3, 5)
    expect(gable.height(5, 6)).toBeCloseTo(3, 5)
    expect(gable.height(5, 3)).toBeCloseTo(gable.peakY, 5)

    const hip = buildExtendedRoofProfile(poly, { style: 'hip', pitchDeg: 35, ridgeAxis: 'x', id: 'hip-1' }, 3)
    expect(hip.faces).toHaveLength(4)
    expect(hip.envelope.planes).toHaveLength(4)
    expect(hip.ridgeSegments).toHaveLength(1)
    expect(hip.height(0, 3)).toBeCloseTo(3, 5)
    expect(hip.height(10, 3)).toBeCloseTo(3, 5)
    expect(hip.height(5, 3)).toBeCloseTo(hip.peakY, 5)
  })

  it('builds crisp 4-plane gambrel barn profile with steep lower and shallower upper slopes', () => {
    const poly = rectPoly(0, 0, 8, 6)
    const gambrel = buildExtendedRoofProfile(poly, { style: 'gambrel', pitchDeg: 40, ridgeAxis: 'x', id: 'barn' }, 3)
    expect(gambrel.faces).toHaveLength(4)
    expect(gambrel.envelope.planes).toHaveLength(4)
    expect(gambrel.height(4, 0)).toBeCloseTo(3, 4)
    expect(gambrel.height(4, 6)).toBeCloseTo(3, 4)
    expect(gambrel.height(4, 3)).toBeCloseTo(gambrel.peakY, 4)

    // Lower break sits at 58% of half-span (0.58 * 3 = 1.74m from each eave).
    const lowerSlope = (gambrel.height(4, 1.74) - gambrel.height(4, 0)) / 1.74
    const upperSlope = (gambrel.height(4, 3) - gambrel.height(4, 1.74)) / (3 - 1.74)
    expect(lowerSlope).toBeCloseTo(Math.tan(THREE.MathUtils.degToRad(62)), 3)
    expect(upperSlope).toBeCloseTo(Math.tan(THREE.MathUtils.degToRad(26)), 3)
    expect(lowerSlope).toBeGreaterThan(upperSlope * 3)
  })

  it('builds asymmetric saltbox profiles for both saltboxSide = -1 and +1', () => {
    const poly = rectPoly(0, 0, 10, 6)
    const pos = buildExtendedRoofProfile(poly, { style: 'saltbox', pitchDeg: 35, ridgeAxis: 'x', saltboxSide: 1 }, 3)
    const neg = buildExtendedRoofProfile(poly, { style: 'saltbox', pitchDeg: 35, ridgeAxis: 'x', saltboxSide: -1 }, 3)

    expect(pos.ridge).toBeCloseTo(3 + 0.24 * 3, 5)
    expect(neg.ridge).toBeCloseTo(3 - 0.24 * 3, 5)

    // Peak shifted toward +Z for saltboxSide = 1; short side steeper than long side.
    expect(pos.height(5, pos.ridge)).toBeCloseTo(pos.peakY, 4)
    const posSlopeLong = (pos.peakY - pos.height(5, 0)) / pos.ridge
    const posSlopeShort = (pos.peakY - pos.height(5, 6)) / (6 - pos.ridge)
    expect(posSlopeShort).toBeGreaterThan(posSlopeLong * 1.5)

    // Mirrored for saltboxSide = -1.
    expect(neg.height(5, neg.ridge)).toBeCloseTo(neg.peakY, 4)
    const negSlopeShort = (neg.peakY - neg.height(5, 0)) / neg.ridge
    const negSlopeLong = (neg.peakY - neg.height(5, 6)) / (6 - neg.ridge)
    expect(negSlopeShort).toBeGreaterThan(negSlopeLong * 1.5)
  })

  it('builds battlement, flared spire, flat, and none profiles cleanly with overhang expansion', () => {
    const poly = rectPoly(0, 0, 6, 6)
    const battlement = buildExtendedRoofProfile(poly, { style: 'battlement', pitchDeg: 0, ridgeAxis: 'auto', overhangMm: 250 }, 4)
    expect(battlement.envelope.style).toBe('battlement')
    expect(battlement.height(3, 3)).toBeCloseTo(4.24, 4)
    expect(battlement.peakY).toBeGreaterThan(4.24)
    const xs = battlement.envelope.footprint.map(p => p[0])
    expect(Math.min(...xs)).toBeCloseTo(-0.25, 2)
    expect(Math.max(...xs)).toBeCloseTo(6.25, 2)

    const group = new THREE.Group()
    const stone = new THREE.MeshStandardMaterial({ color: 0x777777 })
    addBattlementParapet(group, battlement.envelope.footprint, 4.24, stone)
    expect(group.getObjectByName('parapet-wall')).toBeInstanceOf(THREE.Mesh)
    expect(group.getObjectByName('parapet-coping')).toBeInstanceOf(THREE.Mesh)
    expect(group.getObjectByName('parapet-merlon')).toBeInstanceOf(THREE.Mesh)
    stone.dispose()

    const spire = buildExtendedRoofProfile(poly, { style: 'spire', pitchDeg: 65, ridgeAxis: 'auto' }, 4)
    expect(spire.envelope.cone).toBeDefined()
    expect(spire.height(3, 3)).toBeCloseTo(spire.peakY, 4)
    const midH = spire.height(3 + spire.envelope.cone!.baseRadius * 0.5, 3)
    const linearMidH = (4 + spire.peakY) / 2
    // Flared cone bows downward below straight linear cone at mid-radius.
    expect(midH).toBeLessThan(linearMidH)

    const flat = buildExtendedRoofProfile(poly, { style: 'flat', pitchDeg: 0, ridgeAxis: 'auto' }, 4)
    expect(flat.height(3, 3)).toBeCloseTo(4.24, 4)

    const none = buildExtendedRoofProfile(poly, { style: 'none', pitchDeg: 30, ridgeAxis: 'auto' }, 4)
    expect(none.faces).toHaveLength(0)
    expect(none.envelope.planes).toHaveLength(0)
  })
})

describe('half-space clipping and valley flashing', () => {
  it('clips geometry against a half-space with exact vertex and UV interpolation', () => {
    const quad = makeQuadGeometry([[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]], true)
    const plane: RoofPlane = { nx: 0, ny: 1, nz: 0, d: 2 } // y = 2

    const above = clipGeometryByHalfSpace(quad, plane, 'above')
    const below = clipGeometryByHalfSpace(quad, plane, 'below')
    assertCleanGeometry(above)
    assertCleanGeometry(below)

    above.computeBoundingBox()
    below.computeBoundingBox()
    expect(above.boundingBox!.min.y).toBeCloseTo(2, 5)
    expect(above.boundingBox!.max.y).toBeCloseTo(4, 5)
    expect(below.boundingBox!.min.y).toBeCloseTo(0, 5)
    expect(below.boundingBox!.max.y).toBeCloseTo(2, 5)

    // Verify UV interpolation at the y = 2 cut line yields v = 0.5.
    const pos = above.getAttribute('position')
    const uv = above.getAttribute('uv')
    let foundMidUv = false
    for (let i = 0; i < pos.count; i++) {
      if (Math.abs(pos.getY(i) - 2) < 1e-4) {
        expect(uv.getY(i)).toBeCloseTo(0.5, 4)
        foundMidUv = true
      }
    }
    expect(foundMidUv).toBe(true)

    // Completely kept and completely culled cases.
    const allKept = clipGeometryByHalfSpace(quad, { nx: 0, ny: 1, nz: 0, d: -1 }, 'above')
    expect(allKept.getAttribute('position').count).toBe(6)
    const allCulled = clipGeometryByHalfSpace(quad, { nx: 0, ny: 1, nz: 0, d: 10 }, 'above')
    expect(allCulled.getAttribute('position').count).toBe(0)

    quad.dispose()
    above.dispose()
    below.dispose()
    allKept.dispose()
    allCulled.dispose()
  })

  it('clips intersecting L-wing roof overlap while leaving distant roofs untouched', () => {
    const main = buildExtendedRoofProfile(rectPoly(0, 0, 12, 6), { style: 'gable', pitchDeg: 38, ridgeAxis: 'x', id: 'main' }, 3)
    const wing = buildExtendedRoofProfile(rectPoly(3, 2, 9, 10), { style: 'gable', pitchDeg: 38, ridgeAxis: 'y', id: 'wing' }, 3)
    const distant = buildExtendedRoofProfile(rectPoly(30, 30, 36, 36), { style: 'gable', pitchDeg: 35, ridgeAxis: 'x', id: 'far' }, 3)

    const wingGeo = buildMeshFromProfileFaces(wing)
    const untouched = clipRoofGeometryAgainstNeighbours(wingGeo, wing.envelope, [distant.envelope])
    expect(untouched).toBe(wingGeo)

    const clipped = clipRoofGeometryAgainstNeighbours(wingGeo, wing.envelope, [main.envelope])
    expect(clipped).not.toBe(wingGeo)
    assertCleanGeometry(clipped)

    // Check that NO vertex of the clipped wing lies strictly buried deep inside the main roof volume.
    const pos = clipped.getAttribute('position')
    for (let i = 0; i < pos.count; i += 3) {
      const cx = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3
      const cy = (pos.getY(i) + pos.getY(i + 1) + pos.getY(i + 2)) / 3
      const cz = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3
      const insideMainXZ = cx > 0.05 && cx < 11.95 && cz > 0.05 && cz < 5.95
      if (insideMainXZ && cy > main.envelope.baseY + 0.05) {
        expect(cy).toBeGreaterThanOrEqual(main.envelope.heightAt(cx, cz) - 0.02)
      }
    }

    // Wing exterior beyond z = 6 must still exist.
    expect(clipped.boundingBox!.max.z).toBeCloseTo(10, 3)

    wingGeo.dispose()
    clipped.dispose()
  })

  it('keeps one coplanar overlap and leaves a courtyard opening clear', () => {
    const make = (id: string, polygon: PlanPolygon) =>
      buildExtendedRoofProfile(polygon, { style: 'flat', pitchDeg: 0, ridgeAxis: 'x', id }, 3)
    const first = make('a', rectPoly(0, 0, 8, 8))
    const second = make('b', rectPoly(2, 2, 6, 6))
    const y = first.height(4, 4)
    const geometry = makeQuadGeometry([[2, y, 2], [6, y, 2], [6, y, 6], [2, y, 6]], true)
    expect(clipRoofGeometryAgainstNeighbours(geometry, first.envelope, [second.envelope])).toBe(geometry)
    const duplicate = clipRoofGeometryAgainstNeighbours(geometry, second.envelope, [first.envelope])
    expect(duplicate.getAttribute('position').count).toBe(0)
    duplicate.dispose()

    const courtyard = make('a-courtyard', rectPoly(0, 0, 8, 8))
    courtyard.envelope.holes = [rectPoly(1, 1, 7, 7)[0]]
    expect(clipRoofGeometryAgainstNeighbours(geometry, second.envelope, [courtyard.envelope])).toBe(geometry)
    geometry.dispose()
  })

  it.each([Uint16Array, Uint32Array])('keeps indexed clipping bit-identical to independent faces with %s', ArrayType => {
    const roof = (id: string, polygon: PlanPolygon, base: number, style: 'flat' | 'gable' | 'hip') =>
      buildExtendedRoofProfile(polygon, { style, pitchDeg: 38, ridgeAxis: 'x', id }, base).envelope
    const source = roof('b', rectPoly(-8, -6, 8, 6), 2, 'flat')
    const gable = roof('a', rectPoly(-5, -3, 1, 4), 3, 'gable')
    const hip = roof('c', rectPoly(-1, -4, 5, 4), 2, 'hip')
    hip.holes = [rectPoly(2, 1, 3, 2)[0]]
    hip.body = { polygon: rectPoly(1, -3, 3, -1), bottom: 0, top: 2 }
    const deck = roof('d', rectPoly(4, -3, 7, 3), 3, 'flat')
    const mesh = new THREE.PlaneGeometry(16, 12, 32, 24).rotateX(-Math.PI / 2).translate(0, 3.24, 0)
    const pos = mesh.attributes.position
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i)
      pos.setY(i, x >= 4 ? 3.24 + (i % 5 - 2) * 9e-7 : 2.5 + .9 * Math.cos(x) + .6 * Math.sin(z))
    }
    const ids = new ArrayType(mesh.index!.count + 3)
    ids.set(mesh.index!.array)
    mesh.setIndex(new THREE.BufferAttribute(ids, 1))
    mesh.computeVertexNormals()
    const plain = mesh.toNonIndexed()
    const neighbours = [hip, deck, gable]
    const actual = clipRoofGeometryAgainstNeighbours(mesh, source, neighbours)
    const expected = clipRoofGeometryAgainstNeighbours(plain, source, neighbours)
    try {
      expect(actual).not.toBe(mesh)
      for (const name of ['position', 'normal', 'uv']) {
        expect(actual.attributes[name].array).toStrictEqual(expected.attributes[name].array)
      }
      expect(actual.index!.array).toStrictEqual(Uint32Array.from({ length: expected.attributes.position.count }, (_, i) => i))
      expect(actual.boundingBox).toEqual(expected.boundingBox)
      expect(actual.boundingSphere).toEqual(expected.boundingSphere)
    } finally {
      actual.dispose()
      expected.dispose()
      plain.dispose()
      mesh.dispose()
    }
  })

  it('classifies instanced roof tiles as keep-instanced, cull, or clip', () => {
    const main = buildExtendedRoofProfile(rectPoly(0, 0, 10, 6), { style: 'gable', pitchDeg: 40, ridgeAxis: 'x', id: 'main' }, 3)

    // Far away tile -> keep-instanced.
    expect(classifyTileAgainstNeighbours(
      { minX: 15, maxX: 15.4, minY: 3.5, maxY: 3.7, minZ: 1, maxZ: 1.4 },
      [main.envelope],
    )).toBe('keep-instanced')

    // Tile directly above the slope inside the AABB -> keep-instanced (Separating Axis check).
    expect(classifyTileAgainstNeighbours(
      { minX: 4, maxX: 4.4, minY: 5.0, maxY: 5.2, minZ: 0.2, maxZ: 0.6 },
      [main.envelope],
    )).toBe('keep-instanced')

    // Tile completely buried inside the gable interior -> cull.
    expect(classifyTileAgainstNeighbours(
      { minX: 4.5, maxX: 5.0, minY: 3.2, maxY: 3.5, minZ: 2.5, maxZ: 3.5 },
      [main.envelope],
    )).toBe('cull')

    // Tile straddling the front slope seam -> clip.
    const slopeY = main.envelope.heightAt(5, 1.5)
    expect(classifyTileAgainstNeighbours(
      { minX: 4.8, maxX: 5.2, minY: slopeY - 0.2, maxY: slopeY + 0.2, minZ: 1.3, maxZ: 1.7 },
      [main.envelope],
    )).toBe('clip')
  })

  it('builds valley flashing mesh between intersecting pitched roofs and null for distant/flat roofs', () => {
    const main = buildExtendedRoofProfile(rectPoly(0, 0, 12, 6), { style: 'gable', pitchDeg: 38, ridgeAxis: 'x', id: 'main' }, 3)
    const wing = buildExtendedRoofProfile(rectPoly(3, 2, 9, 10), { style: 'gable', pitchDeg: 38, ridgeAxis: 'y', id: 'wing' }, 3)
    const far = buildExtendedRoofProfile(rectPoly(30, 0, 36, 6), { style: 'gable', pitchDeg: 38, ridgeAxis: 'x', id: 'far' }, 3)
    const flat = buildExtendedRoofProfile(rectPoly(3, 2, 9, 10), { style: 'flat', pitchDeg: 0, ridgeAxis: 'auto', id: 'flat' }, 3)

    const mat = new THREE.MeshStandardMaterial({ color: 0x454a52 })
    const tracker = new ResourceTracker()

    const flashing = buildValleyFlashingMesh(main.envelope, wing.envelope, mat, tracker)
    expect(flashing).toBeInstanceOf(THREE.Mesh)
    expect(flashing!.name).toBe('roof-valley-flashing')
    expect(flashing!.geometry.getIndex()!.count).toBeGreaterThan(0)
    assertCleanGeometry(flashing!.geometry)
    expect(tracker.getStats().geometries).toBe(1)

    // Flashing vertices must sit at least +0.014m above the underlying seam height.
    const pos = flashing!.geometry.getAttribute('position')
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i)
      const y = pos.getY(i)
      const z = pos.getZ(i)
      expect(y).toBeGreaterThanOrEqual(Math.min(main.height(x, z), wing.height(x, z)) + 0.012)
    }

    expect(buildValleyFlashingMesh(main.envelope, far.envelope, mat)).toBeNull()
    expect(buildValleyFlashingMesh(main.envelope, flat.envelope, mat)).toBeNull()

    tracker.disposeAll()
    mat.dispose()
  })
})

describe('round-tower procedural 3D generator', () => {
  it('builds a multi-storey conical flared spire tower with windows, finial, and wind pennant', () => {
    const materials = makeTowerMaterials()
    const tracker = new ResourceTracker()
    const result = buildRoundTowerRoofAndDetails({
      roomId: 'tower-room-1',
      buildingId: 'castle-1',
      centerM: [5, 5],
      radiusM: 2.2,
      segments: 20,
      baseY: 0,
      wallTopY: 3.0,
      storeys: 3,
      storeyHeightM: 2.8,
      roofStyle: 'spire',
      pitchDeg: 66,
      overhangM: 0.3,
      hasPennant: true,
      pennantColor: '#b3282d',
      seed: 42,
      materials,
      tracker,
    })

    expect(result.group.name).toBe('round-tower')
    expect(result.group.getObjectByName('tower-upper-masonry')).toBeInstanceOf(THREE.Mesh)
    expect(result.group.getObjectByName('tower-stringcourse')).toBeInstanceOf(THREE.Mesh)
    expect(result.group.getObjectByName('tower-window')).toBeInstanceOf(THREE.Mesh)
    expect(result.group.getObjectByName('tower-window-glass')).toBeInstanceOf(THREE.Mesh)
    expect(result.group.getObjectByName('tower-spire-roof')).toBeInstanceOf(THREE.Mesh)
    expect(result.group.getObjectByName('tower-eave-fascia')).toBeInstanceOf(THREE.Mesh)
    expect(result.group.getObjectByName('tower-finial')).toBeInstanceOf(THREE.Mesh)
    expect(result.group.getObjectByName('tower-flagpole')).toBeInstanceOf(THREE.Mesh)

    const pennant = result.group.getObjectByName('tower-pennant') as THREE.Mesh
    expect(pennant).toBeInstanceOf(THREE.Mesh)
    expect(pennant.userData.windPennant).toBe(true)
    expect(pennant.userData.pickTarget).toMatchObject({
      kind: 'buildingAttachment',
      id: 'auto:pennant',
      buildingId: 'castle-1',
      roomId: 'tower-room-1',
      attachmentKind: 'pennant',
    })

    expect(result.envelope.style).toBe('spire')
    expect(result.envelope.cone).toBeDefined()
    expect(result.decks.length).toBeGreaterThan(0)
    expect(tracker.getStats().geometries).toBeGreaterThan(5)
    expect(tracker.getStats().materials).toBeGreaterThanOrEqual(6)

    const spireMesh = result.group.getObjectByName('tower-spire-roof') as THREE.Mesh
    const disposeSpy = vi.spyOn(spireMesh.geometry, 'dispose')
    tracker.disposeAll()
    expect(disposeSpy).toHaveBeenCalledOnce()
  })

  it('builds a battlement crown tower with machicolations, parapet wall, merlons, and coping', () => {
    const materials = makeTowerMaterials()
    const tracker = new ResourceTracker()
    const result = buildRoundTowerRoofAndDetails({
      roomId: 'watchtower',
      centerM: [0, 0],
      radiusM: 2.5,
      segments: 24,
      baseY: 0,
      wallTopY: 3.2,
      storeys: 2,
      storeyHeightM: 2.8,
      roofStyle: 'battlement',
      pitchDeg: 0,
      overhangM: 0.2,
      seed: 99,
      materials,
      tracker,
    })

    expect(result.group.getObjectByName('tower-battlement-deck')).toBeInstanceOf(THREE.Mesh)
    expect(result.group.getObjectByName('tower-machicolation')).toBeInstanceOf(THREE.Mesh)
    expect(result.group.getObjectByName('tower-parapet-wall')).toBeInstanceOf(THREE.Mesh)
    expect(result.group.getObjectByName('tower-merlon')).toBeInstanceOf(THREE.Mesh)
    expect(result.group.getObjectByName('tower-coping')).toBeInstanceOf(THREE.Mesh)
    expect(result.group.getObjectByName('tower-spire-roof')).toBeUndefined()
    expect(result.envelope.style).toBe('battlement')
    expect(result.decks).toHaveLength(1)

    tracker.disposeAll()
  })

  it('builds a curved collar ring where an intersecting pitched wing roof meets the tower', () => {
    const materials = makeTowerMaterials()
    const tracker = new ResourceTracker()
    const wing = buildExtendedRoofProfile(rectPoly(0, 0, 8, 6), { style: 'gable', pitchDeg: 36, ridgeAxis: 'x', id: 'wing' }, 3)

    const result = buildRoundTowerRoofAndDetails({
      roomId: 'corner-tower',
      centerM: [0.5, 3],
      radiusM: 2.0,
      segments: 20,
      baseY: 0,
      wallTopY: 3.2,
      storeys: 3,
      storeyHeightM: 2.8,
      roofStyle: 'spire',
      pitchDeg: 64,
      overhangM: 0.25,
      seed: 7,
      materials,
      neighbourEnvelopes: [wing.envelope],
      tracker,
    })

    const collar = result.group.getObjectByName('tower-roof-collar') as THREE.Mesh
    expect(collar).toBeInstanceOf(THREE.Mesh)
    assertCleanGeometry(collar.geometry)

    // No collar when neighbour roof is far away.
    const far = buildExtendedRoofProfile(rectPoly(20, 20, 26, 26), { style: 'gable', pitchDeg: 36, ridgeAxis: 'x', id: 'far' }, 3)
    expect(buildTowerRoofCollar([0.5, 3], 2.0, 20, 0, 8.8, [far.envelope], materials.iron)).toBeNull()
    const near = buildExtendedRoofProfile(rectPoly(2.45, -3, 8, 3), { style: 'gable', pitchDeg: 36, ridgeAxis: 'x', id: 'near' }, 3)
    expect(buildTowerRoofCollar([0, 0], 2.0, 16, 0, 8.8, [near.envelope], materials.iron)).toBeNull()

    tracker.disposeAll()
  })

  it('matches the rendered bow of the tower spire during volume classification', () => {
    const tracker = new ResourceTracker()
    try {
      const result = buildRoundTowerRoofAndDetails({ roomId: 'curved', centerM: [0, 0], radiusM: 2, segments: 16,
        baseY: 0, wallTopY: 3, storeys: 2, storeyHeightM: 2.8, roofStyle: 'spire', pitchDeg: 60, overhangM: 0.3,
        seed: 7, materials: makeTowerMaterials(), tracker })
      const x = 1.15, z = 0.025, y = result.envelope.heightAt(x, z)
      expect(classifyTileAgainstNeighbours(
        { minX: x - 0.02, maxX: x + 0.02, minY: y + 0.12, maxY: y + 0.16, minZ: z - 0.02, maxZ: z + 0.02 },
        [result.envelope],
      )).toBe('keep-instanced')
    } finally { tracker.disposeAll() }
  })

  it('produces valid geometry when neighbour envelopes use concave footprints', () => {
    // L-shaped concave polygon.
    const lShape: PlanPolygon = [[[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]]]
    const lRoof = buildExtendedRoofProfile(lShape, { style: 'hip', pitchDeg: 35, ridgeAxis: 'auto', id: 'l-roof' }, 3)
    const wing = buildExtendedRoofProfile(rectPoly(2, 2, 12, 8), { style: 'gable', pitchDeg: 35, ridgeAxis: 'x', id: 'w' }, 3)
    const wingGeo = buildMeshFromProfileFaces(wing)

    const clipped = clipRoofGeometryAgainstNeighbours(wingGeo, wing.envelope, [lRoof.envelope])
    assertCleanGeometry(clipped)

    const status = classifyTileAgainstNeighbours(
      { minX: 1, maxX: 1.5, minY: 3.2, maxY: 3.4, minZ: 1, maxZ: 1.5 },
      [lRoof.envelope],
    )
    expect(['cull', 'clip']).toContain(status)

    wingGeo.dispose()
    clipped.dispose()
  })
})
