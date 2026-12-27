import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterSceneForAudience, resolvePlanViewSlice, type PlanElevationLandmark } from '@sceneweave/core'
import { PlanElevationNotice } from './PlanElevationControl.js'
import { planElevationRange, snapPlanElevation, stepPlanElevation } from './plan-elevation-scale.js'

const landmarks: PlanElevationLandmark[] = [
  { elevationMm: -3520, kind: 'floor', label: 'Harbor' },
  { elevationMm: 0, kind: 'floor', label: 'Gate' },
  { elevationMm: 4180, kind: 'floor', label: 'Rampart' },
]

describe('plan elevation ruler', () => {
  it('leaves room below the lowest floor and includes an exact value entered beyond the visible landmarks', () => {
    expect(planElevationRange({ elevationMm: 13000, autoElevationMm: -1500, landmarks }))
      .toEqual({ min: -4520, max: 13000 })
    expect(planElevationRange({ elevationMm: -12000, autoElevationMm: 8000, landmarks }))
      .toEqual({ min: -12000, max: 8000 })
  })

  it('snaps near a landmark and lets the next keyboard step leave that landmark', () => {
    expect(snapPlanElevation(-3600, landmarks, 100)).toBe(-3520)
    expect(snapPlanElevation(-3600, landmarks, 50)).toBe(-3600)
    expect(stepPlanElevation(-4500, 4400, landmarks)).toBe(-3520)
    expect(stepPlanElevation(-3520, -3420, landmarks)).toBe(-3420)
    expect(stepPlanElevation(4500, -4000, landmarks)).toBe(4180)
  })

  it('offers the visible lower floor only when the height has a visible floor', () => {
    const doc = createBlankWorld()
    doc.floors.push({ ...doc.floors[0], id: 'deck', index: 1, elevationMm: 12000 })
    const scene = filterSceneForAudience(doc, 'gm')
    function notice(activeFloorId: string, elevationMm: number) {
      return renderToStaticMarkup(createElement(PlanElevationNotice, {
        slice: resolvePlanViewSlice(scene, activeFloorId, { elevationMm, belowMode: 'depth-fade', aboveCue: 'shadow' }),
        onChange: () => {}, onFloorChange: () => {},
      }))
    }
    expect(notice('deck', 10000)).toContain('切到下方可见层')
    const empty = notice('deck', -1000)
    expect(empty).toContain('此高度下没有可见楼层')
    expect(empty).toContain('恢复自动高度')
    expect(empty).not.toContain('切到下方可见层')
    expect(notice('ground', 12000)).toContain('覆盖处不可编辑')
  })
})
