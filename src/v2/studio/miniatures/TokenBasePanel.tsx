import { useEffect, useRef, useState } from 'react'
import { Circle, Star, Upload } from 'lucide-react'
import { editToken, MINIATURE_ID, TOKEN_BASE_THICKNESS_MM, tokenBaseFinishes, tokenBasePatterns, tokenBaseStyle } from '@sceneweave/core'
import type { EmbeddedAssetV2, TokenBaseFinish, TokenDesign, TokenBaseStyle, WorldStore } from '@sceneweave/core'
import type { miniatureBasePresets } from '@sceneweave/pack-miniatures'
import type { StoredMiniatureBase } from '@sceneweave/storage'
import { readBaseTexture, validateBaseTexture } from './base-texture.js'
import { TokenSlider } from './TokenControls.js'

type Edit = (draft: TokenDesign) => void
const shapes = [['round', '圆形'], ['square', '方形'], ['hex', '六边形'], ['none', '无底座']] as const
const patternNames: Record<TokenBaseStyle['pattern'], string> = {
  plain: '纯色', paving: '错缝石砖', planks: '木板', runes: '环形法阵', gravel: '砂砾', image: '自定义图片',
}
const finishNames: Record<TokenBaseFinish['kind'], string> = { worn: '自然磨旧', dusty: '干燥积尘', mossy: '潮湿苔痕' }
const texturePrefix = 'token-base-'

function changeFinish(design: TokenDesign, finish?: TokenBaseFinish) {
  if (finish) design.baseFinish = { ...finish }
  else delete design.baseFinish
}

interface BaseControls {
  design: TokenDesign
  edit(fn: Edit): void
  preview(patch: Partial<TokenDesign>): void
}

export function TokenBaseDimensions({ design, edit, preview }: BaseControls) {
  return <>
    <div className="tk-categories" role="group" aria-label="底座形状">
      {shapes.map(([shape, name]) => <button key={shape} aria-pressed={design.base === shape}
        onClick={() => edit(d => { d.base = shape })}>{name}</button>)}
    </div>
    <TokenSlider label={design.base === 'none' ? '启用底座时的宽度' : design.base === 'round' ? '底座直径' : '底座宽度'}
      value={design.footprintMm} min={250} max={6000} unit="mm"
      onPreview={value => preview({ footprintMm: Math.round(value) })} onCommit={value => edit(d => { d.footprintMm = Math.round(value) })} />
    <p className="tk-hint">模型大小由部件和姿势决定。战术占地在地图落子时设置。</p>
  </>
}

interface Props extends BaseControls {
  store: WorldStore
  presets: typeof miniatureBasePresets
  saved: StoredMiniatureBase[]
  save(entry: Omit<StoredMiniatureBase, 'id'>): Promise<void>
  onMessage(message: string, error?: unknown): void
}

export function TokenBasePanel({ store, design, edit, preview, presets, saved, save, onMessage }: Props) {
  const current = tokenBaseStyle(design)
  const finish = design.baseFinish
  const input = useRef<HTMLInputElement>(null)
  const mounted = useRef(false)
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  function changeStyle<K extends keyof TokenBaseStyle>(key: K, value: TokenBaseStyle[K]) {
    edit(d => { d.baseStyle = { ...tokenBaseStyle(d), [key]: value } })
  }

  function withTexture(texture: Omit<EmbeddedAssetV2, 'id'>, fn: (draft: TokenDesign, id: string) => void) {
    const before = store.getSnapshot()
    const design = before.extensions![MINIATURE_ID] as TokenDesign
    const previous = design.baseStyle?.textureAssetId
    const id = previous?.startsWith(texturePrefix) ? previous : texturePrefix + crypto.randomUUID()
    const next = editToken(design, draft => fn(draft, id))
    store.replaceDocument({ ...before, assets: { ...before.assets, [id]: { ...texture, id } }, extensions: { ...before.extensions, [MINIATURE_ID]: next } })
  }

  async function action(work: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    onMessage('')
    try { await work() } catch (error) { if (mounted.current) onMessage('', error) }
    finally {
      pending.current = false
      if (mounted.current) setBusy(false)
    }
  }

  function choosePreset(id: string) {
    const preset = presets.find(p => p.id === id)
    if (preset) {
      edit(d => {
        d.base = preset.shape
        changeFinish(d, preset.finish)
        const textureAssetId = d.baseStyle?.textureAssetId
        d.baseStyle = { ...preset.style, ...(textureAssetId && { textureAssetId }) }
      })
      onMessage('已应用' + preset.name)
      return
    }
    const entry = saved.find(p => p.id === id)
    if (!entry) return
    const texture = entry.texture
    const apply = (draft: TokenDesign, textureAssetId = draft.baseStyle?.textureAssetId) => {
      draft.base = entry.profile.shape
      draft.footprintMm = entry.profile.footprintMm
      draft.baseStyle = { ...entry.profile.style, ...(textureAssetId && { textureAssetId }) }
      changeFinish(draft, entry.profile.finish)
    }
    if (!texture) {
      edit(apply)
      onMessage('已应用' + entry.name)
    } else void action(async () => {
      await validateBaseTexture(texture)
      if (!mounted.current) return
      withTexture(texture, apply)
      onMessage('已应用' + entry.name)
    })
  }

  function importTexture(file: File) {
    void action(async () => {
      const texture = await readBaseTexture(file)
      if (!mounted.current) return
      withTexture(texture, (draft, id) => {
        draft.baseStyle = { ...tokenBaseStyle(draft), pattern: 'image', textureAssetId: id }
      })
      onMessage('已导入底座花纹')
    })
  }

  function remember() {
    void action(async () => {
      const doc = store.getSnapshot()
      const design = doc.extensions![MINIATURE_ID] as TokenDesign
      if (design.base === 'none') return
      const { textureAssetId, ...style } = tokenBaseStyle(design)
      const texture = style.pattern === 'image' && textureAssetId ? doc.assets[textureAssetId] : undefined
      await save({ name, profile: { shape: design.base, footprintMm: design.footprintMm,
        style: { ...style, ...(texture && { textureAssetId: texture.id }) },
        ...(design.baseFinish && { finish: design.baseFinish }) }, texture })
      if (mounted.current) { setName(''); onMessage('已收藏底座样式') }
    })
  }

  function slider(key: 'thicknessMm' | 'repeat' | 'bearingDeg', label: string, min: number, max: number, unit = '') {
    return <TokenSlider key={key} label={label} value={current[key]} min={min} max={max} unit={unit}
      onPreview={v => preview({ baseStyle: { ...current, [key]: Math.round(v) } })}
      onCommit={v => changeStyle(key, Math.round(v))} />
  }

  return <section className="tk-base-panel" aria-label="底座编辑">
    <h2><Circle size={16} />棋子底座</h2>
    <label className="tk-base-field">底座预设<select className="tk-select" value="" disabled={busy}
      onChange={event => choosePreset(event.currentTarget.value)}>
      <option value="">选择预设</option>
      <optgroup label="内置样式">{presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
      {saved.length > 0 && <optgroup label="我的底座样式">{saved.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>}
    </select></label>
    <TokenBaseDimensions design={design} edit={edit} preview={preview} />
    {design.base !== 'none' && <>
      {slider('thicknessMm', '底座厚度', TOKEN_BASE_THICKNESS_MM.min, TOKEN_BASE_THICKNESS_MM.max, 'mm')}
      <label className="tk-base-field">台面花纹<select className="tk-select" value={current.pattern} disabled={busy} onChange={event => {
        const value = event.currentTarget.value as TokenBaseStyle['pattern']
        if (value === 'image' && !current.textureAssetId) input.current?.click()
        else changeStyle('pattern', value)
      }}>{tokenBasePatterns.map(p => <option key={p} value={p}>{patternNames[p]}</option>)}</select></label>
      <button className="sw-button" disabled={busy} onClick={() => input.current?.click()}><Upload size={14} />导入花纹图片</button>
      <input ref={input} hidden type="file" accept="image/png,image/jpeg,image/webp" aria-label="选择底座花纹文件" disabled={busy}
        onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) importTexture(file)
        }} />
      {current.pattern !== 'plain' && <>{slider('repeat', '平铺次数', 1, 8)}{slider('bearingDeg', '花纹朝向', -180, 180, '°')}</>}
      <label className="tk-base-field">表面质感<select className="tk-select" value={finish?.kind ?? 'original'}
        onChange={event => {
          const kind = event.currentTarget.value as TokenBaseFinish['kind'] | 'original'
          edit(d => changeFinish(d, kind === 'original' ? undefined : { kind, intensity: d.baseFinish?.intensity ?? 42 }))
        }}>
        <option value="original">原样</option>
        {tokenBaseFinishes.map(kind => <option key={kind} value={kind}>{finishNames[kind]}</option>)}
      </select></label>
      {finish && <TokenSlider key={finish.kind} label="质感强度" value={finish.intensity} min={0} max={100} unit="%"
        onPreview={value => preview({ baseFinish: { ...finish, intensity: Math.round(value) } })}
        onCommit={value => edit(d => changeFinish(d, { kind: finish.kind, intensity: Math.round(value) }))} />}
      <label className="tk-base-rim"><input type="checkbox" checked={current.rim} onChange={e => changeStyle('rim', e.currentTarget.checked)} />显示包边</label>
      <div className="tk-swatches">{([
        ['topColor', '台面颜色', true], ['edgeColor', '侧边颜色', true],
        ['accentColor', '包边颜色', current.rim], ['patternColor', '花纹颜色', !['plain', 'image'].includes(current.pattern)],
      ] as const).filter(([, , shown]) => shown).map(([field, label]) => <label key={field}>
        <input type="color" aria-label={label} value={current[field]} onChange={e => changeStyle(field, e.currentTarget.value)} />{label}
      </label>)}</div>
      <details><summary>收藏底座样式</summary>
        <div className="tk-pose-save">
          <input placeholder="样式名称" aria-label="底座样式名称" value={name} maxLength={80} onChange={event => setName(event.currentTarget.value)} />
          <button className="sw-button" aria-label="保存底座样式" title="保存底座样式" disabled={busy || !name.trim()} onClick={remember}><Star size={15} /></button>
        </div>
      </details>
    </>}
    {busy && <p className="tk-hint" role="status">正在应用底座…</p>}
  </section>
}
