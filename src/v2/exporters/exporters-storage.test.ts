import { readFileSync } from 'node:fs'
import { IDBKeyRange, IDBFactory } from 'fake-indexeddb'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { BoxGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial, PointLight, ShaderMaterial } from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { filterWorldForAudience } from '../core/audience.js'
import { PackRegistry } from '../core/registry.js'
import { parseWorldBlueprint } from '../core/validate.js'
import type { OpeningV2, PointMm, PropV2, WorldDocumentV2 } from '../core/world.js'
import { exportProjectArchiveV2, importProjectArchiveV2 } from '../storage/project-archive.js'
import { exportMapArchive, importMapArchive, prepareMapArchive } from '../storage/map-archive.js'
import { createProjectStorage } from '../storage/project-db.js'
import {
  buildEchoisBlueprint, buildScene3DBundle, buildUvttDocument, createEchoisBlueprintExporter,
  createGlbExporter, createScene3DJsonExporter, exportThreeGroupToGlb, registerDefaultExporters,
} from './index.js'

const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACnRFWHRUaXRsZQBGZXJuzTwFfAAAAA1JREFUeJxjSA7Q+A8AA9AB23CwUsUAAAAASUVORK5CYII='
const pngBytes = Uint8Array.from(atob(pngBase64), char => char.charCodeAt(0))
const glbBytes = Uint8Array.from(atob('Z2xURgIAAABIAAAANAAAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmUiOjAsInNjZW5lcyI6W3t9XX0g'), char => char.charCodeAt(0))
const hallPolygon: PointMm[] = [{ x: -2000, y: 3000 }, { x: 2000, y: 3000 }, { x: 2000, y: 7000 }, { x: -2000, y: 7000 }]
const vaultPolygon: PointMm[] = [{ x: -2000, y: 7000 }, { x: 2000, y: 7000 }, { x: 2000, y: 9000 }, { x: -2000, y: 9000 }]
const floorId = 'crypt-floor'

function opening(id: string, wallId: string, centerOffsetMm: number, secret = false): OpeningV2 {
  return { id, wallId, kind: 'door', centerOffsetMm, widthMm: 1000, sillMm: 0, heightMm: 2100,
    state: 'closed', locked: false, secret, revealed: false }
}

function sampleWorld(): WorldDocumentV2 {
  const lantern: PropV2 = {
    id: 'hall-lantern', name: 'Hall lantern', floorId, roomId: 'hall', category: 'lantern',
    positionMm: { x: 0, y: 5000 }, elevationMm: 1450, rotationDeg: 90, sizeMm: { width: 260, depth: 300, height: 480 },
    scale: 1.25, layer: 'object', visibility: 'public', modelAssetId: 'models/lantern',
    glow: { color: '#fca', radiusMm: 2000, intensity: 0.8 }, extras: { private: 'editor-prop-metadata' },
  }
  return {
    format: 'sceneweave-world', schemaVersion: 2, id: 'crypt', name: '旧墓库 🌘', packId: 'fantasy-medieval',
    environment: { timeOfDay: 'dusk', weather: 'fog', artStyle2D: 'tea', sunAzimuthDeg: 240, sunElevationDeg: 12 },
    floors: [{ id: floorId, name: 'Crypt', index: 1, elevationMm: 1200, boundsMm: { x: -2000, y: 3000, width: 8000, height: 6000 } }],
    buildings: [{ id: 'crypt-building', name: 'Crypt', floorId, roomIds: ['hall', 'secret-vault'], visibility: 'public',
      wallStyle: 'ruins-stone', roof: { style: 'flat', material: 'stone', overhangMm: 250, pitchDeg: 0, ridgeAxis: 'y' } }],
    rooms: [
      { id: 'hall', name: 'Hall', purpose: 'entry', floorId, buildingId: 'crypt-building', polygonMm: hallPolygon,
        elevationMm: 1200, floorMaterial: 'stone-floor', floorTextureAssetId: 'fresco', visibility: 'public' },
      { id: 'secret-vault', name: 'Hidden vault', purpose: 'hidden', floorId, buildingId: 'crypt-building', polygonMm: vaultPolygon,
        elevationMm: 1200, floorMaterial: 'basalt-floor', floorTextureAssetId: 'vault-texture', visibility: 'gm' },
    ],
    walls: [
      { id: 'vault-wall', floorId, buildingId: 'crypt-building', startMm: vaultPolygon[0], endMm: vaultPolygon[1],
        thicknessMm: 200, heightMm: 2400, elevationMm: 1200, style: 'ruins-stone',
        roomIds: ['hall', 'secret-vault'], blocksSight: true, blocksMovement: true,
        openings: [opening('secret-door', 'vault-wall', 2000, true)] },
      { id: 'hall-wall', floorId, buildingId: 'crypt-building', startMm: hallPolygon[0], endMm: hallPolygon[1],
        thicknessMm: 200, heightMm: 2400, elevationMm: 1200, style: 'ruins-stone', roomIds: ['hall'],
        blocksSight: true, blocksMovement: true, openings: [opening('hall-door', 'hall-wall', 1500)] },
    ],
    terrainAreas: [{ id: 'stream', floorId, kind: 'water', polygonMm: [{ x: 4000, y: 3000 }, { x: 6000, y: 3000 }, { x: 6000, y: 9000 }],
      elevationMm: 670, priority: 0, material: 'water-stream', visibility: 'public' }],
    paths: [{ id: 'crossing', floorId, kind: 'bridge', centerlineMm: [{ x: 3000, y: 6000 }, { x: 5000, y: 6000 }],
      widthMm: 900, elevationMm: 1400, material: 'bridge-timber', visibility: 'public' }],
    props: [lantern, { ...lantern, id: 'vault-altar', name: 'Vault altar', category: 'stone-altar', roomId: undefined,
      positionMm: { x: 0, y: 8000 }, glow: { color: '#ff0000', radiusMm: 500, intensity: 8 } }],
    lights: [
      { id: 'entry-light', floorId, positionMm: { x: -1000, y: 5000 }, elevationMm: 2100, visibility: 'public',
        color: '#65432180', radiusMm: 1500, intensity: 0.5 },
      { id: 'vault-light', floorId, roomId: 'secret-vault', positionMm: { x: 0, y: 8250 }, elevationMm: 2300,
        visibility: 'public', color: '#00ff00', radiusMm: 1000, intensity: 7 },
    ],
    privacyMasks: [{ id: 'vault-mask', floorId, polygonMm: [...hallPolygon.slice(0, 2), ...vaultPolygon.slice(2)], preservePublicRooms: true }],
    notes: [{ id: 'vault-note', floorId, positionMm: { x: 0, y: 8000 }, kind: 'clue', text: 'vault editor note', visibility: 'gm' }],
    assets: {
      fresco: { id: 'fresco', mimeType: 'image/png', pixelWidth: 1, pixelHeight: 1, dataUrl: `data:image/png;base64,${pngBase64}` },
      'models/lantern': { id: 'models/lantern', mimeType: 'model/gltf-binary', dataUrl: `data:model/gltf-binary;base64,${btoa(String.fromCharCode(...glbBytes))}` },
      'vault-texture': { id: 'vault-texture', mimeType: 'image/png' },
    },
    extras: { private: 'editor-world-metadata' },
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('v2 project archive', () => {
  it.each(['map', 'floor', 'container'] as const)('preserves pack and generation metadata through a %s archive', async kind => {
    vi.stubGlobal('indexedDB', undefined)
    const storage = createProjectStorage()
    const doc = sampleWorld()
    doc.environment.weathering = 'ruined'
    doc.assets['vault-texture'] = { ...doc.assets.fresco, id: 'vault-texture' }
    for (const entities of [doc.buildings, doc.rooms, doc.walls, doc.terrainAreas, doc.paths, doc.props]) {
      for (const entity of entities) entity.packId = 'modern-urban'
    }
    doc.props[0].nameOrigin = 'catalog'
    doc.props[1].nameOrigin = 'custom'
    doc.rooms[0].frontage = { storeys: 2, roofTone: 'clay', wallStyle: 'ruins-stone',
      roof: doc.buildings[0].roof, facadeSeed: 0 }
    doc.floors.push({ ...doc.floors[0], id: 'upper', name: 'Upper', index: 2, elevationMm: 4200 })
    doc.terrainAreas.push({ ...doc.terrainAreas[0], id: 'meadow', kind: 'ground', material: 'ground-grass' },
      { ...doc.terrainAreas[0], id: 'upper-meadow', floorId: 'upper', kind: 'ground', material: 'ground-grass' })
    doc.districts = [floorId, 'upper'].map((id, index) => ({ floorId: id, areaId: index ? 'upper-meadow' : 'meadow',
      anchorMm: { x: 4000, y: 3000 }, kind: 'meadow', seed: 7, density: 10, side: 'both', members: [],
      generationPacks: { buildings: 'fantasy-medieval', props: 'modern-urban', surfaces: 'cyberpunk-industrial' } }))
    await storage.saveProject(doc)
    const directory = await storage.listDirectory()
    const source = { loadProject: (id: string) => storage.loadProject(id), listDirectory: async () => ({ ...directory,
      containers: [{ id: 'project', name: 'Project', kind: 'project' as const, parentId: null }],
      maps: directory.maps.map(map => ({ ...map, containerId: 'project' })),
    }) }
    const scope = kind === 'container' ? { kind, containerId: 'project' }
      : kind === 'floor' ? { kind, mapId: doc.id, floorId } : { kind, mapId: doc.id }
    const imported = importMapArchive(exportMapArchive(await prepareMapArchive(source, scope)))
    const reopened = imported.maps[0].doc
    expect(reopened.id).not.toBe(doc.id)
    expect(reopened.environment.weathering).toBe('ruined')
    for (const entities of [reopened.buildings, reopened.rooms, reopened.walls, reopened.terrainAreas, reopened.paths, reopened.props]) {
      expect(entities.length).toBeGreaterThan(0)
      expect(entities.every(entity => entity.packId === 'modern-urban')).toBe(true)
    }
    expect(reopened.props.map(prop => prop.nameOrigin)).toEqual(['catalog', 'custom'])
    expect(reopened.rooms[0].frontage?.facadeSeed).toBe(0)
    expect(reopened.districts).toEqual(kind === 'floor' ? [doc.districts[0]] : doc.districts)
    expect(reopened.floors).toHaveLength(kind === 'floor' ? 1 : 2)
  })

  it('persists editable water in the archive and IndexedDB but only publishes visual metre units to Scene3D', async () => {
    const doc = sampleWorld()
    const water = doc.terrainAreas[0]
    water.fluid = { liquid: 'coolant', mode: 'canal', bank: 'metal', bankWidthMm: 85,
      speedMmPerSec: 475, reversed: true, depthMm: 623, surfaceElevationMm: 850, seed: 2345612,
      centerlineMm: [{ x: 5500, y: 3100 }, { x: 5500, y: 7100 }],
      bankOverrides: [{ start: { pointMm: { x: 6000, y: 3200 }, outwardMm: { x: 1000, y: 0 } },
        end: { pointMm: { x: 6000, y: 4500 }, outwardMm: { x: 1000, y: 0 } }, lengthMm: 1300, patch: { bank: 'wood' } }] }
    doc.terrainAreas.push({ ...water, id: 'gm-volcano', visibility: 'gm', fluid: { liquid: 'lava', mode: 'still', bank: 'rock' } })
    const unpacked = importProjectArchiveV2(exportProjectArchiveV2(doc))
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    await createProjectStorage().saveProject(unpacked)
    const loaded = (await createProjectStorage().loadProject(doc.id))!
    expect(loaded.terrainAreas).toEqual(doc.terrainAreas)
    expect(loaded.assets).toEqual(doc.assets)
    const published = buildScene3DBundle(filterWorldForAudience(loaded, 'player'))
    expect(published.terrainAreas).toMatchObject([{ id: 'stream', fluid: { liquid: 'coolant', mode: 'canal', bank: 'metal',
      speed: 0.475, depth: 0.623, surfaceElevation: 0.85, bankWidth: 0.085 } }])
    expect(JSON.stringify(published.terrainAreas)).not.toMatch(/gm-volcano|lava|bankOverrides|2345612|centerlineMm/)
  })

  it('round-trips PNG and GLB bytes through ZIP entries with safe names', () => {
    const doc = sampleWorld()
    const archive = exportProjectArchiveV2(doc)
    const entries = unzipSync(archive)
    const worldJson = strFromU8(entries['world.json'])
    const { assets } = JSON.parse(worldJson) as { assets: Record<string, { archiveEntry: string }> }
    expect(worldJson).not.toContain('data:')
    expect(assets.fresco.archiveEntry).toMatch(/^assets\/[\w-]+\.png$/)
    expect(assets['models/lantern'].archiveEntry).toMatch(/^assets\/[\w-]+\.glb$/)
    expect(entries[assets.fresco.archiveEntry]).toEqual(pngBytes)
    expect(entries[assets['models/lantern'].archiveEntry]).toEqual(glbBytes)
    expect(assets['vault-texture']).not.toHaveProperty('archiveEntry')
    expect(importProjectArchiveV2(archive)).toEqual(parseWorldBlueprint(doc))
  })

  it.each(['../evil.txt', '/world.json', 'C:\\world.json', 'assets/__proto__.png'])('rejects unsafe entry %s', name => {
    const bytes = zipSync({ ...unzipSync(exportProjectArchiveV2(sampleWorld())), [name]: new Uint8Array([1]) })
    expect(() => importProjectArchiveV2(bytes)).toThrow(/unsafe project archive path/i)
  })

  it('rejects unsafe raw keys, invalid asset pointers, and unresolved object URLs', () => {
    const doc = sampleWorld()
    const entries = unzipSync(exportProjectArchiveV2(doc))
    const json = strFromU8(entries['world.json'])
    const zipWithWorld = (world: string) => zipSync({ ...entries, 'world.json': strToU8(world) })
    expect(() => importProjectArchiveV2(zipWithWorld(`{"constructor": {},${json.slice(1)}`))).toThrow(/unsafe json key/i)
    expect(() => importProjectArchiveV2(zipWithWorld(json.replace(/assets\/[\w-]+\.glb/, 'assets/absent.glb')))).toThrow(/missing/i)
    doc.assets.fresco.dataUrl = 'blob:local-image'
    expect(() => exportProjectArchiveV2(doc)).toThrow(/embed the bytes/i)
  })

  it('rejects over-budget ZIP entries before extraction', () => {
    const bytes = zipSync({ 'world.json': strToU8('{}') })
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const centralOffset = header.getUint32(bytes.byteLength - 6, true)
    header.setUint32(centralOffset + 24, 128 * 1024 * 1024 + 1, true)
    expect(() => importProjectArchiveV2(bytes)).toThrow(/128 MB/)
  })

  it('rejects corrupt binaries even when names and media references still match', () => {
    const doc = sampleWorld()
    const files = unzipSync(exportProjectArchiveV2(doc))
    const paths = Object.keys(files)
    const png = paths.find(path => path.endsWith('.png'))!
    const model = paths.find(path => path.endsWith('.glb'))!
    files[png][files[png].length - 1] ^= 1
    expect(() => importProjectArchiveV2(zipSync(files))).toThrow(/CRC/)
    files[png] = pngBytes
    files[model][0] = 0
    expect(() => importProjectArchiveV2(zipSync(files))).toThrow(/GLB/)
    doc.assets.fresco.pixelWidth = 2
    expect(() => exportProjectArchiveV2(doc)).toThrow(/dimensions/)
  })

  it('rejects files that inflate beyond the declared size', () => {
    const bytes = zipSync({ 'world.json': strToU8(' '.repeat(64_000)) })
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const centralOffset = header.getUint32(bytes.byteLength - 6, true)
    header.setUint32(22, 2, true)
    header.setUint32(centralOffset + 24, 2, true)
    expect(() => importProjectArchiveV2(bytes)).toThrow(/declared size/)
  })
})

describe('v2 project storage', () => {
  it('validates and isolates projects in the headless memory fallback', async () => {
    vi.stubGlobal('indexedDB', undefined)
    const storage = createProjectStorage()
    const doc = sampleWorld()
    expect(await storage.listProjects()).toEqual([])
    expect(await storage.loadProject('missing')).toBeUndefined()
    expect(await storage.duplicateProject('missing')).toBeUndefined()
    await storage.saveProject(doc)
    expect(await storage.listProjects()).toEqual([{
      id: doc.id, name: doc.name, packId: doc.packId, updatedAt: expect.any(Number), roomCount: 2, propCount: 2,
    }])
    const copy = (await storage.duplicateProject(doc.id, 'Copy of the crypt'))!
    expect(copy.id).not.toBe(doc.id)
    expect(copy).toEqual({ ...parseWorldBlueprint(doc), id: copy.id, name: 'Copy of the crypt' })
    copy.props[0].name = 'Unsaved copy edit'
    expect((await storage.loadProject(copy.id))?.props[0].name).toBe('Hall lantern')
    await expect(storage.saveProject({ ...doc, floors: [] })).rejects.toThrow()
    expect(await storage.loadProject(doc.id)).toEqual(parseWorldBlueprint(doc))
    await storage.saveProject({ ...doc, name: 'Renamed project' })
    expect(await storage.listProjects()).toHaveLength(2)
    expect((await storage.loadProject(doc.id))?.name).toBe('Renamed project')
    await storage.deleteProject(doc.id)
    expect(await storage.loadProject(doc.id)).toBeUndefined()
    expect(await storage.listProjects()).toMatchObject([{ id: copy.id, name: 'Copy of the crypt' }])
  })

  it('falls back when a browser denies access to IndexedDB', async () => {
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    vi.stubGlobal('indexedDB', { open: () => { throw new DOMException('IndexedDB is blocked', 'SecurityError') } })
    const storage = createProjectStorage()
    const doc = sampleWorld()
    await storage.saveProject(doc)
    expect((await storage.loadProject(doc.id))?.name).toBe(doc.name)
  })

  it('persists across storage instances and rejects an invalid stored document', async () => {
    const indexedDB = new IDBFactory()
    vi.stubGlobal('indexedDB', indexedDB)
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const storage = createProjectStorage()
    const doc = sampleWorld()
    await storage.saveProject(doc)
    const reopened = createProjectStorage()
    expect(await reopened.loadProject(doc.id)).toEqual(parseWorldBlueprint(doc))
    expect(await reopened.listProjects()).toMatchObject([{ id: doc.id }])
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('sceneweave-v2-projects')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction('projects', 'readwrite')
        transaction.oncomplete = () => resolve()
        transaction.onabort = () => reject(transaction.error)
        transaction.objectStore('projects').put({ id: 'invalid', doc: {} })
      })
      await expect(reopened.loadProject('invalid')).rejects.toThrow()
    } finally {
      db.close()
    }
  })
})

describe('v2 audience-filtered exporters', () => {
  it('publishes the visible time and lamp adjustments without rewriting the original environment', () => {
    const doc = sampleWorld()
    const light = { minute: 1320, lamps: 50, azimuth: 13, elevation: -5, enabled: true }
    doc.environment.visuals3D = { light }
    const player = () => filterWorldForAudience(doc, 'player')
    const scene = buildScene3DBundle(player())
    expect(scene.environment).toMatchObject({ timeOfDay: 'night', sunAzimuthDeg: 148 })
    expect(scene.environment.sunElevationDeg).toBeCloseTo(37)
    expect(scene.lights.map(l => l.intensity)).toEqual([0.25])
    expect(scene.props[0].glow?.intensity).toBe(0.4)
    expect(buildEchoisBlueprint(player()).blueprint.environment.timeOfDay).toBe('night')
    expect(buildUvttDocument(player()).environment.ambient_light).toBe('ff46547e')
    expect(buildUvttDocument(player()).lights.map(l => l.intensity)).toEqual([0.25, 0.4])
    light.minute = 1200
    expect(buildUvttDocument(player(), { colorFormat: 'rgba' }).environment.ambient_light).toBe('736f99ff')
    light.enabled = false
    expect(buildScene3DBundle(player()).environment).toEqual({ ...sampleWorld().environment, effectiveWeathering: 'lived-in' })
    expect(buildUvttDocument(player()).environment.ambient_light).toBe('ffa089b4')
    expect(doc.environment.timeOfDay).toBe('dusk')
  })

  it.each(['clean', 'lived-in', 'weathered', 'ruined'] as const)('exports %s wear and per-entity packs without hidden metadata', async weathering => {
    const doc = sampleWorld()
    doc.environment.weathering = weathering
    for (const entities of [doc.buildings, doc.rooms, doc.walls, doc.terrainAreas, doc.paths, doc.props]) {
      for (const entity of entities) entity.packId = 'modern-urban'
    }
    doc.rooms[0].frontage = { storeys: 2, roofTone: 'clay', wallStyle: 'ruins-stone',
      roof: doc.buildings[0].roof, facadeSeed: 0 }
    doc.rooms[1].packId = 'hidden-room-pack'
    doc.props[1].packId = 'hidden-prop-pack'
    doc.buildings.push({ ...doc.buildings[0], id: 'hidden-building', roomIds: [], visibility: 'gm', packId: 'hidden-building-pack' })
    doc.paths[0].railing = false
    doc.paths.push({ ...doc.paths[0], id: 'hidden-path', packId: 'hidden-path-pack', visibility: 'gm' })
    doc.terrainAreas.push({ ...doc.terrainAreas[0], id: 'hidden-ground', packId: 'hidden-ground-pack', visibility: 'gm' })
    const view = filterWorldForAudience(doc, 'player')
    const bundle = buildScene3DBundle(view)
    expect(bundle.environment).toMatchObject({ weathering, effectiveWeathering: weathering })
    for (const entities of [bundle.buildings, bundle.rooms, bundle.walls, bundle.terrainAreas, bundle.paths, bundle.props]) {
      expect(entities.length).toBeGreaterThan(0)
      expect(entities.every(entity => entity.packId === 'modern-urban')).toBe(true)
    }
    expect(bundle.rooms).toMatchObject([{ frontage: { facadeSeed: 0, roof: { overhang: 0.25, ridgeAxis: 'z' } } }])
    expect(bundle.paths).toMatchObject([{ railing: false }])
    const json = String((await createScene3DJsonExporter().exportView(view)).data)
    expect(JSON.parse(json)).toMatchObject({ environment: { weathering, effectiveWeathering: weathering },
      rooms: [{ frontage: { facadeSeed: 0 } }], paths: [{ railing: false }] })
    expect(json).not.toMatch(/hidden-|secret-vault|secret-door|vault-altar|vault-light|vault-texture|vault-note|editor-/)
    doc.paths[0].railing = true
    expect(buildScene3DBundle(filterWorldForAudience(doc, 'player')).paths[0].railing).toBe(true)
  })

  it.each([['fairytale-riverside', 'clean'], ['fantasy-medieval', 'lived-in'], ['modern-urban', 'lived-in'], ['cthulhu-investigation', 'weathered']])('resolves legacy %s wear without adding optional overrides', (packId, effectiveWeathering) => {
    const doc = sampleWorld()
    doc.packId = packId
    const bundle = buildScene3DBundle(filterWorldForAudience(doc, 'player'))
    expect(bundle.environment.effectiveWeathering).toBe(effectiveWeathering)
    expect(bundle.environment).not.toHaveProperty('weathering')
    for (const entities of [bundle.buildings, bundle.rooms, bundle.walls, bundle.terrainAreas, bundle.paths, bundle.props]) {
      for (const entity of entities) expect(entity).not.toHaveProperty('packId')
    }
    expect(bundle.paths[0]).not.toHaveProperty('railing')
    expect(bundle.rooms[0]).not.toHaveProperty('frontage')
  })

  it('delivers real grid and footprint sizes in metres without alternate poses or library metadata', () => {
    const doc = sampleWorld()
    doc.grid = { kind: 'square', unit: 'ft', sizeMm: 1524, originMm: { x: -762, y: 305 } }
    const prop = doc.props[0]
    prop.token = { footprint: { mode: 'cells', columns: 2, rows: 1 }, appearance: {
      poseId: 'private-pose', poses: [{ id: 'private-pose', name: '保密造型', modelAssetId: prop.modelAssetId!,
        textureAssetId: 'fresco', sizeMm: prop.sizeMm }],
    } }
    prop.textureAssetId = 'fresco'
    const bundle = buildScene3DBundle(filterWorldForAudience(doc, 'player'))
    expect(bundle.grid).toEqual({ kind: 'square', size: 1.524, origin: { x: -.762, y: 1.2, z: .305 } })
    expect(bundle.props[0].footprint).toEqual({ width: 3.048, depth: 1.524, columns: 2, rows: 1 })
    expect(JSON.stringify(bundle)).not.toMatch(/private-pose|保密造型|appearance/)
  })

  it.each([1000, 1500, 1524])('uses the same %i mm grid frame for the bitmap, walls, doors, object sightlines and lights', sizeMm => {
    const doc = sampleWorld()
    doc.grid = { sizeMm, kind: 'square', unit: 'm', originMm: { x: -675, y: 400 } }
    doc.props[0].sightlineSegmentsMm = [[{ x: 0, y: 0 }, { x: 100, y: 0 }]]
    const view = filterWorldForAudience(doc, 'player')
    const boundsMm = { x: -3000, y: 2000, width: 9000, height: 8500 }
    for (const pixelsPerGrid of [72, 144]) {
      const result = buildUvttDocument(view, { pixelsPerGrid, boundsMm })
      const { map_origin: origin, map_size: extent } = result.resolution
      expect(origin).toEqual({ x: -2325 / sizeMm, y: 1600 / sizeMm })
      expect(extent).toEqual({ x: 9000 / sizeMm, y: 8500 / sizeMm })
      const px = (p: PointMm) => (p.x - origin.x) * result.resolution.pixels_per_grid
      const factor = pixelsPerGrid / sizeMm
      expect(px(result.line_of_sight[0][0])).toBeCloseTo(1000 * factor)
      expect(px(result.portals[0].position)).toBeCloseTo(2500 * factor)
      expect(px(result.objects_line_of_sight[0][0])).toBeCloseTo(3000 * factor)
      expect(px(result.lights[0].position)).toBeCloseTo(2000 * factor)
      expect(result.lights[0].range * pixelsPerGrid).toBeCloseTo(1500 * factor)
      expect(result.portals).toHaveLength(1)
    }
  })

  it('keeps a hidden doorway solid and exports only public portals and lights in UVTT', () => {
    const doc = sampleWorld()
    const view = filterWorldForAudience(doc, 'player')
    const result = buildUvttDocument(view, { imagePngBase64: pngBase64 })
    expect(result).toMatchObject({ format: 0.3, resolution: { map_origin: { x: 0, y: 0 }, map_size: { x: 8, y: 6 }, pixels_per_grid: 140 },
      objects_line_of_sight: [], environment: { baked_lighting: true, ambient_light: 'ffa089b4' }, image: pngBase64 })
    expect(result.line_of_sight).toEqual([
      [{ x: 0, y: 4 }, { x: 4, y: 4 }],
      [{ x: 0, y: 0 }, { x: 1, y: 0 }], [{ x: 2, y: 0 }, { x: 4, y: 0 }],
    ])
    expect(result.portals).toEqual([{ position: { x: 1.5, y: 0 }, bounds: [{ x: 1, y: 0 }, { x: 2, y: 0 }],
      rotation: 0, closed: true, freestanding: false }])
    expect(result.lights).toEqual([
      { position: { x: 1, y: 2 }, range: 1.5, color: '80654321', intensity: 0.5, shadows: true },
      { position: { x: 2, y: 2 }, range: 2, color: 'ffffccaa', intensity: 0.8, shadows: true },
    ])
    expect(buildUvttDocument(filterWorldForAudience(doc, 'gm')).portals).toHaveLength(2)
    doc.walls[0].openings[0].revealed = true
    const revealed = buildUvttDocument(filterWorldForAudience(doc, 'player'), { gridSizeMm: 1000 })
    expect(revealed.portals).toHaveLength(2)
    expect(revealed.line_of_sight.slice(0, 2)).toEqual([
      [{ x: 0, y: 4 }, { x: 1.5, y: 4 }], [{ x: 2.5, y: 4 }, { x: 4, y: 4 }],
    ])
  })

  it.each([
    ['#fca', 'ffffccaa', 'ffccaaff'],
    ['#ffb35c', 'ffffb35c', 'ffb35cff'],
    [' #1A28 ', '8811aa22', '11aa2288'],
    ['#65432180', '80654321', '65432180'],
    ['invalid', 'ffffffff', 'ffffffff'],
  ])('encodes %s in default ARGB and explicit RGBA modes', (color, argb, rgba) => {
    const view = filterWorldForAudience(sampleWorld(), 'player')
    view.lights[0].color = color
    expect(buildUvttDocument(view).lights[0].color).toBe(argb)
    const explicit = buildUvttDocument(view, { colorFormat: 'rgba' })
    expect(explicit.lights[0].color).toBe(rgba)
    expect(explicit.environment.ambient_light).toBe('a089b4ff')
  })

  it('exports rotated public object sightlines in grid coordinates, including props on hidden GM layers', () => {
    const doc = sampleWorld()
    const [lantern, vaultProp] = doc.props
    doc.layers = [{ id: 'prep', name: 'Encounter setup', visible: false, locked: true, order: 0 }]
    lantern.layerId = 'prep'
    lantern.sightlineSegmentsMm = [[{ x: -80, y: 40 }, { x: 120, y: -80 }], [{ x: 0, y: 0 }, { x: 0, y: 80 }]]
    const privateLines: [PointMm, PointMm][] = [[{ x: -175, y: 30 }, { x: 55, y: -90 }]]
    vaultProp.sightlineSegmentsMm = privateLines
    doc.props.push({ ...lantern, id: 'gm-only', positionMm: { x: 1000, y: 4000 }, visibility: 'gm', sightlineSegmentsMm: privateLines },
      { ...lantern, id: 'masked', roomId: undefined, positionMm: { x: 4300, y: 4200 }, sightlineSegmentsMm: privateLines })
    doc.privacyMasks.push({ id: 'cover', floorId, preservePublicRooms: false,
      polygonMm: [{ x: 4200, y: 4100 }, { x: 4400, y: 4100 }, { x: 4400, y: 4300 }, { x: 4200, y: 4300 }] })
    const reopened = importProjectArchiveV2(exportProjectArchiveV2(doc))
    expect(reopened.layers).toEqual(doc.layers)
    expect(reopened.props[0]).toMatchObject({ layerId: 'prep', sightlineSegmentsMm: lantern.sightlineSegmentsMm })
    const player = filterWorldForAudience(reopened, 'player')
    const uvtt = buildUvttDocument(player, { gridSizeMm: 500 })
    expect(uvtt.objects_line_of_sight).toEqual([
      [{ x: 3.9, y: 3.8 }, { x: 4.2, y: 4.3 }], [{ x: 4, y: 4 }, { x: 3.8, y: 4 }],
    ])
    expect(buildUvttDocument(filterWorldForAudience(reopened, 'gm')).objects_line_of_sight).toHaveLength(5)
    expect(buildUvttDocument({ ...player, props: [] }, { gridSizeMm: 500 }).line_of_sight).toEqual(uvtt.line_of_sight)
  })

  it('merges overlapping openings on a diagonal wall and emits no LOS for non-blocking walls', () => {
    const view = filterWorldForAudience(sampleWorld(), 'player')
    view.walls[0].endMm = { x: 1000, y: 11000 }
    view.walls[0].openings = [opening('b', 'vault-wall', 2000), { ...opening('a', 'vault-wall', 1300), state: 'open' }]
    view.walls[1].blocksSight = false
    const result = buildUvttDocument(view, { gridSizeMm: 1000, pixelsPerGrid: 120 })
    expect(result.resolution.pixels_per_grid).toBe(120)
    expect(result.portals).toHaveLength(3)
    expect(result.portals[1]).toMatchObject({ closed: false, rotation: Math.atan2(4, 3) })
    expect(result.line_of_sight).toHaveLength(2)
    expect(result.line_of_sight[0][0]).toEqual({ x: 0, y: 4 })
    expect(result.line_of_sight[0][1].x).toBeCloseTo(0.48)
    expect(result.line_of_sight[1][0].x).toBeCloseTo(1.5)
    expect(result.line_of_sight[1][1]).toEqual({ x: 3, y: 8 })
  })

  it('exports metre-space geometry and strips hidden entities and editor metadata from the player 3D bundle', async () => {
    const view = filterWorldForAudience(sampleWorld(), 'player')
    const bundle = buildScene3DBundle(view)
    expect(bundle).toMatchObject({
      format: 'sceneweave-3d-bundle', version: 1, units: 'm', floor: { elevation: 1.2 },
      bounds: { x: -2, y: 1.2, z: 3, width: 8, depth: 6 },
      buildings: [{ roomIds: ['hall'], roof: { overhang: 0.25, ridgeAxis: 'z' } }],
      props: [{ id: 'hall-lantern', position: { x: 0, y: 1.45, z: 5 }, size: { x: 0.26, y: 0.48, z: 0.3 },
        yawRadians: -Math.PI / 2, scale: 1.25, glow: { radius: 2 } }],
      lights: [{ id: 'entry-light', position: { x: -1, y: 2.1, z: 5 }, radius: 1.5 }],
      terrainAreas: [{ kind: 'water', polygon: [{ x: 4, y: 0.67, z: 3 }, { x: 6, y: 0.67, z: 3 }, { x: 6, y: 0.67, z: 9 }] }],
      paths: [{ kind: 'bridge', width: 0.9, centerline: [{ x: 3, y: 1.4, z: 6 }, { x: 5, y: 1.4, z: 6 }] }],
    })
    expect(bundle.rooms[0].polygon[0]).toEqual({ x: -2, y: 1.2, z: 3 })
    expect(bundle.walls[1].openings).toMatchObject([{ id: 'hall-door', position: { x: -0.5, y: 1.2, z: 3 }, width: 1 }])
    expect(bundle.privacyMasks).toHaveLength(1)
    expect(Object.keys(bundle.assets)).toEqual(['fresco', 'models/lantern'])
    const exported = await createScene3DJsonExporter().exportView(view)
    expect(exported).toMatchObject({ filename: `${view.name}.scene3d.json`, mimeType: 'application/json', data: JSON.stringify(bundle) })
    const json = String(exported.data)
    for (const secret of ['secret-vault', 'secret-door', 'vault-altar', 'vault-light', 'vault-texture', 'vault-note', 'editor-']) {
      expect(json).not.toContain(secret)
    }
  })

  it('centres compact Echois placements, preserves presets, and measures their exact UTF-8 size', () => {
    const view = filterWorldForAudience(sampleWorld(), 'player')
    const result = buildEchoisBlueprint(view)
    expect(result.blueprint).toEqual({
      schemaVersion: 2, name: view.name, environment: { timeOfDay: 'dusk', weather: 'fog' },
      structures: [{ t: 'building', x: -2, z: -1, r: 0, s: 4 }, { t: 'room', x: -2, z: -1, r: 0, s: 4 }],
      customProps: [{ t: 'lantern', x: -2, z: -1, r: 90, s: 1.25 }],
    })
    expect(JSON.parse(result.json)).toEqual(result.blueprint)
    expect(result.byteLength).toBe(new TextEncoder().encode(result.json).length)
    expect(result.byteLength).toBeGreaterThan(result.json.length)
    expect(result).toMatchObject({ fitsSingleVarBudget: true, warnings: [] })
  })

  it('summarizes signed heightfield runs at the floor datum without serializing the grid', () => {
    const view = filterWorldForAudience(sampleWorld(), 'player')
    view.floor.heightfield = { originMm: { x: 0, y: 0 }, cellSizeMm: 500, cols: 257, rows: 257,
      rleMm: [1, -480, 257 * 257 - 1, 2300] }
    const result = buildEchoisBlueprint(view)
    expect(JSON.parse(result.json).terrain).toEqual({ stageMode: 'plinth', minElevationMm: 720, maxElevationMm: 3500, hasHeightfield: true })
    expect(result.json).not.toMatch(/rleMm|originMm/)
    expect(result.fitsSingleVarBudget).toBe(true)
    view.floor.heightfield.rleMm = [257 * 257, 0]
    expect(buildEchoisBlueprint(view).blueprint.terrain).toBeUndefined()
    view.environment.stageMode = 'landscape'
    expect(buildEchoisBlueprint(view).blueprint.terrain).toEqual({ stageMode: 'landscape', minElevationMm: 1200, maxElevationMm: 1200, hasHeightfield: true })
    delete view.floor.heightfield
    expect(buildEchoisBlueprint(view).blueprint.terrain?.hasHeightfield).toBe(false)
    view.name += 'a'.repeat(1950 - buildEchoisBlueprint(view).byteLength)
    expect(buildEchoisBlueprint(view)).toMatchObject({ byteLength: 1950, fitsSingleVarBudget: true })
    view.name += '山'
    expect(buildEchoisBlueprint(view)).toMatchObject({ byteLength: 1953, fitsSingleVarBudget: false, warnings: [expect.stringContaining('1,950')] })
  })

  it('clamps Echois coordinates and passes Chinese budget guidance through the plugin', async () => {
    const view = filterWorldForAudience(sampleWorld(), 'player')
    view.boundsMm = { x: -20000, y: -25000, width: 45000, height: 50000 }
    const prop = view.props[0]
    view.props = Array.from({ length: 50 }, (_, index) => ({ ...prop, id: `lantern-${index}`, positionMm: { x: 30000, y: -25000 } }))
    const result = buildEchoisBlueprint(view)
    expect(result.blueprint.customProps[0]).toMatchObject({ x: 18, z: -18 })
    expect(result.byteLength).toBe(new TextEncoder().encode(result.json).length)
    expect(result.byteLength).toBeGreaterThan(1950)
    expect(result.fitsSingleVarBudget).toBe(false)
    expect(result.warnings).toEqual([expect.stringContaining('36×36'), expect.stringContaining('多槽位')])
    expect(await createEchoisBlueprintExporter().exportView(view)).toMatchObject({ data: result.json, warnings: result.warnings })

    view.props = []
    view.name = ''
    const nameSize = 1950 - buildEchoisBlueprint(view).byteLength
    view.name = 'a'.repeat(nameSize)
    expect(buildEchoisBlueprint(view)).toMatchObject({ byteLength: 1950, fitsSingleVarBudget: true })
    view.name += 'a'
    expect(buildEchoisBlueprint(view)).toMatchObject({ byteLength: 1951, fitsSingleVarBudget: false })
  })

  it('preserves the shipped ruins project through the archive and exports its player view', () => {
    const bytes = readFileSync(new URL('../../../public/assets/home-scenes/projects/ruins.sceneweave2.zip', import.meta.url))
    const native = importProjectArchiveV2(bytes)
    const doc = importProjectArchiveV2(exportProjectArchiveV2(native))
    expect(doc).toEqual(native)
    expect(Object.values(doc.assets).some(asset => asset.dataUrl?.startsWith('data:image/png;base64,'))).toBe(true)
    const gm = filterWorldForAudience(doc, 'gm')
    const player = filterWorldForAudience(doc, 'player')
    const vault = gm.rooms.find(room => room.visibility === 'gm')!
    const secretWall = gm.walls.find(wall => wall.openings.some(door => door.secret))!
    const [door] = secretWall.openings.filter(opening => opening.secret && !opening.revealed)
    const playerBundle = buildScene3DBundle(player)
    expect(playerBundle.rooms.map(room => room.id)).not.toContain(vault.id)
    expect(playerBundle.walls.flatMap(wall => wall.openings.map(opening => opening.id))).not.toContain(door.id)
    expect(playerBundle.privacyMasks.length).toBeGreaterThan(0)
    expect(buildUvttDocument(player).portals.length).toBeLessThan(buildUvttDocument(gm).portals.length)
    expect(buildUvttDocument(player).lights.length).toBeLessThan(buildUvttDocument(gm).lights.length)
    expect(buildEchoisBlueprint(player).blueprint.customProps.length).toBeLessThan(buildEchoisBlueprint(gm).blueprint.customProps.length)
  })
})

describe('v2 exporter plugins', () => {
  it('registers plugins and passes the same audience view to the output hooks', async () => {
    const view = filterWorldForAudience(sampleWorld(), 'player')
    const registry = new PackRegistry()
    const getImagePngBase64 = vi.fn(async () => pngBase64)
    const getSceneRoot = vi.fn(() => null)
    registerDefaultExporters(registry, { getImagePngBase64, getSceneRoot })
    expect(registry.listExporters().map(plugin => [plugin.id, plugin.extension])).toEqual([
      ['uvtt', '.dd2vtt'], ['scene3d-json', '.scene3d.json'], ['glb', '.glb'], ['echois-blueprint', '.echois.json'],
    ])
    const uvtt = await registry.getExporter('uvtt')!.exportView(view)
    expect(uvtt.filename).toBe(`${view.name}.dd2vtt`)
    expect(JSON.parse(String(uvtt.data)).image).toBe(pngBase64)
    expect(getImagePngBase64).toHaveBeenCalledWith(view)
    await expect(registry.getExporter('glb')!.exportView(view)).rejects.toThrow(/scene root/i)
    expect(getSceneRoot).toHaveBeenCalledWith(view)
  })

  it('registers the exporters that can run without rendering hooks', async () => {
    const registry = new PackRegistry()
    registerDefaultExporters(registry)
    expect(registry.listExporters().map(plugin => plugin.id)).toEqual(['uvtt', 'scene3d-json', 'echois-blueprint'])
    const view = filterWorldForAudience(sampleWorld(), 'player')
    const result = await registry.getExporter('uvtt')!.exportView(view)
    expect(JSON.parse(String(result.data)).image).toBe('')
  })

  it('writes GLB geometry and materials while leaving the live group and helpers intact', async () => {
    // Three uses FileReader for its binary writer, so supply its Blob-backed API in Node.
    vi.stubGlobal('FileReader', class {
      result: ArrayBuffer | null = null
      onloadend?: () => void
      readAsArrayBuffer(blob: Blob) {
        void blob.arrayBuffer().then(result => {
          this.result = result
          this.onloadend?.()
        })
      }
    })
    const group = new Group()
    const geometry = new BoxGeometry()
    const material = new MeshStandardMaterial({ color: '#663311' })
    const mesh = new Mesh(geometry, material)
    mesh.name = 'kept mesh'
    mesh.userData = { editor: 'discarded metadata' }
    mesh.position.x = 2
    const hidden = new Mesh(geometry, material)
    hidden.name = 'hidden mesh'
    hidden.visible = false
    const light = new PointLight()
    light.name = 'preview light'
    const sky = new Mesh(geometry, new ShaderMaterial())
    sky.name = 'sky-dome'
    const lamp = new Mesh(geometry, material)
    lamp.name = 'gm-light-proxy'
    lamp.userData.lightProxy = true
    const plume = new Mesh(geometry, material)
    plume.name = 'air-source'
    plume.userData.exportExclude = true
    const outline = new Mesh(geometry, material)
    outline.name = 'editor-outline'
    outline.userData.viewportOnly = true
    group.add(mesh, hidden, light, sky, lamp, plume, outline)

    const glb = await exportThreeGroupToGlb(group)
    const header = new DataView(glb.buffer, glb.byteOffset, glb.byteLength)
    expect(header.getUint32(0, true)).toBe(0x46546c67)
    expect(header.getUint32(4, true)).toBe(2)
    expect(header.getUint32(8, true)).toBe(glb.byteLength)
    const json = new TextDecoder().decode(glb.subarray(20, 20 + header.getUint32(12, true)))
    const scene = JSON.parse(json)
    expect(scene).toMatchObject({ nodes: [{ children: [1] }, { name: 'kept mesh', mesh: 0 }], meshes: [{}], materials: [{}] })
    expect(scene.nodes[1].matrix[12]).toBe(2)
    expect(json).not.toMatch(/hidden mesh|preview light|sky-dome|discarded metadata|gm-light-proxy|air-source|editor-outline/)
    expect(group.children).toEqual([mesh, hidden, light, sky, lamp, plume, outline])
    expect(mesh.userData).toEqual({ editor: 'discarded metadata' })
    const view = filterWorldForAudience(sampleWorld(), 'player')
    expect(await createGlbExporter(() => group).exportView(view)).toMatchObject({
      filename: `${view.name}.glb`, mimeType: 'model/gltf-binary', data: glb,
    })

    const water = new Mesh(geometry.clone(), new MeshStandardMaterial({ vertexColors: true }))
    water.name = 'water-surface'
    water.userData.fluidAreaId = 'gm-only-id'
    const count = water.geometry.attributes.position.count
    water.geometry.setAttribute('color', new Float32BufferAttribute(new Float32Array(3 * count).fill(0.4), 3))
    water.geometry.setAttribute('fluidControl', new Float32BufferAttribute(new Float32Array(4 * count), 4))
    water.geometry.setAttribute('fluidFlow', new Float32BufferAttribute(new Float32Array(4 * count), 4))
    const extension = water.clone()
    extension.name = 'distant-stream'
    extension.geometry = water.geometry.clone()
    extension.geometry.setAttribute('fluidOutdoor', new Float32BufferAttribute(new Float32Array(count), 1))
    const shoulder = new Mesh(geometry.clone(), material)
    shoulder.name = 'road-soft-edges'
    shoulder.geometry.setAttribute('naturalShoulder', new Float32BufferAttribute(new Float32Array(count), 1))
    shoulder.geometry.setAttribute('naturalRoadEdge', new Float32BufferAttribute(new Float32Array(3 * count), 3))
    const rock = new Mesh(geometry, material)
    rock.name = 'river-stone'
    rock.visible = false
    rock.userData.fluidDecoration = true
    group.add(water, extension, shoulder, rock)
    const exported = await exportThreeGroupToGlb(group)
    const text = new TextDecoder().decode(exported.subarray(20, 20 + new DataView(exported.buffer).getUint32(12, true)))
    expect(text).toContain('river-stone')
    expect(text).toContain('COLOR_0')
    expect(text).not.toMatch(/fluidControl|fluidFlow|fluidOutdoor|gm-only-id|fluidDecoration|naturalRoadEdge|naturalShoulder/i)
    const model = JSON.parse(text)
    function attributes(name: string) {
      const node = model.nodes.find((node: { name: string }) => node.name === name)
      return model.meshes[node.mesh].primitives[0].attributes
    }
    for (const name of ['water-surface', 'distant-stream']) {
      expect(attributes(name)).toHaveProperty('COLOR_0')
      expect(attributes(name)).not.toHaveProperty('TEXCOORD_0')
    }
    expect(attributes('road-soft-edges')).toHaveProperty('TEXCOORD_0')
    expect(shoulder.geometry.hasAttribute('naturalShoulder')).toBe(true)
    expect(extension.geometry.hasAttribute('fluidOutdoor')).toBe(true)
    expect(water.geometry.hasAttribute('fluidFlow')).toBe(true)
    expect(water.geometry.hasAttribute('uv')).toBe(true)
    expect(rock.visible).toBe(false)
  })
})
