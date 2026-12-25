import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ElasticInsertRequest, FloorV2, Id, PointMm, WorldDocumentV2, WorldStore } from '@sceneweave/core'
import type { MapLinkV2 } from '@sceneweave/storage'
import {
  beginDistrictDraft, commitDistrictDraft, districtPointer, patchDistrictDraft, previewDistrictDraft,
  type DistrictDraft, type DistrictMode,
} from './district-session.js'

interface Session {
  source: WorldDocumentV2
  floorId: Id
  draft: DistrictDraft
}

export function useDistrictEdit(store: WorldStore, doc: WorldDocumentV2, floor: FloorV2, enabled: boolean,
  links: readonly MapLinkV2[] | undefined, apply: (action: () => boolean) => boolean | null) {
  const [session, setSession] = useState<Session>()
  // Pointer moves and release may arrive in the same React batch.
  const pending = useRef<Session | undefined>(undefined)
  const active = enabled && session?.source === doc && session.floorId === floor.id ? session.draft : undefined
  const external = useMemo(() => {
    const items: Array<NonNullable<ElasticInsertRequest['externalLinks']>[number]> = []
    for (const { id, source, target } of links ?? []) {
      if (source.mapId === doc.id) items.push({ id, ...source })
      if (target?.mapId === doc.id) items.push({ id, kind: 'point', ...target })
    }
    return items
  }, [links, doc.id])
  const preview = useMemo(() => active && store.getSnapshot() === doc
    ? previewDistrictDraft(active, store, floor, external) : undefined, [active, store, doc, floor, external])
  function update(draft?: DistrictDraft) {
    pending.current = draft && { draft, source: store.getSnapshot(), floorId: floor.id }
    setSession(pending.current)
  }
  function cancel() { update() }
  useLayoutEffect(() => {
    if (session && !active) cancel()
  }, [active, session])
  function begin(mode: DistrictMode, areaId?: Id) {
    if (store.getSnapshot() === doc) update(beginDistrictDraft(mode, floor, areaId))
  }
  function change(patch: Partial<DistrictDraft>) {
    if (active && store.getSnapshot() === doc) update(patchDistrictDraft(active, patch, floor))
  }
  function confirm() {
    if (!active || !preview?.doc || store.getSnapshot() !== doc) return
    if (apply(() => commitDistrictDraft(active, store, floor, external))) cancel()
  }
  function pointer(phase: 'start' | 'move' | 'end' | 'cancel', point: PointMm) {
    const current = pending.current
    if (!active || current?.source !== doc || store.getSnapshot() !== doc || current.floorId !== floor.id) return
    const draft = districtPointer(current.draft, phase, point, doc, floor)
    if (phase === 'end' && (draft.mode === 'erase' || draft.mode === 'restore')) {
      apply(() => commitDistrictDraft(draft, store, floor, external))
      update({ ...beginDistrictDraft(draft.mode, floor, draft.areaId), radiusMm: draft.radiusMm })
    } else if (draft !== current.draft) update(draft)
  }
  return { active, preview, pointer, begin, change, confirm, cancel }
}
