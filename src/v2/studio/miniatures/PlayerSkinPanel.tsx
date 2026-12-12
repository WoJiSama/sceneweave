import { useEffect, useRef, useState } from 'react'
import { Shirt, Upload } from 'lucide-react'
import { editToken, MINIATURE_ID } from '@sceneweave/core'
import type { TokenDesign, TokenSkinArms, WorldStore } from '@sceneweave/core'
import type { setPlayerSkinArms } from '@sceneweave/pack-miniatures'
import { loadSampleSkin, readPlayerSkin } from './player-skin.js'

interface Props {
  store: WorldStore
  skin: NonNullable<TokenDesign['playerSkin']>
  imageUrl: string
  resizeArms: typeof setPlayerSkinArms
  onMessage(message: string, error?: unknown): void
}

export function PlayerSkinPanel({ store, skin, imageUrl, resizeArms, onMessage }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const live = useRef(false)
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])

  async function apply(arms: TokenSkinArms, sample: boolean, file?: File) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    onMessage('')
    try {
      const asset = file ? await readPlayerSkin(file, skin.assetId) : sample ? await loadSampleSkin(arms, skin.assetId) : undefined
      if (!live.current) return
      const before = store.getSnapshot()
      const current = before.extensions![MINIATURE_ID] as TokenDesign
      const currentSkin = current.playerSkin!
      if (arms !== currentSkin.arms || sample !== currentSkin.sample || (asset && asset.dataUrl !== before.assets[asset.id]?.dataUrl)) {
        const design = editToken(current, draft => {
          resizeArms(draft, arms)
          draft.playerSkin!.sample = sample
        })
        if (!store.replaceDocument({ ...before, assets: asset ? { ...before.assets, [asset.id]: asset } : before.assets,
          extensions: { ...before.extensions, [MINIATURE_ID]: design } })) throw new Error('无法应用皮肤改动。')
      }
      onMessage(file ? '已应用皮肤' : '')
    } catch (error) {
      if (live.current) onMessage('', error)
    } finally {
      pending.current = false
      if (live.current) setBusy(false)
    }
  }

  return <section aria-label="MC 玩家皮肤">
    <h2><Shirt size={16} />MC 玩家皮肤<small>64 × 64 PNG</small></h2>
    <div className="tk-skin-import">
      <img className="tk-skin-preview" src={imageUrl} alt="当前皮肤贴图" width={48} height={48} />
      <div className="tk-skin-actions">
        <button className="sw-button" type="button" disabled={busy} onClick={() => input.current?.click()}><Upload size={14} />导入皮肤 PNG</button>
        {!skin.sample && <button type="button" className="sw-button" disabled={busy} onClick={() => void apply(skin.arms, true)}>恢复示例皮肤</button>}
      </div>
      <input ref={input} hidden type="file" accept="image/png,.png" aria-label="选择 MC 皮肤文件" disabled={busy} onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void apply(skin.arms, false, file)
      }} />
    </div>
    <label className="tk-parent">手臂版型<select aria-label="手臂版型" value={skin.arms} disabled={busy}
      onChange={event => void apply(event.currentTarget.value as TokenSkinArms, skin.sample)}>
      <option value="classic">经典臂（4 像素）</option><option value="slim">纤细臂（3 像素）</option>
    </select></label>
    {busy && <p className="tk-hint" role="status">正在应用皮肤…</p>}
  </section>
}
