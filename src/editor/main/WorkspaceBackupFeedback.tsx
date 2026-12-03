import { useCallback, useState } from 'react'
import type { EditableProject } from '../../application/workspace/project'
import { DismissibleNotice } from './WorkspaceNotice'

export type WorkspaceBackupAttempt = {
  sceneId: string
  baseline: WeakRef<EditableProject>
  kind: 'download-started' | 'failed' | 'cancelled'
  detail: string
}

/** Immutable identity binds the export; a weak reference avoids retaining an old resource closure. */
export default function WorkspaceBackupFeedback({ project, attempt }: {
  project: EditableProject | null
  attempt: WorkspaceBackupAttempt | null
}) {
  const [dismissed, setDismissed] = useState<WorkspaceBackupAttempt | null>(null)
  const dismiss = useCallback(() => setDismissed(attempt), [attempt])
  if (!project || !attempt || project.document.sceneId !== attempt.sceneId) return null
  const changed = project !== attempt.baseline.deref()
  if (attempt.kind === 'download-started' && !changed) {
    return dismissed === attempt ? null : <DismissibleNotice className="asset-notice workspace-backup-feedback" label="工程备份状态" state="started"
      message="已开始下载工程备份（.sceneweave），换设备前妥善保存。" dismissLabel="关闭备份提示" transient onDismiss={dismiss}/>
  }
  return <p className="workspace-backup-feedback" role="status" aria-label="工程备份状态" data-state={attempt.kind === 'download-started' ? 'stale' : attempt.kind}>
    {attempt.kind === 'cancelled'
      ? '已取消工程备份。'
      : attempt.kind === 'failed'
      ? <><strong>备份失败。</strong>{attempt.detail}{changed ? ' 地图有新改动，可重新下载当前版本。' : ''}</>
      : '地图有新改动，请重新下载备份。'}
  </p>
}
