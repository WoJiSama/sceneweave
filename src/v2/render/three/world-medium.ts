import * as THREE from 'three'
import type { BoundsMm, EnclosureV2, EnvironmentV2, RenderFeatures, WorldViewV2 } from '@sceneweave/core'
import type { BuildSteps } from './build-steps.js'
import { buildSimpleSealedGlassSteps, buildStaticOceanSteps } from './enclosure-mesh.js'
import type { ResourceTracker } from './resource-tracker.js'

type MediumMode = RenderFeatures['worldMedium']

/** Pickable ordinary glass lives with the enclosure frame. Raycasting can still
 * use its pick target when presentation is hidden. */
export function applyWorldMediumPresentation(root: THREE.Object3D, mode: MediumMode) {
  root.traverse(node => {
    if (node.name === 'enclosure-glass' && node.parent?.name === 'enclosures') node.visible = mode !== 'off'
  })
}

interface MediumInput {
  environment: EnvironmentV2
  bounds: BoundsMm
  enclosures: readonly EnclosureV2[]
  views: readonly WorldViewV2[]
}

function oceanKey(input: MediumInput) {
  const { environment, bounds, enclosures, views } = input
  return JSON.stringify([bounds, environment.globalWaterLevelMm, environment.underwater?.shallowColor,
    enclosures.filter(item => item.sealMedium).map(({ centerMm, baseElevationMm, rotationDeg, shape }) =>
      [centerMm, baseElevationMm, rotationDeg, shape]),
    views.map(view => [view.audience, view.sourceId, view.floor, view.boundsMm, view.escarpments, view.excavations, view.layers,
      view.rooms, view.walls, view.buildings, view.paths, view.terrainAreas, view.derivedRelations,
      view.relations, view.environment.landscape?.baseFloorId])])
}

/** The simple presentation owns only supplemental meshes for one mounted view.
 * Full transport and the ordinary enclosure frame have independent lifetimes. */
export class WorldMedium {
  readonly group = new THREE.Group()
  private input?: MediumInput
  private requestedInput?: MediumInput
  private ocean?: THREE.Group
  private glass?: THREE.Group
  private oceanSignature?: string
  private glassSignature?: string
  private generation = 0
  private disposed = false

  constructor(private readonly tracker: ResourceTracker) {
    this.group.name = 'world-medium'
    tracker.onDispose(() => this.dispose())
  }

  *build(environment: EnvironmentV2, bounds: BoundsMm, enclosures: readonly EnclosureV2[], views: readonly WorldViewV2[],
    mode: MediumMode): BuildSteps<void> {
    const input = { environment, bounds, enclosures, views }
    this.requestedInput = input
    yield* this.present(input, mode)
  }

  *setMode(mode: MediumMode): BuildSteps<void> {
    if (this.requestedInput) yield* this.present(this.requestedInput, mode)
  }

  private *present(input: MediumInput, mode: MediumMode): BuildSteps<void> {
    if (this.disposed) return
    const generation = ++this.generation
    const current = () => generation === this.generation && !this.disposed
    const authorScope = (view?: WorldViewV2) => view && [view.sourceId, view.audience].join(':')
    if (this.input && authorScope(this.input.views[0]) !== authorScope(input.views[0])) {
      this.group.visible = false
      this.release()
    }
    if (mode !== 'simple') {
      this.group.visible = false
      // A revision may replace the filtered input while the simple meshes are hidden.
      if (this.input !== input) this.release()
      this.input = input
      return
    }

    // Never display the previous slice's seals while its replacement is being clipped.
    if (this.input !== input) this.group.visible = false
    const sameInput = this.input === input
    const oceanSignature = sameInput && this.oceanSignature || oceanKey(input)
    const glassSignature = sameInput && this.glassSignature ||
      JSON.stringify([input.views.map(view => view.audience), input.enclosures.filter(item => item.sealMedium)])
    let ocean = this.ocean, glass = this.glass
    const pending = new THREE.Group()
    try {
      if (this.oceanSignature !== oceanSignature) {
        ocean = yield* buildStaticOceanSteps(input.environment, input.bounds, input.enclosures, this.tracker, input.views, current)
        pending.add(ocean)
        if (!current()) return
      }
      if (this.glassSignature !== glassSignature) {
        glass = new THREE.Group()
        glass.name = 'medium-sealed-glass'
        pending.add(glass)
        yield* buildSimpleSealedGlassSteps(input.enclosures, glass, this.tracker, current)
      }
      if (!current()) return
      const detached = this.group.children.filter(child => child !== ocean && child !== glass)
      this.group.remove(...detached)
      if (ocean && ocean.parent !== this.group) this.group.add(ocean)
      if (glass && glass.parent !== this.group) this.group.add(glass)
      this.tracker.disposeDetached(detached, this.group)
      this.ocean = ocean
      this.glass = glass
      this.oceanSignature = oceanSignature
      this.glassSignature = glassSignature
      this.input = input
      this.group.visible = true
    } finally {
      this.tracker.disposeDetached(pending.children, this.group)
    }
  }

  private release() {
    const detached = [...this.group.children]
    this.group.clear()
    this.tracker.disposeDetached(detached, this.group)
    this.ocean = this.glass = undefined
    this.oceanSignature = this.glassSignature = undefined
  }

  dispose() {
    this.disposed = true
    this.generation++
    this.input = this.requestedInput = undefined
    this.release()
    this.group.removeFromParent()
  }
}
