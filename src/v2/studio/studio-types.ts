import type { Audience, AudienceSceneV2, BoundsMm, MapTokenPlacementV2, PropCategory, PropGlowV2, PropModuleKindV2, PropV2, TacticalGridV2, WorldDocumentV2, WorldViewV2 } from '@sceneweave/core'
import type { MapArchiveScope, MapLinkV2, MapLocationV2, MapSummaryV2, StoredMiniature } from '@sceneweave/storage'
import type { StudioExtensionHost } from './extension-host.js'
import type { UnderlayImage } from './underlay-import.js'

export type StudioViewMode = '2d' | 'split' | '3d'
export type StudioPanelTab = 'inspect' | 'layers' | 'scene' | 'extensions'
export type { StarterShowcaseKey } from './studio-showcases.js'
export type BlankStarterKey = 'outdoor' | 'indoor'
export type StudioNewMapEntry = { kind: 'practice' } | { kind: 'image'; reference: { image: UnderlayImage; fileName: string } }

export const innPlan = new URL('../../../docs/reference/riverside-inn.svg', import.meta.url).href

export interface BlankMapSize {
  widthMm?: number
  heightMm?: number
  grid?: TacticalGridV2
}

export interface StudioAtlasProps {
  maps: readonly MapSummaryV2[]
  links: readonly MapLinkV2[]
  arrival: MapLocationV2 | null
  busy: boolean
  error: string | null
  onOpenMap: (mapId: string) => void
  onPreviewMap?: (mapId: string) => Promise<WorldDocumentV2 | undefined>
  onSaveAssemblyMap?: (doc: WorldDocumentV2) => Promise<void>
  loadLinks?: () => Promise<readonly MapLinkV2[]>
  onOpenWorkshop?: (origin: MapLocationV2, item?: StoredMiniature) => Promise<void>
  returnToken?: { id: string; placement: MapTokenPlacementV2 }
  onExportScope?: (scope: MapArchiveScope) => void
  onFollowLink: (linkId: string) => void
  onSaveLink: (link: MapLinkV2) => void
  onDeleteLink: (id: string) => void
}

export interface PropCatalogItem {
  category: PropCategory
  moduleKind?: PropModuleKindV2
  label: string
  group: 'interior' | 'nature' | 'camp' | 'ruins' | 'lights'
  keywords: string[]
  defaultSizeMm: { width: number; depth: number; height: number }
  layer: PropV2['layer']
  defaultGlow?: PropGlowV2
}

export interface StudioExportModalProps {
  open: boolean
  doc: WorldDocumentV2
  extensionHost: StudioExtensionHost
  activeFloorId: string
  defaultAudience: Audience
  capture3DReady: boolean
  defaultImageEngine?: 'vector' | 'ortho'
  initialCutaway?: boolean
  initialWorld?: boolean
  initialBounds?: BoundsMm
  viewportBounds?: BoundsMm
  onClose: () => void
  onCapture3DPng: () => Promise<string | null>
  onExportGlb: (view: WorldViewV2, scene?: AudienceSceneV2, wholeWorld?: boolean, compact?: boolean) => Promise<Uint8Array | null>
  onExportFloor?: () => void
}

export interface StudioBlueprintModalProps {
  open: boolean
  doc: WorldDocumentV2
  onClose: () => void
  onApplyBlueprint: (nextDoc: WorldDocumentV2) => boolean | void
}
