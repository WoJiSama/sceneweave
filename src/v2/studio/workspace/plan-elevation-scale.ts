import type { PlanElevationLandmark, ResolvedPlanViewSlice } from '@sceneweave/core'

export function planElevationRange({ elevationMm, autoElevationMm, landmarks }: Pick<
  ResolvedPlanViewSlice, 'elevationMm' | 'autoElevationMm' | 'landmarks'
>) {
  const lowest = landmarks[0]?.elevationMm ?? autoElevationMm
  const highest = landmarks.at(-1)?.elevationMm ?? autoElevationMm
  const lead = Math.max(1000, Math.round((highest - lowest) * .06))
  return {
    min: Math.min(elevationMm, autoElevationMm, Math.max(-Number.MAX_SAFE_INTEGER, lowest - lead)),
    max: Math.max(elevationMm, autoElevationMm, highest),
  }
}

export function snapPlanElevation(mm: number, landmarks: readonly PlanElevationLandmark[], toleranceMm: number) {
  let distance = toleranceMm
  let snapped = mm
  for (const mark of landmarks) {
    const gap = Math.abs(mark.elevationMm - mm)
    if (gap >= distance) continue
    snapped = mark.elevationMm
    distance = gap
  }
  return snapped
}

export function stepPlanElevation(mm: number, next: number, landmarks: readonly PlanElevationLandmark[]) {
  const crossed = next > mm
    ? landmarks.find(mark => mark.elevationMm > mm && mark.elevationMm <= next)
    : landmarks.findLast(mark => mark.elevationMm < mm && mark.elevationMm >= next)
  return crossed?.elevationMm ?? next
}
