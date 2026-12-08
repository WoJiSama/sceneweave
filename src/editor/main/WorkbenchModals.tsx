import { Suspense, type ComponentProps, type Ref } from 'react'
import { LoaderCircle, X } from 'lucide-react'
import type { EditableProject } from '../../application/workspace/project'
import type { ContentLoadProgress } from '../../platform/browser/content/load-resources'
import { lazyView } from '../main-shell/lazy-view'
import { DeferredPanel, lazyPanel } from './deferred-panel'
import GenerationDialog, { GenerationSizeControls } from './GenerationDialog'
import NewSceneForm, { type NewSceneOptions } from './NewSceneForm'
import type { SceneAssetTarget } from './SceneAssetEditor'
import SceneContextMenu from './SceneContextMenu'
import type { GenerationTask } from './workbench-derived'

const SceneAssetEditor = lazyView(() => import('./SceneAssetEditor'),
  ({ onClose }) => <div role="alert"><p>素材编辑器加载失败。</p><button type="button" onClick={onClose}>关闭提示</button></div>)
const UvttExportDialog = lazyView(() => import('./UvttExportDialog'),
  ({ onClose }) => <div role="alert"><p>VTT 导出工具加载失败。</p><button type="button" onClick={onClose}>关闭提示</button></div>)
const InteriorGenerationPanel = lazyPanel(() => import('./InteriorGenerationPanel'), '室内生成')
const ForestGenerationPanel = lazyPanel(() => import('./ForestGenerationPanel'), '森林生成')
const VolcanoGenerationPanel = lazyPanel(() => import('./VolcanoGenerationPanel'), '火山生成')
const MixedGenerationPanel = lazyPanel(() => import('./MixedGenerationPanel'), '林中建筑生成')
const TerrainGenerationPanel = lazyPanel(() => import('./TerrainGenerationPanel'), '自然地形生成')
const ReferenceMapPanel = lazyPanel(() => import('./ReferenceMapPanel'), '参考图地形')
const ExplorationGenerationPanel = lazyPanel(() => import('./ExplorationGenerationPanel'), '探索场景生成')
const TerrainCompositionPanel = lazyPanel(() => import('./TerrainCompositionPanel'), '多域地形生成')
const RegionalPanel = lazyPanel(() => import('./RegionalPanel'), '区域地图')

export type Candidate = { project: EditableProject; checkpoint: number; description: string; imageDraftToken?: string }
export type ProjectPreparation = { abort: AbortController; description: string; progress: ContentLoadProgress | null; cancelling: boolean }

export function WorkbenchExportDialog({ project, floorId, onClose }: ComponentProps<typeof UvttExportDialog>) {
  return <Suspense fallback={<p role="status">正在打开 VTT 导出工具…</p>}><UvttExportDialog project={project} floorId={floorId} onClose={onClose}/></Suspense>
}

export function WorkbenchBusyStatus({ message, onCancelBackup, onCancelPreparation }: {
  message: string
  onCancelBackup?: () => void
  onCancelPreparation?: () => void
}) {
  return <div className="asset-busy" role="status"><LoaderCircle size={17} className="spin"/>{message}{onCancelBackup
    ? <button onClick={onCancelBackup}>取消备份</button>
    : onCancelPreparation && <button onClick={onCancelPreparation}>取消准备</button>}</div>
}

export function WorkbenchAssetEditor(props: ComponentProps<typeof SceneAssetEditor> & { target: SceneAssetTarget & { localPaint?: boolean } }) {
  const { project, target } = props
  return <Suspense fallback={<p role="status">正在打开素材编辑器…</p>}>
    <SceneAssetEditor key={`${project.document.sceneId}-${target.kind}-${target.id}-${target.localPaint ? 'local' : 'overview'}`} {...props}/>
  </Suspense>
}

export function WorkbenchContextMenu(props: ComponentProps<typeof SceneContextMenu>) {
  const { menu } = props
  return <SceneContextMenu key={`${menu.checkpoint}-${menu.x}-${menu.y}-${menu.ids.join('|')}`} {...props}/>
}

export function WorkbenchProjectDialog({
  dialogRef, candidate, newScene, preparation, busy, visualNewScene, preparingBlank,
  message, newSceneFailure, onCancelPreparation, onCancelNew, onCancelCandidate, onCreate, onAdopt,
}: {
  dialogRef: Ref<HTMLDivElement>
  candidate: Candidate | null
  newScene: boolean
  preparation: ProjectPreparation | null
  busy: boolean
  visualNewScene: boolean
  preparingBlank: boolean
  message: string | null
  newSceneFailure: string | null | undefined
  onCancelPreparation: () => void
  onCancelNew: () => void
  onCancelCandidate: () => void
  onCreate: (options: NewSceneOptions) => void
  onAdopt: (candidate: Candidate) => void
}) {
  const title = preparation ? '准备打开工程' : newScene ? '新建空白场景' : '确认打开工程'
  return <div className="modal-scrim workspace-modal-scrim">
    <div ref={dialogRef} className="modal workspace-modal" role="dialog" aria-modal="true" aria-label={title}>
      <div className="modal-heading">
        <h2>{title}</h2><button className="icon-button" disabled={preparation ? preparation.cancelling : busy && !(newScene && preparingBlank)}
          aria-label={preparation ? '关闭准备窗口' : newScene ? '取消新建场景' : '取消打开工程'}
          onClick={preparation ? onCancelPreparation : newScene ? onCancelNew : onCancelCandidate}><X size={18}/></button>
      </div>
      {preparation ? <>
        <p>{preparation.description}</p>
        <p role="status">{preparation.cancelling ? '正在取消准备…' : preparation.progress?.phase === 'resources' ? `正在读取场景素材 ${preparation.progress.completed} / ${preparation.progress.total}` : preparation.progress?.phase === 'validation' ? '正在检查完整场景与素材…' : '正在准备场景…'}</p>
        <progress className="asset-preparation-progress" aria-label="工程准备进度" max={preparation.progress?.total || 1} value={preparation.progress?.phase === 'resources' ? preparation.progress.completed : undefined}/>
        <p className="asset-muted">准备完成后可审阅并打开副本，当前工程保持。</p>
        <div className="modal-actions"><button className="secondary" disabled={preparation.cancelling} onClick={onCancelPreparation}>取消准备</button></div>
      </> : newScene ? <NewSceneForm visualPack={visualNewScene} busy={busy} cancellable={preparingBlank} failure={newSceneFailure} onCreate={onCreate} onCancel={onCancelNew}/>
        : candidate && <>
          <p>{candidate.description}</p>
          <div className="asset-candidate"><strong>{candidate.project.document.title}</strong><span>{Object.keys(candidate.project.assets).length} 张位图 · {Object.keys(candidate.project.document.props).length} 件物件 · 完整工程</span></div>
          {message && <p role="alert" className="asset-form-error">{message}</p>}
          <div className="modal-actions">
            <button className="secondary" disabled={busy} onClick={onCancelCandidate}>取消</button>
            <button className="primary" disabled={busy} onClick={() => onAdopt(candidate)}>保存并打开副本</button>
          </div>
        </>}
    </div>
  </div>
}

type GenerationDialogProps = {
  open: boolean
  task: GenerationTask
  title: string
  onClose: () => void
  sizeControls: (Omit<ComponentProps<typeof GenerationSizeControls>, 'task'> & { floorId: string }) | null
  hasCanvasSize: boolean
  blockReason: string | null
  transitionMessage: string | null
  resetKeys: { interior: number; forest: number; volcano: number; mixed: number }
  interior: ComponentProps<typeof InteriorGenerationPanel>
  forest: ComponentProps<typeof ForestGenerationPanel>
  volcano: ComponentProps<typeof VolcanoGenerationPanel>
  mixed: ComponentProps<typeof MixedGenerationPanel>
  natural: ComponentProps<typeof TerrainGenerationPanel>
  composition: ComponentProps<typeof TerrainCompositionPanel>
  regional: ComponentProps<typeof RegionalPanel> | null
  regionalKey: string
  independentGenerationDisabled: boolean
  onAdoptExploration: ComponentProps<typeof ExplorationGenerationPanel>['onAdopt']
  onAdoptReference: ComponentProps<typeof ReferenceMapPanel>['onAdopt']
}

export function WorkbenchGenerationDialog({
  open, task, title, onClose, sizeControls, hasCanvasSize, blockReason, transitionMessage, resetKeys,
  interior, forest, volcano, mixed, natural, composition, regional, regionalKey,
  independentGenerationDisabled, onAdoptExploration, onAdoptReference,
}: GenerationDialogProps) {
  return <GenerationDialog open={open} title={title} onClose={onClose}>
    {sizeControls && <GenerationSizeControls key={`${sizeControls.floorId}-${task}`} task={task}
      floorName={sizeControls.floorName} floorBounds={sizeControls.floorBounds} bounds={sizeControls.bounds}
      disabled={sizeControls.disabled} pickDisabled={sizeControls.pickDisabled} onPick={sizeControls.onPick} onChange={sizeControls.onChange}/>}
    {blockReason && <p className="terrain-generation-notice" role="status">{blockReason}</p>}
    {!hasCanvasSize && task !== 'regional' && <p className="asset-muted">将生成并打开一个独立场景。</p>}
    {task === 'regional' && <p className="asset-muted">区域地图用于规划地点和旅程。新建时会打开独立的区域工程。</p>}
    {transitionMessage && <p className="asset-form-error" role="status">{transitionMessage}</p>}
    <div className="workspace-task-section" hidden={task !== 'interior'}><DeferredPanel open={open && task === 'interior'} name="室内生成"><InteriorGenerationPanel key={`interior-${resetKeys.interior}`} {...interior}/></DeferredPanel></div>
    <div className="workspace-task-section" hidden={task !== 'forest'}><DeferredPanel open={open && task === 'forest'} name="森林生成"><ForestGenerationPanel key={`forest-${resetKeys.forest}`} {...forest}/></DeferredPanel></div>
    <div className="workspace-task-section" hidden={task !== 'volcano'}><DeferredPanel open={open && task === 'volcano'} name="火山生成"><VolcanoGenerationPanel key={`volcano-${resetKeys.volcano}`} {...volcano}/></DeferredPanel></div>
    <div className="workspace-task-section" hidden={task !== 'mixed'}><DeferredPanel open={open && task === 'mixed'} name="林中建筑生成"><MixedGenerationPanel key={`mixed-${resetKeys.mixed}`} {...mixed}/></DeferredPanel></div>
    <div className="workspace-task-section" hidden={task !== 'natural'}><DeferredPanel open={open && task === 'natural'} name="自然地形生成"><TerrainGenerationPanel {...natural}/></DeferredPanel></div>
    <div className="workspace-task-section" hidden={task !== 'composition'}><DeferredPanel open={open && task === 'composition'} name="多域地形生成"><TerrainCompositionPanel {...composition}/></DeferredPanel></div>
    <div className="workspace-task-section" hidden={task !== 'regional'}><DeferredPanel open={open && task === 'regional'} name="区域地图">{regional && <RegionalPanel key={regionalKey} {...regional}/>}</DeferredPanel></div>
    <div className="workspace-task-section" hidden={task !== 'exploration'}>
      <DeferredPanel open={open && task === 'exploration'} name="探索场景生成">
        <ExplorationGenerationPanel active={open && task === 'exploration'} disabled={independentGenerationDisabled} onAdopt={onAdoptExploration}/>
      </DeferredPanel>
    </div>
    <div className="workspace-task-section" hidden={task !== 'reference'}>
      <DeferredPanel open={open && task === 'reference'} name="参考图地形">
        <ReferenceMapPanel active={open && task === 'reference'} disabled={independentGenerationDisabled} onAdopt={onAdoptReference}/>
      </DeferredPanel>
    </div>
  </GenerationDialog>
}
