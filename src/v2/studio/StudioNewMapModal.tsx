import { Grid2X2, Image, Layers, LockKeyhole, X } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { createBlankWorld, getMapStylePreset, getTacticalGrid, MAP_STYLE_PRESETS, mapLengthToMm, measureGridBounds, type ArtStyle2D, type FlagshipMapStyleId, type TacticalGridV2 } from '@sceneweave/core'
import { formatLength, formatSize, GridSizeField, UnitField, unitLabels } from './MapUnits.js'
import { StudioShowcases } from './StudioHome.js'
import type { ShowcaseGroup, ShowcaseProgress } from './studio-showcases.js'
import { StudioHomeStatus, type HomeActionError } from './studio-home-ui.js'
import type { BlankMapSize, BlankStarterKey, StarterShowcaseKey, StudioNewMapEntry } from './studio-types.js'
import type { CreationThemeId } from './pack-registry.js'
import type { UnderlayGridSuggestion } from './underlay-grid.js'
import { prepareUnderlayMap, readUnderlayImage, type UnderlayImage, type UnderlayMapDraft } from './underlay-import.js'
import { innPlan } from './inn-practice.js'
import './studio-new-map.css'

const defaultUnderlayBounds = createBlankWorld({ theme: 'indoor' }).floors[0].boundsMm
const innSize = { widthMm: 12000, heightMm: 8000, grid: getTacticalGrid({}) }

// Omit the dimension lines outside the 12 × 8 m plan. Save actual PNG bytes just like a local reference.
async function innReference() {
  const image = document.createElement('img')
  image.src = innPlan
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = 1152
  canvas.height = 768
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法绘制示范底图')
  ctx.drawImage(image, 68, 48, 576, 384, 0, 0, canvas.width, canvas.height)
  const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!png) throw new Error('无法生成示范底图')
  const source = await readUnderlayImage(new File([png], 'inn.png', { type: 'image/png' }))
  const draft = prepareUnderlayMap(source, defaultUnderlayBounds, innSize.grid, innSize.widthMm)
  if (!draft) throw new Error('示范底图尺寸无效')
  return draft
}

interface StudioNewMapModalProps {
  entry?: StudioNewMapEntry
  busyLabel: string | null
  download: ShowcaseProgress | null
  error: HomeActionError | null
  onClose: () => void
  onCreateBlank: (theme: BlankStarterKey, size: BlankMapSize, packId: CreationThemeId, artStyle2D?: ArtStyle2D) => void
  onCreateFromUnderlay: (draft: UnderlayMapDraft) => void
  onStartInn: (size: typeof innSize, draft?: UnderlayMapDraft) => void
  onOpenShowcase: (key: StarterShowcaseKey, startIn3D?: boolean) => void
}

function readSizeMm(value: string, grid: TacticalGridV2, fallback: number) {
  if (!value) return fallback
  try {
    const length = mapLengthToMm(Number(value), grid.unit, grid.sizeMm)
    return Number.isSafeInteger(length) && length > 0 ? length : null
  } catch { return null }
}

interface UnderlayGridChoice {
  columns: string
  originPx: UnderlayGridSuggestion['originPx']
  alignedAspectRatio?: number
}

function UnderlayGridOption({ label, image, draft, checked, onSelect }: {
  label: string
  image: UnderlayImage
  draft: UnderlayMapDraft | null
  checked: boolean
  onSelect: () => void
}) {
  const descriptionId = useId()
  const bounds = draft && { x: 0, y: 0, width: draft.size.widthMm, height: draft.size.heightMm }
  const measurement = draft && bounds && measureGridBounds(bounds, draft.size.grid)
  const frame = measurement?.paddedBoundsMm ?? bounds
  const imageBounds = draft?.underlay.boundsMm
  const scale = frame && Math.min(118 / frame.width, 60 / frame.height)

  return <label className="sw-new-map-grid-option">
    <span><input type="radio" name="underlay-grid-origin" checked={checked} onChange={onSelect}
      aria-label={label} aria-describedby={descriptionId} />{label}</span>
    {draft && measurement && frame && imageBounds && scale ? <>
      <span className="sw-new-map-grid-thumbnail" aria-hidden="true">
        <span style={{ width: frame.width * scale, height: frame.height * scale }}>
          <img src={image.asset.dataUrl} alt="" style={{
            left: -frame.x * scale, top: -frame.y * scale,
            width: imageBounds.width * scale, height: imageBounds.height * scale,
          }} />
        </span>
      </span>
      <span id={descriptionId} className="sw-muted sw-new-map-grid-count">
        <span>整格 {measurement.columns} × {measurement.rows} 格</span>
        <span>补齐后 {formatSize(frame.width, frame.height, draft.size.grid, 'cell')}</span>
      </span>
    </> : <span id={descriptionId} className="sw-muted">请输入有效的格数和原点。</span>}
  </label>
}

function UnderlayGridFields({ suggestion, image, grid, disabled, onApply }: {
  suggestion: UnderlayGridSuggestion
  image: UnderlayImage
  grid: TacticalGridV2
  disabled: boolean
  onApply: (choice: UnderlayGridChoice) => void
}) {
  const display = (value: number) => String(Number(value.toFixed(4)))
  const [columns, setColumns] = useState(() => display(suggestion.columns))
  const [originX, setOriginX] = useState(() => display(suggestion.originPx.x))
  const [originY, setOriginY] = useState(() => display(suggestion.originPx.y))
  const [alignEdges, setAlignEdges] = useState(true)
  const { columns: edgeColumns, rows: edgeRows } = suggestion.edgeAlignment
  const alignedColumns = display(edgeColumns ?? suggestion.columns)
  const measured: UnderlayGridChoice = { columns, originPx: { x: Number(originX), y: Number(originY) } }
  const aligned: UnderlayGridChoice = {
    columns: alignedColumns,
    originPx: {
      x: edgeColumns === null ? Number(display(suggestion.originPx.x)) : 0,
      y: edgeRows === null ? Number(display(suggestion.originPx.y)) : 0,
    },
    alignedAspectRatio: edgeRows === null ? undefined : edgeRows / Number(alignedColumns),
  }

  function preview(choice: UnderlayGridChoice) {
    const cellGrid = { ...grid, unit: 'cell' } as const
    const widthMm = readSizeMm(choice.columns, cellGrid, 0)
    return widthMm ? prepareUnderlayMap(image, defaultUnderlayBounds, cellGrid, widthMm, choice.originPx, choice.alignedAspectRatio) : null
  }

  const measuredDraft = originX !== '' && originY !== '' ? preview(measured) : null
  const alignedDraft = edgeColumns !== null || edgeRows !== null ? preview(aligned) : null
  const chosen = alignEdges && alignedDraft ? aligned : measured
  const chosenDraft = alignEdges && alignedDraft ? alignedDraft : measuredDraft

  return <div className="sw-new-map-detected-grid">
    <label className="sw-field"><span>建议横向格数</span>
      <input type="number" min="0" step="any" disabled={disabled} value={columns} onChange={event => {
        setColumns(event.currentTarget.value)
        setAlignEdges(false)
      }} />
    </label>
    <label className="sw-field"><span>原点 X（像素）</span>
      <input type="number" min="0" max={image.width} step="any" disabled={disabled} value={originX} onChange={event => {
        setOriginX(event.currentTarget.value)
        setAlignEdges(false)
      }} />
    </label>
    <label className="sw-field"><span>原点 Y（像素）</span>
      <input type="number" min="0" max={image.height} step="any" disabled={disabled} value={originY} onChange={event => {
        setOriginY(event.currentTarget.value)
        setAlignEdges(false)
      }} />
    </label>
    {alignedDraft && <fieldset className="sw-new-map-grid-options" aria-label="网格原点方案" disabled={disabled}>
      <UnderlayGridOption label="对齐图片边缘" image={image} draft={alignedDraft} checked={alignEdges} onSelect={() => setAlignEdges(true)} />
      <UnderlayGridOption label="保留偏移" image={image} draft={measuredDraft} checked={!alignEdges} onSelect={() => setAlignEdges(false)} />
      <p className="sw-muted">上方可以修改识别值，预览中的留白对应导出补齐范围。</p>
    </fieldset>}
    <button type="button" className="sw-button sw-new-map-apply-grid" disabled={disabled || !chosenDraft} onClick={() => onApply(chosen)}>采用建议</button>
  </div>
}

function UnderlayMapForm({ image, fileName, disabled, onReplace, onCreate }: {
  image: UnderlayImage
  fileName: string
  disabled: boolean
  onReplace: () => void
  onCreate: StudioNewMapModalProps['onCreateFromUnderlay']
}) {
  const previewImage = useRef<HTMLImageElement>(null)
  const [grid, setGrid] = useState(() => getTacticalGrid({}))
  const [width, setWidth] = useState('')
  const [detecting, setDetecting] = useState(false)
  const [suggestion, setSuggestion] = useState<UnderlayGridSuggestion | null | undefined>(undefined)
  const [originPx, setOriginPx] = useState<UnderlayGridSuggestion['originPx'] | null>(null)
  const [alignedAspectRatio, setAlignedAspectRatio] = useState<number>()
  const knownWidthMm = readSizeMm(width, grid, 0)
  const draft = knownWidthMm === null ? null
    : prepareUnderlayMap(image, defaultUnderlayBounds, grid, knownWidthMm || undefined, originPx ?? undefined, alignedAspectRatio)

  function changeUnit(unit: TacticalGridV2['unit']) {
    if (knownWidthMm) setWidth(formatLength(knownWidthMm, unit, grid.sizeMm, 12))
    setGrid({ ...grid, unit })
  }

  async function detectGrid() {
    const target = previewImage.current
    if (!target || detecting || disabled) return
    setDetecting(true)
    setSuggestion(undefined)
    try {
      const { detectGridFromImage } = await import('./underlay-grid.js')
      setSuggestion(await detectGridFromImage(target))
    } catch {
      setSuggestion(null)
    } finally {
      setDetecting(false)
    }
  }

  return <div className="sw-new-map-form sw-new-map-underlay">
    <figure>
      <div className="sw-new-map-underlay-preview"><img ref={previewImage} src={image.asset.dataUrl} alt="底图预览" /></div>
      <figcaption>
        <div className="sw-new-map-file">
          <strong title={fileName}>{fileName}</strong>
          <span>{image.width} × {image.height} 像素</span>
        </div>
        <button type="button" className="sw-button" onClick={onReplace} disabled={disabled}>更换底图</button>
      </figcaption>
    </figure>
    <form className="sw-new-map-underlay-fields" id="sw-new-map-underlay-form" onSubmit={event => {
      event.preventDefault()
      if (draft && !disabled) onCreate(draft)
    }}>
      <p className="sw-muted">填写已知的整张底图宽度，地图边界会贴齐图片。</p>
      <label className="sw-field">
        <span>底图宽度（{unitLabels[grid.unit]}）</span>
        <input type="number" disabled={disabled} min="0.000000000001" step="any" placeholder="留空自动适配"
          value={width} onChange={event => {
            const value = event.currentTarget.value
            setWidth(value)
            setAlignedAspectRatio(undefined)
            if (value === '') setOriginPx(null)
          }} />
      </label>
      <UnitField label="宽度单位" value={grid.unit} disabled={disabled} onChange={changeUnit} />
      <GridSizeField sizeMm={grid.sizeMm} disabled={disabled} onChange={sizeMm => setGrid({ ...grid, sizeMm })} />
    </form>
    <div className="sw-new-map-grid-detection">
      <div className="sw-new-map-detection-action">
        <button type="button" className="sw-button" disabled={disabled || detecting} onClick={() => void detectGrid()}>
          <Grid2X2 size={15} aria-hidden="true" />识别图中方格
        </button>
        <span className="sw-muted" aria-live="polite">
          {detecting ? '正在识别…' : suggestion === null ? '方格辨识度不足。可填写已知宽度或使用默认适配。'
            : suggestion && `建议每格约 ${Number(suggestion.pixelsPerCell.toFixed(2))} 像素`}
        </span>
      </div>
      {suggestion && <UnderlayGridFields suggestion={suggestion} image={image}
        grid={grid} disabled={disabled} onApply={({ columns, originPx, alignedAspectRatio }) => {
          setGrid({ ...grid, unit: 'cell' })
          setWidth(columns)
          setOriginPx(originPx)
          setAlignedAspectRatio(alignedAspectRatio)
        }} />}
    </div>
    <output className="sw-new-map-size" aria-live="polite">
      {draft ? <>
        <span>{knownWidthMm ? '地图与底图' : '地图范围'} {formatSize(draft.size.widthMm, draft.size.heightMm, grid, 'm')}
          {' · '}{formatSize(draft.size.widthMm, draft.size.heightMm, grid, 'cell')}
          {grid.unit === 'ft' && ` · ${formatSize(draft.size.widthMm, draft.size.heightMm, grid, 'ft')}`}
        </span>
        {!knownWidthMm && <span>底图自动居中 {formatSize(draft.underlay.boundsMm.width, draft.underlay.boundsMm.height, grid, 'm')}</span>}
        {originPx && <span>网格原点 X {draft.size.grid.originMm.x / 1000} 米 · Y {draft.size.grid.originMm.y / 1000} 米</span>}
      </> : '请输入大于 0 的有效底图宽度。'}
    </output>
    <div className="sw-new-map-form-footer">
      <span className="sw-muted sw-new-map-privacy"><LockKeyhole size={15} aria-hidden="true" /> 底图仅主持人可见</span>
      <button type="submit" form="sw-new-map-underlay-form" className="sw-button sw-button-primary" disabled={disabled || !draft}>创建描图地图</button>
    </div>
  </div>
}

export default function StudioNewMapModal({
  entry, busyLabel, download, error, onClose, onCreateBlank, onCreateFromUnderlay, onOpenShowcase, onStartInn,
}: StudioNewMapModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [mode, setMode] = useState<'blank' | 'underlay' | 'template' | null>(entry?.kind === 'image' ? 'underlay' : null)
  const [category, setCategory] = useState<ShowcaseGroup>('精选')
  const [theme, setTheme] = useState<BlankStarterKey>('indoor')
  const [stylePresetId, setStylePresetId] = useState<FlagshipMapStyleId>(MAP_STYLE_PRESETS[0].id)
  const [grid, setGrid] = useState(() => getTacticalGrid({}))
  const [width, setWidth] = useState('')
  const [depth, setDepth] = useState('')
  const [reference, setReference] = useState<{ image: UnderlayImage; fileName: string } | null>(entry?.kind === 'image' ? entry.reference : null)
  const [readingImage, setReadingImage] = useState(false)
  const [imageError, setImageError] = useState<string | null>(null)
  const isBusy = Boolean(busyLabel)
  const disabled = isBusy || readingImage
  const status = busyLabel ?? (readingImage ? '正在读取底图…' : null)
  const visibleImageError = (mode === 'underlay' || !mode) && imageError
  const defaults = mode === 'blank' ? createBlankWorld({ theme }).floors[0].boundsMm : null
  const widthMm = readSizeMm(width, grid, defaults?.width ?? 0)
  const heightMm = readSizeMm(depth, grid, defaults?.height ?? 0)
  const placeholder = (mm: number) => formatLength(mm, grid.unit, grid.sizeMm, 6)

  function changeUnit(unit: TacticalGridV2['unit']) {
    // Convert from integer millimetres, never from the rounded preview.
    if (width && widthMm) setWidth(formatLength(widthMm, unit, grid.sizeMm, 12))
    if (depth && heightMm) setDepth(formatLength(heightMm, unit, grid.sizeMm, 12))
    setGrid({ ...grid, unit })
  }

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.showModal()
    return () => dialog.close()
  }, [])

  function dismiss() {
    if (isBusy) return
    dialogRef.current?.close()
    onClose()
  }

  async function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file || disabled) return
    setMode('underlay')
    setReadingImage(true)
    setImageError(null)
    try {
      setReference({ image: await readUnderlayImage(file), fileName: file.name })
    } catch (error) {
      setImageError(`无法读取底图 · ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setReadingImage(false)
    }
  }

  function submitBlank(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const preset = getMapStylePreset(stylePresetId)
    if (widthMm && heightMm) onCreateBlank(theme, { widthMm, heightMm, grid }, preset.packId, preset.artStyle2D)
  }

  async function startTrace() {
    setReadingImage(true)
    setImageError(null)
    try {
      const draft = await innReference()
      if (dialogRef.current?.open) onStartInn(innSize, draft)
    } catch (error) {
      setImageError(`无法读取示范底图 · ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setReadingImage(false)
    }
  }

  return (
    <dialog ref={dialogRef} className="sw-modal-backdrop sw-new-map" aria-labelledby="sw-new-map-title"
      onCancel={event => {
        // The nested file chooser also emits a bubbling cancel event.
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        dismiss()
      }}
      onClick={event => { if (event.target === event.currentTarget) dismiss() }}>
      <div className="sw-modal">
        <header className="sw-modal-header">
          <h2 id="sw-new-map-title">{entry?.kind === 'practice' ? '跟画旅店' : '新建地图'}</h2>
          <button type="button" className="sw-icon-button" aria-label="关闭" onClick={dismiss} disabled={isBusy}>
            <X size={19} aria-hidden="true" />
          </button>
        </header>
        <div className="sw-modal-body">
          {entry?.kind !== 'practice' && <div className="sw-new-map-modes">
            <button type="button" className="sw-button" disabled={disabled} aria-pressed={mode === 'blank'}
              aria-labelledby="sw-new-map-blank" aria-describedby="sw-new-map-blank-hint" onClick={() => setMode('blank')}>
              <Grid2X2 size={23} aria-hidden="true" />
              <strong id="sw-new-map-blank">空白地图</strong>
              <span id="sw-new-map-blank-hint">从空白画布开始</span>
            </button>
            <button type="button" className="sw-button" disabled={disabled} aria-pressed={mode === 'underlay'}
              aria-labelledby="sw-new-map-underlay" aria-describedby="sw-new-map-underlay-hint"
              onClick={() => { if (reference) setMode('underlay'); else fileInput.current?.click() }}>
              <Image size={23} aria-hidden="true" />
              <strong id="sw-new-map-underlay">从底图描图</strong>
              <span id="sw-new-map-underlay-hint">{reference ? '预览底图与设置比例' : '选择 PNG、JPG 或 WebP'}</span>
            </button>
            <input ref={fileInput} type="file" hidden accept="image/png,image/jpeg,image/webp"
              aria-label="选择底图" disabled={disabled} onChange={chooseFile} />
            <button type="button" className="sw-button" disabled={disabled} aria-pressed={mode === 'template'}
              aria-labelledby="sw-new-map-template" aria-describedby="sw-new-map-template-hint" onClick={() => setMode('template')}>
              <Layers size={23} aria-hidden="true" />
              <strong id="sw-new-map-template">使用模板</strong>
              <span id="sw-new-map-template-hint">复制示范场景来改造</span>
            </button>
          </div>}

          {!mode && <section className="sw-inn-start" aria-label="首次制图练习">
            <img src={innPlan} alt="河畔旅店一层平面图" />
            <div>
              <strong>跟着画 · 河畔旅店</strong>
              <p>12 × 8 米，一格 1 米。从相邻房间画到第一张玩家图。</p>
              <div className="sw-modal-actions">
                <button type="button" className="sw-button" disabled={disabled} onClick={() => onStartInn(innSize)}>从空白练习</button>
                <button type="button" className="sw-button" disabled={disabled} onClick={() => void startTrace()}>描示范底图</button>
              </div>
            </div>
          </section>}
          {defaults && (
            <form className="sw-new-map-form" onSubmit={submitBlank}>
              <div className="sw-style-preset-field">
                <span className="sw-style-preset-label">2D 地图风格</span>
                <div className="sw-style-preset-grid" role="radiogroup" aria-label="2D 地图风格"
                  onKeyDown={event => {
                    if (isBusy) return
                    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
                      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
                    if (!step) return
                    event.preventDefault()
                    const index = MAP_STYLE_PRESETS.findIndex(item => item.id === stylePresetId)
                    const next = MAP_STYLE_PRESETS[(index + step + MAP_STYLE_PRESETS.length) % MAP_STYLE_PRESETS.length]
                    setStylePresetId(next.id)
                    event.currentTarget.querySelector<HTMLButtonElement>(`[data-style-preset="${next.id}"]`)?.focus()
                  }}>
                  {MAP_STYLE_PRESETS.map(preset => {
                    const selected = stylePresetId === preset.id
                    return <button key={preset.id} type="button" role="radio" aria-checked={selected}
                      data-style-preset={preset.id} className="sw-style-preset-card" disabled={isBusy}
                      tabIndex={selected ? 0 : -1} onClick={() => setStylePresetId(preset.id)}>
                      <span className="sw-style-preset-swatches" aria-hidden="true">
                        {preset.swatches.map((color, idx) => <i key={idx} style={{ backgroundColor: color }} />)}
                      </span>
                      <strong>{preset.label}</strong>
                      <small>{preset.description}</small>
                    </button>
                  })}
                </div>
              </div>
              <label className="sw-field sw-new-map-scene-field">
                <span>场景</span>
                <select value={theme} disabled={isBusy} onChange={event => setTheme(event.currentTarget.value as BlankStarterKey)}>
                  <option value="indoor">室内建筑</option>
                  <option value="outdoor">野外地形</option>
                </select>
              </label>
              <UnitField label="输入单位" value={grid.unit} disabled={isBusy} onChange={changeUnit} />
              <GridSizeField sizeMm={grid.sizeMm} disabled={isBusy} onChange={sizeMm => setGrid({ ...grid, sizeMm })} />
              <label className="sw-field">
                <span>宽度（{unitLabels[grid.unit]}）</span>
                <input type="number" name="width" disabled={isBusy} min="0.000000000001" step="any"
                  value={width} placeholder={placeholder(defaults.width)} onChange={event => setWidth(event.currentTarget.value)} />
              </label>
              <label className="sw-field">
                <span>深度（{unitLabels[grid.unit]}）</span>
                <input type="number" name="depth" disabled={isBusy} min="0.000000000001" step="any"
                  value={depth} placeholder={placeholder(defaults.height)} onChange={event => setDepth(event.currentTarget.value)} />
              </label>
              <output className="sw-new-map-size" aria-live="polite">
                {widthMm && heightMm
                  ? (['cell', 'm', 'ft'] as const).map(unit => formatSize(widthMm, heightMm, grid, unit)).join('  ·  ')
                  : '请输入有效的正数，尺寸最小为 0.001 米。'}
              </output>
              <div className="sw-new-map-form-footer">
                <span className="sw-muted">留空使用默认尺寸。{theme === 'outdoor' && '野外默认启用草甸，可在「地形」中调整。'}</span>
                <button type="submit" className="sw-button sw-button-primary" disabled={isBusy}>创建地图</button>
              </div>
            </form>
          )}
          {mode === 'underlay' && reference && <UnderlayMapForm key={reference.image.asset.id} {...reference} disabled={disabled}
            onReplace={() => fileInput.current?.click()} onCreate={draft => { setImageError(null); onCreateFromUnderlay(draft) }} />}
          {mode === 'template' && <StudioShowcases disabled={isBusy} onOpenShowcase={onOpenShowcase}
            category={category} onChangeCategory={setCategory} />}
          {visibleImageError && <p className="sw-error-banner" role="alert">{visibleImageError}</p>}
          <StudioHomeStatus error={error} busyLabel={status} download={download} />
        </div>
      </div>
    </dialog>
  )
}
