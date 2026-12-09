import { pointInPolygonMm } from './audience.js'
import { isSafeExtensionId, resolveExtensionRegistry, type ExtensionOptions, type ExtensionRegistry } from './extensions.js'
import { cloneSafeJson, freezeSnapshot, sameJsonValue } from './safe-json.js'
import {
  addRoomWithSharedWalls, clampOpeningOnWall, createWorldIdAllocator, DEFAULT_WALL_HEIGHT_MM, DEFAULT_WALL_STYLE,
  DEFAULT_WALL_THICKNESS_MM, removeRoomFromTopology, removeRoomReference, worldEntityIds,
} from './topology.js'
import type { AddRoomInput } from './topology.js'
import { assertSafeJsonKeys, environmentSchema, parseWorldBlueprint, propSchema, roofSchema, terrainHeightfieldSchema } from './validate.js'
import type {
  BoundsMm, EmbeddedAssetV2, EnvironmentV2, FloorUnderlayV2, Id, LightV2, NoteV2, OpeningV2, PathV2, PointMm, PropV2,
  RoomV2, RoofSpecV2, TerrainAreaV2, TerrainHeightfieldV2, UserLayerV2, WallStyleKind, WallV2, WorldDocumentV2,
} from './world.js'

export type { AddRoomInput } from './topology.js'
export type BatchEntityRef = { kind: 'prop' | 'light' | 'note'; id: Id }

const layerCollections = {
  room: 'rooms', wall: 'walls', terrainArea: 'terrainAreas', path: 'paths', prop: 'props', light: 'lights', note: 'notes',
} as const
export type LayerEntityRef = { kind: keyof typeof layerCollections; id: Id }

export function isLayerLocked(doc: Pick<WorldDocumentV2, 'layers'>, layerId?: Id): boolean {
  return layerId !== undefined && !!doc.layers?.some(layer => layer.id === layerId && layer.locked)
}

export function isLayerHidden(layers: readonly UserLayerV2[] | undefined, layerId?: Id): boolean {
  return layerId !== undefined && !!layers?.some(layer => layer.id === layerId && !layer.visible)
}

const longitudinalProps = new Set<PropV2['category']>([
  'trestle-table', 'watch-table', 'counter-kitchen', 'tool-rack', 'wooden-bench', 'stone-bench', 'bridge-rail', 'fallen-log',
])

export function buildDefaultPropSightlinesMm(prop: Pick<PropV2, 'sizeMm' | 'category'>): [PointMm, PointMm][] {
  const { width, depth } = prop.sizeMm
  const x = Math.floor(width / 2), y = Math.floor(depth / 2)
  // A 1 × 1 mm footprint contains only one integer point.
  if (!x && !y) return []
  if (!x || !y || longitudinalProps.has(prop.category) || Math.max(width, depth) >= 1.5 * Math.min(width, depth)) {
    return width >= depth ? [[{ x: -x, y: 0 }, { x, y: 0 }]] : [[{ x: 0, y: -y }, { x: 0, y }]]
  }
  return [[{ x: -x, y: -y }, { x, y }], [{ x: -x, y }, { x, y: -y }]]
}

export function propRotationAxes(rotationDeg: number) {
  const radians = (rotationDeg % 360) * Math.PI / 180
  const cos = Math.cos(radians), sin = Math.sin(radians)
  return rotationDeg % 90 === 0 ? { cos: Math.round(cos), sin: Math.round(sin) } : { cos, sin }
}

export function transformPropSightlinesToWorldMm(prop: PropV2): [PointMm, PointMm][] {
  if (!prop.sightlineSegmentsMm?.length) return []
  const { cos, sin } = propRotationAxes(prop.rotationDeg)
  const scale = prop.scale ?? 1
  const transform = ({ x, y }: PointMm): PointMm => ({
    x: Math.round(prop.positionMm.x + (x * cos - y * sin) * scale) + 0,
    y: Math.round(prop.positionMm.y + (x * sin + y * cos) * scale) + 0,
  })
  const segments: [PointMm, PointMm][] = []
  for (const [a, b] of prop.sightlineSegmentsMm) {
    const start = transform(a), end = transform(b)
    if (start.x !== end.x || start.y !== end.y) segments.push([start, end])
  }
  return segments
}

export class UndoStack<T> {
  private readonly past: T[] = []
  private readonly future: T[] = []

  constructor(private current: T) {}

  getSnapshot(): T {
    return this.current
  }

  push(next: T): boolean {
    if (Object.is(next, this.current)) return false
    this.past.push(this.current)
    this.current = next
    this.future.length = 0
    return true
  }

  canUndo(): boolean {
    return this.past.length > 0
  }

  canRedo(): boolean {
    return this.future.length > 0
  }

  undo(): boolean {
    if (!this.canUndo()) return false
    this.future.push(this.current)
    this.current = this.past.pop()!
    return true
  }

  redo(): boolean {
    if (!this.canRedo()) return false
    this.past.push(this.current)
    this.current = this.future.pop()!
    return true
  }
}

function sameValue(a: object, b: object): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function worldIdsWithLayers(doc: WorldDocumentV2): Set<Id> {
  const ids = worldEntityIds(doc)
  for (const layer of doc.layers ?? []) ids.add(layer.id)
  return ids
}

function canAssignLayer(doc: WorldDocumentV2, layerId?: Id): boolean {
  return layerId === undefined || (!!doc.layers?.some(layer => layer.id === layerId) && !isLayerLocked(doc, layerId))
}

function withEntityLayer<T extends { layerId?: Id }>(entity: T, layerId: Id | null): T {
  const next = { ...entity }
  if (layerId === null) delete next.layerId
  else next.layerId = layerId
  return next
}

/** Check the complete atomic edit, including indirect changes to shared walls and room occupants. */
function preservesLockedEntities(before: WorldDocumentV2, after: WorldDocumentV2): boolean {
  if (!before.layers?.some(layer => layer.locked)) return true
  const lockedIds = new Set(before.layers.filter(layer => layer.locked).map(layer => layer.id))
  const locked = (entity: { layerId?: Id }) => entity.layerId !== undefined && lockedIds.has(entity.layerId)
  for (const key of Object.values(layerCollections)) {
    if (before[key] === after[key]) continue
    const previous = before[key].filter(locked)
    const next = after[key].filter(locked)
    if (previous.length !== next.length || previous.some((entity, i) => entity !== next[i] && !sameValue(entity, next[i]))) return false
  }
  return true
}

function pickPatch<T extends object>(patch: T, keys: readonly (keyof T)[]): Partial<T> {
  const picked: Partial<T> = {}
  for (const key of keys) if (Object.hasOwn(patch, key)) picked[key] = patch[key]
  return picked
}

type PropPatch = Partial<Omit<PropV2, 'id' | 'floorId'>>
type RoomPatch = Partial<Pick<RoomV2, 'name' | 'purpose' | 'floorMaterial' | 'visibility' | 'elevationMm'>>
type WallPatch = Partial<Pick<WallV2, 'thicknessMm' | 'heightMm' | 'style' | 'blocksSight' | 'blocksMovement'>>
type OpeningPatch = Partial<Pick<OpeningV2, 'widthMm' | 'sillMm' | 'heightMm' | 'state' | 'locked' | 'secret' | 'revealed' | 'centerOffsetMm'>>
type OpeningInput = Pick<OpeningV2, 'kind' | 'centerOffsetMm'>
  & Partial<Pick<OpeningV2, 'widthMm' | 'sillMm' | 'heightMm' | 'secret' | 'state' | 'locked'>>
type NewEntity<T> = Omit<T, 'id'> & { id?: Id }
type WorldListener = (doc: WorldDocumentV2) => void

type EditableCollection = 'terrainAreas' | 'paths' | 'lights' | 'notes'
type EditableEntity<K extends EditableCollection> = WorldDocumentV2[K][number]
type DeletableCollection = EditableCollection | 'walls' | 'props' | 'privacyMasks'
type EditResult<T> = { doc: WorldDocumentV2; result: T }

function roomExistsOnFloor(doc: WorldDocumentV2, roomId: unknown, floorId: Id): boolean {
  return roomId === undefined || doc.rooms.some(room => room.id === roomId && room.floorId === floorId)
}

type MovableEntity = PropV2 | LightV2 | NoteV2

function batchIds(items: readonly BatchEntityRef[]) {
  const ids = { prop: new Set<Id>(), light: new Set<Id>(), note: new Set<Id>() }
  for (const { kind, id } of items) ids[kind].add(id)
  return ids
}

function translateEntity<T extends MovableEntity>(entity: T, offset: PointMm, rooms: RoomV2[]): T {
  const positionMm = { x: entity.positionMm.x + offset.x, y: entity.positionMm.y + offset.y }
  if ('text' in entity) return { ...entity, positionMm }
  const room = rooms.findLast(candidate => pointInPolygonMm(positionMm, candidate.polygonMm))
  const previousRoom = rooms.find(candidate => candidate.id === entity.roomId)
    ?? rooms.findLast(candidate => pointInPolygonMm(entity.positionMm, candidate.polygonMm))
  const moved = { ...entity, positionMm, roomId: room?.id }
  if (!room) delete moved.roomId
  if (previousRoom?.visibility === 'gm' && room?.visibility !== 'gm') moved.visibility = 'gm'
  return moved
}

export class WorldStore {
  private readonly history: UndoStack<WorldDocumentV2>
  private readonly listeners = new Set<WorldListener>()
  private readonly reservedIds: Set<Id>
  private readonly extensionRegistry: ExtensionRegistry

  constructor(doc: WorldDocumentV2, options?: ExtensionOptions) {
    this.extensionRegistry = resolveExtensionRegistry(options)
    const initial = freezeSnapshot(parseWorldBlueprint(doc, this.extensionRegistry))
    this.history = new UndoStack(initial)
    this.reservedIds = worldIdsWithLayers(initial)
  }

  getSnapshot = (): WorldDocumentV2 => this.history.getSnapshot()

  subscribe = (listener: WorldListener): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private notify(): true {
    for (const listener of [...this.listeners]) listener(this.getSnapshot())
    return true
  }

  private commit(next: WorldDocumentV2): boolean {
    if (!this.history.push(freezeSnapshot(next))) return false
    for (const id of worldIdsWithLayers(next)) this.reservedIds.add(id)
    return this.notify()
  }

  private edit<T>(input: unknown, apply: (doc: WorldDocumentV2) => EditResult<T> | null, protectLayers = true): T | null {
    const before = this.getSnapshot()
    let next: EditResult<T> | null
    let validated: WorldDocumentV2
    try {
      assertSafeJsonKeys(input)
      next = apply(before)
      if (!next || next.doc === before || (protectLayers && !preservesLockedEntities(before, next.doc))) return null
      if (before.extensions !== undefined && next.doc.extensions === before.extensions) {
        // An unrelated edit keeps the previously accepted payloads, including data from a hot-disabled plugin.
        validated = parseWorldBlueprint({ ...next.doc, extensions: undefined }, this.extensionRegistry)
        validated.extensions = before.extensions
      } else {
        validated = parseWorldBlueprint(next.doc, this.extensionRegistry)
      }
    } catch {
      return null
    }
    return !sameValue(before, validated) && this.commit(validated) ? next.result : null
  }

  private change(input: unknown, apply: (doc: WorldDocumentV2) => WorldDocumentV2 | null, protectLayers = true): boolean {
    return this.edit(input, doc => {
      const next = apply(doc)
      return next && { doc: next, result: true }
    }, protectLayers) === true
  }

  private entityId(doc: WorldDocumentV2, kind: string, requested?: Id): Id | null {
    if (requested === undefined) return createWorldIdAllocator(doc, this.reservedIds)(kind)
    return this.reservedIds.has(requested) || worldEntityIds(doc).has(requested) ? null : requested
  }

  private addOnFloor<K extends EditableCollection>(key: K, kind: string, input: NewEntity<EditableEntity<K>>): Id | null {
    return this.edit(input, doc => {
      if (!doc.floors.some(floor => floor.id === input.floorId) || !canAssignLayer(doc, input.layerId)) return null
      if ('roomId' in input && !roomExistsOnFloor(doc, input.roomId, input.floorId)) return null
      const id = this.entityId(doc, kind, input.id)
      return id ? { doc: { ...doc, [key]: [...doc[key], { ...input, id }] }, result: id } : null
    })
  }

  private updateOnFloor<K extends EditableCollection>(key: K, id: Id, patch: Partial<Omit<EditableEntity<K>, 'id' | 'floorId'>>): boolean {
    return this.change(patch, doc => {
      const entities: EditableEntity<K>[] = doc[key]
      const index = entities.findIndex(entity => entity.id === id)
      if (index < 0) return null
      const before = entities[index]
      if (!canAssignLayer(doc, patch.layerId)) return null
      if ('roomId' in patch && !roomExistsOnFloor(doc, patch.roomId, before.floorId)) return null
      const next = { ...before, ...patch, id: before.id, floorId: before.floorId }
      return { ...doc, [key]: entities.with(index, next) }
    })
  }

  private deleteEntity(key: DeletableCollection, id: Id): boolean {
    return this.change(id, doc => {
      const remaining = doc[key].filter(entity => entity.id !== id)
      return remaining.length < doc[key].length ? { ...doc, [key]: remaining } : null
    })
  }

  setName(name: string): boolean {
    return this.change(name, doc => ({ ...doc, name }))
  }

  setPackId(packId: string): boolean {
    return this.change(packId, doc => ({ ...doc, packId }))
  }

  replaceDocument(doc: WorldDocumentV2): boolean {
    const before = this.getSnapshot()
    if (doc === before) return false
    let next: WorldDocumentV2
    try {
      next = parseWorldBlueprint(doc, this.extensionRegistry)
    } catch {
      return false
    }
    return this.getSnapshot() === before && !sameValue(before, next) && this.commit(next)
  }

  /** Replace one namespace, or remove it with undefined. Geometry stays shared with the previous snapshot. */
  setExtensionData(extensionId: string, data: unknown): boolean {
    if (!isSafeExtensionId(extensionId)) return false
    const before = this.getSnapshot()
    const extensions = { ...before.extensions }
    const present = Object.hasOwn(extensions, extensionId)
    if (data === undefined) {
      if (!present) return false
      delete extensions[extensionId]
    } else {
      let value: unknown
      try {
        value = this.extensionRegistry.validateDocumentExtensions({ [extensionId]: data })[extensionId]
      } catch {
        return false
      }
      if (this.getSnapshot() !== before || (present && sameJsonValue(extensions[extensionId], value))) return false
      extensions[extensionId] = value
    }
    const next: WorldDocumentV2 = { ...before, extensions }
    if (!Object.keys(extensions).length) delete next.extensions
    return this.commit(next)
  }

  /** The updater edits an isolated copy of the stored wire payload. */
  patchExtensionData<T = Record<string, unknown>>(extensionId: string, updater: (current: T | undefined) => T | undefined): boolean {
    if (!isSafeExtensionId(extensionId)) return false
    const before = this.getSnapshot()
    const current = before.extensions && Object.hasOwn(before.extensions, extensionId) ? before.extensions[extensionId] : undefined
    let next: T | undefined
    try {
      next = updater(current === undefined ? undefined : cloneSafeJson(current) as T)
    } catch {
      return false
    }
    return this.getSnapshot() === before && this.setExtensionData(extensionId, next)
  }

  setEnvironment(patch: Partial<EnvironmentV2>): boolean {
    const doc = this.getSnapshot()
    assertSafeJsonKeys(patch)
    const environment = environmentSchema.parse({ ...doc.environment, ...patch })
    if (environment.stageMode === undefined) delete environment.stageMode
    return !sameValue(environment, doc.environment) && this.commit({ ...doc, environment })
  }

  addLayer(name: string): Id | null {
    return this.edit(name, doc => {
      const layers = doc.layers ?? []
      const id = createWorldIdAllocator(doc, this.reservedIds)('layer')
      const lastOrder = layers.reduce((highest, layer) => Math.max(highest, layer.order), -1)
      const order = Math.min(lastOrder + 1, Number.MAX_SAFE_INTEGER)
      return { doc: { ...doc, layers: [...layers, { id, name, order, visible: true, locked: false }] }, result: id }
    })
  }

  updateLayer(layerId: Id, patch: Partial<Pick<UserLayerV2, 'name' | 'visible' | 'locked' | 'order'>>): boolean {
    return this.change(patch, doc => {
      const layers = doc.layers ?? []
      const index = layers.findIndex(layer => layer.id === layerId)
      if (index < 0) return null
      const fields = pickPatch(patch, ['name', 'visible', 'locked', 'order'])
      return { ...doc, layers: layers.with(index, { ...layers[index], ...fields }) }
    })
  }

  deleteLayer(layerId: Id): boolean {
    return this.change(layerId, doc => {
      if (!doc.layers?.some(layer => layer.id === layerId)) return null
      const clear = <T extends { layerId?: Id }>(entity: T) => entity.layerId === layerId ? withEntityLayer(entity, null) : entity
      return { ...doc, layers: doc.layers.filter(layer => layer.id !== layerId), rooms: doc.rooms.map(clear), walls: doc.walls.map(clear),
        terrainAreas: doc.terrainAreas.map(clear), paths: doc.paths.map(clear), props: doc.props.map(clear),
        lights: doc.lights.map(clear), notes: doc.notes.map(clear) }
    }, false)
  }

  setEntityLayer(ref: LayerEntityRef, layerId: Id | null): boolean {
    return this.change({ ref, layerId }, doc => {
      if (layerId !== null && !canAssignLayer(doc, layerId)) return null
      const key = layerCollections[ref.kind]
      const entity = doc[key].find(item => item.id === ref.id)
      if (!entity || isLayerLocked(doc, entity.layerId) || entity.layerId === (layerId ?? undefined)) return null
      return { ...doc, [key]: doc[key].map(item => item === entity ? withEntityLayer(item, layerId) : item) }
    })
  }

  addFloor(input: { name: string; elevationMm?: number; boundsMm?: BoundsMm }): Id | null {
    return this.edit(input, doc => {
      const last = doc.floors.reduce((top, floor) => floor.index > top.index ? floor : top)
      const id = createWorldIdAllocator(doc, this.reservedIds)('floor')
      const floor = {
        id, name: input.name, index: last.index + 1, elevationMm: input.elevationMm ?? last.elevationMm + 3000,
        boundsMm: input.boundsMm ?? last.boundsMm,
      }
      return { doc: { ...doc, floors: [...doc.floors, floor] }, result: id }
    })
  }

  renameFloor(floorId: Id, name: string): boolean {
    return this.change(name, doc => {
      const index = doc.floors.findIndex(floor => floor.id === floorId)
      return index < 0 ? null : { ...doc, floors: doc.floors.with(index, { ...doc.floors[index], name }) }
    })
  }

  setFloorHeightfield(floorId: Id, heightfield: TerrainHeightfieldV2 | undefined): boolean {
    const doc = this.getSnapshot()
    const index = doc.floors.findIndex(floor => floor.id === floorId)
    if (index < 0 || doc.floors[index].heightfield === heightfield) return false
    const floor = { ...doc.floors[index] }
    if (heightfield === undefined) delete floor.heightfield
    else {
      try {
        assertSafeJsonKeys(heightfield)
        const next = terrainHeightfieldSchema.parse(heightfield)
        if (floor.heightfield && sameValue(floor.heightfield, next)) return false
        floor.heightfield = next
      } catch {
        return false
      }
    }
    return this.commit({ ...doc, floors: doc.floors.with(index, floor) })
  }

  setFloorUnderlay(floorId: Id, underlay: FloorUnderlayV2 | null): boolean {
    return this.change(underlay, doc => {
      const index = doc.floors.findIndex(floor => floor.id === floorId)
      if (index < 0 || (underlay !== null && !Object.hasOwn(doc.assets, underlay.assetId))) return null
      const floor = { ...doc.floors[index] }
      if (underlay === null) delete floor.underlay
      else floor.underlay = underlay
      return { ...doc, floors: doc.floors.with(index, floor) }
    })
  }

  deleteFloor(floorId: Id): boolean {
    return this.change(floorId, doc => {
      const floors = doc.floors.filter(floor => floor.id !== floorId)
      if (!floors.length || floors.length === doc.floors.length) return null
      const keep = (entity: { floorId: Id }) => entity.floorId !== floorId
      const removedRooms = new Map(doc.rooms.filter(room => !keep(room)).map(room => [room.id, room]))
      const detachRoom = <T extends PropV2 | LightV2>(entity: T): T => {
        const room = entity.roomId === undefined ? undefined : removedRooms.get(entity.roomId)
        return room ? removeRoomReference(entity, room) : entity
      }
      return {
        ...doc, floors, buildings: doc.buildings.filter(keep), rooms: doc.rooms.filter(keep), walls: doc.walls.filter(keep),
        terrainAreas: doc.terrainAreas.filter(keep), paths: doc.paths.filter(keep), props: doc.props.filter(keep).map(detachRoom),
        lights: doc.lights.filter(keep).map(detachRoom), privacyMasks: doc.privacyMasks.filter(keep), notes: doc.notes.filter(keep),
      }
    })
  }

  addRoom(input: AddRoomInput): { roomId: Id; buildingId: Id } | null {
    return this.edit(input, doc => {
      const next = addRoomWithSharedWalls(doc, input, this.reservedIds)
      return { doc: next.doc, result: { roomId: next.roomId, buildingId: next.buildingId } }
    })
  }

  updateRoom(roomId: Id, patch: RoomPatch): boolean {
    return this.change(patch, doc => {
      const index = doc.rooms.findIndex(room => room.id === roomId)
      if (index < 0) return null
      const fields = pickPatch(patch, ['name', 'purpose', 'floorMaterial', 'visibility', 'elevationMm'])
      return { ...doc, rooms: doc.rooms.with(index, { ...doc.rooms[index], ...fields }) }
    })
  }

  deleteRoom(roomId: Id): boolean {
    return this.change(roomId, doc => removeRoomFromTopology(doc, roomId))
  }

  addWall(input: { floorId: Id; startMm: PointMm; endMm: PointMm; thicknessMm?: number; heightMm?: number; style?: WallStyleKind }): Id | null {
    return this.edit(input, doc => {
      const floor = doc.floors.find(candidate => candidate.id === input.floorId)
      if (!floor) return null
      const id = createWorldIdAllocator(doc, this.reservedIds)('wall')
      const wall: WallV2 = {
        id, floorId: floor.id, startMm: input.startMm, endMm: input.endMm, elevationMm: floor.elevationMm,
        thicknessMm: input.thicknessMm ?? DEFAULT_WALL_THICKNESS_MM, heightMm: input.heightMm ?? DEFAULT_WALL_HEIGHT_MM,
        style: input.style ?? DEFAULT_WALL_STYLE, roomIds: [], openings: [], blocksSight: true, blocksMovement: true,
      }
      return { doc: { ...doc, walls: [...doc.walls, wall] }, result: id }
    })
  }

  updateWall(wallId: Id, patch: WallPatch): boolean {
    return this.change(patch, doc => {
      const index = doc.walls.findIndex(wall => wall.id === wallId)
      if (index < 0) return null
      const fields = pickPatch(patch, ['thicknessMm', 'heightMm', 'style', 'blocksSight', 'blocksMovement'])
      return { ...doc, walls: doc.walls.with(index, { ...doc.walls[index], ...fields }) }
    })
  }

  deleteWall(wallId: Id): boolean {
    return this.deleteEntity('walls', wallId)
  }

  addOpening(wallId: Id, input: OpeningInput): Id | null {
    return this.edit(input, doc => {
      const index = doc.walls.findIndex(wall => wall.id === wallId)
      if (index < 0) return null
      const wall = doc.walls[index]
      const door = input.kind === 'door'
      const placement = clampOpeningOnWall(wall, input.centerOffsetMm, input.widthMm ?? (door ? 900 : 1000))
      if (!placement) return null
      const id = createWorldIdAllocator(doc, this.reservedIds)('opening')
      const opening: OpeningV2 = {
        ...placement, id, wallId, kind: input.kind, sillMm: input.sillMm ?? (door ? 0 : 900),
        heightMm: input.heightMm ?? (door ? 2000 : 1000), state: input.state ?? 'closed',
        locked: input.locked ?? false, secret: input.secret ?? false, revealed: false,
      }
      return { doc: { ...doc, walls: doc.walls.with(index, { ...wall, openings: [...wall.openings, opening] }) }, result: id }
    })
  }

  updateOpening(wallId: Id, openingId: Id, patch: OpeningPatch): boolean {
    return this.change(patch, doc => {
      const wallIndex = doc.walls.findIndex(wall => wall.id === wallId)
      if (wallIndex < 0) return null
      const wall = doc.walls[wallIndex]
      const index = wall.openings.findIndex(opening => opening.id === openingId)
      if (index < 0) return null
      const before = wall.openings[index]
      const fields = pickPatch(patch, ['widthMm', 'sillMm', 'heightMm', 'state', 'locked', 'secret', 'revealed', 'centerOffsetMm'])
      let opening = { ...before, ...fields }
      if (opening.centerOffsetMm !== before.centerOffsetMm || opening.widthMm !== before.widthMm) {
        const placement = clampOpeningOnWall(wall, opening.centerOffsetMm, opening.widthMm, openingId)
        if (!placement) return null
        opening = { ...opening, ...placement }
      }
      return { ...doc, walls: doc.walls.with(wallIndex, { ...wall, openings: wall.openings.with(index, opening) }) }
    })
  }

  deleteOpening(wallId: Id, openingId: Id): boolean {
    return this.change(openingId, doc => {
      const index = doc.walls.findIndex(wall => wall.id === wallId)
      if (index < 0) return null
      const wall = doc.walls[index]
      const openings = wall.openings.filter(opening => opening.id !== openingId)
      return openings.length === wall.openings.length ? null : { ...doc, walls: doc.walls.with(index, { ...wall, openings }) }
    })
  }

  toggleOpeningState(wallId: Id, openingId: Id): boolean {
    const doc = this.getSnapshot()
    const wallIndex = doc.walls.findIndex(wall => wall.id === wallId)
    if (wallIndex < 0) return false
    const wall = doc.walls[wallIndex]
    const index = wall.openings.findIndex(opening => opening.id === openingId)
    if (index < 0 || wall.openings[index].locked || isLayerLocked(doc, wall.layerId)) return false
    const opening = wall.openings[index]
    const state = opening.state === 'open' ? 'closed' : 'open'
    const openings = wall.openings.with(index, { ...opening, state })
    return this.commit({ ...doc, walls: doc.walls.with(wallIndex, { ...wall, openings }) })
  }

  updateBuildingRoof(buildingId: Id, patch: Partial<RoofSpecV2>): boolean {
    const doc = this.getSnapshot()
    const index = doc.buildings.findIndex(building => building.id === buildingId)
    if (index < 0) return false
    const before = doc.buildings[index]
    assertSafeJsonKeys(patch)
    const roof = roofSchema.parse({ ...before.roof, ...patch })
    return !sameValue(roof, before.roof) && this.commit({ ...doc, buildings: doc.buildings.with(index, { ...before, roof }) })
  }

  updateBuildingWallStyle(buildingId: Id, wallStyle: WallStyleKind): boolean {
    return this.change(wallStyle, doc => {
      const index = doc.buildings.findIndex(building => building.id === buildingId)
      if (index < 0) return null
      const building = doc.buildings[index]
      const roomIds = new Set(building.roomIds)
      for (const room of doc.rooms) if (room.buildingId === buildingId) roomIds.add(room.id)
      return {
        ...doc, buildings: doc.buildings.with(index, { ...building, wallStyle }),
        walls: doc.walls.map(wall => wall.floorId === building.floorId && (wall.buildingId === buildingId
          || wall.roomIds.some(id => roomIds.has(id))) ? { ...wall, style: wallStyle } : wall),
      }
    })
  }

  addTerrainArea(input: NewEntity<TerrainAreaV2>): Id | null {
    return this.addOnFloor('terrainAreas', 'terrain', input)
  }

  updateTerrainArea(id: Id, patch: Partial<Omit<TerrainAreaV2, 'id' | 'floorId'>>): boolean {
    return this.updateOnFloor('terrainAreas', id, patch)
  }

  deleteTerrainArea(id: Id): boolean {
    return this.deleteEntity('terrainAreas', id)
  }

  addPath(input: NewEntity<PathV2>): Id | null {
    return this.addOnFloor('paths', 'path', input)
  }

  updatePath(id: Id, patch: Partial<Omit<PathV2, 'id' | 'floorId'>>): boolean {
    return this.updateOnFloor('paths', id, patch)
  }

  deletePath(id: Id): boolean {
    return this.deleteEntity('paths', id)
  }

  addProp(input: NewEntity<PropV2>, asset?: EmbeddedAssetV2): Id | null {
    return this.edit({ input, asset }, doc => {
      if (!doc.floors.some(floor => floor.id === input.floorId) || !roomExistsOnFloor(doc, input.roomId, input.floorId)) return null
      if (!canAssignLayer(doc, input.layerId)) return null
      let assets = doc.assets
      let prop = input
      if (asset) {
        const { id, mimeType, dataUrl, pixelWidth, pixelHeight } = asset
        const embedded = { id, mimeType, dataUrl, pixelWidth, pixelHeight }
        if (Object.hasOwn(assets, id) && !sameValue(assets[id], embedded)) return null
        assets = { ...assets, [id]: embedded }
        if (mimeType === 'model/gltf-binary') {
          prop = { ...input, modelAssetId: input.modelAssetId ?? id }
        } else if (input.sideTextureAssetId !== id) {
          prop = { ...input, textureAssetId: input.textureAssetId ?? id }
        }
      }
      const id = this.entityId({ ...doc, assets }, 'prop', input.id)
      return id ? { doc: { ...doc, props: [...doc.props, { ...prop, id }], assets }, result: id } : null
    })
  }

  updateProp(propId: Id, patch: PropPatch): boolean {
    const doc = this.getSnapshot()
    const index = doc.props.findIndex(prop => prop.id === propId)
    if (index < 0) return false
    const before = doc.props[index]
    if (isLayerLocked(doc, before.layerId)) return false
    assertSafeJsonKeys(patch)
    if (!canAssignLayer(doc, patch.layerId)) return false
    const prop = propSchema.parse({ ...before, ...patch, id: before.id, floorId: before.floorId })
    return !sameValue(prop, before) && this.commit({ ...doc, props: doc.props.with(index, prop) })
  }

  setPropSightlines(propId: Id, segmentsMm: [PointMm, PointMm][] | null): boolean {
    return this.change(segmentsMm, doc => {
      const index = doc.props.findIndex(prop => prop.id === propId)
      if (index < 0) return null
      const prop = { ...doc.props[index] }
      if (segmentsMm === null) delete prop.sightlineSegmentsMm
      else prop.sightlineSegmentsMm = segmentsMm
      return { ...doc, props: doc.props.with(index, prop) }
    })
  }

  duplicateProp(propId: Id, offsetMm: PointMm = { x: 300, y: 300 }): Id | null {
    return this.edit(offsetMm, doc => {
      const source = doc.props.find(prop => prop.id === propId)
      if (!source) return null
      const id = createWorldIdAllocator(doc, this.reservedIds)('prop')
      const positionMm = { x: source.positionMm.x + offsetMm.x, y: source.positionMm.y + offsetMm.y }
      return { doc: { ...doc, props: [...doc.props, { ...source, id, positionMm }] }, result: id }
    })
  }

  deleteProp(propId: Id): boolean {
    return this.deleteEntity('props', propId)
  }

  addLight(input: NewEntity<LightV2>): Id | null {
    return this.addOnFloor('lights', 'light', input)
  }

  updateLight(id: Id, patch: Partial<Omit<LightV2, 'id' | 'floorId'>>): boolean {
    return this.updateOnFloor('lights', id, patch)
  }

  deleteLight(id: Id): boolean {
    return this.deleteEntity('lights', id)
  }

  addPrivacyMask(input: { floorId: Id; polygonMm: PointMm[]; preservePublicRooms?: boolean }): Id | null {
    return this.edit(input, doc => {
      if (!doc.floors.some(floor => floor.id === input.floorId)) return null
      const id = createWorldIdAllocator(doc, this.reservedIds)('mask')
      const mask = { id, floorId: input.floorId, polygonMm: input.polygonMm, preservePublicRooms: input.preservePublicRooms ?? true }
      return { doc: { ...doc, privacyMasks: [...doc.privacyMasks, mask] }, result: id }
    })
  }

  deletePrivacyMask(id: Id): boolean {
    return this.deleteEntity('privacyMasks', id)
  }

  addNote(input: NewEntity<NoteV2>): Id | null {
    return this.addOnFloor('notes', 'note', input)
  }

  updateNote(id: Id, patch: Partial<Omit<NoteV2, 'id' | 'floorId'>>): boolean {
    return this.updateOnFloor('notes', id, patch)
  }

  deleteNote(id: Id): boolean {
    return this.deleteEntity('notes', id)
  }

  batchMoveEntities(floorId: Id, items: readonly BatchEntityRef[], deltaMm: PointMm): boolean {
    return this.change({ items, deltaMm }, doc => {
      if (!Number.isFinite(deltaMm.x) || !Number.isFinite(deltaMm.y)) return null
      const offset = { x: Math.round(deltaMm.x), y: Math.round(deltaMm.y) }
      if (offset.x === 0 && offset.y === 0) return null
      const ids = batchIds(items)
      const rooms = doc.rooms.filter(room => room.floorId === floorId)
      const move = <T extends MovableEntity>(entities: T[], selected: Set<Id>) => entities.map(entity =>
        entity.floorId === floorId && selected.has(entity.id) && !isLayerLocked(doc, entity.layerId) ? translateEntity(entity, offset, rooms) : entity)
      return { ...doc, props: move(doc.props, ids.prop), lights: move(doc.lights, ids.light), notes: move(doc.notes, ids.note) }
    })
  }

  batchRotateProps(ids: readonly Id[], deltaDeg: number): boolean {
    return this.change({ ids, deltaDeg }, doc => {
      if (!Number.isFinite(deltaDeg)) return null
      const selected = new Set(ids)
      const props = doc.props.map(prop => {
        if (!selected.has(prop.id) || isLayerLocked(doc, prop.layerId)) return prop
        const angle = (prop.rotationDeg % 360 + deltaDeg % 360) % 360
        return { ...prop, rotationDeg: angle > 0 ? angle : (angle + 360) % 360 }
      })
      return { ...doc, props }
    })
  }

  batchDeleteEntities(items: readonly BatchEntityRef[]): boolean {
    return this.change(items, doc => {
      const ids = batchIds(items)
      const keep = (kind: BatchEntityRef['kind'], entity: MovableEntity) => !ids[kind].has(entity.id) || isLayerLocked(doc, entity.layerId)
      return { ...doc, props: doc.props.filter(prop => keep('prop', prop)), lights: doc.lights.filter(light => keep('light', light)),
        notes: doc.notes.filter(note => keep('note', note)) }
    })
  }

  batchDuplicateEntities(floorId: Id, items: readonly BatchEntityRef[], offsetMm: PointMm = { x: 500, y: 500 }): BatchEntityRef[] | null {
    return this.edit({ items, offsetMm }, doc => {
      const rooms = doc.rooms.filter(room => room.floorId === floorId)
      const allocate = createWorldIdAllocator(doc, this.reservedIds)
      const result: BatchEntityRef[] = []
      const next = { ...doc, props: [...doc.props], lights: [...doc.lights], notes: [...doc.notes] }
      function copier<T extends MovableEntity>(kind: BatchEntityRef['kind'], entities: T[]) {
        const sources = new Map(entities.filter(entity => entity.floorId === floorId).map(entity => [entity.id, entity]))
        return (sourceId: Id) => {
          const source = sources.get(sourceId)
          if (!source || isLayerLocked(doc, source.layerId)) return
          sources.delete(sourceId)
          const id = allocate(kind)
          entities.push({ ...translateEntity(source, offsetMm, rooms), id })
          result.push({ kind, id })
        }
      }
      const copy = { prop: copier('prop', next.props), light: copier('light', next.lights), note: copier('note', next.notes) }
      for (const { kind, id } of items) copy[kind](id)
      return result.length ? { doc: next, result } : null
    })
  }

  upsertAsset(asset: EmbeddedAssetV2): boolean {
    return this.change(asset, doc => ({ ...doc, assets: { ...doc.assets, [asset.id]: asset } }))
  }

  canUndo(): boolean {
    return this.history.canUndo()
  }

  canRedo(): boolean {
    return this.history.canRedo()
  }

  undo(): boolean {
    return this.history.undo() && this.notify()
  }

  redo(): boolean {
    return this.history.redo() && this.notify()
  }
}
