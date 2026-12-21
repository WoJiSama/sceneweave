import * as THREE from 'three'
import { createBlankWorld, filterWorldForAudience, WorldStore, type BuildingStamp, type RoofSpecV2, type TownFrontageStyle3D } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { describe, expect, it, vi } from 'vitest'
import { buildArchitecture } from './architecture.js'
import { ResourceTracker } from './resource-tracker.js'
import { WallRenderBatches } from './wall-render-batches.js'
import { addTownGables, addTownStoreys, addTownTerrace, planTownRooms, townOutline, type TownPalette } from './town-frontage.js'

function terraceFixture() {
  const world = createBlankWorld({ theme: 'indoor', widthMm: 20_000, heightMm: 14_000 })
  const floorId = world.floors[0].id
  const store = new WorldStore(world)
  const roof = { material: 'terracotta', overhangMm: 210, pitchDeg: 47, ridgeAxis: 'y' } as const
  const stamp = (x: number, style: RoofSpecV2['style'], storeys: 1 | 2 | 3, tone: 'clay' | 'slate'): BuildingStamp => ({
    room: {
      floorId, purpose: 'street-building', polygonMm: [
        { x, y: 1000 }, { x: x + 4000, y: 1000 }, { x: x + 4000, y: 6200 }, { x, y: 6200 },
      ], wallHeightMm: 2950, wallThicknessMm: 200, wallStyle: 'plaster-timber',
    },
    frontage: { storeys, roofTone: tone },
    roof: {
      ...roof, style, ...(style === 'hip' && { pitchDeg: 64, hasChimney: true, chimneyPositionMm: { x: x + 1200, y: 2600 } }),
    },
    openings: [
      { kind: 'door', edgeIndex: 0, centerOffsetMm: 1200, widthMm: 950, sillMm: 0, heightMm: 2060 },
      { kind: 'window', edgeIndex: 0, centerOffsetMm: 2800, widthMm: 900, sillMm: 850, heightMm: 1100 },
    ],
  })
  const placed = store.addBuildingsBatch([stamp(1000, 'gable', 3, 'clay'), stamp(5000, 'flat', 1, 'slate'), stamp(9000, 'hip', 2, 'clay')])
  expect(placed).toHaveLength(3)
  const doc = store.getSnapshot()
  const tracker = new ResourceTracker()
  const pack = createFantasyMedievalPack()
  const mount = (world = doc, player = false) => buildArchitecture(filterWorldForAudience(world, player ? 'player' : 'gm'), pack, tracker)
  const dispose = () => { tracker.disposeAll(); pack.disposeTextures() }
  return { world: doc, roomIds: doc.rooms.map(room => room.id), mount, dispose, tracker }
}

function mesh(root: THREE.Object3D, name: string): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> {
  const object = root.getObjectByName(name)
  if (!(object instanceof THREE.Mesh)) throw new Error(`Missing mesh ${name}`)
  return object
}

function roofFor(root: THREE.Group, id: string): THREE.Group {
  const roof = root.children.find(child => child.userData.roofGroup && child.userData.roomId === id)
  if (!(roof instanceof THREE.Group)) throw new Error(`Missing roof for ${id}`)
  return roof
}

function decks(roof: THREE.Group): THREE.Object3D[] {
  return roof.children.filter(child => child.name.endsWith('roof-deck'))
}

function roofBounds(roof: THREE.Group): THREE.Box3 {
  const bounds = new THREE.Box3()
  for (const deck of decks(roof)) bounds.expandByObject(deck)
  return bounds
}

function frontagePalette(): TownPalette {
  const material = (color: number) => new THREE.MeshStandardMaterial({ color })
  return {
    wall: { material: material(0xffffff) }, roof: { material: material(0x884422) }, terrace: { material: material(0x999999) },
    trim: material(0x473321), beam: material(0x302014), roofTrim: material(0x382015),
    groundDado: { material: material(0x777777) }, sill: material(0x888888), partition: material(0x666666),
    door: material(0x694327), glass: material(0x99aabb), iron: material(0x222222), foliage: material(0x338844),
  }
}

function boundsOfEachBox(object: THREE.Mesh<THREE.BufferGeometry>): THREE.Box3[] {
  const position = object.geometry.getAttribute('position')
  expect(position.count % 24).toBe(0)
  return Array.from({ length: position.count / 24 }, (_, box) => {
    const bounds = new THREE.Box3()
    for (let vertex = box * 24; vertex < (box + 1) * 24; vertex++) {
      bounds.expandByPoint(new THREE.Vector3().fromBufferAttribute(position, vertex))
    }
    return bounds
  })
}

describe('town frontage style', () => {
  const style = {
    windowStyle: 'medieval-mullion', storeyTrim: 'timber-beam', cornerStyle: 'timber-post',
    terraceRailing: 'timber-post-rail', stairhouseStyle: 'pitched-timber',
  } as TownFrontageStyle3D

  it('shares opaque modern glazing with a reflected horizon, interior silhouettes and a bright lower bead', () => {
    const fixture = terraceFixture()
    try {
      const plan = planTownRooms(filterWorldForAudience(fixture.world, 'gm')).get(fixture.roomIds[0])!
      const palette = frontagePalette(), modern = new THREE.Group(), repeat = new THREE.Group(), medieval = new THREE.Group()
      const arch = { packId: 'fixture', tracker: fixture.tracker }
      addTownStoreys(modern, plan, palette, () => 0, undefined, arch)
      addTownStoreys(repeat, plan, palette, () => 0, { ...style, windowStyle: 'modern-panel' }, arch)
      addTownStoreys(medieval, plan, palette, () => 0, style, arch)
      const material = mesh(modern, 'town-window-glass').material
      const { map, emissiveMap } = material
      expect(material).toMatchObject({ depthWrite: true, transparent: false, roughness: .13 })
      expect(mesh(repeat, 'town-window-glass').material).toBe(material)
      expect(mesh(medieval, 'town-window-glass').material.map).not.toBe(map)
      expect(palette.glass.map).toBeNull()
      expect(map).toBeInstanceOf(THREE.DataTexture)
      expect(emissiveMap).toBeInstanceOf(THREE.DataTexture)
      const pixels = (map as THREE.DataTexture).image.data as Uint8Array
      const blue = (x: number, y: number) => pixels[(y * 64 + x) * 4 + 2]
      expect(blue(32, 40)).toBeGreaterThan(blue(32, 26) + 55)
      expect(blue(32, 19)).toBeLessThan(blue(32, 23))
      expect(blue(32, 4)).toBeGreaterThan(blue(32, 10) + 30)
      expect(blue(1, 40)).toBeLessThan(blue(32, 40))
      const release = vi.spyOn(map!, 'dispose')
      fixture.tracker.disposeAll()
      expect(release).toHaveBeenCalledTimes(1)
    } finally { fixture.dispose() }
  })

  it('varies upper window rows without changing earlier floors when the house grows', () => {
    const fixture = terraceFixture()
    try {
      const plan = planTownRooms(filterWorldForAudience(fixture.world, 'gm')).get(fixture.roomIds[0])!
      function rows(storeys: 3 | 6) {
        plan.frontage = { ...plan.frontage, storeys }
        plan.top = plan.base + (storeys - 1) * plan.storeyHeight
        const group = new THREE.Group()
        addTownStoreys(group, plan, frontagePalette(), () => 0, style)
        const result = Array.from({ length: storeys - 1 }, (): number[][] => [])
        for (const pane of boundsOfEachBox(mesh(group, 'town-window-glass'))) {
          const center = pane.getCenter(new THREE.Vector3())
          if (center.z >= 1) continue
          const size = pane.getSize(new THREE.Vector3())
          const index = Math.floor((center.y - plan.base) / plan.storeyHeight)
          result[index].push([center.x, size.x, size.y].map(v => Math.round(v * 1000)))
        }
        return result
      }
      const original = rows(3), extended = rows(6)
      expect(extended.map(row => row.length)).toEqual([2, 1, 2, 1, 2])
      expect(new Set(extended.map(row => JSON.stringify(row))).size).toBe(5)
      expect(extended.slice(0, 2)).toEqual(original)
      expect(rows(3)).toEqual(original)
    } finally { fixture.dispose() }
  })

  it('keeps the modern default and places medieval posts, diagonal braces and beams away from windows', () => {
    const fixture = terraceFixture()
    try {
      const plan = planTownRooms(filterWorldForAudience(fixture.world, 'gm')).get(fixture.roomIds[0])!
      const palette = frontagePalette(), modern = new THREE.Group(), medieval = new THREE.Group()
      addTownStoreys(modern, plan, palette, () => 0)
      addTownStoreys(medieval, plan, palette, () => 0, style)
      expect(modern.getObjectByName('town-window-mullion')).toBeUndefined()
      expect(modern.getObjectByName('town-timber-post')).toBeUndefined()
      expect(mesh(modern, 'town-storey-belt').material).toBe(palette.trim)
      expect(mesh(medieval, 'town-storey-belt').material).toBe(palette.beam)
      expect(medieval.getObjectByName('town-window-mullion')).toBeDefined()
      expect(medieval.getObjectByName('town-window-lintel')).toBeDefined()
      expect(medieval.getObjectByName('town-timber-corbel')).toBeDefined()
      expect(medieval.getObjectByName('town-timber-post')).toBeDefined()

      const panes = boundsOfEachBox(mesh(medieval, 'town-window-glass'))
      for (const name of ['town-timber-post', 'town-timber-brace', 'town-end-pilaster', 'town-storey-belt']) {
        const part = medieval.getObjectByName(name)
        if (!(part instanceof THREE.Mesh)) continue
        for (const timber of boundsOfEachBox(part)) for (const pane of panes) {
          const overlap = timber.clone().intersect(pane)
          expect(overlap.isEmpty() || overlap.getSize(new THREE.Vector3()).length() < 0.00001).toBe(true)
        }
      }
    } finally { fixture.dispose() }
  })

  it('uses wood rails, a pitched access roof and the stone parapet only when requested', () => {
    const fixture = terraceFixture()
    try {
      const plan = planTownRooms(filterWorldForAudience(fixture.world, 'gm')).get(fixture.roomIds[1])!
      plan.frontage = { ...plan.frontage, terrace: 'stairs' }
      const palette = frontagePalette(), outline = townOutline(plan), modern = new THREE.Group(), timber = new THREE.Group()
      addTownTerrace(modern, plan, palette, outline, plan.top)
      addTownTerrace(timber, plan, palette, outline, plan.top, style)
      expect(mesh(modern, 'town-terrace-rail').material).toBe(palette.iron)
      expect(mesh(modern, 'town-terrace-cover').material).toBe(palette.trim)
      expect(mesh(timber, 'town-terrace-rail').material).toBe(palette.beam)
      expect(mesh(timber, 'town-terrace-cover').material).toBe(palette.roof.material)
      expect(timber.getObjectByName('town-terrace-post-cap')).toBeDefined()
      expect(timber.getObjectByName('town-terrace-timber-frame')).toBeDefined()
      expect(mesh(timber, 'town-terrace-rail').geometry.getAttribute('position').count)
        .toBeLessThan(mesh(modern, 'town-terrace-rail').geometry.getAttribute('position').count)
      const stone = new THREE.Group()
      addTownTerrace(stone, plan, palette, outline, plan.top, { ...style, terraceRailing: 'stone-parapet' })
      expect(mesh(stone, 'town-terrace-parapet').material).toBe(palette.groundDado?.material)
      expect(mesh(stone, 'town-terrace-parapet-cap').material).toBe(palette.sill)
      expect(stone.getObjectByName('town-terrace-rail')).toBeUndefined()
      plan.frontage = { ...plan.frontage, terrace: 'planters' }
      const planters = new THREE.Group()
      addTownTerrace(planters, plan, palette, outline, plan.top, style)
      expect(mesh(planters, 'town-terrace-planter').material).toBe(palette.sill)
      expect(planters.children.some(child => child.name === 'town-terrace-planter' && (child as THREE.Mesh).material === palette.beam)).toBe(true)
    } finally { fixture.dispose() }
  })

  it('keeps gable bracing outside the attic opening and below the roof', () => {
    const fixture = terraceFixture()
    try {
      const plan = planTownRooms(filterWorldForAudience(fixture.world, 'gm')).get(fixture.roomIds[0])!
      const group = new THREE.Group(), palette = frontagePalette(), outline = townOutline(plan)
      const middle = (outline[0][0] + outline[1][0]) / 2
      const roofHeight = (x: number) => plan.top + Math.max(0, 2.7 - Math.abs(x - middle) * 1.2)
      addTownGables(group, plan, palette, roofHeight, () => 0, style)
      const attic = mesh(group, 'town-attic-window')
      expect(group.getObjectByName('town-attic-mullion')).toBeDefined()
      const brace = mesh(group, 'town-gable-brace')
      const windows = boundsOfEachBox(attic)
      for (const bounds of boundsOfEachBox(brace)) for (const window of windows) {
        const overlap = bounds.clone().intersect(window)
        expect(overlap.isEmpty() || overlap.getSize(new THREE.Vector3()).length() < 0.00001).toBe(true)
      }
      const points = brace.geometry.getAttribute('position')
      for (let i = 0; i < points.count; i++) expect(points.getY(i)).toBeLessThan(roofHeight(points.getX(i)) + 0.001)
      const modern = new THREE.Group()
      addTownGables(modern, plan, palette, roofHeight, () => 0)
      expect(modern.getObjectByName('town-gable-brace')).toBeUndefined()
      expect(modern.getObjectByName('town-attic-mullion')).toBeUndefined()
    } finally { fixture.dispose() }
  })
})

describe('contiguous town frontages', () => {
  it('keeps the roof and front wall of an exterior-only house in the interior view', () => {
    const { world, roomIds, mount, dispose } = terraceFixture()
    try {
      const [exterior, interior] = roomIds
      const architecture = mount({ ...world,
        rooms: world.rooms.map(room => room.id === exterior ? { ...room, purpose: 'district-exterior' } : room),
        walls: world.walls.map(w => !w.roomIds.includes(exterior) ? w : { ...w,
          openings: w.openings.map(o => o.kind === 'door' ? { ...o, locked: true } : o) }),
      })
      const front = world.walls.find(w => w.roomIds.includes(exterior) && w.openings.some(o => o.kind === 'door'))!
      const wall = architecture.group.children.find(node => node.userData.wallId === front.id)!
      architecture.applyRoofMode('cutaway', new THREE.Vector3(3, 8, 0))
      expect(roofFor(architecture.group, exterior).visible).toBe(true)
      expect(roofFor(architecture.group, interior).visible).toBe(false)
      expect(wall.scale.y).toBe(1)
    } finally { dispose() }
  })

  it('keeps actual ground openings and clips each roof to the shared plan seam', () => {
    const { world, roomIds, mount, dispose } = terraceFixture()
    try {
      const architecture = mount()
      const { group } = architecture
      group.updateMatrixWorld()
      expect(world.buildings).toHaveLength(1)
      const [first, middle, last] = roomIds.map(id => roofFor(group, id))
      const [gable, terrace, tower] = [first, middle, last].map(roofBounds)
      expect(gable.max.x).toBeCloseTo(5, 5)
      const trim = new THREE.Box3().setFromObject(mesh(first, 'roof-eave-fascia'))
      expect(trim.max.x).toBeCloseTo(gable.max.x, 5)
      expect(trim.max.y).toBeGreaterThan(gable.max.y)
      expect(terrace.min.x).toBeCloseTo(5, 5)
      expect(terrace.max.x).toBeCloseTo(9, 5)
      expect(tower.min.x).toBeCloseTo(9, 5)
      expect(tower.max.y - tower.min.y).toBeGreaterThan(3.6)
      expect(tower.max.y).toBeGreaterThan(terrace.max.y + 6)
      expect(mesh(first, 'pitched-roof-deck').material).toBeInstanceOf(THREE.MeshStandardMaterial)
      expect(mesh(last, 'pitched-roof-deck').material).toBeInstanceOf(THREE.MeshStandardMaterial)
      expect(mesh(last, 'stone-chimney').position.x).toBeCloseTo(10.2)
      expect(mesh(last, 'stone-chimney').position.z).toBeCloseTo(2.6)
      expect(middle.getObjectByName('town-terrace-rail')).toBeDefined()
      expect(middle.getObjectByName('parapet-merlon')).toBeUndefined()
      expect(architecture.roofShelter?.contains(7, terrace.max.y - 0.1, 2)).toBe(true)
      expect(architecture.roofShelter?.contains(7, terrace.max.y + 0.3, 2)).toBe(false)

      const groundId = world.walls.find(wall => wall.roomIds.length === 1 && wall.roomIds.includes(roomIds[0])
        && wall.startMm.y === 1000 && wall.endMm.y === 1000)!.id
      const ground = group.children.find(child => child.name === 'wall' && child.userData.wallId === groundId)!
      const wallMesh = mesh(ground, 'wall-solid')
      const at = (x: number, y: number) => new THREE.Raycaster(new THREE.Vector3(x, y, 0), new THREE.Vector3(0, 0, 1)).intersectObject(wallMesh)
      expect(at(2.2, 1.2)).toEqual([])
      expect(at(3.8, 1.28)).toEqual([])
      expect(at(4.45, 1.2)).toHaveLength(1)
      expect(mesh(ground, 'window-pane').material.transparent).toBe(false)
      expect(ground.getObjectByName('door-leaf')).toBeDefined()
      const geometry = wallMesh.geometry
      expect(geometry.groups.reduce((sum, section) => sum + section.count, 0)).toBe(geometry.index!.count)

      architecture.applyRoofMode('cutaway', new THREE.Vector3(3, 8, 0))
      expect([first, middle, last].every(roof => !roof.visible)).toBe(true)
      expect(ground.scale.y).toBeLessThan(0.2)
      architecture.applyRoofMode('floor', new THREE.Vector3())
      expect(ground.scale.y).toBeCloseTo(0.65)
      architecture.applyRoofMode('exterior', new THREE.Vector3())
      expect([first, middle, last].every(roof => roof.visible)).toBe(true)
      expect(ground.scale.y).toBe(1)
    } finally { dispose() }
  })

  it('leaves covered side windows out, keeps nearby opaque draw batches and handles a traditional neighbour', () => {
    const { roomIds, world, mount, tracker, dispose } = terraceFixture()
    let batches: WallRenderBatches | undefined
    try {
      const { group } = mount()
      const scene = new THREE.Scene().add(group)
      batches = new WallRenderBatches(group, tracker)
      scene.add(batches.group)
      scene.updateMatrixWorld()
      const tall = roofFor(group, roomIds[0])
      const side = mesh(tall, 'town-window-glass').geometry.getAttribute('position')
      const adjacentWindowY: number[] = []
      for (let i = 0; i < side.count; i++) if (side.getX(i) > 5) adjacentWindowY.push(side.getY(i))
      expect(adjacentWindowY.length).toBeGreaterThan(0)
      expect(Math.min(...adjacentWindowY)).toBeGreaterThan(2950 / 1000 + 1.21)
      batches.render(() => {
        expect(batches!.group.children.some(child => child.visible && child.name === 'render-roof-region')).toBe(true)
        expect(mesh(tall, 'pitched-roof-deck').layers.mask).toBe(0)
      }, true, true)
      expect(mesh(tall, 'pitched-roof-deck').layers.mask).toBe(1)
      expect(group.getObjectByName('render-roof-region')).toBeUndefined()

      const mixed = {
        ...world, rooms: world.rooms.map(room => room.id === roomIds[1] ? { ...room, frontage: undefined } : room),
      }
      const legacy = mount(mixed).group
      const roofs = legacy.children.filter(child => child.userData.roofGroup)
      expect(roofs).toHaveLength(3)
      const conventional = roofs.find(roof => roof.userData.frontage !== true) as THREE.Group
      const bounds = roofBounds(conventional)
      expect(bounds.min.x).toBeCloseTo(5, 4)
      expect(bounds.max.x).toBeCloseTo(9, 4)
    } finally { batches?.dispose(); dispose() }
  })

  it('does not obtain roof shelter or apertures from rooms and openings removed by the player filter', () => {
    const { roomIds, world, mount, dispose } = terraceFixture()
    try {
      const publicWorld = {
        ...world,
        rooms: world.rooms.map(room => room.id === roomIds[2] ? { ...room, visibility: 'gm' as const } : room),
        walls: world.walls.map(wall => ({
          ...wall,
          openings: wall.roomIds.includes(roomIds[0]) ? wall.openings.map(opening => opening.kind === 'window'
            ? { ...opening, secret: true, revealed: false } : opening) : wall.openings,
        })),
      }
      const architecture = mount(publicWorld, true)
      const { group } = architecture
      group.updateMatrixWorld()
      expect(group.children.filter(child => child.userData.roofGroup).map(child => child.userData.roomId)).toEqual(roomIds.slice(0, 2))
      expect(architecture.roofShelter?.contains(10.5, 1.3, 2)).toBe(false)
      const front = world.walls.find(wall => wall.roomIds.includes(roomIds[0]) && wall.openings.length === 2)!
      const ground = group.children.find(child => child.userData.wallId === front.id)!
      expect(ground.getObjectByName('window-frame')).toBeUndefined()
      const ray = new THREE.Raycaster(new THREE.Vector3(3.8, 1.28, 0), new THREE.Vector3(0, 0, 1))
      expect(ray.intersectObject(mesh(ground, 'wall-solid'))).toHaveLength(1)
    } finally { dispose() }
  })

  it('keeps diagonal seams exact when a room ring begins at another corner', () => {
    const { world, roomIds, mount, dispose } = terraceFixture()
    try {
      const rotated = ({ x, y }: { x: number; y: number }) => ({ x: 9000 + (3 * x - 4 * y) / 5, y: 2000 + (4 * x + 3 * y) / 5 })
      const turn = {
        ...world,
        rooms: world.rooms.map((room, i) => {
          const ring = room.polygonMm.map(rotated)
          return { ...room, polygonMm: i === 1 ? [...ring.slice(1), ring[0]].toReversed() : ring }
        }),
        walls: world.walls.map(wall => ({ ...wall, startMm: rotated(wall.startMm), endMm: rotated(wall.endMm) })),
      }
      const { group } = mount(turn)
      const limits = roomIds.map(id => {
        const roof = roofFor(group, id)
        return decks(roof).flatMap(deck => {
          const positions = (deck as THREE.Mesh).geometry.getAttribute('position')
          return Array.from({ length: positions.count }, (_, i) => (positions.getX(i) - 9) * 0.6 + (positions.getZ(i) - 2) * 0.8)
        })
      })
      expect(Math.max(...limits[0])).toBeCloseTo(5, 5)
      expect(Math.min(...limits[1])).toBeCloseTo(5, 5)
      expect(Math.max(...limits[1])).toBeCloseTo(9, 5)
      expect(Math.min(...limits[2])).toBeCloseTo(9, 5)
    } finally { dispose() }
  })

  it('shows an individual ground wall finish without recoloring the upper storeys', () => {
    const { world, roomIds, mount, dispose } = terraceFixture()
    try {
      const wall = world.walls.find(w => w.roomIds.length === 1 && w.roomIds[0] === roomIds[0])!
      const { group } = mount({ ...world, walls: world.walls.map(w => w === wall ? { ...w, style: 'timber-cabin' } : w) })
      const selected = group.children.find(child => child.userData.wallId === wall.id)!
      const ground = selected.getObjectByName('wall-solid') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial[]>
      const upper = mesh(roofFor(group, roomIds[0]), 'town-upper-wall')
      expect(ground.material[0].color.getHex()).not.toBe(upper.material.color.getHex())
    } finally { dispose() }
  })

  it('puts the selected roof garden inside its railings and keeps the adjacent terrace open', () => {
    const { world, roomIds, mount, dispose } = terraceFixture()
    try {
      const terraces = ['open', 'garden', 'planters'] as const
      const { group } = mount({
        ...world, rooms: world.rooms.map((room, i) => ({ ...room, frontage: {
          ...room.frontage!, terrace: terraces[i], roof: { ...room.frontage!.roof, style: 'flat' as const },
        } })),
      })
      const [open, planted, planters] = roomIds.map(id => roofFor(group, id))
      expect(open.getObjectByName('town-terrace-rail')).toBeDefined()
      expect(open.getObjectByName('town-terrace-planter')).toBeUndefined()
      expect(open.getObjectByName('town-terrace-garden')).toBeUndefined()
      const lawn = new THREE.Box3().setFromObject(mesh(planted, 'town-terrace-garden'))
      expect(lawn.min.x).toBeGreaterThan(5.2)
      expect(lawn.max.x).toBeLessThan(8.8)
      expect(lawn.min.z).toBeGreaterThan(1.2)
      expect(lawn.max.z).toBeLessThan(6.0)
      expect(mesh(planted, 'town-terrace-garden').material.map).toBeTruthy()
      expect(planters.getObjectByName('town-terrace-planter')).toBeDefined()
      expect(planters.getObjectByName('town-terrace-garden')).toBeUndefined()
    } finally { dispose() }
  })

  it('keeps garden and planter on the same side of the roof for either room winding', () => {
    const { world, roomIds, mount, dispose } = terraceFixture()
    try {
      const room = world.rooms[1]
      const bounds = (reverse: boolean) => {
        const { group } = mount({ ...world, rooms: world.rooms.with(1, {
          ...room, polygonMm: reverse ? room.polygonMm.toReversed() : room.polygonMm,
          frontage: { ...room.frontage!, terrace: 'garden' },
        }) })
        const roof = roofFor(group, roomIds[1])
        return ['town-terrace-garden', 'town-terrace-planter'].flatMap(name => {
          const box = new THREE.Box3().setFromObject(mesh(roof, name))
          return [...box.min.toArray(), ...box.max.toArray()]
        })
      }
      const expected = bounds(false)
      bounds(true).forEach((value, i) => expect(value).toBeCloseTo(expected[i], 4))
    } finally { dispose() }
  })

  it('keeps different terrace accents when a template gets new IDs and a rotated placement', () => {
    const { world, roomIds, mount, dispose } = terraceFixture()
    try {
      const tones = ['clay', 'ochre', 'plum'] as const
      const source = {
        ...world, rooms: world.rooms.map((room, i) => ({
          ...room, frontage: {
            ...room.frontage!, storeys: 1 as const, roofTone: tones[i],
            roof: { ...room.frontage!.roof, style: 'flat' as const, overhangMm: i === 2 ? 180 : 210 },
          },
        })),
      }
      const roomId = (id: string) => `placed-${id}`
      const placedAt = ({ x, y }: { x: number; y: number }) => ({ x: 11_000 - y, y: 2000 + x })
      const copy = {
        ...source,
        rooms: source.rooms.map(room => ({ ...room, id: roomId(room.id), polygonMm: room.polygonMm.map(placedAt) })),
        walls: source.walls.map(wall => ({
          ...wall, roomIds: wall.roomIds.map(roomId), startMm: placedAt(wall.startMm), endMm: placedAt(wall.endMm),
        })),
        buildings: source.buildings.map(building => ({ ...building, roomIds: building.roomIds.map(roomId) })),
      }
      const original = mount(source).group
      const placed = mount(copy).group
      const accentNames = (roof: THREE.Group) => ['town-terrace-access', 'town-terrace-planter']
        .filter(name => roof.getObjectByName(name))
      const accents = roomIds.map(id => accentNames(roofFor(original, id)))
      expect(accents).toEqual([['town-terrace-access'], ['town-terrace-planter'], []])
      expect(roomIds.map(id => accentNames(roofFor(placed, roomId(id))))).toEqual(accents)
      for (const [i, names] of accents.entries()) {
        for (const name of names) {
          const start = new THREE.Box3().setFromObject(mesh(roofFor(original, roomIds[i]), name)).getCenter(new THREE.Vector3())
          const end = new THREE.Box3().setFromObject(mesh(roofFor(placed, roomId(roomIds[i])), name)).getCenter(new THREE.Vector3())
          expect(end.distanceTo(new THREE.Vector3(11 - start.z, start.y, 2 + start.x))).toBeLessThan(0.000002)
        }
      }
    } finally { dispose() }
  })
})
