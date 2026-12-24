import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { addRoomWithSharedWalls, createBlankWorld, type WorldDocumentV2 } from '../src/v2/core/index.js'
import { FILL_VARIANT_SEEDS } from '../src/v2/generators/prop-fill.js'
import { exportProjectArchiveV2 } from '../src/v2/storage/project-archive.js'
import { openBlueprint, useSidebarLayout } from './home-actions'

useSidebarLayout()

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const fill = (page: Page) => page.getByRole('dialog', { name: '批量填充' })
const place = (page: Page) => fill(page).getByRole('button', { name: /^放置 \d+ 件$/ })

async function blueprint(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const data = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  return data
}

async function open(page: Page, doc: WorldDocumentV2) {
  await page.goto('./')
  await page.locator('input[type=file][accept*=".zip"]').setInputFiles({
    name: 'fill.sceneweave2.zip', mimeType: 'application/zip', buffer: Buffer.from(exportProjectArchiveV2(doc)),
  })
  await expect(page.getByLabel('编辑战术地图')).toBeVisible()
}

test('a mixed patch supports preview, reroll, cancellation, one-step undo and reopening', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await open(page, createBlankWorld({ widthMm: 48000, heightMm: 32000 }))
  const dialog = fill(page)
  await page.getByRole('navigation', { name: '绘图工具' }).getByRole('button', { name: '分区填充', exact: true }).click()
  await button(page, '批量填充').click()
  await expect(dialog.getByLabel('快速组合')).toHaveValue('grove')
  await expect(dialog.getByLabel('批量填充预览')).toBeVisible()
  await dialog.getByLabel('数量上限').fill('10001')
  await expect(place(page)).toBeDisabled()
  await dialog.getByLabel('数量上限').fill('32')
  await button(page, '换一批').click()
  await expect(dialog.getByLabel('种子')).toHaveValue('20')
  await button(page, '取消').click()
  expect((await blueprint(page)).props).toHaveLength(0)
  await page.getByRole('navigation', { name: '绘图工具' }).getByRole('button', { name: '分区填充', exact: true }).click()
  await button(page, '批量填充').click()
  await dialog.getByLabel('快速组合').selectOption('meadow')
  await expect(dialog.getByLabel('排列方式')).toHaveValue('clusters')
  await dialog.getByLabel('选择物件或地图样本').selectOption('boulder')
  await button(page, '添加').click()
  await dialog.getByLabel('苔痕巨石权重').fill('5')
  await button(page, '移除林下蕨丛').click()
  await expect(place(page)).toHaveText('放置 96 件')
  await place(page).click()
  const placed = await blueprint(page)
  expect(placed.props).toHaveLength(96)
  expect(new Set(placed.props.map(p => p.category))).toEqual(new Set(['grass-tuft', 'flower-patch', 'boulder']))
  expect(new Set(placed.props.map(p => p.modelSeed))).toEqual(new Set(FILL_VARIANT_SEEDS))
  expect(new Set(placed.props.map(p => p.id)).size).toBe(96)
  await page.getByRole('navigation', { name: '绘图工具' }).getByRole('button', { name: '分区填充', exact: true }).click()
  await button(page, '批量填充').click()
  await button(page, '复用上次').click()
  await expect(dialog.getByLabel('苔痕巨石权重')).toHaveValue('5')
  await page.keyboard.press('Escape')
  await button(page, '撤销').click()
  expect((await blueprint(page)).props).toHaveLength(0)
  await button(page, '重做').click()
  expect(await blueprint(page)).toEqual(placed)
  await expect(page.locator('.sw-save-status')).toHaveAttribute('data-saved', 'true')
  await page.reload()
  await page.locator('.sw-project-row').first().getByRole('button', { name: '继续编辑' }).click()
  expect(await blueprint(page)).toEqual(placed)
  await button(page, '玩家').click()
  await expect(button(page, '批量填充')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('road, private room, protected layers and a reusable embedded model share one workflow', async ({ page }) => {
  const base = createBlankWorld({ widthMm: 46000, heightMm: 34000 })
  const floorId = base.floors[0].id
  const { doc, roomId } = addRoomWithSharedWalls(base, { floorId, visibility: 'gm', name: '后仓',
    polygonMm: [{ x: 2000, y: 2000 }, { x: 18000, y: 2000 }, { x: 18000, y: 14000 }, { x: 2000, y: 14000 }] })
  doc.paths.push({ id: 'lane', kind: 'road', floorId, material: 'path-gravel', visibility: 'public', elevationMm: 0,
    widthMm: 2000, centerlineMm: [{ x: 500, y: 24000 }, { x: 45000, y: 24000 }] })
  doc.layers = [{ id: 'lock', name: '冻结', visible: true, order: 1, locked: true },
    { id: 'hidden', name: '隐藏', visible: false, order: 2, locked: false }]
  for (const layerId of ['lock', 'hidden']) doc.terrainAreas.push({ ...base.terrainAreas[0], id: 'area-' + layerId, layerId })
  const bytes = await readFile('public/assets/models/crate.glb')
  doc.assets.model = { id: 'model', mimeType: 'model/gltf-binary', dataUrl: 'data:model/gltf-binary;base64,' + bytes.toString('base64') }
  for (const [i, x] of [26000, 7000].entries()) doc.props.push({ id: 'box' + i, category: 'crate', layer: 'object', floorId,
    name: i ? '室内样本' : '自制箱', visibility: 'public', rotationDeg: 0, modelAssetId: 'model', elevationMm: 0,
    sizeMm: { width: 720, depth: 630, height: 690 }, positionMm: { x, y: 8000 } })
  await open(page, doc)
  const dialog = fill(page)
  const target = dialog.getByLabel('填充范围')
  const options = dialog.getByLabel('选择物件或地图样本')
  await page.getByRole('navigation', { name: '绘图工具' }).getByRole('button', { name: '分区填充', exact: true }).click()
  await button(page, '批量填充').click()
  await expect(target.locator('[value="area-lock"]')).toBeDisabled()
  await expect(target.locator('[value="area-hidden"]')).toHaveCount(0)
  await target.selectOption('lane')
  await expect(dialog.getByLabel('快速组合')).toHaveValue('avenue')
  await dialog.getByLabel('沿绘制方向').selectOption('left')
  await dialog.getByLabel('路边退距（米）').fill('1.5')
  await options.selectOption('sample:box1')
  await button(page, '只用它').click()
  await expect(dialog.getByRole('alert')).toContainText('隐藏样本')
  await expect(place(page)).toBeDisabled()
  await options.selectOption('sample:box0')
  await button(page, '只用它').click()
  await dialog.getByLabel('数量上限').fill('6')
  await button(page, '放置 6 件').click()
  const first = await blueprint(page)
  expect(first.props).toHaveLength(8)
  expect(first.props.slice(2).every(p => p.positionMm.y < 21500 && p.modelAssetId === 'model' && p.visibility === 'public')).toBe(true)
  expect(Object.keys(first.assets)).toEqual(['model'])
  await page.getByRole('navigation', { name: '绘图工具' }).getByRole('button', { name: '分区填充', exact: true }).click()
  await button(page, '批量填充').click()
  await target.selectOption(roomId)
  await expect(dialog.getByLabel('快速组合')).toHaveValue('warehouse')
  await expect(dialog.getByLabel('排列方式')).toHaveValue('grid')
  await dialog.getByLabel('数量上限').fill('8')
  await button(page, '放置 8 件').click()
  expect((await blueprint(page)).props.slice(8).every(p => p.roomId === roomId && p.visibility === 'gm')).toBe(true)
  await button(page, '玩家').click()
  await expect(page.locator('.sw-map-counts')).toContainText('物件 7')
})

test('a selected sample can fill the floor and each copy stays independently editable', async ({ page }) => {
  const doc = createBlankWorld({ widthMm: 22000, heightMm: 16000 })
  doc.props.push({ id: 'origin', floorId: doc.floors[0].id, category: 'crate', layer: 'object', visibility: 'public', name: '货箱甲',
    modelSeed: 19, positionMm: { x: 11000, y: 8000 }, sizeMm: { width: 1200, depth: 1000, height: 1100 },
    elevationMm: 0, scale: 1.25, rotationDeg: 42 })
  await open(page, doc)
  await button(page, '适应画布').click()
  await page.getByLabel('编辑战术地图').click()
  await expect(page.getByLabel('物件名称')).toHaveValue('货箱甲')
  await page.getByRole('navigation', { name: '绘图工具' }).getByRole('button', { name: '分区填充', exact: true }).click()
  await button(page, '批量填充').click()
  await expect(fill(page).getByLabel('货箱甲权重')).toBeVisible()
  await fill(page).getByLabel('数量上限').fill('9')
  await button(page, '放置 9 件').click()
  const made = await blueprint(page)
  expect(made.props).toHaveLength(10)
  expect(made.props.every(item => item.name === '货箱甲' && item.modelSeed === 19 && item.scale! >= 1.125)).toBe(true)
  await page.getByLabel('编辑战术地图').click()
  await button(page, '+15°').click()
  const edited = await blueprint(page)
  expect(edited.props[0].rotationDeg).toBe(57)
  expect(edited.props.slice(1)).toEqual(made.props.slice(1))
})

test('a 10,000-item preview uses footprints and commits or undoes the exact count on a narrow screen', async ({ page }) => {
  test.slow()
  await open(page, createBlankWorld({ theme: 'indoor', widthMm: 275000, heightMm: 275000 }))
  await page.getByRole('navigation', { name: '绘图工具' }).getByRole('button', { name: '分区填充', exact: true }).click()
  await button(page, '批量填充').click()
  const dialog = fill(page)
  await expect(dialog.getByLabel('快速组合')).toHaveValue('warehouse')
  await dialog.getByLabel('数量上限').fill('10000')
  await expect(dialog).toContainText('色块表示物件的实际位置', { timeout: 30000 })
  await page.setViewportSize({ width: 390, height: 844 })
  const body = dialog.locator('.sw-modal-body')
  expect(await body.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await expect(button(page, '放置 10000 件')).toBeInViewport()
  await place(page).click()
  await page.setViewportSize({ width: 1300, height: 850 })
  await expect(page.locator('.sw-map-counts')).toContainText('物件 10000', { timeout: 30000 })
  await button(page, '撤销').click()
  await expect(page.locator('.sw-map-counts')).toContainText('物件 0')
})
