import assert from 'node:assert/strict'
import {
  WorldStore, compileEnclosures, enclosureContains, filterSceneForAudience, filterWorldForAudience, sameJsonValue,
  type AudienceSceneV2, type PointMm, type SpatialQueryV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { importProjectArchiveV2 } from '@sceneweave/storage'
import { compileGeology, compileSpatialQuery, prepareSpatialScene, resolveWalkArrival } from '@sceneweave/terrain'

// Keep all scene-specific expectations in the authoring tools.
export const flagshipSpecs = {
  'sky-island': ['fairytale-riverside', 'bright', 104000, 88000, 2],
  atlantis: ['modern-urban', 'bright', 112000, 92000, 1],
  'cliff-fortress': ['fantasy-medieval', 'grim', 104000, 88000, 4],
  'canyon-city': ['fantasy-medieval', 'warm', 108000, 84000, 4],
} as const

export function verifyFlagship(key: keyof typeof flagshipSpecs, title: string, source: WorldDocumentV2, bytes: Uint8Array) {
  const doc = importProjectArchiveV2(bytes)
  assert(sameJsonValue(source, doc), key + ' changed on archive round trip')
  assert.equal(doc.name, title)
  const { landscape, mood } = doc.environment
  const base = doc.floors.find(f => f.id === landscape?.baseFloorId)
  assert(base?.terrainDomain === 'continuous' && base.heightfield?.cellSizeMm === 500)
  assert((landscape?.extentMm ?? 0) >= 600000)
  assert.deepEqual([doc.packId, mood, base.boundsMm.width, base.boundsMm.height, doc.floors.length], flagshipSpecs[key])
  assert(doc.relations?.spatialVersion === 1 && !doc.relations.enabled && !doc.extensions && !doc.extras)
  assert(doc.rooms.length && doc.buildings.length && doc.walls.length && doc.props.length && Object.keys(doc.assets).length)
  for (const asset of Object.values(doc.assets)) assert(asset.dataUrl?.startsWith('data:' + asset.mimeType + ';base64,'))
  for (const prop of doc.props) if (prop.modelAssetId) assert.equal(doc.assets[prop.modelAssetId]?.mimeType, 'model/gltf-binary')

  // Exercise the editor command path on the imported data, leaving the archive untouched.
  const store = new WorldStore(doc)
  assert(store.updateRoom(doc.rooms[0].id, { name: 'Preview' }))
  assert.equal(store.getSnapshot().rooms[0].name, 'Preview')
  assert(store.undo() && sameJsonValue(store.getSnapshot(), doc))
  assert(store.redo() && store.getSnapshot().rooms[0].name === 'Preview')
  for (const audience of ['gm', 'player'] as const) {
    const scene = prepareSpatialScene(filterSceneForAudience(doc, audience))
    const query = compileSpatialQuery(scene)
    const views = scene.cameraViewpoints
    assert.deepEqual(views.map(v => v.name.slice(0, 2)), ['01', '02', '03', '04'])
    assert.deepEqual(scene.opening3D, { kind: 'viewpoint', viewpointId: views[0].id })
    assert(views.some(v => v.arrivalFeetMm))
    for (const view of views) {
      assert(view.composition === 'world' && scene.floors.some(v => v.floor.id === view.floorId), view.name)
      assert.notEqual(query.mediumAt(view.positionMm), 'solid', view.name)
      if (view.arrivalFeetMm) assert(resolveWalkArrival(query, view.arrivalFeetMm), view.name)
    }
    if (key === 'sky-island') verifyIslands(scene, query)
    if (key === 'atlantis') verifyEnclosures(scene, query)
    if (key === 'cliff-fortress') verifyFortress(doc, scene, query)
    if (key === 'canyon-city') verifyCanyon(scene, query)
  }
  return doc
}

function center(polygon: PointMm[]) {
  const mean = (axis: keyof PointMm) => Math.round(polygon.reduce((s, p) => s + p[axis], 0) / polygon.length)
  return { x: mean('x'), y: mean('y') }
}

function verifyIslands(scene: AudienceSceneV2, query: SpatialQueryV2) {
  const sky = scene.floors.find(v => v.floor.terrainDomain === 'patches')
  assert(sky && sky.floor.elevationMm === 22000)
  assert.equal(compileGeology(scene).patchOutlines(sky.floor.id).length, 3)
  const islands = sky.terrainAreas.filter(a => a.groundSupport?.mode === 'auto')
  assert.equal(islands.length, 3)
  for (const island of islands) {
    assert(island.groundSupport?.mode === 'auto' && island.groundSupport.profile === 'weathered')
    const rock = query.terrainIntervalsAt(sky.floor.id, center(island.polygonMm), 'host')[0]
    assert(rock?.bottom === 'floating-rock' && rock.bottomElevationMm > 0 && rock.bottomElevationMm < rock.topElevationMm)
  }
  assert(sky.spills?.some(s => s.landingKind === 'water' && s.landingFloorId === scene.environment.landscape?.baseFloorId
    && s.sourceElevationMm - s.landingElevationMm === 22000 && (s.landingOffsetMm?.y ?? 0) > 2000),
  'Expected a 22 m waterfall landing beyond the shore in the lake')
  const landings = scene.cameraViewpoints.flatMap(v => v.arrivalFeetMm
    ? [query.supportBelow(v.arrivalFeetMm, { maxRiseMm: 450, maxDropMm: 450 })?.floorId] : [])
  assert(scene.floors.every(v => landings.includes(v.floor.id)), 'Both the lakeside and the island require an arrival')
}

function verifyEnclosures(scene: AudienceSceneV2, query: SpatialQueryV2) {
  const { enclosures, cameraViewpoints: views, environment } = scene
  assert.equal(environment.globalWaterLevelMm, 34000)
  const beacon = scene.floors[0].props.find(p => p.modelAssetId === 'tide-beacon')
  assert(beacon && !beacon.spaceId && beacon.elevationMm < 34000)
  const bed = query.terrainSurfaceAt(beacon.floorId, beacon.positionMm)!.pointMm.elevationMm
  const top = bed - scene.floors[0].floor.elevationMm + beacon.elevationMm + beacon.sizeMm.height
  assert(top >= 38000 && top <= 42000)
  assert.equal(query.mediumAt({ ...beacon.positionMm, elevationMm: top - 100 }), 'solid')
  assert.equal(query.mediumAt({ ...beacon.positionMm, elevationMm: top + 100 }), 'air')
  assert(!scene.floors[0].props.some(p => p.modelAssetId === 'terrace-ring'))
  assert(new Set(scene.floors[0].rooms.map(r => r.frontage?.wallStyle).filter(Boolean)).size >= 4)
  assert.deepEqual(views.map(v => query.mediumAt(v.positionMm)), ['water', 'sealed-air', 'sealed-air', 'sealed-air'])
  const eye = views[3].positionMm
  assert.deepEqual(query.mediumIntervals(eye, { ...eye, elevationMm: 42000 }).map(i => i.medium), ['sealed-air', 'water', 'air'])
  const halls = enclosures.filter(e => e.shape.kind !== 'vault')
  assert.deepEqual(halls.map(e => e.shape.kind).sort(), ['dome', 'dome', 'dome', 'glass-pavilion'])
  for (const room of scene.floors[0].rooms) {
    const hall = halls.find(e => e.id === room.spaceId)
    const profile = scene.floors[0].buildings.find(b => b.id === room.buildingId)?.profile
    const elevationMm = room.elevationMm + (profile?.storeys ?? 1) * (profile?.storeyHeightMm ?? 3000)
    assert(hall && room.polygonMm.every(p => enclosureContains(hall, { ...p, elevationMm })), room.name)
  }
  const field = compileEnclosures(enclosures, environment.globalWaterLevelMm)
  const groups = halls.map(hall => new Set([hall]))
  for (const shell of enclosures) {
    const { shape, rotationDeg, centerMm } = shell
    const inside = { ...centerMm, elevationMm: 1600 }
    assert(shell.sealMedium && query.mediumAt(inside) === 'sealed-air', shell.id)
    assert.deepEqual(query.exposureAt(inside), { sealed: true, precipitation: 0, wind: 0, outdoorFog: 0 })
    if (shape.kind !== 'vault') continue
    const angle = rotationDeg * Math.PI / 180
    const [a, b] = [-.5, .5].map(k => ({
      x: Math.round(centerMm.x - k * shape.lengthMm * Math.sin(angle)),
      y: Math.round(centerMm.y + k * shape.lengthMm * Math.cos(angle)), elevationMm: 1600,
    }))
    const [from, to] = [a, b].map(p => halls.find(e => enclosureContains(e, p)))
    assert(from && to && from !== to, shell.id)
    const left = groups.find(g => g.has(from))!, right = groups.find(g => g.has(to))!
    if (left !== right) {
      for (const hall of right) left.add(hall)
      groups.splice(groups.indexOf(right), 1)
    }
    const sight = query.mediumIntervals(a, b)
    assert(sight.length === 1 && sight[0].medium === 'sealed-air' && sight[0].tExit === 1, shell.id)
    // Test the glass union continuously, then follow the actual undulating floor in 0.5 m strides.
    assert.equal(field.sweepCapsule({ ...a, elevationMm: 0 }, { ...b, elevationMm: 0 }, { radiusMm: 360, heightMm: 1700 }), undefined)
    const steps = Math.ceil(shape.lengthMm / 500)
    for (let i = 0; i <= steps; i++) {
      const x = Math.round(a.x + (b.x - a.x) * i / steps), y = Math.round(a.y + (b.y - a.y) * i / steps)
      const feet = resolveWalkArrival(query, { x, y, elevationMm: 0 })
      assert(feet && query.mediumAt({ x, y, elevationMm: feet.elevationMm + 1600 }) === 'sealed-air',
        shell.id + ' blocked or wet at ' + x + ', ' + y)
    }
  }
  assert.equal(groups.length, 1, 'All halls must share a continuous dry enclosure')
}

function verifyFortress(doc: WorldDocumentV2, scene: AudienceSceneV2, query: SpatialQueryV2) {
  assert.equal(scene.environment.globalWaterLevelMm, 0)
  const base = scene.floors.find(v => v.floor.id === scene.environment.landscape?.baseFloorId)
  const inn = base?.rooms.find(r => r.name === '余烬酒馆')
  const upstairs = scene.floors.find(v => v.props.some(p => p.category === 'bed'))
  assert(base && inn && base.props.some(p => p.roomId === inn.id) && upstairs && base.paths.some(p => p.kind === 'stairs'
    && p.fromElevationMm === inn.elevationMm && p.toElevationMm === upstairs.floor.elevationMm))
  assert(scene.floors.some(v => v.floor.surfaceHostFloorId === base.floor.id && v.rooms.length))
  const gate = scene.excavations.find(e => e.floorId === base.floor.id && e.clearHeightMm > 10000)
  assert(gate && gate.terrainFloorId === base.floor.id && gate.ceiling?.kind === 'arch')
  assert(query.terrainIntervalsAt(base.floor.id, center(gate.polygonMm), 'excavated').some(s => s.bottomEntityId === gate.id))

  const vault = doc.floors.find(f => f.visibility === 'gm')
  const cut = doc.excavations?.find(e => e.floorId === vault?.id && e.visibility === 'gm')
  const door = doc.walls.flatMap(w => w.openings).find(o => o.secret && !o.revealed)
  assert(vault && cut && door)
  const wall = base.walls.find(w => w.id === door.wallId)
  assert(wall?.spaceId && base.rooms.some(r => r.spaceId === wall.spaceId && wall.roomIds.includes(r.id)))
  const clues = doc.notes.filter(n => n.visibility === 'gm')
  assert([wall.spaceId, cut.id].every(id => clues.some(n => n.spaceId === id && n.kind === 'clue')),
    'The warehouse and the vault each require a GM-only clue')
  const p = center(cut.polygonMm)
  const rock = query.terrainIntervalsAt(cut.terrainFloorId, p, 'excavated')
  if (scene.audience === 'gm') {
    const floor = scene.floors.find(v => v.floor.id === vault.id)
    assert(floor && floor.rooms.some(r => r.spaceId === cut.id) && floor.buildings.length && floor.props.length)
    assert(clues.every(n => scene.floors.some(v => v.notes.some(note => note.id === n.id))))
    assert(rock.some(s => s.entityId === cut.id) && wall.openings.some(o => o.id === door.id))
    return
  }
  assert.equal(filterWorldForAudience(doc, 'player', vault.id).floor.id, 'empty-player')
  assert.deepEqual(rock, query.terrainIntervalsAt(cut.terrainFloorId, p, 'host'))
  const visible = JSON.stringify(scene)
  const privateItems = [...doc.rooms, ...doc.buildings, ...doc.props, ...doc.paths, ...doc.walls, ...doc.lights]
    .filter(e => e.floorId === vault.id)
  assert(!wall.openings.length && wall.blocksMovement && wall.blocksSight)
  for (const item of [vault, cut, door, ...privateItems, ...clues]) assert(!visible.includes(JSON.stringify(item.id)), item.id)
  for (const name of [vault.name, ...doc.buildings.filter(b => b.floorId === vault.id).map(b => b.name), ...clues.map(n => n.text)]) {
    assert(!visible.includes(name), name)
  }
  // Probe the warehouse's north wall at the concealed opening and the mask above normal door height.
  const x = wall.startMm.x + door.centerOffsetMm, y = wall.startMm.y
  const at = (x: number, y: number, elevationMm: number) => ({ x, y, elevationMm })
  assert.equal(query.traceSegment(at(x, y + 500, 1600), at(x, y - 500, 1600), 'sight')?.entityId, wall.id)
  const mask = scene.privacyVolumes[0]
  assert(mask && base.privacyMasks.length)
  const left = Math.min(...mask.outerMm.map(p => p.x)), mid = center(mask.outerMm).y
  const across = (z: number) => query.traceSegment(at(left - 400, mid, z), at(left + 2200, mid, z), 'sight')
  assert.equal(across(4250)?.kind, 'privacy-mask')
  assert.equal(across(5200), undefined)
}

function verifyCanyon(scene: AudienceSceneV2, query: SpatialQueryV2) {
  const host = scene.environment.landscape?.baseFloorId
  const crown = scene.floors.find(v => v.floor.surfaceHostFloorId === host && v.floor.elevationMm >= 34000)
  assert(host && crown?.floor.terrainDomain === 'none' && crown.floor.surfaceHostFloorId === host && crown.rooms.length)
  assert(crown.floor.elevationMm <= 42000)
  const props = scene.floors.flatMap(v => v.props)
  for (const fitting of ['cantilever', 'red-colonnade', 'hip-eave', 'hall-roof']) {
    assert(props.some(p => p.modelAssetId === fitting), fitting)
  }
  assert(!props.some(p => p.modelAssetId === 'daybreak' || p.modelAssetId === 'festival-standard'))
  assert(scene.excavations.some(c => c.ceiling?.kind === 'natural'))
  assert(scene.excavations.filter(c => c.ceiling?.kind === 'arch' && c.ceiling.riseMm + c.clearHeightMm >= 12000).length === 1)
  const lookout = scene.cameraViewpoints[3].arrivalFeetMm
  assert(lookout && query.terrainSurfaceAt(host, lookout)?.pointMm.elevationMm === crown.floor.elevationMm)
  assert(scene.floors.some(v => v.floor.elevationMm > 0 && v.paths.some(p => p.kind === 'bridge')))
  const levels = new Set<string>()
  let stacked = false
  for (const cut of scene.excavations) {
    const floor = scene.floors.find(v => v.floor.id === cut.floorId)
    assert(cut.terrainFloorId === host)
    assert(floor?.rooms.some(r => r.spaceId === cut.id) && floor.lights.some(l => l.spaceId === cut.id), cut.id)
    const rock = query.terrainIntervalsAt(host, center(cut.polygonMm), 'excavated')
    assert(rock.some(s => s.entityId === cut.id) && rock.some(s => s.bottomEntityId === cut.id), cut.id)
    // Three vertically stacked voids split one host column into four solid intervals.
    if (rock.length === 4) stacked = true
    levels.add(cut.floorId)
  }
  assert(stacked && levels.size === 3 && levels.has(host), 'Expected three stacked excavated levels below the city')
  if (scene.audience !== 'player') return

  // Check actual support and clearance along the routes. Leave room at the
  // feet for adjacent risers, as in the walking controller's step-up sweep.
  function passage(id: string, a: PointMm, b: PointMm, from: number, to = from) {
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 300)
    for (let i = 0; i <= steps; i++) {
      const mix = (s: number, t: number) => Math.round(s + (t - s) * i / steps)
      const x = mix(a.x, b.x), y = mix(a.y, b.y)
      const feet = query.supportBelow({ x, y, elevationMm: mix(from, to) }, { maxRiseMm: 450, maxDropMm: 450 })
      assert(feet && !query.intersectsCapsule({ x, y, elevationMm: feet.pointMm.elevationMm + 450 },
        { radiusMm: 360, heightMm: 1250 }), id + ' blocked or unsupported at ' + x + ', ' + y)
    }
  }
  for (const cut of scene.excavations) {
    const { x } = center(cut.polygonMm)
    const deck = scene.floors.find(f => f.floor.id === cut.floorId)?.paths.find(p =>
      p.kind === 'bridge' && p.elevationMm === cut.bottomElevationMm)
    const back = Math.min(...cut.polygonMm.map(p => p.y))
    const flight = scene.floors.flatMap(f => f.paths).find(p => p.spaceId === cut.id && p.kind === 'stairs')
    if (flight) {
      const y = flight.centerlineMm[0].y
      passage(cut.id, { x, y: back + 3600 }, { x, y }, cut.bottomElevationMm)
      passage(cut.id, { x, y }, flight.centerlineMm[0], cut.bottomElevationMm)
    } else passage(cut.id, { x, y: back + 3600 }, { x, y: deck?.centerlineMm[0].y ?? 31400 }, cut.bottomElevationMm)
  }
  for (const floor of scene.floors) for (const path of floor.paths) {
    if (path.kind !== 'bridge' && path.kind !== 'stairs' && path.kind !== 'ramp') continue
    const [a, b] = path.centerlineMm
    passage(path.id, a, b, path.fromElevationMm ?? path.elevationMm, path.toElevationMm ?? path.elevationMm)
  }
  const approach = crown.paths.find(p => p.kind === 'road')!.centerlineMm
  for (let i = 1; i < approach.length; i++) passage('Palace approach', approach[i - 1], approach[i], crown.floor.elevationMm)
}
