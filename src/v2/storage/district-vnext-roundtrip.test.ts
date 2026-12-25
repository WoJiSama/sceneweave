import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, parseWorldBlueprint, type DistrictV2, type PointMm } from '@sceneweave/core'
import { exportProjectArchiveV2, importProjectArchiveV2 } from './project-archive.js'
import { createProjectStorage } from './project-db.js'

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACnRFWHRUaXRsZQBGZXJuzTwFfAAAAA1JREFUeJxjSA7Q+A8AA9AB23CwUsUAAAAASUVORK5CYII='
const p = (x: number, y: number): PointMm => ({ x, y })

function documentWithDistricts() {
  const doc = createBlankWorld({ widthMm: 18000, heightMm: 10000 })
  const floorId = doc.floors[0].id
  const ground = doc.terrainAreas[0]
  const id = 'woodland-seam-tree'
  const second = [{ x: 8000, y: 0 }, { x: 18000, y: 0 }, { x: 18000, y: 10000 }, { x: 8000, y: 10000 }]
  doc.assets.texture = { id: 'texture', mimeType: 'image/png', dataUrl: png }
  ground.textureAssetId = 'texture'
  ground.polygonMm = [p(0, 0), p(8000, 0), p(8000, 10000), p(0, 10000)]
  doc.props.push({
    id, floorId, visibility: 'public', category: 'pine-tree', layer: 'canopy', positionMm: p(7850, 4400),
    elevationMm: 0, sizeMm: { width: 1200, depth: 1000, height: 2500 }, rotationDeg: 15, name: '缝边松',
    volumeKind: 'tree', publicBackdrop: true, isDecoration: true,
  })
  const rules: Pick<DistrictV2, 'floorId' | 'kind' | 'side' | 'density' | 'seed'> = {
    floorId, kind: 'forest', side: 'both', density: 63, seed: -1203,
  }
  doc.districts = [
    { ...rules, id: 'forest-left', areaId: ground.id, domain: { kind: 'ground', areaId: ground.id },
      originKey: 'forest-source', anchorMm: p(0, 0), members: [
        { kind: 'prop', slot: 'tree:2:1', entityId: id, seamHeld: true, seamEdgeMm: [p(8000, 0), p(8000, 10000)] },
        { kind: 'prop', slot: 'plant:3:5', clearedId: 'removed-fern', clearedAnchorMm: p(3600, 4700), originKey: 'original-fern-grid' },
      ],
    },
    { ...rules, id: 'forest-right', areaId: 'forest-right',
      domain: { kind: 'outline', polygonMm: second, visibility: 'public', elevationMm: 0 },
      originKey: 'forest-source', anchorMm: p(8000, 0), members: [],
    },
  ]
  return parseWorldBlueprint(doc)
}

describe('DistrictVNext 存档往返', () => {
  it('ZIP 与 IndexedDB 保留作用域、来源、切缝槽位和真实素材', async () => {
    const doc = documentWithDistricts()
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    try {
      const storage = createProjectStorage()
      await storage.saveProject(doc)
      const fromDb = await storage.loadProject(doc.id)
      expect(fromDb).toStrictEqual(doc)
      const fromZip = importProjectArchiveV2(exportProjectArchiveV2(fromDb!))
      expect(fromZip).toStrictEqual(doc)
      expect(fromZip.assets.texture.dataUrl).toBe(png)
      expect(fromZip.districts?.[0]).toMatchObject({
        id: 'forest-left', originKey: 'forest-source',
        members: [
          { seamHeld: true, seamEdgeMm: [p(8000, 0), p(8000, 10000)] },
          { clearedId: 'removed-fern', clearedAnchorMm: p(3600, 4700), originKey: 'original-fern-grid' },
        ],
      })
      expect(fromZip.districts?.[1].domain).toMatchObject({ kind: 'outline' })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('旧版区划无须显式作用域或新槽位字段', () => {
    const doc = createBlankWorld()
    const ground = doc.terrainAreas[0]
    doc.districts = [{ areaId: ground.id, floorId: ground.floorId, anchorMm: p(0, 0), kind: 'meadow',
      seed: 3, density: 60, side: 'both', members: [{ kind: 'prop', slot: 'plant:1:1', clearedId: 'legacy-fern' }] }]
    expect(importProjectArchiveV2(exportProjectArchiveV2(doc)).districts).toStrictEqual(doc.districts)
  })
})
