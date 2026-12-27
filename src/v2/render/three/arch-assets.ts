import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { packModelPath, type BuildingStamp, type EmbeddedAssetV2, type WorldViewV2 } from '@sceneweave/core'
import type { PackResolver } from './pack-context.js'
import { clonePackAssetScene, getPackAssetManifest, isPackAssetInstalled, loadPackAssetScene } from './prop-adapter.js'
import { prepareArchitectureDetail } from './architecture-details.js'
import type { ResourceTracker } from './resource-tracker.js'

export { isPackAssetInstalled }

export type ArchAssetSlot =
  | 'chimney'
  | 'dormer'
  | 'gable-supports'
  | 'corbel'
  | 'door-frame'
  | 'door-leaf'
  | 'window-wide'
  | 'window-thin'
  | 'shutters-wide'
  | 'shutters-thin'
  | 'vine'
  | 'balcony'

export interface ArchAssetBounds {
  min: THREE.Vector3
  max: THREE.Vector3
  size: THREE.Vector3
  center: THREE.Vector3
}

const boundsCache = new WeakMap<THREE.Group, ArchAssetBounds>()
const pendingDetails = new WeakMap<THREE.Object3D, Set<Promise<void>>>()
const detailVersions = new WeakMap<THREE.Object3D, number>()

export function architectureDetailVersion(root: THREE.Object3D): number {
  return detailVersions.get(root) ?? 0
}

/** A replacement may hide procedural parts even after a viewport was warmed. */
export function pendingArchitectureDetail(node: THREE.Object3D) {
  return !!pendingDetails.get(node)?.size
}

function trackDetail(parent: THREE.Object3D, tracker: ResourceTracker, task: Promise<void>) {
  tracker.trackModel(task)
  let pending = pendingDetails.get(parent)
  if (!pending) pendingDetails.set(parent, pending = new Set())
  pending.add(task)
  const settled = () => {
    pending.delete(task)
    // Refit only the viewport proxies that contain this replacement.
    for (let p: THREE.Object3D | null = parent; p; p = p.parent) detailVersions.set(p, architectureDetailVersion(p) + 1)
  }
  void task.then(settled, settled)
}

/** Static exports need the actual replacements, including paired shutters.
 * Only wait for jobs belonging to this particular filtered scene. */
export async function waitForArchitectureDetails(root: THREE.Object3D) {
  const jobs: Promise<void>[] = []
  root.traverse(node => {
    const pending = pendingDetails.get(node)
    if (pending) jobs.push(...pending)
  })
  await Promise.all(jobs)
}

function archBounds(scene: THREE.Group): ArchAssetBounds {
  let bounds = boundsCache.get(scene)
  if (!bounds) {
    const box = new THREE.Box3().setFromObject(scene)
    bounds = {
      min: box.min.clone(),
      max: box.max.clone(),
      size: box.getSize(new THREE.Vector3()),
      center: box.getCenter(new THREE.Vector3()),
    }
    boundsCache.set(scene, bounds)
  }
  return bounds
}

function hashIndex(seed: number, count: number): number {
  if (count <= 1) return 0
  let h = (seed ^ 0x45d9f3b) | 0
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b)
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b)
  return ((h ^ (h >>> 16)) >>> 0) % count
}

/** A late floor can request a door after the viewport took its shader
 * snapshot. Start the corresponding pack requests alongside prop models.
 * Mounting still owns placement and falls back normally on cache misses. */
export async function preloadFrontageDoors(views: readonly WorldViewV2[], resolve: PackResolver, signal: AbortSignal) {
  const seeds = new Map<string, Set<number>>()
  for (const view of views) {
    const rooms = new Map(view.rooms.map(room => [room.id, room.frontage]))
    for (const wall of view.walls) {
      if (wall.roomIds.length !== 1 || !wall.openings.length) continue
      const frontage = rooms.get(wall.roomIds[0])
      if (!frontage) continue
      const pack = resolve(wall.packId)
      if (!isPackAssetInstalled(pack.id) || pack.getTownFrontageStyle?.()?.windowStyle !== 'medieval-mullion') continue
      for (const opening of wall.openings) {
        if (opening.kind !== 'door' || opening.assetRef || opening.style === 'archway' || opening.style === 'cavern-mouth') continue
        let variants = seeds.get(pack.id)
        if (!variants) seeds.set(pack.id, variants = new Set())
        variants.add((frontage.facadeSeed ?? 0) + Math.round(opening.centerOffsetMm / 1000 * 13))
      }
    }
  }
  const urls = new Set<string>()
  await Promise.all([...seeds].map(async ([id, variants]) => {
    const files = (await getPackAssetManifest(id))?.architecture
    if (!files || signal.aborted) return
    for (const seed of variants) for (const slot of ['door-frame', 'door-leaf'] as const) {
      if (urls.size >= 16) return
      const options = files[slot]
      if (!options?.length) continue
      const file = options[hashIndex(slot === 'door-frame' ? seed : seed + 3, options.length)]
      const url = `assets/packs/${id}/${file}`
      urls.add(url)
    }
  }))
  if (!signal.aborted) await Promise.all([...urls].map(loadPackAssetScene))
}

/** Fetch the same door/window variants as the placement, while the GM is
 * inspecting the preview. Roof accents also depend on the eventual room
 * ID. Limit speculative variants and leave the rest to the normal loader. */
export async function preloadBuildingDetails(houses: readonly BuildingStamp[], resolve: PackResolver,
  ready: (model: THREE.Group) => void, live: () => boolean) {
  const limit = 16
  const urls = new Set<string>()
  for (const { room, frontage, roof, openings } of houses.slice(0, 12)) {
    if (!live() || urls.size >= limit) break
    if (!frontage) continue
    const pack = resolve(room.packId)
    if (!isPackAssetInstalled(pack.id)) continue
    const style = pack.getTownFrontageStyle?.()
    if (style?.windowStyle !== 'medieval-mullion') continue
    const files = (await getPackAssetManifest(pack.id))?.architecture
    if (!files || !live()) continue
    const queue = (slot: ArchAssetSlot, index: number) => {
      const file = files[slot]?.[index]
      if (file && urls.size < limit) urls.add(`assets/packs/${pack.id}/${file}`)
    }
    const seed = frontage.facadeSeed ?? 0
    for (const opening of openings) {
      const center = opening.centerOffsetMm / 1000
      if (opening.kind === 'door') {
        const variant = seed + Math.round(center * 13)
        queue('door-frame', hashIndex(variant, files['door-frame']?.length ?? 0))
        queue('door-leaf', hashIndex(variant + 3, files['door-leaf']?.length ?? 0))
      } else if (opening.widthMm <= 1250) {
        const wide = opening.widthMm >= 850
        const slot = wide ? 'window-wide' : 'window-thin'
        const index = hashIndex(seed + Math.round(center * 10), files[slot]?.length ?? 0)
        queue(slot, index)
        const shutters = wide ? 'shutters-wide' : 'shutters-thin'
        if (files[slot]?.length) queue(shutters, index % (files[shutters]?.length || 1))
      }
    }
    if (roof.style === 'gable') {
      queue('dormer', 0)
      queue('gable-supports', 0)
    }
    if (roof.style !== 'none') {
      queue('chimney', 0)
      queue('chimney', 1)
    }
    if (frontage.storeys > 1) queue('corbel', 0)
    if (style.cornerStyle === 'timber-post') queue('vine', 0)
  }
  if (!live()) return
  await Promise.all([...urls].map(async url => {
    const model = await loadPackAssetScene(url)
    if (model && live()) ready(model)
  }))
}

function prepareClone(proto: THREE.Group, name: string, parent: THREE.Object3D, tracker: ResourceTracker): THREE.Group {
  // The pack's cached prototype must never inherit this viewport's light atlas.
  const clone = tracker.trackObject(clonePackAssetScene(proto, tracker))
  clone.name = name
  clone.userData.ignorePlacement = true
  const wallId = parent.userData.wallId
  const normal = parent.userData.exteriorWallNormal
  const pickTarget = parent.userData.pickTarget
  clone.traverse(node => {
    node.userData.ignorePlacement = true
    if (pickTarget !== undefined) node.userData.pickTarget = pickTarget
    if (node instanceof THREE.Mesh) {
      node.castShadow = true
      node.receiveShadow = true
      if (wallId !== undefined) node.userData.wallId = wallId
      if (normal !== undefined) node.userData.exteriorWallNormal = normal
    }
  })
  return clone
}

/**
 * Asynchronously mount a pack-provided architectural detail `.glb` into `parent`.
 * No-ops cleanly when the pack has no installed overlay manifest (e.g. offline, Node/Vitest, or other themes).
 */
export function mountArchAsset(
  parent: THREE.Object3D,
  packId: string,
  slot: ArchAssetSlot,
  seed: number,
  tracker: ResourceTracker,
  place: (instance: THREE.Group, bounds: ArchAssetBounds) => void,
): void {
  if (!isPackAssetInstalled(packId) || tracker.isDisposed()) return
  const manifestPromise = getPackAssetManifest(packId)
  if (!manifestPromise) return
  trackDetail(parent, tracker, manifestPromise.then(async manifest => {
    if (!manifest?.architecture || tracker.isDisposed()) return
    const variants = manifest.architecture[slot]
    if (!variants?.length) return
    const rel = variants[hashIndex(seed, variants.length)]
    const proto = await loadPackAssetScene(`assets/packs/${packId}/${rel}`)
    if (!proto || tracker.isDisposed()) return
    const bounds = archBounds(proto)
    if (bounds.size.x <= 1e-4 || bounds.size.y <= 1e-4 || bounds.size.z <= 1e-4) return
    const instance = prepareClone(proto, `arch-${slot}`, parent, tracker)
    try {
      const ready = prepareArchitectureDetail(parent, instance)
      if (ready) await ready
    } catch { return } // Keep the procedural detail on a failed GPU preparation.
    if (tracker.isDisposed()) return
    place(instance, bounds)
    parent.add(instance)
  }))
}

/**
 * Mount a matched primary + secondary pair (e.g. arched window + arched open shutters)
 * using the exact same variant index and shared primary bounding box.
 */
export function mountPairedArchAssets(
  parent: THREE.Object3D,
  packId: string,
  primarySlot: ArchAssetSlot,
  secondarySlot: ArchAssetSlot,
  seed: number,
  tracker: ResourceTracker,
  place: (primary: THREE.Group, secondary: THREE.Group | null, primaryBounds: ArchAssetBounds) => void,
): void {
  if (!isPackAssetInstalled(packId) || tracker.isDisposed()) return
  const manifestPromise = getPackAssetManifest(packId)
  if (!manifestPromise) return
  trackDetail(parent, tracker, manifestPromise.then(async manifest => {
    if (!manifest?.architecture || tracker.isDisposed()) return
    const primaryList = manifest.architecture[primarySlot]
    if (!primaryList?.length) return
    const secondaryList = manifest.architecture[secondarySlot]
    const index = hashIndex(seed, primaryList.length)
    const primaryUrl = `assets/packs/${packId}/${primaryList[index]}`
    const secondaryUrl = secondaryList?.length
      ? `assets/packs/${packId}/${secondaryList[index % secondaryList.length]}`
      : null
    const [primaryProto, secondaryProto] = await Promise.all([
      loadPackAssetScene(primaryUrl),
      secondaryUrl ? loadPackAssetScene(secondaryUrl) : Promise.resolve(null),
    ])
    if (!primaryProto || tracker.isDisposed()) return
    const bounds = archBounds(primaryProto)
    if (bounds.size.x <= 1e-4 || bounds.size.y <= 1e-4 || bounds.size.z <= 1e-4) return
    const primary = prepareClone(primaryProto, `arch-${primarySlot}`, parent, tracker)
    const secondary = secondaryProto ? prepareClone(secondaryProto, `arch-${secondarySlot}`, parent, tracker) : null
    try {
      const a = prepareArchitectureDetail(parent, primary)
      const b = secondary && prepareArchitectureDetail(parent, secondary)
      if (a || b) await Promise.all([a, b])
    } catch { return }
    if (tracker.isDisposed()) return
    place(primary, secondary, bounds)
    parent.add(primary)
    if (secondary) parent.add(secondary)
  }))
}

export function hideNamedChildren(parent: THREE.Object3D, names: ReadonlySet<string>): void {
  for (const child of parent.children) {
    if (names.has(child.name)) child.visible = false
  }
}

/**
 * Mount a specific pack architectural GLB file (e.g. door frame/leaf, window, shutter)
 * directly on any wall or opening without requiring `room.frontage`.
 */
export function mountExplicitArchFile(
  parent: THREE.Object3D,
  packId: string,
  relativeFile: string,
  name: string,
  tracker: ResourceTracker,
  place: (instance: THREE.Group, bounds: ArchAssetBounds) => void,
): void {
  if (!isPackAssetInstalled(packId) || !packModelPath.test(relativeFile) || tracker.isDisposed()) return
  trackDetail(parent, tracker, loadPackAssetScene(`assets/packs/${packId}/${relativeFile}`).then(async proto => {
    if (!proto || tracker.isDisposed()) return
    const bounds = archBounds(proto)
    if (bounds.size.x <= 1e-4 || bounds.size.y <= 1e-4 || bounds.size.z <= 1e-4) return
    const instance = prepareClone(proto, name, parent, tracker)
    try {
      const ready = prepareArchitectureDetail(parent, instance)
      if (ready) await ready
    } catch { return }
    if (tracker.isDisposed()) return
    place(instance, bounds)
    parent.add(instance)
  }))
}

let openingMeshoptPromise: Promise<unknown> | undefined
async function getOpeningMeshoptDecoder(): Promise<unknown> {
  if (!openingMeshoptPromise) {
    openingMeshoptPromise = import('three/addons/libs/meshopt_decoder.module.js')
      .then(async mod => {
        if (mod.MeshoptDecoder?.ready) await mod.MeshoptDecoder.ready
        return mod.MeshoptDecoder
      })
      .catch(() => null)
  }
  return openingMeshoptPromise
}

function validEmbeddedGlbUrl(asset: EmbeddedAssetV2 | undefined): string | undefined {
  if (!asset || asset.mimeType !== 'model/gltf-binary' || typeof asset.dataUrl !== 'string') return undefined
  const url = asset.dataUrl
  if (url.startsWith('blob:')) return /^blob:(?:null\/|[a-z][a-z0-9+.-]*:)\S+$/i.test(url) && URL.canParse(url) ? url : undefined
  const prefix = `data:${asset.mimeType};base64,`
  if (!url.startsWith(prefix)) return undefined
  const payload = url.slice(prefix.length)
  if (!payload.length) return undefined
  return url
}

/**
 * Load and mount a user-imported embedded GLB on a door leaf or window opening.
 */
export function mountEmbeddedOpeningGlb(
  parent: THREE.Object3D,
  asset: EmbeddedAssetV2 | undefined,
  name: string,
  tracker: ResourceTracker,
  place: (instance: THREE.Group, bounds: ArchAssetBounds) => void,
): void {
  const url = validEmbeddedGlbUrl(asset)
  if (!url || tracker.isDisposed()) return
  const task = (async () => {
    const manager = new THREE.LoadingManager().setURLModifier(resourceUrl => {
      if (resourceUrl.startsWith('data:') || resourceUrl.startsWith('blob:')) return resourceUrl
      throw new Error('Opening GLB dependencies must be embedded')
    })
    const loader = new GLTFLoader(manager)
    const decoder = await getOpeningMeshoptDecoder()
    if (decoder) loader.setMeshoptDecoder(decoder as Parameters<GLTFLoader['setMeshoptDecoder']>[0])
    const gltf = await loader.loadAsync(url)
    if (tracker.isDisposed()) return
    const bounds = archBounds(gltf.scene)
    if (bounds.size.x <= 1e-4 || bounds.size.y <= 1e-4 || bounds.size.z <= 1e-4) return
    const instance = tracker.trackObject(gltf.scene)
    instance.name = name
    instance.userData.ignorePlacement = true
    const wallId = parent.userData.wallId
    const normal = parent.userData.exteriorWallNormal
    const pickTarget = parent.userData.pickTarget
    instance.traverse(node => {
      node.userData.ignorePlacement = true
      if (pickTarget !== undefined) node.userData.pickTarget = pickTarget
      if (node instanceof THREE.Mesh) {
        node.castShadow = true
        node.receiveShadow = true
        if (wallId !== undefined) node.userData.wallId = wallId
        if (normal !== undefined) node.userData.exteriorWallNormal = normal
      }
    })
    try {
      const ready = prepareArchitectureDetail(parent, instance)
      if (ready) await ready
    } catch { return }
    if (tracker.isDisposed()) return
    place(instance, bounds)
    parent.add(instance)
  })().catch(() => {
    // Keep procedural opening geometry if embedded GLB fails to decode.
  })
  trackDetail(parent, tracker, task)
}
