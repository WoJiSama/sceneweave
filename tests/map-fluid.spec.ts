import { expect, test, type Page } from '@playwright/test'
import type { WorldDocumentV2 } from '../src/v2/core/world.js'
import { chooseMapTool, openBlueprint, useSidebarLayout } from './home-actions'

useSidebarLayout()

type MetrePoint = readonly [number, number]

function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true })
}

function waters(doc: WorldDocumentV2) {
  return doc.terrainAreas.filter(area => area.kind === 'water')
}

async function blueprint(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const data = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  return data
}

async function openBlankMap(page: Page) {
  await page.goto('./')
  await button(page, '新建地图').click()
  const dialog = page.getByRole('dialog', { name: '新建地图' })
  await dialog.getByRole('button', { name: '空白地图', exact: true }).click()
  await dialog.getByLabel('宽度（米）').fill('12')
  await dialog.getByLabel('深度（米）').fill('8')
  await button(page, '创建地图').click()
  const canvas = page.getByLabel('编辑战术地图')
  await expect(canvas).toBeVisible()
  await button(page, '适应画布').click()
  const box = (await canvas.boundingBox())!
  const scale = Math.min((box.width - 56) / 12, (box.height - 56) / 8, 260)
  const move = (x: number, y: number) => page.mouse.move(Math.round(box.x + box.width / 2 + (x - 6) * scale),
    Math.round(box.y + box.height / 2 + (y - 4) * scale))
  const stroke = async (points: readonly MetrePoint[], cancel = false) => {
    await move(...points[0])
    await page.mouse.down()
    for (const point of points.slice(1)) await move(...point)
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
  }
  return { canvas, stroke }
}

test('a river uses the drawn guide, width handles and same-side bank strokes in single undo steps', async ({ page }) => {
  const { canvas, stroke } = await openBlankMap(page)
  await canvas.focus()
  await chooseMapTool(page, '水域')
  await page.getByLabel('水域形态').selectOption('river')
  await page.getByLabel('河流画笔宽度').fill('1250')
  await stroke([[2, 3], [6, 3], [9, 3]])
  const created = await blueprint(page)
  const area = waters(created)[0]
  expect(area.fluid).toMatchObject({ liquid: 'water', mode: 'river', footprint: 'stroke', widthMm: 1250 })
  expect(area.fluid?.centerlineMm?.[0].x).toBeLessThan(2050)
  expect(area.fluid?.centerlineMm?.at(-1)?.x).toBeGreaterThan(8950)
  expect(area.polygonMm).toHaveLength(22)

  await button(page, '宽度控制点').click()
  await stroke([[5, 3]])
  const station = await blueprint(page)
  expect(waters(station)[0].fluid?.widthPoints).toEqual([{ distanceMm: expect.any(Number), widthMm: 1250 }])
  await button(page, '宽度控制点').click()
  await stroke([[5, 3.625], [5, 4.05]])
  const widened = await blueprint(page)
  expect(waters(widened)[0].fluid!.widthPoints![0].widthMm).toBeGreaterThan(2000)
  expect(waters(widened)[0].polygonMm).not.toEqual(waters(station)[0].polygonMm)
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(station)
  await button(page, '重做').click()
  expect(await blueprint(page)).toEqual(widened)

  await button(page, '局部岸线').click()
  await page.getByLabel('局部岸型').selectOption('sand')
  await stroke([[3, 2.2], [4, 2.1], [4, 3.9], [5, 4.1]])
  const painted = await blueprint(page)
  const bank = waters(painted)[0].fluid!.bankOverrides![0]
  expect(bank.patch).toEqual({ bank: 'sand' })
  expect(bank.start.pointMm.y).toBeLessThan(3000)
  expect(bank.end.pointMm.y).toBeLessThan(3000)

  await button(page, '反向').click()
  const reversed = await blueprint(page)
  expect(waters(reversed)[0].fluid).toMatchObject({ reversed: true, bankOverrides: [bank] })
  expect(waters(reversed)[0].polygonMm).toEqual(waters(painted)[0].polygonMm)

  await button(page, '局部岸线').click()
  await page.getByRole('combobox', { name: '岸线笔刷', exact: true }).selectOption('clear')
  await stroke([[3, 2.2], [4, 2.1]], true)
  expect(await blueprint(page)).toEqual(reversed)
  await button(page, '恢复全部岸线').click()
  expect(waters(await blueprint(page))[0].fluid?.bankOverrides).toBeUndefined()
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(reversed)

  await button(page, '复制水域').click()
  const copied = waters(await blueprint(page))
  expect(copied).toHaveLength(2)
  expect(copied[1].fluid?.centerlineMm).toEqual(copied[0].fluid?.centerlineMm?.map(point => ({ x: point.x + 500, y: point.y + 500 })))
  await button(page, '新增楼层').click()
  await button(page, '1F').click()
  await button(page, '适应画布').click()
  await stroke([[5, 4.27]])
  await page.getByRole('combobox', { name: '移到楼层', exact: true }).selectOption({ label: '2F' })
  await expect(button(page, '2F')).toHaveAttribute('aria-pressed', 'true')
  const moved = await blueprint(page)
  expect(waters(moved)[1]).toMatchObject({ id: copied[1].id, floorId: moved.floors[1].id, fluid: copied[1].fluid! })
  await page.locator('summary').filter({ hasText: /^地形转换$/ }).click()
  await page.getByRole('combobox', { name: '所选地面材质', exact: true }).selectOption('ground-rock')
  await page.getByRole('combobox', { name: '液体接触材质', exact: true }).selectOption('sand')
  const solid = (await blueprint(page)).terrainAreas.find(area => area.id === copied[1].id)!
  expect(solid).toMatchObject({ kind: 'ground', material: 'ground-rock', fluidContact: 'sand' })
  expect(solid.fluid).toBeUndefined()
  await button(page, '撤销').click()
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(moved)
})

test('a pool keeps its outline when a guide is added and a locked or private pool cannot leak through inspection', async ({ page }) => {
  const { canvas, stroke } = await openBlankMap(page)
  const playerCanvas = page.getByLabel('玩家战术地图')
  const playerPixels = async () => {
    await expect.poll(() => playerCanvas.evaluate((element: HTMLCanvasElement) => {
      const rect = element.getBoundingClientRect()
      if (!rect.width || !rect.height) return false
      const ratio = window.devicePixelRatio || 1
      if (Math.abs(element.width - Math.max(1, Math.round(rect.width * ratio))) > 1) return false
      if (Math.abs(element.height - Math.max(1, Math.round(rect.height * ratio))) > 1) return false
      if (element.hasAttribute('data-refining')) return false
      const ctx = element.getContext('2d')
      if (!ctx) return false
      return ctx.getImageData(Math.floor(element.width / 2), Math.floor(element.height / 2), 1, 1).data[3] > 0
    })).toBe(true)
    return playerCanvas.evaluate(async (element: HTMLCanvasElement) => {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      return element.toDataURL()
    })
  }
  await button(page, '玩家').click()
  const blankPlayer = await playerPixels()
  await button(page, '主持人 GM').click()
  await chooseMapTool(page, '水域')
  await page.getByLabel('新建液体').selectOption('coolant')
  await stroke([[2, 2], [8, 6]])
  const pool = await blueprint(page)
  expect(waters(pool)[0].fluid).toMatchObject({ liquid: 'coolant', mode: 'still' })

  await button(page, '画引导线').click()
  await stroke([[3, 3], [5, 1.5], [7, 4]])
  await expect(page.getByRole('alert')).toContainText('引导线须完整落在水域内')
  expect(await blueprint(page)).toEqual(pool)
  await button(page, '画引导线').click()
  await stroke([[3, 3], [5, 4], [7, 4]])
  const guided = await blueprint(page)
  expect(waters(guided)[0].fluid).toMatchObject({ liquid: 'coolant', mode: 'river', centerlineMm: expect.any(Array) })
  expect(waters(guided)[0].fluid?.footprint).toBeUndefined()
  expect(waters(guided)[0].polygonMm).toEqual(waters(pool)[0].polygonMm)
  await button(page, '调整引导点').click()
  await stroke([[4, 3.5], [4, 4]])
  const adjusted = waters(await blueprint(page))[0]
  expect(adjusted.fluid?.centerlineMm).toHaveLength(waters(guided)[0].fluid!.centerlineMm!.length + 1)
  expect(adjusted.polygonMm).toEqual(waters(pool)[0].polygonMm)

  const liquid = page.getByRole('combobox', { name: '液体', exact: true })
  await liquid.selectOption('lava')
  await page.getByText('高级参数', { exact: true }).click()
  const erosion = page.getByRole('slider', { name: '侵蚀', exact: true })
  await erosion.scrollIntoViewIfNeeded()
  const slider = (await erosion.boundingBox())!
  const y = slider.y + slider.height / 2
  const beforeSlider = await blueprint(page)
  await page.mouse.move(slider.x + slider.width * 0.4, y)
  await page.mouse.down()
  await page.mouse.move(slider.x + slider.width * 0.8, y, { steps: 6 })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  expect(await blueprint(page)).toEqual(beforeSlider)
  await page.mouse.move(slider.x + slider.width * 0.4, y)
  await page.mouse.down()
  await page.mouse.move(slider.x + slider.width * 0.8, y, { steps: 6 })
  await page.mouse.up()
  const afterSlider = await blueprint(page)
  expect(waters(afterSlider)[0].fluid!.erosion).toBeGreaterThan(0.65)
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(beforeSlider)

  await page.getByLabel('水域可见性').selectOption('gm')
  const tabs = page.locator('.sw-workspace')
  await tabs.getByRole('button', { name: '图层', exact: true }).click()
  await page.getByLabel('图层名称').fill('冷媒层')
  await button(page, '新建图层').click()
  await page.getByLabel('所属图层', { exact: true }).selectOption({ label: '冷媒层' })
  const layer = page.getByRole('list', { name: '用户图层' }).getByRole('listitem').filter({ hasText: '冷媒层' })
  await layer.getByRole('button', { name: '锁定', exact: true }).click()
  await tabs.getByRole('button', { name: '返回工具', exact: true }).click()
  await expect(liquid).toBeDisabled()
  await expect(button(page, '局部岸线')).toBeDisabled()
  await page.getByText('预览与诊断', { exact: true }).click()
  await page.getByLabel('诊断图层').selectOption('depth')
  await page.getByLabel('暂停 3D 水面').check()
  await button(page, '玩家').click()
  await expect(playerCanvas).toBeVisible()
  expect(await playerPixels()).toBe(blankPlayer)
  await expect(page.getByText('预览与诊断', { exact: true })).toHaveCount(0)
  await button(page, '主持人 GM').click()
  await expect(canvas).toBeVisible()
  await stroke([[5, 4]])
  await expect(liquid).toBeDisabled()
  await page.getByText('预览与诊断', { exact: true }).click()
  await expect(page.getByLabel('暂停 3D 水面')).not.toBeChecked()
  await expect(page.getByLabel('诊断图层')).toHaveValue('surface')
})

test('river tool taps fall back to a pool and a 3D canal draws from two corners', async ({ page }) => {
  test.slow()
  const { stroke } = await openBlankMap(page)
  await chooseMapTool(page, '水域')
  await page.getByLabel('新建液体').selectOption('lava')
  await page.getByLabel('水域形态').selectOption('river')
  await stroke([[4, 4]])
  const stamp = await blueprint(page)
  expect(waters(stamp)[0].fluid).toMatchObject({ liquid: 'lava', mode: 'still' })
  expect(waters(stamp)[0].fluid?.centerlineMm).toBeUndefined()
  await page.getByLabel('水域形态').selectOption('canal')
  await button(page, '多边形').click()
  await button(page, '3D 沙盘').click()
  const host = page.locator('.sw-three-host canvas')
  await expect(host).toBeVisible()
  await expect.poll(() => page.evaluate(() => {
    const m = window.__sceneweave3dMetrics?.()
    return (m?.drawCalls ?? 0) > 1 && (m?.triangles ?? 0) > 100
  })).toBe(true)
  const box = (await host.boundingBox())!
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.48)
  await expect(page.locator('.sw-ws-hint')).toContainText('请点选对角')
  await page.mouse.click(box.x + box.width * 0.52, box.y + box.height * 0.60)
  const canal = await blueprint(page)
  expect(waters(canal)).toHaveLength(2)
  expect(waters(canal)[1].fluid).toMatchObject({ liquid: 'lava', mode: 'canal' })
  expect(waters(canal)[1].polygonMm).toHaveLength(4)
  const selected = page.getByRole('region', { name: '所选水域' })
  await expect(selected).toBeVisible()
  await page.keyboard.press('Escape')
  await page.mouse.click(box.x + box.width * 0.49, box.y + box.height * 0.36)
  await expect(selected).toHaveCount(0)
  await page.mouse.click(box.x + box.width * 0.46, box.y + box.height * 0.54)
  await expect(selected.getByRole('combobox', { name: '流动方式' })).toHaveValue('canal')
})

test('a water area reports a fully enclosed region at a different liquid or level', async ({ page }) => {
  const { stroke } = await openBlankMap(page)
  await chooseMapTool(page, '水域')
  await stroke([[1, 1], [10, 7]])
  await page.getByLabel('新建液体').selectOption('coolant')
  await stroke([[3, 3], [7, 5]])
  const partition = page.getByText(/不同液体或水位相接时按优先级分区/)
  await expect(partition).toBeVisible()
  await chooseMapTool(page, '选择')
  await stroke([[2, 2]])
  const liquid = page.getByRole('combobox', { name: '液体', exact: true })
  await expect(liquid).toHaveValue('water')
  await expect(partition).toBeVisible()
  await liquid.selectOption('coolant')
  await expect(partition).toHaveCount(0)
  await page.getByText('高级参数', { exact: true }).click()
  const level = page.getByRole('spinbutton', { name: '视觉水位（米）' })
  await level.fill('-0.2')
  await level.press('Enter')
  await expect(partition).toBeVisible()
})
