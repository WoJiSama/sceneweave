import { resolveVisuals, type AudienceSceneV2, type WorldViewV2 } from '@sceneweave/core'
import { cloudSize, geologyForView, type GeologyV2 } from '@sceneweave/terrain'
import { hasCloudTile, prepareCloudTile } from './daylight.js'

export interface PlanGroundInput {
  scene: Pick<AudienceSceneV2, 'floors' | 'excavations'>
  floorId: string
  clouds: boolean
}

export interface PlanGroundResult {
  ocean: ReturnType<GeologyV2['solidSlice']>
  walls: ReturnType<GeologyV2['section']>
  clouds?: Uint8Array
}

/** Only the interactive plan can draw while a slice is pending. Export and
 * sight lines still evaluate the full synchronous geometry. */
export class PlanGround2D {
  private view?: WorldViewV2
  private worker?: Worker
  private timeout?: ReturnType<typeof setTimeout>
  private result?: PlanGroundResult
  private geology?: GeologyV2

  get pending() { return !!this.worker }

  forView(view: WorldViewV2) {
    if (view === this.view) return this.worker ? null : this.result
  }

  cancel() {
    clearTimeout(this.timeout)
    this.worker?.terminate()
    this.worker = this.view = this.result = this.geology = undefined
  }

  prepare(view: WorldViewV2, scene: AudienceSceneV2 | undefined, doc: Document, invalidate: () => void) {
    if (!scene || typeof Worker === 'undefined' || !scene.floors.includes(view) ||
      scene.floors.some(v => v.sourceId !== scene.sourceId || v.audience !== scene.audience)) return this.cancel()
    if (this.view === view) return
    const { light, air } = resolveVisuals(view.environment)
    const clouds = !!(light.sun && air.clouds && !hasCloudTile(doc))
    if (!view.escarpments?.length && !view.excavations?.length &&
      !(view.floor.heightfield && (clouds || view.environment.globalWaterLevelMm !== undefined))) return this.cancel()
    // The terrain cache already compares the complete filtered geometry.
    // Moving a prop or changing the lighting need not recut an unchanged coast.
    const geology = geologyForView(view)
    if (!clouds && this.geology === geology && this.view?.audience === view.audience && this.view.floor.id === view.floor.id &&
      this.view.environment.globalWaterLevelMm === view.environment.globalWaterLevelMm) {
      this.view = view
      return
    }
    this.cancel()
    this.view = view
    this.geology = geology
    const finish = (result?: PlanGroundResult) => {
      clearTimeout(this.timeout)
      this.worker?.terminate()
      this.worker = undefined
      if (result?.clouds) prepareCloudTile(doc, result.clouds)
      this.result = result && { walls: result.walls, ocean: result.ocean }
      invalidate()
    }
    try {
      const worker = this.worker = new Worker(new URL('./plan-ground.worker.ts', import.meta.url), { type: 'module' })
      this.timeout = setTimeout(() => { if (this.worker === worker) finish() }, 30_000)
      worker.onmessage = ({ data }: MessageEvent<PlanGroundResult>) => {
        if (this.worker !== worker) return
        if (!Array.isArray(data?.walls) || !Array.isArray(data.ocean) ||
            (clouds && (!(data.clouds instanceof Uint8Array) || data.clouds.length !== cloudSize ** 2))) return finish()
        finish(data)
      }
      worker.onerror = event => { event.preventDefault(); if (this.worker === worker) finish() }
      worker.onmessageerror = () => { if (this.worker === worker) finish() }
      // Retain the complete filtered geometry, including other floors' cuts.
      // Binary assets and extension namespaces are never inputs to the solver.
      const floors = scene.floors.map(v => ({ ...v, assets: {}, extensions: undefined, notes: [] }))
      worker.postMessage({ scene: { floors, excavations: scene.excavations }, floorId: view.floor.id, clouds } satisfies PlanGroundInput)
    } catch {
      this.cancel()
    }
  }
}
