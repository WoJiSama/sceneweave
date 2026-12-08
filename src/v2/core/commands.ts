import { assertSafeJsonKeys, environmentSchema, parseWorldBlueprint, propSchema, roofSchema } from './validate.js'
import type { EnvironmentV2, Id, PropV2, RoofSpecV2, WorldDocumentV2 } from './world.js'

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

function freezeSnapshot<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeSnapshot(child)
    Object.freeze(value)
  }
  return value
}

function sameValue(a: object, b: object): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

type PropPatch = Partial<Omit<PropV2, 'id' | 'floorId'>>
type WorldListener = (doc: WorldDocumentV2) => void

export class WorldStore {
  private readonly history: UndoStack<WorldDocumentV2>
  private readonly listeners = new Set<WorldListener>()

  constructor(doc: WorldDocumentV2) {
    this.history = new UndoStack(freezeSnapshot(parseWorldBlueprint(doc)))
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
    return this.history.push(freezeSnapshot(next)) && this.notify()
  }

  setEnvironment(patch: Partial<EnvironmentV2>): boolean {
    const doc = this.getSnapshot()
    assertSafeJsonKeys(patch)
    const environment = environmentSchema.parse({ ...doc.environment, ...patch })
    return !sameValue(environment, doc.environment) && this.commit({ ...doc, environment })
  }

  updateProp(propId: Id, patch: PropPatch): boolean {
    const doc = this.getSnapshot()
    const index = doc.props.findIndex(prop => prop.id === propId)
    if (index < 0) return false
    const before = doc.props[index]
    assertSafeJsonKeys(patch)
    const prop = propSchema.parse({ ...before, ...patch, id: before.id, floorId: before.floorId })
    return !sameValue(prop, before) && this.commit({ ...doc, props: doc.props.with(index, prop) })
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

  toggleOpeningState(wallId: Id, openingId: Id): boolean {
    const doc = this.getSnapshot()
    const wallIndex = doc.walls.findIndex(wall => wall.id === wallId)
    if (wallIndex < 0) return false
    const wall = doc.walls[wallIndex]
    const index = wall.openings.findIndex(opening => opening.id === openingId)
    if (index < 0 || wall.openings[index].locked) return false
    const opening = wall.openings[index]
    const state = opening.state === 'open' ? 'closed' : 'open'
    const openings = wall.openings.with(index, { ...opening, state })
    return this.commit({ ...doc, walls: doc.walls.with(wallIndex, { ...wall, openings }) })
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
