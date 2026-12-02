import type { AnnotationCommand } from '../../shared/commands/annotations.js'
import type { PlayerCoverageIssue } from '../../shared/projection/projection.js'
import { privacyMaskRectangles } from './privacy-mask-rectangles.js'

type UpsertMask = Extract<AnnotationCommand, { type: 'upsertManualMask' }>

export function coverageMaskCommands(issues: readonly PlayerCoverageIssue[], floorId: string, layerId: string | undefined,
  nextId: () => string, reuseId?: string, preservePublicRooms = false): UpsertMask[] {
  if (issues.some(issue => issue.floorId !== floorId)) throw new Error('请在各自楼层分别补齐遮罩。')
  const needed = privacyMaskRectangles(issues.flatMap(issue => issue.missingBoundsMm))
    .sort((a, b) => b.width * b.height - a.width * a.height || a.x - b.x || a.y - b.y)
  return needed.map((boundsMm, index) => ({
    type: 'upsertManualMask', id: index === 0 && reuseId !== undefined ? reuseId : nextId(), floorId, boundsMm,
    ...(layerId === undefined ? {} : { layerId }),
    ...(preservePublicRooms ? { preservePublicRooms: true } : {}),
  }))
}
