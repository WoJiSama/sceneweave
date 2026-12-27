import { PerspectiveCamera, Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'
import { collectMapLabels, createBlankWorld, filterSceneForAudience } from '@sceneweave/core'
import { compileSpatialQuery, createTerrainProvider, prepareSpatialScene } from '@sceneweave/terrain'
import { MapLabelLayer3D, visibleLabelPoint } from './map-labels.js'

function model() {
  const doc = createBlankWorld({ widthMm: 16000, heightMm: 16000 })
  const polygonMm = [{ x: 2000, y: 2000 }, { x: 12000, y: 2000 }, { x: 12000, y: 12000 }, { x: 2000, y: 12000 }]
  doc.excavations = [{ id: 'mine', floorId: 'ground', terrainFloorId: 'ground', polygonMm, visibility: 'public',
    bottomElevationMm: -6000, clearHeightMm: 4000 }]
  doc.floors.push({ ...doc.floors[0], index: 1, id: 'other', elevationMm: 2000, terrainDomain: 'none' })
  doc.terrainAreas.push({ ...doc.terrainAreas[0], id: 'quarry', polygonMm, elevationMm: -6000, priority: 1,
    mapLabel: { name: '采石场' }, spaceId: 'mine' })
  const scene = prepareSpatialScene(filterSceneForAudience(doc, 'player'))
  const ground = scene.floors.find(f => f.floor.id === 'ground')!
  const other = scene.floors.find(f => f.floor.id === 'other')!
  return { ground, other, provider: createTerrainProvider(ground), query: compileSpatialQuery(scene) }
}

describe('map labels across a composed world', () => {
  it('uses the cave floor for terrain labels, even when the host is directly overhead', () => {
    const { ground, provider } = model()
    const entry = collectMapLabels(ground)[0]
    expect(entry).toMatchObject({ spaceId: 'mine', name: '采石场' })
    expect(visibleLabelPoint(ground, entry, new Vector3(7, -3, 7), 'floor', undefined, provider)?.y).toBeCloseTo(-5.88)
  })

  it('only shows a visible sibling name from the same project and audience, with no repeat traces at rest', () => {
    const { ground, other, provider, query } = model()
    const ctx = { setTransform: vi.fn(), clearRect: vi.fn(), measureText: () => ({ width: 60 }),
      beginPath: vi.fn(), roundRect: vi.fn(), fill: vi.fn(), stroke: vi.fn(), fillText: vi.fn() }
    const label = new MapLabelLayer3D({ getContext: () => ctx, ownerDocument: {} } as unknown as HTMLCanvasElement, 'full')
    const camera = new PerspectiveCamera(45, 1, .05, 200)
    const trace = vi.fn(query.traceSegment)
    const spatial = { ...query, traceSegment: trace }
    const layer = { view: ground, terrainProvider: provider, architecture: {} }
    const draw = (floors: typeof layer[]) => label.draw(other, camera, 400, 400, 'floor', undefined, undefined, spatial, floors)
    const lookDown = (y: number) => {
      camera.position.set(7, y, 7.5)
      camera.lookAt(7, -6, 7)
      camera.updateMatrixWorld()
    }
    const visible = [layer]
    lookDown(14)
    draw(visible)
    expect(ctx.fillText).not.toHaveBeenCalled()
    lookDown(-3)
    draw([{ ...layer, view: { ...ground, audience: 'gm' } }, { ...layer, view: { ...ground, sourceId: 'another' } }])
    expect(ctx.fillText).not.toHaveBeenCalled()
    draw(visible)
    draw(visible)
    expect(ctx.fillText.mock.calls.map(call => call[0])).toEqual(['采石场'])
    expect(trace).toHaveBeenCalledTimes(2)
  })

  it('tests visibility only for signs that fit, but rechecks the moving sight line before every draw', () => {
    const { ground } = model()
    const quarry = ground.terrainAreas.find(area => area.id === 'quarry')!
    const areas = Array.from({ length: 100 }, (_, i) => ({ ...quarry, id: 'q' + i, mapLabel: { name: 'sign ' + i } }))
    const view = { ...ground, terrainAreas: areas }
    const ctx = { setTransform: vi.fn(), clearRect: vi.fn(), measureText: vi.fn(() => ({ width: 48 })),
      beginPath: vi.fn(), roundRect: vi.fn(), fill: vi.fn(), stroke: vi.fn(), fillText: vi.fn() }
    const label = new MapLabelLayer3D({ getContext: () => ctx, ownerDocument: {} } as unknown as HTMLCanvasElement, 'full')
    const camera = new PerspectiveCamera(45, 1, .05, 200)
    const shelter = { maxHeight: 5, contains: () => false, exposedFraction: vi.fn(() => 1) }
    const drawAt = (x: number) => {
      camera.position.set(x, 8, 8)
      camera.lookAt(x, -6, 7)
      camera.updateMatrixWorld()
      label.draw(view, camera, 600, 600, 'exterior', shelter)
    }
    drawAt(7)
    drawAt(7.05)
    expect(shelter.exposedFraction).toHaveBeenCalledTimes(2)
    expect(ctx.measureText).toHaveBeenCalledTimes(100)
    expect(ctx.fillText.mock.calls.map(call => call[0])).toEqual(['sign 0', 'sign 0'])
    shelter.exposedFraction.mockReturnValueOnce(.5)
    drawAt(7.1)
    expect(ctx.fillText.mock.calls.at(-1)?.[0]).toBe('sign 1')
    expect(shelter.exposedFraction).toHaveBeenCalledTimes(4)
    drawAt(50)
    drawAt(51)
    expect(shelter.exposedFraction).toHaveBeenCalledTimes(4)
    expect(ctx.fillText).toHaveBeenCalledTimes(3)
    expect(ctx.clearRect).toHaveBeenCalledTimes(3)
  })

  it('leaves an empty label canvas idle while orbiting', () => {
    const { other } = model()
    const getContext = vi.fn()
    const layer = new MapLabelLayer3D({ getContext, ownerDocument: {} } as unknown as HTMLCanvasElement, 'auto')
    const camera = new PerspectiveCamera()
    for (let i = 0; i < 60; i++) {
      camera.position.set(i, 8, -5)
      camera.lookAt(7, 0, 7)
      camera.updateMatrixWorld()
      layer.draw(other, camera, 900, 900, 'floor')
    }
    expect(getContext).not.toHaveBeenCalled()
  })
})
