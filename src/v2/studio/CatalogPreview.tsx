import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createBlankWorld, filterWorldForAudience, propRotationAxes, type MaterialCategory, type WeatheringLevel } from '@sceneweave/core'
import { renderWorldView2D } from '@sceneweave/render-canvas2d'
import { arrangeFurniture, catalogProp, type FurnitureSet } from './furniture.js'
import type { PropCatalogItem } from './studio-types.js'
import type { UnifiedAssetEntry } from './asset-catalog-types.js'

// A fixed, empty stage keeps previews independent of the open map and its private content.
const stage = filterWorldForAudience(createBlankWorld({ theme: 'indoor' }), 'gm')
const centerMm = { x: 5000, y: 5000 }
const side = 160

export function useVisiblePreview<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const node = ref.current
    if (!node || visible) return
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(items => {
      if (!items.some(item => item.isIntersecting)) return
      observer.disconnect()
      setVisible(true)
    }, { rootMargin: '120px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [visible])
  return { ref, visible }
}

export const CatalogPreview = memo(function CatalogPreview({ item, entry, packId, weatheringLevel }: {
  item: PropCatalogItem | FurnitureSet
  entry?: UnifiedAssetEntry
  packId?: string
  weatheringLevel?: WeatheringLevel
}) {
  const { ref: canvas, visible } = useVisiblePreview<HTMLCanvasElement>()
  const preview = useMemo(() => {
    const parts = 'parts' in item ? arrangeFurniture(item, centerMm, 0) : [{ ...catalogProp(item), positionMm: centerMm }]
    const props = parts.map((part, index) => ({
      ...part, id: String(index), floorId: stage.floor.id,
      ...(entry?.sizeMm ? { sizeMm: entry.sizeMm } : {}),
      ...(entry?.packAssetId ? { packAssetId: entry.packAssetId } : {}),
      ...(entry?.modelVariant !== undefined ? { modelVariant: entry.modelVariant } : {}),
      ...(entry?.volumeKind ? { volumeKind: entry.volumeKind } : {}),
    }))
    return { ...stage, packId: entry?.packId ?? packId ?? stage.packId,
      environment: { ...stage.environment, weathering: weatheringLevel }, props, terrainAreas: [] }
  }, [item, entry, packId, weatheringLevel])
  useLayoutEffect(() => {
    if (!visible) return
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    let radius = 1
    for (const { sizeMm, positionMm, rotationDeg } of preview.props) {
      const { cos, sin } = propRotationAxes(rotationDeg)
      radius = Math.max(radius,
        Math.abs(positionMm.x - centerMm.x) + (Math.abs(cos) * sizeMm.width + Math.abs(sin) * sizeMm.depth) / 2,
        Math.abs(positionMm.y - centerMm.y) + (Math.abs(sin) * sizeMm.width + Math.abs(cos) * sizeMm.depth) / 2)
    }
    renderWorldView2D(ctx, preview, {
      centerMm, zoomPxPerM: side * 420 / radius, widthPx: side, heightPx: side,
    }, { showGrid: false, transparentBackground: true })
  }, [canvas, preview, visible])
  return <canvas ref={canvas} className="sw-catalog-preview" width={side} height={side} aria-hidden="true" />
})

export function CatalogSurfacePreview({ material, packId }: { material: MaterialCategory; packId?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    renderWorldView2D(ctx, {
      ...stage,
      packId: packId ?? stage.packId,
      terrainAreas: [{
        id: 'sample', floorId: stage.floor.id, kind: material === 'water-stream' ? 'water' : 'ground',
        material, elevationMm: 0, priority: 1, visibility: 'public',
        polygonMm: [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 10000 }, { x: 0, y: 10000 }],
      }],
    }, { centerMm, zoomPxPerM: 26, widthPx: side, heightPx: side }, { showGrid: false, transparentBackground: true })
  }, [material, packId])
  return <canvas ref={canvas} width={side} height={side} className="sw-lib-surface-sample" aria-hidden="true" />
}
