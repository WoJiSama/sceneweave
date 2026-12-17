import { removeRoomReference, WorldStore } from '@sceneweave/core'
import type { FloorV2, Id, LightV2, PropV2, WorldDocumentV2 } from '@sceneweave/core'
import { aiPlanSchema, type AiOperationV2, type AiPlanV2 } from './protocol.js'

function emptyStats() {
  return { roomsAdded: 0, roomsDeleted: 0, wallsAdded: 0, openingsAdded: 0, terrainAdded: 0, pathsAdded: 0,
    propsAdded: 0, propsMoved: 0, propsDeleted: 0, lightsAdded: 0, masksAdded: 0, notesAdded: 0 }
}
export interface AiExecutionReport {
  ok: boolean
  mode: AiPlanV2['mode']
  summary: string
  appliedCount: number
  stats: ReturnType<typeof emptyStats>
  errors: string[]
}

function clearFloor(doc: WorldDocumentV2, floorId: Id): WorldDocumentV2 {
  const keep = (entity: { floorId: Id }) => entity.floorId !== floorId
  const removed = new Map(doc.rooms.filter(room => !keep(room)).map(room => [room.id, room]))
  function detach<T extends PropV2 | LightV2>(entity: T) {
    const room = entity.roomId && removed.get(entity.roomId)
    return room ? removeRoomReference(entity, room) : entity
  }
  return { ...doc, buildings: doc.buildings.filter(keep), rooms: doc.rooms.filter(keep), walls: doc.walls.filter(keep),
    terrainAreas: doc.terrainAreas.filter(keep), paths: doc.paths.filter(keep), props: doc.props.filter(keep).map(detach),
    lights: doc.lights.filter(keep).map(detach), privacyMasks: doc.privacyMasks.filter(keep), notes: doc.notes.filter(keep) }
}

function applyOperation(draft: WorldStore, floor: FloorV2, op: AiOperationV2, turnWalls: Map<string, Id>, index: number) {
  const doc = draft.getSnapshot()
  const floorId = floor.id
  const onFloor = (entity: { floorId: Id }) => entity.floorId === floorId
  switch (op.type) {
    case 'setName': return draft.setName(op.name)
    case 'setPackId': return draft.setPackId(op.packId)
    case 'switchPack': return draft.switchPack(op.packId, {
      syncProps: op.syncProps, syncBuildings: op.syncBuildings, syncSurfaces: op.syncSurfaces,
    })
    case 'setEnvironment': return draft.setEnvironment(op.patch)
    case 'addRoom': {
      const room = draft.addRoom({ ...op, floorId })
      if (room) {
        // Resolve against the actual shared-wall topology, including existing shared segments.
        const walls = draft.getSnapshot().walls.filter(wall => wall.roomIds.includes(room.roomId))
        walls.forEach((wall, i) => turnWalls.set(`@wall:${index}:${i + 1}`, wall.id))
      }
      return room
    }
    case 'updateRoom': return doc.rooms.some(room => room.id === op.roomId && onFloor(room))
      && draft.updateRoom(op.roomId, op.packId === undefined ? {} : { packId: op.packId })
    case 'deleteRoom': return doc.rooms.some(room => room.id === op.roomId && onFloor(room)) && draft.deleteRoom(op.roomId)
    case 'addWall': {
      const wall = draft.addWall({ ...op, floorId })
      if (wall) turnWalls.set(`@wall:${index}`, wall)
      return wall
    }
    case 'addOpening': {
      const turnWallId = turnWalls.get(op.wallId)
      const wall = doc.walls.find(wall => onFloor(wall) && wall.id === op.wallId)
        ?? doc.walls.find(wall => onFloor(wall) && wall.id === turnWallId)
      if (!wall) return false
      // WorldStore.addOpening uses clampOpeningOnWall to fit the width and center to a free span.
      return draft.addOpening(wall.id, op)
    }
    case 'updateWall': return doc.walls.some(wall => wall.id === op.wallId && onFloor(wall))
      && draft.updateWall(op.wallId, op.packId === undefined ? {} : { packId: op.packId })
    case 'addTerrainArea': return draft.addTerrainArea({ ...op, floorId, elevationMm: op.elevationMm ?? floor.elevationMm,
      priority: op.priority ?? 1, visibility: op.visibility ?? 'public' })
    case 'addPath': return draft.addPath({ ...op, floorId, elevationMm: op.elevationMm ?? floor.elevationMm, visibility: op.visibility ?? 'public' })
    case 'updateTerrainArea': return doc.terrainAreas.some(area => area.id === op.terrainAreaId && onFloor(area))
      && draft.updateTerrainArea(op.terrainAreaId, op.packId === undefined ? {} : { packId: op.packId })
    case 'updatePath': return doc.paths.some(path => path.id === op.pathId && onFloor(path))
      && draft.updatePath(op.pathId, op.packId === undefined ? {} : { packId: op.packId })
    case 'addProp': return draft.addProp({ ...op, floorId, elevationMm: op.elevationMm ?? floor.elevationMm, rotationDeg: op.rotationDeg ?? 0,
      sizeMm: op.sizeMm ?? { width: 1000, depth: 1000, height: 1000 }, layer: op.layer ?? 'object', visibility: op.visibility ?? 'public' })
    case 'updateProp': return doc.props.some(prop => prop.id === op.propId && onFloor(prop))
      && draft.updateProp(op.propId, op.packId === undefined ? {} : { packId: op.packId })
    case 'moveProp': {
      const prop = doc.props.find(prop => prop.id === op.propId && onFloor(prop))
      if (!prop) return false
      const delta = { x: op.positionMm.x - prop.positionMm.x, y: op.positionMm.y - prop.positionMm.y }
      const moved = delta.x !== 0 || delta.y !== 0
      if (moved && !draft.batchMoveEntities(floorId, [{ kind: 'prop', id: prop.id }], delta)) return false
      if (op.rotationDeg !== undefined && prop.rotationDeg !== op.rotationDeg) return draft.updateProp(prop.id, { rotationDeg: op.rotationDeg })
      return moved
    }
    case 'deleteProp': return doc.props.some(prop => prop.id === op.propId && onFloor(prop)) && draft.deleteProp(op.propId)
    case 'addLight': return draft.addLight({ ...op, floorId, elevationMm: op.elevationMm ?? floor.elevationMm, visibility: op.visibility ?? 'public' })
    case 'addPrivacyMask': return draft.addPrivacyMask({ ...op, floorId })
    case 'addNote': return draft.addNote({ ...op, floorId, kind: op.kind ?? 'note', visibility: op.visibility ?? 'gm' })
    case 'clearFloor': return draft.replaceDocument(clearFloor(doc, floorId))
  }
}

function countChanges(stats: AiExecutionReport['stats'], before: WorldDocumentV2, after: WorldDocumentV2) {
  function additions(previous: { id: Id }[], current: { id: Id }[]) {
    const ids = new Set(previous.map(entity => entity.id))
    return current.filter(entity => !ids.has(entity.id)).length
  }
  stats.roomsAdded += additions(before.rooms, after.rooms)
  stats.roomsDeleted += additions(after.rooms, before.rooms)
  stats.wallsAdded += additions(before.walls, after.walls)
  stats.openingsAdded += additions(before.walls.flatMap(w => w.openings), after.walls.flatMap(w => w.openings))
  stats.terrainAdded += additions(before.terrainAreas, after.terrainAreas)
  stats.pathsAdded += additions(before.paths, after.paths)
  stats.propsAdded += additions(before.props, after.props)
  stats.propsDeleted += additions(after.props, before.props)
  const previous = new Map(before.props.map(prop => [prop.id, prop]))
  stats.propsMoved += after.props.filter(prop => {
    const old = previous.get(prop.id)
    return old && (old.positionMm.x !== prop.positionMm.x || old.positionMm.y !== prop.positionMm.y || old.rotationDeg !== prop.rotationDeg)
  }).length
  stats.lightsAdded += additions(before.lights, after.lights)
  stats.masksAdded += additions(before.privacyMasks, after.privacyMasks)
  stats.notesAdded += additions(before.notes, after.notes)
}

export function applyAiPlanToStore(store: WorldStore, plan: AiPlanV2, floorId?: Id): AiExecutionReport {
  const report = { mode: plan.mode, summary: plan.summary }
  const stats = emptyStats()
  try {
    const checked = aiPlanSchema.parse(plan)
    const before = store.getSnapshot()
    const draft = new WorldStore(before)
    const appliedCount = checked.mode === 'replace' ? 1 : checked.operations.length
    if (checked.mode === 'replace') {
      if (!draft.replaceDocument(checked.world)) throw new Error('替换蓝图未产生更改。')
      countChanges(stats, before, draft.getSnapshot())
    } else {
      const floor = floorId === undefined ? before.floors[0] : before.floors.find(f => f.id === floorId)
      if (!floor) throw new Error(`找不到楼层 ${floorId}`)
      const turnWalls = new Map<string, Id>()
      for (const [i, op] of checked.operations.entries()) {
        const previous = draft.getSnapshot()
        if (!applyOperation(draft, floor, op, turnWalls, i + 1)) throw new Error(`第 ${i + 1} 项 ${op.type} 失败，请检查目标、尺寸或重复更改。`)
        countChanges(stats, previous, draft.getSnapshot())
      }
    }
    // WorldStore notifies subscribers after pushing history. A listener exception cannot undo that commit.
    let committed: boolean
    try { committed = store.replaceDocument(draft.getSnapshot()) } catch (error) {
      if (store.getSnapshot() === before) throw error
      return { ...report, ok: true, appliedCount, stats, errors: [`更改已保存，但订阅回调失败：${String(error)}`] }
    }
    if (!committed && appliedCount > 0) throw new Error('整批操作未产生更改。')
    return { ...report, ok: true, appliedCount, stats, errors: [] }
  } catch (error) {
    return { ...report, ok: false, appliedCount: 0, stats: emptyStats(), errors: [error instanceof Error ? error.message : String(error)] }
  }
}
