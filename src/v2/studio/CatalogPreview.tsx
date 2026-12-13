import { memo, useLayoutEffect, useRef } from 'react'
import { createBlankWorld, filterWorldForAudience, propRotationAxes } from '@sceneweave/core'
import { renderWorldView2D } from '@sceneweave/render-canvas2d'
import { arrangeFurniture, catalogProp, type FurnitureSet } from './furniture.js'
import type { PropCatalogItem } from './studio-types.js'

// A fixed, empty stage keeps previews independent of the open map and its private content.
const stage = filterWorldForAudience(createBlankWorld({ theme: 'indoor' }), 'gm')
const centerMm = { x: 5000, y: 5000 }
const side = 80

export const CatalogPreview = memo(function CatalogPreview({ item }: { item: PropCatalogItem | FurnitureSet }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    const parts = 'parts' in item ? arrangeFurniture(item, centerMm, 0) : [{ ...catalogProp(item), positionMm: centerMm }]
    const props = parts.map((part, index) => ({ ...part, id: String(index), floorId: stage.floor.id }))
    let radius = 1
    for (const { sizeMm, positionMm, rotationDeg } of props) {
      const { cos, sin } = propRotationAxes(rotationDeg)
      radius = Math.max(radius,
        Math.abs(positionMm.x - centerMm.x) + (Math.abs(cos) * sizeMm.width + Math.abs(sin) * sizeMm.depth) / 2,
        Math.abs(positionMm.y - centerMm.y) + (Math.abs(sin) * sizeMm.width + Math.abs(cos) * sizeMm.depth) / 2)
    }
    renderWorldView2D(ctx, { ...stage, props, terrainAreas: [] }, {
      centerMm, zoomPxPerM: side * 420 / radius, widthPx: side, heightPx: side,
    }, { showGrid: false, transparentBackground: true })
  }, [item])
  return <canvas ref={canvas} className="sw-catalog-preview" width={side} height={side} aria-hidden="true" />
})
