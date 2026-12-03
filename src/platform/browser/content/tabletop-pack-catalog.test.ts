import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toBundle } from '../../../application/workspace/project.js'
import { adoptLibraryEntries, extractTemplateFixedContent, prepareLibraryEntry } from '../../../shared/library/content.js'
import { propVolumeSchema } from '../../../shared/model/prop-volume.js'
import { decodeCanonicalPng } from '../../../shared/project/png-rgba.js'
import { createMemoryResources } from '../../../shared/project/resources.js'
import { validateSceneDocument } from '../../../shared/validation/scene.js'
import { validation } from '../runtime.js'
import manifest from './tabletop-pack-manifest.json'

// Vitest runs in Node. Decode the actual shipped RGBA PNGs in software.
vi.mock('../runtime.js', async () => {
  const { createBrowserImagePort } = await import('../images/index.js')
  const { decodeCanonicalPng } = await import('../../../shared/project/png-rgba.js')
  return { validation: { images: { ...createBrowserImagePort(), async decode(bytes: Uint8Array) { return decodeCanonicalPng(bytes) } } } }
})

const packDir = new URL('../../../../public/assets/sceneweave-tabletop/', import.meta.url)
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const readPng = async (file: string) => new Uint8Array(await readFile(new URL(file, packDir)))
const findItem = (key: string) => manifest.items.find(item => item.key === key)!

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('frozen Sceneweave tabletop pack', () => {
  it('ships 48 distinct 512 × 512 PNGs and the exact MIT license recorded in both manifests', async () => {
    const diskManifest = JSON.parse(await readFile(new URL('manifest.json', packDir), 'utf8'))
    const license = await readFile(new URL(manifest.license.file, packDir))
    expect(diskManifest).toEqual(manifest)
    expect(manifest.license.spdx).toBe('MIT')
    expect(license.toString('utf8')).toBe(manifest.license.text)
    expect(sha256(license)).toBe(manifest.license.sha256)

    const { items } = manifest
    expect(items).toHaveLength(48)
    expect(items.filter(item => item.kind === 'material')).toHaveLength(13)
    expect(items.filter(item => item.kind === 'prop')).toHaveLength(35)
    expect(new Set(items.map(item => item.id)).size).toBe(48)
    expect(new Set(items.map(item => item.sha256)).size).toBe(48)
    expect((await readdir(packDir)).sort()).toEqual(['LICENSE.txt', 'manifest.json', ...items.map(item => item.file)].sort())

    for (const item of items) {
      expect([item.width, item.height]).toEqual([512, 512])
      for (const size of [item.worldSizeMm, item.footprintMm]) {
        expect(Number.isSafeInteger(size.width) && size.width > 0).toBe(true)
        expect(Number.isSafeInteger(size.height) && size.height > 0).toBe(true)
      }
      expect(propVolumeSchema.safeParse(item.volume).success).toBe(true)
      expect(item.kind === 'prop' ? item.volume.heightMm > 0 : item.volume.heightMm === 0).toBe(true)
      const png = await readPng(item.file)
      expect(png.byteLength, item.file).toBe(item.bytes)
      expect(sha256(png), item.file).toBe(item.sha256)
      const { width, height, rgba } = decodeCanonicalPng(png)
      expect([width, height], item.file).toEqual([item.width, item.height])
      let opaque = 0
      for (let i = 3; i < rgba.length; i += 4) if (rgba[i] === 255) opaque++
      if (item.kind === 'material') {
        expect(opaque, item.file).toBe(width * height)
      } else {
        expect(opaque, item.file).toBeGreaterThan(0)
        for (let i = 0; i < 512; i++) {
          const edges = [i, 511 * 512 + i, i * 512, i * 512 + 511]
          if (edges.some(pixel => rgba[pixel * 4 + 3] !== 0)) throw new Error(`Clipped alpha: ${item.file}`)
        }
      }
    }
  })

  it('lists the valid template from metadata before fetching any images', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const { items, template } = await import('./tabletop-pack-catalog.js')
    expect(validateSceneDocument(template.document).ok).toBe(true)
    expect(items).toHaveLength(48)
    expect(items.map(item => item.selector.definitionId).sort()).toEqual(manifest.items.map(item => item.id).sort())
    expect(items.every(item => item.thumbnailAssetIds.length === 1)).toBe(true)
    expect(fetch).not.toHaveBeenCalled()

    for (const item of manifest.items) {
      if (item.kind === 'prop') {
        expect(template.document.propDefinitions[item.id]).toMatchObject({
          defaultFootprintMm: item.footprintMm, defaultVolume: item.volume,
          defaultRenderLayer: item.renderLayer, defaultShadowClass: item.shadowClass,
          defaultBlocksMovement: item.blocksMovement, defaultBlocksSight: item.blocksSight,
        })
      } else {
        expect(template.document.materials[item.id]).toMatchObject({
          defaultTileSizeMm: item.worldSizeMm, applicableSurfaces: item.applicableSurfaces,
        })
      }
    }
  })

  it.each(['stone-pillar', 'masonry-wall'])('fetches and adopts only %s with its original dimensions, bytes and license', async key => {
    const { items, loadItem, template } = await import('./tabletop-pack-catalog.js')
    const item = findItem(key)
    const selector = items.find(row => row.selector.definitionId === item.id)!.selector
    const png = await readPng(item.file)
    const fetch = vi.fn(async () => new Response(png.slice().buffer))
    vi.stubGlobal('fetch', fetch)
    vi.stubEnv('BASE_URL', '/sceneweave/')

    const source = await loadItem(selector)
    expect(fetch).toHaveBeenCalledExactlyOnceWith(`/sceneweave/assets/sceneweave-tabletop/${item.file}`, expect.anything())
    expect(Object.keys(source.assets)).toEqual([item.sha256])
    expect(sha256(await source.resources.read(item.sha256))).toBe(item.sha256)
    expect(source.licenseBindings).toHaveLength(2)
    expect(source.licenseBindings.every(binding => binding.licensePath === `licenses/${manifest.license.sha256}.txt`
      && binding.embedding === 'allowed')).toBe(true)
    expect(source.licenses[manifest.license.sha256].text).toBe(manifest.license.text)

    const entry = await prepareLibraryEntry(toBundle(source), selector, validation)
    const target = { project: extractTemplateFixedContent(template, []), resources: createMemoryResources(new Map()) }
    const { bundle } = await adoptLibraryEntries(target, [entry], validation)
    const { propDefinitions, materials } = bundle.project.document
    if (selector.kind === 'prop') expect(propDefinitions[item.id].defaultVolume).toEqual(item.volume)
    else expect(materials[item.id].applicableSurfaces).toEqual(['wall'])
    expect(bundle.project.licenseBindings).toEqual(source.licenseBindings)
  })

  it('rejects wrong digests, short reads, and cancelled requests', async () => {
    const { items, loadItem } = await import('./tabletop-pack-catalog.js')
    const item = findItem('bookshelf')
    const selector = items.find(row => row.selector.definitionId === item.id)!.selector
    const png = await readPng(item.file)
    const corrupt = png.slice()
    corrupt[corrupt.length - 1] ^= 1
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(corrupt.buffer))
      .mockResolvedValueOnce(new Response(png.slice(0, -1).buffer))
      .mockResolvedValueOnce(new Response(png.slice().buffer))
    vi.stubGlobal('fetch', fetch)

    await expect(loadItem(selector)).rejects.toThrow(/SHA256/)
    await expect(loadItem(selector)).rejects.toThrow(/长度不匹配/)
    await expect(loadItem(selector, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetch).toHaveBeenCalledTimes(2)
    await expect(loadItem(selector)).resolves.toHaveProperty('assets.' + item.sha256)
  })
})
