import { readFile } from 'node:fs/promises'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { createBlankWorld } from '../src/v2/core/index.js'
import type { UvttDocumentV03 } from '../src/v2/exporters/uvtt-exporter.js'
import { exportProjectArchiveV2 } from '../src/v2/storage/project-archive.js'

async function download(page: Page, control: Locator) {
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 45_000 }), control.click()])
  return readFile(await file.path())
}

function readPixels(page: Page, encoded: Buffer, mime: string, points: [number, number][]) {
  return page.evaluate(async ({ data, mime, points }) => {
    const image = new Image()
    image.src = `data:${mime};base64,${data}`
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(image, 0, 0)
    return { width: canvas.width, height: canvas.height,
      colors: points.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data)) }
  }, { data: encoded.toString('base64'), mime, points })
}

test('exports the player orthographic map to PNG, WebP and grid-aligned UVTT', async ({ page }) => {
  test.setTimeout(120_000)
  const doc = createBlankWorld({ widthMm: 12_000, heightMm: 9000,
    grid: { kind: 'square', sizeMm: 1500, originMm: { x: 375, y: 625 }, unit: 'm' } })
  const floorId = doc.floors[0].id
  doc.walls.push({ id: 'stone', floorId, startMm: { x: 3500, y: 1900 }, endMm: { x: 3500, y: 6700 },
    thicknessMm: 480, heightMm: 2500, elevationMm: 0, style: 'tavern-masonry', roomIds: [],
    blocksSight: true, blocksMovement: true, openings: [] })
  doc.privacyMasks.push({ id: 'vault-mask', floorId, polygonMm: [
    { x: 7400, y: 2000 }, { x: 10_800, y: 2000 }, { x: 10_800, y: 6900 }, { x: 7400, y: 6900 },
  ], preservePublicRooms: false })
  doc.lights.push({ id: 'hidden-light', floorId, positionMm: { x: 9500, y: 4000 }, elevationMm: 3000,
    color: '#aaff00', radiusMm: 5000, intensity: 1, visibility: 'gm', airborne: true })

  await page.goto('./')
  const [picker] = await Promise.all([page.waitForEvent('filechooser'),
    page.getByRole('button', { name: '导入地图 / 工程' }).click()])
  await picker.setFiles({ name: 'ortho.sceneweave2.zip', mimeType: 'application/zip',
    buffer: Buffer.from(exportProjectArchiveV2(doc)) })
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '导出' })
  await expect(dialog.getByRole('radio', { name: /玩家视角/ })).toBeChecked()
  await dialog.getByLabel('长边分辨率').selectOption('1024')
  await dialog.getByLabel('渲染引擎').selectOption('ortho')
  await dialog.getByLabel('显示战术网格').uncheck()
  await expect(dialog.getByAltText('玩家版地图')).toBeVisible({ timeout: 45_000 })
  const png = await download(page, dialog.getByRole('link', { name: '保存 PNG', exact: true }))
  const webp = await download(page, dialog.getByRole('button', { name: '保存 WebP', exact: true }))
  const pixels = [[704, 320], [752, 400], [842, 550]] satisfies [number, number][]
  const pngData = await readPixels(page, png, 'image/png', pixels)
  expect(pngData).toEqual({ width: 1024, height: 768, colors: pixels.map(() => [20, 22, 26, 255]) })
  expect(webp.subarray(8, 12).toString()).toBe('WEBP')
  const webpData = await readPixels(page, webp, 'image/webp', pixels)
  expect([webpData.width, webpData.height]).toEqual([1024, 768])
  for (const [r, g, b, alpha] of webpData.colors) {
    expect(Math.abs(r - 20) + Math.abs(g - 22) + Math.abs(b - 26)).toBeLessThan(12)
    expect(alpha).toBe(255)
  }

  await dialog.getByRole('button', { name: '其他格式' }).click()
  await expect(dialog.getByLabel('渲染引擎')).toHaveValue('ortho')
  const uvtt = JSON.parse((await download(page, dialog.getByRole('button', { name: '导出 .dd2vtt' }))).toString()) as UvttDocumentV03
  expect(uvtt.lights).toEqual([])
  const { map_origin: origin, map_size: size, pixels_per_grid: pixelsPerGrid } = uvtt.resolution
  expect({ origin, size, pixelsPerGrid }).toEqual({
    origin: { x: -.25, y: -625 / 1500 }, size: { x: 8, y: 6 }, pixelsPerGrid: 128,
  })
  const [wallStart, wallEnd] = uvtt.line_of_sight[0]
  const wallX = Math.round((wallStart.x - origin.x) * pixelsPerGrid)
  const wallY = Math.round(((wallStart.y + wallEnd.y) / 2 - origin.y) * pixelsPerGrid)
  expect([wallX, wallY]).toEqual([299, 367])
  const map = await readPixels(page, Buffer.from(uvtt.image, 'base64'), 'image/png', [
    ...pixels, [wallX, wallY], [wallX - 45, wallY], [wallX + 45, wallY],
  ])
  expect([map.width, map.height]).toEqual([size.x * pixelsPerGrid, size.y * pixelsPerGrid])
  expect(map.colors.slice(0, 3)).toEqual(pngData.colors)
  const [wall, left, right] = map.colors.slice(3)
  const difference = (a: number[], b: number[]) => a.slice(0, 3).reduce((sum, channel, i) => sum + Math.abs(channel - b[i]), 0)
  expect(Math.min(difference(wall, left), difference(wall, right))).toBeGreaterThan(12)
})
