import type { WorldViewV2 } from '@sceneweave/core'
import { compileColliders, createTerrainProvider, type TerrainProviderV2, type WorldKitColliderV2 } from '@sceneweave/terrain'
import type * as THREE from 'three'
import { filterWorldKitGameplayForAudience, worldKitMarkerColors, type WorldKitGameplayState, type WorldKitPortal } from './model.js'

const { portalCyan, portalViolet, triggerAmber } = worldKitMarkerColors

export interface WorldKitGameplay3DContext {
  readonly three: typeof THREE
  readonly scene: THREE.Scene
  readonly view: WorldViewV2 | null
  readonly state: WorldKitGameplayState | undefined
}

const debugColors = { solid: '#ff5a5a', platform: '#48d6ff' } as const
const boxEdges = [
  [0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7],
]

function appendColliderEdges(vertices: number[], { minX, maxX, minY, maxY, minZ, maxZ }: WorldKitColliderV2): void {
  const corners = [
    [minX, minY, minZ], [maxX, minY, minZ], [maxX, minY, maxZ], [minX, minY, maxZ],
    [minX, maxY, minZ], [maxX, maxY, minZ], [maxX, maxY, maxZ], [minX, maxY, maxZ],
  ]
  for (const [a, b] of boxEdges) vertices.push(...corners[a], ...corners[b])
}

function runeVertices(): number[] {
  const vertices: number[] = []
  for (let i = 0; i < 12; i++) {
    const angle = i * Math.PI / 6
    const tip = [0.88 * Math.cos(angle), 0.88 * Math.sin(angle), 0]
    for (const offset of [-0.055, 0.055]) {
      vertices.push(...tip, 0.76 * Math.cos(angle + offset), 0.76 * Math.sin(angle + offset), 0)
    }
  }
  return vertices
}

function placeMarker(node: THREE.Object3D, marker: Pick<WorldKitPortal, 'xMm' | 'yMm' | 'radiusMm'>, terrain: TerrainProviderV2): void {
  const x = marker.xMm / 1000
  const z = marker.yMm / 1000
  node.position.set(x, terrain.getHeightAt(x, z) + 0.04, z)
  node.rotation.x = -Math.PI / 2
  node.scale.setScalar(marker.radiusMm / 1000)
}

export function mountWorldKitGameplay3D({ three, scene, view, state }: WorldKitGameplay3DContext) {
  const group = new three.Group()
  group.name = 'ext-worldkit-gameplay'
  const geometries = new Set<THREE.BufferGeometry>()
  const materials = new Set<THREE.Material>()
  let pulseMaterials: { ring: THREE.MeshBasicMaterial; halo: THREE.MeshBasicMaterial } | undefined
  let renderedView: WorldViewV2 | undefined
  let renderedState: WorldKitGameplayState | undefined
  let disposed = false

  function ownGeometry<T extends THREE.BufferGeometry>(geometry: T): T {
    geometries.add(geometry)
    return geometry
  }
  function ownMaterial<T extends THREE.Material>(material: T): T {
    materials.add(material)
    return material
  }
  function ringMaterial(color: string, opacity: number) {
    return ownMaterial(new three.MeshBasicMaterial({
      color, opacity, transparent: true, depthWrite: false, side: three.DoubleSide, toneMapped: false,
      blending: three.AdditiveBlending,
    }))
  }
  function lineGeometry(vertices: number[]) {
    const geometry = ownGeometry(new three.BufferGeometry())
    geometry.setAttribute('position', new three.Float32BufferAttribute(vertices, 3))
    return geometry
  }

  function addPortals(portals: WorldKitGameplayState['portals'], terrain: TerrainProviderV2) {
    const ring = ownGeometry(new three.RingGeometry(0.94, 1, 64))
    const halo = ownGeometry(new three.RingGeometry(0.88, 1.07, 64))
    const runes = lineGeometry(runeVertices())
    pulseMaterials = { ring: ringMaterial(portalCyan, 0.82), halo: ringMaterial(portalViolet, 0.26) }
    const runeMaterial = ownMaterial(new three.LineBasicMaterial({
      color: portalViolet, opacity: 0.85, transparent: true, depthWrite: false, toneMapped: false,
      blending: three.AdditiveBlending,
    }))
    for (const portal of portals) {
      const node = new three.Group()
      node.name = `portal:${portal.id}`
      placeMarker(node, portal, terrain)
      node.add(new three.Mesh(halo, pulseMaterials.halo), new three.Mesh(ring, pulseMaterials.ring),
        new three.LineSegments(runes, runeMaterial))
      group.add(node)
    }
  }

  function addTriggers(triggers: WorldKitGameplayState['triggers'], terrain: TerrainProviderV2) {
    const ring = ownGeometry(new three.RingGeometry(0.97, 1, 48))
    const material = ringMaterial(triggerAmber, 0.45)
    for (const trigger of triggers) {
      const node = new three.Mesh(ring, material)
      node.name = `trigger:${trigger.id}`
      placeMarker(node, trigger, terrain)
      group.add(node)
    }
  }

  function addColliders(view: WorldViewV2, terrain: TerrainProviderV2) {
    // Batch the twelve AABB edges per color so crowded maps stay legible and cheap to draw.
    const verticesByKind: Record<WorldKitColliderV2['kind'], number[]> = { solid: [], platform: [] }
    for (const collider of compileColliders(view, { terrain })) appendColliderEdges(verticesByKind[collider.kind], collider)
    for (const kind of ['solid', 'platform'] as const) {
      const vertices = verticesByKind[kind]
      if (!vertices.length) continue
      const material = ownMaterial(new three.LineBasicMaterial({
        color: debugColors[kind], depthTest: false, depthWrite: false, toneMapped: false,
      }))
      const lines = new three.LineSegments(lineGeometry(vertices), material)
      lines.name = `collider:${kind}`
      lines.renderOrder = 10
      group.add(lines)
    }
  }

  function clear() {
    group.clear()
    for (const geometry of geometries) geometry.dispose()
    for (const material of materials) material.dispose()
    geometries.clear()
    materials.clear()
    pulseMaterials = undefined
    renderedView = undefined
    renderedState = undefined
  }

  function sync(nextView: WorldViewV2, nextState: WorldKitGameplayState | undefined): void {
    if (disposed || (nextView === renderedView && nextState === renderedState)) return
    clear()
    try {
      if (nextState) {
        const { portals, triggers, showColliderDebug } = filterWorldKitGameplayForAudience(nextState, nextView.audience)
        if (portals.length || triggers.length || showColliderDebug) {
          const terrain = createTerrainProvider(nextView)
          if (portals.length) addPortals(portals, terrain)
          if (triggers.length) addTriggers(triggers, terrain)
          if (showColliderDebug) addColliders(nextView, terrain)
        }
      }
    } catch (error) {
      clear()
      throw error
    }
    renderedView = nextView
    renderedState = nextState
  }

  if (view) sync(view, state)
  scene.add(group)
  return {
    preservesStaticMeshes: true,
    sync,
    update(_dt: number, elapsed: number) {
      if (!pulseMaterials) return
      const pulse = Math.sin(elapsed * 2)
      pulseMaterials.ring.opacity = 0.82 + 0.12 * pulse
      pulseMaterials.halo.opacity = 0.26 + 0.08 * pulse
    },
    dispose() {
      if (disposed) return
      disposed = true
      group.removeFromParent()
      clear()
    },
  }
}
