import { fromBundle, type EditableProject } from '../../../application/workspace/project.js'
import { createCompositionContent } from '../../../shared/appearance/graph.js'
import { extractTemplateFixedContent } from '../../../shared/library/content.js'
import type { CatalogSelector } from '../../../shared/library/types.js'
import { toCurrentSceneDocument } from '../../../shared/model/current-scene.js'
import type { AssetRecord, LicenseBinding, ProjectData } from '../../../shared/model/project.js'
import type { PropVolume } from '../../../shared/model/prop-volume.js'
import type { BoundsMm, MaterialRef, RenderLayer, ShadowClass, SizeMm } from '../../../shared/model/scene.js'
import { PROJECT_FORMAT, PROJECT_SCHEMA_VERSION } from '../../../shared/project/format.js'
import { createMemoryResources } from '../../../shared/project/resources.js'
import { freezeJson } from '../../../shared/validation/json.js'
import { validation } from '../runtime.js'
import { createFixedCatalogIndex } from './fixed-catalog-index.js'
import { readFixedImage } from './fixed-image-cache.js'
import manifest from './tabletop-pack-manifest.json'

type PackItem = {
  id: string; key: string; name: string; tags: string[]; file: string; sha256: string; bytes: number
  width: number; height: number; worldSizeMm: SizeMm; footprintMm: SizeMm
  blocksMovement: boolean; blocksSight: boolean; renderLayer: RenderLayer; shadowClass: ShadowClass; volume: PropVolume
} & ({ kind: 'material'; applicableSurfaces: MaterialRef['applicableSurfaces'] } | { kind: 'prop'; visualBoundsMm: BoundsMm })

const sceneId = 'sceneweave-tabletop-catalog-v1'
const licenseRef = 'MIT-Sceneweave-Tabletop-v1'
const licensePath = `licenses/${manifest.license.sha256}.txt`
const origin = { kind: 'original', attribution: 'Sceneweave 手绘桌游包', canEmbed: true } as const
const paths: Record<string, string> = {}

function createTemplate(): ProjectData {
  const floorId = 'tabletop-catalog-floor', layerId = 'tabletop-catalog-layer', stamp = '2026-12-03T00:00:00.000Z'
  const boundsMm = { x: 0, y: 0, width: 12000, height: 12000 }
  const document = toCurrentSceneDocument({
    format: 'sceneweave-scene', schemaVersion: 1, sceneId, revision: 0, title: '手绘桌游包', createdAt: stamp, updatedAt: stamp,
    units: { world: 'mm', display: 'm', gridSizeMm: 1000, snapMm: 100, gridVisible: false }, exportBoundsMm: boundsMm,
    floors: { [floorId]: { id: floorId, name: '目录', boundsMm } },
    userLayers: { [layerId]: { id: layerId, floorId, name: '目录', order: 0, editLocked: false } }, entityLayers: {},
    vertices: {}, rooms: {}, walls: {}, openings: {}, props: {}, regions: {}, notes: {}, assets: {}, propDefinitions: {}, materials: {},
    terrainAreas: {}, terrainEdges: {}, terrainConnections: {}, paths: {}, prefabDefinitions: {}, prefabInstances: {}, scatterGroups: {},
    styleThemes: {}, activeStyleThemeRef: null,
    presetSnapshot: { presetId: sceneId, presetVersion: 1, distanceMode: 'metric', source: origin.attribution, gridSizeMm: 1000 },
    constraints: { entranceOpeningIds: [], wallEndClearanceMm: 100, pathChecks: [] },
  })
  const assets: Record<string, AssetRecord> = {}
  const licenseBindings: LicenseBinding[] = []
  for (const item of manifest.items as PackItem[]) {
    if (!/^[a-z0-9-]+$/.test(item.key) || item.file !== item.key + '.png') throw new Error('手绘桌游包的图片路径无效。')
    const assetId = 'tabletop-v1-art-' + item.key
    const { sha256, width: pixelWidth, height: pixelHeight, bytes: sizeBytes } = item
    const logicalSizeMm = item.kind === 'material' ? item.worldSizeMm
      : { width: item.visualBoundsMm.width, height: item.visualBoundsMm.height }
    assets[sha256] = { sha256, mimeType: 'image/png', pixelWidth, pixelHeight, sizeBytes }
    paths[sha256] = 'assets/sceneweave-tabletop/' + item.file
    document.assets[assetId] = { id: assetId, sha256, mimeType: 'image/png', pixelWidth, pixelHeight, logicalSizeMm, licenseRef, origin }
    const definition = { id: item.id, catalogId: `${item.kind}.sceneweave.tabletop.${item.key}`, version: manifest.version,
      name: item.name, tags: item.tags, licenseRef, origin }
    if (item.kind === 'material') {
      document.materials[item.id] = { ...definition, textureAssetId: assetId, defaultTileSizeMm: item.worldSizeMm,
        applicableSurfaces: item.applicableSurfaces }
    } else {
      document.propDefinitions[item.id] = { ...definition, defaultAppearance: { kind: 'image', assetId, tint: null, opacity: 1 },
        defaultVisualBoundsMm: item.visualBoundsMm, defaultFootprintMm: item.footprintMm, defaultFootprintOffsetMm: { x: 0, y: 0 },
        defaultBlocksMovement: item.blocksMovement, defaultBlocksSight: item.blocksSight, defaultRenderLayer: item.renderLayer,
        defaultShadowClass: item.shadowClass, defaultVolume: item.volume }
    }
    licenseBindings.push(
      { subjectKind: 'asset', subjectId: assetId, licenseRef, licensePath, embedding: 'allowed' },
      { subjectKind: item.kind === 'prop' ? 'propDefinition' : 'material', subjectId: item.id, licenseRef, licensePath, embedding: 'allowed' },
    )
  }
  let sequence = 0
  const content = createCompositionContent(document, { ids: { nextId: () => `${sceneId}-${++sequence}` }, clock: { now: () => stamp } })
  const { sha256, text } = manifest.license
  return { format: PROJECT_FORMAT, schemaVersion: PROJECT_SCHEMA_VERSION, ...content,
    assets, licenses: { [sha256]: { sha256, text } }, licenseBindings, authoringSources: {} }
}

export const template = freezeJson(createTemplate())
export const { items } = createFixedCatalogIndex(template, paths)
export const worldSizes: ReadonlyMap<string, SizeMm> = new Map(manifest.items.map(item => [item.id, item.worldSizeMm]))
const itemReads = new WeakMap<AssetRecord, EditableProject>()

export async function loadItem(selector: CatalogSelector, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const project = extractTemplateFixedContent(template, [selector])
  const [asset] = Object.values(project.assets)
  const cached = itemReads.get(asset)
  if (cached) return cached
  // The shared image reader verifies the manifest path's actual bytes. The
  // fixed-index resource loader's allowlist covers the handdrawn directories.
  const bytes = await readFixedImage(asset.sha256, paths[asset.sha256], asset.sizeBytes, signal ?? new AbortController().signal, false)
  const source = await fromBundle({ project, resources: createMemoryResources(new Map([[asset.sha256, bytes]])) }, { ...validation, signal })
  itemReads.set(asset, source)
  return source
}
