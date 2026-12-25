import { unzipSync } from 'fflate'
import { Group } from 'three'
import { describe, expect, it, vi } from 'vitest'
import {
  addRoomWithSharedWalls, createBlankWorld, filterWorldForAudience, parseWorldBlueprint, WorldStore,
  type ElasticInsertRequest, type PointMm, type WorldDocumentV2,
} from '@sceneweave/core'
import { fillElasticCavity, planDistrict } from '@sceneweave/generators'
import { buildArchitecture, buildPropNode, ResourceTracker } from '@sceneweave/render-three'
import { exportWorldKitPackZip } from '@sceneweave/worldkit-bridge'
import { createFantasyMedievalPack } from '../packs/fantasy-medieval/index.js'
import { buildEchoisBlueprint } from './echois-exporter.js'
import { exportThreeGroupToGlb } from './glb-plugin.js'
import { buildScene3DBundle } from './scene3d-exporter.js'
import { createUvttExporter } from './uvtt-exporter.js'

const floorId = 'ground'
const p = (x: number, y: number): PointMm => ({ x, y })
const rect = (x: number, y: number, width: number, height: number) =>
  [p(x, y), p(x + width, y), p(x + width, y + height), p(x, y + height)]
const secret = /hidden-vault|Never show the silver key|private-pine|secret-origin|private-forest/
const metadata = /"(?:districts|domain|originKey|seamHeld|seamEdgeMm|forestRole|clearedAnchorMm|ports|boundaryPorts)"\s*:/
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACnRFWHRUaXRsZQBGZXJuzTwFfAAAAA1JREFUeJxjSA7Q+A8AA9AB23CwUsUAAAAASUVORK5CYII='

function worlds(forest: boolean) {
  let publicDoc = createBlankWorld({ widthMm: 24000, heightMm: 16000 })
  const ground = publicDoc.terrainAreas[0]
  publicDoc.privacyMasks = [{ id: 'public-cover', floorId, polygonMm: rect(1000, 1000, 6000, 5500), preservePublicRooms: false }]
  if (forest) publicDoc = planDistrict(publicDoc, { areaId: ground.id, kind: 'forest',
    forestRole: 'backdrop', density: 80, seed: 32, side: 'both' })
  const hidden = addRoomWithSharedWalls(structuredClone(publicDoc), {
    floorId, polygonMm: rect(2000, 2100, 2600, 2200), name: 'hidden-vault', visibility: 'gm',
  }).doc
  hidden.assets['hidden-vault-texture'] = { id: 'hidden-vault-texture', mimeType: 'image/png', dataUrl: png }
  hidden.props.push({
    id: 'private-pine', floorId, visibility: 'gm', category: 'pine-tree', layer: 'canopy', name: 'private-pine',
    textureAssetId: 'hidden-vault-texture', positionMm: p(18000, 7100), elevationMm: 0, rotationDeg: 22,
    sizeMm: { width: 850, depth: 700, height: 1700 },
  })
  hidden.notes.push({ id: 'hidden-vault-note', floorId, positionMm: p(2800, 2800), kind: 'clue', visibility: 'gm',
    text: 'Never show the silver key' })
  hidden.districts = [...hidden.districts ?? [], {
    id: 'private-forest', areaId: 'private-forest', floorId, kind: 'forest', density: 19, seed: 51, side: 'both',
    domain: { kind: 'outline', polygonMm: rect(1000, 1000, 5000, 5200), visibility: 'gm', elevationMm: 0 },
    originKey: 'secret-origin', anchorMm: p(1000, 1000), members: [],
  }]
  return [publicDoc, hidden].map(doc => parseWorldBlueprint(doc))
}

function storeFor(doc: WorldDocumentV2) {
  return new WorldStore(doc, { districtPlanner: planDistrict, elasticCavityFiller: fillElasticCavity })
}

async function expectEqualPlayerExports(a: WorldDocumentV2, b: WorldDocumentV2) {
  const publicA = filterWorldForAudience(a, 'player', floorId)
  const publicB = filterWorldForAudience(b, 'player', floorId)
  expect(publicA.props.some(prop => prop.publicBackdrop)).toBe(true)
  expect(publicB).toStrictEqual(publicA)
  expect(JSON.stringify(publicB)).not.toMatch(secret)
  expect(JSON.stringify(publicB)).not.toMatch(metadata)
  const uvtt = createUvttExporter()
  const [uvttA, uvttB] = await Promise.all([uvtt.exportView(publicA), uvtt.exportView(publicB)])
  expect(uvttB).toEqual(uvttA)
  expect(String(uvttB.data)).not.toMatch(secret)
  expect(String(uvttB.data)).not.toMatch(metadata)
  const bundle = buildScene3DBundle(publicB)
  expect(bundle).toStrictEqual(buildScene3DBundle(publicA))
  expect(JSON.stringify(bundle)).not.toMatch(secret)
  expect(JSON.stringify(bundle)).not.toMatch(metadata)
  const echois = buildEchoisBlueprint(publicB)
  expect(echois).toStrictEqual(buildEchoisBlueprint(publicA))
  expect(echois.json).not.toMatch(secret)
  expect(echois.json).not.toMatch(metadata)
  expect(JSON.stringify(buildScene3DBundle(filterWorldForAudience(b, 'gm', floorId)))).toMatch(secret)
  return [publicA, publicB]
}

async function expectEqualPlayerModelPacks(views: Awaited<ReturnType<typeof expectEqualPlayerExports>>) {
  vi.stubGlobal('FileReader', class {
    result?: ArrayBuffer
    onloadend?: () => void
    readAsArrayBuffer(blob: Blob) {
      void blob.arrayBuffer().then(result => { this.result = result; this.onloadend?.() })
    }
  })
  try {
    const results = []
    for (const view of views) {
      const tracker = new ResourceTracker()
      const pack = createFantasyMedievalPack()
      try {
        const root = new Group()
        root.add(buildArchitecture(view, pack, tracker, 'pure-3d').group)
        for (const prop of view.props) root.add(buildPropNode(prop, view, pack, tracker, 'balanced'))
        const glb = await exportThreeGroupToGlb(root, { playerMasks: view.privacyVolumes })
        const kit = await exportWorldKitPackZip(view, { staticGlbBytes: glb })
        expect(new TextDecoder().decode(glb)).toContain('player-privacy-mask')
        expect(new TextDecoder().decode(glb)).not.toMatch(secret)
        expect(new TextDecoder().decode(glb)).not.toMatch(metadata)
        results.push({ glb, entries: unzipSync(kit.bytes) })
      } finally {
        tracker.disposeAll()
        pack.disposeTextures()
      }
    }
    expect(results[1]).toStrictEqual(results[0])
  } finally {
    vi.unstubAllGlobals()
  }
}

describe('分区编辑的玩家交付隐私', () => {
  it('自由切分保留公开景物并从玩家投影和导出剔除私密作用域', async () => {
    const changed = worlds(true).map(doc => {
      const store = storeFor(doc)
      const id = doc.districts![0].areaId
      const cut = [p(12000, -500), p(11750, 8000), p(12000, 16500)]
      const proposal = store.previewSplitDistrict(id, cut)
      if (!proposal.ok) throw new Error(proposal.reason)
      expect(store.canUndo()).toBe(false)
      expect(store.splitDistrict(id, cut)).toBe(true)
      const result = store.getSnapshot()
      expect(result).toStrictEqual(proposal.doc)
      expect(result.districts!.filter(district => district.id !== 'private-forest')).toHaveLength(2)
      expect(filterWorldForAudience(result, 'player', floorId).props)
        .toEqual(filterWorldForAudience(doc, 'player', floorId).props)
      return result
    })
    await expectEqualPlayerExports(changed[0], changed[1])
  })

  it('弹性插块的公开边界端口、植被、交付几何与私密摆件无关', async () => {
    const request: ElasticInsertRequest = {
      floorId, axis: 'y', scopePolygonMm: rect(12000, 0, 12000, 16000),
      cutCurveMm: [p(12000, 8000), p(15000, 8600), p(21000, 7400), p(24000, 8000)], insertGapMm: 4000,
    }
    const options = { kind: 'auto', seed: 187, density: 90 } as const
    const changed = worlds(false).map(doc => {
      const store = storeFor(doc)
      const proposal = store.previewElasticInsertStrip(request, options)
      if (!proposal.ok) throw new Error(proposal.reason)
      expect(store.canUndo()).toBe(false)
      expect(store.elasticInsertStrip(request, options)).toBe(true)
      const result = store.getSnapshot()
      expect(result).toStrictEqual(proposal.doc)
      expect(result.terrainAreas.find(area => area.id === proposal.cavityGroundId)?.visibility).toBe('public')
      expect(result.districts?.at(-1)?.kind).toBe('meadow')
      return { result, ports: proposal.ports, metrics: proposal.metrics }
    })
    expect(changed[1].ports).toStrictEqual(changed[0].ports)
    expect(changed[1].metrics.newCavityAreaMm2).toBe(changed[0].metrics.newCavityAreaMm2)
    const playerViews = await expectEqualPlayerExports(changed[0].result, changed[1].result)
    await expectEqualPlayerModelPacks(playerViews)
  })
})
