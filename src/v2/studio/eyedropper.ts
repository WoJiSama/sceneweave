import {
  DECAL_KIND_LABELS,
  getPackPropLabel,
  type DecalKind,
  type DistrictV2,
  type FluidLiquidV2,
  type FluidSettingsV2,
  type MaterialCategory,
  type NoteV2,
  type OpeningStyleKind,
  type PathV2,
  type PropCategory,
  type PropV2,
  type Visibility,
  type WallStyleKind,
  type WorldViewV2,
} from '@sceneweave/core'
import type { HitResult2D } from '@sceneweave/render-canvas2d'
import { PROP_MODULE_LABELS } from './prop-catalog.js'

const MATERIAL_LABELS: Readonly<Record<MaterialCategory, string>> = {
  'wood-floor': '木地板',
  'stone-floor': '石地板',
  'basalt-floor': '玄武岩',
  'dirt-floor': '夯土地面',
  'ground-grass': '草地',
  'ground-moss': '苔地',
  'ground-loam': '腐土',
  'ground-gravel': '砾石',
  'ground-rock': '岩面',
  'water-stream': '水域',
  'path-gravel': '碎石路',
  'path-cobble': '石板路',
  'bridge-timber': '桥面木板',
}

const WALL_STYLE_LABELS: Readonly<Record<WallStyleKind, string>> = {
  'tavern-masonry': '酒馆砌石',
  'timber-cabin': '木屋原木',
  'ruins-stone': '遗迹石墙',
  'plaster-timber': '灰泥木架',
  'dungeon-stone': '地城深石',
  'cavern-rock': '天然岩壁',
}

const OPENING_STYLE_LABELS: Readonly<Record<OpeningStyleKind, string>> = {
  single: '标准单开门',
  double: '双开大门',
  archway: '开放拱门',
  'cavern-mouth': '山洞敞口',
  gate: '城门/铁门',
  'iron-bars': '铁栅栏门',
  sliding: '推拉门',
  glass: '玻璃门',
  mullion: '格棂窗',
  arched: '拱顶窗',
  shuttered: '百叶窗',
  barred: '铁栏窗',
  modern: '现代玻璃窗',
}

const PATH_KIND_LABELS: Readonly<Record<PathV2['kind'], string>> = {
  road: '道路',
  bridge: '桥梁',
  stairs: '楼梯',
  ramp: '坡道',
}

const DISTRICT_KIND_LABELS: Readonly<Record<DistrictV2['kind'], string>> = {
  meadow: '草地',
  forest: '森林',
  village: '住宅区',
  water: '水域',
  farmland: '农田',
  plateau: '悬崖高台',
}

const FLUID_LIQUID_LABELS: Readonly<Record<FluidLiquidV2, string>> = {
  water: '清水',
  coolant: '冷却液',
  lava: '熔岩',
}

const NOTE_KIND_LABELS: Readonly<Record<NoteV2['kind'], string>> = {
  note: '注记',
  clue: '线索',
  label: '标签',
}

export type EyedropperSample =
  | {
      kind: 'prop'
      label: string
      category: PropCategory
      packId?: string
      propName: string
      rotationDeg: number
      scale?: number
      sizeMm: PropV2['sizeMm']
      layer: PropV2['layer']
      mirrored?: boolean
      moduleKind?: PropV2['moduleKind']
      packAssetId?: PropV2['packAssetId']
      modelAssetId?: PropV2['modelAssetId']
      textureAssetId?: PropV2['textureAssetId']
      sideTextureAssetId?: PropV2['sideTextureAssetId']
      glow?: PropV2['glow']
    }
  | {
      kind: 'room'
      label: string
      floorMaterial: MaterialCategory
      wallStyle?: WallStyleKind
      visibility: Visibility
    }
  | {
      kind: 'wall'
      label: string
      style: WallStyleKind
      thicknessMm: number
      heightMm: number
    }
  | {
      kind: 'opening'
      label: string
      openingKind: 'door' | 'window'
      style?: OpeningStyleKind
      widthMm: number
      heightMm: number
      sillMm: number
      secret?: boolean
    }
  | {
      kind: 'path'
      label: string
      pathKind: PathV2['kind']
      material: MaterialCategory
      widthMm: number
    }
  | {
      kind: 'district'
      label: string
      districtKind: DistrictV2['kind']
      density: number
      seed: number
      waterForm?: DistrictV2['waterForm']
      plateauHeightMm?: number
    }
  | {
      kind: 'terrain'
      label: string
      terrainKind: 'ground' | 'water'
      material: MaterialCategory
      fluidLiquid?: FluidSettingsV2['liquid']
      fluidMode?: FluidSettingsV2['mode']
    }
  | {
      kind: 'light'
      label: string
      color: string
      radiusMm: number
      intensity: number
      elevationMm: number
      flicker: number
      visibility: Visibility
    }
  | {
      kind: 'note'
      label: string
    }
  | {
      kind: 'decal'
      label: string
      decalKind: DecalKind
      widthMm: number
      depthMm: number
      rotationDeg: number
      opacity: number
      tint?: string
      visibility: Visibility
    }

function findDistrictForArea(
  view: WorldViewV2,
  areaId: string,
  districts?: readonly DistrictV2[],
): DistrictV2 | undefined {
  if (view.audience !== 'gm' || !districts?.length) return undefined
  return districts.find(d => d.areaId === areaId && d.floorId === view.floor.id)
}

function propTitle(view: WorldViewV2, prop: PropV2): string {
  const custom = prop.name.trim()
  if (custom) return custom
  if (prop.moduleKind) return PROP_MODULE_LABELS[prop.moduleKind]
  return getPackPropLabel(prop.packId ?? view.packId, prop.category)
}

function materialLabel(material: MaterialCategory): string {
  return MATERIAL_LABELS[material] ?? '地表'
}

export function describeHit2D(
  view: WorldViewV2,
  hit: HitResult2D,
  districts?: readonly DistrictV2[],
): { title: string; kindLabel: string } {
  switch (hit.kind) {
    case 'prop': {
      const prop = view.props.find(item => item.id === hit.id)
      if (!prop) return { title: '物件', kindLabel: '物件' }
      const kindLabel = prop.token ? '棋子' : prop.moduleKind ? '模块' : '物件'
      return { title: propTitle(view, prop), kindLabel }
    }
    case 'room': {
      const room = view.rooms.find(item => item.id === hit.id)
      if (!room) return { title: '房间', kindLabel: '房间' }
      const title = room.name.trim() || `${materialLabel(room.floorMaterial)}房间`
      const kindLabel = room.visibility === 'gm' && view.audience === 'gm' ? '秘密房间' : '房间'
      return { title, kindLabel }
    }
    case 'wall': {
      const wall = view.walls.find(item => item.id === hit.id)
      if (!wall) return { title: '墙体', kindLabel: '墙体' }
      return { title: WALL_STYLE_LABELS[wall.style] ?? '墙体', kindLabel: '墙体' }
    }
    case 'opening': {
      const wall = view.walls.find(item => item.id === hit.wallId)
      const opening = wall?.openings.find(item => item.id === hit.id)
      if (!opening) return { title: '门窗', kindLabel: '门窗' }
      const baseKind = opening.kind === 'door' ? '门' : '窗'
      const styleLabel = opening.style ? OPENING_STYLE_LABELS[opening.style] : baseKind
      const title = opening.name?.trim() || styleLabel
      const kindLabel =
        opening.secret && view.audience === 'gm'
          ? opening.revealed
            ? `已揭示暗${baseKind}`
            : `暗${baseKind}`
          : baseKind
      return { title, kindLabel }
    }
    case 'path': {
      const path = view.paths.find(item => item.id === hit.id)
      if (!path) return { title: '路径', kindLabel: '路径' }
      const kindLabel = PATH_KIND_LABELS[path.kind] ?? '路径'
      const customLabel = path.mapLabel?.name.trim()
      const title = customLabel || `${materialLabel(path.material)}${kindLabel}`
      return { title, kindLabel }
    }
    case 'terrainArea': {
      const area = view.terrainAreas.find(item => item.id === hit.id)
      if (!area) return { title: '地表', kindLabel: '地表' }
      if (area.kind === 'ground') {
        const district = findDistrictForArea(view, area.id, districts)
        if (district) {
          return {
            title: `${DISTRICT_KIND_LABELS[district.kind] ?? '生态'}分区`,
            kindLabel: '生态分区',
          }
        }
        const customLabel = area.mapLabel?.name.trim()
        return {
          title: customLabel || `${materialLabel(area.material)}地表`,
          kindLabel: '地表',
        }
      }
      const liquid = area.fluid?.liquid
      const customLabel = area.mapLabel?.name.trim()
      const fallback = liquid && liquid !== 'water' ? FLUID_LIQUID_LABELS[liquid] : '水域'
      return { title: customLabel || fallback, kindLabel: '水域' }
    }
    case 'light': {
      const light = view.lights.find(item => item.id === hit.id)
      if (!light) return { title: '光源', kindLabel: '光源' }
      const radiusM = (light.radiusMm / 1000).toFixed(1)
      const kindLabel = light.visibility === 'gm' && view.audience === 'gm' ? '私密光源' : '光源'
      return { title: `光源 · ${radiusM} m`, kindLabel }
    }
    case 'note': {
      const note = view.notes.find(item => item.id === hit.id)
      if (!note) return { title: '注记', kindLabel: '注记' }
      const kindLabel = NOTE_KIND_LABELS[note.kind] ?? '注记'
      const title = note.title?.trim() || note.text.trim().slice(0, 24) || kindLabel
      return { title, kindLabel }
    }
    case 'decal': {
      const decal = view.decals?.find(item => item.id === hit.id)
      if (!decal) return { title: '故事贴花', kindLabel: '贴花' }
      const base = DECAL_KIND_LABELS[decal.kind] ?? '故事贴花'
      const title = decal.label?.trim() || base
      const kindLabel = decal.visibility === 'gm' && view.audience === 'gm' ? '私密贴花' : '贴花'
      return { title, kindLabel }
    }
    case 'privacyMask':
      return { title: '玩家遮罩', kindLabel: '遮罩' }
  }
}

export function sampleEyedropperTarget(
  view: WorldViewV2,
  hit: HitResult2D | null,
  districts?: readonly DistrictV2[],
): EyedropperSample | null {
  if (!hit || view.audience !== 'gm' || hit.kind === 'privacyMask') return null

  switch (hit.kind) {
    case 'prop': {
      const prop = view.props.find(item => item.id === hit.id)
      if (!prop) return null
      const name = propTitle(view, prop)
      return {
        kind: 'prop',
        label: name,
        category: prop.category,
        ...(prop.packId !== undefined && { packId: prop.packId }),
        propName: name,
        rotationDeg: prop.rotationDeg,
        ...(prop.scale !== undefined && { scale: prop.scale }),
        sizeMm: { ...prop.sizeMm },
        layer: prop.layer,
        ...(prop.mirrored !== undefined && { mirrored: prop.mirrored }),
        ...(prop.moduleKind !== undefined && { moduleKind: prop.moduleKind }),
        ...(prop.packAssetId !== undefined && { packAssetId: prop.packAssetId }),
        ...(prop.modelAssetId !== undefined && { modelAssetId: prop.modelAssetId }),
        ...(prop.textureAssetId !== undefined && { textureAssetId: prop.textureAssetId }),
        ...(prop.sideTextureAssetId !== undefined && { sideTextureAssetId: prop.sideTextureAssetId }),
        ...(prop.glow !== undefined && { glow: prop.glow ? { ...prop.glow } : prop.glow }),
      }
    }
    case 'room': {
      const room = view.rooms.find(item => item.id === hit.id)
      if (!room) return null
      const wallStyle =
        view.buildings.find(building => building.id === room.buildingId)?.wallStyle ??
        view.walls.find(wall => wall.roomIds.includes(room.id))?.style
      const { title } = describeHit2D(view, hit, districts)
      return {
        kind: 'room',
        label: title,
        floorMaterial: room.floorMaterial,
        ...(wallStyle !== undefined && { wallStyle }),
        visibility: room.visibility,
      }
    }
    case 'wall': {
      const wall = view.walls.find(item => item.id === hit.id)
      if (!wall) return null
      return {
        kind: 'wall',
        label: WALL_STYLE_LABELS[wall.style] ?? '墙体',
        style: wall.style,
        thicknessMm: wall.thicknessMm,
        heightMm: wall.heightMm,
      }
    }
    case 'opening': {
      const wall = view.walls.find(item => item.id === hit.wallId)
      const opening = wall?.openings.find(item => item.id === hit.id)
      if (!opening) return null
      const { title } = describeHit2D(view, hit, districts)
      return {
        kind: 'opening',
        label: title,
        openingKind: opening.kind,
        ...(opening.style !== undefined && { style: opening.style }),
        widthMm: opening.widthMm,
        heightMm: opening.heightMm,
        sillMm: opening.sillMm,
        ...(opening.secret !== undefined && { secret: opening.secret }),
      }
    }
    case 'path': {
      const path = view.paths.find(item => item.id === hit.id)
      if (!path) return null
      const { title } = describeHit2D(view, hit, districts)
      return {
        kind: 'path',
        label: title,
        pathKind: path.kind,
        material: path.material,
        widthMm: path.widthMm,
      }
    }
    case 'terrainArea': {
      const area = view.terrainAreas.find(item => item.id === hit.id)
      if (!area) return null
      if (area.kind === 'ground') {
        const district = findDistrictForArea(view, area.id, districts)
        if (district) {
          return {
            kind: 'district',
            label: `${DISTRICT_KIND_LABELS[district.kind] ?? '生态'}分区`,
            districtKind: district.kind,
            density: district.density,
            seed: district.seed,
            ...(district.waterForm !== undefined && { waterForm: district.waterForm }),
            ...(district.plateauHeightMm !== undefined && { plateauHeightMm: district.plateauHeightMm }),
          }
        }
      }
      const { title } = describeHit2D(view, hit, districts)
      return {
        kind: 'terrain',
        label: title,
        terrainKind: area.kind,
        material: area.material,
        ...(area.fluid?.liquid !== undefined && { fluidLiquid: area.fluid.liquid }),
        ...(area.fluid?.mode !== undefined && { fluidMode: area.fluid.mode }),
      }
    }
    case 'light': {
      const light = view.lights.find(item => item.id === hit.id)
      if (!light) return null
      const { title } = describeHit2D(view, hit, districts)
      return {
        kind: 'light',
        label: title,
        color: light.color,
        radiusMm: light.radiusMm,
        intensity: light.intensity,
        elevationMm: light.elevationMm,
        flicker: light.flicker ?? 0,
        visibility: light.visibility,
      }
    }
    case 'decal': {
      const decal = view.decals?.find(item => item.id === hit.id)
      if (!decal) return null
      const { title } = describeHit2D(view, hit, districts)
      return {
        kind: 'decal',
        label: title,
        decalKind: decal.kind,
        widthMm: decal.widthMm,
        depthMm: decal.depthMm,
        rotationDeg: decal.rotationDeg,
        opacity: decal.opacity,
        ...(decal.tint !== undefined && { tint: decal.tint }),
        visibility: decal.visibility,
      }
    }
    case 'note': {
      const note = view.notes.find(item => item.id === hit.id)
      if (!note) return null
      const { title } = describeHit2D(view, hit, districts)
      return {
        kind: 'note',
        label: title,
      }
    }
  }
}
