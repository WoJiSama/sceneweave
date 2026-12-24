import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { strFromU8, unzipSync } from 'fflate'
import { createBlankWorld, WorldStore, type WorldDocumentV2 } from '../src/v2/core/index.js'
import { exportMapArchive } from '../src/v2/storage/map-archive.js'
import { chooseMapTool, openBlueprint } from './home-actions'

const floorId = 'ground'
test.use({ actionTimeout: 12_000 })
const bitmap = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACnRFWHRUaXRsZQBGZXJuzTwFfAAAAA1JREFUeJxjSA7Q+A8AA9AB23CwUsUAAAAASUVORK5CYII='
const rect = (x: number, y: number, width: number, height: number) => [
  { x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height },
]

function fixture() {
  const source = new WorldStore({ ...createBlankWorld({ theme: 'indoor', name: '河畔旅店' }), id: 'inn' })
  source.upsertAsset({ id: 'inn-tile', mimeType: 'image/png', dataUrl: bitmap })
  source.addRoom({ floorId, name: '大厅', polygonMm: rect(4000, 4000, 4500, 4200), floorTextureAssetId: 'inn-tile' })
  source.addRoom({ floorId, name: '秘密库房', polygonMm: rect(8500, 4000, 2200, 4200), visibility: 'gm' })
  const shared = source.getSnapshot().walls.find(wall => wall.roomIds.length === 2)!
  source.addOpening(shared.id, { kind: 'door', centerOffsetMm: 2100, widthMm: 900, secret: true })
  source.addPrivacyMask({ floorId, polygonMm: rect(8500, 4000, 2200, 4200) })
  const upperFloor = source.addFloor({ name: '二楼客房', elevationMm: 3200 })!
  source.addRoom({ floorId: upperFloor, name: '客房', polygonMm: rect(5000, 5000, 4300, 3300) })

  const street = new WorldStore({ ...createBlankWorld({ theme: 'outdoor', name: '商业街道', widthMm: 42_000, heightMm: 30_000 }), id: 'street' })
  street.addPath({ floorId, kind: 'road', centerlineMm: [{ x: 1000, y: 23_000 }, { x: 38_000, y: 23_000 }], widthMm: 2200,
    material: 'path-cobble', visibility: 'public', elevationMm: 0 })
  const city = { ...createBlankWorld({ theme: 'outdoor', name: '王城', widthMm: 72_000, heightMm: 54_000 }), id: 'city' }
  const documents = [source.getSnapshot(), street.getSnapshot(), city]
  return exportMapArchive({ containers: [], links: [], maps: documents.map(doc => ({ doc, containerId: null })) })
}

async function blueprint(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const doc = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await dialog.getByRole('button', { name: '关闭' }).click()
  return doc
}

const assemblyRow = (page: Page, name: string) => page.getByRole('listitem', { name, exact: true })

async function openMap(page: Page, name: string) {
  await page.locator('.sw-project-row').filter({ has: page.getByRole('heading', { name, exact: true }) })
    .getByRole('button', { name: '继续编辑' }).click()
  await expect(page.getByRole('textbox', { name: '工程名称' })).toHaveValue(name)
}

async function openAssembly(page: Page) {
  await page.getByRole('button', { name: '地图与入口', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '地图与入口' })
  await dialog.getByRole('button', { name: '建筑拼装', exact: true }).click()
  return dialog
}

test('places and edits an inn on a street, detaches it for delivery, and composes the street into a city', async ({ page }) => {
  test.slow()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('./')
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('导入地图 / 工程').click()])
  await chooser.setFiles({ name: '王城初稿.sceneweave-maps.zip', mimeType: 'application/zip', buffer: Buffer.from(fixture()) })
  await openMap(page, '商业街道')
  let dialog = await openAssembly(page)
  await dialog.getByLabel('来源地图').selectOption({ label: '河畔旅店' })
  await dialog.getByRole('button', { name: '预览放置' }).click()
  const preview = dialog.getByLabel('建筑落点预览')
  await preview.click({ position: { x: 120, y: 110 } })
  await expect(dialog.getByLabel('落点 X（米）')).not.toHaveValue('21')
  await dialog.getByLabel('落点 X（米）').fill('22')
  await dialog.getByLabel('落点 Y（米）').fill('13')
  await dialog.getByLabel('顺时针旋转').selectOption('1')
  await dialog.getByRole('button', { name: '放置建筑', exact: true }).click()
  await expect(assemblyRow(page, '河畔旅店')).toContainText('2 层 · 90°')
  await dialog.getByRole('button', { name: '关闭' }).click()
  const placed = await blueprint(page)
  expect(placed.assemblies?.[0]).toMatchObject({ anchorMm: { x: 22_000, y: 13_000 }, quarterTurns: 1 })
  expect(placed.floors.map(floor => floor.elevationMm)).toEqual([0, 3200])
  const shared = placed.walls.find(wall => wall.roomIds.length === 2)!
  expect(shared.openings[0]).toMatchObject({ wallId: shared.id, secret: true, centerOffsetMm: 2100 })
  expect(placed.paths[0].kind).toBe('road')

  await page.getByRole('group', { name: '受众' }).getByRole('button', { name: '玩家' }).click()
  await expect(page.locator('.sw-map-counts')).toContainText('房间 1')
  await expect(button('地图与入口')).toHaveCount(0)
  await page.getByRole('group', { name: '受众' }).getByRole('button', { name: '主持人 GM' }).click()
  await button('3D 沙盘').click()
  await expect.poll(() => page.evaluate(() => window.__sceneweave3dMetrics?.().drawCalls ?? 0)).toBeGreaterThan(0)
  await button('2D 平面').click()

  dialog = await openAssembly(page)
  let row = assemblyRow(page, '河畔旅店')
  await row.getByLabel('编辑楼层').selectOption({ label: '2F' })
  await row.getByRole('button', { name: '进入内部编辑' }).click()
  await expect(button('2F')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: /退出建筑/ })).toBeVisible()
  await chooseMapTool(page, '道路')
  await page.getByLabel('编辑战术地图').click()
  await button('玩家').click()
  await expect(page.getByRole('button', { name: /退出建筑|草稿/ })).toHaveCount(0)
  await button('主持人 GM').click()
  await expect(page.getByRole('button', { name: /退出建筑/ })).toBeVisible()
  await expect(page.getByRole('complementary', { name: '画布快捷属性' }).getByRole('status')).toHaveText('已定 1 点')
  await button('取消绘制').click()
  await chooseMapTool(page, '物件')
  await page.getByLabel('连续放置').check()
  await button('木架长桌').click()
  await page.locator('.sw-canvas2d').click()
  const edited = await blueprint(page)
  expect(edited.props[0]).toMatchObject({ layerId: edited.assemblies![0].editLayerId, floorId: edited.floors[1].id })
  await page.getByRole('button', { name: /退出建筑/ }).click()
  await button('1F').click()

  dialog = await openAssembly(page)
  row = assemblyRow(page, '河畔旅店')
  await row.getByRole('button', { name: '移动 / 旋转' }).click()
  await dialog.getByLabel('落点 X（米）').fill('30')
  await dialog.getByLabel('落点 Y（米）').fill('14')
  await dialog.getByLabel('顺时针旋转').selectOption('2')
  await dialog.getByRole('button', { name: '应用移动和旋转' }).click()
  await dialog.getByRole('button', { name: '关闭' }).click()
  const moved = await blueprint(page)
  expect(moved.assemblies?.[0]).toMatchObject({ anchorMm: { x: 30_000, y: 14_000 }, quarterTurns: 2 })
  expect(moved.props[0].id).toBe(edited.props[0].id)
  expect(moved.props[0].positionMm).not.toEqual(edited.props[0].positionMm)
  expect(moved.walls.find(wall => wall.id === shared.id)?.openings[0].id).toBe(shared.openings[0].id)
  await button('撤销').click()
  expect(await blueprint(page)).toEqual(edited)
  await button('重做').click()

  dialog = await openAssembly(page)
  row = assemblyRow(page, '河畔旅店')
  await row.getByRole('button', { name: '复制', exact: true }).click()
  await dialog.getByLabel('落点 X（米）').fill('8')
  await dialog.getByLabel('落点 Y（米）').fill('15')
  await dialog.getByRole('button', { name: '放置建筑副本' }).click()
  await expect(assemblyRow(page, '河畔旅店 副本')).toBeVisible()
  await row.getByRole('button', { name: '拆成地图' }).click()
  await row.getByLabel('独立地图名称').fill('河畔旅店 交付版')
  const [download] = await Promise.all([page.waitForEvent('download'), row.getByRole('button', { name: '下载地图包' }).click()])
  const files = unzipSync(await readFile(await download.path()))
  const archive = JSON.parse(strFromU8(files['maps.json'])) as { maps: { doc: WorldDocumentV2 }[]; links: unknown[] }
  expect(archive.links).toEqual([])
  expect(archive.maps[0].doc).toMatchObject({ name: '河畔旅店 交付版', paths: [], props: [expect.objectContaining({ id: moved.props[0].id })] })
  expect(archive.maps[0].doc.floors).toHaveLength(2)
  expect(Object.keys(files).filter(name => name.endsWith('.png'))).toHaveLength(1)
  await row.getByRole('button', { name: '拆成地图' }).click()
  await row.getByLabel('独立地图名称').fill('河畔旅店 交付版')
  await row.getByRole('button', { name: '保存独立地图' }).click()
  await expect(dialog.getByText('已将「河畔旅店 交付版」存为独立地图。')).toBeVisible()
  await dialog.getByRole('button', { name: '关闭' }).click()

  await button('首页').click()
  await expect(page.getByRole('heading', { name: '本地工程库' })).toBeVisible()
  await page.reload()
  await openMap(page, '河畔旅店 交付版')
  expect((await blueprint(page)).props[0].id).toBe(moved.props[0].id)
  await button('首页').click()
  await openMap(page, '河畔旅店')
  const source = await blueprint(page)
  expect(source.props).toEqual([])
  source.rooms[0].name = '新版大厅'
  source.assets['inn-tile'].dataUrl = bitmap
  await openBlueprint(page)
  const importer = page.getByRole('dialog', { name: '工程蓝图' })
  await importer.getByRole('tab', { name: '粘贴 JSON 蓝图导入' }).click()
  await importer.getByLabel('Sceneweave JSON 蓝图').fill(JSON.stringify(source))
  await importer.getByRole('button', { name: '校验并导入蓝图' }).click()
  await expect(importer).toHaveCount(0)
  expect((await blueprint(page)).rooms[0].name).toBe('新版大厅')
  await button('首页').click()
  await openMap(page, '商业街道')

  await button('地图与入口').click()
  const entrances = page.getByRole('dialog', { name: '地图与入口' })
  await entrances.getByRole('button', { name: '新建跨图入口' }).click()
  await entrances.getByLabel('入口名称').fill('旅店备用出口')
  await entrances.getByRole('combobox', { name: '入口位置' }).selectOption(shared.openings[0].id)
  await entrances.getByLabel('目标地图').selectOption({ label: '王城' })
  await entrances.getByRole('button', { name: '保存入口' }).click()
  await expect(entrances.getByText(/旅店备用出口 · 主持人/)).toBeVisible()
  await entrances.getByRole('button', { name: '建筑拼装', exact: true }).click()
  row = assemblyRow(page, '河畔旅店')
  await row.getByRole('button', { name: '预览来源新版' }).click()
  await expect(entrances.getByRole('alert')).toContainText('该建筑范围有关联入口或落点')
  await expect(entrances.getByRole('button', { name: '接受来源新版' })).toBeDisabled()
  await entrances.getByRole('button', { name: '新版另存为副本' }).click()
  await expect(entrances.getByLabel('建筑落点预览')).toBeVisible()

  await entrances.getByRole('button', { name: '跨图入口', exact: true }).click()
  page.once('dialog', confirmation => confirmation.accept())
  await entrances.getByRole('button', { name: '移除关联' }).click()
  await expect(entrances.getByText(/尚未设置入口/)).toBeVisible()
  await entrances.getByRole('button', { name: '建筑拼装', exact: true }).click()
  await row.getByRole('button', { name: '预览来源新版' }).click()
  await expect(entrances.getByLabel('原位更新预览')).toBeVisible()
  const changes = entrances.getByRole('list', { name: '布景变更' })
  await expect(changes).toContainText('木架长桌 · 摆件 · 本地新增将保留')
  await entrances.getByRole('radio', { name: '使用来源布景' }).check()
  await expect(changes).toContainText('木架长桌 · 摆件 · 本地新增将移除')
  await entrances.getByRole('radio', { name: '保留本地布景' }).check()
  await entrances.getByRole('button', { name: '接受来源新版' }).click()
  await expect(entrances.getByText(/更新将保留预览列出的本地布景/)).toBeVisible()
  await entrances.getByRole('button', { name: '确认更新并保留布景' }).click()
  await expect(entrances.getByText(/已在原位置更新「河畔旅店」/)).toBeVisible()
  await entrances.getByRole('button', { name: '关闭' }).click()
  const refreshed = await blueprint(page)
  expect(refreshed.assemblies![0]).toMatchObject({ id: moved.assemblies![0].id, editLayerId: moved.assemblies![0].editLayerId,
    anchorMm: moved.assemblies![0].anchorMm, floorId: floorId, quarterTurns: 2 })
  expect(refreshed.rooms.filter(room => room.name === '新版大厅')).toHaveLength(1)
  expect(refreshed.rooms.filter(room => room.name === '大厅')).toHaveLength(1)
  expect(refreshed.props.find(prop => prop.layerId === moved.assemblies![0].editLayerId)).toMatchObject({ id: moved.props[0].id, positionMm: moved.props[0].positionMm })
  await button('撤销').click()
  expect((await blueprint(page)).rooms.filter(room => room.name === '大厅')).toHaveLength(2)
  await button('首页').click()
  await openMap(page, '王城')
  dialog = await openAssembly(page)
  await dialog.getByLabel('来源地图').selectOption({ label: '商业街道' })
  await dialog.getByRole('button', { name: '预览放置' }).click()
  await dialog.getByRole('button', { name: '放置建筑', exact: true }).click()
  await expect(assemblyRow(page, '河畔旅店')).toContainText('位于 商业街道')
  await expect(assemblyRow(page, '河畔旅店 副本')).toContainText('位于 商业街道')
})
