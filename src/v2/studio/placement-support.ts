import {
  filterSceneForAudience, type AudienceSceneV2, type Id, type LightV2, type PointMm,
  type PropV2, type WorldDocumentV2, type WorldViewV2,
} from '@sceneweave/core'
import {
  bindGeologyToView, evaluateEntitySupport, geologyForView,
  NO_SUPPORT_PLANE, resolveSupportPlacement, supportDiagnosticSteps, type SupportEntity,
} from '@sceneweave/terrain'
import type { EditorDraft2D, HitResult2D } from '@sceneweave/render-canvas2d'
import type { projectWorkspace } from './spatial-scene.js'

// This is a view preference. Never change the document, its support graph,
// or the masks and visibility decisions already made for this audience.
export function groundOnly(view: WorldViewV2): WorldViewV2 {
  if (!view.props.some(item => item.airborne) && !view.lights.some(item => item.airborne)) return view
  return bindGeologyToView({ ...view, props: view.props.filter(item => !item.airborne),
    lights: view.lights.filter(item => !item.airborne) }, geologyForView(view))
}

export function groundProjection(source: ReturnType<typeof projectWorkspace>) {
  const scene = source.scene && { ...source.scene, floors: source.scene.floors.map(groundOnly) }
  const view = scene?.floors.find(f => f.floor.id === source.view.floor.id) ?? groundOnly(source.view)
  return { ...source, scene, view, plan: source.plan === source.view ? view : groundOnly(source.plan) }
}

// Create the heavy query only after a GM gesture or the deferred inspection.
// The single-floor editor may have no precomputed spatial scene.
export function placementChecks(doc: WorldDocumentV2, view: WorldViewV2, scene?: AudienceSceneV2) {
  if (view.audience !== 'gm') return
  let cached = scene
  const source = () => cached ??= filterSceneForAudience(doc, 'gm')
  const { floor } = view
  const autoExpands = floor.terrainDomain !== 'patches' && floor.terrainDomain !== 'none'
  function sourceForPoints(points: readonly PointMm[]) {
    if (!autoExpands || !points.length) return source()
    const { x, y, width, height } = floor.boundsMm
    let minX = x, minY = y, maxX = x + width, maxY = y + height
    for (const p of points) {
      if (p.x < minX) minX = p.x
      if (p.y < minY) minY = p.y
      if (p.x > maxX) maxX = p.x
      if (p.y > maxY) maxY = p.y
    }
    if (minX === x && minY === y && maxX === x + width && maxY === y + height) return source()
    const boundsMm = {
      x: Math.floor(minX), y: Math.floor(minY),
      width: Math.ceil(maxX) - Math.floor(minX), height: Math.ceil(maxY) - Math.floor(minY),
    }
    return filterSceneForAudience({
      ...doc,
      floors: doc.floors.map(candidate => candidate.id === floor.id ? { ...candidate, boundsMm } : candidate),
    }, 'gm')
  }
  const point = (item: PropV2 | LightV2, pickedGround = false) =>
    item.airborne || resolveSupportPlacement(source(), item, pickedGround) ? undefined : NO_SUPPORT_PLANE
  function structure(item: SupportEntity) {
    const current = 'polygonMm' in item ? sourceForPoints(item.polygonMm) : source()
    return evaluateEntitySupport(current, item).supported ? undefined :
      'centerlineMm' in item && item.kind === 'bridge' ? '桥梁两端都需要有效的支撑平面。' : '此处无支撑平面，请移至地面或楼板。'
  }
  function placement(draft: EditorDraft2D, elevationMm: number, spaceId: Id | undefined, airborne: boolean) {
    const base = { id: '', floorId: floor.id, elevationMm, spaceId, visibility: 'public' as const }
    if (!('tool' in draft)) {
      if (draft.kind === 'room-carve' && draft.operation === 'add') {
        return structure({ ...base, polygonMm: draft.polygonMm, name: '', purpose: '', floorMaterial: 'wood-floor' })
      }
      return
    }
    switch (draft.tool) {
      case 'prop':
      case 'light': {
        if (airborne) return
        const item = { ...base, positionMm: draft.positionMm }
        return draft.tool === 'prop'
          ? point({ name: '', layer: 'object', ...draft, ...item })
          : point({ ...item, color: '#ffffff', intensity: 1, radiusMm: draft.radiusMm })
      }
      case 'room': return structure({ ...base, polygonMm: draft.polygonMm, name: '', purpose: '', floorMaterial: 'wood-floor' })
      case 'wall': return structure({ ...base, ...draft, heightMm: 3000, style: doc.walls[0]?.style ?? 'tavern-masonry',
        roomIds: [], blocksMovement: true, blocksSight: true, openings: [] })
      case 'road':
      case 'bridge': return structure({ ...base, kind: draft.tool, centerlineMm: draft.centerlineMm, widthMm: draft.widthMm,
        material: 'path-gravel', elevationMm: elevationMm + (draft.tool === 'bridge' ? 300 : 0) })
    }
  }
  function move(items: readonly HitResult2D[], delta: PointMm) {
    const shift = (p: PointMm) => ({ x: p.x + delta.x, y: p.y + delta.y })
    for (const hit of items) {
      let reason: string | undefined
      if (hit.kind === 'prop' || hit.kind === 'light') {
        const item = (hit.kind === 'prop' ? view.props : view.lights).find(v => v.id === hit.id)
        if (item) reason = point({ ...item, positionMm: shift(item.positionMm) })
      } else if (hit.kind === 'room') {
        const item = view.rooms.find(v => v.id === hit.id)
        if (item) reason = structure({ ...item, polygonMm: item.polygonMm.map(shift) })
      } else if (hit.kind === 'wall') {
        const item = view.walls.find(v => v.id === hit.id)
        if (item && !item.roomIds.length) reason = structure({ ...item, startMm: shift(item.startMm), endMm: shift(item.endMm) })
      } else if (hit.kind === 'path') {
        const item = view.paths.find(v => v.id === hit.id)
        if (item) reason = structure({ ...item, centerlineMm: item.centerlineMm.map(shift) })
      }
      if (reason) return reason
    }
  }
  return { point, placement, move, diagnostics: () => supportDiagnosticSteps(source()) }
}
