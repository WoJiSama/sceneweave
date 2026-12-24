import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld } from '@sceneweave/core'
import type { PointDraftSnapshot2D, SceneweaveCanvas2DEditor } from '@sceneweave/render-canvas2d'
import { MapDrawingSession } from './map-drawing-session.js'

const manualViewport = { centerMm: { x: -4200, y: 1600 }, zoomPxPerM: 72, widthPx: 800, heightPx: 600 }

function stubEditor(draft: PointDraftSnapshot2D | null = null) {
  const methods = {
    getDraftSnapshot: vi.fn(() => draft),
    cancelDraft: vi.fn(),
    restoreDraft: vi.fn<SceneweaveCanvas2DEditor['restoreDraft']>(() => true),
    isViewFitted: vi.fn(() => false),
    getViewport: vi.fn(() => manualViewport),
    restoreViewport: vi.fn<SceneweaveCanvas2DEditor['restoreViewport']>(() => true),
  }
  return { ...methods, editor: methods as unknown as SceneweaveCanvas2DEditor }
}

function setup() {
  const doc = createBlankWorld()
  const draft: PointDraftSnapshot2D = {
    sourceId: doc.id, floorId: doc.floors[0].id, tool: 'terrain',
    pointsMm: [{ x: 1000, y: 2000 }], redoPointsMm: [{ x: 1500, y: 2600 }],
  }
  const scope = JSON.stringify([draft.sourceId, draft.floorId, undefined])
  return { doc, draft, scope, session: new MapDrawingSession() }
}

describe('MapDrawingSession', () => {
  it('pauses and resumes with the original signatures, preserving points and redo history', () => {
    const { doc, draft, scope, session } = setup()
    const drawing = stubEditor(draft)
    const target = stubEditor()
    target.restoreDraft.mockReturnValueOnce(false)

    session.pause(scope, target.editor)
    expect(target.cancelDraft).not.toHaveBeenCalled()
    session.pause(scope, drawing.editor)
    expect(drawing.cancelDraft).toHaveBeenCalledOnce()
    expect(session.pending(scope, doc)).toMatchObject({ ...draft, intent: 'draw' })

    expect(session.resume(scope, draft.tool, target.editor)).toBe(false)
    expect(session.pending(scope, doc)).toMatchObject(draft)
    expect(session.resume(scope, draft.tool, target.editor)).toBe(true)
    expect(target.restoreDraft).toHaveBeenLastCalledWith(expect.objectContaining(draft))
    expect(session.pending(scope, doc)).toBeUndefined()
  })

  it('keeps terrain drafts for drawing, drawing districts and editing districts independently', () => {
    const { doc, draft, scope, session } = setup()
    const ordinaryDraft = { ...draft, pointsMm: [{ x: 3000, y: 4000 }] }
    const districtDraft = { ...draft, pointsMm: [{ x: 5000, y: 6000 }] }
    const boundaryDraft = { ...draft, pointsMm: [{ x: 7000, y: 8000 }] }
    session.pause(scope, stubEditor(draft).editor)
    session.pause(scope, stubEditor(districtDraft).editor, undefined, 'drawDistrict')
    session.pause(scope, stubEditor(boundaryDraft).editor, undefined, 'editDistrict')
    expect(session.pending(scope, doc)).toMatchObject({ ...boundaryDraft, intent: 'editDistrict' })

    session.pause(scope, stubEditor(ordinaryDraft).editor)
    expect(session.pending(scope, doc)).toMatchObject({ ...ordinaryDraft, intent: 'draw' })
    expect(session.pending(scope, doc, 'drawDistrict')).toMatchObject({ ...districtDraft, intent: 'drawDistrict' })
    expect(session.pending(scope, doc, 'editDistrict')).toMatchObject(boundaryDraft)
    expect(session.pending(scope, doc, 'custom')).toBeUndefined()

    const target = stubEditor()
    expect(session.resume(scope, 'terrain', target.editor, 'drawDistrict')).toBe(true)
    expect(target.restoreDraft).toHaveBeenLastCalledWith(expect.objectContaining(districtDraft))
    expect(session.pending(scope, doc, 'drawDistrict')).toBeUndefined()
    expect(session.resume(scope, 'terrain', target.editor)).toBe(true)
    expect(target.restoreDraft).toHaveBeenLastCalledWith(expect.objectContaining(ordinaryDraft))
    expect(session.resume(scope, 'terrain', target.editor, 'editDistrict')).toBe(true)
    expect(target.restoreDraft).toHaveBeenLastCalledWith(expect.objectContaining(boundaryDraft))
  })

  it('prioritizes the requested layer and removes drafts whose layer was deleted', () => {
    const { doc, draft, scope, session } = setup()
    const layer = { id: 'assembly-layer', name: 'Assembly', visible: true, locked: false, order: 0 }
    const layerScope = JSON.stringify([draft.sourceId, draft.floorId, layer.id])
    doc.layers = [layer]
    session.pause(scope, stubEditor(draft).editor)
    session.pause(layerScope, stubEditor(draft).editor, layer.id, 'drawDistrict')

    expect(session.pending(scope, doc)).toMatchObject({ intent: 'draw' })
    expect(session.pending(scope, doc, 'drawDistrict')).toBeUndefined()
    expect(session.pending('other-scope', doc)).toMatchObject({ layerId: layer.id, intent: 'drawDistrict' })
    expect(session.resume(scope, 'terrain', stubEditor().editor, 'drawDistrict')).toBe(false)

    expect(session.pending(layerScope, { ...doc, layers: [] }, 'drawDistrict')).toBeUndefined()
    expect(session.pending(layerScope, doc, 'drawDistrict')).toBeUndefined()
    expect(session.resume(layerScope, 'terrain', stubEditor().editor, 'drawDistrict')).toBe(false)
    expect(session.pending(scope, doc)).toMatchObject({ ...draft, intent: 'draw' })
  })

  it('prunes invalid drafts individually and offers a valid draft on another floor', () => {
    const { doc, draft, scope, session } = setup()
    const upper = { ...doc.floors[0], id: 'upper', index: 1, elevationMm: 3000 }
    const upperScope = JSON.stringify([doc.id, upper.id, undefined])
    session.pause(scope, stubEditor(draft).editor, 'deleted-layer', 'drawDistrict')
    session.pause(scope, stubEditor({ ...draft, tool: 'road' }).editor)
    session.pause(upperScope, stubEditor({ ...draft, floorId: upper.id }).editor)

    const twoFloors = { ...doc, floors: [...doc.floors, upper] }
    expect(session.pending('other-scope', twoFloors)).toMatchObject({ floorId: upper.id })
    expect(session.pending(scope, twoFloors, 'drawDistrict')).toBeUndefined()
    expect(session.resume(scope, 'terrain', stubEditor().editor, 'drawDistrict')).toBe(false)
    expect(session.pending(upperScope, doc)).toMatchObject({ tool: 'road', floorId: draft.floorId })
    expect(session.resume(upperScope, 'terrain', stubEditor().editor)).toBe(false)
    expect(session.pending(scope, { ...doc, id: 'another-map' })).toBeUndefined()
    expect(session.resume(scope, 'road', stubEditor().editor)).toBe(false)
  })

  it('remembers a manual viewport by scope, restores it after remount and forgets it on fit or clear', () => {
    const { doc, draft, scope, session } = setup()
    const source = stubEditor(draft)
    const target = stubEditor()
    session.rememberView(scope, source.editor)

    expect(session.manualView(scope, source.editor)).toEqual(manualViewport)
    expect(session.manualView(scope)).toEqual(manualViewport)
    session.restoreView('other-scope', target.editor)
    expect(target.restoreViewport).not.toHaveBeenCalled()
    session.restoreView(scope, target.editor)
    expect(target.restoreViewport).toHaveBeenCalledExactlyOnceWith(manualViewport)

    source.isViewFitted.mockReturnValue(true)
    expect(session.manualView(scope, source.editor)).toBeUndefined()
    session.rememberView(scope, source.editor)
    expect(session.manualView(scope)).toBeUndefined()
    session.restoreView(scope, target.editor)
    expect(target.restoreViewport).toHaveBeenCalledOnce()

    source.isViewFitted.mockReturnValue(false)
    session.rememberView(scope, source.editor)
    session.pause(scope, source.editor)
    session.clear()
    expect(session.manualView(scope)).toBeUndefined()
    expect(session.pending(scope, doc)).toBeUndefined()
  })
})
