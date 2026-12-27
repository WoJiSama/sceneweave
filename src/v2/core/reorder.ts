import type { Id, WorldDocumentV2 } from './world.js'

export type ZOrderTarget = { kind: 'prop' | 'terrainArea'; id: Id }
export type ZOrderDirection = 'front' | 'back'

function isLayerLockedLocal(doc: Pick<WorldDocumentV2, 'layers'>, layerId?: Id): boolean {
  return layerId !== undefined && !!doc.layers?.some(layer => layer.id === layerId && layer.locked)
}

/** Reorder a prop within its floor/layer array order, or shift a terrain area's priority above/below same-kind peers. */
export function applyReorderEntityZ(
  doc: WorldDocumentV2,
  floorId: Id,
  target: ZOrderTarget,
  direction: ZOrderDirection,
): WorldDocumentV2 | null {
  if (direction !== 'front' && direction !== 'back') return null

  if (target.kind === 'terrainArea') {
    const index = doc.terrainAreas.findIndex(area => area.id === target.id && area.floorId === floorId)
    if (index < 0) return null
    const area = doc.terrainAreas[index]
    if (isLayerLockedLocal(doc, area.layerId)) return null
    const others = doc.terrainAreas.filter(other =>
      other.floorId === floorId && other.kind === area.kind && other.id !== area.id)
    if (!others.length) return null

    if (direction === 'front') {
      const maxOther = others.reduce((max, other) => Math.max(max, other.priority), -Infinity)
      if (area.priority > maxOther) return null
      const nextPriority = maxOther + 1
      if (!Number.isSafeInteger(nextPriority)) return null
      return {
        ...doc,
        terrainAreas: doc.terrainAreas.with(index, { ...area, priority: nextPriority }),
      }
    }

    const minOther = others.reduce((min, other) => Math.min(min, other.priority), Infinity)
    if (area.priority < minOther) return null
    const nextPriority = minOther - 1
    if (!Number.isSafeInteger(nextPriority)) return null
    return {
      ...doc,
      terrainAreas: doc.terrainAreas.with(index, { ...area, priority: nextPriority }),
    }
  }

  if (target.kind === 'prop') {
    const index = doc.props.findIndex(prop => prop.id === target.id && prop.floorId === floorId)
    if (index < 0) return null
    const targetProp = doc.props[index]
    if (isLayerLockedLocal(doc, targetProp.layerId)) return null

    let firstPeer = -1
    let lastPeer = -1
    for (let i = 0; i < doc.props.length; i++) {
      const prop = doc.props[i]
      if (prop.floorId === floorId && prop.layer === targetProp.layer) {
        if (firstPeer < 0) firstPeer = i
        lastPeer = i
      }
    }
    if (firstPeer < 0 || firstPeer === lastPeer) return null

    if (direction === 'front') {
      if (index === lastPeer) return null
      const nextProps = doc.props.slice()
      nextProps.splice(index, 1)
      // Since index < lastPeer, removing index shifts lastPeer down by 1; insert right after it.
      nextProps.splice(lastPeer, 0, targetProp)
      return { ...doc, props: nextProps }
    }

    if (index === firstPeer) return null
    const nextProps = doc.props.slice()
    nextProps.splice(index, 1)
    nextProps.splice(firstPeer, 0, targetProp)
    return { ...doc, props: nextProps }
  }

  return null
}
