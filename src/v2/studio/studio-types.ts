import type { Audience, PropCategory, PropGlowV2, PropV2, WorldDocumentV2, WorldViewV2 } from '@sceneweave/core'
import type { ProjectSummaryV2 } from '@sceneweave/storage'

export type StudioViewMode = '2d' | 'split' | '3d'
export type StudioPanelTab = 'build' | 'terrain' | 'props' | 'atmosphere' | 'layers' | 'privacy' | 'extensions'
export type StarterShowcaseKey = 'fantasy' | 'wilderness' | 'ruins' | 'cyberpunk-hub'
export type BlankStarterKey = 'outdoor' | 'indoor' | 'cyberpunk'

export interface PropCatalogItem {
  category: PropCategory
  label: string
  group: 'interior' | 'nature' | 'camp' | 'ruins' | 'lights'
  keywords: string[]
  defaultSizeMm: { width: number; depth: number; height: number }
  layer: PropV2['layer']
  defaultGlow?: PropGlowV2
}

export interface StudioHomeProps {
  recentProjects: ProjectSummaryV2[]
  busyLabel: string | null
  errorMessage: string | null
  onCreateBlank: (theme: BlankStarterKey) => void
  onOpenShowcase: (key: StarterShowcaseKey) => void
  onOpenStoredProject: (id: string) => void
  onDuplicateStoredProject: (id: string) => void
  onDeleteStoredProject: (id: string) => void
  onImportArchiveFile: (file: File) => void
  onOpenGenerator: () => void
  onOpenMiniatures: () => void
  onOpenBlueprintImport: () => void
}

export interface StudioExportModalProps {
  open: boolean
  doc: WorldDocumentV2
  activeFloorId: string
  defaultAudience: Audience
  onClose: () => void
  onCapture3DPng: () => Promise<string | null>
  onExportGlb: (view: WorldViewV2) => Promise<Uint8Array | null>
}

export interface StudioBlueprintModalProps {
  open: boolean
  doc: WorldDocumentV2
  onClose: () => void
  onApplyBlueprint: (nextDoc: WorldDocumentV2) => void
}
