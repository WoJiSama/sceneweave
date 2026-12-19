import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience } from '@sceneweave/core'
import { buildUvttDocument } from './uvtt-exporter.js'

describe('UVTT portal sight state', () => {
  it('uses effectiveOpeningBlocksSight for portal closed state', () => {
    const doc = createBlankWorld({ theme: 'indoor' })
    doc.walls.push({
      id: 'w',
      floorId: 'ground',
      startMm: { x: 0, y: 0 },
      endMm: { x: 8000, y: 0 },
      thicknessMm: 200,
      heightMm: 2700,
      elevationMm: 0,
      style: 'tavern-masonry',
      roomIds: [],
      blocksSight: true,
      blocksMovement: true,
      openings: [
        {
          id: 'arch', wallId: 'w', kind: 'door', style: 'archway', centerOffsetMm: 1500, widthMm: 1000,
          sillMm: 0, heightMm: 2100, state: 'closed', locked: false, secret: false, revealed: false,
        },
        {
          id: 'bars', wallId: 'w', kind: 'door', style: 'iron-bars', centerOffsetMm: 3500, widthMm: 1000,
          sillMm: 0, heightMm: 2100, state: 'closed', locked: false, secret: false, revealed: false,
        },
        {
          id: 'shuttered', wallId: 'w', kind: 'window', style: 'shuttered', centerOffsetMm: 5500, widthMm: 1000,
          sillMm: 900, heightMm: 1000, state: 'closed', locked: false, secret: false, revealed: false,
        },
        {
          id: 'locked-open', wallId: 'w', kind: 'door', centerOffsetMm: 7000, widthMm: 900,
          sillMm: 0, heightMm: 2100, state: 'open', locked: true, secret: false, revealed: false,
        },
      ],
    })
    const uvtt = buildUvttDocument(filterWorldForAudience(doc, 'player'))
    expect(uvtt.portals.map(p => p.closed)).toEqual([false, false, true, true])
  })
})
