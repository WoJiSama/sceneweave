import * as THREE from 'three'
import { tokenBaseStyle, type PropV2, type TokenDesign, type TokenPose } from '@sceneweave/core'
import { MiniatureModel } from './miniature-model.js'

interface BakedMapTokenPose {
  pose: TokenPose
  sizeMm: PropV2['sizeMm']
  png: Blob
  widthPx: number
  heightPx: number
  glb: Uint8Array
}

interface MiniatureImages {
  skin?: HTMLImageElement
  base?: HTMLImageElement
}

/** Freeze the chosen pose into a mesh-only group. Meshes have no rig identifiers or workshop metadata. */
function freezePose(model: MiniatureModel, design: TokenDesign) {
  const group = new THREE.Group()
  const ownedGeometries: THREE.BufferGeometry[] = []
  const vertex = new THREE.Vector3()
  model.object.updateMatrixWorld(true)
  model.object.traverseVisible(source => {
    if (!(source instanceof THREE.Mesh)) return
    let geometry = source.geometry
    if (source instanceof THREE.SkinnedMesh) {
      geometry = source.geometry.clone()
      ownedGeometries.push(geometry)
      const positions = geometry.getAttribute('position')
      for (let index = 0; index < positions.count; index++) {
        source.getVertexPosition(index, vertex)
        positions.setXYZ(index, vertex.x, vertex.y, vertex.z)
      }
      geometry.deleteAttribute('skinIndex')
      geometry.deleteAttribute('skinWeight')
      geometry.deleteAttribute('tangent')
      geometry.computeVertexNormals()
      geometry.computeBoundingBox()
      geometry.computeBoundingSphere()
    }
    const mesh = new THREE.Mesh(geometry, source.material)
    mesh.matrix.copy(source.matrixWorld)
    mesh.matrixAutoUpdate = false
    group.add(mesh)
  })
  const bounds = new THREE.Box3().setFromObject(group, true)
  const width = Math.max(1, Math.ceil(2 * Math.max(Math.abs(bounds.min.x), Math.abs(bounds.max.x))))
  const depth = Math.max(1, Math.ceil(2 * Math.max(Math.abs(bounds.min.z), Math.abs(bounds.max.z))))
  const height = Math.max(1, Math.ceil(bounds.max.y - bounds.min.y))
  const lift = design.base === 'none' ? -bounds.min.y : tokenBaseStyle(design).thicknessMm
  group.scale.setScalar(0.001)
  group.position.y = lift / 1000
  group.updateMatrixWorld(true)
  return { group, sizeMm: { width, depth, height }, ownedGeometries }
}

function imageTexture(image: HTMLImageElement | undefined, pixelArt: boolean) {
  if (!image) return undefined
  const texture = new THREE.Texture(image)
  texture.colorSpace = THREE.SRGBColorSpace
  if (pixelArt) {
    texture.minFilter = texture.magFilter = THREE.NearestFilter
    texture.generateMipmaps = false
  } else texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.needsUpdate = true
  return texture
}

function createBakeModel(design: TokenDesign, images: MiniatureImages) {
  const skin = imageTexture(images.skin, true)
  const base = imageTexture(images.base, false)
  try {
    const model = new MiniatureModel(design, undefined, skin, base)
    return {
      model,
      dispose() {
        model.dispose()
        skin?.dispose()
        base?.dispose()
      },
    }
  } catch (failure) {
    skin?.dispose()
    base?.dispose()
    throw failure
  }
}

export async function bakeCurrentMiniatureGlb(
  design: TokenDesign, images: MiniatureImages, exportGlb: (root: THREE.Object3D) => Promise<Uint8Array>,
): Promise<Uint8Array> {
  const baked = createBakeModel(design, images)
  try {
    const { group, ownedGeometries } = freezePose(baked.model, design)
    try {
      return await exportGlb(group)
    } finally {
      for (const geometry of ownedGeometries) geometry.dispose()
    }
  } finally {
    baked.dispose()
  }
}

/** Generate visible media once at library save so placing or switching a 2D token needs no WebGL. */
export async function bakeMapToken(
  design: TokenDesign, images: MiniatureImages, exportGlb: (root: THREE.Object3D) => Promise<Uint8Array>,
): Promise<BakedMapTokenPose[]> {
  const { model, dispose } = createBakeModel(design, images)
  let renderer: THREE.WebGLRenderer | undefined
  try {
    renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true, powerPreference: 'low-power' })
    renderer.setClearColor(0x000000, 0)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    const canvas = renderer.domElement
    const scene = new THREE.Scene()
    const light = new THREE.DirectionalLight('#ffe9d8', 2.6)
    light.position.set(-3, 7, -4)
    scene.add(light, new THREE.HemisphereLight('#fff3e8', '#687889', 2.1))
    const result: BakedMapTokenPose[] = []
    for (const pose of design.poses) {
      if (pose.draft && pose.id !== design.activePose) continue
      model.pose(pose)
      const { group, sizeMm, ownedGeometries } = freezePose(model, design)
      try {
        const span = Math.max(sizeMm.width, sizeMm.depth)
        const widthPx = Math.max(1, Math.round(192 * sizeMm.width / span))
        const heightPx = Math.max(1, Math.round(192 * sizeMm.depth / span))
        const halfWidth = sizeMm.width / 2000, halfDepth = sizeMm.depth / 2000
        const distance = sizeMm.height / 1000 + 4
        const camera = new THREE.OrthographicCamera(-halfWidth, halfWidth, halfDepth, -halfDepth, 0.01, distance + 4)
        camera.up.set(0, 0, -1)
        camera.position.set(0, distance, 0)
        camera.lookAt(0, 0, 0)
        scene.add(group)
        renderer.setSize(widthPx, heightPx, false)
        renderer.render(scene, camera)
        const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => {
          if (blob) resolve(blob)
          else reject(new Error('浏览器未能编码棋子图像。'))
        }, 'image/png'))
        const glb = await exportGlb(group)
        result.push({ pose, sizeMm, png, widthPx, heightPx, glb })
      } finally {
        group.removeFromParent()
        for (const geometry of ownedGeometries) geometry.dispose()
      }
    }
    return result
  } finally {
    dispose()
    renderer?.dispose()
    renderer?.forceContextLoss()
  }
}
