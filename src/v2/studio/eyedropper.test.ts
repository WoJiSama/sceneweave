import { describe, expect, it } from 'vitest'
import {
  createBlankWorld,
  filterWorldForAudience,
  type DistrictV2,
  type WorldDocumentV2,
} from '@sceneweave/core'
import { describeHit2D, sampleEyedropperTarget } from './eyedropper.js'

function createSampleWorld(): WorldDocumentV2 {
  const doc = createBlankWorld()
  const floorId = doc.floors[0].id
  return {
    ...doc,
    packId: 'fantasy-medieval',
    buildings: [
      {
        id: 'b-inn',
        floorId,
        name: '余烬酒馆',
        roomIds: ['r-hall'],
        wallStyle: 'plaster-timber',
        visibility: 'public',
        roof: { style: 'gable', material: 'terracotta', overhangMm: 300, pitchDeg: 32, ridgeAxis: 'auto' },
      },
    ],
    rooms: [
      {
        id: 'r-hall',
        floorId,
        buildingId: 'b-inn',
        name: '酒馆大厅',
        purpose: 'hall',
        polygonMm: [
          { x: 0, y: 0 },
          { x: 6000, y: 0 },
          { x: 6000, y: 4000 },
          { x: 0, y: 4000 },
        ],
        elevationMm: 0,
        floorMaterial: 'wood-floor',
        visibility: 'public',
      },
      {
        id: 'r-secret',
        floorId,
        name: '',
        purpose: 'vault',
        polygonMm: [
          { x: 6000, y: 0 },
          { x: 8000, y: 0 },
          { x: 8000, y: 2000 },
          { x: 6000, y: 2000 },
        ],
        elevationMm: 0,
        floorMaterial: 'stone-floor',
        visibility: 'gm',
      },
    ],
    walls: [
      {
        id: 'w-north',
        floorId,
        buildingId: 'b-inn',
        startMm: { x: 0, y: 0 },
        endMm: { x: 6000, y: 0 },
        thicknessMm: 220,
        heightMm: 3200,
        elevationMm: 0,
        style: 'tavern-masonry',
        roomIds: ['r-hall'],
        blocksSight: true,
        blocksMovement: true,
        openings: [
          {
            id: 'op-door',
            wallId: 'w-north',
            kind: 'door',
            centerOffsetMm: 1800,
            widthMm: 1200,
            sillMm: 0,
            heightMm: 2200,
            state: 'closed',
            locked: false,
            secret: false,
            revealed: true,
            style: 'double',
          },
          {
            id: 'op-secret',
            wallId: 'w-north',
            kind: 'door',
            centerOffsetMm: 4200,
            widthMm: 950,
            sillMm: 0,
            heightMm: 2100,
            state: 'closed',
            locked: false,
            secret: true,
            revealed: false,
            name: '书架暗门',
            style: 'single',
          },
          {
            id: 'op-win',
            wallId: 'w-north',
            kind: 'window',
            centerOffsetMm: 3000,
            widthMm: 1100,
            sillMm: 900,
            heightMm: 1200,
            state: 'closed',
            locked: false,
            secret: false,
            revealed: true,
            style: 'mullion',
          },
        ],
      },
    ],
    terrainAreas: [
      {
        id: 'ta-forest',
        floorId,
        kind: 'ground',
        polygonMm: [
          { x: -4000, y: -4000 },
          { x: 0, y: -4000 },
          { x: 0, y: 4000 },
          { x: -4000, y: 4000 },
        ],
        elevationMm: 0,
        priority: 1,
        material: 'ground-grass',
        visibility: 'public',
      },
      {
        id: 'ta-meadow',
        floorId,
        kind: 'ground',
        polygonMm: [
          { x: 0, y: 4000 },
          { x: 6000, y: 4000 },
          { x: 6000, y: 8000 },
          { x: 0, y: 8000 },
        ],
        elevationMm: 0,
        priority: 1,
        material: 'ground-grass',
        visibility: 'public',
      },
      {
        id: 'ta-river',
        floorId,
        kind: 'water',
        polygonMm: [
          { x: -4000, y: 4000 },
          { x: 0, y: 4000 },
          { x: 0, y: 8000 },
          { x: -4000, y: 8000 },
        ],
        elevationMm: -200,
        priority: 2,
        material: 'water-stream',
        visibility: 'public',
        fluid: { liquid: 'lava', mode: 'river', bank: 'rock' },
      },
    ],
    paths: [
      {
        id: 'p-road',
        floorId,
        kind: 'road',
        centerlineMm: [
          { x: 0, y: 5000 },
          { x: 6000, y: 5000 },
        ],
        widthMm: 1800,
        elevationMm: 10,
        material: 'path-cobble',
        visibility: 'public',
        mapLabel: { name: '国王大道' },
      },
      {
        id: 'p-bridge',
        floorId,
        kind: 'bridge',
        centerlineMm: [
          { x: -4000, y: 5000 },
          { x: 0, y: 5000 },
        ],
        widthMm: 2000,
        elevationMm: 150,
        material: 'bridge-timber',
        visibility: 'public',
      },
    ],
    props: [
      {
        id: 'pr-table',
        floorId,
        name: ' oak table',
        category: 'trestle-table',
        packId: 'cyberpunk-industrial',
        positionMm: { x: 2000, y: 2000 },
        elevationMm: 0,
        rotationDeg: 90,
        scale: 1.25,
        mirrored: true,
        sizeMm: { width: 1800, depth: 800, height: 760 },
        layer: 'object',
        visibility: 'public',
        packAssetId: 'cyberpunk-industrial:models/table.glb',
        glow: { color: '#ffaa55', radiusMm: 2000, intensity: 0.8, flicker: 0.1 },
      },
      {
        id: 'pr-unnamed',
        floorId,
        name: '   ',
        category: 'street-lamp',
        packId: 'modern-urban',
        positionMm: { x: 1000, y: 1000 },
        elevationMm: 0,
        rotationDeg: 0,
        sizeMm: { width: 520, depth: 520, height: 2750 },
        layer: 'object',
        visibility: 'public',
      },
    ],
    lights: [
      {
        id: 'lt-hearth',
        floorId,
        positionMm: { x: 3000, y: 2000 },
        elevationMm: 1400,
        color: '#ff9944',
        radiusMm: 4500,
        intensity: 1.3,
        flicker: 0.15,
        visibility: 'gm',
      },
    ],
    notes: [
      {
        id: 'nt-clue',
        floorId,
        positionMm: { x: 2500, y: 1500 },
        title: '墙缝中的信笺',
        text: '隐藏线索正文',
        kind: 'clue',
        visibility: 'gm',
      },
      {
        id: 'nt-textonly',
        floorId,
        positionMm: { x: 3500, y: 1500 },
        text: '一段很长的地图注记内容用来验证截断后备标题是否正常显示在这里',
        kind: 'note',
        visibility: 'public',
      },
    ],
    privacyMasks: [
      {
        id: 'pm-1',
        floorId,
        polygonMm: [
          { x: 6000, y: 0 },
          { x: 8000, y: 0 },
          { x: 8000, y: 2000 },
          { x: 6000, y: 2000 },
        ],
        preservePublicRooms: true,
      },
    ],
    districts: [
      {
        areaId: 'ta-forest',
        floorId,
        anchorMm: { x: -2000, y: 0 },
        kind: 'forest',
        seed: 42,
        density: 68,
        side: 'both',
        plateauHeightMm: 1200,
        waterForm: 'auto',
        members: [],
      } satisfies DistrictV2,
    ],
  }
}

describe('describeHit2D', () => {
  const doc = createSampleWorld()
  const gmView = filterWorldForAudience(doc, 'gm')
  const playerView = filterWorldForAudience(doc, 'player')

  it('describes every entity kind cleanly in GM view', () => {
    expect(describeHit2D(gmView, { kind: 'prop', id: 'pr-table' })).toEqual({
      title: 'oak table',
      kindLabel: '物件',
    })
    expect(describeHit2D(gmView, { kind: 'prop', id: 'pr-unnamed' })).toEqual({
      title: '市政 LED 路灯',
      kindLabel: '物件',
    })
    expect(describeHit2D(gmView, { kind: 'room', id: 'r-hall' })).toEqual({
      title: '酒馆大厅',
      kindLabel: '房间',
    })
    expect(describeHit2D(gmView, { kind: 'room', id: 'r-secret' })).toEqual({
      title: '石地板房间',
      kindLabel: '秘密房间',
    })
    expect(describeHit2D(gmView, { kind: 'wall', id: 'w-north' })).toEqual({
      title: '酒馆砌石',
      kindLabel: '墙体',
    })
    expect(describeHit2D(gmView, { kind: 'opening', id: 'op-door', wallId: 'w-north' })).toEqual({
      title: '双开大门',
      kindLabel: '门',
    })
    expect(describeHit2D(gmView, { kind: 'opening', id: 'op-secret', wallId: 'w-north' })).toEqual({
      title: '书架暗门',
      kindLabel: '暗门',
    })
    expect(describeHit2D(gmView, { kind: 'opening', id: 'op-win', wallId: 'w-north' })).toEqual({
      title: '格棂窗',
      kindLabel: '窗',
    })
    expect(describeHit2D(gmView, { kind: 'path', id: 'p-road' })).toEqual({
      title: '国王大道',
      kindLabel: '道路',
    })
    expect(describeHit2D(gmView, { kind: 'path', id: 'p-bridge' })).toEqual({
      title: '桥面木板桥梁',
      kindLabel: '桥梁',
    })
    expect(describeHit2D(gmView, { kind: 'terrainArea', id: 'ta-forest' }, doc.districts)).toEqual({
      title: '森林分区',
      kindLabel: '生态分区',
    })
    expect(describeHit2D(gmView, { kind: 'terrainArea', id: 'ta-meadow' }, doc.districts)).toEqual({
      title: '草地地表',
      kindLabel: '地表',
    })
    expect(describeHit2D(gmView, { kind: 'terrainArea', id: 'ta-river' }, doc.districts)).toEqual({
      title: '熔岩',
      kindLabel: '水域',
    })
    expect(describeHit2D(gmView, { kind: 'light', id: 'lt-hearth' })).toEqual({
      title: '光源 · 4.5 m',
      kindLabel: '私密光源',
    })
    expect(describeHit2D(gmView, { kind: 'note', id: 'nt-clue' })).toEqual({
      title: '墙缝中的信笺',
      kindLabel: '线索',
    })
    expect(describeHit2D(gmView, { kind: 'note', id: 'nt-textonly' }).title.length).toBeLessThanOrEqual(24)
    expect(describeHit2D(gmView, { kind: 'privacyMask', id: 'pm-1' })).toEqual({
      title: '玩家遮罩',
      kindLabel: '遮罩',
    })
  })

  it('never leaks district ecology metadata in player view and survives missing entities', () => {
    expect(describeHit2D(playerView, { kind: 'terrainArea', id: 'ta-forest' }, doc.districts)).toEqual({
      title: '草地地表',
      kindLabel: '地表',
    })
    expect(describeHit2D(playerView, { kind: 'room', id: 'r-secret' })).toEqual({
      title: '房间',
      kindLabel: '房间',
    })
    expect(describeHit2D(playerView, { kind: 'opening', id: 'op-secret', wallId: 'w-north' })).toEqual({
      title: '门窗',
      kindLabel: '门窗',
    })
    expect(describeHit2D(gmView, { kind: 'prop', id: 'missing' })).toEqual({ title: '物件', kindLabel: '物件' })
    expect(describeHit2D(gmView, { kind: 'wall', id: 'missing' })).toEqual({ title: '墙体', kindLabel: '墙体' })
    expect(describeHit2D(gmView, { kind: 'path', id: 'missing' })).toEqual({ title: '路径', kindLabel: '路径' })
    expect(describeHit2D(gmView, { kind: 'terrainArea', id: 'missing' })).toEqual({ title: '地表', kindLabel: '地表' })
    expect(describeHit2D(gmView, { kind: 'light', id: 'missing' })).toEqual({ title: '光源', kindLabel: '光源' })
    expect(describeHit2D(gmView, { kind: 'note', id: 'missing' })).toEqual({ title: '注记', kindLabel: '注记' })
  })
})

describe('sampleEyedropperTarget', () => {
  const doc = createSampleWorld()
  const gmView = filterWorldForAudience(doc, 'gm')
  const playerView = filterWorldForAudience(doc, 'player')

  it('returns null for null hit, privacy mask, missing entity, or non-GM audience', () => {
    expect(sampleEyedropperTarget(gmView, null, doc.districts)).toBeNull()
    expect(sampleEyedropperTarget(gmView, { kind: 'privacyMask', id: 'pm-1' }, doc.districts)).toBeNull()
    expect(sampleEyedropperTarget(gmView, { kind: 'prop', id: 'missing' }, doc.districts)).toBeNull()
    expect(sampleEyedropperTarget(playerView, { kind: 'prop', id: 'pr-table' }, doc.districts)).toBeNull()
    expect(sampleEyedropperTarget(playerView, { kind: 'room', id: 'r-hall' }, doc.districts)).toBeNull()
  })

  it('samples every EyedropperSample variant faithfully', () => {
    const propSample = sampleEyedropperTarget(gmView, { kind: 'prop', id: 'pr-table' })
    expect(propSample).toEqual({
      kind: 'prop',
      label: 'oak table',
      category: 'trestle-table',
      packId: 'cyberpunk-industrial',
      propName: 'oak table',
      rotationDeg: 90,
      scale: 1.25,
      sizeMm: { width: 1800, depth: 800, height: 760 },
      layer: 'object',
      mirrored: true,
      packAssetId: 'cyberpunk-industrial:models/table.glb',
      glow: { color: '#ffaa55', radiusMm: 2000, intensity: 0.8, flicker: 0.1 },
    })
    // Ensure cloned objects do not share references with the source view
    if (propSample?.kind === 'prop') {
      expect(propSample.sizeMm).not.toBe(gmView.props[0].sizeMm)
      expect(propSample.glow).not.toBe(gmView.props[0].glow)
    }

    expect(sampleEyedropperTarget(gmView, { kind: 'room', id: 'r-hall' })).toEqual({
      kind: 'room',
      label: '酒馆大厅',
      floorMaterial: 'wood-floor',
      wallStyle: 'plaster-timber',
      visibility: 'public',
    })

    expect(sampleEyedropperTarget(gmView, { kind: 'wall', id: 'w-north' })).toEqual({
      kind: 'wall',
      label: '酒馆砌石',
      style: 'tavern-masonry',
      thicknessMm: 220,
      heightMm: 3200,
    })

    expect(sampleEyedropperTarget(gmView, { kind: 'opening', id: 'op-secret', wallId: 'w-north' })).toEqual({
      kind: 'opening',
      label: '书架暗门',
      openingKind: 'door',
      style: 'single',
      widthMm: 950,
      heightMm: 2100,
      sillMm: 0,
      secret: true,
    })

    expect(sampleEyedropperTarget(gmView, { kind: 'path', id: 'p-road' })).toEqual({
      kind: 'path',
      label: '国王大道',
      pathKind: 'road',
      material: 'path-cobble',
      widthMm: 1800,
    })

    expect(sampleEyedropperTarget(gmView, { kind: 'terrainArea', id: 'ta-forest' }, doc.districts)).toEqual({
      kind: 'district',
      label: '森林分区',
      districtKind: 'forest',
      density: 68,
      seed: 42,
      waterForm: 'auto',
      plateauHeightMm: 1200,
    })

    expect(sampleEyedropperTarget(gmView, { kind: 'terrainArea', id: 'ta-meadow' }, doc.districts)).toEqual({
      kind: 'terrain',
      label: '草地地表',
      terrainKind: 'ground',
      material: 'ground-grass',
    })

    expect(sampleEyedropperTarget(gmView, { kind: 'terrainArea', id: 'ta-river' }, doc.districts)).toEqual({
      kind: 'terrain',
      label: '熔岩',
      terrainKind: 'water',
      material: 'water-stream',
      fluidLiquid: 'lava',
      fluidMode: 'river',
    })

    expect(sampleEyedropperTarget(gmView, { kind: 'light', id: 'lt-hearth' })).toEqual({
      kind: 'light',
      label: '光源 · 4.5 m',
      color: '#ff9944',
      radiusMm: 4500,
      intensity: 1.3,
      elevationMm: 1400,
      flicker: 0.15,
      visibility: 'gm',
    })

    expect(sampleEyedropperTarget(gmView, { kind: 'note', id: 'nt-clue' })).toEqual({
      kind: 'note',
      label: '墙缝中的信笺',
    })
  })
})
