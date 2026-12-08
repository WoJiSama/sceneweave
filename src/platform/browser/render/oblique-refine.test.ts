import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fixture, pixelPng } from '../../../application/workspace/test-fixtures.js'
import { createTerrainRelief } from '../../../shared/geometry/terrain-relief.js'
import type { ProjectBundle } from '../../../shared/model/project.js'
import type { BoundsMm, SurfaceStyle, TerrainArea } from '../../../shared/model/scene.js'
import { sha256Bytes } from '../../../shared/project/binary.js'
import { validateProjectBundle, validateProjectSnapshot } from '../../../shared/project/resources.js'
import type { Projection } from '../../../shared/projection/types.js'
import { encodePng, prepareRasterArtwork, renderRasterProjection } from './canvas-renderer'
import { mountObliqueMesh, rectangle } from './oblique-mesh'
import { prepareObliquePreview } from './oblique-renderer'
import { bakeObliqueShadows } from './oblique-shadows'

vi.mock('../../../shared/project/resources.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../shared/project/resources.js')>(),
  validateProjectBundle: vi.fn(),
  validateProjectSnapshot: vi.fn(),
}))
vi.mock('./canvas-renderer', async importOriginal => ({
  ...await importOriginal<typeof import('./canvas-renderer')>(),
  encodePng: vi.fn(),
  prepareRasterArtwork: vi.fn(),
  renderRasterProjection: vi.fn(),
}))
vi.mock('./oblique-mesh', async importOriginal => ({
  ...await importOriginal<typeof import('./oblique-mesh')>(),
  mountObliqueMesh: vi.fn(),
}))
vi.mock('./oblique-surfaces', async importOriginal => ({
  ...await importOriginal<typeof import('./oblique-surfaces')>(),
  addMapBase: vi.fn(),
  addWorldSurfaces: vi.fn(),
  addWorldWalls: vi.fn(),
  spatialPrivacyMask: vi.fn(),
}))
vi.mock('./oblique-props', () => ({ addSpatialProps: vi.fn() }))
vi.mock('./oblique-shadows', async importOriginal => ({
  ...await importOriginal<typeof import('./oblique-shadows')>(),
  bakeObliqueShadows: vi.fn(),
}))

function canvas(width: number, height = width) {
  const context = { save: vi.fn(), resetTransform: vi.fn(), restore: vi.fn(), drawImage: vi.fn(),
    getImageData: () => ({ data: [0, 0, 0, 255] }) }
  return { width, height, context, getContext: () => context } as unknown as HTMLCanvasElement & { context: typeof context }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

const floorId = 'blank-floor'
function withArtwork(bundle = fixture({ image: true })) {
  const floor = bundle.project.document.floors[floorId]
  floor.artwork = { assetId: 'image', boundsMm: floor.boundsMm }
  return bundle
}

function paintedBundle() {
  const bundle = withArtwork()
  const { document, assets } = bundle.project
  const layerId = document.entityLayers.item
  const added = new Map<string, Uint8Array>(), original = bundle.resources
  const addAsset = (id: string, color: number) => {
    const bytes = pixelPng([color, 90, 50, 255]), sha256 = sha256Bytes(bytes)
    document.assets[id] = { ...document.assets.image, id, sha256 }
    assets[sha256] = { sha256, mimeType: 'image/png', sizeBytes: bytes.length, pixelWidth: 1, pixelHeight: 1 }
    added.set(sha256, bytes)
  }
  const read = vi.fn(async (sha256: string) => added.get(sha256) ?? original.read(sha256))
  bundle.resources = { read }
  const material = (id: string, color: number, surface: 'terrain' | 'wall'): SurfaceStyle => {
    addAsset(id, color)
    const materialId = `${id}-paint`
    document.materials[materialId] = { id: materialId, name: id, catalogId: `test.${id}`, version: 1, tags: [],
      textureAssetId: id, defaultTileSizeMm: { width: 500, height: 500 }, applicableSurfaces: [surface],
      licenseRef: document.assets[id].licenseRef, origin: document.assets[id].origin }
    return { base: { materialRef: { id: materialId, version: 1 }, tileSizeMm: document.materials[materialId].defaultTileSizeMm,
      originMm: { x: 0, y: 0 }, alignment: 'world', rotationDeg: 0, tint: '#FFFFFF', opacity: 1 }, overlays: [] }
  }
  const terrain = (id: string, visibility: 'public' | 'gm', bounds: BoundsMm, surfaceStyle: SurfaceStyle): TerrainArea => {
    document.entityLayers[id] = layerId
    return { id, floorId, visibility, surfaceStyle, editLocked: false, groundElevationMm: 0, coveragePriority: 1,
      boundaryMm: rectangle(bounds).map((positionMm, i) => ({ positionMm, id: `${id}-point-${i}`, segmentId: `${id}-edge-${i}` })),
      blocksMovement: false, blocksSight: false, movementCostMultiplier: 1 }
  }
  const publicBounds = { x: 1000, y: 1000, width: 1600, height: 1600 }
  document.terrainAreas.lawn = { ...terrain('lawn', 'public', publicBounds, material('grass', 1, 'terrain')),
    relief: createTerrainRelief(publicBounds, () => 160, 1000) }
  document.terrainAreas['private-lawn'] = terrain('private-lawn', 'gm', { x: 15000, y: 15000, width: 1000, height: 1000 }, material('secret', 2, 'terrain'))
  document.vertices['wall-start'] = { id: 'wall-start', floorId, xMm: 3000, yMm: 3000, editLocked: false }
  document.vertices['wall-end'] = { id: 'wall-end', floorId, xMm: 10000, yMm: 3000, editLocked: false }
  document.walls.wall = { id: 'wall', floorId, editLocked: false, startVertexId: 'wall-start', endVertexId: 'wall-end',
    thicknessMm: 200, blocksMovement: true, blocksSight: true, topStyle: material('masonry', 3, 'wall') }
  for (const id of ['wall-start', 'wall-end', 'wall']) document.entityLayers[id] = layerId
  document.regions.mask = { id: 'mask', floorId, kind: 'manualMask', visibility: 'gm', editLocked: false,
    boundaryMm: rectangle({ x: 12000, y: 12000, width: 7500, height: 7500 }), blocksMovement: false, movementCostMultiplier: 1 }
  document.entityLayers.mask = layerId
  const defineImage = (assetId: string, color: number, defaultRenderLayer: 'ground' | 'object') => {
    addAsset(assetId, color)
    const id = `${assetId}-definition`, version = 1
    const appearance = { kind: 'image' as const, assetId, tint: null, opacity: 1 }
    document.propDefinitions[id] = { ...document.propDefinitions.definition, id, catalogId: `test.${assetId}`,
      defaultAppearance: appearance, defaultRenderLayer }
    return { definitionRef: { id, version }, appearance }
  }
  const prop = document.props.item
  document.props.item = { ...prop, ...defineImage('furniture', 5, 'object') }
  document.props['floor-decal'] = { ...prop, ...defineImage('decal', 4, 'ground'), id: 'floor-decal', renderLayer: 'ground',
    positionMm: { x: 2000, y: 2000 }, supportRef: { kind: 'terrainArea', id: 'lawn' } }
  document.entityLayers['floor-decal'] = layerId
  const { definitionRef } = defineImage('decoration', 6, 'ground')
  document.decorations ??= {}
  document.decorations.sprite = { id: 'sprite', floorId, editLocked: false, visibility: 'public',
    definitionRef, supportRef: { kind: 'terrainArea', id: 'lawn' }, positionMm: { x: 2250, y: 2400 },
    rotationDeg: 0, scalePpm: 1000000, renderOrder: 0 }
  document.entityLayers.sprite = layerId
  return { bundle, read }
}

const render = vi.mocked(renderRasterProjection)
const artwork = vi.mocked(prepareRasterArtwork)
const opened: (ImageBitmap & { close: ReturnType<typeof vi.fn> })[] = []
const uploads: number[] = []
const shadows: { projection: Projection; image: HTMLCanvasElement }[] = []
const gpu = {
  maxTextureSize: 4096, batchCount: 1, setDetailed: vi.fn(), clearColorDetails: vi.fn(), dispose: vi.fn(),
  draw: vi.fn(() => ({ drawCalls: 1, drawnTriangles: 0 })),
  replaceColorDetail: vi.fn((_source: unknown, image: HTMLCanvasElement | ImageBitmap) => { uploads.push(image.width) }),
}
const detailCalls = () => render.mock.calls.filter(([, , options]) => options.spatialTexture === 'detail')
const detailEdges = () => detailCalls().map(([, , options]) => options.longEdgePx)
const rasterCanvas = (projection: Projection, { longEdgePx }: { longEdgePx: number }) => {
  const { width, height } = projection.bounds, scale = longEdgePx / Math.max(width, height)
  return canvas(Math.round(width * scale), Math.round(height * scale))
}
const preparePreview = (viewport = canvas(1280), bundle: ProjectBundle = fixture()) =>
  prepareObliquePreview(viewport, bundle, { audience: 'gm' })

beforeEach(() => {
  vi.resetAllMocks()
  opened.length = uploads.length = shadows.length = 0
  gpu.maxTextureSize = 4096
  vi.stubGlobal('document', { createElement: () => canvas(0) })
  vi.stubGlobal('createImageBitmap', vi.fn(async () => {
    const image = { width: 1, height: 1, close: vi.fn() } as unknown as typeof opened[number]
    opened.push(image)
    return image
  }))
  vi.mocked(validateProjectBundle).mockImplementation(async input => input as Awaited<ReturnType<typeof validateProjectBundle>>)
  vi.mocked(validateProjectSnapshot).mockImplementation(async input => input as Awaited<ReturnType<typeof validateProjectSnapshot>>)
  vi.mocked(mountObliqueMesh).mockReturnValue(gpu)
  vi.mocked(bakeObliqueShadows).mockImplementation(async (projection, _ground, _walls, makeCanvas) => {
    const image = makeCanvas(8, 8)
    shadows.push({ projection, image })
    return image
  })
  artwork.mockImplementation(async (_sources, raster) => {
    raster.styled = new Map([...raster.byAssetId.keys()].map(id => [id, canvas(1)]))
  })
  render.mockImplementation(async (_sources, projection, options) => rasterCanvas(projection, options))
})

afterEach(() => vi.unstubAllGlobals())

describe('oblique close-up refinement', () => {
  it('supersedes a lower bake without waiting for it and skips tiers superseded before drawing', async () => {
    const preview = await preparePreview()
    const started = deferred<AbortSignal>(), stale = deferred<HTMLCanvasElement>()
    const staleCanvas = canvas(2048)
    render.mockImplementationOnce(async (_sources, _projection, options) => {
      started.resolve(options.signal!)
      return stale.promise
    })
    try {
      const lower = expect(preview.refine(1.5)).rejects.toMatchObject({ name: 'AbortError' })
      const lowerSignal = await started.promise
      const intermediate = expect(preview.refine(2)).rejects.toMatchObject({ name: 'AbortError' })
      await preview.refine(3.5)
      await Promise.all([lower, intermediate])
      expect(lowerSignal.aborted).toBe(true)
      expect(detailEdges()).toEqual([2048, 3104])
      expect(uploads).toEqual([3104])

      stale.resolve(staleCanvas)
      await vi.waitFor(() => expect([staleCanvas.width, staleCanvas.height]).toEqual([0, 0]))
      expect(uploads).toEqual([3104])
      expect(gpu.draw).toHaveBeenCalledOnce()
    } finally { preview.dispose() }
  })

  it('shares an active higher-tier bake with lower callers and cancels only callers that leave', async () => {
    const preview = await preparePreview()
    const started = deferred<AbortSignal>(), paint = deferred<HTMLCanvasElement>()
    render.mockImplementationOnce(async (_sources, _projection, options) => {
      started.resolve(options.signal!)
      return paint.promise
    })
    try {
      const high = preview.refine(3.5), active = await started.promise
      const controller = new AbortController()
      const cancelled = expect(preview.refine(1.5, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
      const joined = vi.fn()
      const lower = preview.refine(2).then(joined)
      controller.abort()
      await cancelled
      expect(active.aborted).toBe(false)
      expect(joined).not.toHaveBeenCalled()
      paint.resolve(canvas(3104))
      await Promise.all([high, lower, preview.refine(3.5)])
      await preview.refine(3.5)
      expect(joined).toHaveBeenCalledOnce()
      expect(detailEdges()).toEqual([3104])
      expect(uploads).toEqual([3104])
    } finally { preview.dispose() }
  })

  it('finishes preparing a floor only once when a higher tier arrives during artwork preparation', async () => {
    const preview = await preparePreview(canvas(1280), withArtwork())
    const started = deferred<AbortSignal>(), finish = deferred<void>()
    artwork.mockImplementationOnce(async (_sources, _raster, _projection, signal) => {
      started.resolve(signal!)
      await finish.promise
    })
    try {
      const lower = expect(preview.refine(1.5)).rejects.toMatchObject({ name: 'AbortError' })
      const signal = await started.promise
      const higher = preview.refine(3.5)
      await lower
      expect(signal.aborted).toBe(false)
      finish.resolve()
      await higher
      expect(artwork).toHaveBeenCalledTimes(2)
      expect(opened).toHaveLength(2)
      expect(detailEdges()).toEqual([3104])
      expect(uploads).toEqual([3104])
    } finally { preview.dispose() }
  })

  it('reuses one prepared raster for each audience with only that floor atlas’s assets and shadows', async () => {
    const { bundle, read } = paintedBundle()
    const gm = await preparePreview(canvas(1280), bundle)
    try {
      const initialReads = read.mock.calls.length
      const initialBitmaps = opened.slice()
      expect(initialBitmaps).toHaveLength(7)
      for (const bitmap of initialBitmaps) expect(bitmap.close).toHaveBeenCalledOnce()
      await gm.refine(1.5)
      await gm.refine(2)
      await gm.refine(3)
      const gmCalls = detailCalls()
      const gmRaster = gmCalls[0][2].spatialRaster!
      const gmIds = ['decal', 'grass', 'image', 'secret']
      expect([...gmRaster.byAssetId.keys()]).toEqual(gmIds)
      const hashes = gmIds.map(id => bundle.project.document.assets[id].sha256)
      expect(read.mock.calls.slice(initialReads)).toEqual(hashes.map(hash => [hash]))
      expect(opened).toHaveLength(initialBitmaps.length + gmIds.length)
      expect(artwork).toHaveBeenCalledTimes(2)
      expect(gmCalls).toHaveLength(3)
      for (const [, projection, options] of gmCalls) {
        expect(projection.assetIds).toEqual(gmIds)
        expect(options.spatialRaster).toBe(gmRaster)
      }

      const playerCanvas = canvas(2048)
      const player = await prepareObliquePreview(canvas(1280), bundle, { audience: 'player' })
      try {
        render.mockResolvedValueOnce(playerCanvas)
        await player.refine(1.5)
        const [, projection, options] = detailCalls()[3]
        expect(projection.audience).toBe('player')
        expect(projection.assetIds).toEqual(['decal', 'grass', 'image'])
        expect([...options.spatialRaster!.byAssetId.keys()]).toEqual(projection.assetIds)
        expect(options.spatialRaster!.byAssetId.get('image')).not.toBe(gmRaster.byAssetId.get('image'))
        expect(shadows[1].projection.terrain.map(area => area.id)).toEqual(['lawn'])
        expect(playerCanvas.context.drawImage).toHaveBeenCalledExactlyOnceWith(shadows[1].image, 0, 0, 2048, 2048)
      } finally { player.dispose() }
    } finally { gm.dispose() }
  })

  it('releases cached bitmaps and styled canvases on performance mode and disposal', async () => {
    const preview = await preparePreview(canvas(1280), withArtwork())
    try {
      await preview.refine(1.5)
      const original = opened.at(-1)!
      const originalStyle = detailCalls()[0][2].spatialRaster!.styled!.get('image')!
      expect(original.close).not.toHaveBeenCalled()
      expect(originalStyle.width).toBe(1)

      const started = deferred<AbortSignal>(), paint = deferred<HTMLCanvasElement>()
      const staleCanvas = canvas(2560)
      render.mockImplementationOnce(async (_sources, _projection, options) => {
        started.resolve(options.signal!)
        return paint.promise
      })
      const interrupted = expect(preview.refine(2)).rejects.toMatchObject({ name: 'AbortError' })
      const signal = await started.promise
      expect(preview.setMode('performance')).toBe(true)
      await interrupted
      expect(signal.aborted).toBe(true)
      expect(original.close).toHaveBeenCalledOnce()
      expect([originalStyle.width, originalStyle.height]).toEqual([0, 0])
      expect(gpu.clearColorDetails).toHaveBeenCalledOnce()
      await preview.refine(2)
      expect(detailEdges()).toEqual([2048, 2560])

      preview.setMode('normal')
      await preview.refine(1.5)
      paint.resolve(staleCanvas)
      await vi.waitFor(() => expect([staleCanvas.width, staleCanvas.height]).toEqual([0, 0]))
      expect(uploads).toEqual([2048, 2048])

      const restored = opened.at(-1)!
      const restoredStyle = detailCalls()[2][2].spatialRaster!.styled!.get('image')!
      expect(restored).not.toBe(original)
      expect(restored.close).not.toHaveBeenCalled()
      expect(restoredStyle.width).toBe(1)
      preview.dispose()
      expect(original.close).toHaveBeenCalledOnce()
      expect(restored.close).toHaveBeenCalledOnce()
      expect([restoredStyle.width, restoredStyle.height]).toEqual([0, 0])
      expect([shadows[0].image.width, shadows[0].image.height]).toEqual([0, 0])
      await expect(preview.refine(2)).rejects.toMatchObject({ name: 'AbortError' })
    } finally { preview.dispose() }
    expect(gpu.dispose).toHaveBeenCalledOnce()
  })

  it.each(['performance', 'dispose'] as const)('cancels in-flight artwork on %s and clears late canvases', async action => {
    const preview = await preparePreview(canvas(1280), withArtwork())
    const started = deferred<AbortSignal>(), finish = deferred<void>()
    const early = canvas(1), late = canvas(1)
    artwork.mockImplementationOnce(async (_sources, raster, _projection, signal) => {
      raster.styled = new Map([['image', early]])
      started.resolve(signal!)
      await finish.promise
      raster.styled.set('image', late)
    })
    try {
      const refine = expect(preview.refine(1.5)).rejects.toMatchObject({ name: 'AbortError' })
      const signal = await started.promise
      const bitmap = opened.at(-1)!
      if (action === 'performance') preview.setMode('performance')
      else preview.dispose()
      expect(signal.aborted).toBe(true)
      expect(bitmap.close).toHaveBeenCalledOnce()
      expect([early.width, early.height]).toEqual([0, 0])
      await refine
      finish.resolve()
      await vi.waitFor(() => expect([late.width, late.height]).toEqual([0, 0]))
      expect(detailCalls()).toHaveLength(0)
      expect(gpu.replaceColorDetail).not.toHaveBeenCalled()
      expect(gpu.draw).not.toHaveBeenCalled()
    } finally { preview.dispose() }
  })

  it('clears a failed upload’s canvas and reuses the raster when retrying its tier', async () => {
    const preview = await preparePreview(canvas(1280), withArtwork())
    const failed = canvas(2048)
    render.mockResolvedValueOnce(failed)
    gpu.replaceColorDetail.mockImplementationOnce(() => { throw new Error('upload failed') })
    try {
      await expect(preview.refine(1.5)).rejects.toThrow('upload failed')
      expect([failed.width, failed.height]).toEqual([0, 0])
      await preview.refine(1.5)
      expect(uploads).toEqual([2048])
      expect(detailCalls()[0][2].spatialRaster).toBe(detailCalls()[1][2].spatialRaster)
      expect(artwork).toHaveBeenCalledTimes(2)
    } finally { preview.dispose() }
  })

  it('rounds up at exact tier boundaries and caps detail with the remaining pixel budget', async () => {
    const viewport = canvas(700), preview = await preparePreview(viewport)
    try {
      expect(render.mock.calls[0][2].longEdgePx).toBe(768)
      viewport.width = 768
      await preview.refine(.65)
      for (const edge of [769, 1024, 1025, 1536, 1537, 2048, 2049, 2560, 2561, 3072, 3073, 4096]) {
        viewport.width = edge
        await preview.refine(1)
      }
      expect(uploads).toEqual([1024, 1536, 2048, 2560, 3072, 3377])
      expect(768 ** 2 + 3377 ** 2).toBeLessThanOrEqual(12_000_000)
      expect(768 ** 2 + 3378 ** 2).toBeGreaterThan(12_000_000)
    } finally { preview.dispose() }
  })

  it('includes both mounted floors in the detail budget and shares their decoded source', async () => {
    const bundle = withArtwork(), scene = bundle.project.document, upper = 'upper-floor'
    scene.floors[floorId].outputBoundsMm = scene.floors[floorId].boundsMm
    scene.floors[upper] = { ...scene.floors[floorId], id: upper, name: 'Upper', underlayFloorId: floorId }
    const lowerLayer = scene.userLayers[scene.entityLayers.item]
    scene.userLayers.upper = { ...lowerLayer, id: 'upper', floorId: upper }
    const preview = await prepareObliquePreview(canvas(1280), bundle, { floorId: upper, audience: 'gm' })
    try {
      await preview.refine(4)
      expect(uploads).toEqual([1908, 1908])
      expect(detailCalls().map(([, projection]) => projection.floorId)).toEqual([floorId, upper])
      expect(opened).toHaveLength(2)
      expect(2 * (1536 ** 2 + 1908 ** 2)).toBeLessThanOrEqual(12_000_000)
      expect(2 * (1536 ** 2 + 1909 ** 2)).toBeGreaterThan(12_000_000)
    } finally { preview.dispose() }
    expect(opened[1].close).toHaveBeenCalledOnce()
  })

  it('uses the GPU limit and skips a second upload when the last tier covers the remaining budget', async () => {
    gpu.maxTextureSize = 3085
    const preview = await preparePreview()
    try {
      await preview.refine(2.35)
      await preview.refine(4)
      expect(detailEdges()).toEqual([3085])
      expect(uploads).toEqual([3085])
    } finally { preview.dispose() }
  })

  it('prepares formal output independently of the preview detail raster', async () => {
    const bundle = withArtwork(), preview = await preparePreview(canvas(1280), bundle)
    vi.mocked(encodePng).mockResolvedValue(new Blob([], { type: 'image/png' }))
    try {
      await preview.refine(2)
      const raster = detailCalls()[0][2].spatialRaster
      await preview.exportPng({ longEdgePx: 1024 })
      preview.setMode('performance')
      await preview.exportPng({ longEdgePx: 1024 })
      expect(validateProjectSnapshot).toHaveBeenCalledOnce()
      expect(validateProjectBundle).toHaveBeenCalledTimes(2)
      expect(encodePng).toHaveBeenCalledTimes(2)
      for (const [, , options] of render.mock.calls.slice(-2)) {
        expect(options).toMatchObject({ spatialTexture: 'base', longEdgePx: 1536 })
        expect(options.spatialRaster).not.toBe(raster)
      }
      expect(vi.mocked(mountObliqueMesh).mock.calls.map(args => args[5])).toEqual([false, true, true])
    } finally { preview.dispose() }
  })
})
