import { readFile } from 'node:fs/promises'
import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { BUILTIN_THEME_PACK_IDS, coreExtensions, ExtensionRegistry, FANTASY_PROP_LABELS,
  generateScatterPointsMm, getPackPropLabel, moodEnvironmentPatch, resolveLookStyle, resolveMood } from '@sceneweave/core'
import { createFluidProfile, geologyForView, prepareSpatialScene } from '@sceneweave/terrain'
import { parsePreviewLookOverride as parseRenderPreviewLook } from '../render/three/a4-contract.js'
import { portalProjection } from '../render/three/portal-scattering.js'
import { sceneEffects } from './scene-effects.js'
import { applyUiTheme, readUiTheme, writeUiTheme } from './ui-theme.js'
import type { CanvasOverlayDrawerV2 } from '@sceneweave/render-canvas2d'
import type { ThreeLayerContextV2, ThreeLayerFactoryV2, ThreeThemePack } from '@sceneweave/render-three'
import { ExtensionSlotRender, ExtensionsTabPanel, StudioExtensionHost, type StudioExtensionManifest,
  type StudioExtensionPlugin, type StudioExtensionSlotContext } from './extension-host.js'
import { preparePlayerPack } from './map-player-pack.js'
import { applyAiPlanToStore } from '../ai/index.js'
import { buildCatalogHouse, generateProceduralWorld } from '../generators/index.js'
import { filterWorldForAudience } from '../core/audience.js'
import { WorldStore } from '../core/commands.js'
import { PackRegistry } from '../core/registry.js'
import { createBlankWorld, createCyberpunkHubStarter } from '../core/starter-scenes.js'
import type { PointMm } from '../core/world.js'
import { buildEchoisBlueprint } from '../exporters/echois-exporter.js'
import { buildScene3DBundle } from '../exporters/scene3d-exporter.js'
import { buildUvttDocument } from '../exporters/uvtt-exporter.js'
import { createCyberpunkIndustrialPack } from '../packs/cyberpunk-industrial/index.js'
import { createFantasyMedievalPack } from '../packs/fantasy-medieval/index.js'
import { exportProjectArchiveV2, importProjectArchiveV2 } from '../storage/project-archive.js'

import { createAssetLibraryStorage, createPropAndAssetsFromPersonalItem, exportAssetLibraryZip, importAssetLibraryZip } from '../storage/asset-library.js'
import { createTemplateLibraryStorage, exportTemplateLibraryZip, extractGroupTemplate, importTemplateLibraryZip, stampTemplateOntoStore } from '../storage/template-library.js'
import { loadShowcase } from './StudioApp.js'
import type { ShowcaseProgress } from './studio-showcases.js'
import { readShowcaseBytes } from './studio-showcases.js'
import { captureAppliedView, getStackedFloorViews, parsePreviewLookOverride, readWorkspaceLayout, withPreviewLook } from './StudioWorkspace.js'
import { prepareOpeningFloatingShells, projectWorkspace, workspaceProjection, workspaceProjectionWithLook, workspacePublicScene } from './spatial-scene.js'
import { CREATION_THEME_LABELS, isCreationThemeId, isKnownStudioPackId, loadThemePacks, STUDIO_PACK_LABELS, WEATHERING_LABELS, WEATHERING_LEVELS } from './pack-registry.js'
import { filterPropCatalog, getPropCatalogItem, PROP_CATALOG, PROP_GROUP_LABELS } from './prop-catalog.js'
import { CatalogPreview } from './CatalogPreview.js'
import { furnitureSets } from './furniture.js'

function rect(left: number, top: number, right: number, bottom: number): PointMm[] {
  return [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]
}

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('Expected an accepted edit or an existing entity')
  return value
}

describe('Studio workspace preferences', () => {
  it('defaults to warm paper and the floating layout, including with unavailable storage', () => {
    const localStorage = { getItem: vi.fn(() => { throw new Error('Storage unavailable') }), setItem: vi.fn(() => { throw new Error('Storage unavailable') }) }
    vi.stubGlobal('window', { localStorage })
    try {
      expect(readUiTheme()).toBe('light')
      expect(readWorkspaceLayout()).toBe('canvas')
      expect(() => writeUiTheme('dark')).not.toThrow()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('persists the UI skin and recognizes explicitly saved docked layouts', () => {
    const entries = new Map<string, string>()
    const root = { dataset: {}, style: {} }
    vi.stubGlobal('window', { localStorage: { getItem: (key: string) => entries.get(key), setItem: (key: string, value: string) => entries.set(key, value) } })
    vi.stubGlobal('document', { documentElement: root })
    try {
      expect(readUiTheme()).toBe('light')
      expect(readWorkspaceLayout()).toBe('canvas')
      writeUiTheme('dark')
      expect(entries.get('sceneweave.v2.ui-theme')).toBe('dark')
      expect(readUiTheme()).toBe('dark')
      applyUiTheme('dark')
      expect(root).toEqual({ dataset: { uiTheme: 'dark' }, style: { colorScheme: 'dark' } })
      writeUiTheme('light')
      expect(readUiTheme()).toBe('light')
      entries.set('sceneweave.v2.ui-theme', 'auto')
      expect(readUiTheme()).toBe('light')
      for (const value of ['canvas', 'professional', 'invalid']) {
        entries.set('sceneweave.v2.workspace-layout', value)
        expect(readWorkspaceLayout()).toBe(value === 'professional' ? 'professional' : 'canvas')
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('Studio atmosphere moods', () => {
  it('switches all four medieval moods and undoes and redoes each preset as a single edit', () => {
    const packId = 'fantasy-medieval'
    const store = new WorldStore(createBlankWorld({ packId }))
    const initial = store.getSnapshot()
    expect(initial.environment.mood).toBeUndefined()
    expect(resolveMood(initial.environment, initial.packId)).toBe('bright')
    const snapshots = [initial]
    const presets = [
      { mood: 'bright', weathering: 'lived-in', timeOfDay: 'noon', weather: 'clear' },
      { mood: 'warm', weathering: 'lived-in', timeOfDay: 'dusk', weather: 'clear' },
      { mood: 'grim', weathering: 'weathered', timeOfDay: 'dusk', weather: 'fog' },
      { mood: 'night', weathering: 'lived-in', timeOfDay: 'night', weather: 'clear' },
    ] as const
    for (const preset of presets) {
      expect(store.setEnvironment(moodEnvironmentPatch(preset.mood, store.getSnapshot().packId))).toBe(true)
      const snapshot = store.getSnapshot()
      expect(snapshot.packId).toBe(packId)
      expect(snapshot.environment).toMatchObject(preset)
      expect(resolveMood(snapshot.environment, snapshot.packId)).toBe(preset.mood)
      snapshots.push(snapshot)
    }

    for (const previous of snapshots.slice(0, -1).reverse()) {
      expect(store.undo()).toBe(true)
      expect(store.getSnapshot()).toEqual(previous)
    }
    expect(store.canUndo()).toBe(false)
    for (const next of snapshots.slice(1)) {
      expect(store.redo()).toBe(true)
      expect(store.getSnapshot()).toEqual(next)
    }
    expect(store.canRedo()).toBe(false)
  })

  it('restores clean daylight when a fairytale scene moves from grim back to bright', () => {
    const packId = 'fairytale-riverside'
    const store = new WorldStore(createBlankWorld({ packId }))
    expect(store.setEnvironment(moodEnvironmentPatch('grim', packId))).toBe(true)
    expect(store.getSnapshot()).toMatchObject({ packId,
      environment: { mood: 'grim', weathering: 'weathered', timeOfDay: 'dusk', weather: 'fog' } })

    expect(store.setEnvironment(moodEnvironmentPatch('bright', packId))).toBe(true)
    const snapshot = store.getSnapshot()
    expect(snapshot).toMatchObject({ packId,
      environment: { mood: 'bright', weathering: 'clean', timeOfDay: 'noon', weather: 'clear' } })
    expect(resolveMood(snapshot.environment, snapshot.packId)).toBe('bright')
  })
})

describe('Studio lighting looks', () => {
  it.each([
    [undefined, undefined],
    ['?look=miniature', 'miniature'],
    ['?look=monumental&clay=0', 'monumental'],
    ['?look=Monumental', undefined],
    ['?look=monumental%20', undefined],
    ['?look=grim', undefined],
    ['?look=monumental&look=miniature', undefined],
    ['?look=monumental&clay=1', undefined],
  ] as const)('resolves preview search %s consistently in Studio and Three', (search, expected) => {
    expect(parsePreviewLookOverride(search)).toBe(expected)
    expect(parseRenderPreviewLook(search)).toBe(expected)
  })

  it('projects the URL preview for 3D without writing the saved look or starting undo history', () => {
    const store = new WorldStore(createBlankWorld())
    const before = store.getSnapshot()
    const preview = withPreviewLook(before, parsePreviewLookOverride('?look=monumental'))
    const { view, scene } = projectWorkspace(preview, 'player', before.floors[0].id, 'world')
    expect(view.environment.lookStyle).toBe('monumental')
    expect(scene?.environment.lookStyle).toBe('monumental')
    expect(scene?.floors.every(floor => floor.environment.lookStyle === 'monumental')).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(before.environment).not.toHaveProperty('lookStyle')
    expect(store.canUndo()).toBe(false)
    expect(withPreviewLook(before, parsePreviewLookOverride('?look=monumental&clay=1'))).toBe(before)
  })

  it('publishes a saved look to both audiences and undoes it in one step', () => {
    const store = new WorldStore(createBlankWorld())
    const before = store.getSnapshot()
    expect(resolveLookStyle(before.environment)).toBe('miniature')
    expect(store.setEnvironment({ lookStyle: 'monumental' })).toBe(true)
    for (const audience of ['gm', 'player'] as const) {
      expect(projectWorkspace(store.getSnapshot(), audience, before.floors[0].id, 'single').view.environment.lookStyle).toBe('monumental')
    }
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(false)
  })
})

describe('Studio 3D projection and capture', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(done => { resolve = done })
    return { promise, resolve }
  }

  function spatialWorkshop() {
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 10000 })
    const floor = doc.floors[0], floorId = floor.id, upper = 'upper-gallery'
    floor.heightfield = { originMm: { x: 0, y: 0 }, cols: 13, rows: 11, cellSizeMm: 1000, rleMm: [143, 4000] }
    doc.floors.push({ ...floor, id: upper, name: 'Gallery', index: 1, terrainDomain: 'none', surfaceHostFloorId: floorId,
      elevationMm: 3000, heightfield: undefined })
    doc.relations = { enabled: false, spatialVersion: 1 }
    doc.rooms = [{ id: 'gm-vault', floorId, name: 'Unlisted vault', purpose: 'hidden', visibility: 'gm',
      polygonMm: rect(1000, 1000, 3000, 3000), elevationMm: 0, floorMaterial: 'stone-floor' }]
    doc.privacyMasks = [{ id: 'gm-cover-name', floorId, polygonMm: rect(8000, 1000, 10000, 3000), preservePublicRooms: false }]
    doc.layers = [{ id: 'switched-off', name: 'Unlit fixtures', visible: false, locked: false, order: 0 }]
    const light = { id: 'visible-light', floorId, visibility: 'public' as const, positionMm: { x: 6000, y: 4000 },
      elevationMm: 2000, intensity: 3, radiusMm: 3000, color: '#ffb35c' }
    doc.lights = [light, { ...light, id: 'gm-only-light', visibility: 'gm' },
      { ...light, id: 'secret-room-light', positionMm: { x: 2200, y: 2200 } },
      { ...light, id: 'covered-light', positionMm: { x: 9000, y: 2000 } },
      { ...light, id: 'layer-hidden-light', layerId: 'switched-off' },
      { ...light, id: 'gallery-light', floorId: upper, elevationMm: 5200 }]
    return { doc, floorId, upper }
  }

  it('supplies an already prepared player scene for visible sources across the GM viewport scopes', () => {
    const { doc, floorId, upper } = spatialWorkshop()
    const publicScene = required(workspacePublicScene(doc, 'gm', true, []))
    expect(publicScene.audience).toBe('player')
    expect(prepareSpatialScene(publicScene)).toBe(publicScene)
    expect(publicScene.privacyVolumes).toHaveLength(2)
    expect(publicScene.floors.map(view => view.privacyMasks.length)).toEqual([2, 0])
    expect(publicScene.floors.map(view => view.lights.map(light => light.id))).toEqual([['visible-light'], ['gallery-light']])
    expect(JSON.stringify(publicScene)).not.toMatch(/gm-vault|Unlisted vault|gm-cover-name|gm-only-light|secret-room-light|layer-hidden-light|covered-light/)
    for (const composition of ['single', 'world'] as const) {
      const project = workspaceProjection(doc, 'gm', composition, ['privacyMasks'])
      for (const floor of [floorId, upper]) {
        const { view, scene } = project(floor)
        expect(portalProjection(view, { publicScene, spatial: { scene: required(scene), composition } })).toBe(publicScene)
      }
    }
    const dark = required(workspacePublicScene(doc, 'gm', true, ['lights']))
    expect(dark.floors.flatMap(view => view.lights)).toEqual([])
    expect(dark.privacyVolumes).toEqual(publicScene.privacyVolumes)
    expect(required(workspacePublicScene(doc, 'gm', true, ['privacyMasks'])).privacyVolumes).toEqual([])
    expect(workspacePublicScene(doc, 'player', true, [])).toBeUndefined()
    expect(workspacePublicScene(doc, 'gm', false, [])).toBeUndefined()
  })

  it('reuses scene and floor objects within each look and shares prepared geology across looks', () => {
    const { doc, floorId, upper } = spatialWorkshop()
    const base = vi.fn(workspaceProjection(doc, 'gm', 'world'))
    const project = workspaceProjectionWithLook(base)
    const miniature = project(floorId, undefined)
    const monumental = project(floorId, 'monumental')
    const gallery = project(upper, 'monumental')
    const scene = required(monumental.scene)
    expect(scene.environment.lookStyle).toBe('monumental')
    expect(scene.floors).toEqual([monumental.view, gallery.view])
    expect(gallery.scene).toBe(scene)
    expect(scene.floors[0]).toBe(monumental.view)
    expect(scene.floors[1]).toBe(gallery.view)
    expect(monumental.view.floor).toBe(miniature.view.floor)
    expect(geologyForView(monumental.view)).toBe(geologyForView(miniature.view))
    expect(geologyForView(gallery.view)).toBe(geologyForView(project(upper, undefined).view))
    for (let i = 0; i < 30; i++) {
      expect(project(floorId, undefined)).toBe(miniature)
      expect(project(floorId, 'monumental')).toBe(monumental)
      expect(project(upper, 'monumental')).toBe(gallery)
    }
    expect(base.mock.calls).toEqual([[floorId], [upper]])
  })

  it('restores a newly migrated auto shell in one undo and preserves an authored legacy shell', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 18000, heightMm: 16000 }))
    const floorId = required(store.addFloor({ name: 'Islands', elevationMm: 16000 }))
    const area = { floorId, kind: 'ground' as const, material: 'ground-rock' as const, visibility: 'public' as const,
      elevationMm: 16000, priority: 0 }
    const implicit = required(store.addTerrainArea({ ...area, polygonMm: rect(1500, 2000, 7600, 11000),
      groundSupport: { mode: 'auto', depthMm: 4500 } }))
    const legacy = required(store.addTerrainArea({ ...area, polygonMm: rect(10000, 2000, 16500, 11000),
      groundSupport: { mode: 'auto', shell: 'legacy', depthMm: 4500 } }))
    const { next, restoredGeometry } = prepareOpeningFloatingShells(store.getSnapshot())
    const reopened = new WorldStore(next, { restoredGeometry: required(restoredGeometry) })
    const shells = () => [implicit, legacy].map(id => reopened.getSnapshot().terrainAreas.find(item => item.id === id)?.groundSupport)
    expect(shells()).toMatchObject([{ shell: 'contour' }, { shell: 'legacy' }])
    expect(reopened.undo()).toBe(true)
    expect(shells()).toMatchObject([{ shell: 'legacy' }, { shell: 'legacy' }])
    expect(reopened.canUndo()).toBe(false)
    expect(reopened.redo()).toBe(true)
    expect(shells()).toMatchObject([{ shell: 'contour' }, { shell: 'legacy' }])
  })

  it('lets the requested viewport settle, then captures only once its assets and revision are current', async () => {
    const view = projectWorkspace(createBlankWorld(), 'player', 'ground', 'world').view
    const applied = { view }
    let revision = 0
    const engine = { awaitReadyForCapture: vi.fn(async () => { revision = 1 }), getViewportRevision: () => revision }
    const assetWait = deferred<boolean>()
    const started = deferred<void>()
    const capture = vi.fn(() => 'player frame')
    const pending = captureAppliedView(view, 'player', () => applied, engine, () => {
      started.resolve()
      return assetWait.promise
    }, capture)
    await started.promise
    expect(engine.awaitReadyForCapture).toHaveBeenCalledOnce()
    expect(capture).not.toHaveBeenCalled()
    assetWait.resolve(true)
    await expect(pending).resolves.toBe('player frame')
    expect(engine.awaitReadyForCapture).toHaveBeenCalledTimes(2)
    expect(capture).toHaveBeenCalledOnce()
  })

  it('rejects a request with the wrong audience before starting viewport work', async () => {
    const view = projectWorkspace(createBlankWorld(), 'gm', 'ground', 'world').view
    const engine = { awaitReadyForCapture: vi.fn(), getViewportRevision: () => 0 }
    const capture = vi.fn()
    await expect(captureAppliedView(view, 'player', () => ({ view }), engine, vi.fn(), capture)).resolves.toBeNull()
    expect(engine.awaitReadyForCapture).not.toHaveBeenCalled()
    expect(capture).not.toHaveBeenCalled()
  })

  it.each(['audience', 'floor', 'applied view'] as const)('rejects a pending capture after the %s changes', async changed => {
    const { doc, floorId, upper } = spatialWorkshop()
    const view = projectWorkspace(doc, 'gm', floorId, 'world').view
    let applied = { view }
    const engine = { awaitReadyForCapture: vi.fn(async () => {}), getViewportRevision: () => 4 }
    const capture = vi.fn()
    const loading = deferred<void>()
    const started = deferred<void>()
    const pending = captureAppliedView(view, 'gm', () => applied, engine, async cancelled => {
      started.resolve()
      await loading.promise
      expect(cancelled()).toBe(true)
      return true
    }, capture)
    await started.promise
    applied = { view: changed === 'audience' ? projectWorkspace(doc, 'player', floorId, 'world').view
      : changed === 'floor' ? projectWorkspace(doc, 'gm', upper, 'world').view : view }
    loading.resolve()
    await expect(pending).resolves.toBeNull()
    expect(capture).not.toHaveBeenCalled()
  })

  it('discards an offscreen result after the viewport revision changes during capture', async () => {
    const { doc, floorId } = spatialWorkshop()
    const view = projectWorkspace(doc, 'player', floorId, 'world').view
    const applied = { view }
    let revision = 4
    const engine = { awaitReadyForCapture: vi.fn(async () => {}), getViewportRevision: () => revision }
    const started = deferred<void>()
    const image = deferred<string>()
    const pending = captureAppliedView(view, 'player', () => applied, engine, async () => true, () => {
      started.resolve()
      return image.promise
    })
    await started.promise
    revision++
    image.resolve('stale frame')
    await expect(pending).resolves.toBeNull()
  })

  it('rejects a renderer revision change during the final readiness wait', async () => {
    const view = projectWorkspace(createBlankWorld(), 'player', 'ground', 'world').view
    const applied = { view }
    let revision = 1
    const engine = { awaitReadyForCapture: vi.fn<() => Promise<void>>().mockResolvedValueOnce(undefined)
      .mockImplementationOnce(async () => { revision++ }), getViewportRevision: () => revision }
    const capture = vi.fn()
    await expect(captureAppliedView(view, 'player', () => applied, engine, async () => true, capture)).resolves.toBeNull()
    expect(engine.awaitReadyForCapture).toHaveBeenCalledTimes(2)
    expect(capture).not.toHaveBeenCalled()
  })
})

describe('Studio theme packs and prop catalog', () => {
  it('recognizes exactly the six Studio packs and rejects inherited property names', () => {
    expect(Object.keys(STUDIO_PACK_LABELS)).toEqual([...BUILTIN_THEME_PACK_IDS])
    for (const id of BUILTIN_THEME_PACK_IDS) expect(isKnownStudioPackId(id)).toBe(true)
    for (const id of ['miniatures', 'unknown-pack', '', 'constructor', 'toString', '__proto__']) {
      expect(isKnownStudioPackId(id)).toBe(false)
    }
    expect(WEATHERING_LEVELS).toEqual(['clean', 'lived-in', 'weathered', 'ruined'])
    expect(WEATHERING_LEVELS.map(level => WEATHERING_LABELS[level])).toEqual(['整洁', '日常', '陈旧', '破败'])
  })

  it('offers fantasy creation themes and keeps modern and legacy packs available for reading', () => {
    expect(Object.keys(CREATION_THEME_LABELS)).toEqual(['fantasy-medieval', 'fairytale-riverside'])
    expect(isCreationThemeId('fairytale-riverside')).toBe(true)
    for (const id of ['modern-urban', 'cyberpunk-industrial', 'cthulhu-investigation', 'ocean-archipelago']) {
      expect(isCreationThemeId(id)).toBe(false)
      expect(isKnownStudioPackId(id)).toBe(true)
    }
  })

  it('loads each requested known pack once and reuses existing pack instances', async () => {
    const { packs, missing } = await loadThemePacks([...BUILTIN_THEME_PACK_IDS, ...BUILTIN_THEME_PACK_IDS])
    try {
      expect(missing).toEqual([])
      expect(packs.get('fairytale-riverside')?.name).toBe('童话')
      expect([...packs.keys()]).toEqual([...BUILTIN_THEME_PACK_IDS])
      for (const [id, pack] of packs) expect(pack.id).toBe(id)
      const cached = await loadThemePacks(['modern-urban', 'modern-urban'], packs)
      expect([...cached.packs.keys()]).toEqual(['modern-urban'])
      expect(cached.packs.get('modern-urban')).toBe(packs.get('modern-urban'))
      expect(cached.missing).toEqual([])
      expect(packs.size).toBe(6)
    } finally {
      for (const pack of packs.values()) pack.disposeTextures()
    }
  })

  it('preserves unknown saved pack IDs as missing without a fantasy fallback', async () => {
    const fantasy = createFantasyMedievalPack()
    const unknown = 'uninstalled-custom-pack'
    const ids = [unknown, 'miniatures', unknown, 'fantasy-medieval'] as const
    const existing = new Map<string, ThreeThemePack>([[unknown, fantasy], [fantasy.id, fantasy]])
    try {
      const loaded = await loadThemePacks(ids, existing)
      expect(loaded.missing).toEqual([unknown, 'miniatures'])
      expect([...loaded.packs.keys()]).toEqual(['fantasy-medieval'])
      expect(loaded.packs.get('fantasy-medieval')).toBe(fantasy)
      expect(ids).toEqual([unknown, 'miniatures', unknown, 'fantasy-medieval'])
      expect(existing.get(unknown)).toBe(fantasy)
      expect(await loadThemePacks([])).toEqual({ packs: new Map(), missing: [] })
    } finally {
      fantasy.disposeTextures()
    }
  })

  it.each([
    ['street-lamp', 520, 520, 2750, 'lights'],
    ['stone-well', 1350, 1350, 2150, 'camp'],
    ['handcart', 1750, 1050, 980, 'interior'],
    ['notice-board', 1350, 360, 2050, 'camp'],
    ['wooden-fence', 2000, 200, 1050, 'camp'],
    ['hay-bale', 1100, 820, 740, 'interior'],
  ] as const)('includes %s with generator dimensions and an existing catalog group', (category, width, depth, height, group) => {
    const item = required(getPropCatalogItem(category))
    expect(PROP_CATALOG.filter(entry => entry.category === category)).toHaveLength(1)
    expect(item).toMatchObject({ group, label: FANTASY_PROP_LABELS[category], layer: 'object',
      defaultSizeMm: { width, depth, height } })
    expect(PROP_GROUP_LABELS[item.group]).toBeTruthy()
    expect(filterPropCatalog(category, group)).toContain(item)
    if (category === 'street-lamp') {
      expect(item.defaultGlow).toMatchObject({ color: expect.any(String) })
      expect(item.defaultGlow!.radiusMm).toBeGreaterThan(0)
      expect(item.defaultGlow!.intensity).toBeGreaterThan(0)
    }
  })

  it.each(BUILTIN_THEME_PACK_IDS)('localizes catalog entries for %s without changing the base catalog', packId => {
    const items = filterPropCatalog('', 'all', packId)
    expect(items).toHaveLength(PROP_CATALOG.length)
    for (const item of items) {
      expect(item.label).toBe(getPackPropLabel(packId, item.category))
      expect(getPropCatalogItem(item.category, packId)).toEqual(item)
      expect(getPropCatalogItem(item.category)!.label).toBe(FANTASY_PROP_LABELS[item.category])
    }
  })

  it.each([
    ['cyberpunk-industrial', '霓虹工业灯柱', '金属操作台'],
    ['modern-urban', '市政 LED 路灯', '长条会议桌'],
    ['fantasy-medieval', '高脚铁街灯', '木架长桌'],
  ])('matches current labels, fantasy names, English categories and keywords for %s', (packId, lamp, table) => {
    expect(getPropCatalogItem('street-lamp', packId)!.label).toBe(lamp)
    for (const query of [lamp, '高脚铁街灯', 'STREET_LAMP', 'ｓｔｒｅｅｔ－ｌａｍｐ', '照明', `${lamp} street lamp`]) {
      expect(filterPropCatalog(query, 'lights', packId)).toEqual([
        expect.objectContaining({ category: 'street-lamp', label: lamp }),
      ])
    }
    for (const query of [table, '木架长桌', 'TRESTLE TABLE', '酒馆']) {
      expect(filterPropCatalog(query, 'interior', packId)).toContainEqual(
        expect.objectContaining({ category: 'trestle-table', label: table }),
      )
    }
    expect(filterPropCatalog(lamp, 'ruins', packId)).toEqual([])
  })

  it('finds the modern car among outdoor street props without relabelling other themes', () => {
    expect(filterPropCatalog('汽车', 'camp', 'modern-urban')).toMatchObject([{ category: 'fallen-log', label: '微型轿车',
      defaultSizeMm: { width: 3700, depth: 1600, height: 1360 } }])
    expect(filterPropCatalog('汽车', 'nature', 'modern-urban')).toEqual([])
    expect(getPropCatalogItem('fallen-log', 'fairytale-riverside')?.label).toBe('林间倒木')
  })

  it('preserves optional arguments, original references and fantasy labels for unknown packs', () => {
    expect(filterPropCatalog('')).toEqual(PROP_CATALOG)
    expect(filterPropCatalog('street-lamp', undefined, 'modern-urban')[0].label).toBe('市政 LED 路灯')
    expect(getPropCatalogItem('street-lamp')).toBe(PROP_CATALOG.find(item => item.category === 'street-lamp'))
    expect(getPropCatalogItem('street-lamp', 'unknown-pack')!.label).toBe(FANTASY_PROP_LABELS['street-lamp'])
    expect(filterPropCatalog('street-lamp', 'all', 'unknown-pack')[0].label).toBe(FANTASY_PROP_LABELS['street-lamp'])
    expect(filterPropCatalog('not-a-catalog-entry')).toEqual([])
  })

  it('renders catalog and furniture preview shells with optional pack and weathering props', () => {
    const item = required(getPropCatalogItem('street-lamp'))
    for (const entry of [item, furnitureSets[0]]) {
      const original = renderToStaticMarkup(createElement(CatalogPreview, { item: entry }))
      expect(original).toContain('sw-catalog-preview')
      expect(renderToStaticMarkup(createElement(CatalogPreview, {
        item: entry, packId: 'modern-urban', weatheringLevel: 'ruined',
      }))).toBe(original)
    }
  })
})

describe('Studio authoring journey', () => {
  it('keeps a generated project editable through an AI turn, archive reload and undo', () => {
    const dungeon = generateProceduralWorld({ archetype: 'dungeon', seed: 83 })
    const store = new WorldStore(dungeon)
    const report = applyAiPlanToStore(store, {
      mode: 'patch', summary: 'Light the entrance', operations: [{ type: 'addLight',
        positionMm: { x: 500, y: 500 }, color: '#ffe5af', radiusMm: 2200, intensity: 1 }],
    }, dungeon.floors[0].id)
    expect(report).toMatchObject({ ok: true, stats: { lightsAdded: 1 } })
    const restored = importProjectArchiveV2(exportProjectArchiveV2(store.getSnapshot()))
    expect(restored.id).toBe(dungeon.id)
    expect(restored.lights).toHaveLength(dungeon.lights.length + 1)
    expect(filterWorldForAudience(restored, 'player').rooms).toHaveLength(dungeon.rooms.length - 1)
    store.undo()
    expect(store.getSnapshot()).toEqual(dungeon)
    expect(store.canUndo()).toBe(false)
  })

  it('undoes a scatter stroke in one step and restores its placements from the project archive', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor' }))
    const before = store.getSnapshot()
    const categories = ['pine-tree', 'shrub'] as const
    const placements = generateScatterPointsMm([{ x: 2000, y: 3000 }, { x: 8000, y: 4000 }], {
      seed: 83, radiusMm: 800, spacingMm: 600, maxCount: 8, variantCount: categories.length,
    })
    expect(placements.length).toBeGreaterThan(1)
    const inputs = placements.map(({ positionMm, rotationDeg, scale, variantIndex }) => ({
      floorId: before.floors[0].id, category: categories[variantIndex], name: 'Woodland planting',
      layer: 'object' as const, visibility: 'public' as const, sizeMm: { width: 800, depth: 800, height: 1800 },
      positionMm, rotationDeg, scale, elevationMm: 0,
    }))
    const ids = store.addPropsBatch(inputs)
    expect(new Set(ids).size).toBe(inputs.length)
    const planted = store.getSnapshot()
    expect(planted.props).toMatchObject(inputs.map((input, i) => ({ ...input, id: ids[i] })))
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toEqual(before)
    expect(store.redo()).toBe(true)

    const restored = importProjectArchiveV2(exportProjectArchiveV2(store.getSnapshot()))
    expect(restored.props).toEqual(planted.props)
    const scene = buildScene3DBundle(filterWorldForAudience(restored, 'player'))
    expect(scene.props).toMatchObject(inputs.map((input, i) => ({
      id: ids[i], category: input.category, scale: input.scale,
      position: { x: input.positionMm.x / 1000, y: 0, z: input.positionMm.y / 1000 },
      yawRadians: input.rotationDeg * (-Math.PI / 180),
    })))
  })

  it('round-trips a reshaped and moved room while keeping its neighbor and doorway in place', () => {
    const store = new WorldStore(createBlankWorld())
    const floorId = store.getSnapshot().floors[0].id
    const westPolygon = rect(1000, 1000, 5000, 7000)
    const west = required(store.addRoom({ floorId, polygonMm: westPolygon })).roomId
    const east = required(store.addRoom({ floorId, polygonMm: rect(5000, 1000, 9000, 7000) })).roomId
    const shared = required(store.getSnapshot().walls.find(wall => wall.roomIds.length === 2))
    const door = required(store.addOpening(shared.id, { kind: 'door', centerOffsetMm: 3000, state: 'open' }))
    const before = store.getSnapshot()
    const outline = [{ x: 5000, y: 1000 }, { x: 9000, y: 1000 }, { x: 9000, y: 7000 },
      { x: 6500, y: 7000 }, { x: 6500, y: 5500 }, { x: 5000, y: 5500 }]
    expect(store.reshapeRoom(east, outline)).toBe(true)
    const reshaped = store.getSnapshot()
    expect(reshaped.rooms.find(room => room.id === east)?.polygonMm).toEqual(outline)
    const doorWall = required(reshaped.walls.find(wall => wall.openings.some(opening => opening.id === door)))
    expect([...doorWall.roomIds].sort()).toEqual([west, east].sort())

    const delta = { x: 2000, y: 500 }
    expect(store.moveRoom(east, delta)).toBe(true)
    const moved = store.getSnapshot()
    for (const snapshot of [reshaped, before]) {
      expect(store.undo()).toBe(true)
      expect(store.getSnapshot()).toEqual(snapshot)
    }
    for (const snapshot of [reshaped, moved]) {
      expect(store.redo()).toBe(true)
      expect(store.getSnapshot()).toEqual(snapshot)
    }

    const restored = importProjectArchiveV2(exportProjectArchiveV2(store.getSnapshot()))
    expect(restored.rooms.find(room => room.id === west)?.polygonMm).toEqual(westPolygon)
    expect(restored.rooms.find(room => room.id === east)?.polygonMm).toEqual(
      outline.map(({ x, y }) => ({ x: x + delta.x, y: y + delta.y })),
    )
    expect(restored.walls.filter(wall => wall.roomIds.length === 2)).toHaveLength(0)
    expect(restored.walls.filter(wall => wall.openings.some(opening => opening.id === door)))
      .toMatchObject([{ roomIds: [west] }])
    const player = filterWorldForAudience(restored, 'player')
    expect(buildUvttDocument(player).portals).toMatchObject([{ position: { x: 5, y: 4 }, closed: false }])
  })

  it('edits shared rooms, archives the full project, and exports only the player view', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'outdoor' }))
    const floorId = store.getSnapshot().floors[0].id
    const hall = required(store.addRoom({ floorId, name: 'Public hall', polygonMm: rect(1000, 1000, 5000, 6000) }))
    const vault = required(store.addRoom({ floorId, name: 'Hidden vault', polygonMm: rect(5000, 1000, 9000, 6000) }))
    expect(store.getSnapshot().walls).toHaveLength(7)
    expect(vault.buildingId).toBe(hall.buildingId)
    const shared = store.getSnapshot().walls.filter(wall => wall.roomIds.length === 2)
    expect(shared).toHaveLength(1)
    expect(shared[0].roomIds).toEqual([hall.roomId, vault.roomId])
    const entranceWall = required(store.getSnapshot().walls.find(wall => wall.startMm.x === 1000 && wall.endMm.x === 1000))
    const entrance = required(store.addOpening(entranceWall.id, { kind: 'door', centerOffsetMm: 2500, state: 'open' }))
    const secretDoor = required(store.addOpening(shared[0].id, { kind: 'door', centerOffsetMm: 2000, secret: true }))
    expect(store.updateRoom(vault.roomId, { visibility: 'gm' })).toBe(true)
    const mask = required(store.addPrivacyMask({ floorId, polygonMm: rect(4800, 800, 9300, 6200) }))

    const privatePosition = { x: 7000, y: 4200 }
    const privateAsset = {
      id: 'vault-icon', mimeType: 'image/png', pixelWidth: 1, pixelHeight: 1,
      dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGM4m+n9HwAGCQKB2IKg4gAAAABJRU5ErkJggg==',
    } as const
    const publicProp = {
      floorId, category: 'crate', layer: 'object', visibility: 'public', elevationMm: 0, rotationDeg: 0,
      name: 'Hall crate', positionMm: { x: 3200, y: 3400 }, sizeMm: { width: 600, depth: 600, height: 500 },
    } as const
    const crate = required(store.addProp(publicProp))
    const relic = required(store.addProp({
      ...publicProp, category: 'sarcophagus', roomId: vault.roomId, name: 'Vault relic', positionMm: privatePosition,
      glow: { color: '#ee5544', radiusMm: 1800, intensity: 2 },
    }, privateAsset))
    const lamp = required(store.addLight({
      floorId, roomId: vault.roomId, positionMm: privatePosition, elevationMm: 1800,
      color: '#ee5544', radiusMm: 1800, intensity: 2, visibility: 'public',
    }))
    const clue = required(store.addNote({
      floorId, positionMm: privatePosition, kind: 'clue', text: 'Hidden access phrase', visibility: 'gm',
    }))
    const bridge = required(store.addPath({
      floorId, kind: 'bridge', centerlineMm: [{ x: 11000, y: 3000 }, { x: 14500, y: 4400 }],
      widthMm: 1600, elevationMm: 300, material: 'bridge-timber', visibility: 'public',
    }))

    const doc = store.getSnapshot()
    const restored = importProjectArchiveV2(exportProjectArchiveV2(doc))
    expect(restored).toEqual(doc)
    expect(restored.assets[privateAsset.id]).toEqual(privateAsset)
    const gm = filterWorldForAudience(restored, 'gm', floorId)
    expect(gm.rooms.map(room => room.id)).toContain(vault.roomId)
    expect(gm.walls.flatMap(wall => wall.openings.map(opening => opening.id))).toContain(secretDoor)
    expect(gm.props.map(prop => prop.id)).toContain(relic)
    expect(gm.lights.map(light => light.id)).toContain(lamp)
    expect(gm.notes.map(note => note.id)).toContain(clue)

    const player = filterWorldForAudience(restored, 'player', floorId)
    expect(player.rooms.map(room => room.id)).toEqual([hall.roomId])
    expect(player.walls.flatMap(wall => wall.roomIds)).not.toContain(vault.roomId)
    expect(player.walls.flatMap(wall => wall.openings.map(opening => opening.id))).toEqual([entrance])
    expect(player.props.map(prop => prop.id)).toEqual([crate])
    expect(player.paths).toMatchObject([{ id: bridge, kind: 'bridge', material: 'bridge-timber' }])
    expect(player.lights).toEqual([])
    expect(player.notes).toEqual([])
    expect(player.assets).toEqual({})
    expect(player.privacyMasks).not.toHaveLength(0)
    expect(player.privacyMasks.map(region => region.id)).not.toContain(mask)

    const uvtt = buildUvttDocument(player)
    expect(uvtt.portals).toMatchObject([{ position: { x: 1, y: 3.5 }, closed: false }])
    expect(uvtt.lights).toEqual([])
    expect(uvtt.line_of_sight).toContainEqual([{ x: 5, y: 1 }, { x: 5, y: 6 }])
    const scene3d = buildScene3DBundle(player)
    expect(scene3d).toMatchObject({ audience: 'player', units: 'm', rooms: [{ id: hall.roomId }],
      props: [{ id: crate }], lights: [], paths: [{ id: bridge, width: 1.6 }], assets: {} })
    expect(scene3d.walls.flatMap(wall => wall.openings.map(opening => opening.id))).toEqual([entrance])
    const echois = buildEchoisBlueprint(player)
    expect(echois.blueprint.structures.map(structure => structure.t)).toEqual(['building', 'room'])
    expect(echois.blueprint.customProps).toMatchObject([{ t: 'crate' }])
    expect(echois.fitsSingleVarBudget).toBe(true)
    const output = JSON.stringify([player, uvtt, scene3d, echois.blueprint])
    for (const secret of [vault.roomId, secretDoor, relic, lamp, clue, privateAsset.id, 'Hidden vault', 'Vault relic', 'Hidden access phrase']) {
      expect(output).not.toContain(JSON.stringify(secret))
    }
  })

  it('undoes stair and ramp edits and filters both sides of the active floor for stacked 3D', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'indoor' }))
    const singleFloor = store.getSnapshot()
    const lower = singleFloor.floors[0]
    expect(getStackedFloorViews(singleFloor, 'player', lower, true)).toEqual([])
    const middleId = required(store.addFloor({ name: '2F' }))
    const upperId = required(store.addFloor({ name: '3F' }))
    const note = required(store.addNote({ floorId: lower.id, positionMm: { x: 1200, y: 900 },
      kind: 'note', text: 'Hidden under the landing', visibility: 'gm' }))
    const before = store.getSnapshot()
    const common = { centerlineMm: [{ x: 1000, y: 1500 }, { x: 4200, y: 1500 }],
      widthMm: 1600, railing: true, material: 'stone-floor' as const, visibility: 'public' as const }
    const stairs = { ...common, floorId: lower.id, kind: 'stairs' as const, elevationMm: 0, fromElevationMm: 0, toElevationMm: 1200, stepCount: 7 }
    const ramp = { ...common, floorId: upperId, kind: 'ramp' as const, elevationMm: 6000, fromElevationMm: 6000, toElevationMm: 5200 }
    const stairsId = required(store.addPath(stairs))
    const stairsOnly = store.getSnapshot()
    const rampId = required(store.addPath(ramp))
    const created = store.getSnapshot()
    expect(created.paths).toEqual([{ ...stairs, id: stairsId }, { ...ramp, id: rampId }])

    const stairEdit = { elevationMm: -100, fromElevationMm: -100, toElevationMm: 1500,
      stepCount: 9, railing: false, widthMm: 2125, material: 'wood-floor' as const }
    const rampEdit = { toElevationMm: 4500, railing: false, widthMm: 1850, visibility: 'gm' as const }
    expect(store.updatePath(stairsId, stairEdit)).toBe(true)
    const stairsEdited = store.getSnapshot()
    expect(store.updatePath(rampId, rampEdit)).toBe(true)
    const edited = store.getSnapshot()
    expect(edited.paths).toEqual([{ ...stairs, ...stairEdit, id: stairsId }, { ...ramp, ...rampEdit, id: rampId }])
    for (const snapshot of [stairsEdited, created, stairsOnly, before]) {
      expect(store.undo()).toBe(true)
      expect(store.getSnapshot()).toEqual(snapshot)
    }
    for (const snapshot of [stairsOnly, created, stairsEdited, edited]) {
      expect(store.redo()).toBe(true)
      expect(store.getSnapshot()).toEqual(snapshot)
    }

    const doc = { ...edited, floors: edited.floors.toReversed() }
    const middle = required(doc.floors.find(floor => floor.id === middleId))
    expect(getStackedFloorViews(doc, 'gm', middle, false)).toEqual([])
    const gm = getStackedFloorViews(doc, 'gm', middle, true)
    expect(gm).toMatchObject([
      { relative: 'below', view: { floor: { id: lower.id }, paths: [{ id: stairsId }], notes: [{ id: note }] } },
      { relative: 'above', view: { floor: { id: upperId }, paths: [{ id: rampId }] } },
    ])
    const player = getStackedFloorViews(doc, 'player', middle, true)
    expect(player).toMatchObject([
      { relative: 'below', view: { audience: 'player', floor: { id: lower.id }, paths: [{ id: stairsId }], notes: [] } },
      { relative: 'above', view: { audience: 'player', floor: { id: upperId }, paths: [], notes: [] } },
    ])
    for (const secret of [rampId, note, 'Hidden under the landing']) expect(JSON.stringify(player)).not.toContain(JSON.stringify(secret))
  })

  it('switches the active pack in place with undo and round-trips the selected theme', () => {
    const fantasy = createFantasyMedievalPack()
    const industrial = createCyberpunkIndustrialPack()
    const registry = new PackRegistry<typeof import('three'), import('three').Object3D, import('three').Texture>()
    registry.registerPack(fantasy)
    registry.registerPack(industrial)
    try {
      const store = new WorldStore(createCyberpunkHubStarter())
      const original = store.getSnapshot()
      expect(registry.getPack(filterWorldForAudience(original, 'gm').packId)).toBe(industrial)
      expect(store.setPackId(fantasy.id)).toBe(true)
      const themed = store.getSnapshot()
      expect(themed).toEqual({ ...original, packId: fantasy.id })
      expect(registry.getPack(filterWorldForAudience(themed, 'player').packId)).toBe(fantasy)
      expect(industrial.getAtmosphere('night', 'rain')).not.toEqual(fantasy.getAtmosphere('night', 'rain'))
      expect(store.undo()).toBe(true)
      expect(store.getSnapshot()).toBe(original)
      expect(store.redo()).toBe(true)
      const restored = importProjectArchiveV2(exportProjectArchiveV2(store.getSnapshot()))
      expect(buildScene3DBundle(filterWorldForAudience(restored, 'player')).packId).toBe(fantasy.id)
    } finally {
      registry.disposeAll()
    }
  })
})

describe('Studio native projects and reusable assets', () => {
  it('keeps GM layer visibility and player sightlines independent across a rotated group template backup', async () => {
    const source = new WorldStore(createBlankWorld())
    const floorId = source.getSnapshot().floors[0].id
    const upperId = required(source.addFloor({ name: '2F' }))
    const layerId = required(source.addLayer('家具层'))
    const positionMm = { x: 1000, y: 2000 }
    const prop = required(source.addProp({ name: '长桌', category: 'trestle-table', layer: 'object', layerId, floorId, positionMm,
      sizeMm: { width: 1000, depth: 600, height: 700 }, elevationMm: 0, rotationDeg: 0, visibility: 'public' }))
    expect(source.setPropSightlines(prop, [[{ x: -500, y: 0 }, { x: 500, y: 0 }]])).toBe(true)
    const note = required(source.addNote({ floorId, layerId, positionMm, kind: 'note', text: '桌下的机关', visibility: 'gm' }))
    expect(source.updateLayer(layerId, { visible: false, locked: true })).toBe(true)
    const doc = source.getSnapshot()
    const upper = required(doc.floors.find(floor => floor.id === upperId))
    expect(getStackedFloorViews(doc, 'gm', upper, true)[0].view).toMatchObject({ props: [], notes: [] })
    expect(getStackedFloorViews(doc, 'player', upper, true)[0].view).toMatchObject({ props: [{ id: prop }], notes: [] })

    const library = createTemplateLibraryStorage()
    const refs = [{ kind: 'prop', id: prop }, { kind: 'note', id: note }] as const
    const item = await library.saveTemplate(extractGroupTemplate(doc, floorId, refs, '餐桌'))
    const [restored] = importTemplateLibraryZip(exportTemplateLibraryZip([item]))
    const target = new WorldStore(createBlankWorld({ theme: 'indoor' }))
    const before = target.getSnapshot()
    expect(stampTemplateOntoStore(target, restored, before.floors[0].id, { x: 3000, y: 4000 }, 1).ok).toBe(true)
    expect(target.getSnapshot().props[0]).not.toHaveProperty('layerId')
    expect(target.getSnapshot().notes[0].text).toBe('桌下的机关')
    const player = filterWorldForAudience(target.getSnapshot(), 'player')
    expect(player.notes).toEqual([])
    expect(buildUvttDocument(player).objects_line_of_sight).toEqual([[{ x: 3, y: 3.5 }, { x: 3, y: 4.5 }]])
    expect(target.undo()).toBe(true)
    expect(target.getSnapshot()).toBe(before)
  })

  it('does not use the compressed HTTP size as the total for a decoded response', async () => {
    const bytes = Uint8Array.of(10, 20, 30, 40)
    const response = new Response(bytes, { headers: { 'Content-Encoding': 'gzip', 'Content-Length': '2' } })
    const updates: ShowcaseProgress[] = []
    expect(await readShowcaseBytes(response, 4, '示范', progress => updates.push(progress))).toEqual(bytes)
    expect(updates[0].total).toBeUndefined()
    expect(updates.at(-1)).toEqual({ name: '示范', received: 4, total: 4, complete: true })
  })

  it('rejects incomplete or oversized downloads before importing or caching them', async () => {
    const bytes = Uint8Array.of(10, 20, 30)
    const partial = new Response(bytes, { headers: { 'Content-Length': '4' } })
    await expect(readShowcaseBytes(partial, 4, '示范')).rejects.toThrow('下载不完整')
    await expect(readShowcaseBytes(new Response(bytes), 2, '示范')).rejects.toThrow('大小超出')
    const cache = new Map()
    const fetchArchive = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(bytes))
    try {
      await expect(loadShowcase('ruins', undefined, cache)).rejects.toThrow()
      expect(cache.size).toBe(0)
    } finally { fetchArchive.mockRestore() }
  })

  it('starts validation alongside the download and releases the idle worker if opening fails', async () => {
    const started = vi.fn()
    const stop = vi.fn()
    vi.stubGlobal('Worker', class {
      constructor() { started() }
      terminate = stop
    })
    const fetchArchive = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }))
    try {
      const opening = loadShowcase('ruins')
      expect(started).toHaveBeenCalledOnce()
      expect(fetchArchive).toHaveBeenCalledOnce()
      await expect(opening).rejects.toThrow('404')
      expect(fetchArchive.mock.calls[0][1]?.signal?.aborted).toBe(true)
      expect(stop).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
      fetchArchive.mockRestore()
    }
  })

  it('compares the same river and streets with a public bridge and furnished shop in each creation theme', async () => {
    const themes = [
      ['riverside-medieval', 'fantasy-medieval', '白鹭桥', '余烬酒馆'],
      ['riverside-fairytale', 'fairytale-riverside', '风铃桥', '松果面包房'],
      ['riverside-modern', 'modern-urban', '红湾桥', '转角书店'],
    ] as const
    const layouts = []
    for (const [key, packId, crossing, shop] of themes) {
      const doc = await loadShowcase(key)
      const view = filterWorldForAudience(doc, 'player')
      expect(doc.packId).toBe(packId)
      const bridge = required(view.paths.find(path => path.kind === 'bridge'))
      expect(bridge).toMatchObject({ mapLabel: { name: crossing }, railing: true })
      if (packId === 'modern-urban') expect(bridge.material).toBe('stone-floor')
      const room = required(view.rooms.find(item => item.mapLabel?.name === shop))
      expect(room.address).toBeDefined()
      const furnishings = view.props.filter(prop => prop.roomId === room.id).map(prop => prop.category)
      expect(furnishings).toContain('counter-kitchen')
      expect(furnishings).not.toContain('bed')
      layouts.push({
        water: view.terrainAreas.find(area => area.kind === 'water')?.polygonMm,
        streets: view.paths.filter(path => path.mapLabel).map(path => [path.id, path.centerlineMm]),
      })
    }
    expect(layouts[1]).toEqual(layouts[0])
    expect(layouts[2]).toEqual(layouts[0])
  })

  it.each(['fantasy', 'wilderness', 'ruins'] as const)('opens the native %s showcase', async key => {
    const path = `projects/${key}.sceneweave2.zip`
    const root = new URL('../../../public/assets/home-scenes/', import.meta.url)
    const original = await readFile(new URL(path, root))
    const compact = await readFile(new URL('web/' + path, root))
    expect(compact.length).toBeLessThan(original.length / 5)
    const fetchArchive = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      expect(url).toBe(`${import.meta.env.BASE_URL}assets/home-scenes/web/${path}`)
      return new Response(new Uint8Array(compact))
    })
    try {
      const cache = new Map()
      const doc = await loadShowcase(key, undefined, cache)
      const source = importProjectArchiveV2(original)
      expect({ ...doc, assets: {} }).toEqual({ ...source, assets: {} })
      expect(Object.keys(doc.assets)).toEqual(Object.keys(source.assets))
      for (const [id, asset] of Object.entries(doc.assets)) {
        const { pixelWidth, pixelHeight } = source.assets[id]
        expect(asset).toMatchObject({ id, pixelWidth, pixelHeight })
        expect(asset.dataUrl).toBeTruthy()
      }
      expect(importProjectArchiveV2(exportProjectArchiveV2(doc))).toEqual(doc)
      const reopened = await loadShowcase(key, undefined, cache)
      expect(reopened).toEqual(doc)
      expect(reopened.rooms).not.toBe(doc.rooms)
      expect(fetchArchive).toHaveBeenCalledTimes(1)
      expect(doc.schemaVersion).toBe(2)
      expect(doc.props.length).toBeGreaterThan(0)
      expect(Object.values(doc.assets).some(asset => asset.dataUrl?.startsWith('data:'))).toBe(true)
      expect(new WorldStore(doc).getSnapshot().floors.length).toBeGreaterThan(0)
      const view = filterWorldForAudience(doc, 'player')
      const effects = sceneEffects(view)
      if (key === 'wilderness') {
        const generated = generateProceduralWorld({ archetype: 'wilderness', seed: 1543, size: 'medium' })
        const camp = filterWorldForAudience(generated, 'player')
        expect(view.floor.nature).toEqual(camp.floor.nature)
        expect(effects.labels).toEqual(sceneEffects(camp).labels)
        expect(effects.labels).toEqual(['体积雾', '流动水面', '风动植被', '地形起伏', '远景'])
        expect(effects.hasCrossing).toBe(true)
        expect(effects.flow?.fluid?.centerlineMm).toHaveLength(35)
        expect(createFluidProfile(view, required(effects.flow))?.hasReliableFlow).toBe(true)
        expect(effects.flow?.fluid).toMatchObject({ speedMmPerSec: 780, surfaceElevationMm: -310 })
      } else {
        expect(effects.hasCrossing || effects.hasGrass).toBe(false)
      }
    } finally { fetchArchive.mockRestore() }
  })

  it('keeps unnumbered houses and towers roofed without exposing hidden ones or covering an indoor plan', () => {
    const blank = createBlankWorld({ widthMm: 30000, heightMm: 20000 })
    const store = new WorldStore(blank)
    const floorId = blank.floors[0].id
    const effects = () => sceneEffects(filterWorldForAudience(store.getSnapshot(), 'player'))
    const house = buildCatalogHouse(0, { floorId, originMm: { x: 9000, y: 10000 } })
    const [id] = store.addBuildingsBatch([house])
    expect(effects()).toMatchObject({ planRoofs: true, exterior: true })
    expect(store.updateBuildingRoof(id, { style: 'none' })).toBe(true)
    expect(effects().planRoofs).toBe(false)
    expect(store.undo()).toBe(true)
    expect(store.updateRoom(store.getSnapshot().rooms[0].id, { visibility: 'gm' })).toBe(true)
    expect(effects().planRoofs).toBe(false)
    expect(store.addRoundTower({ floorId, centerMm: { x: 23000, y: 10000 }, radiusMm: 2400 })).toBeTruthy()
    expect(effects()).toMatchObject({ planRoofs: true, exterior: true })
    const indoor = generateProceduralWorld({ archetype: 'interior', seed: 852 })
    expect(sceneEffects(filterWorldForAudience(indoor, 'player')).planRoofs).toBe(false)
  })

  it('uses only visible water and bridge data to choose the initial camera and label the coolant', () => {
    const doc = createCyberpunkHubStarter()
    const effects = sceneEffects(filterWorldForAudience(doc, 'player'))
    expect(effects.labels).toEqual(['细雨', '冷却液流动'])
    expect(effects.hasCrossing).toBe(true)
    const hidden = { ...doc, terrainAreas: doc.terrainAreas.map(area => area.kind === 'water'
      ? { ...area, visibility: 'gm' as const } : area) }
    expect(sceneEffects(filterWorldForAudience(hidden, 'player'))).toMatchObject({ hasWater: false, hasCrossing: false, labels: ['细雨'] })
    expect(sceneEffects(filterWorldForAudience(hidden, 'gm')).hasCrossing).toBe(true)
  })

  it('places a library backup in a fresh project and keeps private tracing media out of player exports', async () => {
    const image = { mimeType: 'image/png', pixelWidth: 1, pixelHeight: 1,
      dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGM4m+n9HwAGCQKB2IKg4gAAAABJRU5ErkJggg==' } as const
    const library = createAssetLibraryStorage()
    const original = await library.saveAsset({ name: '刻印', category: 'generic', layer: 'object', tags: [],
      sizeMm: { width: 400, height: 300, depth: 200 }, textureAsset: image })
    const bytes = exportAssetLibraryZip([original])
    await library.deleteAsset(original.id)
    await library.importMany(importAssetLibraryZip(bytes))
    const item = required(await library.getAsset(original.id))
    expect(item).toEqual(original)
    const store = new WorldStore(createBlankWorld())
    const floor = store.getSnapshot().floors[0]
    const { assets, prop } = createPropAndAssetsFromPersonalItem(item, floor.id, { x: 500, y: 1000 })
    for (const asset of assets) expect(store.upsertAsset(asset)).toBe(true)
    const id = required(store.addProp(prop))
    const noteId = required(store.addNote({ floorId: floor.id, positionMm: prop.positionMm, kind: 'note', text: '密记', visibility: 'gm' }))
    const selection = [{ kind: 'prop', id }, { kind: 'note', id: noteId }] as const
    expect(store.batchMoveEntities(floor.id, selection, { x: 50, y: -20 })).toBe(true)
    expect(store.batchRotateProps([id], 90)).toBe(true)
    const copies = required(store.batchDuplicateEntities(floor.id, selection))
    expect(copies).toHaveLength(2)
    expect(store.getSnapshot().props.at(-1)).toMatchObject({ positionMm: { x: 1050, y: 1480 }, rotationDeg: 90, textureAssetId: prop.textureAssetId })
    expect(store.batchDeleteEntities(copies)).toBe(true)
    expect(store.undo()).toBe(true)
    const reference = { ...image, id: 'private-reference',
      dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACnRFWHRUaXRsZQBGZXJuzTwFfAAAAA1JREFUeJxjSA7Q+A8AA9AB23CwUsUAAAAASUVORK5CYII=' }
    expect(store.upsertAsset(reference)).toBe(true)
    const underlay = { assetId: reference.id, boundsMm: floor.boundsMm, opacity: 0.45, visibility: 'gm' } as const
    expect(store.setFloorUnderlay(floor.id, underlay)).toBe(true)
    const doc = importProjectArchiveV2(exportProjectArchiveV2(store.getSnapshot()))
    expect(filterWorldForAudience(doc, 'gm').floor.underlay).toEqual(underlay)
    const player = filterWorldForAudience(doc, 'player')
    expect(player.floor.underlay).toBeUndefined()
    expect(player.assets).toHaveProperty(prop.textureAssetId!)
    for (const output of [player, buildScene3DBundle(player), buildEchoisBlueprint(player), buildUvttDocument(player)]) {
      expect(JSON.stringify(output)).not.toContain(reference.id)
      expect(JSON.stringify(output)).not.toContain(reference.dataUrl)
      expect(JSON.stringify(output)).not.toContain('密记')
    }
    expect(store.setFloorUnderlay(floor.id, { ...underlay, visibility: 'public' })).toBe(true)
    expect(filterWorldForAudience(store.getSnapshot(), 'player').assets[reference.id]).toEqual(reference)
  })
})

describe('Studio extension host', () => {
  it('hot-registers slots and scoped layers, persists switches, and immediately releases disabled plugins', () => {
    const id = 'studio.integration'
    const store = new WorldStore(createBlankWorld())
    const data = { label: 'Public landmark', gmNote: 'Hidden route' }
    store.setExtensionData(id, data)
    const view = filterWorldForAudience(store.getSnapshot(), 'gm')
    const context = { view, store }
    const draw = vi.fn()
    const dispose = vi.fn()
    const sync = vi.fn()
    const viewportSlot = vi.fn(({ state }: StudioExtensionSlotContext<typeof data>) => createElement('output', null, JSON.stringify(state)))
    const plugin: StudioExtensionPlugin<typeof data> = {
      id, name: 'Landmarks', description: 'Labels on the active floor',
      core: { id, version: 1, filterForAudience: state => ({ label: state.label }) },
      slots: {
        extensions: ({ state }) => createElement('output', null, state?.label),
        viewport3d: viewportSlot,
      },
      draw2d: draw,
      mount3d: () => ({ sync, dispose }),
    }
    let saved: string | null = null
    const storage = { getItem: () => saved, setItem: (key: string, value: string) => {
      expect(key).toBe('sceneweave-v2-enabled-extensions')
      saved = value
    } }
    const host = new StudioExtensionHost(coreExtensions, storage)
    const panel = () => renderToStaticMarkup(createElement(ExtensionsTabPanel, { host, context }))
    let drawers: readonly CanvasOverlayDrawerV2[] = []
    const detach2d = host.attachCanvas({ setOverlayDrawers: next => { drawers = next } })
    const detach3d = host.attachThree({ registerLayer: (mount: ThreeLayerFactoryV2) => {
      const handle = mount({ view } as ThreeLayerContextV2)
      handle.sync(view)
      return () => handle.dispose()
    } })
    try {
      expect(panel()).toContain('暂无已安装的扩展')
      host.setPlugins([plugin])
      expect(coreExtensions.has(id)).toBe(true)
      expect(panel()).toContain('role="switch"')
      expect(panel()).toContain('aria-checked="true"')
      expect(panel()).toContain('<output>Public landmark</output>')
      expect(sync).toHaveBeenCalledWith(view, data)
      const player = filterWorldForAudience(store.getSnapshot(), 'player')
      const projection = renderToStaticMarkup(createElement(ExtensionSlotRender, {
        slot: 'viewport3d', plugins: host.getSnapshot().enabledPlugins, context: { store, view: player },
      }))
      expect(projection).toContain('Public landmark')
      expect(projection).not.toContain('Hidden route')
      const playerSlot = viewportSlot.mock.calls[0][0]
      const update = vi.fn(() => data)
      expect(playerSlot.setState(data)).toBe(false)
      expect(playerSlot.patchState(update)).toBe(false)
      expect(update).not.toHaveBeenCalled()
      expect(drawers).toHaveLength(1)
      const toScreen = (point: PointMm) => point
      const canvas = {} as CanvasRenderingContext2D
      drawers[0]({ ctx: canvas, view: player, worldToScreen: toScreen, zoomPxPerM: 42 })
      expect(draw).toHaveBeenCalledWith({ canvas, view: player, toScreen, zoomPxPerM: 42, state: { label: data.label } })

      host.setEnabled(id, false)
      expect(coreExtensions.has(id)).toBe(false)
      expect(dispose).toHaveBeenCalledTimes(1)
      expect(drawers).toHaveLength(0)
      expect(panel()).toContain('aria-checked="false"')
      expect(panel()).not.toContain('<output>')
      expect(filterWorldForAudience(store.getSnapshot(), 'player').extensions?.[id]).toBeUndefined()
      const reopened = new StudioExtensionHost(coreExtensions, storage)
      reopened.setPlugins([plugin])
      expect(reopened.getSnapshot().enabledPlugins).toEqual([])
      reopened.dispose()

      host.setEnabled(id, true)
      expect(panel()).toContain('<output>Public landmark</output>')
      expect(coreExtensions.has(id)).toBe(true)
      expect(sync).toHaveBeenCalledTimes(2)
      host.setPlugins([])
      expect(coreExtensions.has(id)).toBe(false)
      expect(dispose).toHaveBeenCalledTimes(2)
      expect(store.getSnapshot().extensions?.[id]).toEqual(data)
    } finally {
      detach2d()
      detach3d()
      host.dispose()
    }
    expect(dispose).toHaveBeenCalledTimes(2)
  })

  it('uses plugin defaults when storage is unavailable and cleans up a replaced descriptor', () => {
    const storage = { getItem() { throw new Error('Storage denied') }, setItem() { throw new Error('Storage denied') } }
    const host = new StudioExtensionHost(coreExtensions, storage)
    const id = 'studio.defaults'
    const plugin = { id, name: 'Preview', description: 'Preview controls', defaultEnabled: false, core: { id, version: 1 } }
    try {
      host.setPlugins([plugin])
      expect(host.getSnapshot().enabledPlugins).toEqual([])
      host.setEnabled(id, true)
      host.setPlugins([{ ...plugin, core: { id, version: 2 } }])
      expect(coreExtensions.get(id)?.version).toBe(2)
    } finally { host.dispose() }
    expect(coreExtensions.has(id)).toBe(false)
  })

  it('registers a lazy document descriptor once, then loads renderers only for an active view', async () => {
    const registry = new ExtensionRegistry()
    const host = new StudioExtensionHost(registry)
    const id = 'studio.lazy'
    const blank = createBlankWorld()
    const doc = { ...blank, extensions: { [id]: { label: 'Gate', privateNote: 'Hidden route' } } }
    const draw2d = vi.fn()
    const sync = vi.fn()
    const dispose = vi.fn()
    const mount = vi.fn(() => ({ preservesStaticMeshes: true, sync, dispose }))
    let resolveLayer!: (factory: typeof mount) => void
    const layer = new Promise<typeof mount>(resolve => { resolveLayer = resolve })
    const loadSlots = vi.fn(async () => ({}))
    const load2d = vi.fn(async () => draw2d)
    const load3d = vi.fn(() => layer)
    const plugin = {
      id, name: 'Gate', description: 'Public gate',
      core: { id, version: 1, filterForAudience: (state: { label: string }) => ({ label: state.label }) },
      loadSlots, load2d, load3d,
    }
    const manifest: StudioExtensionManifest = {
      id, name: plugin.name, description: plugin.description, slots: ['extensions'],
      has2d: true, has3d: true, load: vi.fn(async () => plugin),
    }
    const setOverlayDrawers = vi.fn()
    const detach2d = host.attachCanvas({ setOverlayDrawers })
    let view = filterWorldForAudience(blank, 'player', registry)
    const registerLayer = vi.fn((factory: ThreeLayerFactoryV2) => {
      const handle = factory({ view } as ThreeLayerContextV2)
      expect(handle.preservesStaticMeshes).toBe(true)
      handle.sync(view)
      return () => handle.dispose()
    })
    const detach3d = host.attachThree({ registerLayer })
    try {
      host.setPlugins([manifest])
      host.setView(view)
      await host.ensureDocumentExtensionsReady(blank)
      expect(manifest.load).not.toHaveBeenCalled()
      expect(filterWorldForAudience(doc, 'player', registry).extensions).toBeUndefined()
      const revision = host.getSnapshot().registryRevision
      await Promise.all([host.ensureDocumentExtensionsReady(doc), host.ensureDocumentExtensionsReady(doc)])
      expect(manifest.load).toHaveBeenCalledTimes(1)
      expect(host.getSnapshot().registryRevision).toBeGreaterThan(revision)
      expect(loadSlots).not.toHaveBeenCalled()
      expect(load2d).not.toHaveBeenCalled()
      expect(load3d).not.toHaveBeenCalled()

      view = filterWorldForAudience(doc, 'player', registry)
      expect(view.extensions).toEqual({ [id]: { label: 'Gate' } })
      host.setView(view)
      await vi.waitFor(() => expect(setOverlayDrawers).toHaveBeenCalledWith([expect.any(Function)]))
      expect(load2d).toHaveBeenCalledTimes(1)
      expect(load3d).toHaveBeenCalledTimes(1)
      const drawers = setOverlayDrawers.mock.lastCall![0] as CanvasOverlayDrawerV2[]
      drawers[0]({ ctx: {} as CanvasRenderingContext2D, view, worldToScreen: point => point, zoomPxPerM: 42 })
      expect(draw2d).toHaveBeenCalledWith(expect.objectContaining({ state: { label: 'Gate' } }))

      const staleEngine = { registerLayer }
      detach3d()
      const detachDisabled = host.attachThree(staleEngine)
      host.setEnabled(id, false)
      resolveLayer(mount)
      await new Promise<void>(resolve => setImmediate(resolve))
      detachDisabled()
      expect(registerLayer).not.toHaveBeenCalled()
      expect(registry.has(id)).toBe(false)

      host.setEnabled(id, true)
      const detachActive = host.attachThree({ registerLayer })
      try {
        await vi.waitFor(() => expect(sync).toHaveBeenCalledWith(view, { label: 'Gate' }))
        expect(load3d).toHaveBeenCalledTimes(1)
      } finally { detachActive() }
      expect(dispose).toHaveBeenCalledTimes(1)
    } finally {
      detach2d()
      detach3d()
      host.dispose()
    }
  })

  it('mounts only enabled static layers using the export audience, independent of active editor previews', async () => {
    const registry = new ExtensionRegistry()
    const host = new StudioExtensionHost(registry)
    const id = 'studio.appearance'
    const sync = vi.fn(), dispose = vi.fn()
    const mount3d = vi.fn(() => ({ sync, dispose, whenReady: async () => {} }))
    const load3d = vi.fn(async () => mount3d)
    const metadata = { id, name: 'Appearance', description: 'Wall finish' }
    const preview = vi.fn()
    const plugin = {
      ...metadata, includeInStaticExport: true, load3d,
      core: { id, version: 1, filterForAudience: () => ({ color: 'blue' }) },
    }
    host.setPlugins([
      { ...metadata, slots: [], has2d: false, has3d: true, load: async () => plugin },
      { ...metadata, id: 'studio.preview', mount3d: preview },
    ])
    const doc = { ...createBlankWorld(), extensions: { [id]: { color: 'blue', note: 'private' }, 'studio.preview': {} } }
    await host.ensureDocumentExtensionsReady(doc)
    const gm = filterWorldForAudience(doc, 'gm', registry)
    host.setView(gm)
    const player = filterWorldForAudience(doc, 'player', registry)
    const registerLayer = vi.fn((factory: ThreeLayerFactoryV2) => {
      const handle = factory({ view: player } as ThreeLayerContextV2)
      handle.sync(player)
      return () => handle.dispose()
    })
    try {
      await host.attachStaticThree({ registerLayer }, player)
      expect(sync).toHaveBeenCalledWith(player, { color: 'blue' })
      expect(mount3d).toHaveBeenCalledWith(expect.objectContaining({ state: { color: 'blue' }, view: player }))
      registerLayer.mock.results[0].value()
      expect(dispose).toHaveBeenCalledTimes(1)
      host.setEnabled(id, false)
      await host.attachStaticThree({ registerLayer }, gm)
      expect(load3d).toHaveBeenCalledTimes(1)
      expect(preview).not.toHaveBeenCalled()
    } finally { host.dispose() }
  })

  it('shows lazy panel failures and retries the requested slot', async () => {
    const view = filterWorldForAudience(createBlankWorld(), 'gm')
    const store = new WorldStore(createBlankWorld())
    const host = new StudioExtensionHost(new ExtensionRegistry())
    const loadSlots = vi.fn()
      .mockRejectedValueOnce(new Error('Panel unavailable'))
      .mockResolvedValueOnce({ extensions: () => createElement('output', null, 'Gate controls') })
    const metadata = { id: 'studio.retry', name: 'Gate', description: 'Gate controls' }
    const manifest: StudioExtensionManifest = {
      ...metadata, slots: ['extensions'], has2d: false, has3d: false,
      load: async () => ({ ...metadata, loadSlots }),
    }
    const render = () => renderToStaticMarkup(createElement(ExtensionsTabPanel, { host, context: { store, view } }))
    try {
      host.setPlugins([manifest])
      expect(render()).toContain('正在加载扩展面板')
      host.requestSlots(manifest)
      await vi.waitFor(() => expect(host.getPlugin(manifest)).toBeDefined())
      host.requestSlots(manifest)
      await vi.waitFor(() => expect(render()).toContain('扩展面板加载失败'))
      expect(render()).toContain('重试')
      host.requestSlots(manifest, true)
      await vi.waitFor(() => expect(render()).toContain('<output>Gate controls</output>'))
      expect(loadSlots).toHaveBeenCalledTimes(2)
    } finally { host.dispose() }
  })

  it('loads core projections for a player package from the map directory', async () => {
    const blank = createBlankWorld()
    const publicGate = { id: 'gate', label: 'Open gate', xMm: 1000, yMm: 1000, radiusMm: 1500, targetZoneId: 'public-zone' }
    const privateGate = { ...publicGate, id: 'secret', label: 'Hidden gate', secret: true, targetZoneId: 'private-zone' }
    const doc = {
      ...blank, extensions: {
        'worldkit-gameplay': { portals: [publicGate, privateGate] },
        'surface-materials': { roadStyle: 'marble' },
        unknown: { notes: 'private' },
      },
    }
    const { id, name, packId, floors } = doc
    const storage = {
      listDirectory: async () => ({ maps: [{ id, name, packId, floors, updatedAt: 0, roomCount: 0, propCount: 0, containerId: null }],
        containers: [], links: [] }),
      loadProject: async () => doc,
    }
    const [view] = await preparePlayerPack(storage, { kind: 'map', mapId: id })
    expect(view.audience).toBe('player')
    expect(view.extensions).toMatchObject({
      'worldkit-gameplay': { portals: [publicGate] },
      'surface-materials': { roadStyle: 'marble' },
    })
    expect(Object.keys(view.extensions!).sort()).toEqual(['surface-materials', 'worldkit-gameplay'])
    expect(coreExtensions.has('worldkit-gameplay')).toBe(false)
    expect(coreExtensions.has('surface-materials')).toBe(false)
  })
})
