import { Plus, Upload, X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { AssetUsageRole, PropV2, TokenFootprintV2 } from '@sceneweave/core'
import { notifyToast } from './feedback.js'
import { PRESET_ASSET_TAGS, ROLE_LABELS } from './pack-asset-metadata.js'
import './inspector/inspector.css'
import './asset-library-ui.css'

const ACCEPTED_EXTENSIONS = '.glb,.gltf,.obj,.zip,.png,.webp,.jpg,.jpeg'
const ALL_ROLES: readonly AssetUsageRole[] = ['prop', 'token', 'door', 'window', 'architecture', 'surface']
const IMAGE_EXTENSIONS = new Set(['png', 'webp', 'jpg', 'jpeg'])

function extOf(fileName: string): string {
  return fileName.split('.').at(-1)?.toLowerCase() ?? ''
}

function baseNameOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return (dot > 0 ? fileName.slice(0, dot) : fileName).replace(/[_-]+/g, ' ').trim() || '自定义素材'
}

export interface AssetImportPayload {
  file: File
  name: string
  roles: AssetUsageRole[]
  tags: string[]
  sizeMm: PropV2['sizeMm']
  tileSizeMm?: number
  tokenFootprint?: TokenFootprintV2
  placeImmediately?: boolean
}

export interface AssetImportDialogProps {
  open: boolean
  initialFile?: File | null
  defaultRoles?: readonly AssetUsageRole[]
  allowPlaceOption?: boolean
  onConfirmImport: (payload: AssetImportPayload) => Promise<void> | void
  onClose: () => void
}

export function AssetImportDialog({
  open,
  initialFile,
  defaultRoles,
  allowPlaceOption = true,
  onConfirmImport,
  onClose,
}: AssetImportDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const titleId = useId()

  const [file, setFile] = useState<File | null>(initialFile ?? null)
  const [name, setName] = useState(() => (initialFile ? baseNameOf(initialFile.name) : ''))
  const [roles, setRoles] = useState<AssetUsageRole[]>(() => (defaultRoles?.length ? [...defaultRoles] : ['prop']))
  const [tags, setTags] = useState<string[]>([])
  const [customTag, setCustomTag] = useState('')
  const [widthM, setWidthM] = useState('1.2')
  const [depthM, setDepthM] = useState('1.2')
  const [heightM, setHeightM] = useState('1.2')
  const [tileSizeM, setTileSizeM] = useState('2.4')
  const [tokenMode, setTokenMode] = useState<'cells' | 'physical'>('cells')
  const [tokenCols, setTokenCols] = useState('1')
  const [tokenRows, setTokenRows] = useState('1')
  const [placeImmediately, setPlaceImmediately] = useState(allowPlaceOption)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  useEffect(() => {
    if (!open) return
    setFile(initialFile ?? null)
    setName(initialFile ? baseNameOf(initialFile.name) : '')
    if (defaultRoles?.length) {
      setRoles([...defaultRoles])
    } else if (initialFile && IMAGE_EXTENSIONS.has(extOf(initialFile.name))) {
      setRoles(['prop'])
    } else {
      setRoles(['prop'])
    }
    setTags([])
    setCustomTag('')
    setError(null)
    setBusy(false)
    setPlaceImmediately(allowPlaceOption)
  }, [open, initialFile, defaultRoles, allowPlaceOption])

  const isImage = useMemo(() => (file ? IMAGE_EXTENSIONS.has(extOf(file.name)) : false), [file])
  const hasSurfaceRole = roles.includes('surface')
  const hasTokenRole = roles.includes('token')

  function handleSelectFile(next: File | null) {
    setFile(next)
    setError(null)
    if (!next) return
    if (!name.trim()) setName(baseNameOf(next.name))
    const nextIsImage = IMAGE_EXTENSIONS.has(extOf(next.name))
    if (nextIsImage && !defaultRoles?.length && roles.length === 1 && roles[0] === 'prop') {
      // Keep default ['prop'] while highlighting that surface/door/window/token are also available.
    } else if (!nextIsImage && roles.includes('surface')) {
      setRoles(prev => {
        const filtered = prev.filter(item => item !== 'surface')
        return filtered.length ? filtered : ['prop']
      })
    }
  }

  function toggleRole(role: AssetUsageRole) {
    setRoles(prev => (prev.includes(role) ? prev.filter(item => item !== role) : [...prev, role]))
    setError(null)
  }

  function toggleTag(tag: string) {
    setTags(prev => (prev.includes(tag) ? prev.filter(item => item !== tag) : [...prev, tag]))
  }

  function commitCustomTags(raw: string) {
    const pieces = raw.split(/[,，]/).map(item => item.trim()).filter(Boolean)
    if (!pieces.length) return
    setTags(prev => {
      const next = [...prev]
      for (const piece of pieces) {
        if (!next.includes(piece)) next.push(piece)
      }
      return next
    })
    setCustomTag('')
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    if (!file) {
      const msg = '请先选择要导入的素材文件（.glb / .gltf / .obj / .zip / .png / .webp / .jpg）。'
      setError(msg)
      notifyToast(msg, { tone: 'warning' })
      return
    }
    if (!roles.length) {
      const msg = '请至少勾选一个素材用途。'
      setError(msg)
      notifyToast(msg, { tone: 'warning' })
      return
    }
    const finalName = name.trim() || baseNameOf(file.name)
    const widthMm = Math.round(Number(widthM) * 1000)
    const depthMm = Math.round(Number(depthM) * 1000)
    const heightMm = Math.round(Number(heightM) * 1000)
    const tileSizeMm = Math.round(Number(tileSizeM) * 1000)

    if (!Number.isFinite(widthMm) || widthMm < 50 || !Number.isFinite(depthMm) || depthMm < 50 || !Number.isFinite(heightMm) || heightMm < 20) {
      const msg = '尺寸输入无效，请填写有效的正数（米）。'
      setError(msg)
      notifyToast(msg, { tone: 'warning' })
      return
    }
    if (hasSurfaceRole && (!Number.isFinite(tileSizeMm) || tileSizeMm < 100)) {
      const msg = '材质平铺尺寸至少需要 0.1 米。'
      setError(msg)
      notifyToast(msg, { tone: 'warning' })
      return
    }

    const tokenFootprint: TokenFootprintV2 | undefined = hasTokenRole
      ? tokenMode === 'cells'
        ? {
            mode: 'cells',
            columns: Math.max(1, Math.min(8, Math.round(Number(tokenCols) || 1))),
            rows: Math.max(1, Math.min(8, Math.round(Number(tokenRows) || 1))),
          }
        : { mode: 'physical', widthMm, depthMm }
      : undefined

    const finalTags = customTag.trim()
      ? [...new Set([...tags, ...customTag.split(/[,，]/).map(item => item.trim()).filter(Boolean)])]
      : tags

    setBusy(true)
    setError(null)
    try {
      await onConfirmImport({
        file,
        name: finalName,
        roles,
        tags: finalTags,
        sizeMm: { width: widthMm, depth: depthMm, height: heightMm },
        ...(hasSurfaceRole ? { tileSizeMm } : {}),
        ...(tokenFootprint ? { tokenFootprint } : {}),
        ...(allowPlaceOption ? { placeImmediately } : {}),
      })
      onClose()
    } catch (err) {
      const message = err instanceof Error ? err.message : '导入失败，请检查文件格式与大小。'
      setError(message)
      notifyToast(message, { tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  if (!open) return null

  return (
    <dialog
      ref={dialogRef}
      className="sw-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onCancel={event => {
        event.preventDefault()
        if (!busy) onClose()
      }}
      onClick={event => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div className="sw-modal" style={{ maxWidth: 560 }}>
        <header className="sw-modal-header">
          <h2 id={titleId}>导入本地素材</h2>
          <button type="button" className="sw-icon-button sw-modal-close" aria-label="关闭" disabled={busy} onClick={onClose}>
            <X size={19} aria-hidden="true" />
          </button>
        </header>
        <div className="sw-modal-body">
          <form className="sw-import-dialog-form" noValidate onSubmit={handleSubmit}>
            <div className="sw-import-file-drop">
              <div style={{ minWidth: 0 }}>
                <strong>{file ? file.name : '支持 .glb / .gltf / .obj / .zip / .png / .webp / .jpg'}</strong>
                <div className="sw-muted" style={{ fontSize: '.74rem' }}>
                  {file
                    ? `${(file.size / 1024).toFixed(1)} KB · ${isImage ? '图片素材（可用于物件立牌、表面贴图、门窗或棋子）' : '3D 模型素材（可多选用于物件、门、窗、建筑构件或棋子）'}`
                    : '导入时自动在后台烘焙缩略图并保存到本地个人素材库。'}
                </div>
              </div>
              <button type="button" className="sw-button" disabled={busy} onClick={() => fileInputRef.current?.click()}>
                <Upload size={14} aria-hidden="true" /> {file ? '更换文件' : '选择文件'}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPTED_EXTENSIONS}
                hidden
                onChange={event => {
                  const picked = event.currentTarget.files?.[0] ?? null
                  event.currentTarget.value = ''
                  if (picked) handleSelectFile(picked)
                }}
              />
            </div>

            <label className="sw-field">
              <span>素材名称</span>
              <input
                type="text"
                maxLength={100}
                value={name}
                disabled={busy}
                placeholder="例如：酒馆橡木大门 / 青苔石板贴图"
                onChange={event => setName(event.currentTarget.value)}
              />
            </label>

            <div className="sw-length-field">
              <span>素材用途（可多选，至少选 1 项）</span>
              <div className="sw-import-roles-grid">
                {ALL_ROLES.map(role => {
                  const meta = ROLE_LABELS[role]
                  const checked = roles.includes(role)
                  const disabledSurface = role === 'surface' && file !== null && !isImage
                  return (
                    <label
                      key={role}
                      className="sw-import-role-option"
                      data-checked={checked ? 'true' : 'false'}
                      style={disabledSurface ? { opacity: 0.45, cursor: 'not-allowed' } : undefined}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={busy || disabledSurface}
                        onChange={() => toggleRole(role)}
                      />
                      <div>
                        <strong>{meta.label}</strong>
                        <small>{disabledSurface ? '仅图片贴图支持作为表面材质' : meta.description}</small>
                      </div>
                    </label>
                  )
                })}
              </div>
            </div>

            <div className="sw-length-field">
              <span>分类标签</span>
              <div className="sw-lib-tag-bar">
                {PRESET_ASSET_TAGS.map(tag => (
                  <button
                    key={tag}
                    type="button"
                    className="sw-lib-tag-chip"
                    aria-pressed={tags.includes(tag)}
                    disabled={busy}
                    onClick={() => toggleTag(tag)}
                  >
                    {tag}
                  </button>
                ))}
              </div>
              {tags.some(tag => !(PRESET_ASSET_TAGS as readonly string[]).includes(tag)) && (
                <div className="sw-asset-tag-chips">
                  {tags.filter(tag => !(PRESET_ASSET_TAGS as readonly string[]).includes(tag)).map(tag => (
                    <span key={tag} className="sw-lib-tag-chip" aria-pressed="true">
                      {tag}
                      <button type="button" aria-label={`移除标签 ${tag}`} onClick={() => toggleTag(tag)}>
                        <X size={11} aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="sw-import-tag-input-row">
                <input
                  type="text"
                  value={customTag}
                  disabled={busy}
                  placeholder="输入自定义标签（回车或逗号添加）"
                  onChange={event => {
                    const val = event.currentTarget.value
                    if (val.includes(',') || val.includes('，')) commitCustomTags(val)
                    else setCustomTag(val)
                  }}
                  onKeyDown={event => {
                    if (event.nativeEvent.isComposing) return
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      commitCustomTags(customTag)
                    }
                  }}
                />
                <button
                  type="button"
                  className="sw-button"
                  disabled={busy || !customTag.trim()}
                  onClick={() => commitCustomTags(customTag)}
                >
                  <Plus size={13} aria-hidden="true" /> 添加
                </button>
              </div>
            </div>

            <div className="sw-import-dims-grid">
              <label className="sw-field">
                <span>默认宽（米）</span>
                <input type="number" step="0.01" min="0.05" max="30" value={widthM} disabled={busy}
                  onChange={event => setWidthM(event.currentTarget.value)} />
              </label>
              <label className="sw-field">
                <span>默认深（米）</span>
                <input type="number" step="0.01" min="0.05" max="30" value={depthM} disabled={busy}
                  onChange={event => setDepthM(event.currentTarget.value)} />
              </label>
              <label className="sw-field">
                <span>默认高（米）</span>
                <input type="number" step="0.01" min="0.02" max="30" value={heightM} disabled={busy}
                  onChange={event => setHeightM(event.currentTarget.value)} />
              </label>
            </div>

            {hasSurfaceRole && (
              <label className="sw-field">
                <span>表面平铺尺寸（米）</span>
                <input type="number" step="0.1" min="0.1" max="20" value={tileSizeM} disabled={busy}
                  onChange={event => setTileSizeM(event.currentTarget.value)} />
              </label>
            )}

            {hasTokenRole && (
              <div className="sw-inspector-stack">
                <div className="sw-segmented" role="group" aria-label="棋子占地模式">
                  <button type="button" aria-pressed={tokenMode === 'cells'} onClick={() => setTokenMode('cells')}>按格占地</button>
                  <button type="button" aria-pressed={tokenMode === 'physical'} onClick={() => setTokenMode('physical')}>按实际尺寸</button>
                </div>
                {tokenMode === 'cells' && (
                  <div className="sw-inspector-grid-2">
                    <label className="sw-field">
                      <span>横向格数</span>
                      <input type="number" min="1" max="8" step="1" value={tokenCols} disabled={busy}
                        onChange={event => setTokenCols(event.currentTarget.value)} />
                    </label>
                    <label className="sw-field">
                      <span>纵向格数</span>
                      <input type="number" min="1" max="8" step="1" value={tokenRows} disabled={busy}
                        onChange={event => setTokenRows(event.currentTarget.value)} />
                    </label>
                  </div>
                )}
              </div>
            )}

            {allowPlaceOption && !roles.includes('surface') && (
              <label className="sw-check">
                <input
                  type="checkbox"
                  checked={placeImmediately}
                  disabled={busy}
                  onChange={event => setPlaceImmediately(event.currentTarget.checked)}
                />
                <span>导入后立即进入地图放置模式</span>
              </label>
            )}

            {error && <p className="sw-import-error" role="alert">{error}</p>}

            <div className="sw-modal-actions">
              <button type="submit" className="sw-button sw-button-primary" disabled={busy}>
                {busy ? '正在导入并烘焙预览…' : '确认导入'}
              </button>
              <button type="button" className="sw-button" disabled={busy} onClick={onClose}>
                取消
              </button>
            </div>
          </form>
        </div>
      </div>
    </dialog>
  )
}
