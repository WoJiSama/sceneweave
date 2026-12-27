import { expect, test, type Page } from '@playwright/test'
import { createBlankWorld, WorldStore, type WorldDocumentV2 } from '../src/v2/core/index.js'
import { exportProjectArchiveV2 } from '../src/v2/storage/project-archive.js'
import { chooseMapTool, expectThreeReady, openBlueprint } from './home-actions'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const toggle = (page: Page) => button(page, '俯视高度')
const floors = (page: Page) => page.locator('.sw-ws-floor-list button')

async function openPlan(page: Page, mask = false) {
  const store = new WorldStore(createBlankWorld({ widthMm: 16000, heightMm: 10000 }))
  const upper = store.addFloor({ name: '天桥', elevationMm: 22000, terrainDomain: 'patches' })!
  store.addFloor({ name: '隐藏顶层', elevationMm: 41000, visibility: 'gm' })
  store.addTerrainArea({ kind: 'ground', floorId: upper, priority: 1, material: 'ground-rock', visibility: 'public',
    groundSupport: { mode: 'floating', depthMm: 18600, shell: 'contour' }, elevationMm: 22000,
    polygonMm: [{ x: 4600, y: 2800 }, { x: 10400, y: 2800 }, { x: 10400, y: 7500 }, { x: 4600, y: 7500 }] })
  for (const x of [8000, 12000]) store.addProp({ name: '手绘箱', floorId: 'ground', category: 'crate', layer: 'object',
    sizeMm: { width: 1000, depth: 1000, height: 700 }, positionMm: { x, y: 5000 }, elevationMm: 0, rotationDeg: 0, visibility: 'public' })
  if (mask) expect(store.addPrivacyMask({ floorId: 'ground', preservePublicRooms: false, polygonMm: [
    { x: 7000, y: 4000 }, { x: 9000, y: 4000 }, { x: 9000, y: 6000 }, { x: 7000, y: 6000 },
  ] })).toBeTruthy()
  await page.goto('./')
  await page.locator('input[type=file][accept*=".zip"]').setInputFiles({
    name: '天桥.sceneweave2.zip', mimeType: 'application/zip', buffer: Buffer.from(exportProjectArchiveV2(store.getSnapshot())),
  })
  await expect(toggle(page)).toContainText('自动')
  await expect(page.getByLabel('编辑战术地图')).toBeVisible()
  const bounds = (await page.locator('.sw-canvas2d').boundingBox())!
  const zoom = Math.min((bounds.width - 56) / 16, (bounds.height - 56) / 10)
  return (x: number) => ({ x: bounds.x + bounds.width / 2 + (x - 8) * zoom, y: bounds.y + bounds.height / 2 })
}

async function height(page: Page, h: number) {
  await toggle(page).click()
  const input = page.getByRole('spinbutton', { name: '俯视高度（m）' })
  await input.fill(String(h))
  await input.press('Enter')
  await expect(toggle(page)).toContainText(h + ' m')
  await toggle(page).click()
}

async function snapshot(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const doc = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await dialog.getByRole('button', { name: '关闭' }).click()
  return doc
}

test('plan coverage protects existing selections and only blocks editing inside the upper footprint', async ({ page }) => {
  const at = await openPlan(page)
  await height(page, 12)
  await page.mouse.click(at(8).x, at(8).y)
  await expect(page.getByRole('group', { name: '平面图内操控' })).toBeVisible()
  await height(page, 35)
  await expect(page.getByText(/上层正在遮挡/)).toBeVisible()
  await expect(page.getByRole('group', { name: '平面图内操控' })).toBeHidden()
  await page.mouse.click(at(8).x, at(8).y)
  await page.keyboard.press('Delete')
  await page.mouse.click(at(8).x, at(8).y, { button: 'right' })
  await expect(page.getByRole('menu', { name: '画布操作' })).toBeHidden()
  await page.mouse.click(at(12).x, at(12).y)
  await page.keyboard.press('Delete')
  const doc = await snapshot(page)
  expect(doc.props.map(p => p.positionMm.x)).toEqual([8000])
  await page.keyboard.press('Control+z')
  expect((await snapshot(page)).props).toHaveLength(2)
  await floors(page).nth(1).click()
  await expect(toggle(page)).toContainText('自动')
  await height(page, 12)
  await expect(page.getByText(/当前为只读观察/)).toBeVisible()
  await chooseMapTool(page, '物件')
  await page.mouse.click(at(8).x, at(8).y)
  expect((await snapshot(page)).props).toHaveLength(2)
  await button(page, '切到下方可见层').click()
  await expect(floors(page).first()).toHaveAttribute('aria-pressed', 'true')
  await expect(toggle(page)).toContainText('自动')
})

test('manual plan elevation survives renderer and split switches, with independent player landmarks', async ({ page }) => {
  test.slow()
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await openPlan(page)
  const quality = page.getByLabel('2D 画质', { exact: true })
  await height(page, 12)
  await quality.selectOption('ortho-balanced')
  await expectThreeReady(page)
  await expect(toggle(page)).toContainText('12 m')
  const installations = () => page.evaluate(() => window.__sceneweave3dMetrics?.()?.effects?.performance?.installations)
  const before = await installations()
  await height(page, 35)
  await expect(page.getByText(/上层正在遮挡/)).toBeVisible()
  await height(page, 12)
  expect(await installations()).toBe(before)
  await button(page, '分屏').click()
  await expectThreeReady(page)
  await expect(page.locator('.sw-viewport-2d')).toHaveAttribute('data-plan-quality', 'vector')
  await expect(page.locator('.sw-viewport-3d')).toHaveAttribute('data-projection', 'perspective')
  await button(page, '3D 沙盘').click()
  await expect(toggle(page)).toBeHidden()
  await button(page, '2D 平面').click()
  await expectThreeReady(page)
  await expect(toggle(page)).toContainText('12 m')
  await quality.selectOption('vector')
  await toggle(page).click()
  await expect(page.getByRole('group', { name: '高度刻度' })).toContainText('隐藏顶层')
  await toggle(page).click()
  await button(page, '玩家').click()
  await expect(toggle(page)).toContainText('自动')
  await toggle(page).click()
  await expect(page.getByRole('group', { name: '高度刻度' })).not.toContainText('隐藏顶层')
  await expect(button(page, '柔和阴影')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('player PNGs keep exposed masks opaque and clear the gaps of an isolated upper floor', async ({ page }) => {
  test.setTimeout(120_000)
  await openPlan(page, true)
  const dialog = page.getByRole('dialog', { name: '导出', exact: true })
  async function sample(onlyFloor = false) {
    await button(page, '导出').click()
    await expect(dialog.getByRole('radio', { name: /玩家视角/ })).toBeChecked()
    await dialog.getByLabel('长边分辨率').selectOption('1024')
    await dialog.getByLabel('显示战术网格').uncheck()
    await expect(dialog.getByLabel('俯视范围')).toHaveValue('slice')
    if (onlyFloor) {
      await dialog.getByLabel('俯视范围').selectOption('floor')
      await dialog.getByLabel('透明背景').check()
    }
    const results = []
    for (const engine of ['vector', 'ortho']) {
      await dialog.getByLabel('渲染引擎').selectOption(engine)
      const png = dialog.locator('a.sw-player-download[href]')
      await expect(png).toBeVisible({ timeout: 45_000 })
      results.push(await png.evaluate(async node => {
        const image = new Image()
        image.src = (node as HTMLAnchorElement).href
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = image.width
        canvas.height = image.height
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(image, 0, 0)
        const color = (x: number) => Array.from(ctx.getImageData(x, image.height / 2, 1, 1).data)
        return { center: color(image.width / 2), gap: color(image.width / 8) }
      }))
    }
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    return results
  }
  const opaqueMask = [20, 22, 26, 255]
  await height(page, 12)
  for (const png of await sample()) expect(png.center).toEqual(opaqueMask)
  await height(page, 35)
  for (const png of await sample()) {
    expect(png.center).not.toEqual(opaqueMask)
    expect(png.center[3]).toBe(255)
  }
  await floors(page).nth(1).click()
  for (const png of await sample(true)) {
    expect(png.center[3]).toBe(255)
    expect(png.gap[3]).toBe(0)
  }
})
