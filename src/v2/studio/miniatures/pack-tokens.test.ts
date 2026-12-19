import { afterEach, describe, expect, it, vi } from 'vitest'
import { ARCHIVE_LIMITS } from '@sceneweave/core'
import { listInstalledPackTokens, preparePackToken } from './pack-tokens.js'

const packId = 'fantasy-medieval'
const root = `${import.meta.env.BASE_URL}assets/packs/${packId}/`
const token = {
  id: 'quaternius-token-ranger-f-olive', name: '游侠 · 女（苔绿）', group: '奇幻角色（CC0）',
  file: 'models/token-ranger-f-olive.glb', thumbnail: 'thumbnails/token-ranger-f-olive.png',
  license: 'CC0-1.0', sizeMm: { width: 720, depth: 680, height: 1810 }, baseFootprintMm: 680,
}
const installed = {
  ...token, key: `${packId}/${token.id}`, modelUrl: root + token.file, thumbnailUrl: root + token.thumbnail,
}
const manifest = {
  format: 'sceneweave-pack-assets', schemaVersion: 1, packId, version: 'v1',
  license: 'CC0-1.0', attribution: 'Quaternius (CC0)', models: [], tokens: [token],
}
const footprint = { mode: 'cells', columns: 2, rows: 2 } as const

afterEach(() => { vi.unstubAllGlobals() })

describe('installed CC0 tokens in the 2D editor', () => {
  it('requests only eligible, installed manifests and keeps other packs available offline', async () => {
    const request = vi.fn(async (url: string) => {
      if (url !== root + 'manifest.json') throw new Error('offline')
      return Response.json(manifest)
    })
    vi.stubGlobal('fetch', request)
    expect(await listInstalledPackTokens()).toEqual([])
    expect(request).not.toHaveBeenCalled()
    expect(await listInstalledPackTokens([packId, '../other', packId, 'missing'])).toEqual([installed])
    expect(request).toHaveBeenCalledTimes(2)
  })

  it.each([
    { packId: 'different-pack' }, { license: 'unknown' }, { tokens: [token, token] },
    { tokens: [{ ...token, license: 'unknown' }] }, { tokens: [{ ...token, thumbnail: undefined }] },
    { tokens: [{ ...token, file: '../external.glb' }] }, { tokens: [{ ...token, thumbnail: 'https://external/x.png' }] },
    { tokens: [{ ...token, thumbnail: 'thumbnails/../image.png' }] }, { tokens: [{ ...token, thumbnail: 'photo.jpg' }] },
    { tokens: [{ ...token, baseFootprintMm: -2 }] },
  ])('ignores unsupported metadata %#', async invalid => {
    vi.stubGlobal('fetch', async () => Response.json({ ...manifest, ...invalid }))
    expect(await listInstalledPackTokens([packId])).toEqual([])
  })

  it('validates the embedded model before preparing an editable stamp', async () => {
    vi.stubGlobal('fetch', async () => new Response('invalid model'))
    await expect(preparePackToken(installed, footprint)).rejects.toThrow(/GLB/)
  })

  it('rejects oversized media before reading the response body', async () => {
    const response = new Response('small', { headers: { 'content-length': String(ARCHIVE_LIMITS.imageBytes + 1) } })
    vi.stubGlobal('fetch', async () => response)
    await expect(preparePackToken(installed, footprint)).rejects.toThrow(/20 MiB/)
    expect(response.bodyUsed).toBe(false)
  })
})
