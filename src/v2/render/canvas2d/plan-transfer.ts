import { createGroundTransfer, restoreGroundRuns, type GroundRuns } from '@sceneweave/terrain'
import type { SampleRequest } from './natural-tiles.js'
import type { PlanGroundInput, PlanSectionInput } from './plan-ground.js'

type PlanTask = PlanGroundInput | PlanSectionInput | SampleRequest
export type PlanPacket = PlanTask & { runs?: GroundRuns }

export function postPlanTask(worker: Worker, task: PlanTask) {
  const { pack, runs, buffers } = createGroundTransfer()
  if ('view' in task) task = { ...task, view: pack(task.view) }
  else if (task.scene) task = { ...task, scene: { ...task.scene, floors: task.scene.floors.map(pack) } }
  if (runs.length) worker.postMessage({ ...task, runs } satisfies PlanPacket, buffers)
  else worker.postMessage(task)
}

export function readPlanTask(packet: PlanPacket): PlanTask {
  restoreGroundRuns(packet)
  return packet
}
