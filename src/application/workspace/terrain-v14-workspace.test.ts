import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { describe, expect, it } from 'vitest'
import { createShoreBlankDocument } from '../../platform/browser/content/shore-blank.js'
import { appendCanyonDetailArt } from '../../platform/browser/content/canyon-detail-palette.js'
import { appendWholePlantDefinitions } from '../../platform/browser/content/whole-plant-catalog.js'
import { ProjectRepository } from '../../platform/browser/storage/repository.js'
import { requiredBaseMapSelector } from '../../shared/ai/protocol.js'
import { createCompositionContent } from '../../shared/appearance/graph.js'
import { taskBudgetProfile } from '../../shared/budget/task-budget.js'
import { applyCommands } from '../../shared/commands/commands.js'
import { inspectDependencies } from '../../shared/geometry/dependencies.js'
import { terrainPoints } from '../../shared/geometry/geometry.js'
import { reliefBounds } from '../../shared/geometry/terrain-relief.js'
import { parseMapGenerate } from '../../shared/generation/map-authoring.js'
import { CANVAS_GROUND_PRIORITY, canvasGroundId } from '../../shared/model/canvas-ground.js'
import type { SceneDocument } from '../../shared/model/scene.js'
import { pathEndPosition } from '../../shared/path-assembly/bridge-link-geometry.js'
import { sha256Bytes } from '../../shared/project/binary.js'
import { exportProject, importProject } from '../../shared/project/file.js'
import { CANYON_DETAIL_FINISH } from '../../shared/terrain-generation/recipe-capabilities.js'
import { createMemoryResources } from '../../shared/project/resources.js'
import { defaultTerrainAlgorithmVersion, prepareBaseMapRequestV3, executeBaseMapRequestV3 } from '../../shared/terrain-generation/base-map-v3.js'
import { getLegacyGeneration } from '../../shared/terrain-generation/composition-contracts.js'
import { naturalGenerationRecipeSchema } from '../../shared/terrain-generation/contracts.js'
import { isInlandRiverBank } from '../../shared/terrain-generation/surroundings.js'
import { offsetTerrainGuide, type TerrainGuide } from '../../shared/terrain-generation/terrain-guide.js'
import { cloneJson, encodeUtf8 } from '../../shared/validation/json.js'
import { visualBase } from '../../shared/visual/base.js'
import { CANYON_MATERIAL_IDS, CANYON_PLANT_DEFINITION_IDS } from '../../shared/visual/canyon-detail-art.js'
import { fromBundle, toBundle } from './project.js'
import { prepareCanvasGeneration } from './canvas-generation.js'
import { checkMapHeights, prepareMapOperations } from './map-authoring.js'
import { prepareTerrainProject } from './terrain.js'
import { NOW, pixelPng, runtime, validation } from './test-fixtures.js'
import { Workspace } from './workspace.js'

const dims = { widthMm: 24000, heightMm: 24000 }
const profile = taskBudgetProfile('standard')
const guide: TerrainGuide = {
  woodland: { boundaryMm: [{ x: 1800, y: 1700 }, { x: 10100, y: 1700 }, { x: 10100, y: 21500 }, { x: 1800, y: 21500 }] },
}

function shore(dimensions: typeof dims, stone = false): SceneDocument {
  return createShoreBlankDocument('island', { ...dimensions, sceneId: runtime.ids.nextId(), now: NOW, title: '河谷回归',
    preset: 'narrative', gridVisible: false }, false, false, stone && 'naturalStone')
}

async function projectFromScene(document: SceneDocument) {
  const bytes = pixelPng([74, 108, 61, 255]), sha256 = sha256Bytes(bytes)
  const text = 'Sceneweave terrain transaction regression fixture', licenseHash = sha256Bytes(encodeUtf8(text))
  for (const record of Object.values(document.assets)) Object.assign(record, { sha256, pixelWidth: 1, pixelHeight: 1 })
  const content = createCompositionContent(document, runtime)
  return fromBundle({ project: { format: 'sceneweave-complete-project', schemaVersion: 1, ...content,
    assets: { [sha256]: { sha256, mimeType: 'image/png', sizeBytes: bytes.length, pixelWidth: 1, pixelHeight: 1 } },
    licenses: { [licenseHash]: { sha256: licenseHash, text } },
    licenseBindings: inspectDependencies(document).subjects.map(subject => ({ ...subject, embedding: 'allowed' as const, licensePath: `licenses/${licenseHash}.txt` })),
    authoringSources: {} }, resources: createMemoryResources(new Map([[sha256, bytes]])) }, validation)
}

describe('default inland terrain in the workspace', () => {
  it('takes the river sunlight into the first full-floor candidate and respects existing floor light', async () => {
    const source = shore(dims, true)
    const { project: river } = await prepareTerrainProject(await projectFromScene(source), {
      sceneId: source.sceneId, kind: 'river', seed: 'terrain-v1-0', algorithmVersion: 14, budgetProfileId: profile.profileId,
      quality: 'standard', finish: CANYON_DETAIL_FINISH, ...dims,
    }, { runtime, validation, budget: profile })
    const { id: floorId, environment } = Object.values(river.document.floors)[0], layerId = 'visual-layer-ground'
    expect(environment).toMatchObject({ lightDirectionDeg: 22, directionalLight: { kind: 'sun', elevationDeg: 39 } })
    const blank = applyCommands(shore(dims), [{ type: 'createTerrainArea', id: canvasGroundId(floorId), floorId, layerId,
      boundaryMm: [{ x: 0, y: 0 }, { x: 24000, y: 0 }, { x: 24000, y: 24000 }, { x: 0, y: 24000 }],
      coveragePriority: CANVAS_GROUND_PRIORITY }], runtime)
    const current = await projectFromScene(blank)
    const target = { floorId, layerId, boundsMm: current.document.floors[floorId].boundsMm }
    expect(current.document.floors[floorId].environment).toBeUndefined()
    const inserted = await prepareCanvasGeneration(current, river, target, { runtime, validation, profile })
    expect(inserted.document.floors[floorId].environment).toEqual(environment)
    expect(current.document.floors[floorId].environment).toBeUndefined()

    const manual = { ...environment!, lightDirectionDeg: 187 }
    const illuminated = await projectFromScene(applyCommands(blank, [{ type: 'setFloorEnvironment', id: floorId, environment: manual }], runtime))
    const protectedFloor = await prepareCanvasGeneration(illuminated, river, target, { runtime, validation, profile })
    expect(protectedFloor.document.floors[floorId].environment).toEqual(manual)
  }, 15000)

  it('reports observational elevations without pinning the generated landform', async () => {
    const base = await projectFromScene(shore(dims)), floor = Object.values(base.document.floors)[0]
    const check = { id: 'ridge-rise', low: { x: 3000, y: 3000 }, high: { x: 12000, y: 11000 }, minRiseMm: 4000, required: false }
    const request = parseMapGenerate({ title: '岩坡测绘', operations: [
      { kind: 'terrain', id: 'plain', material: 'grass', boundary: [{ x: 0, y: 0 }, { x: 24000, y: 0 }, { x: 24000, y: 24000 }, { x: 0, y: 24000 }] },
      { kind: 'terrain', id: 'ridge', material: 'rock', elevationMm: 4600, priority: 2, form: 'natural',
        boundary: [{ x: 4400, y: 4200 }, { x: 20200, y: 4600 }, { x: 19200, y: 19400 }, { x: 5100, y: 20000 }] },
    ], heightChecks: [check] })
    const compile = async (input: typeof request) => (await prepareMapOperations(base, floor, input,
      { runtime, validation, budget: profile, landscapeSeed: 'observation' })).project.document
    const observed = await compile(request), control = await compile({ ...request, heightChecks: [] })
    expect(observed.terrainAreas.ridge).toEqual(control.terrainAreas.ridge)
    const reading = checkMapHeights(observed, floor, request)[0]
    expect(reading).toEqual(checkMapHeights(control, floor, request)[0])
    expect(reading).toMatchObject({ required: false, ok: true })
    expect(reading.highElevationMm).toBeGreaterThan(4600)
  })

  it.each([undefined, CANYON_DETAIL_FINISH])('reopens an offset guided valley (%s) and preserves manual and locked work during a river-bend edit', async finish => {
    const repo = new ProjectRepository({ name: `inland-default-${crypto.randomUUID()}`, runtime, validation })
    const workspace = new Workspace(repo, { runtime, validation })
    try {
      await workspace.adoptNew(await projectFromScene(shore({ widthMm: 36000, heightMm: 32000 })))
      const blank = appendWholePlantDefinitions(shore(dims, true),
        new Set(finish ? ['fern-full-crown'] : ['pine-branched', 'oak-spreading', 'hazel-bush', 'fern-full-crown']))
      if (finish) appendCanyonDetailArt(blank)
      const base = await projectFromScene(blank)
      const kind = 'river'
      const current = workspace.getDocument()!, floorId = Object.keys(current.floors)[0]
      const request = prepareBaseMapRequestV3({ requestId: 'river', flowId: 'river-flow', workspaceSceneId: current.sceneId,
        checkpoint: workspace.checkpoint(), operationEpoch: 1, profile, base: base.document,
        generation: { kind: 'terrain', input: { sceneId: base.document.sceneId, kind, seed: 'terrain-v1-0',
          algorithmVersion: defaultTerrainAlgorithmVersion(kind), budgetProfileId: profile.profileId, quality: 'standard', ...dims, guide,
          ...(finish && { finish }) } } })
      expect(requiredBaseMapSelector(request.generation)).toBe(finish ? 'terrain-scene-v14-canyon-detail-v1' : 'terrain-scene-v14')
      const response = executeBaseMapRequestV3(request)
      const preview = await workspace.previewBaseMapGeneration(base, request, response)
      if (finish) {
        expect(response.result).toMatchObject({ kind: 'terrain' })
        if (response.result.kind !== 'terrain') throw new Error('Expected a terrain result')
        expect(response.result.terrain.document.floors['visual-floor'].environment).toBeUndefined()
        expect(preview.project.document.floors['visual-floor'].environment?.directionalLight?.kind).toBe('sun')
      }
      const offset = { x: 6000, y: 3200 }
      const placed = await workspace.previewCanvasGeneration(preview, { floorId, layerId: 'visual-layer-ground',
        boundsMm: { ...offset, width: dims.widthMm, height: dims.heightMm } })
      await workspace.adoptPreview(placed)
      workspace.releaseCanvasGenerationSource(preview)
      await workspace.flush()

      const imported = await importProject(await exportProject(toBundle(workspace.getState().project!), validation), validation)
      await workspace.openPersisted(await fromBundle(imported, validation))
      const scene = imported.project.document
      expect(scene.floors[floorId].environment).toEqual(current.floors[floorId].environment)
      const recipe = Object.values(getLegacyGeneration(scene)!.recipes).find(row => row.algorithmVersion === 14)!
      expect(recipe.parameters).toMatchObject({ terrainKind: 'river', guide: offsetTerrainGuide(guide, offset) })
      if (finish) {
        expect(recipe.parameters).toMatchObject({ finish })
        expect(recipe.materials).toContainEqual({ role: 'path', ref: { id: CANYON_MATERIAL_IDS.trail, version: 1 } })
        expect(recipe.props.some(row => row.role === 'tree' && Object.values(CANYON_PLANT_DEFINITION_IDS).some(id => id === row.ref.id))).toBe(true)
        expect(Object.values(scene.terrainAreas).some(area => area.reliefFinish === 'canyon-strata-v1')).toBe(true)
        const flights = Object.values(scene.terrainConnections).filter(connection => connection.kind === 'stairs')
        expect(flights).toHaveLength(2)
        for (const flight of flights) {
          expect(flight.route?.renderProfile).toBe('naturalRockSteps10')
          const upper = scene.terrainAreas[flight.to.surfaceRef.id]
          expect(upper.reliefFinish).toBe('canyon-strata-v1')
          expect(flight.surfaceStyle?.base.materialRef).toEqual(upper.surfaceStyle?.base.materialRef)
        }
        const water = Object.values(scene.terrainAreas).filter(area => area.waterSurface)
          .sort((a, b) => a.groundElevationMm - b.groundElevationMm)
        expect(water).toHaveLength(4)
        expect(water.every(area => area.waterSurface?.flow === 'mountain-stream-v2')).toBe(true)
        expect(water[0].groundElevationMm).toBe(water[1].groundElevationMm)
        const [pool, outlet] = water.slice(0, 2).map(terrainPoints)
        const pointKey = ({ x, y }: { x: number; y: number }) => `${x},${y}`
        const sides = (ring: typeof pool) => ring.map((point, i) => [pointKey(point), pointKey(ring[(i + 1) % ring.length])].sort().join('/'))
        const outletSides = new Set(sides(outlet))
        expect(sides(pool).some(side => outletSides.has(side))).toBe(true)
        expect(naturalGenerationRecipeSchema.safeParse({ ...recipe, parameters: { ...recipe.parameters, terrainKind: 'forest' } }).success).toBe(false)
      } else {
        expect(recipe.parameters).not.toHaveProperty('finish')
        expect(Object.values(scene.terrainAreas).flatMap(area => area.waterSurface ? [area.waterSurface.flow] : []))
          .toEqual(['mountain-stream', 'mountain-stream', 'mountain-stream'])
        expect(recipe.props).toEqual(expect.arrayContaining([
          { role: 'tree', ref: { id: 'whole-plants-v1-prop-oak-spreading', version: 1 } },
          { role: 'tree', ref: { id: 'whole-plants-v1-prop-pine-branched', version: 1 } },
          { role: 'shrub', ref: { id: 'whole-plants-v1-prop-hazel-bush', version: 1 } },
          { role: 'shrub', ref: { id: 'whole-plants-v1-prop-fern-full-crown', version: 1 } },
          expect.objectContaining({ role: 'debris' }),
        ]))
      }
      expect(naturalGenerationRecipeSchema.safeParse({ ...recipe, algorithmVersion: 8, recipeVersion: 8 }).success).toBe(false)
      expect(naturalGenerationRecipeSchema.safeParse({ ...recipe, parameters: { ...recipe.parameters, terrainKind: 'coast' } }).success).toBe(false)
      const ring = guide.woodland!.boundaryMm
      const crossedGuide = { woodland: { boundaryMm: [ring[0], ring[2], ring[1], ring[3]] } }
      expect(naturalGenerationRecipeSchema.safeParse({ ...recipe, parameters: { ...recipe.parameters, guide: crossedGuide } }).success).toBe(false)
      const bridge = Object.values(scene.paths).find(path => path.assembly?.bridge)!
      expect(bridge.assembly!.bridge!.deckAppearance).toBe(finish ? 'rough-boards-v2' : 'rough-boards-v1')
      const links = Object.values(bridge.assembly!.bridge!.roadLinks!)
      expect(links).toHaveLength(2)
      for (const link of links) expect(link!.restMm).toEqual(pathEndPosition(scene.paths[link!.pathId], link!.end))

      const bank = Object.values(visualBase(scene)!.boundaries).find(boundary => isInlandRiverBank(scene, boundary))!
      expect(bank).toBeDefined()
      if (bank.binding.kind !== 'terrain') throw new Error('River bank requires a shared terrain curve')
      const boundary = cloneJson(bank)
      const sites = boundary.segments.map(segment => {
        const { x, y, width, height } = reliefBounds([segment.start, segment.control1, segment.control2, segment.end])
        const nearby = Object.values(scene.props).filter(({ positionMm: p }) => p.x >= x - 3200 && p.x <= x + width + 3200
          && p.y >= y - 3200 && p.y <= y + height + 3200)
        return { segment, nearby }
      }).sort((a, b) => b.nearby.length - a.nearby.length)
      const { segment, nearby } = sites[0]
      expect(nearby.length).toBeGreaterThanOrEqual(3)
      const [moved, locked] = nearby
      await workspace.updateProp(moved.id, { positionMm: { ...moved.positionMm, x: moved.positionMm.x + 10 } })
      await workspace.execute([{ type: 'setEditLock', kind: 'prop', id: locked.id, locked: true }])
      await workspace.flush()
      const before = workspace.getDocument()!
      segment.control1.x += 220
      segment.control2.x += 220
      const edit = { kind: 'contour' as const, sceneId: before.sceneId, operationId: 'river-bend', floorId,
        scopeMm: before.exportBoundsMm, linkMode: 'scenery' as const, boundary }
      const adjusted = await workspace.previewTerrainEdit(edit)
      expect(workspace.getDocument()).toBe(before)
      expect(adjusted.document.props[moved.id]).toEqual(before.props[moved.id])
      expect(adjusted.document.props[locked.id]).toEqual(before.props[locked.id])
      expect(adjusted.document.paths).toEqual(before.paths)
      for (const span of bank.binding.sides) {
        expect(adjusted.document.terrainAreas[span.areaId].boundaryMm).not.toEqual(before.terrainAreas[span.areaId].boundaryMm)
      }
      const shifted = Object.values(adjusted.document.props).filter(prop =>
        prop.positionMm.x !== before.props[prop.id].positionMm.x || prop.positionMm.y !== before.props[prop.id].positionMm.y)
      expect(shifted.length).toBeGreaterThan(0)

      const applied = await workspace.adoptTerrainEdit(adjusted)
      await applied.save
      const reopened = (await repo.load(before.sceneId))!.project.document
      expect(visualBase(reopened)!.boundaries[bank.id]).toEqual(boundary)
      expect(reopened.props).toEqual(adjusted.document.props)
      workspace.undo()
      expect(workspace.getDocument()!.revision).toBe(before.revision + 2)
      expect(workspace.getDocument()!.terrainAreas).toEqual(before.terrainAreas)
      expect(workspace.getDocument()!.props).toEqual(before.props)
      await workspace.flush()

      const water = bank.binding.sides.find(side => !!before.terrainAreas[side.areaId].waterSurface)!
      await workspace.execute([{ type: 'setEditLock', kind: 'terrainArea', id: water.areaId, locked: true }])
      await workspace.flush()
      const protectedScene = workspace.getDocument()
      await expect(workspace.previewTerrainEdit({ ...edit, operationId: 'locked-river-bend' })).rejects.toThrow(/锁定/)
      expect(workspace.getDocument()).toBe(protectedScene)
    } finally {
      await workspace.close()
      repo.close()
      await Dexie.delete(repo.database.name)
    }
  }, 60000)
})
