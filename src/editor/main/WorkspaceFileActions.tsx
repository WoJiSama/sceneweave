import { useId, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, ChevronDown, Clock3, Download, FilePlus2, FolderOpen, ImagePlus, Layers3, LoaderCircle, RotateCcw } from 'lucide-react'
import type { WorkspaceState } from '../../application/workspace/workspace'
import WorkspaceHelp, { closeWorkspaceDisclosure, onWorkspaceDisclosureEscape } from './WorkspaceHelp'
import './workspace-file-actions.css'
import type { MapImageOptions } from './workspace-file-controller'

const saveLabels = { empty: '未打开地图', saved: '已保存', unsaved: '未保存', saving: '正在保存', error: '保存失败', conflict: '保存冲突' }
const backupTitle = '备份包含主持人内容，请妥善保管'

/** File operations keep the workspace's existing callbacks and session guard. */
export default function WorkspaceFileActions({ status, imageDraft, hasProject, audience, fileBlockedReason, imageImportDisabled,
  backupBlockedReason, pngBlockedReason, onNew, onImport, onImageImport, onSamples, onReload, onBackup, onPng, onVtt, onSettings,
  floorCount, onAllPlayerFloors }: {
  status: WorkspaceState['status']
  imageDraft: boolean
  hasProject: boolean
  audience: 'gm' | 'player'
  fileBlockedReason: string | null
  imageImportDisabled: boolean
  backupBlockedReason: string | null
  pngBlockedReason: string | null
  onNew: () => void
  onImport: () => void
  onImageImport: () => void
  onSamples: () => void
  onReload: () => void
  onBackup: () => void
  onPng: (audience: 'gm' | 'player', options: MapImageOptions) => void
  floorCount: number
  onAllPlayerFloors: (options: MapImageOptions) => void
  onVtt: () => void
  onSettings: () => void
}) {
  const disclosures = useId()
  const [format, setFormat] = useState<'png' | 'webp'>('png'), [longEdgePx, setLongEdgePx] = useState(4096)
  const imageOptions = { format, longEdgePx }
  const fileReasonId = `${disclosures}-file-reason`
  const fileBackupReasonId = backupBlockedReason === fileBlockedReason ? fileReasonId : `${disclosures}-file-backup-reason`
  const exportBackupReasonId = `${disclosures}-export-backup-reason`
  const exportImageReasonId = pngBlockedReason === backupBlockedReason ? exportBackupReasonId : `${disclosures}-export-image-reason`
  const fileDescription = fileBlockedReason ? fileReasonId : undefined
  const imageDescription = pngBlockedReason ? exportImageReasonId : undefined
  const playerCaptionId = `${disclosures}-player-caption`
  const fileMenu = useRef<HTMLDetailsElement>(null)
  const exportMenu = useRef<HTMLDetailsElement>(null)

  const runFileAction = (action: () => void) => {
    // Dialogs and drawers capture their return target when the action opens them.
    if (fileMenu.current) closeWorkspaceDisclosure(fileMenu.current)
    action()
  }
  const runDownload = (action: () => void) => {
    // The download action can be disabled during preparation. Keep focus in the menu.
    exportMenu.current?.querySelector('summary')?.focus()
    action()
  }

  return <>
    <span role="status" className={`asset-save ${status}`} title="自动保存在当前浏览器，换设备前可下载 .sceneweave 备份">
      {status === 'saving' ? <LoaderCircle aria-hidden="true" size={14} className="spin"/> : status === 'error' || status === 'conflict' ? <AlertTriangle aria-hidden="true" size={14}/>
        : status === 'unsaved' ? <Clock3 aria-hidden="true" size={14}/> : status === 'saved' ? <CheckCircle2 aria-hidden="true" size={14}/> : null}
      <span>{saveLabels[status]}{imageDraft ? ' · 图片草稿' : ''}</span>
    </span>
    <details className="workspace-file-menu" name={disclosures} ref={fileMenu} onKeyDown={onWorkspaceDisclosureEscape}>
      <summary>文件</summary>
      <div className="workspace-file-surface" role="group" aria-label="文件操作">
        <button type="button" className="workspace-file-item" disabled={!!fileBlockedReason} aria-describedby={fileDescription} onClick={() => runFileAction(onNew)}>
          <FilePlus2 size={16} aria-hidden="true"/>新建空白地图
        </button>
        <button type="button" className="workspace-file-item" disabled={!!fileBlockedReason} aria-describedby={fileDescription} onClick={() => runFileAction(onSamples)}>
          <Layers3 size={16} aria-hidden="true"/>从样板开始
        </button>
        <button type="button" className="workspace-file-item" disabled={!!fileBlockedReason} aria-describedby={fileDescription} onClick={() => runFileAction(onImport)}>
          <FolderOpen size={16} aria-hidden="true"/>打开工程文件 (.sceneweave)
        </button>
        <button type="button" className="workspace-file-item" title={backupTitle} disabled={!!backupBlockedReason} aria-describedby={backupBlockedReason ? fileBackupReasonId : undefined} onClick={() => runFileAction(onBackup)}>
          <Download size={16} aria-hidden="true"/>下载工程备份 (.sceneweave)
        </button>
        {fileBlockedReason && <p className="workspace-file-reason" id={fileReasonId} role="status">{fileBlockedReason}</p>}
        {backupBlockedReason && backupBlockedReason !== fileBlockedReason && <p className="workspace-file-reason" id={fileBackupReasonId} role="status">{backupBlockedReason}</p>}
        <details className="workspace-file-more" onKeyDown={onWorkspaceDisclosureEscape}>
          <summary><ChevronDown size={15} aria-hidden="true"/>更多文件操作</summary>
          <button type="button" className="workspace-file-item" disabled={imageImportDisabled} aria-describedby={imageImportDisabled ? fileDescription : undefined} onClick={() => runFileAction(onImageImport)}>
            <ImagePlus size={16} aria-hidden="true"/>从图片拆件新建
          </button>
          <button type="button" className="workspace-file-item" disabled={!!fileBlockedReason || !hasProject} aria-describedby={fileDescription} onClick={() => runFileAction(onReload)}>
            <RotateCcw size={16} aria-hidden="true"/>重新载入已保存版本
          </button>
        </details>
        <p className="workspace-file-note">改动自动保存在本地浏览器</p>
      </div>
    </details>
    <details className="workspace-export-menu" name={disclosures} ref={exportMenu} onKeyDown={onWorkspaceDisclosureEscape}>
      <summary><Download aria-hidden="true" size={15}/>导出</summary>
      <div className="workspace-file-surface" role="group" aria-label="导出选项">
        <div className="workspace-export-image-options">
          <label>图片格式<select value={format} onChange={event => setFormat(event.target.value === 'webp' ? 'webp' : 'png')}>
            <option value="png">PNG</option><option value="webp">WebP</option>
          </select></label>
          <label>长边像素<select value={longEdgePx} onChange={event => setLongEdgePx(Number(event.target.value))}>
            {[1024, 2048, 3072, 4096].map(size => <option key={size} value={size}>{size} px</option>)}
          </select></label>
        </div>
        <div className="workspace-file-choice">
          <button type="button" className="primary" disabled={!!pngBlockedReason} aria-describedby={imageDescription ? `${playerCaptionId} ${imageDescription}` : playerCaptionId} onClick={() => runDownload(() => onPng('player', imageOptions))}>导出玩家地图</button>
          <p id={playerCaptionId}>自动隐藏秘密房间与主持人线索</p>
        </div>
        {audience === 'gm' && <button type="button" className="workspace-file-item" disabled={!!pngBlockedReason} aria-describedby={imageDescription}
          onClick={() => runDownload(() => onPng('gm', imageOptions))}>导出主持人地图（含秘密）</button>}
        {floorCount > 1 && <button type="button" className="workspace-file-item" title="按各楼层的导出范围生成玩家地图" disabled={!!pngBlockedReason} aria-describedby={imageDescription}
          onClick={() => runDownload(() => onAllPlayerFloors(imageOptions))}>导出全部楼层（ZIP）</button>}
        <button type="button" className="workspace-file-item" title={backupTitle} disabled={!!backupBlockedReason} aria-describedby={backupBlockedReason ? exportBackupReasonId : undefined}
          onClick={() => runDownload(onBackup)}>下载可编辑工程 (.sceneweave)</button>
        {backupBlockedReason && <p className="workspace-file-reason" id={exportBackupReasonId} role="status">{backupBlockedReason}</p>}
        {pngBlockedReason && pngBlockedReason !== backupBlockedReason && <p className="workspace-file-reason" id={exportImageReasonId} role="status">{pngBlockedReason}</p>}
        <div className="workspace-export-utilities" title={audience === 'player' && hasProject ? '切换到主持人视图后可用' : undefined}>
          <button type="button" className="secondary" disabled={!!pngBlockedReason || !hasProject || audience !== 'gm'} aria-describedby={imageDescription} onClick={onVtt}>VTT 导出</button>
          <button type="button" className="secondary" disabled={!hasProject || audience !== 'gm'} onClick={() => {
            if (exportMenu.current) closeWorkspaceDisclosure(exportMenu.current)
            onSettings()
          }}>调整导出范围</button>
        </div>
      </div>
    </details>
    <WorkspaceHelp disclosureGroup={disclosures}/>
  </>
}
