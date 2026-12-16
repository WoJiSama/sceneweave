import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { openBlueprint } from './home-actions'
import type { WorldDocumentV2 } from '../src/v2/core/world.js'

async function uploadRasterGrid(page: Page) {
  await page.getByRole('button', { name: '新建地图', exact: true }).click()
  const form = page.getByRole('dialog', { name: '新建地图' })
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 2048
    canvas.height = 1365
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#efe9dd'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#535046'
    const pitch = canvas.width / 12
    for (let column = 1; column < 12; column++) ctx.fillRect(column * pitch - .1, 0, 2, canvas.height)
    for (let row = 1; row < 8; row++) ctx.fillRect(0, row * pitch - .05, canvas.width, 2)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await form.getByLabel('选择底图').setInputFiles({ name: '12-by-8.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await form.getByRole('button', { name: '识别图中方格' }).click()
  return form
}

for (const option of ['对齐图片边缘', '保留偏移'] as const) {
  test(`compares and exports a nearly edge-aligned 12 × 8 raster with ${option}`, async ({ page }) => {
    const preserve = option === '保留偏移'
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('./')
    const form = await uploadRasterGrid(page)
    const choices = form.getByRole('group', { name: '网格原点方案' })
    await expect(choices.getByRole('radio', { name: '对齐图片边缘' })).toBeChecked()
    await expect(choices).toContainText('整格 12 × 8 格')
    await expect(choices).toContainText('补齐后 13 × 9 格')
    expect(await form.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    if (preserve) {
      await choices.getByRole('radio', { name: '保留偏移' }).check()
      await choices.getByRole('radio', { name: '对齐图片边缘' }).check()
      await form.getByLabel('原点 X（像素）').fill('8')
      await expect(choices.getByRole('radio', { name: '保留偏移' })).toBeChecked()
    }

    await form.getByRole('button', { name: '采用建议' }).click()
    await expect(form.locator('output')).toContainText(preserve ? '地图与底图 12 × 7.998 米' : '地图与底图 12 × 8 米')
    await form.getByRole('button', { name: '创建描图地图' }).click()
    await page.setViewportSize({ width: 1366, height: 768 })
    await page.getByRole('button', { name: '战术网格', exact: true }).click()
    const grid = page.getByRole('dialog', { name: '战术网格' })
    await expect(grid.locator('output')).toContainText(preserve ? '11 列 × 7 行整格' : '12 列 × 8 行整格')
    await grid.getByRole('button', { name: '关闭', exact: true }).click()

    await openBlueprint(page)
    const blueprint = page.getByRole('dialog', { name: '工程蓝图' })
    await blueprint.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
    const doc: WorldDocumentV2 = JSON.parse(await blueprint.getByLabel('格式化工程蓝图').innerText())
    expect(doc.floors[0].boundsMm).toEqual({ x: 0, y: 0, width: 12000, height: preserve ? 7998 : 8000 })
    expect(doc.floors[0].underlay).toMatchObject({ boundsMm: { x: 0, y: 0, width: 12000, height: 7998 }, visibility: 'gm' })
    expect(doc.grid?.originMm.x).toBe(preserve ? 47 : 0)
    if (preserve) expect(doc.grid?.originMm.y).toBeGreaterThan(0)
    else expect(doc.grid?.originMm.y).toBe(0)
    await blueprint.getByRole('button', { name: '关闭', exact: true }).click()

    await page.getByRole('button', { name: '导出', exact: true }).click()
    const exporter = page.getByRole('dialog', { name: '导出场景' })
    await exporter.getByRole('radio', { name: /主持人视角/ }).check()
    await exporter.getByLabel('仅导出时补齐整格').check()
    await expect(exporter).toContainText(preserve ? '13 × 9 格' : '12 × 8 格')
    if (!preserve) await expect(exporter).toContainText('实际补边 · 左 0 mm · 右 0 mm · 上 0 mm · 下 0 mm')
    const [download] = await Promise.all([
      page.waitForEvent('download'), exporter.getByRole('button', { name: '下载主持人图（含秘密） PNG', exact: true }).click(),
    ])
    const png = await readFile(await download.path())
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([2048, preserve ? 1418 : 1365])
  })
}
