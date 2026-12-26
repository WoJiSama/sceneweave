import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BUILTIN_HERO_MODEL_META,
  BUILTIN_OPENING_PRESETS,
  FANTASY_PACK_ARCH_META,
  FANTASY_PACK_MODEL_META,
  FANTASY_PACK_SURFACE_META,
  getFantasyArchMeta,
  getFantasyModelMeta,
  PRESET_ASSET_TAGS,
  ROLE_LABELS,
  type UsageRoleKey,
} from './pack-asset-metadata.js'

const hasChinese = (text: string) => /[\u4e00-\u9fff]/.test(text)
const validRoles = new Set<UsageRoleKey>(['prop', 'token', 'door', 'window', 'architecture', 'surface'])

function assertMetaFields(
  label: string,
  meta: { name?: string; label?: string; roles: readonly UsageRoleKey[]; tags: readonly string[] } | undefined,
  context: string,
) {
  expect(meta, `${context} metadata should exist`).toBeDefined()
  const display = meta!.name ?? meta!.label ?? ''
  expect(display.trim().length, `${context} name should be non-empty`).toBeGreaterThan(0)
  expect(hasChinese(display), `${context} name "${display}" should contain Chinese`).toBe(true)
  expect(meta!.roles.length, `${context} roles should be non-empty`).toBeGreaterThan(0)
  for (const role of meta!.roles) {
    expect(validRoles.has(role), `${context} has invalid role ${role}`).toBe(true)
  }
  expect(meta!.tags.length, `${context} tags should be non-empty`).toBeGreaterThan(0)
  for (const tag of meta!.tags) {
    expect(tag.trim().length, `${context} (${label}) has empty tag`).toBeGreaterThan(0)
  }
}

describe('pack-asset-metadata base dictionaries', () => {
  it('defines preset Chinese tags and all 6 usage role labels', () => {
    expect(PRESET_ASSET_TAGS.length).toBeGreaterThanOrEqual(18)
    for (const tag of PRESET_ASSET_TAGS) {
      expect(hasChinese(tag), tag).toBe(true)
    }
    expect(Object.keys(ROLE_LABELS).sort()).toEqual([...validRoles].sort())
    for (const key of validRoles) {
      expect(hasChinese(ROLE_LABELS[key].label)).toBe(true)
      expect(ROLE_LABELS[key].description.length).toBeGreaterThan(0)
    }
  })

  it('defines all built-in procedural door and window presets with Chinese metadata and dimensions', () => {
    const doorIds = BUILTIN_OPENING_PRESETS.filter(p => p.kind === 'door').map(p => p.id)
    const windowIds = BUILTIN_OPENING_PRESETS.filter(p => p.kind === 'window').map(p => p.id)
    expect(doorIds).toEqual(['single', 'double', 'archway', 'cavern-mouth', 'gate', 'iron-bars', 'sliding', 'glass'])
    expect(windowIds).toEqual(['mullion', 'arched', 'shuttered', 'barred', 'modern'])

    for (const preset of BUILTIN_OPENING_PRESETS) {
      assertMetaFields(preset.id, preset, `opening preset ${preset.id}`)
      expect(preset.defaultWidthMm).toBeGreaterThan(0)
      expect(preset.defaultHeightMm).toBeGreaterThan(0)
      expect(preset.defaultSillMm).toBeGreaterThanOrEqual(0)
    }
  })
})

describe('pack-asset-metadata manifest coverage', () => {
  it('covers 100% of fantasy-medieval models, variants, architecture slots/files, and surfaces', () => {
    const manifestPath = resolve(process.cwd(), 'public/assets/packs/fantasy-medieval/manifest.json')
    if (!existsSync(manifestPath)) return
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      models: { id: string; category: string; file: string; variants?: string[] }[]
      architecture: Record<string, string[]>
      textures: Record<string, { color: string; repeatMeters?: [number, number] }>
    }

    expect(manifest.models).toHaveLength(33)
    let variantCount = 0
    for (const model of manifest.models) {
      const catMeta = FANTASY_PACK_MODEL_META[model.category]
      assertMetaFields(model.category, catMeta, `model category ${model.category}`)
      expect(catMeta?.roles).toContain('prop')
      const variants = model.variants ?? [model.file]
      for (const file of variants) {
        variantCount++
        const fileMeta = getFantasyModelMeta(model.category, file)
        assertMetaFields(file, fileMeta, `model variant ${model.category}:${file}`)
        expect(fileMeta?.roles).toContain('prop')
      }
    }
    expect(variantCount).toBe(75)

    const archSlots = Object.keys(manifest.architecture)
    expect(archSlots).toHaveLength(12)
    let archFileCount = 0
    for (const slot of archSlots) {
      const slotMeta = FANTASY_PACK_ARCH_META[slot]
      assertMetaFields(slot, slotMeta, `arch slot ${slot}`)
      for (const file of manifest.architecture[slot]) {
        archFileCount++
        const fileMeta = getFantasyArchMeta(slot, file)
        assertMetaFields(file, fileMeta, `arch file ${slot}:${file}`)
        if (slot === 'door-frame' || slot === 'door-leaf') {
          expect(fileMeta?.roles).toEqual(['door', 'architecture'])
        } else if (slot.startsWith('window-') || slot.startsWith('shutters-')) {
          expect(fileMeta?.roles).toEqual(['window', 'architecture'])
        } else {
          expect(fileMeta?.roles).toEqual(['architecture', 'prop'])
          expect(slotMeta?.defaultSizeMm).toBeDefined()
        }
      }
    }
    expect(archFileCount).toBe(23)

    const surfaceKeys = Object.keys(manifest.textures)
    expect(surfaceKeys).toHaveLength(11)
    for (const key of surfaceKeys) {
      const surfMeta = FANTASY_PACK_SURFACE_META[key]
      assertMetaFields(key, surfMeta, `surface ${key}`)
      expect(surfMeta?.roles).toEqual(['surface'])
      expect(surfMeta?.targets.length).toBeGreaterThan(0)
      expect(surfMeta?.repeatMeters[0]).toBeGreaterThan(0)
      expect(surfMeta?.repeatMeters[1]).toBeGreaterThan(0)
    }
  })

  it('covers 100% of built-in MIT hero models in public/assets/models/manifest.json', () => {
    const manifestPath = resolve(process.cwd(), 'public/assets/models/manifest.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      models: { id: string; category: string; file: string }[]
    }

    expect(manifest.models).toHaveLength(16)
    for (const model of manifest.models) {
      const meta = BUILTIN_HERO_MODEL_META[model.id]
      assertMetaFields(model.id, meta, `hero model ${model.id}`)
      expect(meta?.category).toBe(model.category)
      expect(meta?.file).toBe(model.file)
      expect(meta?.roles).toEqual(['prop'])
    }
  })
})
