export interface RectBox {
  x: number
  y: number
  width: number
  height: number
}

export function clipRect(box: RectBox, viewport: RectBox): RectBox | null {
  const x = Math.max(box.x, viewport.x)
  const y = Math.max(box.y, viewport.y)
  const width = Math.min(box.x + box.width, viewport.x + viewport.width) - x
  const height = Math.min(box.y + box.height, viewport.y + viewport.height) - y
  return width > 0 && height > 0 ? { x, y, width, height } : null
}

export function unionRectArea(rects: readonly RectBox[]): number {
  const spans = rects.filter(rect => rect.width > 0 && rect.height > 0).map(rect => ({
    left: rect.x,
    right: rect.x + rect.width,
    top: rect.y,
    bottom: rect.y + rect.height,
  })).sort((a, b) => a.top - b.top)
  const edges = [...new Set(spans.flatMap(span => [span.left, span.right]))].sort((a, b) => a - b)
  let area = 0

  // Between successive x edges the active set is constant. Merge its y intervals once per strip.
  for (let i = 1; i < edges.length; i++) {
    const left = edges[i - 1]
    const right = edges[i]
    let bottom = -Infinity
    let coveredHeight = 0
    for (const span of spans) {
      if (span.left >= right || span.right <= left || span.bottom <= bottom) continue
      coveredHeight += span.bottom - Math.max(span.top, bottom)
      bottom = span.bottom
    }
    area += (right - left) * coveredHeight
  }
  return area
}

export function computeUnobstructedCanvasMetrics(canvas: RectBox, occluders: readonly RectBox[]) {
  const canvasArea = Math.max(0, canvas.width) * Math.max(0, canvas.height)
  const clipped = occluders.map(box => clipRect(box, canvas)).filter(box => box !== null)
  const occludedArea = Math.min(canvasArea, unionRectArea(clipped))
  const unobstructedArea = canvasArea - occludedArea
  return {
    canvasArea,
    occludedArea,
    unobstructedArea,
    unobstructedRatio: canvasArea > 0 ? unobstructedArea / canvasArea : 0,
  }
}

/** The overlap must exceed the tolerance along both axes. Edge contact has zero area. */
export function hasRectOverlap(a: RectBox, b: RectBox, tolerancePx = 0): boolean {
  const overlap = clipRect(a, b)
  const tolerance = Math.max(0, tolerancePx)
  return overlap !== null && overlap.width > tolerance && overlap.height > tolerance
}

/** Controls may have different heights. Compare their vertical centers and require a shared row. */
export function checkSingleRowNoOverflow(
  container: RectBox, children: readonly RectBox[], maxRowDriftPx = 4,
): boolean {
  if (container.width <= 0 || container.height <= 0) return false
  const right = container.x + container.width
  const bottom = container.y + container.height
  let minCenter = Infinity
  let maxCenter = -Infinity
  let rowTop = container.y
  let rowBottom = bottom

  for (const child of children) {
    const childBottom = child.y + child.height
    if (child.width <= 0 || child.height <= 0 || child.x < container.x || child.x + child.width > right
      || child.y < container.y || childBottom > bottom) return false
    const center = child.y + child.height / 2
    minCenter = Math.min(minCenter, center)
    maxCenter = Math.max(maxCenter, center)
    rowTop = Math.max(rowTop, child.y)
    rowBottom = Math.min(rowBottom, childBottom)
  }
  return maxCenter - minCenter <= Math.max(0, maxRowDriftPx) && rowTop < rowBottom
}
