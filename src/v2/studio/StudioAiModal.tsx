import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { FormEvent } from 'react'
import {
  AI_PROVIDER_PRESETS, AI_QUICK_PROMPTS, applyAiPlanToStore, requestAiMapPlan,
  type AiExecutionReport, type AiProviderConfig, type AiReferenceImage,
} from '../ai/index.js'
import type { WorldStore } from '../core/commands.js'
import { ARCHIVE_LIMITS, inspectImageBytes } from '../core/image-inspect.js'
import type { WorldDocumentV2 } from '../core/world.js'

type Props = { store: WorldStore; activeFloorId: string; onUndo: () => void; onClose: () => void }
type Settings = { label: string; config: AiProviderConfig; remember: boolean }
type Turn = { prompt: string; summary: string; errors: string[]; stats?: AiExecutionReport['stats']; undone?: boolean }
const sessionKey = 'sceneweave.ai.config'
const modalPresets = [
  ...AI_PROVIDER_PRESETS,
  { label: '自定义兼容接口', provider: 'openai-compatible', baseUrl: '', model: '', apiKey: '' },
] as const satisfies readonly (AiProviderConfig & { label: string })[]

function initialSettings(): Settings {
  try {
    const value = JSON.parse(sessionStorage.getItem(sessionKey) ?? 'null')
    const preset = modalPresets.find(item => item.label === value?.label)
    if (preset && typeof value.model === 'string' && typeof value.baseUrl === 'string' && typeof value.apiKey === 'string') {
      const { model, baseUrl, apiKey } = value
      return { label: preset.label, config: { provider: preset.provider, model, baseUrl, apiKey }, remember: true }
    }
  } catch { /* The modal can also run with browser storage disabled. */ }
  const preset = modalPresets[0]
  return { label: preset.label, config: preset, remember: false }
}

async function readReference(file: File): Promise<AiReferenceImage> {
  if (file.size > ARCHIVE_LIMITS.imageBytes) throw new Error('请选择 20 MiB 以内的参考图。')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const { mimeType } = inspectImageBytes(bytes, false)
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('无法读取参考图。'))
    reader.onerror = () => reject(new Error('无法读取参考图。'))
    reader.readAsDataURL(new Blob([bytes], { type: mimeType }))
  })
  return { mimeType, dataUrl }
}

export default function StudioAiModal({ store, activeFloorId, onUndo, onClose }: Props) {
  const doc = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const floor = doc.floors.find(item => item.id === activeFloorId)
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const request = useRef<AbortController | null>(null)
  const scope = useRef({ store, activeFloorId })
  const attachmentInput = useRef<HTMLInputElement>(null)
  const imageVersion = useRef(0)
  const [settings, setSettings] = useState(initialSettings)
  const { config } = settings
  const [initiallyOpen] = useState(() => !config.apiKey)
  const [storageError, setStorageError] = useState('')
  const [prompt, setPrompt] = useState('')
  const [image, setImage] = useState<AiReferenceImage | undefined>()
  const [reading, setReading] = useState(false)
  const [imageError, setImageError] = useState('')
  const [busy, setBusy] = useState(false)
  const [history, setHistory] = useState<Turn[]>([])
  const [undoTarget, setUndoTarget] = useState<{ turn: Turn; snapshot: WorldDocumentV2 } | null>(null)

  useLayoutEffect(() => {
    scope.current = { store, activeFloorId }
  }, [store, activeFloorId])

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => {
      request.current?.abort()
      imageVersion.current++
      element?.close()
    }
  }, [])

  function updateSettings(next: Settings) {
    setSettings(next)
    setStorageError('')
    try {
      if (next.remember) sessionStorage.setItem(sessionKey, JSON.stringify({ ...next.config, label: next.label }))
      else if (settings.remember) sessionStorage.removeItem(sessionKey)
    } catch {
      setStorageError('浏览器无法更新会话暂存配置。')
    }
  }

  function editConfig(fields: Partial<AiProviderConfig>) {
    updateSettings({ ...settings, config: { ...config, ...fields } })
  }

  async function selectImage(file?: File) {
    const version = ++imageVersion.current
    setImage(undefined)
    setImageError('')
    setReading(Boolean(file))
    if (!file) return
    try {
      const reference = await readReference(file)
      if (imageVersion.current === version) setImage(reference)
    } catch (cause) {
      if (imageVersion.current === version) setImageError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (imageVersion.current === version) setReading(false)
    }
  }

  async function send(event: FormEvent) {
    event.preventDefault()
    if (request.current || !floor || reading || !prompt.trim()) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    const source = store.getSnapshot()
    const turn: Turn = { prompt: prompt.trim(), summary: '', errors: [] }
    try {
      const { plan } = await requestAiMapPlan(config, {
        doc: source, activeFloorId, instruction: turn.prompt, referenceImage: image, signal: controller.signal,
      })
      controller.signal.throwIfAborted()
      turn.summary = plan.summary
      if (scope.current.store !== store || scope.current.activeFloorId !== activeFloorId || store.getSnapshot() !== source) {
        throw new Error('工程或目标楼层已更改，请重新发送。')
      }
      // The workspace and its saved project share this ID, even after a full replacement.
      const scopedPlan = plan.mode === 'replace' ? { ...plan, world: { ...plan.world, id: source.id } } : plan
      const report = applyAiPlanToStore(store, scopedPlan, activeFloorId)
      turn.stats = report.stats
      turn.errors = report.errors
      if (report.ok && store.getSnapshot() !== source) setUndoTarget({ turn, snapshot: store.getSnapshot() })
    } catch (cause) {
      turn.errors = [controller.signal.aborted ? '请求已取消。' : cause instanceof Error ? cause.message : String(cause)]
    } finally {
      setHistory(previous => [...previous, turn])
      request.current = null
      setBusy(false)
    }
  }

  function undo() {
    if (!undoTarget || store.getSnapshot() !== undoTarget.snapshot) return
    onUndo()
    if (store.getSnapshot() === undoTarget.snapshot) return
    setHistory(previous => previous.map(turn => turn === undoTarget.turn ? { ...turn, undone: true } : turn))
    setUndoTarget(null)
  }

  return (
    <dialog ref={dialog} className="sw-dialog sw-modal-backdrop" aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); onClose() }} onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}>
      <div className="sw-modal sw-ai-panel">
        <header className="sw-modal-header sw-ai-header">
          <h2 id={titleId}>AI 地图助手（纯前端 BYOK）</h2>
          <button className="sw-button" type="button" onClick={onClose}>关闭</button>
        </header>
        <div className="sw-modal-body sw-ai-body">
          <form onSubmit={send}>
            <details className="sw-ai-settings" open={initiallyOpen}>
              <summary>模型服务配置 · {settings.label} / {config.model.trim() || '未填写模型'}</summary>
              <fieldset className="sw-ai-config" disabled={busy}>
                <label>服务预设<select value={settings.label} onChange={event => {
                  const preset = modalPresets.find(item => item.label === event.target.value)
                  if (preset) updateSettings({ ...settings, label: preset.label, config: preset })
                }}>{modalPresets.map(item => <option key={item.label}>{item.label}</option>)}</select></label>
                <label>模型<input required value={config.model} onChange={event => editConfig({ model: event.target.value })} /></label>
                <label>服务地址<input type="url" required value={config.baseUrl}
                  onChange={event => editConfig({ baseUrl: event.target.value, apiKey: '' })} /></label>
                <label>API Key<input type="password" autoComplete="off" value={config.apiKey}
                  onChange={event => editConfig({ apiKey: event.target.value })} /></label>
                <label className="sw-ai-remember"><input type="checkbox" checked={settings.remember}
                  onChange={event => updateSettings({ ...settings, remember: event.target.checked })} />在当前标签页会话暂存配置 (sessionStorage)</label>
              </fieldset>
              {storageError && <p role="alert" className="sw-ai-error">{storageError}</p>}
            </details>
            <p className="sw-ai-hint">请求直接从浏览器发往你填写的模型接口，不经过任何中间服务器。</p>
            <fieldset className="sw-ai-compose" disabled={busy}>
              <legend>目标楼层：{floor?.name ?? '楼层已移除'}</legend>
              <div className="sw-ai-prompts" role="group" aria-label="快捷指令">{AI_QUICK_PROMPTS.map(text => (
                <button className="sw-button sw-ai-chip" type="button" key={text} onClick={() => setPrompt(text)}>{text}</button>
              ))}</div>
              <label>制图指令<textarea required rows={4} value={prompt} onChange={event => setPrompt(event.target.value)}
                placeholder="描述想新增的房间、暗门、氛围，或上传参考图让 AI 生成整张 2D+3D 地图…" /></label>
              <button className="sw-button sw-ai-attach" type="button" onClick={() => attachmentInput.current?.click()}>附参考图 (PNG/WebP/JPG)</button>
              <input ref={attachmentInput} hidden type="file" accept="image/png,image/webp,image/jpeg" onChange={event => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) void selectImage(file)
              }} />
              {reading && <p role="status">正在读取参考图…</p>}
              {imageError && <p role="alert" className="sw-ai-error">{imageError}</p>}
              {image && <div className="sw-ai-reference">
                <img className="sw-ai-thumbnail" src={image.dataUrl} alt="参考图缩略图" width={96} />
                <button className="sw-button" type="button" onClick={() => void selectImage()}>移除参考图</button>
              </div>}
            </fieldset>
            <div className="sw-modal-actions sw-ai-actions">
              <button className="sw-button sw-button-primary" type="submit" disabled={busy || reading || !floor || !prompt.trim()}>发送并应用</button>
              {busy && <><span role="status">正在生成地图…</span><button className="sw-button" type="button"
                onClick={() => request.current?.abort()}>取消请求</button></>}
            </div>
          </form>
          {history.length > 0 && <section className="sw-ai-history" aria-label="本次对话记录" aria-live="polite">
            <h3>本次对话记录</h3>
            <ol>{history.map((turn, index) => <li className="sw-ai-turn" key={index}>
              <p className="sw-ai-prompt">{turn.prompt}</p>
              {turn.summary && <p>{turn.summary}</p>}
              {turn.stats && <p className="sw-ai-stats">+{turn.stats.roomsAdded} 房间 · +{turn.stats.propsAdded} 物件 · +{turn.stats.lightsAdded} 灯光 · +{turn.stats.masksAdded} 遮罩</p>}
              {turn.errors.map((message, i) => <p key={i} role="alert" className="sw-ai-error">{message}</p>)}
              {undoTarget?.turn === turn && undoTarget.snapshot === doc && <button className="sw-button sw-button-primary sw-ai-undo" type="button" disabled={busy} onClick={undo}>撤销本次 AI 修改</button>}
              {turn.undone && <p className="sw-ai-status">已撤销本次 AI 修改。</p>}
            </li>)}</ol>
          </section>}
        </div>
      </div>
    </dialog>
  )
}
