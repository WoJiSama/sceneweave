import { Dexie } from 'dexie'
import type { Table } from 'dexie'
import { parseWorldBlueprint } from '../core/validate.js'
import type { WorldDocumentV2 } from '../core/world.js'

export interface ProjectSummaryV2 {
  id: string
  name: string
  packId: string
  updatedAt: number
  roomCount: number
  propCount: number
}

interface ProjectRow extends ProjectSummaryV2 {
  doc: WorldDocumentV2
}

class ProjectDatabase extends Dexie {
  projects!: Table<ProjectRow, string>

  constructor(indexedDB: IDBFactory, IDBKeyRange: typeof globalThis.IDBKeyRange) {
    super('sceneweave-v2-projects', { indexedDB, IDBKeyRange })
    this.version(1).stores({ projects: '&id, name, packId, updatedAt' })
  }
}

const unavailableErrors = new Set([
  'MissingAPIError', 'SecurityError', 'NotAllowedError', 'NotSupportedError', 'InvalidStateError', 'UnknownError',
])

async function openProjectDatabase(): Promise<ProjectDatabase | undefined> {
  let database: ProjectDatabase | undefined
  try {
    const { indexedDB, IDBKeyRange } = globalThis
    if (!indexedDB || !IDBKeyRange) return undefined
    database = new ProjectDatabase(indexedDB, IDBKeyRange)
    await database.open()
    return database
  } catch (error) {
    database?.close()
    if (error && typeof error === 'object' && 'name' in error
      && typeof error.name === 'string' && unavailableErrors.has(error.name)) {
      return undefined
    }
    throw error
  }
}

function makeRow(doc: WorldDocumentV2): ProjectRow {
  return {
    id: doc.id,
    name: doc.name,
    packId: doc.packId,
    updatedAt: Date.now(),
    roomCount: doc.rooms.length,
    propCount: doc.props.length,
    doc,
  }
}

function summary({ id, name, packId, updatedAt, roomCount, propCount }: ProjectRow): ProjectSummaryV2 {
  return { id, name, packId, updatedAt, roomCount, propCount }
}

function newProjectId(): string {
  return globalThis.crypto.randomUUID?.() ?? Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('')
}

export function createProjectStorage() {
  const memory = new Map<string, ProjectRow>()
  let database: Promise<ProjectDatabase | undefined> | undefined
  const getDatabase = () => database ??= openProjectDatabase().catch(error => {
    database = undefined
    throw error
  })

  async function listProjects(): Promise<ProjectSummaryV2[]> {
    const db = await getDatabase()
    const rows = db ? await db.projects.toArray() : [...memory.values()]
    return rows.map(summary).sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
  }

  async function loadProject(id: string): Promise<WorldDocumentV2 | undefined> {
    const db = await getDatabase()
    const row = db ? await db.projects.get(id) : memory.get(id)
    if (!row) return undefined
    const doc = parseWorldBlueprint(row.doc)
    if (doc.id !== id) throw new Error('Saved project ID does not match its record')
    return doc
  }

  async function saveProject(doc: WorldDocumentV2): Promise<ProjectSummaryV2> {
    const row = makeRow(parseWorldBlueprint(doc))
    const db = await getDatabase()
    if (db) await db.projects.put(row)
    else memory.set(row.id, row)
    return summary(row)
  }

  async function deleteProject(id: string): Promise<void> {
    const db = await getDatabase()
    if (db) await db.projects.delete(id)
    else memory.delete(id)
  }

  async function duplicateProject(id: string, newName?: string): Promise<WorldDocumentV2 | undefined> {
    const source = await loadProject(id)
    if (!source) return undefined
    const copy = { ...source, id: newProjectId(), name: newName ?? `${source.name} (copy)` }
    const row = makeRow(copy)
    const db = await getDatabase()
    if (db) await db.projects.add(row)
    else {
      if (memory.has(copy.id)) throw new Error('Duplicate project ID already exists')
      memory.set(copy.id, row)
    }
    return parseWorldBlueprint(copy)
  }

  return { listProjects, loadProject, saveProject, deleteProject, duplicateProject }
}
