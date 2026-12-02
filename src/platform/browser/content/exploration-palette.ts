import type { BlankOptions } from './factories.js'
import { createVisualBlankDocument } from './visual-samples.js'
import { materializeVisualArt } from './visual-art-project.js'
import { explorationAssetId, explorationMaterialArt, explorationMaterialId, explorationPalette,
  explorationPropArt, explorationPropId, type ExplorationMaterial } from '../../../shared/visual/exploration-art.js'
import { defaultSceneArtStyle } from '../../../shared/visual/art-style.js'
import type { ExplorationRecipe } from '../../../shared/generation/exploration.js'
import repositoryLicense from '../../../../LICENSE?raw'

const artworkLicense = `Sceneweave Exploration Artwork v1\n\n${repositoryLicense}`

export function createExplorationBlankProject(recipe: ExplorationRecipe, options: BlankOptions, signal?: AbortSignal) {
  const { finish } = recipe
  const scene = createVisualBlankDocument(options), tone = explorationPalette[finish]
  scene.assets = {}; scene.materials = {}; scene.propDefinitions = {}; scene.prefabDefinitions = {}
  const props = explorationPropArt.filter(row => row.key === 'ore-cart' ? recipe.spaces.some(space => space.role === 'transfer')
    : row.key === 'ore' ? recipe.spaces.some(space => space.role === 'mine-face') : true)
  const art = [...explorationMaterialArt(finish), ...props]
  const ref = (id: string) => ({ id, version: 1 })
  const identity = { licenseRef: 'MIT-Sceneweave-Exploration-v1', origin: { kind: 'original' as const,
    attribution: 'Sceneweave 原创地下空间素材，固定 SVG 源与位图', canEmbed: true } }
  for (const item of art) {
    const assetId = explorationAssetId(item.key), size = { width: item.widthMm, height: item.heightMm }
    scene.assets[assetId] = { id: assetId, ...identity, sha256: '0'.repeat(64), mimeType: 'image/png', pixelWidth: 512, pixelHeight: 512, logicalSizeMm: size }
    if (item.kind === 'material') {
      const id = explorationMaterialId(finish, item.key.slice(finish.length + 1) as ExplorationMaterial)
      scene.materials[id] = { ...ref(id), catalogId: `material.sceneweave.${id}`, ...identity, name: item.name,
        tags: ['地下空间', finish], textureAssetId: assetId, defaultTileSizeMm: size, applicableSurfaces: ['terrain', 'room', 'path', 'wall'] }
    } else {
      const id = explorationPropId(item.key)
      scene.propDefinitions[id] = { ...ref(id), catalogId: `prop.sceneweave.${id}`, ...identity, name: item.name, tags: ['地下空间'],
        defaultAppearance: { kind: 'image', assetId, tint: null, opacity: 1 },
        defaultVisualBoundsMm: { x: -Math.round(size.width / 2), y: -Math.round(size.height / 2), ...size },
        defaultFootprintMm: item.footprintMm!, defaultFootprintOffsetMm: { x: 0, y: 0 },
        defaultBlocksMovement: item.blocksMovement!, defaultBlocksSight: false, defaultRenderLayer: item.renderLayer!, defaultShadowClass: 'none' }
    }
  }
  const id = `exploration-theme-v1-${finish}`, theme = scene.styleThemes['visual-theme']
  scene.styleThemes = { [id]: { ...theme, ...ref(id), ...identity, catalogId: `theme.sceneweave.${id}`,
    name: finish === 'ink' ? '羊皮纸与石墨' : '地下石室与暖灯',
    materialSuggestions: Object.keys(scene.materials).map(ref), propSuggestions: Object.keys(scene.propDefinitions).map(ref),
    outline: { widthMm: 62, color: tone.ink },
    openingStyle: { doorStrokeWidthMm: 45, windowStrokeWidthMm: 40, frameWidthMm: 100, doorFill: tone.metal, windowFill: tone.water },
    edgeStyles: { ...theme.edgeStyles, path: { color: tone.ink, strokeWidthMm: 55, bandWidthMm: 100 },
      cliff: { color: tone.edge, strokeWidthMm: 70, bandWidthMm: 210 } },
    terrainCliff: { ...theme.terrainCliff, blurMm: 24, maxOffsetMm: 250 },
    shadowPresets: Object.fromEntries(Object.entries(theme.shadowPresets).map(([key, shadow]) => [key, { ...shadow, opacity: 0 }])) as typeof theme.shadowPresets,
  } }
  scene.activeStyleThemeRef = ref(id)
  scene.outputBackground = { mode: 'solid', color: tone.paper }
  const style = defaultSceneArtStyle()
  scene.artStyle = recipe.style ? { ...style, active: recipe.style } : style
  return materializeVisualArt(scene, art, artworkLicense, explorationAssetId, signal)
}
