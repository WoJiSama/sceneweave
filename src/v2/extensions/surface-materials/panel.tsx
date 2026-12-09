import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ARCHIVE_LIMITS, inspectImageBytes, type WorldViewV2 } from '@sceneweave/core'
import {
  GRASS_STYLE_RECIPES, GRASS_STYLES, ROAD_STYLE_RECIPES, ROAD_STYLES, SURFACE_SLOT_LABELS, SURFACE_SLOTS,
  type GrassStyle, type RoadStyle, type SurfaceMaterialOverride, type SurfaceMaterialsState, type SurfaceSlot,
} from './model.js'

interface SurfaceMaterialsPanelContext {
  view: WorldViewV2
  state: SurfaceMaterialsState | undefined
  setState(data: unknown): boolean
  patchState<TWire = SurfaceMaterialsState>(updater: (current: TWire | undefined) => TWire | undefined): boolean
}

async function readSurfaceTexture(file: File): Promise<string> {
  if (file.size > ARCHIVE_LIMITS.imageBytes) throw new Error('请选择 20 MiB 以内的贴图。')
  const buffer = await file.arrayBuffer()
  const { mimeType } = inspectImageBytes(new Uint8Array(buffer), false)
  const blob = new Blob([buffer], { type: mimeType })
  const bitmap = await createImageBitmap(blob)
  bitmap.close()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    const fail = () => reject(new Error('无法读取贴图。'))
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : fail()
    reader.onerror = fail
    reader.onabort = fail
    reader.readAsDataURL(blob)
  })
}

export function SurfaceMaterialsPanel({ view, state, setState, patchState }: SurfaceMaterialsPanelContext) {
  const heading = useId()
  const fileInput = useRef<HTMLInputElement>(null)
  const fileSlot = useRef<SurfaceSlot | null>(null)
  const pending = useRef<{ slot: SurfaceSlot } | null>(null)
  const [uploading, setUploading] = useState<SurfaceSlot | null>(null)
  const [error, setError] = useState('')
  const disabled = view.audience !== 'gm'
  const grassStyle = state?.grassStyle ?? 'auto'
  const roadStyle = state?.roadStyle ?? 'auto'
  const hasOverrides = grassStyle !== 'auto' || roadStyle !== 'auto' || Object.keys(state?.slots ?? {}).length > 0

  useLayoutEffect(() => () => { pending.current = null }, [])

  function patchSlot(slot: SurfaceSlot, changes: SurfaceMaterialOverride) {
    patchState<Partial<SurfaceMaterialsState>>(current => ({
      ...current,
      slots: { ...current?.slots, [slot]: { ...current?.slots?.[slot], ...changes } },
    }))
  }

  function cancelUpload(slot?: SurfaceSlot) {
    if (!pending.current || (slot !== undefined && pending.current.slot !== slot)) return
    pending.current = null
    setUploading(null)
  }

  function restoreSlot(slot: SurfaceSlot) {
    cancelUpload(slot)
    setError('')
    patchState<Partial<SurfaceMaterialsState>>(current => {
      if (!current?.slots?.[slot]) return current
      const slots = { ...current.slots }
      delete slots[slot]
      return { ...current, slots }
    })
  }

  async function importTexture(slot: SurfaceSlot, file: File) {
    if (disabled || pending.current) return
    const request = { slot }
    pending.current = request
    setUploading(slot)
    setError('')
    try {
      const textureDataUrl = await readSurfaceTexture(file)
      if (pending.current === request) patchSlot(slot, { textureDataUrl })
    } catch (cause) {
      if (pending.current === request) setError(cause instanceof Error ? cause.message : '无法读取贴图。')
    } finally {
      if (pending.current === request) cancelUpload(slot)
    }
  }

  return <section className="sw-panel-section" aria-labelledby={heading}>
    <h3 id={heading}>地表换肤与材质槽位</h3>
    <fieldset className="sw-locked-fields" disabled={disabled}>
      <label className="sw-field"><span>草坡地表预设</span>
        <select value={grassStyle} onChange={event => {
          const next = event.currentTarget.value as GrassStyle
          patchState<Partial<SurfaceMaterialsState>>(current => ({ ...current, grassStyle: next }))
        }}>
          {GRASS_STYLES.map(style => <option key={style} value={style}>{GRASS_STYLE_RECIPES[style].label}</option>)}
        </select>
      </label>
      <label className="sw-field"><span>道路路面预设</span>
        <select value={roadStyle} onChange={event => {
          const next = event.currentTarget.value as RoadStyle
          patchState<Partial<SurfaceMaterialsState>>(current => ({ ...current, roadStyle: next }))
        }}>
          {ROAD_STYLES.map(style => <option key={style} value={style}>{ROAD_STYLE_RECIPES[style].label}</option>)}
        </select>
      </label>
      <ul className="sw-manager-list">
        {SURFACE_SLOTS.map(slot => {
          const custom = state?.slots[slot]
          const label = SURFACE_SLOT_LABELS[slot]
          const presetTint = slot === 'ground' ? GRASS_STYLE_RECIPES[grassStyle].tint : slot === 'road' ? ROAD_STYLE_RECIPES[roadStyle].tint : undefined
          return <li key={slot}>
            <span className="sw-item-info">{label}</span>
            <input type="color" aria-label={label + '颜色'} value={custom?.color ?? presetTint ?? '#ffffff'}
              style={{ flex: 'none', width: 34, height: 28, padding: 2 }}
              onChange={event => patchSlot(slot, { color: event.currentTarget.value })} />
            <button type="button" className="sw-button" aria-label={label + '替换贴图'} disabled={uploading !== null}
              onClick={() => { fileSlot.current = slot; fileInput.current?.click() }}>替换贴图</button>
            <button type="button" className="sw-button" aria-label={label + '还原'} disabled={!custom && uploading !== slot}
              onClick={() => restoreSlot(slot)}>还原</button>
          </li>
        })}
      </ul>
      <input ref={fileInput} type="file" hidden aria-label="材质贴图文件" accept="image/png,image/jpeg,image/webp"
        onChange={event => {
          const file = event.currentTarget.files?.[0]
          const slot = fileSlot.current
          event.currentTarget.value = ''
          fileSlot.current = null
          if (file && slot) void importTexture(slot, file)
        }} />
      <button type="button" className="sw-button" disabled={!hasOverrides && uploading === null} onClick={() => {
        cancelUpload()
        setError('')
        setState(undefined)
      }}>全部还原材质</button>
      {uploading && <p className="sw-muted" role="status">正在读取{SURFACE_SLOT_LABELS[uploading]}贴图…</p>}
      {error && <p className="sw-error-banner" role="alert">{error}</p>}
    </fieldset>
  </section>
}
