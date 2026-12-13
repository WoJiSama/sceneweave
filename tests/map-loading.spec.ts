import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { createBlankWorld, WorldStore, type PropV2 } from '../src/v2/core/index.js'
import { exportMapArchive } from '../src/v2/storage/map-archive.js'

type Read = { store: string; method: string; key: string }
type Meter = { reads: Read[]; elapsed?: Promise<number> }
type Reading = { name: string; ms: number; mapsRead: number; assetsRead: number; sampledJsHeapBytes?: number }
declare global { interface Window { mapReadMeter: Meter } }

async function fixture(count: number, large: boolean) {
  const png = async (id: string, path: string) => {
    const bytes = await readFile(new URL('../public/assets/' + path, import.meta.url))
    const dataUrl = 'data:image/png;base64,' + bytes.toString('base64')
    return { asset: { id, mimeType: 'image/png' as const, dataUrl }, bytes: bytes.length,
      key: createHash('sha256').update(dataUrl).digest('hex') }
  }
  const [shared, inn, street, forest] = await Promise.all([
    png('shared', 'miniatures/wayfarer-skin-classic.png'), png('inn', 'home-scenes/fantasy-stage1.png'),
    png('street', 'home-scenes/ruins-stage1.png'), png('forest', 'home-scenes/wilderness-stage1.png'),
  ])
  const store = new WorldStore(createBlankWorld({ theme: 'indoor', widthMm: 80_000, heightMm: 60_000 }))
  const floorId = store.getSnapshot().floors[0].id
  for (let i = 0; i < 5; i++) {
    const x = i * 15_000 + 2000
    store.addRoom({ name: '木屋 ' + i, floorId, polygonMm: [
      { x, y: 1000 }, { x: x + 8000, y: 1000 }, { x: x + 8000, y: 7000 }, { x, y: 7000 },
    ] })
  }
  const base = store.getSnapshot()
  expect(base.buildings).toHaveLength(5)
  const props = Array.from({ length: large ? 500 : 8 }, (_, i): PropV2 => ({
    id: 'item-' + i, floorId, name: '路标 ' + i, category: 'generic', visibility: 'public', layer: 'object',
    positionMm: { x: 1500 + i % 25 * 3000, y: 9500 + Math.floor(i / 25) * 2500 },
    sizeMm: { width: 900, depth: 900, height: 200 }, elevationMm: 0, rotationDeg: 0,
    ...(i < 3 && { textureAssetId: 'shared', token: { footprint: { mode: 'cells', columns: 1, rows: 1 } } }),
  }))
  const maps = Array.from({ length: count }, (_, i) => {
    const { asset } = i === 0 ? inn : i === 1 ? street : forest
    const floor = base.floors[0]
    return { containerId: i < 2 ? 'city' : 'forest', doc: {
      ...base, id: 'map-' + i, name: i === 0 ? '旅店' : i === 1 ? '街道' : '林区 ' + i, props,
      assets: { shared: shared.asset, [asset.id]: asset },
      floors: [{ ...floor, underlay: { boundsMm: floor.boundsMm, assetId: asset.id, opacity: 0.4, visibility: 'gm' as const } }],
    } }
  })
  const endpoint = (mapId: string) => ({ mapId, floorId, pointMm: { x: 5000, y: 4000 } })
  const bytes = exportMapArchive({ maps, containers: [
    { id: 'city', name: '王城', kind: 'project', parentId: null },
    { id: 'forest', name: '森林', kind: 'group', parentId: 'city' },
  ], links: count === 1 ? [] : [{ id: 'gate', name: '大门', bidirectional: true, visibility: 'gm',
    source: { ...endpoint('map-0'), kind: 'point' }, target: endpoint('map-1') }] })
  return { bytes, shared, inn, street, forest }
}

async function instrument(page: Page) {
  await page.addInitScript(() => {
    const meter: Meter = { reads: [] }
    window.mapReadMeter = meter
    for (const method of ['get', 'getAll', 'getAllRecords', 'openCursor']) {
      const prototype = IDBObjectStore.prototype
      const fn = Reflect.get(prototype, method)
      if (!fn) continue
      Reflect.set(prototype, method, function (this: IDBObjectStore, ...args: unknown[]) {
        if (this.name === 'projects' || this.name === 'assetData') {
          meter.reads.push({ store: this.name, method, key: String(args[0]) })
        }
        return Reflect.apply(fn, this, args)
      })
    }
  })
}

const stress = process.env.SCENEWEAVE_LARGE_ATLAS === '1'
for (const count of stress ? [1, 100] : [3]) {
  test('loads only the active map and its referenced media in a library of ' + count, async ({ page, browserName }, testInfo) => {
    if (stress) test.setTimeout(180_000)
    const { bytes, shared, inn, street, forest } = await fixture(count, stress)
    await instrument(page)
    await page.goto('./')
    const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true })
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button('导入地图 / 工程').click()])
    await picker.setFiles({ name: '王城.sceneweave-maps.zip', mimeType: 'application/zip', buffer: Buffer.from(bytes) })
    await button('森林').waitFor({ timeout: stress ? 90_000 : 10_000 })
    const readings: Reading[] = []
    const session = stress && browserName === 'chromium' ? await page.context().newCDPSession(page) : undefined
    await session?.send('Performance.enable')
    async function heapBytes() {
      const sample = await session?.send('Performance.getMetrics')
      return sample?.metrics.find(metric => metric.name === 'JSHeapUsedSize')?.value
    }
    async function measure(control: Locator, name: string, mediaKey: string) {
      // Time the actual in-page transition, independently of Playwright's polling interval.
      await page.evaluate(() => {
        const previous = document.querySelector('.sw-canvas2d')
        window.mapReadMeter.elapsed = new Promise(resolve => {
          document.addEventListener('click', () => {
            const start = performance.now()
            function measureFrame() {
              const canvas = document.querySelector('.sw-canvas2d')
              if (!canvas || canvas === previous) requestAnimationFrame(measureFrame)
              else requestAnimationFrame(() => resolve(Math.round(performance.now() - start)))
            }
            requestAnimationFrame(measureFrame)
          }, { capture: true, once: true })
        })
      })
      await control.click()
      await expect(page.getByRole('textbox', { name: '工程名称' })).toHaveValue(name)
      await expect(page.getByLabel('编辑战术地图')).toBeVisible()
      const { ms, reads } = await page.evaluate(async () => {
        const meter = window.mapReadMeter
        return { ms: await meter.elapsed!, reads: meter.reads.splice(0) }
      })
      const projects = reads.filter(item => item.store === 'projects')
      const assets = reads.filter(item => item.store === 'assetData').map(item => item.key)
      expect(projects).toHaveLength(1)
      expect(projects[0].method).toBe('get')
      expect(assets.sort()).toEqual([shared.key, mediaKey].sort())
      expect(assets).not.toContain(forest.key)
      readings.push({ name, ms, mapsRead: projects.length, assetsRead: assets.length, sampledJsHeapBytes: await heapBytes() })
    }
    for (let run = 0; run < (stress ? 3 : 1); run++) {
      await page.reload()
      await button('王城').click()
      await button('森林').click()
      await button('王城').click()
      const innRow = page.locator('.sw-project-row').filter({ has: page.getByRole('heading', { name: '旅店', exact: true }) })
      await expect(innRow).toBeVisible()
      expect(await page.evaluate(() => window.mapReadMeter.reads)).toEqual([])
      await measure(innRow.getByRole('button', { name: '继续编辑' }), '旅店', inn.key)
      if (count > 1) {
        await button('地图与入口').click()
        await measure(button(/前往 街道/), '街道', street.key)
        await button('地图与入口').click()
        await measure(button(/返回 旅店/), '旅店', inn.key)
      }
    }
    const mediaBytes = shared.bytes + inn.bytes + (count > 1 ? street.bytes + forest.bytes : 0)
    const result = { count, buildings: count * 5, props: count * (stress ? 500 : 8), tokens: count * 3,
      mediaBytes, archiveBytes: bytes.length, readings }
    if (stress) console.log(JSON.stringify(result))
    await testInfo.attach('map-reads', { body: JSON.stringify(result), contentType: 'application/json' })
  })
}
