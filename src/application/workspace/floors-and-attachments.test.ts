import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { afterEach, describe, expect, it } from 'vitest'
import { ProjectRepository } from '../../platform/browser/storage/repository.js'
import { applyCommands } from '../../shared/commands/commands.js'
import { createCompositionContent } from '../../shared/appearance/graph.js'
import { copiedMapAnchor, copiedMapId } from '../../shared/floors/copy-map.js'
import { mapDepartures, mapEndpointAt, visibleMapFloors } from '../../shared/floors/map-layout.js'
import { defaultDisplayFloorId } from '../../shared/floors/output.js'
import { resolveBuildingStructurePort } from '../../shared/generation/building-port.js'
import { sha256Bytes } from '../../shared/project/binary.js'
import { exportProject, importProjectArchive } from '../../shared/project/file.js'
import { inspectZip } from '../../shared/project/zip.js'
import { projectScene } from '../../shared/projection/projection.js'
import { validateCompositionContent } from '../../shared/validation/content.js'
import { cloneJson } from '../../shared/validation/json.js'
import { fromBundle, fromVerifiedBundle, toBundle } from './project.js'
import { Workspace } from './workspace.js'
import { fixture, runtime, validation } from './test-fixtures.js'

const sessions: Workspace[] = [], repos: ProjectRepository[] = [], names: string[] = []
const p = (x: number, y: number) => ({ x, y })
const rect = (x: number, y: number, width: number, height: number) => [p(x, y), p(x + width, y), p(x + width, y + height), p(x, y + height)]
const mapBounds = { x: 0, y: 0, width: 12000, height: 15000 }
const newFloor = (id: string, name: string) => ({
  type: 'createFloor' as const, id, name, boundsMm: mapBounds, outputBoundsMm: mapBounds, newLayerId: `${id}-layer`, layerName: '地面',
})
const level = (floorId: string) => ({ floorId, offsetMm: p(0, 0) })
const pointOn = (floorId: string, x: number, y: number) => ({ floorId, pointMm: p(x, y) })
function emptyWorkspace() {
  const name = `general-tools-${crypto.randomUUID()}`, repo = new ProjectRepository({ name, runtime, validation })
  const workspace = new Workspace(repo, { runtime, validation })
  repos.push(repo); names.push(name); sessions.push(workspace)
  return { workspace, repo }
}
async function setup(building = false) {
  const bundle = fixture({ image: true })
  if (building) {
    bundle.project.document.props.item.positionMm = p(2000, 2000)
    bundle.project.document.props.other.positionMm = p(3000, 3000)
    let document = applyCommands(bundle.project.document, [
      { type: 'createTerrainArea', id: 'yard', floorId: 'blank-floor', boundaryMm: rect(6000, 3000, 12000, 14000), groundElevationMm: 0, coveragePriority: 0 },
      { type: 'createRoom', id: 'hut', floorId: 'blank-floor', boundaryMm: rect(8000, 8000, 4000, 4000), thicknessMm: 200, supportRef: { kind: 'terrainArea', id: 'yard' } },
    ], runtime)
    const wall = Object.values(document.walls).find(w => document.vertices[w.startVertexId].yMm === 8000 && document.vertices[w.endVertexId].yMm === 8000)!
    document = applyCommands(document, [{ type: 'addOpening', id: 'door', wallId: wall.id, offsetReferenceVertexId: wall.startVertexId, offsetMm: 1400, widthMm: 1200, kind: 'door', state: 'closed', locked: true }], runtime)
    const port = resolveBuildingStructurePort(document, 'door', 1000)
    document = applyCommands(document, [{ type: 'createPath', id: 'road', floorId: 'blank-floor', centerlineMm: [port.outsideMm, p(port.outsideMm.x, 5000), p(15000, 5000)], widthMm: 1000, supportRefs: [port.supportRef] }], runtime)
    Object.assign(bundle.project, createCompositionContent(document, runtime))
  }
  const { workspace, repo } = emptyWorkspace(), project = await fromBundle(bundle, validation)
  await workspace.adoptNew(project)
  return { workspace, repo, project }
}
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.close().catch(() => {})
  for (const repo of repos.splice(0)) repo.close()
  for (const name of names.splice(0)) await Dexie.delete(name)
})

describe('composite map workspace', () => {
  it('extends 96 blank cells with stable geometry and preserves a fixed print crop', async () => {
    const { workspace } = await setup()
    const floorId = 'blank-floor', grid = { sizeMm: 1000, visible: true }
    const crop = { x: 1000, y: 1000, width: 12000, height: 12000 }
    await workspace.execute([{ type: 'setMapGrid', floorId, grid }, { type: 'setFloorOutputBounds', id: floorId, outputBoundsMm: crop }])
    const before = toBundle(workspace.getState().project!)
    await workspace.execute(Array.from({ length: 12 }, () => ({ type: 'expandMap' as const, floorId, side: 'left' as const })))
    const after = toBundle(workspace.getState().project!)
    expect(after.project.document.floors[floorId].boundsMm).toEqual({ x: -96000, y: 0, width: 116000, height: 20000 })
    expect(after.project.document.floors[floorId].outputBoundsMm).toEqual(crop)
    expect(after.project.document.props).toEqual(before.project.document.props)
    expect(after.project.document.terrainAreas).toEqual(before.project.document.terrainAreas)
    const initial = await exportProject(before, validation), expanded = await exportProject(after, validation)
    expect(Math.abs(expanded.length - initial.length)).toBeLessThan(1024)
  })

  it('shares a ruin between anchored entrances, keeps directions and copies an independent building with its native attachments', async () => {
    const { workspace, repo } = await setup(true)
    await workspace.execute([newFloor('woods', '林地'), newFloor('ruin', '遗迹')])
    const scene = () => workspace.getDocument()!
    const well = mapEndpointAt(scene(), 'blank-floor', p(2000, 2000), ['item'])
    expect(well.anchor).toEqual({ kind: 'prop', id: 'item' })
    await workspace.execute([
      { type: 'setMapLink', link: { id: 'well', name: '村井', from: well, to: pointOn('ruin', 5000, 5000), direction: 'both' } },
      { type: 'setMapLink', link: { id: 'cave', name: '林洞', from: pointOn('woods', 4000, 4000), to: pointOn('ruin', 1000, 5000), direction: 'both' } },
      { type: 'setMapLink', link: { id: 'pit', name: '陷坑', from: pointOn('woods', 1500, 1700), to: pointOn('ruin', 6500, 7000), direction: 'forward' } },
    ])
    expect(mapDepartures(scene(), 'ruin')).toEqual(expect.arrayContaining([
      expect.objectContaining({ pointMm: p(5000, 5000), targetFloorId: 'blank-floor', targetMm: p(2000, 2000) }),
      expect.objectContaining({ pointMm: p(1000, 5000), targetFloorId: 'woods', targetMm: p(4000, 4000) }),
    ]))
    expect(mapDepartures(scene(), 'ruin')).toHaveLength(2)
    expect(mapDepartures(scene(), 'woods')).toHaveLength(2)
    await workspace.updateProp('item', { positionMm: p(5500, 2800) })
    expect(mapDepartures(scene(), 'ruin').find(row => row.link.id === 'well')?.targetMm).toEqual(p(5500, 2800))
    await workspace.execute([{ type: 'bindPathAttachment', id: 'door-road', pathId: 'road', openingId: 'door', end: 'start', leadLengthMm: 1000, maxDisplacementMm: 1000 }])
    await workspace.execute([{ type: 'copyMap', floorId: 'blank-floor', newFloorId: 'copy', name: '村庄副本' }])
    const copyDoor = Object.values(scene().openings).find(row => row.floorId === 'copy')!
    expect(copyDoor).toMatchObject({ state: 'closed', locked: true, kind: 'door' })
    expect(copyDoor.id).not.toBe('door')
    const copyPath = Object.values(scene().pathAttachments!).find(row => row.floorId === 'copy')!
    expect(copyPath.openingId).toBe(copyDoor.id)
    expect(copyPath.proofs.opening.birthToken).not.toBe(scene().pathAttachments!['door-road'].proofs.opening.birthToken)
    expect(mapDepartures(scene(), 'copy')).toHaveLength(0)
    expect(Object.keys(scene().assets)).toEqual(['image'])
    await workspace.execute([{ type: 'deleteProp', id: 'item' }])
    expect(scene().mapLayout!.links.well).toBeUndefined()
    expect(mapDepartures(scene(), 'ruin').map(row => row.link.id)).toEqual(['cave'])
    workspace.undo()
    expect(mapDepartures(scene(), 'ruin').find(row => row.link.id === 'well')?.targetMm).toEqual(p(5500, 2800))
    workspace.redo()
    await workspace.flush()
    expect((await repo.load(scene().sceneId))?.project.document.mapLayout).toEqual(scene().mapLayout)
  })

  it('restores edited and unopened ships from one package, shares unchanged floors and uses selective updates', async () => {
    const { workspace, repo: sourceRepo } = await setup()
    const main = () => workspace.getDocument()!
    await workspace.execute([newFloor('deck', '甲板'), newFloor('hold', '货舱')])
    await workspace.execute([
      { type: 'setMapPlace', place: { id: 'merchant', name: '商船', levels: [level('deck'), level('hold')] } },
      { type: 'setMapLink', link: { id: 'hatch', name: '舱梯', from: pointOn('deck', 3000, 6000), to: pointOn('hold', 3000, 6000), direction: 'both' } },
      { type: 'createRoom', id: 'cargo-room', floorId: 'hold', boundaryMm: rect(6500, 8500, 3500, 4500),
        thicknessMm: 200, purpose: '货间', supportRef: { kind: 'floor', id: 'hold' } },
      { type: 'addProp', id: 'cargo', floorId: 'hold', layerId: 'hold-layer', definitionRef: { id: 'definition', version: 1 }, positionMm: p(4000, 4000) },
    ])
    await workspace.execute([{ type: 'publishMapBasis', id: 'merchant-basis', versionId: 'v1', name: '商船', sourcePlaceId: 'merchant' }])
    const template = main().mapLayout!.bases!['merchant-basis'].versions[0]
    const templateHold = template.levels[1].floorId, templateCargo = copiedMapAnchor('hold', 'cargo', templateHold)
    await expect(workspace.updateProp(templateCargo, { positionMm: p(8000, 5000) })).rejects.toThrow(/基准/)
    await workspace.execute([
      { type: 'assignMapBasis', id: 'first-ship', name: '逐潮号', basisId: 'merchant-basis', versionId: 'v1', arrivalLevel: 'hold', departure: mapEndpointAt(main(), 'blank-floor', p(0, 0), ['item']) },
      { type: 'assignMapBasis', id: 'second-ship', name: '白鹭号', basisId: 'merchant-basis', versionId: 'v1', arrivalLevel: 'hold', departure: mapEndpointAt(main(), 'blank-floor', p(0, 0), ['other']) },
      ...Array.from({ length: 8 }, (_, i) => ({ type: 'assignMapBasis' as const, id: `other-ship-${i}`,
        name: `商船 ${i + 3} 号`, basisId: 'merchant-basis', versionId: 'v1', arrivalLevel: 'deck' })),
    ])
    await workspace.execute([{ type: 'openMapInstance', id: 'first-ship' }])
    const firstHold = main().mapLayout!.instances!['first-ship'].levels!.hold.floorId
    const firstCargo = copiedMapAnchor(templateHold, templateCargo, firstHold)
    await workspace.updateProp(firstCargo, { positionMm: p(8000, 5000) })
    const firstRoom = Object.values(main().rooms).find(row => row.floorId === firstHold)!
    await workspace.execute([{ type: 'updateRoom', id: firstRoom.id, changes: { purpose: '医务室' } }])
    const arrivalId = copiedMapId('first-ship', 'entrance')
    await workspace.updateProp('item', { positionMm: p(5500, 7000) })
    expect(mapDepartures(main(), firstHold).find(row => row.link.id === arrivalId)?.targetMm).toEqual(p(5500, 7000))
    await workspace.execute([{ type: 'removeMapLink', id: arrivalId }])

    await workspace.flush()
    const input = toBundle(workspace.getState().project!), bytes = await exportProject(input, validation)
    const tampered = cloneJson(input.project)
    tampered.document.revision++
    tampered.document.props[templateCargo].positionMm = p(5000, 4500)
    await expect(sourceRepo.save({ project: tampered, resources: input.resources }, input.project.document.revision)).rejects.toThrow(/已发布基准/)
    const zip = inspectZip(bytes), manifest = JSON.parse(new TextDecoder().decode(await zip.read('manifest.json')))
    expect(manifest.minReaderVersion).toBe(10)
    expect([...zip.entries.keys()].filter(path => path.startsWith('assets/'))).toHaveLength(1)
    const { workspace: restored, repo } = emptyWorkspace()
    await restored.adoptArchive(await importProjectArchive(bytes, validation))
    const scene = () => restored.getDocument()!, instance = (id: string) => scene().mapLayout!.instances![id]
    expect(defaultDisplayFloorId(scene())).toBe('blank-floor')
    expect(instance('second-ship').levels).toBeUndefined()
    expect(scene().props[firstCargo].positionMm).toEqual(p(8000, 5000))
    expect(scene().rooms[firstRoom.id].purpose).toBe('医务室')
    expect(scene().mapLayout!.places['first-ship'].levels).toHaveLength(2)
    expect(mapDepartures(scene(), firstHold)).toHaveLength(1)
    expect(visibleMapFloors(scene()).map(floor => floor.id)).not.toContain(templateHold)
    expect(() => projectScene(scene(), 'player', undefined, { floorId: templateHold })).toThrow()
    expect(JSON.stringify(projectScene(scene(), 'player', undefined, { floorId: firstHold }))).not.toContain('逐潮号')
    const hash = Object.keys(input.project.assets)[0]
    expect((await repo.database.resources.get(hash))?.bytes).toBeInstanceOf(Blob)
    expect(sha256Bytes(await restored.getState().project!.resources.read(hash))).toBe(hash)
    await restored.execute([
      { type: 'openMapInstance', id: 'second-ship' },
    ])
    const secondHold = instance('second-ship').levels!.hold.floorId
    const secondCargo = copiedMapAnchor(templateHold, templateCargo, secondHold)
    expect(scene().props[secondCargo].positionMm).toEqual(p(4000, 4000))
    expect(Object.values(scene().rooms).find(row => row.floorId === secondHold)?.purpose).toBe('货间')
    await restored.updateProp(secondCargo, { positionMm: p(5000, 5000) })
    await restored.execute([
      { type: 'setMapLink', link: { id: 'new-boarding', name: '新舷梯', from: mapEndpointAt(scene(), 'blank-floor', p(0, 0), ['item']), to: pointOn(firstHold, 2500, 4000), direction: 'both' } },
      newFloor('upper', '上层'),
      { type: 'setMapPlace', place: { ...scene().mapLayout!.places.merchant, levels: [level('deck'), level('hold'), level('upper')] } },
      { type: 'setMapLink', link: { id: 'upstairs', name: '上层梯口', from: pointOn('deck', 5000, 7000), to: pointOn('upper', 5000, 7000), direction: 'both' } },
    ])
    await restored.execute([{ type: 'publishMapBasis', id: 'merchant-basis', versionId: 'v2', name: '商船', sourcePlaceId: 'merchant' }])
    const versions = scene().mapLayout!.bases!['merchant-basis'].versions
    expect(versions[1].levels.slice(0, 2)).toEqual(versions[0].levels)
    await restored.execute([{ type: 'syncMapInstances', basisId: 'merchant-basis', versionId: 'v2', ids: ['first-ship', 'second-ship'], keepLocal: false }])
    const untouched = Object.values(scene().mapLayout!.instances!).filter(row => row.versionId === 'v1')
    expect(untouched).toHaveLength(8)
    expect(untouched.every(row => row.levels === undefined)).toBe(true)
    expect(scene().mapLayout!.places['first-ship'].levels).toHaveLength(3)
    expect(scene().mapLayout!.places['second-ship'].levels).toHaveLength(3)
    const oldDeck = instance('first-ship').levels!.deck.floorId
    await restored.execute([
      { type: 'renameFloor', id: 'deck', name: '改版甲板' },
      { type: 'updateProp', id: 'cargo', changes: { positionMm: p(4500, 4500) } },
      { type: 'alignMapLevels', moving: pointOn('hold', 3000, 4000), fixed: pointOn('deck', 2500, 3500) },
    ])
    expect(scene().mapLayout!.places.merchant.levels[1].offsetMm).toEqual(p(-500, -500))
    await restored.execute([{ type: 'publishMapBasis', id: 'merchant-basis', versionId: 'v3', name: '商船', sourcePlaceId: 'merchant' }])
    const sync = { type: 'syncMapInstances' as const, basisId: 'merchant-basis', versionId: 'v3', ids: ['first-ship'] }
    const preflight = restored.checkpoint()
    await expect(restored.execute([{ ...sync, keepLocal: false }])).rejects.toThrow(/保留有冲突/)
    expect(restored.checkpoint()).toBe(preflight)
    await restored.execute([{ ...sync, keepLocal: true }])
    const newDeck = instance('first-ship').levels!.deck.floorId
    expect(scene().floors[oldDeck]).toBeUndefined()
    expect(scene().floors[newDeck].name).toBe('改版甲板')
    expect(instance('first-ship').levels!.hold.floorId).toBe(firstHold)
    expect(instance('second-ship').versionId).toBe('v2')
    expect(mapDepartures(scene(), firstHold).some(row => row.targetFloorId === newDeck)).toBe(true)
    await restored.flush()
    const stored = (await repo.load(scene().sceneId))!
    expect(stored.project.document).toEqual(scene())
    await restored.openPersisted(fromVerifiedBundle(stored))
    expect(scene().props[firstCargo].positionMm).toEqual(p(8000, 5000))
    expect(scene().rooms[firstRoom.id].purpose).toBe('医务室')
    expect(scene().props[secondCargo].positionMm).toEqual(p(5000, 5000))
    expect(mapDepartures(scene(), firstHold).some(row => row.link.id === 'new-boarding')).toBe(true)
    const row = (await repo.database.resources.get(hash))!
    await repo.database.resources.put({ sha256: hash, bytes: new Blob([new Uint8Array(input.project.assets[hash].sizeBytes)]) })
    await expect(repo.load(scene().sceneId)).rejects.toThrow(/实际字节|SHA256/)
    expect(sha256Bytes(await stored.resources.read(hash))).toBe(hash)
    await repo.database.resources.put(row)
    expect((await repo.reclaimProjectStorage()).resourceCount).toBe(0)
    expect((await repo.database.resources.get(hash))?.bytes).toBeInstanceOf(Blob)
  })
})

describe('ordinary multi-Floor and persisted door/path workspace lifecycle', () => {
  it('persists bidirectional editor entrances with undo, full cold read and no player projection metadata', async () => {
    const { workspace, repo } = await setup()
    const boundsMm = { x: 0, y: 0, width: 12000, height: 15000 }
    await workspace.execute([{ type: 'createFloor', id: 'cellar', name: '下层', boundsMm, outputBoundsMm: boundsMm, newLayerId: 'cellar-layer', layerName: '下层地面' }])
    const before = projectScene(workspace.getDocument()!, 'player', undefined, { floorId: 'cellar' })
    const links = [{ id: 'stairs', name: '秘密楼梯', targetFloorId: 'cellar', fromMm: { x: 4000, y: 5000 }, toMm: { x: 6000, y: 7000 } }]
    await workspace.execute([{ type: 'setFloorLinks', id: 'blank-floor', links }]); await workspace.flush()
    expect((await repo.load(workspace.getDocument()!.sceneId))!.project.document.floors['blank-floor'].links).toEqual(links)
    const after = projectScene(workspace.getDocument()!, 'player', undefined, { floorId: 'cellar' })
    expect({ ...after, sourceRevision: before.sourceRevision }).toEqual(before)
    expect(JSON.stringify(after)).not.toContain('秘密楼梯')
    workspace.undo(); expect(workspace.getDocument()!.floors['blank-floor'].links).toBeUndefined()
    workspace.redo(); expect(workspace.getDocument()!.floors['blank-floor'].links).toEqual(links)
    await expect(workspace.execute([{ type: 'deleteEmptyFloor', id: 'cellar' }])).rejects.toThrow(/入口/)
    for (const invalid of [ { ...links[0], targetFloorId: 'missing' }, { ...links[0], targetFloorId: 'blank-floor' }, { ...links[0], toMm: { x: 13000, y: 7000 } } ])
      await expect(workspace.execute([{ type: 'setFloorLinks', id: 'blank-floor', links: [invalid] }])).rejects.toThrow()
    await workspace.execute([{ type: 'setLayerLock', id: 'cellar-layer', locked: true }])
    await expect(workspace.execute([{ type: 'setFloorLinks', id: 'blank-floor', links: [] }])).rejects.toThrow(/锁定/)
    expect(workspace.getDocument()!.floors['blank-floor'].links).toEqual(links)
  })
  it('creates an independent layer, saves all Floors, isolates output and undoes/redoes without reusing Floor continuity', async () => {
    const { workspace, repo, project } = await setup()
    const before = cloneJson(project.document), boundsMm = { x: 0, y: 0, width: 12000, height: 15000 }
    await workspace.execute([{ type: 'createFloor', id: 'upstairs', name: '阁楼', boundsMm, outputBoundsMm: boundsMm, newLayerId: 'upstairs-layer', layerName: '阁楼地面' }])
    const created = workspace.getState().project!, birth = created.historyIdentity.structureTokens!.upstairs.token
    expect(created.document.floors['blank-floor'].outputBoundsMm).toEqual(before.exportBoundsMm)
    expect(created.document.props).toEqual(before.props)
    expect(projectScene(created.document, 'gm', created.appearance, { floorId: 'upstairs' }).props).toEqual([])
    expect(() => projectScene(created.document, 'gm')).toThrow(/明确/)
    await workspace.execute([{ type: 'setFloorEnvironment', id: 'upstairs', environment: { ambientColor: '#AABBCC', ambientOpacity: .2, exposure: .9, lightDirectionDeg: 90, contactShadowMm: 120, contactShadowOpacity: .2 } }])
    expect(projectScene(workspace.getDocument()!, 'player', undefined, { floorId: 'upstairs' }).visual!.environment.ambientColor).toBe('#AABBCC')
    await workspace.flush()
    const cold = (await repo.load(created.document.sceneId))!
    expect(cold.project.document).toEqual(workspace.getDocument())
    workspace.undo(); workspace.undo()
    expect(workspace.getDocument()!.floors.upstairs).toBeUndefined()
    workspace.redo()
    const reborn = workspace.getState().project!.historyIdentity.structureTokens!.upstairs
    expect(reborn.token).toBe(birth)
    expect(reborn.topologyToken).not.toBe(created.historyIdentity.structureTokens!.upstairs.topologyToken)
    await workspace.flush()
    await expect(workspace.execute([{ type: 'createFloor', id: 'upstairs', name: '复用', boundsMm, outputBoundsMm: boundsMm, newLayerId: 'new-layer', layerName: '层' }])).rejects.toThrow(/身份|ID|占用/)
  })

  it('binds a closed locked real door, follows opening movement atomically, preserves tail and survives undo/redo/cold reads', async () => {
    const { workspace, repo, project } = await setup(true)
    const before = cloneJson(project.document.paths.road.centerlineMm)
    await workspace.execute([{ type: 'bindPathAttachment', id: 'door-road-link', pathId: 'road', openingId: 'door', end: 'start', leadLengthMm: 1000, maxDisplacementMm: 1000 }])
    const bound = workspace.getState().project!, row = bound.document.pathAttachments!['door-road-link']
    expect(bound.document.paths.road.centerlineMm.slice(2)).toEqual(before.slice(1))
    expect(bound.document.openings.door).toMatchObject({ state: 'closed', locked: true })
    await workspace.execute([{ type: 'updateOpening', id: 'door', changes: { offsetMm: 1600 } }])
    const moved = workspace.getState().project!
    expect(moved.document.paths.road.centerlineMm.slice(2)).toEqual(bound.document.paths.road.centerlineMm.slice(2))
    expect(moved.document.paths.road.centerlineMm[0].x).toBe(bound.document.paths.road.centerlineMm[0].x + 200)
    expect(moved.document.pathAttachments!['door-road-link'].proofs).toEqual(row.proofs)
    await workspace.flush()
    expect((await repo.load(project.document.sceneId))!.project.document).toEqual(moved.document)
    workspace.undo(); expect(workspace.getDocument()!.paths.road).toEqual(bound.document.paths.road)
    workspace.redo(); expect(workspace.getDocument()!.paths.road).toEqual(moved.document.paths.road)
    const snapshot = workspace.getState().project!, checkpoint = workspace.checkpoint()
    await expect(workspace.execute([{ type: 'reverseWall', id: snapshot.document.openings.door.wallId }])).rejects.toThrow(/拓扑|接续|门口/)
    expect(workspace.checkpoint()).toBe(checkpoint)
    const fake = cloneJson({ document: snapshot.document, historyIdentity: snapshot.historyIdentity, appearance: snapshot.appearance })
    fake.document.pathAttachments!['door-road-link'].proofs.opening.birthToken = 'forged-birth'
    expect(() => validateCompositionContent(fake)).toThrow(/出生|token|lineage/)
    await workspace.execute([{ type: 'detachPathAttachment', id: 'door-road-link' }])
    expect(workspace.getDocument()!.pathAttachments!['door-road-link']).toBeUndefined()
    workspace.undo()
    expect(workspace.getDocument()!.pathAttachments!['door-road-link']).toBeDefined()
    await workspace.flush()
    await expect(fromBundle(toBundle(workspace.getState().project!), validation)).resolves.toBeDefined()
  })
})
