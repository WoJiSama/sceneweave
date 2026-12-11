import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { clone as cloneSkinnedScene } from 'three/addons/utils/SkeletonUtils.js'
import { z } from 'zod'
import type { BuiltProp3D, BuiltPropLight, EmbeddedAssetV2, PropV2, WorldViewV2 } from '@sceneweave/core'
import type { TerrainProviderV2 } from '@sceneweave/terrain'
import { addBox, addMesh, embeddedAssetUrl, surfaceMaterial } from './architecture.js'
import type { ThreeThemePack } from './architecture.js'
import { ResourceTracker } from './resource-tracker.js'

export type ThreeQuality = 'high' | 'balanced'
export interface PropEntity3D {
  kind: 'prop'
  id: string
  name: string
  category: PropV2['category']
  tier: 'A' | 'B' | 'C'
}

export type PropNode3D = THREE.Group & {
  userData: {
    entity: PropEntity3D
    footprintM: [number, number]
    animators: NonNullable<BuiltProp3D<THREE.Object3D>['animators']>
  }
}

type Size = [width: number, height: number, depth: number]
// Templates contain only static fallback meshes. Each prop gets its own transforms and shares the view's draw resources.
const fallbackTemplates = new WeakMap<ResourceTracker, Map<string, THREE.Group>>()
const assetsByTracker = new WeakMap<ResourceTracker, WeakMap<EmbeddedAssetV2, THREE.Texture>>()

const heroModelDirectory = `${import.meta.env?.BASE_URL ?? '/'}assets/models/`
const heroModelFilename = /^[a-z0-9][a-z0-9._-]*\.glb$/i
const millimeters = z.number().int().positive()
const heroModelManifestSchema = z.object({
  format: z.literal('sceneweave-hero-models'),
  schemaVersion: z.literal(1),
  license: z.string().min(1),
  attribution: z.string().min(1),
  models: z.array(z.object({
    id: z.string().min(1),
    category: z.string().min(1),
    file: z.string().regex(heroModelFilename),
    packIds: z.array(z.string().min(1)).optional(),
    license: z.string().min(1),
    defaultSizeMm: z.object({ width: millimeters, depth: millimeters, height: millimeters }),
  })),
})
export type HeroModelManifest = z.infer<typeof heroModelManifestSchema>

// A null manifest disables further browser requests until the cache is cleared.
let builtinHeroManifest: Promise<HeroModelManifest | null> | null | undefined
const builtinHeroScenes = new Map<string, Promise<THREE.Group | null>>()
const builtinHeroResources = new WeakMap<ResourceTracker, {
  geometries: WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>
  materials: WeakMap<THREE.Material, THREE.Material>
  textures: WeakMap<THREE.Texture, THREE.Texture>
}>()

export function resolveBuiltinHeroModelUrl(category: PropV2['category'], packId: string, manifest: HeroModelManifest): string | null {
  const matches = manifest.models.filter(model => model.category === category && heroModelFilename.test(model.file))
  const match = matches.find(model => model.packIds?.includes(packId)) ?? matches.find(model => model.packIds === undefined)
  return match ? heroModelDirectory + match.file : null
}

export function clearBuiltinHeroModelCache(): void {
  builtinHeroManifest = undefined
  builtinHeroScenes.clear()
}

async function fetchBuiltinHeroManifest(): Promise<HeroModelManifest | null> {
  try {
    const response = await fetch(heroModelDirectory + 'manifest.json')
    if (response.ok) {
      const result = heroModelManifestSchema.safeParse(await response.json())
      if (result.success) return result.data
    }
  } catch {
    // Offline or unavailable assets leave the procedural geometry in place.
  }
  return null
}

function getBuiltinHeroManifest(): Promise<HeroModelManifest | null> | undefined {
  if (builtinHeroManifest === null || typeof document === 'undefined' || typeof fetch !== 'function') return undefined
  if (!builtinHeroManifest) {
    const request = Promise.resolve().then(fetchBuiltinHeroManifest).then(manifest => {
      if (!manifest && builtinHeroManifest === request) builtinHeroManifest = null
      return manifest
    })
    builtinHeroManifest = request
  }
  return builtinHeroManifest
}

function loadBuiltinHeroScene(url: string): Promise<THREE.Group | null> {
  let request = builtinHeroScenes.get(url)
  if (!request) {
    request = Promise.resolve().then(() => new GLTFLoader().loadAsync(url)).then(({ scene }) => {
      const bounds = new THREE.Box3().setFromObject(scene)
      return bounds.isEmpty() || ![...bounds.min.toArray(), ...bounds.max.toArray()].every(Number.isFinite) ? null : scene
    }).catch(() => null)
    builtinHeroScenes.set(url, request)
  }
  return request
}

function embeddedTexture(asset: EmbeddedAssetV2 | undefined, tracker: ResourceTracker): THREE.Texture | undefined {
  if (!asset || asset.mimeType === 'model/gltf-binary' || typeof document === 'undefined') return undefined
  const url = embeddedAssetUrl(asset)
  if (!url) return undefined
  let cache = assetsByTracker.get(tracker)
  if (!cache) {
    cache = new WeakMap()
    assetsByTracker.set(tracker, cache)
  }
  const existing = cache.get(asset)
  if (existing) return existing
  const texture = tracker.trackTexture(new THREE.TextureLoader().load(url))
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4
  cache.set(asset, texture)
  const ownedAssets = cache
  texture.addEventListener('dispose', () => ownedAssets.delete(asset))
  return texture
}

function seededRandom(id: string): () => number {
  let seed = 0x811c9dc5
  for (let i = 0; i < id.length; i++) seed = Math.imul(seed ^ id.charCodeAt(i), 0x01000193)
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let bits = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    bits = (bits + Math.imul(bits ^ (bits >>> 7), 61 | bits)) ^ bits
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296
  }
}

function attachLight(group: THREE.Object3D, light: BuiltPropLight): void {
  const point = new THREE.PointLight(light.color, light.intensity, light.distance, 2)
  point.position.set(light.x, light.y, light.z)
  point.userData.flicker = light.flicker ?? 0
  group.add(point)
}

function volumeMaterial(
  prop: PropV2, pack: ThreeThemePack, tracker: ResourceTracker, texture?: THREE.Texture,
): THREE.MeshStandardMaterial {
  const category = prop.volumeKind === 'rock' ? 'ground-rock' : 'wood-floor'
  const triple = pack.getSurfaceMaterial(THREE, category)
  if (texture) {
    return tracker.trackMaterial(new THREE.MeshStandardMaterial({
      color: prop.tint ?? '#ffffff', map: texture, roughness: triple.roughness, metalness: triple.metalness, alphaTest: 0.14,
    }))
  }
  return surfaceMaterial(prop.tint ? { ...triple, color: prop.tint } : triple, tracker)
}

function buildVolume(
  group: THREE.Group, prop: PropV2, [width, height, depth]: Size, pack: ThreeThemePack, tracker: ResourceTracker,
  quality: ThreeQuality, texture?: THREE.Texture, sideTexture?: THREE.Texture,
): void {
  const body = volumeMaterial(prop, pack, tracker, sideTexture ?? texture)
  const top = sideTexture && texture && sideTexture !== texture ? volumeMaterial(prop, pack, tracker, texture) : body
  const boxMaterials = top === body ? body : [body, body, top, body, body, body]
  const segments = quality === 'high' ? 20 : 12
  const box = (name: string, size: Size, at: Size) => addBox(group, name, size, at, boxMaterials)

  switch (prop.volumeKind) {
    case 'table':
    case 'seat': {
      const topHeight = Math.min(0.125, height * 0.23)
      box('volume-top', [width, topHeight, depth], [0, height - topHeight / 2, 0])
      const leg = Math.min(width, depth, height) * 0.16
      const legHeight = height - topHeight
      for (const x of [-width * 0.36, width * 0.36]) {
        for (const z of [-depth * 0.35, depth * 0.35]) {
          addBox(group, 'volume-leg', [leg, legHeight, leg], [x, legHeight / 2, z], body)
        }
      }
      break
    }
    case 'round': {
      const cylinder = addMesh(group, 'round-volume', new THREE.CylinderGeometry(0.5, 0.5, height, segments), [body, top, body])
      cylinder.position.y = height / 2
      cylinder.scale.set(width, 1, depth)
      break
    }
    case 'rock': {
      const rock = addMesh(group, 'rock-volume', new THREE.IcosahedronGeometry(0.5, quality === 'high' ? 1 : 0), top)
      rock.position.y = height / 2
      rock.scale.set(width, height, depth)
      break
    }
    case 'tree': {
      const trunk = surfaceMaterial(pack.getSurfaceMaterial(THREE, 'wood-floor'), tracker)
      trunk.color.multiplyScalar(0.65)
      const crown = texture ? top : surfaceMaterial(pack.getSurfaceMaterial(THREE, 'ground-moss'), tracker)
      const radius = Math.min(width, depth) * 0.075
      const stem = addMesh(group, 'tree-trunk', new THREE.CylinderGeometry(radius * 0.58, radius, height * 0.58, quality === 'high' ? 9 : 6), trunk)
      stem.position.y = height * 0.29
      const leaves = addMesh(group, 'tree-crown', new THREE.IcosahedronGeometry(0.5, quality === 'high' ? 2 : 1), crown)
      leaves.scale.set(width, height * 0.74, depth)
      leaves.position.y = height * 0.63
      break
    }
    case 'tent': {
      const shape = new THREE.Shape().moveTo(-width / 2, 0).lineTo(width / 2, 0).lineTo(0, height).closePath()
      const tent = addMesh(group, 'tent-volume', new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false }), [body, top])
      tent.position.z = -depth / 2
      break
    }
    case 'rail': {
      const post = Math.min(depth, width * 0.16, height * 0.16)
      for (const x of [-width / 2 + post / 2, width / 2 - post / 2]) {
        addBox(group, 'rail-post', [post, height, depth], [x, height / 2, 0], body)
      }
      for (const y of [height * 0.47, height * 0.84]) {
        box('rail-crossbar', [width, height * 0.095, depth * 0.76], [0, y, 0])
      }
      break
    }
    case 'lamp': {
      const stem = Math.min(width, depth) * 0.17
      addBox(group, 'lamp-base', [width * 0.66, height * 0.1, depth * 0.66], [0, height * 0.05, 0], body)
      addBox(group, 'lamp-stem', [stem, height * 0.63, stem], [0, height * 0.36, 0], body)
      const shade = tracker.trackMaterial(top.clone())
      shade.emissive.set(prop.glow?.color ?? '#ce9b55')
      shade.emissiveIntensity = 0.36
      addBox(group, 'lamp-shade', [width * 0.9, height * 0.35, depth * 0.9], [0, height * 0.81, 0], shade)
      break
    }
    default:
      box('box-volume', [width, height, depth], [0, height / 2, 0])
  }
}

function buildCard(
  group: THREE.Group, prop: PropV2, [width, height, depth]: Size, pack: ThreeThemePack,
  tracker: ResourceTracker, texture?: THREE.Texture,
): void {
  const flat = prop.volumeKind === 'flat' || prop.layer === 'ground'
  const material = tracker.trackMaterial(new THREE.MeshBasicMaterial({
    color: prop.tint ?? (texture ? '#ffffff' : pack.getSurfaceMaterial(THREE, 'wood-floor').color),
    map: texture ?? null,
    side: THREE.DoubleSide,
    transparent: Boolean(texture),
    alphaTest: 0.12,
    polygonOffset: flat,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  }))
  if (flat) {
    const decal = addMesh(group, 'ground-decal', new THREE.PlaneGeometry(width, depth), material)
    decal.rotation.x = -Math.PI / 2
    decal.position.y = 0.012
    decal.castShadow = false
    return
  }
  const cardHeight = prop.sizeMm.height > 0 ? height : Math.max(depth, width * 0.72)
  const card = addMesh(group, 'standee-card', new THREE.PlaneGeometry(width, cardHeight), material)
  card.position.y = cardHeight / 2
  const frame = volumeMaterial(prop, pack, tracker)
  const rim = Math.min(width, cardHeight, depth) * 0.055
  addBox(group, 'standee-base', [width + rim, rim * 1.5, Math.max(rim * 2, Math.min(depth, 0.19))], [0, rim * 0.75, 0], frame)
  addBox(group, 'standee-header', [width + rim, rim, rim], [0, cardHeight, 0], frame)
  for (const x of [-width / 2, width / 2]) {
    addBox(group, 'standee-jamb', [rim, cardHeight, rim], [x, cardHeight / 2, 0], frame)
  }
}

function addFallbackMeshes(group: THREE.Group, prop: PropV2, size: Size, pack: ThreeThemePack, tracker: ResourceTracker,
  quality: ThreeQuality, texture?: THREE.Texture, sideTexture?: THREE.Texture): void {
  let templates = fallbackTemplates.get(tracker)
  if (!templates) {
    templates = new Map()
    fallbackTemplates.set(tracker, templates)
  }
  const key = JSON.stringify([pack.id, prop.category, prop.volumeKind, prop.layer, prop.tint, size, prop.sizeMm.height,
    quality, texture?.uuid, sideTexture?.uuid, prop.volumeKind === 'lamp' ? prop.glow?.color : null])
  let template = templates.get(key)
  if (!template) {
    template = new THREE.Group()
    if (prop.volumeKind && prop.volumeKind !== 'flat') buildVolume(template, prop, size, pack, tracker, quality, texture, sideTexture)
    else buildCard(template, prop, size, pack, tracker, texture)
    tracker.trackObject(template)
    templates.set(key, template)
  }
  for (const mesh of template.children) group.add(mesh.clone())
}

function glbSizeM(sizeMm: PropV2['sizeMm']): Size {
  return [Math.max(0.05, sizeMm.width / 1000), Math.max(0.05, sizeMm.height / 1000), Math.max(0.05, sizeMm.depth / 1000)]
}

export function normalizeLoadedGlbScene(root: THREE.Object3D, sizeMm: PropV2['sizeMm']): THREE.Group {
  const group = new THREE.Group().add(root)
  group.updateMatrixWorld(true)
  const bounds = new THREE.Box3().setFromObject(root)
  const size = bounds.getSize(new THREE.Vector3())
  if (!bounds.isEmpty() && [...bounds.min.toArray(), ...bounds.max.toArray(), ...size.toArray()].every(Number.isFinite)) {
    const [width, height, depth] = glbSizeM(sizeMm)
    // A flat axis adds no constraint to the uniform fit.
    const axisFit = (target: number, span: number) => span > 0 ? target / span : Infinity
    const scale = Math.min(axisFit(width, size.x), axisFit(height, size.y), axisFit(depth, size.z))
    if (Number.isFinite(scale) && scale > 0) {
      root.scale.multiplyScalar(scale)
      root.updateMatrix()
      bounds.setFromObject(root)
    }
    const center = bounds.getCenter(new THREE.Vector3())
    root.position.sub(center.setY(bounds.min.y))
    root.updateMatrix()
    group.updateMatrixWorld(true)
  }
  root.traverse(node => {
    if (node instanceof THREE.Mesh) {
      node.castShadow = true
      node.receiveShadow = true
    }
  })
  return group
}

function addGlbPlaceholder(group: THREE.Group, sizeMm: PropV2['sizeMm'], tracker: ResourceTracker): () => void {
  const size = glbSizeM(sizeMm)
  const placeholder = new THREE.Group()
  placeholder.name = 'glb-loading-placeholder'
  placeholder.position.y = size[1] / 2
  const box = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshBasicMaterial({
    color: '#706b61', opacity: 0.23, transparent: true, depthWrite: false,
  }))
  const frame = new THREE.LineSegments(new THREE.EdgesGeometry(box.geometry), new THREE.LineBasicMaterial({
    color: '#d9b472', opacity: 0.8, transparent: true, depthWrite: false,
  }))
  placeholder.add(box, frame)
  group.add(tracker.trackObject(placeholder))
  return () => {
    placeholder.removeFromParent()
    tracker.disposeGeometry(box.geometry)
    tracker.disposeGeometry(frame.geometry)
    tracker.disposeMaterial(box.material)
    tracker.disposeMaterial(frame.material)
  }
}

function trackGlbScenes(gltf: GLTF, tracker: ResourceTracker): void {
  // The scenes may share materials, geometries and texture images.
  for (const scene of new Set([gltf.scene, ...gltf.scenes])) tracker.trackObject(scene)
}

async function loadEmbeddedGlb(url: string, sizeMm: PropV2['sizeMm'], tracker: ResourceTracker): Promise<THREE.Group | undefined> {
  let gltf: GLTF | undefined
  try {
    const manager = new THREE.LoadingManager().setURLModifier(resourceUrl => {
      if (resourceUrl.startsWith('data:') || resourceUrl.startsWith('blob:')) return resourceUrl
      throw new Error('GLB dependencies must be embedded')
    })
    gltf = await new GLTFLoader(manager).loadAsync(url)
    if (!tracker.isDisposed()) {
      const model = normalizeLoadedGlbScene(gltf.scene, sizeMm)
      // Preserve the engine's atmosphere and light pool when the model arrives.
      model.traverse(node => { if (node instanceof THREE.Light) node.layers.disableAll() })
      trackGlbScenes(gltf, tracker)
      return model
    }
  } catch {
    // The prop can still use its volume or card representation.
  }
  if (gltf) {
    const unused = new ResourceTracker()
    trackGlbScenes(gltf, unused)
    unused.disposeAll()
  }
  return undefined
}

function cloneResource<T extends { clone(): T }>(source: T, copies: WeakMap<T, T>): T {
  const existing = copies.get(source)
  if (existing) return existing
  const copy = source.clone()
  copies.set(source, copy)
  return copy
}

function cloneBuiltinHeroScene(scene: THREE.Group, tracker: ResourceTracker): THREE.Object3D {
  let resources = builtinHeroResources.get(tracker)
  if (!resources) {
    resources = { geometries: new WeakMap(), materials: new WeakMap(), textures: new WeakMap() }
    builtinHeroResources.set(tracker, resources)
  }
  const { geometries, materials, textures } = resources
  const copyMaterial = (source: THREE.Material) => {
    const existing = materials.get(source)
    if (existing) return existing
    const copy = source.clone()
    for (const [key, texture] of Object.entries(source)) {
      if (!(texture instanceof THREE.Texture)) continue
      // The view owns the texture copy. Its decoded image still belongs to the cached scene.
      tracker.trackSharedTexture(texture)
      Reflect.set(copy, key, cloneResource(texture, textures))
    }
    materials.set(source, copy)
    return copy
  }
  const model = scene.getObjectByProperty('type', 'SkinnedMesh') ? cloneSkinnedScene(scene) : scene.clone(true)
  // Share draw resources among instances in this view so other views can dispose independently.
  model.traverse(node => {
    if (node instanceof THREE.Light) node.layers.disableAll()
    if (node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points) {
      node.geometry = cloneResource(node.geometry, geometries)
      node.material = Array.isArray(node.material) ? node.material.map(copyMaterial) : copyMaterial(node.material)
    }
  })
  return model
}

function mountBuiltinHeroModel(
  group: PropNode3D, prop: PropV2, packId: string, tracker: ResourceTracker,
  onReplaced?: (object: THREE.Object3D) => void,
): void {
  const manifestRequest = getBuiltinHeroManifest()
  if (!manifestRequest) return
  void manifestRequest.then(async manifest => {
    if (!manifest || tracker.isDisposed() || builtinHeroManifest !== manifestRequest) return
    const url = resolveBuiltinHeroModelUrl(prop.category, packId, manifest)
    if (!url) return
    const scene = await loadBuiltinHeroScene(url)
    if (!scene || tracker.isDisposed() || builtinHeroManifest !== manifestRequest) return
    const model = tracker.trackObject(normalizeLoadedGlbScene(cloneBuiltinHeroScene(scene, tracker), prop.sizeMm))
    const fallbacks = group.children.filter(child => !(child instanceof THREE.Light))
    group.add(model)
    for (const fallback of fallbacks) {
      const lights: THREE.Light[] = []
      fallback.traverse(node => { if (node instanceof THREE.Light) lights.push(node) })
      // The mounted light pool holds references to the original point lights.
      for (const light of lights) group.attach(light)
      fallback.removeFromParent()
      onReplaced?.(fallback)
    }
    group.userData.animators = []
    group.userData.entity.tier = 'A'
  }).catch(() => {
    // Keep the procedural geometry if the model cannot be installed.
  })
}

export function buildPropNode(
  prop: PropV2, view: WorldViewV2, pack: ThreeThemePack, tracker: ResourceTracker, quality: ThreeQuality,
  addLight: (group: THREE.Object3D, light: BuiltPropLight) => void = attachLight,
  terrainProvider?: TerrainProviderV2,
  onReplaced?: (object: THREE.Object3D) => void,
): PropNode3D {
  const modelAsset = prop.modelAssetId ? view.assets[prop.modelAssetId] : undefined
  const modelUrl = modelAsset?.mimeType === 'model/gltf-binary' ? embeddedAssetUrl(modelAsset) : undefined
  const loadTexture = () => prop.textureAssetId ? embeddedTexture(view.assets[prop.textureAssetId], tracker) : undefined
  const texture = modelUrl ? undefined : loadTexture()
  const built = modelUrl ? null : pack.buildProp(THREE, prop, { rand: seededRandom(prop.id), embeddedTexture: texture, quality })
  const fallbackTier = prop.volumeKind && prop.volumeKind !== 'flat' ? 'B' : 'C'
  const tier: PropEntity3D['tier'] = modelUrl || built ? 'A' : fallbackTier
  const scale = prop.scale ?? 1
  const width = prop.sizeMm.width / 1000
  const depth = prop.sizeMm.depth / 1000
  const height = Math.max(0.025, prop.sizeMm.height / 1000)
  const group: PropNode3D = Object.assign(new THREE.Group(), {
    userData: {
      entity: { kind: 'prop' as const, id: prop.id, name: prop.name, category: prop.category, tier },
      footprintM: [width * scale, depth * scale] as [number, number],
      animators: built?.animators ?? [],
    },
  })
  group.name = 'prop'
  group.position.set(prop.positionMm.x / 1000, prop.elevationMm / 1000, prop.positionMm.y / 1000)
  if (terrainProvider && !prop.roomId) {
    group.position.y = terrainProvider.getGroundHeightAt(group.position.x, group.position.z) + (prop.elevationMm - view.floor.elevationMm) / 1000
  }
  group.rotation.y = -THREE.MathUtils.degToRad(prop.rotationDeg)
  group.scale.setScalar(scale)
  if (quality === 'balanced' && (prop.isDecoration || prop.layer === 'ground')) {
    group.addEventListener('childadded', ({ child }) => child.traverse(node => { node.castShadow = false }))
  }
  const addFallback = (topTexture: THREE.Texture | undefined) => {
    const sideTexture = fallbackTier === 'B' && prop.sideTextureAssetId ? embeddedTexture(view.assets[prop.sideTextureAssetId], tracker) : undefined
    addFallbackMeshes(group, prop, [width, height, depth], pack, tracker, quality, topTexture, sideTexture)
    group.userData.entity.tier = fallbackTier
  }
  let emitsLight = false
  if (modelUrl) {
    const removePlaceholder = addGlbPlaceholder(group, prop.sizeMm, tracker)
    void loadEmbeddedGlb(modelUrl, prop.sizeMm, tracker).then(model => {
      if (tracker.isDisposed()) return
      if (model) {
        removePlaceholder()
        group.add(model)
      } else {
        addFallback(loadTexture())
        removePlaceholder()
        tracker.trackObject(group)
      }
    }).catch(() => {
      // Retain the placeholder if the pack's fallback also fails to build.
    })
  } else if (built) {
    built.object.traverse(node => {
      if (node instanceof THREE.PointLight && node.intensity > 0) emitsLight = true
      if (node instanceof THREE.Mesh) {
        if (built.castShadow === false || (built.castShadow === true && node === built.object)) node.castShadow = built.castShadow
        if (built.receiveShadow !== undefined) node.receiveShadow = built.receiveShadow
      }
    })
    group.add(tracker.trackObject(built.object, true))
    for (const light of built.lights ?? []) {
      addLight(group, light)
      emitsLight ||= light.intensity > 0
    }
  } else {
    addFallback(texture)
  }
  if (prop.glow && !emitsLight) {
    addLight(group, { x: 0, y: Math.max(0.1 / scale, height * 0.75), z: 0, color: prop.glow.color,
      distance: Math.max(0.1, prop.glow.radiusMm / 1000), intensity: prop.glow.intensity, flicker: prop.glow.flicker })
  }
  if (!prop.modelAssetId && !prop.textureAssetId && !tracker.isDisposed()) {
    mountBuiltinHeroModel(group, prop, view.packId, tracker, built?.ownsDrawResources ? onReplaced : undefined)
  }
  return tracker.trackObject(group)
}

export function bakePropTopDownDataUrl(prop: PropV2, pack: ThreeThemePack, sizePx = 128): string | null {
  if (typeof document === 'undefined' || !Number.isFinite(sizePx) || sizePx < 1) return null
  const tracker = new ResourceTracker()
  let renderer: THREE.WebGLRenderer | undefined
  try {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('webgl2', { alpha: true, antialias: true, preserveDrawingBuffer: true })
    if (!context) return null
    renderer = new THREE.WebGLRenderer({ canvas, context, alpha: true, antialias: true, preserveDrawingBuffer: true })
    renderer.setSize(Math.floor(sizePx), Math.floor(sizePx), false)
    renderer.setClearColor(0x000000, 0)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping

    const built = pack.buildProp(THREE, prop, { rand: seededRandom(prop.id), quality: 'high' })
    if (!built) return null
    const object = tracker.trackObject(built.object, true)
    const bounds = new THREE.Box3().setFromObject(object)
    if (bounds.isEmpty()) return null
    const size = bounds.getSize(new THREE.Vector3())
    const center = bounds.getCenter(new THREE.Vector3())
    const half = Math.max(0.01, size.x, size.z) * 0.61
    const camera = new THREE.OrthographicCamera(-half, half, half, -half, 0.01, size.y + 8)
    camera.up.set(0, 0, -1)
    camera.position.set(center.x, bounds.max.y + 3, center.z)
    camera.lookAt(center)
    const scene = new THREE.Scene()
    const key = new THREE.DirectionalLight('#ffe7ca', 2.2)
    key.position.set(center.x - 3, bounds.max.y + 6, center.z - 4)
    key.target.position.copy(center)
    scene.add(object, key, key.target, new THREE.HemisphereLight('#fff5e9', '#756f67', 1.9))
    renderer.render(scene, camera)
    return canvas.toDataURL('image/png')
  } catch {
    return null
  } finally {
    tracker.disposeAll()
    renderer?.dispose()
    renderer?.forceContextLoss()
  }
}
