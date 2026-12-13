import type { PropV2 } from '@sceneweave/core'

// Share the existing three tree poses with the full-detail and overview palettes.
export function seededVariant(seed: number) {
  let hash = Math.imul(seed ^ (seed >>> 16), 0x45d9f3b)
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b)
  return ((hash ^ (hash >>> 16)) >>> 0) % 3
}

export const canopyTones = [[1.04, 1.12, .92], [1.46, 1.38, .83], [.74, .97, 1.12]] as const
const canvasTones = [[1, 1, 1], [.47, .92, 1.48], [1.12, .62, .78]] as const
const pineFoliage = new Set(['Pine shadow', 'Blue spruce green', 'Sage pine needles', 'Young pine needles'])

export function builtinMaterialMultiplier(prop: PropV2, material: string) {
  if (prop.modelSeed === undefined || prop.token || prop.modelAssetId || prop.textureAssetId || prop.sideTextureAssetId || prop.tint) return
  const index = seededVariant(prop.modelSeed)
  if ((prop.category === 'pine-tree' && pineFoliage.has(material))
    || (prop.category === 'broadleaf-tree' && /^Broadleaf canopy [1-5]$/.test(material))) return canopyTones[index]
  if (prop.category === 'tent' && (material === 'Ochre tent canvas' || material === 'Heavy flax canvas')) return canvasTones[index]
}
