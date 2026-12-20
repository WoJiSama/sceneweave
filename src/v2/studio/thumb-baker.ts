import {
  DEFAULT_MAX_THUMB_ENTRIES,
  getThumbCache,
  type PersonalAssetBinaryV2,
  type ThumbView,
} from '@sceneweave/storage'
import type { UnifiedAssetEntry } from './asset-catalog-types.js'

const THUMB_SIZE = 160
const PERSONAL_THUMB_SIZE = 256

interface BakerResources {
  THREE: typeof import('three')
  GLTFLoader: typeof import('three/addons/loaders/GLTFLoader.js').GLTFLoader
  meshoptDecoder?: unknown
  renderer: import('three').WebGLRenderer
  canvas: HTMLCanvasElement
}

let bakerPromise: Promise<BakerResources | null> | undefined
const inFlightThumbs = new Map<string, Promise<string | undefined>>()
const bakeQueue: (() => Promise<void>)[] = []
let queueRunning = false

function canUseWebGL(): boolean {
  if (typeof document === 'undefined' || typeof WebGLRenderingContext === 'undefined') return false
  try {
    const probe = document.createElement('canvas')
    const gl = probe.getContext('webgl2') || probe.getContext('webgl')
    if (!gl) return false
    const ext = gl.getExtension?.('WEBGL_lose_context')
    ext?.loseContext?.()
    return true
  } catch {
    return false
  }
}

async function getBakerResources(): Promise<BakerResources | null> {
  if (!bakerPromise) {
    bakerPromise = (async () => {
      if (!canUseWebGL()) return null
      try {
        const [THREE, { GLTFLoader }, meshoptMod] = await Promise.all([
          import('three'),
          import('three/addons/loaders/GLTFLoader.js'),
          import('three/addons/libs/meshopt_decoder.module.js').catch(() => undefined),
        ])
        let meshoptDecoder: unknown
        if (meshoptMod?.MeshoptDecoder) {
          if (meshoptMod.MeshoptDecoder.ready) await meshoptMod.MeshoptDecoder.ready
          meshoptDecoder = meshoptMod.MeshoptDecoder
        }
        const canvas = document.createElement('canvas')
        canvas.width = THUMB_SIZE
        canvas.height = THUMB_SIZE
        const renderer = new THREE.WebGLRenderer({
          canvas,
          alpha: true,
          antialias: true,
          preserveDrawingBuffer: true,
        })
        renderer.setPixelRatio(1)
        renderer.setSize(THUMB_SIZE, THUMB_SIZE, false)
        renderer.setClearColor(0x000000, 0)
        renderer.outputColorSpace = THREE.SRGBColorSpace
        renderer.toneMapping = THREE.ACESFilmicToneMapping
        renderer.toneMappingExposure = 1.05
        return { THREE, GLTFLoader, meshoptDecoder, renderer, canvas }
      } catch {
        return null
      }
    })()
  }
  return bakerPromise
}

function disposeObjectTree(THREE: typeof import('three'), root: import('three').Object3D): void {
  const geometries = new Set<import('three').BufferGeometry>()
  const materials = new Set<import('three').Material>()
  const textures = new Set<import('three').Texture>()

  root.traverse(node => {
    const mesh = node as import('three').Mesh
    if (mesh.geometry instanceof THREE.BufferGeometry) geometries.add(mesh.geometry)
    const list = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []
    for (const mat of list) {
      materials.add(mat)
      for (const value of Object.values(mat)) {
        if (value instanceof THREE.Texture) textures.add(value)
      }
    }
  })

  for (const texture of textures) texture.dispose()
  for (const material of materials) material.dispose()
  for (const geometry of geometries) geometry.dispose()
}

function addThumbnailLights(THREE: typeof import('three'), scene: import('three').Scene): void {
  const hemi = new THREE.HemisphereLight(0xf6f8ff, 0x6f685c, 1.05)
  const key = new THREE.DirectionalLight(0xfff1dc, 1.85)
  key.position.set(4, 6, 5)
  const fill = new THREE.DirectionalLight(0xc8dcf8, 0.75)
  fill.position.set(-4, 2.5, -3)
  scene.add(hemi, key, fill)
}

function renderCardPreview(
  resources: BakerResources,
  model: import('three').Object3D,
  size: number,
): string | undefined {
  const { THREE, renderer, canvas } = resources
  renderer.setSize(size, size, false)
  const scene = new THREE.Scene()
  addThumbnailLights(THREE, scene)

  const wrapper = new THREE.Group()
  wrapper.add(model)
  scene.add(wrapper)

  const box = new THREE.Box3().setFromObject(model)
  if (box.isEmpty()) return undefined
  const center = box.getCenter(new THREE.Vector3())
  const dims = box.getSize(new THREE.Vector3())
  const maxDim = Math.max(dims.x, dims.y, dims.z)
  if (!Number.isFinite(maxDim) || maxDim <= 0) return undefined

  model.position.sub(center)
  const radius = Math.max(dims.length() * 0.5, maxDim * 0.5)
  const fovDeg = 32
  const camera = new THREE.PerspectiveCamera(fovDeg, 1, Math.max(0.01, radius * 0.02), radius * 20)
  const dist = (radius / Math.sin(THREE.MathUtils.degToRad(fovDeg / 2))) * 1.12
  camera.position.set(dist * 0.62, dist * 0.5, dist * 0.68)
  camera.lookAt(0, -dims.y * 0.04, 0)

  renderer.clear()
  renderer.render(scene, camera)
  const dataUrl = canvas.toDataURL('image/png')
  return dataUrl.startsWith('data:image/') ? dataUrl : undefined
}

function renderTopDownPreview(
  resources: BakerResources,
  model: import('three').Object3D,
  size: number,
): string | undefined {
  const { THREE, renderer, canvas } = resources
  renderer.setSize(size, size, false)
  const scene = new THREE.Scene()
  addThumbnailLights(THREE, scene)

  const wrapper = new THREE.Group()
  wrapper.add(model)
  scene.add(wrapper)

  const box = new THREE.Box3().setFromObject(model)
  if (box.isEmpty()) return undefined
  const center = box.getCenter(new THREE.Vector3())
  const dims = box.getSize(new THREE.Vector3())
  const span = Math.max(dims.x, dims.z, 0.001) * 1.12
  if (!Number.isFinite(span) || span <= 0) return undefined

  model.position.sub(center)
  const half = span * 0.5
  const camera = new THREE.OrthographicCamera(-half, half, half, -half, 0.01, Math.max(10, dims.y * 10 + 10))
  camera.position.set(0, Math.max(2, dims.y * 3 + 1), 0.0001)
  camera.up.set(0, 0, -1)
  camera.lookAt(0, 0, 0)

  renderer.clear()
  renderer.render(scene, camera)
  const dataUrl = canvas.toDataURL('image/png')
  return dataUrl.startsWith('data:image/') ? dataUrl : undefined
}

function createLoader(resources: BakerResources): import('three/addons/loaders/GLTFLoader.js').GLTFLoader {
  const loader = new resources.GLTFLoader()
  if (resources.meshoptDecoder) {
    loader.setMeshoptDecoder(
      resources.meshoptDecoder as Parameters<import('three/addons/loaders/GLTFLoader.js').GLTFLoader['setMeshoptDecoder']>[0],
    )
  }
  return loader
}

function drainQueue(): void {
  if (queueRunning) return
  queueRunning = true
  const run = async () => {
    while (bakeQueue.length > 0) {
      const task = bakeQueue.shift()
      if (!task) continue
      try {
        await task()
      } catch {
        // Individual bake tasks fail gracefully and resolve to undefined.
      }
    }
    queueRunning = false
  }
  void run()
}

function enqueueBake<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    bakeQueue.push(async () => {
      try {
        resolve(await fn())
      } catch (error) {
        reject(error)
      }
    })
    drainQueue()
  })
}

async function bakeFromUrl(url: string, cacheKey: string, view: ThumbView): Promise<string | undefined> {
  const resources = await getBakerResources()
  if (!resources) return undefined
  const loader = createLoader(resources)
  let root: import('three').Object3D | undefined
  try {
    const gltf = await loader.loadAsync(url)
    root = gltf.scene
    const render = view === 'top' ? renderTopDownPreview : renderCardPreview
    const dataUrl = render(resources, root, THUMB_SIZE)
    if (!dataUrl) return undefined
    const cache = getThumbCache()
    await cache.putThumb({ key: cacheKey, dataUrl, width: THUMB_SIZE, height: THUMB_SIZE })
    await cache.pruneOlderThan(DEFAULT_MAX_THUMB_ENTRIES)
    return dataUrl
  } catch {
    return undefined
  } finally {
    if (root) disposeObjectTree(resources.THREE, root)
  }
}

/**
 * Lazily fetch/bake a 160x160 transparent model preview for a catalog entry.
 * Uses IndexedDB caching, in-flight deduplication, and a concurrency-1 background queue.
 */
export function requestLazyModelThumb(
  entry: Pick<UnifiedAssetEntry, 'thumbCacheKey' | 'bakeModelUrl'>,
): Promise<string | undefined> {
  const { thumbCacheKey, bakeModelUrl } = entry
  if (!thumbCacheKey || !bakeModelUrl) return Promise.resolve(undefined)

  const existing = inFlightThumbs.get(thumbCacheKey)
  if (existing) return existing

  const promise = (async () => {
    try {
      const cached = await getThumbCache().getThumb(thumbCacheKey)
      if (cached) return cached.dataUrl
      const view: ThumbView = thumbCacheKey.endsWith('|top') ? 'top' : 'card'
      return await enqueueBake(() => bakeFromUrl(bakeModelUrl, thumbCacheKey, view))
    } catch {
      return undefined
    } finally {
      inFlightThumbs.delete(thumbCacheKey)
    }
  })()

  inFlightThumbs.set(thumbCacheKey, promise)
  return promise
}

/**
 * Dynamically load Three.js to bake both a 2D top-down orthographic PNG (`topDown`)
 * and a 3/4 card preview PNG (`cardPreview`) from raw GLB bytes.
 * Fails gracefully with `{}` in headless / no-WebGL environments.
 */
export async function bakePersonalModelThumbnails(
  glbBytes: Uint8Array,
): Promise<{ topDown?: PersonalAssetBinaryV2; cardPreview?: PersonalAssetBinaryV2 }> {
  const resources = await getBakerResources()
  if (!resources) return {}

  return enqueueBake(async () => {
    const loader = createLoader(resources)
    const copy = new Uint8Array(glbBytes.byteLength)
    copy.set(glbBytes)
    let root: import('three').Object3D | undefined
    try {
      const gltf = await loader.parseAsync(copy.buffer, '')
      root = gltf.scene
      const topDownUrl = renderTopDownPreview(resources, root.clone(true), PERSONAL_THUMB_SIZE)
      const cardUrl = renderCardPreview(resources, root.clone(true), PERSONAL_THUMB_SIZE)
      return {
        ...(topDownUrl && {
          topDown: {
            mimeType: 'image/png',
            dataUrl: topDownUrl,
            pixelWidth: PERSONAL_THUMB_SIZE,
            pixelHeight: PERSONAL_THUMB_SIZE,
          },
        }),
        ...(cardUrl && {
          cardPreview: {
            mimeType: 'image/png',
            dataUrl: cardUrl,
            pixelWidth: PERSONAL_THUMB_SIZE,
            pixelHeight: PERSONAL_THUMB_SIZE,
          },
        }),
      }
    } catch {
      return {}
    } finally {
      if (root) disposeObjectTree(resources.THREE, root)
    }
  })
}
