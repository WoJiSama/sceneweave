import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { createBlankWorld, type PropV2 } from '../src/v2/core/index.js'
import { exportMapArchive } from '../src/v2/storage/map-archive.js'

test('decodes only relevant textures when navigating and exporting a region of a large map', async ({ page }) => {
  await page.goto('./')
  const assets = await page.evaluate(() => {
    const artwork = document.createElement('canvas')
    artwork.width = artwork.height = 16
    const ctx = artwork.getContext('2d')!
    return Object.fromEntries(Object.entries({ west: '#ff00ae', east: '#32fd45', secret: '#c493fa', guide: '#058ed9' }).map(([id, color]) => {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 16, 16)
      return [id, { id, mimeType: 'image/png' as const, dataUrl: artwork.toDataURL() }]
    }))
  })
  await page.addInitScript(urls => {
    const ids = new Map(Object.entries(urls).map(([id, asset]) => [asset.dataUrl, id]))
    const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!
    const requests: string[] = []
    Object.defineProperty(window, 'viewportTextureRequests', { value: requests })
    Object.defineProperty(HTMLImageElement.prototype, 'src', { ...src, set(url: string) {
      const id = ids.get(url)
      if (id) requests.push(id)
      src.set!.call(this, url)
    } })
  }, assets)
  await page.reload()
  const readRequests = () => page.evaluate(() => {
    const recorded = Reflect.get(window, 'viewportTextureRequests') as string[]
    return [...new Set(recorded)].sort()
  })
  const clearRequests = () => page.evaluate(() => { Reflect.get(window, 'viewportTextureRequests').length = 0 })

  const doc = createBlankWorld({ theme: 'indoor', name: '远城', widthMm: 120000, heightMm: 80000 })
  doc.environment.artStyle2D = 'lineArt'
  doc.terrainAreas = []
  doc.assets = assets
  const sample = (id: string, x: number, y: number, textureAssetId?: string): PropV2 => ({
    id, floorId: doc.floors[0].id, name: id, layer: 'object', elevationMm: 0, visibility: 'public',
    category: 'crate', positionMm: { x, y }, rotationDeg: 45, sizeMm: { width: 2400, depth: 500, height: 600 }, textureAssetId,
  })
  doc.props = Array.from({ length: 1600 }, (_, i) => ({ ...sample(`sample-${i}`, 25000 + i % 40 * 1500,
    16000 + Math.floor(i / 40) * 1400), sizeMm: { width: 550, depth: 450, height: 500 } }))
  doc.props.push(sample('West', 12300, 10000, assets.west.id), sample('East', 105000, 10000, assets.east.id),
    { ...sample('Secret', 9300, 9500, assets.secret.id), visibility: 'gm' })
  doc.floors[0].underlay = { assetId: assets.guide.id, boundsMm: { x: 86000, y: 40000, width: 16000, height: 22000 },
    opacity: 0.5, visibility: 'gm' }
  doc.regions = [{ id: 'west-region', floorId: doc.floors[0].id, name: '西城', boundsMm: { x: 8800, y: 8500, width: 3200, height: 2500 } }]
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const archive = exportMapArchive({ maps: [{ doc, containerId: null }], containers: [], links: [] })
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button('导入地图 / 工程').click()])
  await picker.setFiles({ name: 'viewport.sceneweave-maps.zip', mimeType: 'application/zip', buffer: Buffer.from(archive) })
  const canvas = page.getByLabel('编辑战术地图')
  await expect(canvas.or(button('继续编辑'))).toBeVisible()
  if (!await canvas.isVisible()) await button('继续编辑').click()
  await expect(canvas).toBeVisible()
  await expect.poll(readRequests).toEqual(['guide'])
  await button('地图与入口').click()
  await button('地图区域').click()
  await button('定位').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const panel = page.getByRole('complementary', { name: '编辑面板' })
  await panel.getByRole('navigation', { name: '编辑类别' }).getByRole('button', { name: '场景', exact: true }).click()
  await panel.getByRole('group', { name: '画风' }).getByRole('button', { name: '原画', exact: true }).click()
  await expect.poll(readRequests).toEqual(['guide', 'secret', 'west'])
  await button('适应画布').click()
  await expect.poll(readRequests).toEqual(['east', 'guide', 'secret', 'west'])

  const openExport = async () => {
    await button('导出').click()
    const dialog = page.getByRole('dialog', { name: '导出场景' })
    await expect(dialog).toBeVisible()
    return dialog
  }
  const exporter = await openExport()
  await exporter.getByRole('radio', { name: /主持人视角/ }).check()
  const region = exporter.getByRole('combobox', { name: '已存区域' })
  await region.selectOption({ label: '西城' })
  await exporter.getByRole('checkbox', { name: '透明背景' }).check()
  const savePng = async (name: string) => {
    const [download] = await Promise.all([page.waitForEvent('download'), exporter.getByRole('button', { name }).click()])
    return readFile(await download.path())
  }
  await clearRequests()
  const crop = await savePng('下载主持人图（含秘密） PNG')
  expect(await readRequests()).toEqual(['secret', 'west'])
  const pixels = await page.evaluate(async data => {
    const image = new Image()
    image.src = `data:image/png;base64,${data}`
    await image.decode()
    const crop = document.createElement('canvas')
    crop.width = image.width
    crop.height = image.height
    const ctx = crop.getContext('2d')!
    ctx.drawImage(image, 0, 0)
    const { data: rgba } = ctx.getImageData(0, 0, image.width, image.height)
    let magenta = 0
    for (let i = 0; i < rgba.length; i += 4) if (rgba[i] > 210 && rgba[i + 1] < 30 && rgba[i + 2] > 130) magenta++
    return { magenta, cornerAlpha: rgba[3] }
  }, crop.toString('base64'))
  expect(pixels.magenta).toBeGreaterThan(50)
  expect(pixels.cornerAlpha).toBe(0)
  await exporter.getByRole('radio', { name: /玩家视角/ }).check()
  await clearRequests()
  const full = await savePng('下载玩家图 PNG')
  expect(full.readUInt32BE(16)).toBeGreaterThan(crop.readUInt32BE(16) / 2)
  expect(await readRequests()).toEqual(['east', 'west'])
})
