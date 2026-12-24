import type { Id, WorldDocumentV2 } from '@sceneweave/core'
import type { PointDraftSnapshot2D, SceneweaveCanvas2DEditor, Tool2D } from '@sceneweave/render-canvas2d'

type Viewport = ReturnType<SceneweaveCanvas2DEditor['getViewport']>
type PendingDrawing = PointDraftSnapshot2D & { layerId?: Id; intent?: string }

const draftKey = (intent: string, tool: Tool2D) => JSON.stringify([intent, tool])

// Drafts belong to an open editor. Never add them to the world, player view or exports.
export class MapDrawingSession {
  private readonly drafts = new Map<string, Map<string, PendingDrawing>>()
  private readonly viewports = new Map<string, Viewport>()

  clear() {
    this.drafts.clear()
    this.viewports.clear()
  }

  rememberView(scope: string, editor: SceneweaveCanvas2DEditor) {
    if (editor.isViewFitted()) this.viewports.delete(scope)
    else this.viewports.set(scope, editor.getViewport())
  }

  restoreView(scope: string, editor: SceneweaveCanvas2DEditor) {
    const viewport = this.viewports.get(scope)
    if (viewport) editor.restoreViewport(viewport)
  }

  manualView(scope: string, editor?: SceneweaveCanvas2DEditor | null) {
    if (editor) return editor.isViewFitted() ? undefined : editor.getViewport()
    return this.viewports.get(scope)
  }

  pause(scope: string, editor: SceneweaveCanvas2DEditor, layerId?: Id, intent = 'draw') {
    const draft = editor.getDraftSnapshot()
    if (!draft) return
    const pending = this.drafts.get(scope) ?? new Map<string, PendingDrawing>()
    const key = draftKey(intent, draft.tool)
    pending.delete(key)
    pending.set(key, { ...draft, layerId, intent })
    this.drafts.delete(scope)
    this.drafts.set(scope, pending)
    editor.cancelDraft()
  }

  resume(scope: string, tool: Tool2D, editor: SceneweaveCanvas2DEditor, intent = 'draw') {
    const pending = this.drafts.get(scope)
    const key = draftKey(intent, tool)
    const draft = pending?.get(key)
    if (pending && draft && editor.restoreDraft(draft)) {
      pending.delete(key)
      if (!pending.size) this.drafts.delete(scope)
      return true
    }
    return false
  }

  pending(scope: string, doc: WorldDocumentV2, intent?: string) {
    let latest: PendingDrawing | undefined
    let current: PendingDrawing | undefined
    for (const [draftScope, drafts] of this.drafts) {
      for (const [key, draft] of drafts) {
        if (draft.sourceId !== doc.id || !doc.floors.some(floor => floor.id === draft.floorId)
          || (draft.layerId !== undefined && !doc.layers?.some(layer => layer.id === draft.layerId))) {
          drafts.delete(key)
          continue
        }
        latest = draft
        if (draftScope === scope && (intent === undefined || draft.intent === intent)) current = draft
      }
      if (!drafts.size) this.drafts.delete(draftScope)
    }
    return current ?? (intent === undefined ? latest : undefined)
  }
}
