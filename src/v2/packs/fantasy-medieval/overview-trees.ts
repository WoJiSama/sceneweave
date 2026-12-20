import type * as Three from 'three'
import type { PropV2, ThemePack3D } from '@sceneweave/core'
import { canopyTones, seededVariant } from './seeded-palette.js'

interface TreeGeometry {
  positions: number[]
  colors: number[]
  triangles: number[]
}

interface TreePose {
  phase: number
  leanX: number
  leanZ: number
  spread: number
  lift: number
}

interface CrownLayer {
  x: number
  z: number
  width: number
  depth: number
  low: number
  high: number
  color: string
}

interface CrownProfile {
  sides: number
  rim: number
  ruffle: number
  pitch: number
  rounded?: boolean
}

const poses: readonly TreePose[] = [
  { phase: 0.16, leanX: 0.028, leanZ: -0.025, spread: 0.03, lift: 0.012 },
  { phase: 0.52, leanX: 0.138, leanZ: 0.018, spread: -0.12, lift: 0.025 },
  { phase: 0.93, leanX: -0.077, leanZ: 0.128, spread: 0.13, lift: -0.034 },
]

// Levels, masses and colors follow the normalized built-in pine-tree.glb and broadleaf-tree.glb.
const pineLayers: readonly CrownLayer[] = [
  { x: 0, z: 0, width: 1, depth: 1, low: 0.132, high: 0.540, color: '#395748' },
  { x: 0.061, z: -0.025, width: 0.78, depth: 0.90, low: 0.290, high: 0.689, color: '#496954' },
  { x: 0.012, z: -0.053, width: 0.57, depth: 0.73, low: 0.461, high: 0.847, color: '#597760' },
  { x: -0.004, z: -0.002, width: 0.46, depth: 0.50, low: 0.629, high: 1, color: '#6c8766' },
]

const broadleafLayers: readonly CrownLayer[] = [
  { x: -0.231, z: 0.195, width: 0.54, depth: 0.61, low: 0.485, high: 0.856, color: '#527047' },
  { x: 0.239, z: 0.173, width: 0.52, depth: 0.55, low: 0.514, high: 0.866, color: '#648151' },
  { x: -0.174, z: -0.204, width: 0.50, depth: 0.59, low: 0.522, high: 0.855, color: '#587756' },
  { x: 0.135, z: -0.179, width: 0.53, depth: 0.63, low: 0.576, high: 0.918, color: '#7c905f' },
  { x: 0.043, z: 0.121, width: 0.57, depth: 0.71, low: 0.569, high: 1, color: '#758d59' },
]

const sharpNeedles: CrownProfile = { sides: 6, rim: 0.12, ruffle: 0.12, pitch: 0.78 }
const roundedLeaves: CrownProfile = { sides: 4, rim: 0.52, ruffle: 0.07, pitch: 1.24, rounded: true }

function vertex(tree: TreeGeometry, x: number, y: number, z: number, color: Three.Color): number {
  const index = tree.positions.length / 3
  tree.positions.push(x, y, z)
  tree.colors.push(color.r, color.g, color.b)
  return index
}

function addTrunk(tree: TreeGeometry, three: typeof Three, isPine: boolean, pose: TreePose): void {
  const bark = new three.Color('#674636')
  const splitBark = new three.Color('#896145')
  const height = isPine ? 0.50 : 0.69
  const footRadius = isPine ? 0.095 : 0.113
  const crownRadius = isPine ? 0.042 : 0.056
  const start = tree.positions.length / 3
  for (let i = 0; i < 4; i++) {
    const angle = pose.phase + i * Math.PI / 2
    const x = Math.cos(angle), z = Math.sin(angle)
    vertex(tree, x * footRadius, 0, z * footRadius, i === 1 ? splitBark : bark)
    vertex(tree, x * crownRadius + pose.leanX * height, height, z * crownRadius + pose.leanZ * height, bark)
  }
  for (let i = 0; i < 4; i++) {
    const a = start + i * 2, b = start + ((i + 1) % 4) * 2
    tree.triangles.push(a, a + 1, b, b, a + 1, b + 1)
  }
  tree.triangles.push(start, start + 2, start + 4, start, start + 4, start + 6)
}

function addCrown(
  tree: TreeGeometry, three: typeof Three, layer: CrownLayer, profile: CrownProfile, pose: TreePose, index: number, tone: Three.Color,
): void {
  const color = new three.Color(layer.color).multiply(tone)
  const underside = color.clone().multiplyScalar(0.78)
  const sunlight = color.clone().multiplyScalar(1.16)
  const shiftY = pose.lift * Math.cos(index * 1.4 + pose.phase)
  const bottom = layer.low + shiftY, top = layer.high + shiftY
  const rimY = bottom + (top - bottom) * profile.rim
  const phase = pose.phase + index * profile.pitch
  const spread = 1 + pose.spread * Math.sin(index * 2.2 + phase)
  const x = layer.x + pose.leanX * rimY, z = layer.z + pose.leanZ * rimY
  const start = tree.positions.length / 3
  for (let i = 0; i < profile.sides; i++) {
    const angle = phase + i * Math.PI * 2 / profile.sides
    const wave = Math.sin(angle * 3 + phase)
    const radius = spread * (1 + profile.ruffle * wave)
    vertex(tree, x + Math.cos(angle) * layer.width / 2 * radius, rimY + wave * 0.018,
      z + Math.sin(angle) * layer.depth / 2 * radius, color)
  }
  const base = vertex(tree, layer.x + pose.leanX * bottom, bottom, layer.z + pose.leanZ * bottom, underside)
  // A short ridge softens each of the five overlapping broadleaf lobes
  // without spending more than ten triangles on a sub-24-pixel crown.
  if (profile.rounded) {
    const dx = Math.cos(phase) * layer.width * spread * .245, dz = Math.sin(phase) * layer.depth * spread * .245
    const cx = layer.x + pose.leanX * top, cz = layer.z + pose.leanZ * top
    const left = vertex(tree, cx + dx, top, cz + dz, sunlight)
    const right = vertex(tree, cx - dx, top - (top - bottom) * .075, cz - dz, sunlight)
    for (let i = 0; i < 4; i++) {
      const a = start + i, b = start + (i + 1) % 4
      const side = i === 0 || i === 3 ? left : right
      tree.triangles.push(a, side, b, a, b, base)
    }
    tree.triangles.push(start + 1, left, right, start + 3, right, left)
    return
  }
  const peak = vertex(tree, layer.x + pose.leanX * top, top, layer.z + pose.leanZ * top, sunlight)
  for (let i = 0; i < profile.sides; i++) {
    const next = (i + 1) % profile.sides
    const a = start + i, b = start + next
    tree.triangles.push(a, peak, b, a, b, base)
  }
}

function makeTree(three: typeof Three, key: string): Three.Mesh | null {
  const parts = /^(pine-tree|broadleaf-tree):([0-2])$/.exec(key)
  if (!parts) return null
  const isPine = parts[1] === 'pine-tree', pose = poses[Number(parts[2])]
  const tree: TreeGeometry = { positions: [], colors: [], triangles: [] }
  addTrunk(tree, three, isPine, pose)
  const layers = isPine ? pineLayers : broadleafLayers
  const profile = isPine ? sharpNeedles : roundedLeaves
  const tone = new three.Color().fromArray(canopyTones[Number(parts[2])])
  layers.forEach((layer, i) => addCrown(tree, three, layer, profile, pose, i, tone))
  const geometry = new three.BufferGeometry()
  geometry.setAttribute('position', new three.Float32BufferAttribute(tree.positions, 3))
  geometry.setAttribute('color', new three.Float32BufferAttribute(tree.colors, 3))
  geometry.setIndex(tree.triangles)
  geometry.computeBoundingBox()
  const box = geometry.boundingBox!
  const size = box.getSize(new three.Vector3()), center = box.getCenter(new three.Vector3())
  geometry.translate(-center.x, -box.min.y, -center.z)
  geometry.scale(1 / size.x, 1 / size.y, 1 / size.z)
  geometry.computeVertexNormals()
  geometry.computeBoundingBox()
  const material = new three.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, flatShading: true })
  const mesh = new three.Mesh(geometry, material)
  mesh.name = `fantasy-medieval/overview/${key}`
  return mesh
}

function treeKey(prop: PropV2): string | undefined {
  const { category, modelSeed } = prop
  if (modelSeed === undefined || (category !== 'pine-tree' && category !== 'broadleaf-tree')
    || prop.token || prop.glow || prop.tint || prop.modelAssetId || prop.textureAssetId || prop.sideTextureAssetId
    || (prop.volumeKind !== undefined && prop.volumeKind !== 'tree')) return
  return `${category}:${seededVariant(modelSeed)}`
}

export const fantasyTreeOverviewModels: NonNullable<ThemePack3D<typeof Three, Three.Object3D, Three.Texture>['overviewModels']> = {
  key: treeKey,
  build: makeTree,
}
