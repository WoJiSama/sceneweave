import * as THREE from 'three'
import { isSolidPlanLayer, type Id, type PlanHostSection, type ResolvedPlanViewSlice, type RoofMode, type WorldViewV2 } from '@sceneweave/core'
import { planDisplaySection, type PlanFootprint } from '@sceneweave/terrain'
import { floorRenderRoots, playableBounds, type ResidentFloor } from './floor-mount.js'
import { shareFluidMirror } from './fluid-material.js'
import { mineralTint } from './geology-render.js'
import { releaseMaterial } from './material-link.js'
import { planBackdropShader } from './plan-depth-fade.js'

export function planSliceForView(slice: ResolvedPlanViewSlice | undefined, view: WorldViewV2) {
  return slice?.scene.sourceId === view.sourceId && slice.scene.audience === view.audience && slice.activeFloorId === view.floor.id
    ? slice : undefined
}

function sharedFloorObject(node: THREE.Object3D) {
  return node.name === 'enclosures' || node.userData.privacyMask === true
}

function scopeBoundsExcluded(node: THREE.Object3D) {
  return sharedFloorObject(node) || node.name === 'world-medium'
}

function hostDetail(node: THREE.Object3D) {
  return node.name === 'rock-masses' || node.name === 'distant-landscape'
}

/** A horizontal cap with positive Y faces and the original tunnel openings. */
export function planSectionGeometry(polygons: readonly PlanFootprint[], elevationMm: number) {
  const positions: number[] = [], colors: number[] = [], indices: number[] = []
  const elevation = elevationMm / 1000
  for (const [ring, ...holes] of polygons) {
    const toVectors = (points: PlanFootprint[number]) => points.map(({ x, y }) => new THREE.Vector2(x / 1000, y / 1000))
    const outer = toVectors(ring), inner = holes.map(toVectors)
    const faces = THREE.ShapeUtils.triangulateShape(outer, inner)
    const points = outer.concat(...inner), start = positions.length / 3
    for (const p of points) {
      positions.push(p.x, elevation, p.y)
      colors.push(...mineralTint(p.x, elevation, p.y))
    }
    for (const [a, b, c] of faces) {
      const p = points[a], q = points[b], r = points[c]
      const area = (q.x - p.x) * (r.y - p.y) - (r.x - p.x) * (q.y - p.y)
      if (area > 0) indices.push(start + a, start + c, start + b)
      if (area < 0) indices.push(start + a, start + b, start + c)
    }
  }
  if (!indices.length) return undefined
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

type Cap = { section: PlanHostSection; view: WorldViewV2; mesh?: THREE.Mesh }
type Bounds = { view: WorldViewV2; terrain: THREE.Group; normal: THREE.Box3; cut: THREE.Box3 }

/** The plan keeps scope-specific geometry and materials alongside the mounted
 * world. The authored floor objects remain available for perspective views. */
export class PlanSliceResources {
  private readonly plane = new THREE.Plane(new THREE.Vector3(0, -1, 0))
  private readonly capMaterial = new THREE.MeshStandardMaterial({
    color: '#81776a', roughness: .91, vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  })
  private readonly caps = new Map<Id, Cap>()
  private readonly clippedMaterials = new Map<THREE.Material, THREE.Material>()
  private readonly waterMaterials = new Map<THREE.Material, { material: THREE.Material; mix: THREE.IUniform<THREE.Vector4>; version: number }>()
  private readonly layerBounds = new WeakMap<THREE.Group, Bounds>()
  private source?: ResolvedPlanViewSlice['scene']
  private previousFrame?: { slice: ResolvedPlanViewSlice; active: ResidentFloor; revision: string; frame: PlanSliceFrame }

  frame(slice: ResolvedPlanViewSlice, active: ResidentFloor, siblings: readonly ResidentFloor[] = [], revision?: string) {
    const previous = this.previousFrame
    if (previous?.slice === slice && previous.active === active && previous.revision === revision && revision !== undefined) return previous.frame
    if (slice.scene !== this.source) {
      this.reset()
      this.source = slice.scene
    }
    this.plane.constant = slice.elevationMm / 1000
    const roles = new Map(slice.layers.filter(isSolidPlanLayer).map(layer => [layer.floorId, layer]))
    const sections = new Map(slice.hostSections.map(section => [section.terrainFloorId, section]))
    for (const [id, cap] of this.caps) if (!sections.has(id)) {
      cap.mesh?.geometry.dispose()
      this.caps.delete(id)
    }
    const frame = new PlanSliceFrame(slice, active, [active, ...siblings], roles, sections, this)
    if (revision !== undefined) this.previousFrame = { slice, active, revision, frame }
    return frame
  }

  bounds(layer: ResidentFloor, cut: boolean) {
    const { group, view, surfaces, staticBounds } = layer
    const terrain = surfaces.terrain
    let entry = this.layerBounds.get(group)
    if (entry?.view !== view || entry.terrain !== terrain.group || layer.replacedProps.length) {
      entry = { view, terrain: terrain.group,
        normal: playableBounds(view, group, terrain, staticBounds, undefined, scopeBoundsExcluded),
        cut: playableBounds(view, group, terrain, staticBounds, undefined,
          node => scopeBoundsExcluded(node) || !!node.userData.planSectionHost || hostDetail(node)),
      }
      this.layerBounds.set(group, entry)
    }
    return cut ? entry.cut : entry.normal
  }

  cap(view: WorldViewV2, section: PlanHostSection) {
    const id = section.terrainFloorId
    const old = this.caps.get(id)
    if (old?.view === view && old.section.elevationMm === section.elevationMm &&
      old.section.excavationIds.length === section.excavationIds.length &&
      old.section.excavationIds.every((value, i) => value === section.excavationIds[i])) return old.mesh
    const geometry = planSectionGeometry(planDisplaySection(view, section).polygons, section.elevationMm)
    const mesh = geometry && new THREE.Mesh(geometry, this.capMaterial)
    if (mesh) {
      mesh.name = 'plan-rock-section'
      mesh.castShadow = mesh.receiveShadow = true
      mesh.userData.ignorePlacement = mesh.userData.exportExclude = true
    }
    old?.mesh?.geometry.dispose()
    this.caps.set(id, { section, view, mesh })
    return mesh
  }

  clipped(source: THREE.Material) {
    let variant = this.clippedMaterials.get(source)
    if (variant) return variant
    variant = source.clone()
    variant.onBeforeCompile = (shader, renderer) => source.onBeforeCompile(shader, renderer)
    variant.customProgramCacheKey = () => source.customProgramCacheKey() + '/plan-geology'
    variant.clippingPlanes = [...source.clippingPlanes ?? [], this.plane]
    variant.clipShadows = true
    if (variant instanceof THREE.ShaderMaterial) variant.clipping = true
    this.clippedMaterials.set(source, variant)
    return variant
  }

  /** Ordinary transparent water is drawn after the opaque depth match.
   * Match its own floor's tint without changing the shared fluid shader. */
  backdropWater(source: THREE.Material, color: THREE.Color, fade: number) {
    if (!source.transparent || !(source instanceof THREE.MeshStandardMaterial)) return source
    let entry = this.waterMaterials.get(source)
    if (!entry) {
      const material = source.clone()
      shareFluidMirror(source, material)
      const mix = { value: new THREE.Vector4() }
      material.customProgramCacheKey = () => source.customProgramCacheKey() + '/plan-backdrop-water'
      material.onBeforeCompile = (shader, renderer) => {
        source.onBeforeCompile(shader, renderer)
        shader.uniforms.swPlanWaterTint = mix
        shader.fragmentShader = 'uniform vec4 swPlanWaterTint;\n' + planBackdropShader + shader.fragmentShader.replace('#include <tonemapping_fragment>',
          'gl_FragColor.rgb = swPlanBackdrop(gl_FragColor.rgb, swPlanWaterTint.rgb, swPlanWaterTint.w);\n#include <tonemapping_fragment>')
      }
      this.waterMaterials.set(source, entry = { material, mix, version: source.version })
    }
    if (entry.version !== source.version) {
      entry.version = source.version
      entry.material.needsUpdate = true
    }
    entry.mix.value.set(color.r * .77, color.g * .77, color.b * .77, fade)
    return entry.material
  }

  reset() {
    for (const { mesh } of this.caps.values()) mesh?.geometry.dispose()
    this.caps.clear()
    for (const material of this.clippedMaterials.values()) releaseMaterial(material)
    this.clippedMaterials.clear()
    for (const { material } of this.waterMaterials.values()) releaseMaterial(material)
    this.waterMaterials.clear()
    this.source = undefined
    this.previousFrame = undefined
  }

  dispose() {
    this.reset()
    releaseMaterial(this.capMaterial)
  }
}

type SliceLayers = Map<Id, ResolvedPlanViewSlice['layers'][number]>

/** The same visibility scope encloses the main image, both shadow paths,
 * reflection, refraction and an offscreen PNG capture. */
export class PlanSliceFrame {
  readonly bounds = new THREE.Box3()
  readonly enclosures: NonNullable<WorldViewV2['enclosures']>
  private readonly floorIds = new Map<THREE.Object3D, Id>()
  private readonly drawRoots = new Map<Id, THREE.Object3D[]>()
  private readonly borrowed = new THREE.Group()
  private readonly clippedObjects = new Set<THREE.Mesh>()

  constructor(readonly slice: ResolvedPlanViewSlice, private readonly active: ResidentFloor, private readonly floors: readonly ResidentFloor[],
    private readonly solid: SliceLayers, sections: ReadonlyMap<Id, PlanHostSection>, resources: PlanSliceResources) {
    const height = slice.elevationMm / 1000
    this.enclosures = active.view.enclosures?.filter(item => this.visible(item.floorId)) ?? []
    this.borrowed.name = 'plan-slice-geometry'
    for (const floor of floors) {
      const id = floor.view.floor.id
      this.floorIds.set(floor.group, id)
      const full = this.visible(id), section = sections.get(id)
      if (full) this.drawRoots.set(id, floorRenderRoots(floor))
      if (!full && !section) continue
      const terrain = floor.surfaces.terrain
      const host = section ? terrain.group.children.filter(node => node.userData.planSectionHost === id) : []
      if (full) this.bounds.union(resources.bounds(floor, host.length > 0))
      if (!host.length || !section) continue
      let crosses = !full
      for (const node of host) {
        if (node.userData.planExcavationFloor && !this.visible(node.userData.planExcavationFloor)) continue
        const box = new THREE.Box3().setFromObject(node)
        if (box.max.y > height + .00001) crosses = true
        if (box.min.y <= height) {
          box.max.y = Math.min(box.max.y, height)
          this.bounds.union(box)
        }
        this.clip(node)
        if (!full) this.borrow(this.slice.displayFloorId, node)
      }
      if (!crosses) continue
      if (full) {
        for (const node of terrain.group.children) if (hostDetail(node)) this.clip(node)
        if (terrain.edgeEcology?.group) this.clip(terrain.edgeEcology.group)
        if (terrain.grass) this.clip(terrain.grass.group)
      }
      const cap = resources.cap(floor.view, section)
      if (cap) {
        this.borrow(full ? id : this.slice.displayFloorId, cap)
        this.bounds.expandByObject(cap)
      }
    }
    for (const node of active.group.children) {
      if (!sharedFloorObject(node)) continue
      const volumes = node.name === 'enclosures' ? node.children : [node]
      for (const mesh of volumes) {
        const floorId = mesh.userData.planFloorId ?? mesh.userData.pickTarget?.floorId ?? active.view.floor.id
        if (!this.visible(floorId)) continue
        this.borrow(floorId, mesh)
        this.bounds.expandByObject(mesh)
      }
    }
    this.resources = resources
  }

  private readonly resources: PlanSliceResources

  visible(floorId: Id) { return this.solid.has(floorId) }

  ownsVisibleLight(parent: THREE.Object3D) {
    for (let node: THREE.Object3D | null = parent; node; node = node.parent) {
      const id = this.floorIds.get(node)
      if (id !== undefined) return this.visible(id)
    }
    return false
  }

  private borrow(id: Id | undefined, node: THREE.Object3D) {
    this.borrowed.children.push(node)
    if (id) this.drawRoots.get(id)?.push(node)
  }

  private clip(node: THREE.Object3D) {
    node.traverse(part => {
      if (part instanceof THREE.Mesh) this.clippedObjects.add(part)
    })
  }

  get fadedLayers() { return Array.from(this.solid.values()).filter(layer => layer.depthFade > 0) }

  drawLayer(scene: THREE.Scene, id: Id, draw: () => void) {
    const roots = this.drawRoots.get(id)
    if (!roots) return
    const children = scene.children
    // Keep the main draw's light and shader inputs during the depth match.
    scene.children = [...children.filter(node => node instanceof THREE.Light), ...roots]
    try { draw() } finally { scene.children = children }
  }

  render(scene: THREE.Scene, renderer: THREE.WebGLRenderer, air: THREE.Color, helpers: readonly (THREE.Object3D | undefined)[], draw: () => void,
    roofMode: RoofMode = 'exterior', eye = this.bounds.max) {
    const visibilities = new Map<THREE.Object3D, boolean>()
    const materials = new Map<THREE.Mesh, { color: THREE.Material | THREE.Material[]; depth?: THREE.Material }>()
    const hide = (node: THREE.Object3D) => {
      if (!visibilities.has(node)) visibilities.set(node, node.visible)
      node.visible = false
    }
    const children = this.active.group.children
    const opened: ResidentFloor[] = []
    const { localClippingEnabled } = renderer
    try {
      for (const floor of this.floors) {
        if (!this.visible(floor.view.floor.id)) for (const node of floorRenderRoots(floor)) hide(node)
        else if (floor !== this.active && roofMode !== 'exterior') {
          // WorldComposition parks every non-editable floor with roofs on.
          // Open it only for the plan draw, including offscreen captures.
          opened.push(floor)
          floor.surfaces.architecture.applyRoofMode(roofMode, eye, 1)
        }
        for (const node of floor.surfaces.terrain.group.children) {
          if (node.userData.planExcavationFloor && !this.visible(node.userData.planExcavationFloor)) hide(node)
          if (node.name === 'distant-landscape' || node.name === 'diorama-plinth') hide(node)
        }
        const fade = this.solid.get(floor.view.floor.id)?.depthFade ?? 0
        if (fade > 0) for (const water of floor.surfaces.terrain.fluidSurfaces) {
          if (Array.isArray(water.material) || !water.material.transparent) continue
          materials.set(water, { color: water.material, depth: water.customDepthMaterial })
          water.material = this.resources.backdropWater(water.material, air, fade)
        }
      }
      for (const node of helpers) if (node) hide(node)
      // Borrow only the disclosed volumes, which are stored under the active
      // root in the full world. Preserve parent matrices and the original order.
      if (children.some(sharedFloorObject)) this.active.group.children = children.filter(node => !sharedFloorObject(node))
      renderer.localClippingEnabled = this.clippedObjects.size > 0 || localClippingEnabled
      for (const node of this.clippedObjects) {
        if (!node.visible) continue
        materials.set(node, { color: node.material, depth: node.customDepthMaterial })
        node.material = Array.isArray(node.material) ? node.material.map(m => this.resources.clipped(m)) : this.resources.clipped(node.material)
        if (node.customDepthMaterial) node.customDepthMaterial = this.resources.clipped(node.customDepthMaterial)
      }
      scene.add(this.borrowed)
      draw()
    } finally {
      this.borrowed.removeFromParent()
      renderer.localClippingEnabled = localClippingEnabled
      this.active.group.children = children
      for (const [node, material] of materials) {
        node.material = material.color
        node.customDepthMaterial = material.depth
      }
      for (const [node, visible] of visibilities) node.visible = visible
      for (const floor of opened) floor.surfaces.architecture.applyRoofMode('exterior', eye, 1)
    }
  }
}
