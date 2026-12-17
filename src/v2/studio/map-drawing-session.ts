import type { Id, WorldDocumentV2 } from '@sceneweave/core'
import type { PointDraftSnapshot2D, SceneweaveCanvas2DEditor, Tool2D } from '@sceneweave/render-canvas2d'

type Viewport = ReturnType<SceneweaveCanvas2DEditor['getViewport']>
type PendingDrawing = PointDraftSnapshot2D & { layerId?: Id }

// Drafts belong to an open editor. Never add them to the world, player view or exports.
export class MapDrawingSession {
  private readonly drafts = new Map<string, Map<Tool2D, PendingDrawing>>()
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

  pause(scope: string, editor: SceneweaveCanvas2DEditor, layerId?: Id) {
    const draft = editor.getDraftSnapshot()
    if (!draft) return
    const pending = this.drafts.get(scope) ?? new Map<Tool2D, PendingDrawing>()
    pending.set(draft.tool, { ...draft, layerId })
    this.drafts.delete(scope)
    this.drafts.set(scope, pending)
    editor.cancelDraft()
  }

  resume(scope: string, tool: Tool2D, editor: SceneweaveCanvas2DEditor) {
    const pending = this.drafts.get(scope)
    const draft = pending?.get(tool)
    if (pending && draft && editor.restoreDraft(draft)) {
      pending.delete(tool)
      if (!pending.size) this.drafts.delete(scope)
      return true
    }
    return false
  }

  pending(scope: string, doc: WorldDocumentV2) {
    let latest: PendingDrawing | undefined
    for (const [key, drafts] of this.drafts) {
      const draft = Array.from(drafts.values()).at(-1)
      if (!draft || draft.sourceId !== doc.id || !doc.floors.some(floor => floor.id === draft.floorId)
        || (draft.layerId && !doc.layers?.some(layer => layer.id === draft.layerId))) this.drafts.delete(key)
      else latest = draft
    }
    const current = this.drafts.get(scope)
    return current ? Array.from(current.values()).at(-1) : latest
  }
}
