import { z } from 'zod'

export const packModelPath = /^(?!.*\.\.)(?:[a-z0-9][a-z0-9._-]*\/)*[a-z0-9][a-z0-9._-]*\.glb$/i
const packTexturePath = /^(?!.*\.\.)(?:[a-z0-9][a-z0-9._-]*\/)*[a-z0-9][a-z0-9._-]*\.(?:webp|png|jpe?g)$/i
export const packIdPattern = /^[a-z0-9][a-z0-9-]*$/
const millimeters = z.number().int().positive()
const packTextureEntrySchema = z.object({
  color: z.string().regex(packTexturePath),
  normal: z.string().regex(packTexturePath).optional(),
  roughness: z.string().regex(packTexturePath).optional(),
  bump: z.string().regex(packTexturePath).optional(),
  repeatMeters: z.tuple([z.number().positive(), z.number().positive()]).optional(),
})
const packTokenEntrySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  group: z.string().min(1).optional(),
  file: z.string().regex(packModelPath),
  // Early v1 manifests can still supply 3D scenery without pre-rendered token images.
  thumbnail: z.string().regex(packTexturePath).regex(/\.png$/i).optional(),
  license: z.string().min(1),
  sizeMm: z.object({ width: millimeters, depth: millimeters, height: millimeters }),
  baseFootprintMm: millimeters.optional(),
})
export const packAssetManifestSchema = z.object({
  format: z.literal('sceneweave-pack-assets'),
  schemaVersion: z.literal(1),
  packId: z.string().regex(packIdPattern),
  version: z.string().min(1),
  license: z.string().min(1),
  attribution: z.string().min(1),
  models: z.array(z.object({
    id: z.string().min(1),
    category: z.string().min(1),
    file: z.string().regex(packModelPath),
    variants: z.array(z.string().regex(packModelPath)).min(1).optional(),
    license: z.string().min(1),
    defaultSizeMm: z.object({ width: millimeters, depth: millimeters, height: millimeters }).optional(),
  })),
  architecture: z.record(z.string().min(1), z.array(z.string().regex(packModelPath)).min(1)).optional(),
  tokens: z.array(packTokenEntrySchema).refine(items => new Set(items.map(item => item.id)).size === items.length).optional(),
  textures: z.record(z.string().min(1), packTextureEntrySchema).optional(),
})

export type PackTokenEntry = z.infer<typeof packTokenEntrySchema>
export type PackAssetManifest = z.infer<typeof packAssetManifestSchema>
