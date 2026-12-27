import * as THREE from 'three'
import { pointInResolvedMask, type BuiltPropLight, type WorldViewV2 } from '@sceneweave/core'
import { windowLights, type TerrainProviderV2 } from '@sceneweave/terrain'
import type { ThreeThemePack } from './architecture.js'
import { applyBridgeRailPose } from './bridge-railings.js'
import type { RenderFeatures } from '@sceneweave/core'
import { buildPropNode, type ThreeQuality } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'
import type { TerrainScene } from './terrain.js'

type PointLightSettings = Pick<THREE.PointLight, 'color' | 'intensity' | 'distance' | 'decay'>
export interface LightSource {
  id: string
  parent: THREE.Object3D
  offset: THREE.Vector3
  settings: PointLightSettings
  flicker: number
  phase: number
  window?: boolean
  rank: number
}

export function lightCollector(lights: LightSource[], propId?: string) {
  let ordinal = 0
  const collect = (parent: THREE.Object3D, offset: THREE.Vector3, settings: PointLightSettings, flicker = 0,
    id = 'prop/' + propId + '/' + ordinal++) => {
    if (settings.intensity > 0) lights.push({ id, parent, offset, settings, flicker, phase: lights.length * 2.39996, rank: 0 })
  }
  const addLight = (parent: THREE.Object3D, light: BuiltPropLight, id?: string) => collect(parent, new THREE.Vector3(light.x, light.y, light.z),
    { color: new THREE.Color(light.color), intensity: light.intensity, distance: light.distance, decay: 2 }, light.flicker, id)
  return { collect, addLight }
}

export function syncLightProxies(view: WorldViewV2, group: THREE.Group, tracker: ResourceTracker) {
  const existing = group.userData.lightProxyGroup as THREE.Group | undefined
  if (existing) {
    existing.removeFromParent()
    existing.traverse(node => {
      if (node instanceof THREE.Mesh) {
        tracker.disposeGeometry(node.geometry)
        if (!Array.isArray(node.material)) tracker.disposeMaterial(node.material)
      }
    })
    delete group.userData.lightProxyGroup
  }
  // Light proxy bulbs are strictly GM-only and never rendered in player view.
  if (view.audience !== 'gm' || !view.lights.length) return
  const proxyGroup = new THREE.Group()
  proxyGroup.name = 'gm-light-proxies'
  proxyGroup.userData.lightProxy = true
  proxyGroup.userData.ignorePlacement = true
  const geometry = tracker.trackGeometry(new THREE.SphereGeometry(0.14, 10, 8))
  for (const light of view.lights) {
    const material = tracker.trackMaterial(new THREE.MeshBasicMaterial({
      color: light.color,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    }))
    const bulb = new THREE.Mesh(geometry, material)
    bulb.name = 'gm-light-proxy'
    bulb.position.set(light.positionMm.x / 1000, light.elevationMm / 1000, light.positionMm.y / 1000)
    bulb.castShadow = false
    bulb.receiveShadow = false
    bulb.userData.lightProxy = true
    bulb.userData.ignorePlacement = true
    bulb.userData.pickTarget = { kind: 'light' as const, id: light.id }
    proxyGroup.add(bulb)
  }
  group.add(proxyGroup)
  group.userData.lightProxyGroup = proxyGroup
}

export function collectFloorLights(view: WorldViewV2, group: THREE.Group, lights: LightSource[], tracker?: ResourceTracker) {
  const { collect, addLight } = lightCollector(lights)
  for (const light of view.lights) {
    addLight(group, { x: light.positionMm.x / 1000, y: light.elevationMm / 1000, z: light.positionMm.y / 1000,
      color: light.color, intensity: light.intensity, distance: light.radiusMm / 1000, flicker: light.flicker }, 'light/' + light.id)
  }
  for (const lamp of windowLights(view)) {
    if (view.audience === 'player' && view.privacyMasks.some(mask => pointInResolvedMask(mask, lamp.positionMm))) continue
    collect(group, new THREE.Vector3(lamp.positionMm.x / 1000, lamp.elevationMm / 1000, lamp.positionMm.y / 1000),
      { color: new THREE.Color('#ffbd68'), intensity: 1.65, distance: lamp.radiusMm / 1000, decay: 2 }, 0,
      'opening/' + lamp.openingId)
    lights[lights.length - 1].window = true
  }
  if (tracker) syncLightProxies(view, group, tracker)
}

// A public model can be wider than its placement anchor. A bulb offset into
// the covered portion must not illuminate the visible side of the boundary.
export function coveredLight(view: WorldViewV2, position: THREE.Vector3) {
  if (view.audience !== 'player') return false
  const point = { x: Math.round(position.x * 1000), y: Math.round(position.z * 1000) }
  if (view.privacyVolumes) return view.privacyVolumes.some(mask => mask.bottomElevationMm <= position.y * 1000
    && mask.topElevationMm >= position.y * 1000 && pointInResolvedMask(mask, point))
  return view.privacyMasks.some(mask => pointInResolvedMask(mask, point))
}

export function createProp(prop: WorldViewV2['props'][number], view: WorldViewV2, pack: ThreeThemePack, tracker: ResourceTracker,
  quality: ThreeQuality, surfaces: { terrain: TerrainScene; terrainProvider?: TerrainProviderV2 }, lights: LightSource[], onReplaced: (object: THREE.Object3D) => void,
  resourceScope?: object, packs?: ReadonlyMap<string, ThreeThemePack>, features?: RenderFeatures) {
  const { collect, addLight } = lightCollector(lights, prop.id)
  const node = buildPropNode(prop, view, pack, tracker, quality, addLight, surfaces.terrainProvider, onReplaced, resourceScope, packs, features)
  applyBridgeRailPose(node, surfaces.terrain.bridgeRailPoses.get(prop.id))
  // Legacy pack meshes can contain native lights. Anchor them to the prop so a later model swap preserves their offsets.
  for (const light of node.getObjectsByProperty('isPointLight', true) as THREE.PointLight[]) {
    const offset = node.worldToLocal(light.getWorldPosition(new THREE.Vector3()))
    collect(node, offset, light, Number(light.userData.flicker) || 0)
    for (const child of [...light.children]) light.parent?.attach(child)
    light.removeFromParent()
    light.dispose()
  }
  return node
}
