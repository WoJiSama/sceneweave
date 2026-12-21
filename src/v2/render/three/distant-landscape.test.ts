import * as THREE from 'three'
import { expect, it } from 'vitest'
import { createBlankWorld, createNaturalSurface, filterWorldForAudience, type PointMm, type TerrainAreaV2 } from '@sceneweave/core'
import { createEmptyHeightfield, createNaturalField, encodeHeightfieldRle } from '@sceneweave/terrain'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { ResourceTracker } from './resource-tracker.js'
import { buildTerrain } from './terrain.js'

const width = 16_000, depth = 14_000
const place = (x: number, y: number): PointMm => ({ x: x - 4500, y: y + 26000 })
const rect = (x: number, y: number, right: number, top: number): PointMm[] => [place(x, y), place(right, y), place(right, top), place(x, top)]

function meadow() {
  const doc = createBlankWorld({ widthMm: width, heightMm: depth })
  const { x, y } = place(0, 0)
  doc.floors[0].boundsMm = { x, y, width, height: depth }
  const nature = createNaturalSurface()
  nature.grass.density = 0
  doc.floors[0].nature = nature
  doc.environment.stageMode = 'landscape'
  doc.terrainAreas[0].polygonMm = rect(0, 0, width, depth)
  const water: TerrainAreaV2 = { id: 'reach', floorId: doc.floors[0].id, kind: 'water', material: 'water-stream', elevationMm: -450,
    polygonMm: [place(5200, 0), place(7800, 0), place(9200, depth), place(6600, depth)], visibility: 'public', priority: 3,
    fluid: { liquid: 'water', mode: 'river', bank: 'auto', widthMm: 2600, centerlineMm: [place(6500, 0), place(7900, depth)] } }
  return { doc, water }
}

function sampleHeight(mesh: THREE.Mesh, x: number, z: number): number | undefined {
  const ray = new THREE.Raycaster(new THREE.Vector3(x, 14, z), new THREE.Vector3(0, -1, 0))
  return ray.intersectObject(mesh, false)[0]?.point.y
}

function colorsAt(mesh: THREE.Mesh, x: number, z: number) {
  const position = mesh.geometry.getAttribute('position'), color = mesh.geometry.getAttribute('color')
  for (let i = 0; i < position.count; i++) {
    if (position.getX(i) === Math.fround(x) && position.getZ(i) === Math.fround(z)) return [color.getX(i), color.getY(i), color.getZ(i)]
  }
  throw new Error(`Missing landscape vertex at ${x}, ${z}`)
}

it('joins each open river mouth at the actual stage vertices and buries the narrowing end under the far bank', () => {
  const tracker = new ResourceTracker()
  const { doc, water } = meadow()
  doc.terrainAreas.push(water)
  try {
    const terrain = buildTerrain(filterWorldForAudience(doc, 'gm'), createFantasyMedievalPack(), tracker)
    const stage = terrain.group.getObjectByName('distant-landscape') as THREE.Mesh
    const source = terrain.fluidSurfaces.find(mesh => mesh.name === 'water-surface')!
    const extension = terrain.fluidSurfaces.filter(mesh => mesh.name === 'distant-stream')
    expect(extension).toHaveLength(2)
    const sourcePosition = source.geometry.getAttribute('position'), sourceUv = source.geometry.getAttribute('uv')
    const onWater = new Map<string, number[]>()
    for (let i = 0; i < sourcePosition.count; i++) {
      onWater.set(`${sourcePosition.getX(i)},${sourcePosition.getY(i)},${sourcePosition.getZ(i)}`, [sourceUv.getX(i), sourceUv.getY(i)])
    }
    for (const mesh of extension) {
      expect(mesh.parent).toBe(stage)
      expect(mesh.material).toBe(source.material)
      expect(mesh.userData.refractive).toBe(false)
      expect(mesh.geometry.index!.count).toBeLessThan(1600)
      const vertices = mesh.geometry.getAttribute('position'), uv = mesh.geometry.getAttribute('uv')
      const start = vertices.getZ(0)
      const outward = start === 26 ? -1 : 1
      const measure = (z: number) => {
        const row = Array.from({ length: vertices.count }, (_, i) => i).filter(i => vertices.getZ(i) === z)
        return (vertices.getX(row[0]) + vertices.getX(row.at(-1)!)) / 2
      }
      let mouthSize = 0
      for (let i = 0; i < vertices.count && vertices.getZ(i) === start; i++) {
        const key = `${vertices.getX(i)},${vertices.getY(i)},${vertices.getZ(i)}`
        expect([uv.getX(i), uv.getY(i)]).toEqual(onWater.get(key))
        mouthSize++
      }
      expect(mouthSize).toBeGreaterThan(2)
      const first = vertices.getZ(mouthSize)
      const last = vertices.getZ(vertices.count - 1)
      expect((last - start) * outward).toBeGreaterThan(9)
      expect(sampleHeight(stage, measure(first), first)).toBeLessThan(vertices.getY(0))
      expect(sampleHeight(stage, measure(last), last)).toBeGreaterThan(vertices.getY(0))
    }
  } finally { tracker.disposeAll() }
  expect(tracker.getStats()).toEqual({ geometries: 0, materials: 0, textures: 0 })
})

it('keeps the shoreline paint near the join and uses independent meadow colors and heights across distant hills', () => {
  const tracker = new ResourceTracker()
  const { doc, water } = meadow()
  const pack = createFantasyMedievalPack()
  const build = () => buildTerrain(filterWorldForAudience(doc, 'gm'), pack, tracker).group.getObjectByName('distant-landscape') as THREE.Mesh
  try {
    const dry = build()
    doc.terrainAreas.push(water)
    const wet = build()
    const { x, y } = place(6500, 0)
    expect(colorsAt(wet, x / 1000, y / 1000)).not.toEqual(colorsAt(dry, x / 1000, y / 1000))
    for (const offset of [24, 32, 46]) {
      const z = y / 1000 - offset
      expect(colorsAt(wet, x / 1000, z)).toEqual(colorsAt(dry, x / 1000, z))
      expect(sampleHeight(wet, x / 1000, z)).toBeCloseTo(sampleHeight(dry, x / 1000, z)!, 6)
    }
  } finally { tracker.disposeAll() }
})

it('continues raised meadow edges into the foothills without darkening the join', () => {
  const tracker = new ResourceTracker()
  const { doc } = meadow()
  const floor = doc.floors[0]
  const field = createEmptyHeightfield(floor.boundsMm!)
  floor.heightfield = { ...field, rleMm: encodeHeightfieldRle(Array(field.cols * field.rows).fill(3000)) }
  const pack = createFantasyMedievalPack()
  try {
    const view = filterWorldForAudience(doc, 'gm')
    const { x, y } = place(0, 0)
    const stage = buildTerrain(view, pack, tracker).group.getObjectByName('distant-landscape') as THREE.Mesh
    const edgeColor = new THREE.Color(createNaturalField(view).sample(x, y).color)
    expect(colorsAt(stage, x / 1000, y / 1000)).toEqual(edgeColor.toArray().map(Math.fround))
    expect(sampleHeight(stage, x / 1000, y / 1000)).toBeCloseTo(3)
    expect(sampleHeight(stage, x / 1000, y / 1000 - 2)).toBeCloseTo(3, 1)
  } finally { tracker.disposeAll(); pack.disposeTextures() }
})

it('matches a fresh build after an interior edit, a shoreline edit, a new river mouth and an audience change', () => {
  const tracker = new ResourceTracker()
  const { doc, water } = meadow()
  const pack = createFantasyMedievalPack()
  type Pixels = ReturnType<typeof buildTerrain>['naturalPixels']
  function build(previous?: Pixels, audience: 'gm' | 'player' = 'gm') {
    const terrain = buildTerrain(filterWorldForAudience(doc, audience), pack, tracker, 'blend-2d', true, undefined, 'balanced', undefined, previous)
    const stage = terrain.group.getObjectByName('distant-landscape') as THREE.Mesh
    return { pixels: terrain.naturalPixels, geometry: stage.geometry }
  }
  function check(previous: Pixels, audience: 'gm' | 'player' = 'gm') {
    const hit = build(previous, audience)
    const fresh = build(undefined, audience)
    for (const key of ['color', 'position', 'normal', 'uv']) {
      const data = (g: THREE.BufferGeometry) => Buffer.from(g.getAttribute(key).array.buffer)
      expect(data(hit.geometry).equals(data(fresh.geometry)), key).toBe(true)
    }
    return hit
  }
  try {
    const start = build()
    doc.props.push({ id: 'rock', category: 'boulder', name: 'stone', layer: 'object', floorId: doc.floors[0].id,
      positionMm: place(3300, 5200), sizeMm: { width: 1950, depth: 1450, height: 900 },
      elevationMm: 0, rotationDeg: 0, visibility: 'gm' })
    const interior = check(start.pixels)
    expect(interior.geometry).not.toBe(start.geometry)
    doc.props[0].positionMm = place(3000, 100)
    const coast = check(interior.pixels)
    const color = (g: THREE.BufferGeometry) => Buffer.from(g.getAttribute('color').array.buffer)
    expect(color(coast.geometry).equals(color(interior.geometry))).toBe(false)
    const player = check(coast.pixels, 'player')
    expect(color(player.geometry).equals(color(interior.geometry))).toBe(true)
    doc.terrainAreas.push(water)
    const stream = check(coast.pixels)
    expect(stream.geometry.getAttribute('position').count).not.toBe(coast.geometry.getAttribute('position').count)
  } finally { tracker.disposeAll() }
})

it('meets a tidal channel at the shore without stretching its lowered bed across the ocean', () => {
  const tracker = new ResourceTracker()
  const { doc, water } = meadow()
  const pack = createFantasyMedievalPack()
  doc.packId = 'ocean-archipelago'
  doc.terrainAreas.push(water)
  try {
    const terrain = buildTerrain(filterWorldForAudience(doc, 'player'), pack, tracker)
    const sea = terrain.group.getObjectByName('distant-landscape') as THREE.Mesh
    const { x, y } = place(6500, 0)
    expect(sampleHeight(sea, x / 1000, y / 1000)).toBeLessThan(-0.1)
    for (const distance of [2, 6, 16]) {
      const z = y / 1000 - distance
      for (const shift of [-1.4, 0, 1.4]) expect(Math.abs(sampleHeight(sea, x / 1000 + shift, z)!)).toBeLessThan(0.05)
    }
    expect(terrain.fluidSurfaces.map(surface => surface.name)).toEqual(['water-surface'])
  } finally { tracker.disposeAll(); pack.disposeTextures() }
})

it('leaves closed and masked mouths on the map without extending them into the player landscape', () => {
  const tracker = new ResourceTracker()
  const { doc, water } = meadow()
  const pack = createFantasyMedievalPack()
  doc.terrainAreas.push(water)
  doc.privacyMasks.push({ id: 'hide-upper-mouth', floorId: doc.floors[0].id, polygonMm: rect(5500, -100, 6900, 1800), preservePublicRooms: false })
  try {
    const player = buildTerrain(filterWorldForAudience(doc, 'player'), pack, tracker)
    const stageWater = player.fluidSurfaces.filter(mesh => mesh.name === 'distant-stream')
    expect(stageWater).toHaveLength(1)
    expect(stageWater[0].geometry.getAttribute('position').getZ(0)).toBe(40)
    const closed = { ...water, fluid: { ...water.fluid!, mode: 'still' as const, centerlineMm: undefined } }
    expect(buildTerrain(filterWorldForAudience({ ...doc, terrainAreas: [doc.terrainAreas[0], closed] }, 'gm'), pack, tracker)
      .fluidSurfaces.map(mesh => mesh.name)).toEqual(['water-surface'])
  } finally { tracker.disposeAll() }
})
