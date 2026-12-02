import type { SceneDocument } from '../../../shared/model/scene.js'
import { CANYON_MATERIAL_IDS, CANYON_PLANT_DEFINITION_IDS, canyonArtAssetId, canyonDetailArt, canyonPlantSources, compactCanyonId } from '../../../shared/visual/canyon-detail-art.js'
import { wholePlantDefinitionId } from '../../../shared/visual/whole-plant-art.js'
import { cloneJson } from '../../../shared/validation/json.js'
import type { VisualArtBatch } from './visual-art-project.js'
import { createWholePlantCatalogDocument } from './whole-plant-catalog.js'
import repositoryLicense from '../../../../LICENSE?raw'

const identity = { licenseRef: 'MIT-Sceneweave-Canyon-Art-v1', origin: { kind: 'original' as const, canEmbed: true,
  attribution: 'Sceneweave 原创河谷地材与植物，固定 SVG 及 PNG。' } }

export function appendCanyonDetailArt(scene: SceneDocument, compact = false): VisualArtBatch {
  const [materials, plants] = canyonDetailArt()
  const stockDefinitions = createWholePlantCatalogDocument().propDefinitions
  const artwork: VisualArtBatch['artwork'][number][] = [...materials]
  const definitionId = (id: string) => compact ? compactCanyonId(id) : id
  const assetId = (key: string) => definitionId(canyonArtAssetId(key))
  const rasterLongEdgePx = compact ? 512 : 1024
  for (const row of materials) {
    const id = definitionId(CANYON_MATERIAL_IDS[row.key])
    scene.materials[id] = { ...identity, id, catalogId: `material.sceneweave.${id}`, version: 1, name: row.name, tags: [...row.tags!],
      textureAssetId: assetId(row.key), defaultTileSizeMm: { width: row.widthMm, height: row.heightMm }, applicableSurfaces: ['terrain', 'path'] }
  }
  for (const row of plants) {
    const sourceId = wholePlantDefinitionId(canyonPlantSources[row.key]), source = stockDefinitions[sourceId]
    if (!source || source.defaultAppearance.kind !== 'image') throw new Error(`缺少河谷植物的标定：${sourceId}`)
    const id = definitionId(CANYON_PLANT_DEFINITION_IDS[row.key])
    const { width, height } = source.defaultVisualBoundsMm
    scene.propDefinitions[id] = { ...cloneJson(source), ...identity, id, version: 1, catalogId: `prop.sceneweave.${id}`, name: row.name,
      defaultAppearance: { ...source.defaultAppearance, assetId: assetId(row.key) } }
    artwork.push({ ...row, kind: 'prop', widthMm: width, heightMm: height })
  }
  for (const row of artwork) {
    const id = assetId(row.key)
    scene.assets[id] = { ...identity, id, sha256: '0'.repeat(64), mimeType: 'image/png', pixelWidth: rasterLongEdgePx, pixelHeight: rasterLongEdgePx,
      logicalSizeMm: { width: row.widthMm, height: row.heightMm } }
  }
  return { artwork, licenseText: `Sceneweave Canyon Artwork, version 1\n\n${repositoryLicense}`, assetId, rasterLongEdgePx }
}
