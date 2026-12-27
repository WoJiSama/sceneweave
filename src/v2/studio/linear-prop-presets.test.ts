import { describe, expect, it } from 'vitest'
import { propSchema, type PointMm } from '@sceneweave/core'
import {
  getLinearPropPreset, LINEAR_PROP_PRESETS, planLinearPropPlacements,
  type LinearPropPresetId,
} from './linear-prop-presets.js'

const EXPECTED_IDS: LinearPropPresetId[] = [
  'wooden-fence',
  'stone-wall',
  'bookshelf-row',
  'pillar-row',
  'crate-line',
  'torch-row',
  'stalagmites',
  'hedge-row',
]

describe('线性物件笔刷预设', () => {
  it('导出 8 个预设且每个预设生成合法的 PropV2 记录', () => {
    expect(LINEAR_PROP_PRESETS.map(p => p.id)).toEqual(EXPECTED_IDS)
    const stroke: PointMm[] = [{ x: 0, y: 0 }, { x: 6000, y: 0 }]

    for (const preset of LINEAR_PROP_PRESETS) {
      const props = planLinearPropPlacements(stroke, preset.id, {
        floorId: 'f1',
        layerId: 'layer-1',
        packId: 'fantasy-medieval',
        visibility: 'gm',
        elevationMm: 250,
        seed: 7,
      })
      expect(props.length).toBeGreaterThan(0)
      for (const prop of props) {
        expect(prop).not.toHaveProperty('id')
        expect(propSchema.safeParse({ ...prop, id: 'linear-test' }).success).toBe(true)
        expect(preset.categories).toContain(prop.category)
        expect(prop.floorId).toBe('f1')
        expect(prop.layerId).toBe('layer-1')
        expect(prop.packId).toBe('fantasy-medieval')
        expect(prop.visibility).toBe('gm')
        expect(prop.elevationMm).toBe(250)
        expect(prop.supportElevationMm).toBe(250)
        expect(prop.nameOrigin).toBe('generated')
        expect(Number.isSafeInteger(prop.positionMm.x)).toBe(true)
        expect(Number.isSafeInteger(prop.positionMm.y)).toBe(true)
      }
    }
  })

  it('按直线与 L 形折线切线方向均匀排布并支持自定义间距', () => {
    const straight = planLinearPropPlacements(
      [{ x: 0, y: 0 }, { x: 6000, y: 0 }],
      'wooden-fence',
      { floorId: 'f1', jitter: false },
    )
    expect(straight).toHaveLength(4)
    expect(straight.map(p => p.positionMm)).toEqual([
      { x: 750, y: 0 },
      { x: 2250, y: 0 },
      { x: 3750, y: 0 },
      { x: 5250, y: 0 },
    ])
    expect(straight.every(p => p.rotationDeg === 0)).toBe(true)

    const lShape = planLinearPropPlacements(
      [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 3000 }],
      'wooden-fence',
      { floorId: 'f1', spacingMm: 1500, jitter: false },
    )
    expect(lShape).toHaveLength(4)
    expect(lShape.slice(0, 2).every(p => p.rotationDeg === 0 && p.positionMm.y === 0)).toBe(true)
    expect(lShape.slice(2).every(p => p.rotationDeg === 90 && p.positionMm.x === 3000)).toBe(true)
  })

  it('随机扰动具有确定性，关闭扰动时保持严格几何对齐', () => {
    const stroke: PointMm[] = [{ x: 0, y: 0 }, { x: 5200, y: 1200 }]
    const a = planLinearPropPlacements(stroke, 'stalagmites', { floorId: 'f1', seed: 123 })
    const b = planLinearPropPlacements(stroke, 'stalagmites', { floorId: 'f1', seed: 123 })
    const c = planLinearPropPlacements(stroke, 'stalagmites', { floorId: 'f1', seed: 456 })
    expect(a).toStrictEqual(b)
    expect(a.map(p => p.positionMm)).not.toEqual(c.map(p => p.positionMm))
    for (const p of a) {
      expect(p.scale).toBeGreaterThanOrEqual(0.7)
      expect(p.scale).toBeLessThanOrEqual(1.25)
    }

    const strict = planLinearPropPlacements(stroke, 'stalagmites', { floorId: 'f1', jitter: false, seed: 123 })
    expect(strict.every(p => p.scale === undefined)).toBe(true)
    expect(new Set(strict.map(p => p.rotationDeg)).size).toBe(1)
  })

  it('火把列预设携带暖色闪烁火光且不共享可变引用', () => {
    const props = planLinearPropPlacements(
      [{ x: 0, y: 0 }, { x: 6000, y: 0 }],
      'torch-row',
      { floorId: 'f1' },
    )
    expect(props).toHaveLength(2)
    expect(props[0].glow).toMatchObject({ color: '#ffa45b', radiusMm: 3200, intensity: 1, flicker: 0.14 })
    props[0].glow!.radiusMm = 999
    expect(props[1].glow!.radiusMm).toBe(3200)
    expect(getLinearPropPreset('torch-row').defaultGlow!.radiusMm).toBe(3200)
  })

  it('正确处理空轨迹、单点及短于间距的拖拽', () => {
    expect(planLinearPropPlacements([], 'pillar-row', { floorId: 'f1' })).toEqual([])
    const single = planLinearPropPlacements([{ x: 400, y: 600 }], 'bookshelf-row', { floorId: 'f1', jitter: false })
    expect(single).toHaveLength(1)
    expect(single[0].positionMm).toEqual({ x: 400, y: 600 })
    const short = planLinearPropPlacements([{ x: 0, y: 0 }, { x: 600, y: 0 }], 'pillar-row', { floorId: 'f1', jitter: false })
    expect(short).toHaveLength(1)
    expect(short[0].positionMm).toEqual({ x: 300, y: 0 })
  })
})
