import {
  Box, Download, FileCode2, Home, Minus, PanelRight, Plus, Redo2, Undo2, Upload,
} from 'lucide-react'
import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import type { BufferGeometry, Camera, Material, Object3D, Texture } from 'three'
import { inspectImageBytes } from '../../shared/project/image-bytes.js'
import { filterWorldForAudience, pointInPolygonMm } from '../core/audience.js'
import type { WorldStore } from '../core/commands.js'
import { PackRegistry } from '../core/registry.js'
import { computeClearanceWarnings } from '../core/topology.js'
import type {
  ArtStyle2D, Audience, EmbeddedAssetV2, EnvironmentV2, FloorV2, Id, MaterialCategory, PointMm, PropV2,
  RoofMaterialKind, RoofMode, RoofStyle, TimeOfDay, Visibility, WallStyleKind, WeatherKind, WorldDocumentV2, WorldViewV2,
} from '../core/world.js'
import type { ThreeThemePack } from '../render/three/architecture.js'
import { SceneweaveCanvas2DEditor } from '../render/canvas2d/editor2d.js'
import type { EditorDraft2D, EditorTool2D, HitResult2D, PropStamp2D } from '../render/canvas2d/editor2d.js'
import type { SceneweaveThreeEngine, SurfaceTextureMode } from '../render/three/engine.js'
import type { bakePropTopDownDataUrl } from '../render/three/prop-adapter.js'
import { filterPropCatalog, getPropCatalogItem, PROP_CATALOG, PROP_GROUP_LABELS } from './prop-catalog.js'
import type { PropCatalogItem, StudioPanelTab, StudioViewMode } from './studio-types.js'

const StudioBlueprintModal = lazy(async () => ({ default: (await import('./StudioModals.js')).StudioBlueprintModal }))
const StudioExportModal = lazy(async () => ({ default: (await import('./StudioModals.js')).StudioExportModal }))

export type StudioSaveStatus = { kind: 'saved' | 'saving' } | { kind: 'error'; message: string }

type CameraPreset = Parameters<SceneweaveThreeEngine['setCameraPreset']>[0]
type PropGroup = PropCatalogItem['group'] | 'all'
type FreshProp = Omit<PropV2, 'id' | 'floorId' | 'positionMm'>

const viewModes: Record<StudioViewMode, string> = { '2d': '2D 平面', split: '联动分屏', '3d': '3D 沙盘' }
const roofModes: Record<RoofMode, string> = { exterior: '带顶', cutaway: '剖切', floor: '分层' }
const audiences: Record<Audience, string> = { gm: '主持人 GM', player: '玩家' }
const tabs: Record<StudioPanelTab, string> = { build: '建筑', terrain: '地形', props: '物件', atmosphere: '氛围', privacy: '保密' }
const packs = { 'fantasy-medieval': '奇幻中世纪', 'cyberpunk-industrial': '工业赛博朋克' } as const
const surfaceModes: Record<SurfaceTextureMode, string> = { 'blend-2d': '2D 血脉融合', 'pure-3d': '纯 3D PBR' }
const artStyles: Record<ArtStyle2D, string> = { original: '原画', handDrawn: '手绘', tea: '茶绘', lineArt: '线稿' }
const times: Record<TimeOfDay, string> = { dawn: '清晨', noon: '正午', dusk: '黄昏', night: '深夜' }
const weather: Record<WeatherKind, string> = { clear: '晴朗', rain: '细雨', snow: '飘雪', fog: '薄雾' }
const cameras: Record<CameraPreset, string> = { overview: '全景', tactical: '战棋俯视', street: '街道低角' }
const sunAngles: Record<TimeOfDay, [azimuth: number, elevation: number]> = {
  dawn: [300, 21], noon: [233, 58], dusk: [64, 22], night: [135, -20],
}
const floorMaterials = { 'wood-floor': '木地板', 'stone-floor': '石地板', 'basalt-floor': '玄武岩', 'dirt-floor': '夯土地面' }
const terrainMaterials = { 'ground-grass': '草地', 'ground-moss': '苔地', 'ground-loam': '腐土', 'ground-gravel': '砾石', 'ground-rock': '岩面' }
const roadMaterials = { 'path-gravel': '碎石路', 'path-cobble': '石板路' }
const wallStyles: Record<WallStyleKind, string> = {
  'tavern-masonry': '酒馆砌石', 'timber-cabin': '木屋原木', 'ruins-stone': '遗迹石墙', 'plaster-timber': '灰泥木架',
}
const roofStyles: Record<RoofStyle, string> = { gable: '双坡', hip: '四坡', flat: '平顶', none: '无顶' }
const roofMaterials: Record<RoofMaterialKind, string> = {
  terracotta: '红陶瓦', slate: '青石板', 'wood-shingle': '木瓦', thatch: '茅草', stone: '石板',
}
const roomVisibility: Record<Visibility, string> = { public: '公开', gm: '秘密房间' }
const noteVisibility: Record<Visibility, string> = { gm: '主持人私密', public: '公开标签' }
const propGroups: Record<PropGroup, string> = { all: '全部', interior: '室内', nature: '自然', camp: '营地', ruins: '遗迹', lights: '灯光' }
const propCategories = Object.fromEntries(PROP_CATALOG.map(item => [item.category, item.label]))
const propScales = { '0.8': '0.8×', '1': '1.0×', '1.25': '1.25×' }
const pathWidths = { '1200': '1.2 m', '1600': '1.6 m', '2400': '2.4 m' }
const buildTools = { select: '选择/移动', room: '画房间（自动共墙）', wall: '画墙', door: '开门', window: '开窗' }
const toolHints: Record<EditorTool2D, string> = {
  select: '点击选择 · 拖动物件移动', room: '拖出房间 · 邻接边自动共墙', wall: '拖动绘制墙段', door: '点击墙面安装门', window: '点击墙面安装窗',
  terrain: '拖出地面区域', water: '拖出水域', road: '逐点绘制 · 双击或 Enter 完成', bridge: '逐点绘制 · 双击或 Enter 完成',
  prop: '点击放置 · R 旋转印章', light: '点击放置光源', mask: '拖出玩家遮罩', note: '点击放置注记',
}
const geometryCollections = ['floors', 'buildings', 'rooms', 'walls', 'terrainAreas', 'paths', 'props', 'lights', 'privacyMasks', 'notes', 'assets'] as const

function entries<T extends string>(choices: Readonly<Partial<Record<T, string>>>) {
  return Object.entries(choices) as [T, string][]
}

function Segmented<T extends string>({ label, choices, value, onChange }: {
  label: string; choices: Readonly<Partial<Record<T, string>>>; value: T | null; onChange: (value: T) => void
}) {
  return <div className="sw-segmented" role="group" aria-label={label}>
    {entries(choices).map(([key, text]) => <button key={key} type="button" aria-pressed={key === value}
      onClick={() => onChange(key)}>{text}</button>)}
  </div>
}

function SelectField<T extends string>({ label, choices, value, onChange }: {
  label: string; choices: Readonly<Partial<Record<T, string>>>; value: T; onChange: (value: T) => void
}) {
  const options = entries(choices)
  return <label className="sw-field"><span>{label}</span>
    <select value={value} onChange={event => {
      const next = options.find(([key]) => key === event.currentTarget.value)
      if (next) onChange(next[0])
    }}>
      {!Object.hasOwn(choices, value) && <option value={value}>{value}</option>}
      {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  </label>
}

function NameInput({ label, value, onRename, className }: {
  label: string; value: string; onRename: (value: string) => void; className?: string
}) {
  return <input key={value} className={className} aria-label={label} title={value} defaultValue={value} maxLength={120}
    placeholder="未命名" onBlur={event => {
      const input = event.currentTarget
      const name = input.value.trim()
      if (name && name !== value) onRename(name)
      else input.value = value
    }} onKeyDown={event => {
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Escape') event.currentTarget.value = value
      if (event.key === 'Escape' || event.key === 'Enter') event.currentTarget.blur()
    }} />
}

function PanelSection({ title, children }: { title: string; children: ReactNode }) {
  return <section className="sw-panel-section"><h3>{title}</h3>{children}</section>
}

function DeleteButton({ onClick }: { onClick: () => void }) {
  return <button type="button" className="sw-button sw-button-danger" onClick={onClick}>删除</button>
}

function floorLabel(index: number): string {
  return index < 0 ? `B${-index}` : `${index + 1}F`
}

function roomAt(view: WorldViewV2, position: PointMm) {
  return view.rooms.findLast(room => pointInPolygonMm(position, room.polygonMm))
}

function catalogProp(item: PropCatalogItem): FreshProp {
  return {
    name: item.label, category: item.category, sizeMm: item.defaultSizeMm, layer: item.layer,
    elevationMm: 0, rotationDeg: 0, visibility: 'public', glow: item.defaultGlow,
  }
}

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function selectedInView(view: WorldViewV2, hit: HitResult2D | null): HitResult2D | null {
  switch (hit?.kind) {
    case 'opening': return view.walls.find(wall => wall.id === hit.wallId)?.openings.some(opening => opening.id === hit.id) ? hit : null
    case 'wall': return view.walls.some(wall => wall.id === hit.id) ? hit : null
    case 'room': return view.rooms.some(room => room.id === hit.id) ? hit : null
    case 'prop': return view.props.some(prop => prop.id === hit.id) ? hit : null
    case 'terrainArea': return view.terrainAreas.some(area => area.id === hit.id) ? hit : null
    case 'path': return view.paths.some(path => path.id === hit.id) ? hit : null
    case 'light': return view.lights.some(light => light.id === hit.id) ? hit : null
    case 'note': return view.notes.some(note => note.id === hit.id) ? hit : null
    case 'privacyMask': return view.privacyMasks.some(mask => mask.id === hit.id) ? hit : null
    default: return null
  }
}

function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

function glbSize(bytes: ArrayBuffer): PropV2['sizeMm'] {
  const header = new DataView(bytes)
  const size = bytes.byteLength
  if (size < 20 || header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2 || header.getUint32(8, true) !== size) {
    throw new Error('无法读取 GLB 2.0 文件头。')
  }
  const jsonSize = header.getUint32(12, true)
  const jsonEnd = jsonSize + 20
  if (!jsonSize || jsonSize % 4 || jsonEnd > size || header.getUint32(16, true) !== 0x4e4f534a) {
    throw new Error('GLB 缺少有效的 JSON 数据块。')
  }
  const model = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes, 20, jsonSize))) as {
    asset?: { version?: string }
    buffers?: { uri?: string; byteLength: number }[]
    images?: { uri?: string }[]
    accessors?: { min?: number[]; max?: number[]; type?: string; count?: number }[]
    meshes?: { primitives?: { attributes?: { POSITION?: number } }[] }[]
  }
  if (model.asset?.version !== '2.0' || [...model.buffers ?? [], ...model.images ?? []].some(
    entry => entry.uri !== undefined && (typeof entry.uri !== 'string' || !entry.uri.startsWith('data:')),
  )) throw new Error('请选择内嵌网格和贴图的 GLB 2.0 模型。')
  const binSize = jsonEnd + 8 <= size && header.getUint32(jsonEnd + 4, true) === 0x004e4942 ? header.getUint32(jsonEnd, true) : 0
  if ((binSize > 0 && binSize + jsonEnd + 8 > size) || model.buffers?.some(buffer => !buffer.uri && buffer.byteLength > binSize)) {
    throw new Error('GLB 的内嵌网格数据不完整。')
  }
  const positions = (model.meshes ?? []).flatMap(mesh => (mesh.primitives ?? []).flatMap(primitive => {
    const index = primitive.attributes?.POSITION
    const accessor = index === undefined ? undefined : model.accessors?.[index]
    return accessor?.type === 'VEC3' && (accessor.count ?? 0) > 0 ? [accessor] : []
  }))
  if (!positions.length) throw new Error('GLB 没有可放置的网格。')
  const dimensions = [0, 1, 2].map(axis => positions.reduce((span, accessor) => Math.max(span,
    (accessor.max?.[axis] ?? 0) - (accessor.min?.[axis] ?? 0)), 0))
  const longest = Math.max(...dimensions)
  if (!Number.isFinite(longest) || longest <= 0) return { width: 1200, depth: 1000, height: 1400 }
  const [width, height, depth] = dimensions.map(dimension => Math.max(50, Math.round(dimension / longest * 1800)))
  return { width, height, depth }
}

async function readPropFile(file: File, kind: 'model' | 'image'): Promise<{
  asset: EmbeddedAssetV2; sizeMm: PropV2['sizeMm']; volumeKind: PropV2['volumeKind'];
}> {
  if (!file.size || file.size > 32 * 1024 * 1024) throw new Error('请选择 32 MiB 以内的物件文件。')
  const bytes = await file.arrayBuffer()
  if (kind === 'model') {
    const mimeType = 'model/gltf-binary'
    const sizeMm = glbSize(bytes)
    const dataUrl = await readDataUrl(new Blob([bytes], { type: mimeType }))
    return { asset: { id: crypto.randomUUID(), mimeType, dataUrl }, sizeMm, volumeKind: 'box' }
  }
  const { mimeType, width, height } = inspectImageBytes(new Uint8Array(bytes), false)
  if (mimeType !== 'image/png' && mimeType !== 'image/webp') throw new Error('请选择静态 PNG 或 WebP 图像。')
  const blob = new Blob([bytes], { type: mimeType })
  const bitmap = await createImageBitmap(blob)
  try {
    if (bitmap.width !== width || bitmap.height !== height) throw new Error('图片解码后的尺寸与文件不一致。')
  } finally {
    bitmap.close()
  }
  const longest = Math.max(width, height)
  const sizeMm = {
    width: Math.max(1, Math.round(width / longest * 1400)), depth: Math.max(1, Math.round(height / longest * 1400)), height: 650,
  }
  const dataUrl = await readDataUrl(blob)
  return { asset: { id: crypto.randomUUID(), mimeType, dataUrl, pixelWidth: width, pixelHeight: height }, sizeMm, volumeKind: 'flat' }
}

interface ThreeRuntime {
  engine: SceneweaveThreeEngine
  registry: PackRegistry<typeof import('three'), Object3D, Texture>
  bake: typeof bakePropTopDownDataUrl
  three: typeof import('three')
  camera?: Camera
}

async function startThree(host: HTMLDivElement, options?: ConstructorParameters<typeof SceneweaveThreeEngine>[1]): Promise<ThreeRuntime> {
  const [{ SceneweaveThreeEngine: Engine }, { bakePropTopDownDataUrl: bake }, { createFantasyMedievalPack }, { createCyberpunkIndustrialPack }, three] = await Promise.all([
    import('../render/three/engine.js'), import('../render/three/prop-adapter.js'),
    import('../packs/fantasy-medieval/index.js'), import('../packs/cyberpunk-industrial/index.js'), import('three'),
  ])
  const registry: ThreeRuntime['registry'] = new PackRegistry()
  try {
    registry.registerPack(createFantasyMedievalPack())
    registry.registerPack(createCyberpunkIndustrialPack())
    return { engine: new Engine(host, options), registry, bake, three }
  } catch (error) {
    registry.disposeAll()
    throw error
  }
}

function disposeThree(runtime: ThreeRuntime) {
  try { runtime.engine.dispose() } finally { runtime.registry.disposeAll() }
}

function packFor(runtime: ThreeRuntime, packId: string): ThreeThemePack {
  return runtime.registry.getPack(packId) ?? runtime.registry.getPack('fantasy-medieval')!
}

function viewportPack(runtime: ThreeRuntime, view: WorldViewV2): ThreeThemePack {
  const pack = packFor(runtime, view.packId)
  // The overview camera fits the board's diagonal. Keep the map legible under the same weather on wider boards.
  const fogScale = Math.max(1, Math.hypot(view.boundsMm.width, view.boundsMm.height) / 15000)
  if (fogScale === 1) return pack
  return { ...pack, getAtmosphere(time, weather) {
    const preset = pack.getAtmosphere(time, weather)
    const { lighting } = preset
    return { ...preset, lighting: { ...lighting, fogNearM: lighting.fogNearM * fogScale, fogFarM: lighting.fogFarM * fogScale } }
  } }
}

function propNode(root: Object3D | null, id: Id): Object3D | undefined {
  return root?.children.find(node => node.name === 'prop' && node.userData.entity?.id === id)
}

type Drawable3D = Object3D & { geometry?: BufferGeometry; material?: Material | Material[] }

async function waitForSceneAssets(root: Object3D, cancelled: () => boolean = () => false): Promise<boolean> {
  const deadline = performance.now() + 8000
  while (!cancelled()) {
    let pending = false
    root.traverse((node: Drawable3D) => {
      if (pending) return
      if (node.name === 'glb-loading-placeholder') pending = true
      const materials = Array.isArray(node.material) ? node.material : node.material ? [node.material] : []
      pending ||= materials.some(material => Object.values(material).some(value => value?.isTexture && !value.source.data))
    })
    if (!pending) return true
    if (performance.now() >= deadline) throw new Error('等待 3D 素材加载超时。')
    await new Promise(resolve => window.setTimeout(resolve, 50))
  }
  return false
}

async function exportGlb(view: WorldViewV2, surfaceMode: SurfaceTextureMode): Promise<Uint8Array> {
  const { exportThreeGroupToGlb } = await import('../exporters/glb-exporter.js')
  const runtime = await startThree(document.createElement('div'), { surfaceTextureMode: surfaceMode })
  try {
    runtime.engine.setRoofMode('exterior')
    runtime.engine.loadView(view, packFor(runtime, view.packId))
    const root = runtime.engine.getExportSceneRoot()
    if (!root) throw new Error('当前楼层没有可导出的 3D 场景。')
    await waitForSceneAssets(root)
    return await exportThreeGroupToGlb(root)
  } finally {
    disposeThree(runtime)
  }
}

async function bakeSelectedProp(runtime: ThreeRuntime, view: WorldViewV2, prop: PropV2, cancelled: () => boolean) {
  const pack = packFor(runtime, view.packId)
  const image = prop.textureAssetId ? view.assets[prop.textureAssetId]?.dataUrl : undefined
  if (image && !prop.modelAssetId) return image
  const node = propNode(runtime.engine.getExportSceneRoot(), prop.id)
  if (!node || !(await waitForSceneAssets(node, cancelled))) return null
  const { clone } = await import('three/addons/utils/SkeletonUtils.js')
  if (cancelled()) return null
  return runtime.bake(prop, { ...pack, buildProp: () => {
    const copy = clone(node)
    copy.position.set(0, 0, 0)
    copy.rotation.set(0, 0, 0)
    copy.scale.setScalar(1)
    copy.traverse((object: Drawable3D) => {
      if (object.geometry) object.geometry = object.geometry.clone()
      if (object.material) object.material = Array.isArray(object.material)
        ? object.material.map(material => material.clone()) : object.material.clone()
    })
    return { object: copy }
  } }, 112)
}

interface DragPreview {
  pointerId: number
  x: number
  y: number
  mmPerPixel: number
  engine: SceneweaveThreeEngine
  root: Object3D | null
  node?: Object3D
  id?: Id
  origin?: PointMm
}

interface ThreeDragPreview {
  pointerId: number
  host: HTMLDivElement
  runtime: ThreeRuntime
  root: Object3D
  node: Object3D
  prop: PropV2
  anchorMm: PointMm
  positionMm: PointMm
}

function captureSceneCamera(runtime: ThreeRuntime, root: Object3D | null) {
  const scene = root?.parent
  if (runtime.camera || !scene) return
  const previous = scene.onBeforeRender
  scene.onBeforeRender = function (...args) {
    runtime.camera = args[2]
    scene.onBeforeRender = previous
    previous.apply(scene, args)
  }
}

function pointOnPropPlane(runtime: ThreeRuntime, event: ReactPointerEvent<HTMLDivElement>, elevationMm: number): PointMm | null {
  const { camera, three } = runtime
  const rect = event.currentTarget.getBoundingClientRect()
  if (!camera || !rect.width || !rect.height) return null
  const pointer = new three.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2)
  const raycaster = new three.Raycaster()
  raycaster.setFromCamera(pointer, camera)
  const point = raycaster.ray.intersectPlane(new three.Plane(new three.Vector3(0, 1, 0), -elevationMm / 1000), new three.Vector3())
  return point ? { x: Math.round(point.x * 1000), y: Math.round(point.z * 1000) } : null
}

interface WorkspaceProps {
  store: WorldStore
  saveStatus: StudioSaveStatus
  onHome: () => void
  onRetrySave: () => void
}

export function StudioWorkspace({ store, saveStatus, onHome, onRetrySave }: WorkspaceProps) {
  const doc = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [viewMode, setViewMode] = useState<StudioViewMode>('2d')
  const [audience, setAudience] = useState<Audience>('gm')
  const [floorId, setFloorId] = useState(doc.floors[0].id)
  const [roofMode, setRoofMode] = useState<RoofMode>('cutaway')
  const [surfaceMode, setSurfaceMode] = useState<SurfaceTextureMode>('blend-2d')
  const [camera, setCamera] = useState<CameraPreset>('overview')
  const [tab, setTab] = useState<StudioPanelTab>('build')
  const [drawerOpen, setDrawerOpen] = useState(true)
  const [tool, setTool] = useState<EditorTool2D>('select')
  const [selected, setSelected] = useState<HitResult2D | null>(null)
  const [showGrid, setShowGrid] = useState(true)
  const [showClearance, setShowClearance] = useState(false)
  const [roomMaterial, setRoomMaterial] = useState<MaterialCategory>('wood-floor')
  const [wallStyle, setWallStyle] = useState<WallStyleKind>('tavern-masonry')
  const [defaultVisibility, setDefaultVisibility] = useState<Visibility>('public')
  const [terrainMaterial, setTerrainMaterial] = useState<keyof typeof terrainMaterials>('ground-grass')
  const [roadMaterial, setRoadMaterial] = useState<keyof typeof roadMaterials>('path-gravel')
  const [pathWidth, setPathWidth] = useState<keyof typeof pathWidths>('1600')
  const [propGroup, setPropGroup] = useState<PropGroup>('all')
  const [propSearch, setPropSearch] = useState('')
  const [stamp, setStamp] = useState<PropCatalogItem | null>(null)
  const [noteScope, setNoteScope] = useState<Visibility>('gm')
  const [noteText, setNoteText] = useState('')
  const [modal, setModal] = useState<'blueprint' | 'export' | null>(null)
  const [editError, setEditError] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [runtime, setRuntime] = useState<ThreeRuntime | null>(null)
  const [threeError, setThreeError] = useState<string | null>(null)
  const [threeAttempt, setThreeAttempt] = useState(0)
  const [thumbnail, setThumbnail] = useState<{ key: string; url: string | null } | null>(null)
  const toolbar = useRef<HTMLElement>(null)
  const editor = useRef<SceneweaveCanvas2DEditor | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const threeHost = useRef<HTMLDivElement>(null)
  const modelInput = useRef<HTMLInputElement>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  const drag = useRef<DragPreview | null>(null)
  const threeDrag = useRef<ThreeDragPreview | null>(null)
  const syncingSelection = useRef(false)
  const applied = useRef<{ runtime: ThreeRuntime; doc: WorldDocumentV2; view: WorldViewV2 } | null>(null)
  const controlsId = useId()

  const isGM = audience === 'gm'
  const show2D = viewMode !== '3d'
  const show3D = viewMode !== '2d'
  const activeFloor = doc.floors.find(floor => floor.id === floorId) ?? doc.floors[0]
  const view = useMemo(() => filterWorldForAudience(doc, audience, activeFloor.id), [doc, audience, activeFloor.id])
  const hit = selectedInView(view, selected)
  const selectedRoom = hit?.kind === 'room' ? view.rooms.find(room => room.id === hit.id) : undefined
  const selectedWall = hit?.kind === 'wall' || hit?.kind === 'opening'
    ? view.walls.find(wall => wall.id === (hit.kind === 'opening' ? hit.wallId : hit.id)) : undefined
  const selectedOpening = hit?.kind === 'opening' ? selectedWall?.openings.find(opening => opening.id === hit.id) : undefined
  const selectedPath = hit?.kind === 'path' ? view.paths.find(path => path.id === hit.id) : undefined
  const selectedArea = hit?.kind === 'terrainArea' ? view.terrainAreas.find(area => area.id === hit.id) : undefined
  const selectedProp = hit?.kind === 'prop' ? view.props.find(prop => prop.id === hit.id) : undefined
  const selectedLight = hit?.kind === 'light' ? view.lights.find(light => light.id === hit.id) : undefined
  const building = view.buildings.find(item => item.id === (selectedRoom?.buildingId ?? selectedWall?.buildingId)) ?? view.buildings[0]
  const clearance = useMemo(() => showClearance ? computeClearanceWarnings(view) : [], [view, showClearance])
  const catalog = useMemo(() => filterPropCatalog(propSearch, propGroup), [propSearch, propGroup])
  const thumbKey = selectedProp ? JSON.stringify([view.packId, selectedProp.id, selectedProp.category, selectedProp.sizeMm,
    selectedProp.volumeKind, selectedProp.textureAssetId, selectedProp.sideTextureAssetId, selectedProp.modelAssetId, selectedProp.tint]) : ''
  const currentScope = useRef<{ gm: boolean; floor: Id } | null>(null)

  function apply<T>(action: () => T): T | null {
    setEditError(null)
    try {
      const result = action()
      if (result === false || result === null) setEditError('无法应用此操作。请检查选中的对象或绘制位置。')
      return result
    } catch (error) {
      setEditError(detail(error))
      return null
    }
  }

  function selectHit(next: HitResult2D | null) {
    setSelected(next)
    if (!isGM) return
    switch (next?.kind) {
      case 'prop': setTab('props'); break
      case 'opening': case 'wall': case 'room': setTab('build'); break
      case 'terrainArea': case 'path': setTab('terrain'); break
      case 'light': setTab('atmosphere'); break
      case 'note': case 'privacyMask': setTab('privacy'); break
    }
  }

  function selectNew(kind: Exclude<HitResult2D['kind'], 'opening'>, id: Id | null) {
    if (id) selectHit({ kind, id })
  }

  function chooseTool(next: EditorTool2D) {
    setTool(next)
    if (viewMode === '3d' && next !== 'select' && next !== 'prop') setViewMode('split')
  }

  function changeFloor(next: FloorV2['id']) {
    setFloorId(next)
    setSelected(null)
    setEditError(null)
  }

  function addFloor() {
    const top = Math.max(...doc.floors.map(floor => floor.index))
    const id = apply(() => store.addFloor({ name: floorLabel(top + 1), boundsMm: activeFloor.boundsMm }))
    if (id) changeFloor(id)
  }

  function changeAudience(next: Audience) {
    if (next === audience) return
    setAudience(next)
    setSelected(null)
    setEditError(null)
  }

  function placeProp(positionMm: PointMm, input: FreshProp, asset?: EmbeddedAssetV2) {
    const room = roomAt(view, positionMm)
    selectNew('prop', apply(() => store.addProp({ ...input, positionMm, floorId: activeFloor.id, roomId: room?.id,
      elevationMm: (room?.elevationMm ?? activeFloor.elevationMm) + input.elevationMm }, asset)))
  }

  function placeAtCenter(input: FreshProp) {
    const { x, y, width, height } = view.boundsMm
    placeProp({ x: Math.round(x + width / 2), y: Math.round(y + height / 2) }, input)
  }

  function createDraft(draft: EditorDraft2D) {
    if (!isGM) return
    const floorId = activeFloor.id
    const elevationMm = activeFloor.elevationMm
    const visibility = 'public'
    switch (draft.tool) {
      case 'room': {
        const room = apply(() => store.addRoom({ floorId, elevationMm, polygonMm: draft.polygonMm,
          name: `房间 ${view.rooms.length + 1}`, floorMaterial: roomMaterial, wallStyle, visibility: defaultVisibility }))
        if (room) selectNew('room', room.roomId)
        break
      }
      case 'wall':
        selectNew('wall', apply(() => store.addWall({ floorId, startMm: draft.startMm, endMm: draft.endMm,
          thicknessMm: draft.thicknessMm, style: wallStyle })))
        break
      case 'door': case 'window': {
        const id = apply(() => store.addOpening(draft.wallId, { kind: draft.tool, centerOffsetMm: draft.centerOffsetMm, widthMm: draft.widthMm }))
        if (id) selectHit({ kind: 'opening', id, wallId: draft.wallId })
        break
      }
      case 'terrain': case 'water':
        selectNew('terrainArea', apply(() => store.addTerrainArea({ floorId, elevationMm, visibility, polygonMm: draft.polygonMm,
          kind: draft.tool === 'water' ? 'water' : 'ground', material: draft.tool === 'water' ? 'water-stream' : terrainMaterial,
          priority: 1 + view.terrainAreas.reduce((priority, area) => Math.max(priority, area.priority), 0) })))
        break
      case 'road': case 'bridge':
        selectNew('path', apply(() => store.addPath({ floorId, visibility, kind: draft.tool, centerlineMm: draft.centerlineMm,
          widthMm: draft.widthMm, elevationMm: elevationMm + (draft.tool === 'bridge' ? 300 : 0),
          material: draft.tool === 'bridge' ? 'bridge-timber' : roadMaterial })))
        break
      case 'prop':
        if (stamp) placeProp(draft.positionMm, { ...catalogProp(stamp), rotationDeg: draft.rotationDeg })
        break
      case 'light': {
        const room = roomAt(view, draft.positionMm)
        selectNew('light', apply(() => store.addLight({ floorId, visibility, roomId: room?.id, color: '#ffd08e',
          positionMm: draft.positionMm, elevationMm: (room?.elevationMm ?? elevationMm) + 1800, radiusMm: draft.radiusMm, intensity: 2 })))
        break
      }
      case 'mask': {
        const id = apply(() => store.addPrivacyMask({ floorId, polygonMm: draft.polygonMm }))
        if (id) selectNew('privacyMask', `${id}:0`)
        break
      }
      case 'note':
        selectNew('note', apply(() => store.addNote({ floorId, positionMm: draft.positionMm,
          visibility: noteScope, kind: noteScope === 'gm' ? 'note' : 'label', text: noteText.trim() || '注记' })))
        break
    }
  }

  function moveProp(id: Id, positionMm: PointMm) {
    if (!isGM) return
    const prop = view.props.find(prop => prop.id === id)
    if (!prop) return
    const room = roomAt(view, positionMm)
    const previousRoom = view.rooms.find(candidate => candidate.id === prop.roomId) ?? roomAt(view, prop.positionMm)
    const visibility = previousRoom?.visibility === 'gm' && room?.visibility !== 'gm' ? 'gm' : prop.visibility
    apply(() => store.updateProp(id, { positionMm, roomId: room?.id, visibility }))
  }

  async function importProp(file: File, kind: 'model' | 'image') {
    if (!isGM || importing) return
    const importedOn = activeFloor.id
    setImporting(true)
    setEditError(null)
    try {
      const { asset, sizeMm, volumeKind } = await readPropFile(file, kind)
      const scope = currentScope.current
      if (!scope) return
      if (!scope.gm || scope.floor !== importedOn) throw new Error('导入已取消。请在要放置物件的楼层使用主持人视角。')
      const currentView = filterWorldForAudience(store.getSnapshot(), 'gm', importedOn)
      const { x, y, width, height } = currentView.boundsMm
      const positionMm = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
      const room = roomAt(currentView, positionMm)
      selectNew('prop', apply(() => store.addProp({ floorId: importedOn, positionMm, roomId: room?.id,
        name: file.name.replace(/\.[^.]*$/, '') || '导入物件', category: 'generic', sizeMm, volumeKind,
        elevationMm: room?.elevationMm ?? currentView.floor.elevationMm, rotationDeg: 0, layer: 'object', visibility: 'public',
      }, asset)))
      setTool('select')
    } catch (error) {
      if (currentScope.current) setEditError(`无法导入物件 · ${detail(error)}`)
    } finally {
      if (currentScope.current) setImporting(false)
    }
  }

  // The editor commits one store command on release. In split view, mirror only the presentation during the drag.
  function bootDrag(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (viewMode !== 'split' || !isGM || tool !== 'select' || !event.isPrimary || event.button !== 0 || !runtime || !editor.current) return
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      mmPerPixel: 1000 / editor.current.getViewport().zoomPxPerM, engine: runtime.engine, root: runtime.engine.getExportSceneRoot() }
  }

  function updateDrag(event: ReactPointerEvent<HTMLCanvasElement>) {
    const preview = drag.current
    if (!preview?.node || !preview.origin || !preview.id || preview.pointerId !== event.pointerId
      || preview.root !== preview.engine.getExportSceneRoot()) return
    const dx = event.clientX - preview.x
    const dy = event.clientY - preview.y
    if (Math.hypot(dx, dy) <= 3 && preview.node.position.x === preview.origin.x / 1000 && preview.node.position.z === preview.origin.y / 1000) return
    preview.node.position.x = Math.round(preview.origin.x + dx * preview.mmPerPixel) / 1000
    preview.node.position.z = Math.round(preview.origin.y + dy * preview.mmPerPixel) / 1000
    preview.engine.nudgePropTransform(preview.id, {})
  }

  function stopDrag(event?: ReactPointerEvent<HTMLCanvasElement>) {
    const preview = drag.current
    if (!preview || (event && preview.pointerId !== event.pointerId)) return
    drag.current = null
    if (!preview.node || !preview.origin || !preview.id || preview.root !== preview.engine.getExportSceneRoot()) return
    preview.node.position.x = preview.origin.x / 1000
    preview.node.position.z = preview.origin.y / 1000
    preview.engine.nudgePropTransform(preview.id, {})
  }

  function beginThreeDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (!isGM || !runtime || !selectedProp || !event.shiftKey || !event.isPrimary || event.button !== 0 || threeDrag.current) return
    const root = runtime.engine.getExportSceneRoot()
    const node = propNode(root, selectedProp.id)
    const anchorMm = pointOnPropPlane(runtime, event, selectedProp.elevationMm)
    if (!root || !node || !anchorMm) return
    event.preventDefault()
    event.stopPropagation()
    const host = event.currentTarget
    host.setPointerCapture(event.pointerId)
    threeDrag.current = { runtime, root, node, host, anchorMm, pointerId: event.pointerId,
      prop: selectedProp, positionMm: selectedProp.positionMm }
  }

  function updateThreeDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const preview = threeDrag.current
    if (!preview || preview.pointerId !== event.pointerId || preview.root !== preview.runtime.engine.getExportSceneRoot()) return
    const pointer = pointOnPropPlane(preview.runtime, event, preview.prop.elevationMm)
    if (!pointer) return
    preview.positionMm = {
      x: preview.prop.positionMm.x + pointer.x - preview.anchorMm.x,
      y: preview.prop.positionMm.y + pointer.y - preview.anchorMm.y,
    }
    preview.node.position.x = preview.positionMm.x / 1000
    preview.node.position.z = preview.positionMm.y / 1000
    preview.runtime.engine.nudgePropTransform(preview.prop.id, {})
  }

  function stopThreeDrag(event?: ReactPointerEvent<HTMLDivElement>, commit = false) {
    const preview = threeDrag.current
    if (!preview || (event && preview.pointerId !== event.pointerId)) return
    threeDrag.current = null
    if (preview.host.hasPointerCapture(preview.pointerId)) preview.host.releasePointerCapture(preview.pointerId)
    if (preview.root !== preview.runtime.engine.getExportSceneRoot()) return
    preview.node.position.x = preview.prop.positionMm.x / 1000
    preview.node.position.z = preview.prop.positionMm.y / 1000
    preview.runtime.engine.nudgePropTransform(preview.prop.id, {})
    if (commit && (preview.positionMm.x !== preview.prop.positionMm.x || preview.positionMm.y !== preview.prop.positionMm.y)) {
      moveProp(preview.prop.id, preview.positionMm)
    }
  }

  const editorCallbacks = useRef<{
    select: (hit: HitResult2D | null) => void
    create: (draft: EditorDraft2D) => void
    move: (id: Id, position: PointMm) => void
  } | null>(null)
  const onThreeSelection = useRef<(id: Id | null) => void>(() => {})
  useLayoutEffect(() => {
    const header = toolbar.current
    const workspace = header?.parentElement
    if (!header || !workspace) return
    const update = () => workspace.style.setProperty('--sw-top', `${header.offsetTop + header.offsetHeight + 6}px`)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(header)
    return () => observer.disconnect()
  }, [viewMode, saveStatus.kind, audience])

  useLayoutEffect(() => {
    currentScope.current = { gm: isGM, floor: activeFloor.id }
    editorCallbacks.current = {
      select(next) {
        const preview = drag.current
        if (preview && next?.kind === 'prop') {
          preview.node = propNode(preview.root, next.id)
          preview.id = next.id
          preview.origin = view.props.find(prop => prop.id === next.id)?.positionMm
        }
        selectHit(next)
      },
      create: createDraft, move: moveProp,
    }
    onThreeSelection.current = id => selectHit(id ? { kind: 'prop', id } : null)
    return () => { currentScope.current = null; editorCallbacks.current = null }
  })

  useLayoutEffect(() => {
    if (!show2D || !canvas.current) return
    const instance = new SceneweaveCanvas2DEditor(canvas.current, {
      onSelect: next => editorCallbacks.current?.select(next),
      onCreate: draft => editorCallbacks.current?.create(draft),
      onMoveProp: (id, position) => editorCallbacks.current?.move(id, position),
    })
    const cancel = () => stopDrag()
    editor.current = instance
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('blur', cancel)
      cancel()
      instance.dispose()
      editor.current = null
    }
  }, [show2D, audience])

  useLayoutEffect(() => {
    editor.current?.setView(view)
  }, [show2D, view])

  useEffect(() => {
    if (!show2D) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => editor.current?.fitToView())
    })
    return () => cancelAnimationFrame(frame)
  }, [show2D, viewMode, drawerOpen])

  useLayoutEffect(() => {
    const prop: PropStamp2D | undefined = stamp ? catalogProp(stamp) : undefined
    stopDrag()
    editor.current?.setTool(isGM ? tool : 'select', { pathWidthMm: Number(pathWidth), prop })
  }, [show2D, isGM, tool, stamp, pathWidth])

  useLayoutEffect(() => {
    editor.current?.setOptions({ showGrid, showClearanceHints: showClearance, clearanceWarnings: clearance, selectedId: hit?.id ?? null })
  }, [show2D, audience, showGrid, showClearance, clearance, hit?.id])

  useEffect(() => {
    if (!show3D || !threeHost.current) return
    const host = threeHost.current
    let cancelled = false
    let instance: ThreeRuntime | undefined
    setThreeError(null)
    const cancel = () => stopThreeDrag()
    window.addEventListener('blur', cancel)
    void startThree(host, { onSelect: entity => {
      if (!syncingSelection.current) onThreeSelection.current(entity?.id ?? null)
    } }).then(next => {
      if (cancelled) disposeThree(next)
      else {
        instance = next
        setRuntime(next)
      }
    }).catch((error: unknown) => {
      if (!cancelled) setThreeError(detail(error))
    })
    return () => {
      cancelled = true
      window.removeEventListener('blur', cancel)
      cancel()
      stopDrag()
      applied.current = null
      if (instance) disposeThree(instance)
      setRuntime(null)
    }
  }, [show3D, threeAttempt])

  useLayoutEffect(() => {
    if (!show3D || !runtime || !threeHost.current) return
    const host = threeHost.current
    const { engine } = runtime
    syncingSelection.current = true
    try {
      const previous = applied.current
      const rebuild = previous?.runtime !== runtime || previous.view.floor.id !== view.floor.id || previous.view.audience !== audience
        || previous.view.packId !== view.packId || geometryCollections.some(key => previous.doc[key] !== doc[key])
      if (rebuild) {
        stopDrag()
        stopThreeDrag()
        engine.loadView(view, viewportPack(runtime, view))
        captureSceneCamera(runtime, engine.getExportSceneRoot())
      } else if (previous.view.environment !== view.environment) engine.setEnvironment(view.environment)
      engine.setArtStyle2D(view.environment.artStyle2D)
      engine.selectEntity(selectedProp?.id ?? null)
      applied.current = { runtime, doc, view }
      host.style.visibility = ''
      setThreeError(null)
    } catch (error) {
      applied.current = null
      host.style.visibility = 'hidden'
      setThreeError(detail(error))
    } finally {
      syncingSelection.current = false
    }
  }, [show3D, runtime, doc, view, audience, selectedProp?.id])

  useLayoutEffect(() => {
    if (!show3D || !runtime) return
    try {
      runtime.engine.setSurfaceTextureMode(surfaceMode)
      runtime.engine.setRoofMode(roofMode)
    } catch (error) {
      setThreeError(detail(error))
    }
  }, [show3D, runtime, surfaceMode, roofMode])

  useLayoutEffect(() => {
    if (show3D && runtime) runtime.engine.setCameraPreset(camera)
  }, [show3D, runtime, camera])

  useEffect(() => {
    if (!show3D || !isGM || !runtime || !selectedProp || applied.current?.view !== view || thumbnail?.key === thumbKey) return
    let cancelled = false
    void bakeSelectedProp(runtime, view, selectedProp, () => cancelled).then(url => {
      if (!cancelled) setThumbnail({ key: thumbKey, url })
    }).catch(() => {
      if (!cancelled) setThumbnail({ key: thumbKey, url: null })
    })
    return () => { cancelled = true }
  }, [show3D, isGM, runtime, selectedProp, view, thumbnail?.key, thumbKey])

  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        stopDrag()
        stopThreeDrag()
      }
      if (modal || event.isComposing || event.altKey || (event.target instanceof HTMLElement
        && event.target.closest('input, textarea, select, [contenteditable]'))) return
      const key = event.key.toLowerCase()
      const modifier = event.ctrlKey || event.metaKey
      if (modifier && isGM && (key === 'z' || key === 'y')) {
        event.preventDefault()
        if (key === 'y' || event.shiftKey) store.redo()
        else store.undo()
      } else if (!modifier) {
        if (key === '1') setViewMode('2d')
        if (key === '2') setViewMode('split')
        if (key === '3') setViewMode('3d')
      }
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  }, [isGM, modal, store])

  async function capturePng() {
    const current = applied.current
    if (!show3D || !current || current.view !== view || !threeHost.current) return null
    const engineCanvas = threeHost.current.querySelector('canvas')
    const dataUrl = current.runtime.engine.capturePng()
    if (!engineCanvas?.style.filter) return dataUrl
    const output = document.createElement('canvas')
    output.width = engineCanvas.width
    output.height = engineCanvas.height
    const ctx = output.getContext('2d')
    if (!ctx) return dataUrl
    ctx.filter = engineCanvas.style.filter
    ctx.drawImage(engineCanvas, 0, 0)
    return output.toDataURL('image/png')
  }

  function atmosphere(patch: Partial<EnvironmentV2>) {
    store.setEnvironment(patch)
  }

  function changeTime(next: TimeOfDay) {
    const [sunAzimuthDeg, sunElevationDeg] = sunAngles[next]
    atmosphere({ timeOfDay: next, sunAzimuthDeg, sunElevationDeg })
  }

  function applyBlueprint(next: WorldDocumentV2) {
    const current = store.getSnapshot()
    const assets = Object.fromEntries(Object.entries(next.assets).map(([id, asset]) => {
      if (asset.dataUrl?.startsWith('blob:')) throw new Error('蓝图引用了临时素材地址。请导入内嵌素材的完整蓝图。')
      const saved = next.id === current.id && Object.hasOwn(current.assets, id) ? current.assets[id] : undefined
      if (!asset.dataUrl && saved?.dataUrl && asset.mimeType === saved.mimeType
        && asset.pixelWidth === saved.pixelWidth && asset.pixelHeight === saved.pixelHeight) {
        return [id, { ...asset, dataUrl: saved.dataUrl }]
      }
      return [id, asset]
    }))
    const replacement = { ...next, id: current.id, assets }
    if (!store.replaceDocument(replacement) && JSON.stringify(replacement) !== JSON.stringify(current)) {
      throw new Error('工作区未能应用蓝图。')
    }
    setSelected(null)
    setThumbnail(null)
    setModal(null)
  }

  function renderBuild() {
    return <>
      <PanelSection title="绘制工具">
        <Segmented label="建筑工具" choices={buildTools} value={tool} onChange={chooseTool} />
      </PanelSection>
      <PanelSection title="新建房间">
        <SelectField label="地板材质" choices={floorMaterials} value={roomMaterial} onChange={setRoomMaterial} />
        <SelectField label="墙体风格" choices={wallStyles} value={wallStyle} onChange={setWallStyle} />
        <SelectField label="默认可见性" choices={roomVisibility} value={defaultVisibility} onChange={setDefaultVisibility} />
      </PanelSection>
      {selectedRoom && <PanelSection title="所选房间">
        <NameInput label="房间名称" value={selectedRoom.name} onRename={name => apply(() => store.updateRoom(selectedRoom.id, { name }))} />
        <SelectField label="地板材质" choices={floorMaterials} value={selectedRoom.floorMaterial}
          onChange={floorMaterial => store.updateRoom(selectedRoom.id, { floorMaterial })} />
        <SelectField label="可见性" choices={roomVisibility} value={selectedRoom.visibility}
          onChange={visibility => store.updateRoom(selectedRoom.id, { visibility })} />
        <DeleteButton onClick={() => apply(() => store.deleteRoom(selectedRoom.id))} />
      </PanelSection>}
      {selectedWall && (selectedOpening ? <PanelSection title={selectedOpening.kind === 'door' ? '所选门' : '所选窗'}>
        <label className="sw-check"><input type="checkbox" checked={selectedOpening.secret} onChange={event => {
          const secret = event.currentTarget.checked
          store.updateOpening(selectedWall.id, selectedOpening.id, { secret, revealed: false })
        }} /> 秘密门窗</label>
        {selectedOpening.secret && <label className="sw-check"><input type="checkbox" checked={selectedOpening.revealed}
          onChange={event => store.updateOpening(selectedWall.id, selectedOpening.id, { revealed: event.currentTarget.checked })} /> 对玩家揭示</label>}
        <div className="sw-actions">
          <button type="button" className="sw-button" disabled={selectedOpening.locked} title={selectedOpening.locked ? '门窗已上锁' : undefined}
            onClick={() => apply(() => store.toggleOpeningState(selectedWall.id, selectedOpening.id))}>
            {selectedOpening.kind === 'door' ? (selectedOpening.state === 'closed' ? '开门' : '关门') : (selectedOpening.state === 'closed' ? '开窗' : '关窗')}
          </button>
          <DeleteButton onClick={() => apply(() => store.deleteOpening(selectedWall.id, selectedOpening.id))} />
        </div>
      </PanelSection> : <PanelSection title="所选墙体">
        <SelectField label="墙体风格" choices={wallStyles} value={selectedWall.style} onChange={style => store.updateWall(selectedWall.id, { style })} />
        <p className="sw-muted">厚 {selectedWall.thicknessMm} mm · 高 {selectedWall.heightMm} mm</p>
        <DeleteButton onClick={() => apply(() => store.deleteWall(selectedWall.id))} />
      </PanelSection>)}
      {building && <PanelSection title={building.name || '建筑屋顶'}>
        <SelectField label="屋顶形态" choices={roofStyles} value={building.roof.style}
          onChange={style => store.updateBuildingRoof(building.id, { style })} />
        <SelectField label="屋顶材质" choices={roofMaterials} value={building.roof.material}
          onChange={material => store.updateBuildingRoof(building.id, { material })} />
        <label className="sw-check"><input type="checkbox" checked={building.roof.hasChimney ?? false}
          onChange={event => store.updateBuildingRoof(building.id, { hasChimney: event.currentTarget.checked })} /> 烟囱</label>
      </PanelSection>}
    </>
  }

  function renderTerrain() {
    const terrainTools = { terrain: '绘制地面', water: '绘制水域/溪流', road: '绘制道路',
      bridge: doc.packId === 'cyberpunk-industrial' ? '架设钢桥' : '架设木桥' }
    return <>
      <PanelSection title="地形工具">
        <Segmented label="地形工具" choices={terrainTools} value={tool} onChange={chooseTool} />
        <SelectField label="地面材质" choices={terrainMaterials} value={terrainMaterial} onChange={setTerrainMaterial} />
        <SelectField label="道路材质" choices={roadMaterials} value={roadMaterial} onChange={setRoadMaterial} />
        <SelectField label="道路与桥梁宽度" choices={pathWidths} value={pathWidth} onChange={setPathWidth} />
      </PanelSection>
      {(selectedPath || selectedArea) && <PanelSection title={selectedPath ? '所选道路或桥梁' : '所选地形'}>
        <DeleteButton onClick={() => apply(() => selectedPath ? store.deletePath(selectedPath.id) : store.deleteTerrainArea(selectedArea!.id))} />
      </PanelSection>}
    </>
  }

  function renderPropInspector(prop: PropV2) {
    const url = thumbnail?.key === thumbKey ? thumbnail.url : undefined
    return <PanelSection title="所选物件">
      <div className="sw-prop-inspector">
        {show3D && url && <img className="sw-prop-thumbnail" src={url} alt="物件俯视预览" />}
        <NameInput label="物件名称" value={prop.name} onRename={name => apply(() => store.updateProp(prop.id, { name }))} />
      </div>
      <SelectField label="类别" choices={propCategories} value={prop.category}
        onChange={category => apply(() => store.updateProp(prop.id, { category }))} />
      <div className="sw-adjustment">
        <span>旋转 <b>{prop.rotationDeg.toLocaleString()}°</b></span>
        <div className="sw-actions">
          <button className="sw-button" type="button" onClick={() => store.updateProp(prop.id, { rotationDeg: ((prop.rotationDeg - 15) % 360 + 360) % 360 })}>−15°</button>
          <button className="sw-button" type="button" onClick={() => store.updateProp(prop.id, { rotationDeg: ((prop.rotationDeg + 15) % 360 + 360) % 360 })}>+15°</button>
        </div>
      </div>
      <div className="sw-adjustment">
        <span>高度 <b>{prop.elevationMm.toLocaleString()} mm</b></span>
        <div className="sw-actions">
          <button className="sw-button" type="button" onClick={() => store.updateProp(prop.id, { elevationMm: prop.elevationMm - 100 })}>−100 mm</button>
          <button className="sw-button" type="button" onClick={() => store.updateProp(prop.id, { elevationMm: prop.elevationMm + 100 })}>+100 mm</button>
        </div>
      </div>
      <SelectField label="缩放" choices={propScales} value={String(prop.scale ?? 1)}
        onChange={scale => store.updateProp(prop.id, { scale: Number(scale) })} />
      <div className="sw-actions">
        <button className="sw-button" type="button" onClick={() => selectNew('prop', apply(() => store.duplicateProp(prop.id)))}>复制</button>
        <DeleteButton onClick={() => apply(() => store.deleteProp(prop.id))} />
      </div>
    </PanelSection>
  }

  function renderProps() {
    return <>
      {selectedProp && renderPropInspector(selectedProp)}
      <PanelSection title="物件目录">
        {show2D && tool === 'prop' && <button type="button" className="sw-button" onClick={() => chooseTool('select')}>选择/移动</button>}
        <input type="search" aria-label="搜索物件" placeholder="搜索物件" value={propSearch} onChange={event => setPropSearch(event.currentTarget.value)} />
        <Segmented label="物件分组" choices={propGroups} value={propGroup} onChange={setPropGroup} />
        {stamp && viewMode === '3d' && <button type="button" className="sw-button sw-button-primary" onClick={() => placeAtCenter(catalogProp(stamp))}>
          <Plus size={15} aria-hidden="true" /> 放到中心 · {stamp.label}
        </button>}
        <div className="sw-catalog">
          {catalog.map(item => <button type="button" className="sw-catalog-item" key={item.category}
            aria-pressed={tool === 'prop' && stamp?.category === item.category} title={PROP_GROUP_LABELS[item.group]}
            onClick={() => { setStamp(item); setTool('prop') }}>
            <Box size={14} aria-hidden="true" /> <span>{item.label}</span>
          </button>)}
        </div>
        {!catalog.length && <p className="sw-muted">没有匹配的物件</p>}
      </PanelSection>
      <PanelSection title="导入本地物件">
        <div className="sw-actions">
          <button type="button" className="sw-button" disabled={importing} onClick={() => modelInput.current?.click()}>
            <Upload size={14} aria-hidden="true" /> 导入 GLB
          </button>
          <button type="button" className="sw-button" disabled={importing} onClick={() => imageInput.current?.click()}>
            <Upload size={14} aria-hidden="true" /> 导入 PNG / WebP
          </button>
        </div>
        <input ref={modelInput} type="file" accept=".glb,model/gltf-binary" hidden onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void importProp(file, 'model')
        }} />
        <input ref={imageInput} type="file" accept="image/png,image/webp" hidden onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void importProp(file, 'image')
        }} />
        {importing && <p className="sw-muted" role="status">正在读取素材…</p>}
      </PanelSection>
    </>
  }

  function renderAtmosphere() {
    return <>
      <PanelSection title="主题包">
        <SelectField label="地图主题" choices={packs} value={doc.packId} onChange={packId => store.setPackId(packId)} />
      </PanelSection>
      <PanelSection title="画面">
        <div className="sw-field"><span>2D / 3D 画风</span><Segmented label="画风" choices={artStyles}
          value={doc.environment.artStyle2D} onChange={artStyle2D => atmosphere({ artStyle2D })} /></div>
        <div className="sw-field"><span>3D 地表模式</span><Segmented label="3D 地表模式" choices={surfaceModes}
          value={surfaceMode} onChange={setSurfaceMode} /></div>
        <div className="sw-field"><span>3D 镜头</span><Segmented label="3D 镜头预设" choices={cameras} value={camera}
          onChange={next => {
            if (next === camera) runtime?.engine.setCameraPreset(next)
            setCamera(next)
            if (!show3D) setViewMode('split')
          }} /></div>
      </PanelSection>
      <PanelSection title="时间与天气">
        <Segmented label="时段" choices={times} value={doc.environment.timeOfDay} onChange={changeTime} />
        <Segmented label="天气" choices={weather} value={doc.environment.weather} onChange={kind => atmosphere({ weather: kind })} />
      </PanelSection>
      <PanelSection title="光源">
        <button type="button" className="sw-button" aria-pressed={tool === 'light'} onClick={() => chooseTool('light')}>添加独立光源</button>
        {selectedLight && <DeleteButton onClick={() => apply(() => store.deleteLight(selectedLight.id))} />}
      </PanelSection>
    </>
  }

  function renderPrivacy() {
    const secretRooms = view.rooms.filter(room => room.visibility === 'gm')
    const secretOpenings = view.walls.flatMap(wall => wall.openings.filter(opening => opening.secret).map(opening => ({ wall, opening })))
    const masks = doc.privacyMasks.filter(mask => mask.floorId === activeFloor.id)
    const none = !secretRooms.length && !secretOpenings.length && !masks.length && !view.notes.length
    return <>
      <PanelSection title="玩家所见">
        <p className="sw-muted">玩家画布和玩家导出会先过滤秘密房间、未揭示的暗门和主持人注记，再绘制地图。玩家遮罩会覆盖指定区域。</p>
        <label className="sw-check"><input type="checkbox" checked={showClearance} onChange={event => setShowClearance(event.currentTarget.checked)} /> 显示净宽提示</label>
      </PanelSection>
      <PanelSection title="遮罩与注记">
        <Segmented label="保密工具" choices={{ mask: '绘制玩家遮罩', note: '添加注记' }} value={tool} onChange={chooseTool} />
        <SelectField label="注记可见性" choices={noteVisibility} value={noteScope} onChange={setNoteScope} />
        <input aria-label="注记内容" value={noteText} onChange={event => setNoteText(event.currentTarget.value)} placeholder="注记内容" />
      </PanelSection>
      <PanelSection title="当前楼层的保密内容">
        {none && <p className="sw-muted">暂无秘密房间、暗门、遮罩或注记</p>}
        {secretRooms.map(room => <div className="sw-privacy-row" key={room.id}>
          <span>秘密房间 · {room.name}</span>
          <button type="button" className="sw-button" onClick={() => store.updateRoom(room.id, { visibility: 'public' })}>公开</button>
          <DeleteButton onClick={() => apply(() => store.deleteRoom(room.id))} />
        </div>)}
        {secretOpenings.map(({ wall, opening }) => <div className="sw-privacy-row" key={opening.id}>
          <span>{opening.kind === 'door' ? '暗门' : '秘密窗'} · {opening.revealed ? '已揭示' : '隐藏'}</span>
          <button type="button" className="sw-button" onClick={() => store.updateOpening(wall.id, opening.id, { revealed: !opening.revealed })}>
            {opening.revealed ? '隐藏' : '揭示'}
          </button>
          <DeleteButton onClick={() => apply(() => store.deleteOpening(wall.id, opening.id))} />
        </div>)}
        {masks.map((mask, index) => <div className="sw-privacy-row" key={mask.id}>
          <span>遮罩区 {index + 1}</span>
          <DeleteButton onClick={() => apply(() => store.deletePrivacyMask(mask.id))} />
        </div>)}
        {view.notes.map(note => <div className="sw-privacy-row" key={note.id}>
          <span title={note.text}>{note.title || note.text}</span>
          <button type="button" className="sw-button" onClick={() => store.updateNote(note.id, { visibility: note.visibility === 'gm' ? 'public' : 'gm' })}>
            {note.visibility === 'gm' ? '公开' : '设为私密'}
          </button>
          <DeleteButton onClick={() => apply(() => store.deleteNote(note.id))} />
        </div>)}
      </PanelSection>
    </>
  }

  const renderPanel = { build: renderBuild, terrain: renderTerrain, props: renderProps, atmosphere: renderAtmosphere, privacy: renderPrivacy }

  return <main className="sw-workspace" data-view={viewMode} data-drawer={drawerOpen}>
    <div className="sw-viewport" aria-label="场景画布">
      {show2D && <section className="sw-viewport-pane sw-viewport-2d" aria-label={isGM ? '2D 战术编辑' : '2D 玩家视图'}>
        <canvas key={audience} ref={canvas} className="sw-canvas2d" data-tool={isGM ? tool : 'select'}
          aria-label={isGM ? '编辑战术地图' : '玩家战术地图'} onPointerDownCapture={bootDrag}
          onPointerMove={updateDrag} onPointerUpCapture={stopDrag} onPointerCancel={stopDrag} onLostPointerCapture={stopDrag} />
        {viewMode === 'split' && <span className="sw-pane-label">{isGM ? '2D 战术编辑' : '2D 玩家视图'}</span>}
      </section>}
      {show3D && <section className="sw-viewport-pane sw-viewport-3d" aria-label="Three.js 3D 实时同步">
        <div className="sw-three-host" ref={threeHost} onPointerDownCapture={beginThreeDrag} onPointerMove={updateThreeDrag}
          onPointerUp={event => { updateThreeDrag(event); stopThreeDrag(event, true) }}
          onPointerCancel={event => stopThreeDrag(event)} onLostPointerCapture={event => stopThreeDrag(event)} />
        {viewMode === 'split' && <span className="sw-pane-label">Three.js 3D 实时同步</span>}
        {threeError ? <div className="sw-canvas-message" role="alert">
          <strong>3D 视图暂时不可用</strong><p>{threeError}</p>
          <button className="sw-button" type="button" onClick={() => setThreeAttempt(attempt => attempt + 1)}>重试 3D</button>
        </div> : !runtime && <div className="sw-canvas-message" role="status">正在准备 3D 沙盘…</div>}
      </section>}
    </div>

    <header ref={toolbar} className="sw-workspace-toolbar" aria-label="编辑器工具栏">
      <button type="button" className="sw-button" onClick={onHome}><Home size={15} aria-hidden="true" /> 首页</button>
      <div className="sw-project-title">
        {isGM ? <NameInput className="sw-project-name" label="工程名称" value={doc.name} onRename={name => apply(() => store.setName(name))} />
          : <span className="sw-project-name sw-player-name">玩家地图</span>}
        {saveStatus.kind === 'error' ? <button type="button" className="sw-save-status sw-save-error" onClick={onRetrySave}>重试保存</button>
          : <span className="sw-save-status" role="status" data-saved={saveStatus.kind === 'saved'}>{saveStatus.kind === 'saved' ? '已保存' : '保存中…'}</span>}
      </div>
      <Segmented label="视图模式" choices={viewModes} value={viewMode} onChange={setViewMode} />
      {show3D && <Segmented label="屋顶视图" choices={roofModes} value={roofMode} onChange={setRoofMode} />}
      <Segmented label="受众" choices={audiences} value={audience} onChange={changeAudience} />
      <div className="sw-toolbar-actions">
        <button type="button" className="sw-icon-button" title="撤销（Ctrl+Z）" aria-label="撤销" disabled={!isGM || !store.canUndo()}
          onClick={() => store.undo()}><Undo2 size={16} aria-hidden="true" /></button>
        <button type="button" className="sw-icon-button" title="重做（Ctrl+Y / Ctrl+Shift+Z）" aria-label="重做" disabled={!isGM || !store.canRedo()}
          onClick={() => store.redo()}><Redo2 size={16} aria-hidden="true" /></button>
        <button type="button" className="sw-button" disabled={!isGM} onClick={() => setModal('blueprint')}><FileCode2 size={15} aria-hidden="true" /> 蓝图</button>
        <button type="button" className="sw-button" onClick={() => setModal('export')}><Download size={15} aria-hidden="true" /> 导出</button>
        <button type="button" className="sw-button" aria-expanded={drawerOpen} aria-controls={controlsId}
          onClick={() => setDrawerOpen(open => !open)}><PanelRight size={15} aria-hidden="true" /> 面板</button>
      </div>
    </header>

    {drawerOpen && <aside className="sw-drawer" id={controlsId} aria-label="编辑面板">
      {isGM ? <>
        <nav className="sw-drawer-tabs" aria-label="编辑类别">
          {entries(tabs).map(([key, label]) => <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}>{label}</button>)}
        </nav>
        <div className="sw-drawer-body">{renderPanel[tab]()}</div>
      </> : <div className="sw-drawer-body sw-player-panel"><strong>玩家预览</strong><p className="sw-muted">当前显示玩家可见的地图。切回主持人视角继续编辑。</p></div>}
    </aside>}

    <div className="sw-workspace-footer">
      <div className="sw-floor-controls" aria-label="楼层">
        {[...doc.floors].sort((a, b) => a.index - b.index).map(floor => <button key={floor.id} type="button"
          aria-pressed={activeFloor.id === floor.id} title={isGM ? floor.name : floorLabel(floor.index)} onClick={() => changeFloor(floor.id)}>{floorLabel(floor.index)}</button>)}
        {isGM && <button type="button" onClick={addFloor}><Plus size={14} aria-hidden="true" /> 新增楼层</button>}
      </div>
      <div className="sw-telemetry">
        <span className="sw-map-counts">房间 {view.rooms.length} · 物件 {view.props.length}</span>
        <button type="button" aria-pressed={showClearance} title="显示净宽提示" onClick={() => setShowClearance(value => !value)}>
          净宽提示{showClearance && clearance.length > 0 ? ` ${clearance.length}` : ''}
        </button>
        <span className="sw-key-guide" title="1 2D · 2 分屏 · 3 3D">视角键 1 / 2 / 3</span>
        {show2D && <div className="sw-zoom-controls" role="group" aria-label="2D 视口">
          <button type="button" aria-label="缩小" onClick={() => editor.current?.zoomBy(1 / 1.2)}><Minus size={14} aria-hidden="true" /></button>
          <button type="button" aria-label="适应画布" onClick={() => editor.current?.fitToView()}>适应</button>
          <button type="button" aria-label="放大" onClick={() => editor.current?.zoomBy(1.2)}><Plus size={14} aria-hidden="true" /></button>
          <button type="button" aria-pressed={showGrid} onClick={() => setShowGrid(value => !value)}>网格</button>
        </div>}
      </div>
      {show2D && isGM && <p className="sw-tool-hint">{toolHints[tool]} · 空格拖动平移</p>}
      {show3D && isGM && selectedProp && <p className="sw-tool-hint">3D 中按住 Shift 拖动所选物件</p>}
    </div>

    {(editError || saveStatus.kind === 'error') && <div className="sw-workspace-alert sw-error-banner" role="alert">
      <span>{saveStatus.kind === 'error' ? `保存失败 · ${saveStatus.message}` : editError}</span>
      {editError && saveStatus.kind !== 'error' && <button className="sw-button" type="button" onClick={() => setEditError(null)}>关闭</button>}
    </div>}

    {modal && <Suspense fallback={<div className="sw-canvas-message sw-modal-loading" role="status">正在打开…</div>}>
      {modal === 'blueprint' ? <StudioBlueprintModal open doc={doc} onClose={() => setModal(null)} onApplyBlueprint={applyBlueprint} />
        : <StudioExportModal open doc={doc} activeFloorId={activeFloor.id} defaultAudience={audience}
        onClose={() => setModal(null)} onCapture3DPng={capturePng} onExportGlb={exportView => exportGlb(exportView, surfaceMode)} />}
    </Suspense>}
  </main>
}
