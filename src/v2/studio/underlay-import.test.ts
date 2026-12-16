import { createBlankWorld, getTacticalGrid } from '@sceneweave/core'
import { describe, expect, it } from 'vitest'
import { prepareUnderlayMap, type UnderlayImage } from './underlay-import.js'

const fallback = createBlankWorld({ theme: 'indoor' }).floors[0].boundsMm
const grid = getTacticalGrid({})
const inn: UnderlayImage = {
  width: 1152, height: 768,
  asset: { id: 'reference', mimeType: 'image/png', dataUrl: 'data:image/png;base64,', pixelWidth: 1152, pixelHeight: 768 },
}

describe('starting a map from a reference image', () => {
  it('centres the image in the default interior and keeps the original asset private', () => {
    expect(prepareUnderlayMap(inn, fallback, grid)).toEqual({
      asset: inn.asset,
      underlay: {
        assetId: inn.asset.id, opacity: 0.45, visibility: 'gm',
        boundsMm: { x: 0, y: 1000, width: 18000, height: 12000 },
      },
      size: { widthMm: 18000, heightMm: 14000, grid },
    })
  })

  it('matches the map to the measured width and rounds the other axis to world millimetres', () => {
    const scaledGrid = { ...grid, sizeMm: 1524 }
    expect(prepareUnderlayMap(inn, fallback, scaledGrid, 12001)).toMatchObject({
      asset: inn.asset,
      underlay: { boundsMm: { x: 0, y: 0, width: 12001, height: 8001 }, visibility: 'gm' },
      size: { widthMm: 12001, heightMm: 8001, grid: scaledGrid },
    })
  })

  it('fills an edge-aligned grid while fitting the original raster and preserving explicit offsets on request', () => {
    const image = { ...inn, width: 2048, height: 1365 }
    const aligned = prepareUnderlayMap(image, fallback, grid, 12000, { x: 0, y: 0 }, 8 / 12)
    expect(aligned).toMatchObject({
      asset: image.asset,
      underlay: { boundsMm: { x: 0, y: 0, width: 12000, height: 7998 } },
      size: { widthMm: 12000, heightMm: 8000, grid },
    })
    const measured = prepareUnderlayMap(image, fallback, grid, 12000, { x: 0.1935, y: 0.5534 })
    expect(measured).toMatchObject({
      underlay: { boundsMm: { x: 0, y: 0, width: 12000, height: 7998 } },
      size: { widthMm: 12000, heightMm: 7998, grid: { originMm: { x: 1, y: 3 } } },
    })
    const taller = prepareUnderlayMap({ ...image, height: 1366 }, fallback, grid, 12000, { x: 0, y: 0 }, 8 / 12)
    expect(taller?.underlay.boundsMm).toEqual({ x: 0, y: 0, width: 11994, height: 8000 })
  })

  it('rejects unusable millimetres and dimensions that overflow after scaling', () => {
    const wide = { ...inn, width: 3000, height: 1 }
    const tall = { ...inn, width: 1, height: 3000 }
    expect(prepareUnderlayMap(wide, fallback, grid, 1)).toBeNull()
    expect(prepareUnderlayMap(tall, fallback, grid, Number.MAX_SAFE_INTEGER)).toBeNull()
    expect(prepareUnderlayMap(inn, fallback, grid, 0.5)).toBeNull()
  })
})
