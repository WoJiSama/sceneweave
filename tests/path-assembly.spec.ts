import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { checkTerrainRoute } from '../src/shared/geometry/terrain-travel.js'
import type { BoundsMm, PointMm, Prop } from '../src/shared/model/scene.js'
import { createKeyboardProject, keyboardProjectBackup, keyboardResourceHashes, keyboardWorkspaceSaved, selectKeyboardProp } from './keyboard-ux-helpers'
import { openOutdoorTask, openSceneObjects, openWorkspaceModule } from './workspace-navigation-helpers'
import { expectDirectEdit, mapExportButton, openDetailsBySummary } from './workspace-ux-helpers'

async function worldClick(page: Page, point: PointMm, extent: { width: number; height: number }) {
  const canvas = page.locator('canvas[aria-label="材质场景主持人预览"]')
  const box = await canvas.boundingBox()
  if (!box) throw new Error('Missing visible map')
  await page.mouse.click(box.x + box.width * point.x / extent.width, box.y + box.height * point.y / extent.height)
}

async function applied(page: Page) {
  await expectDirectEdit(page)
  await keyboardWorkspaceSaved(page)
}

async function adoptCatalogChange(page: Page) {
  const review = page.getByRole('region', { name: '候选审阅', exact: true })
  await review.getByRole('button', { name: '应用修改', exact: true }).click({ timeout: 45_000 })
  await expect(review).toHaveCount(0)
  await keyboardWorkspaceSaved(page)
}

async function png(page: Page, info: TestInfo, audience: 'gm' | 'player', name = 'bridges') {
  const destination = info.outputPath(`${name}-${audience}.png`)
  const button = await mapExportButton(page, audience), pending = page.waitForEvent('download')
  await button.click()
  await (await pending).saveAs(destination)
  await keyboardWorkspaceSaved(page)
  const data = await readFile(destination)
  expect([...data.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
  expect(Math.max(data.readUInt32BE(16), data.readUInt32BE(20))).toBe(4096)
  await page.locator('details.workspace-export-menu > summary').click()
  return data
}

const dimensions = { width: 34000, height: 20000 }

test('draws two bridge styles through the same tool and exports a re-editable project', async ({ page, browser }, info) => {
  test.setTimeout(180000)
  page.setDefaultTimeout(12000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await createKeyboardProject(page, '跨水桥梁 · 钢板与木栈桥', { widthMeters: 34, heightMeters: 20 })

  const terrain = await openOutdoorTask(page, '地形与高程')
  await openDetailsBySummary(terrain, /^精确坐标 · 区域轮廓$/)
  await terrain.getByLabel('室外坐标', { exact: true }).fill('9500,0\n24500,0\n24500,20000\n9500,20000')
  await terrain.getByLabel('地形高程', { exact: true }).fill('-0.35')
  await terrain.getByLabel('地形高程', { exact: true }).press('Tab')
  await terrain.getByLabel('区域阻挡移动', { exact: true }).check()
  await terrain.getByRole('button', { name: '创建地面', exact: true }).click()
  await applied(page)
  const shoreObjects = await openSceneObjects(page, '结构')
  await shoreObjects.locator('[data-entity-id^="terrain-"]').click()
  const river = page.getByRole('region', { name: '室外对象属性', exact: true })
  await openDetailsBySummary(river, /^水面与静态浪纹$/)
  await river.getByLabel('水色', { exact: true }).fill('#1F625E')
  await river.getByLabel('浪花颜色', { exact: true }).fill('#9EE1CC')
  await river.getByLabel('浪纹强度', { exact: true }).fill('0.24')
  await river.getByRole('button', { name: '预览水面外观', exact: true }).click()
  await applied(page)

  const steel = await openOutdoorTask(page, '桥梁')
  await steel.getByLabel('重复源节', { exact: true }).selectOption('steel')
  await steel.getByLabel('沿线灯具', { exact: true }).selectOption('default')
  await steel.getByRole('button', { name: '在画布绘制桥梁路线' }).click()
  await worldClick(page, { x: 3500, y: 5100 }, dimensions)
  await worldClick(page, { x: 30000, y: 5100 }, dimensions)
  await expect(page.getByRole('status', { name: '地形绘制提示' })).toContainText('2 个点')
  await page.getByRole('group', { name: '地图视口', exact: true }).press('Enter')
  await applied(page)
  const steelSnapshot = await keyboardProjectBackup(page, info.outputPath('straight.sceneweave'))
  const [steelPath] = Object.values(steelSnapshot.document.paths)
  expect(steelPath.assembly?.recipe.sides).toBe('both')
  expect(steelPath.assembly?.bridge?.finish).toBe('steel')

  const wood = await openOutdoorTask(page, '桥梁')
  await wood.getByLabel('桥梁结构饰面', { exact: true }).selectOption('timber')
  await wood.getByLabel('桥上道路材质', { exact: true }).selectOption({ label: '露台石板' })
  await wood.getByLabel('重复源节', { exact: true }).selectOption('timber')
  await wood.getByLabel('铺设侧', { exact: true }).selectOption('right')
  await wood.getByLabel('沿线灯具', { exact: true }).selectOption('')
  await wood.getByLabel('装配通行净宽', { exact: true }).fill('1.6')
  await wood.getByLabel('装配通行净宽', { exact: true }).press('Tab')
  await openDetailsBySummary(wood, /^精确坐标 · 桥梁路线$/)
  await wood.getByLabel('沿线构件坐标', { exact: true }).fill('3500,11300\n15000,11300\n15000,16300\n30000,16300')
  await openDetailsBySummary(wood, /^边带与入口留空$/)
  await wood.getByRole('button', { name: '添加沿线开口' }).click()
  await wood.getByLabel('开口侧 1').selectOption('right')
  await wood.getByLabel('开口开始里程 1').fill('3.4')
  await wood.getByLabel('开口开始里程 1').press('Tab')
  await wood.getByLabel('开口结束里程 1').fill('5')
  await wood.getByLabel('开口结束里程 1').press('Tab')
  await wood.getByRole('button', { name: '预览桥梁', exact: true }).click()
  await applied(page)
  const both = await keyboardProjectBackup(page, info.outputPath('before-adjustment.sceneweave'))
  const timber = Object.values(both.document.paths).find(path => path.id !== steelPath.id)!
  expect(timber.assembly?.bridge?.finish).toBe('timber')
  expect(timber.surfaceStyle?.base.materialRef.id).toBeTruthy()
  expect(timber.assembly?.recipe.gaps).toEqual([{ side: 'right', fromMm: 3400, toMm: 5000 }])
  expect(Object.keys(timber.assembly!.members).every(key => key.startsWith('right:'))).toBe(true)

  const objects = await openSceneObjects(page, '结构')
  await objects.locator('[data-entity-id="' + steelPath.id + '"]').click()
  const inspector = page.getByRole('region', { name: '室外对象属性', exact: true })
  await openDetailsBySummary(inspector, /^构件 \d+ 件/)
  await inspector.getByRole('button', { name: '选择构件 左侧 · 路段 1 · 第 1 节 · 灯', exact: true }).click()
  const target = steelPath.assembly!.members['left:0:0:lamp']
  if (target.state !== 'placed') throw new Error('Missing generated lamp')
  const before = both.document.props[target.propId]
  const position = page.getByLabel('物件 X', { exact: true })
  await position.fill(String((before.positionMm.x + 120) / 1000)); await position.press('Enter')
  await keyboardWorkspaceSaved(page)
  await expect(position).toHaveValue(String((before.positionMm.x + 120) / 1000))

  await objects.locator('[data-entity-id="' + steelPath.id + '"]').click()
  await openDetailsBySummary(inspector, /^精确坐标 · 桥梁路线$/)
  const route = steelPath.centerlineMm
  await inspector.getByLabel('沿线构件坐标', { exact: true }).fill(route.map(({ x, y }, i) => (i ? x + 800 : x) + ',' + y).join('\n'))
  await inspector.getByRole('button', { name: '预览更新沿线构件' }).click()
  await applied(page)

  await png(page, info, 'gm')
  await png(page, info, 'player')
  const backup = info.outputPath('bridges.sceneweave')
  const exported = await keyboardProjectBackup(page, backup), final = exported.document
  expect(final.paths[steelPath.id].centerlineMm[1].x).toBe(route[1].x + 800)
  expect(final.props[target.propId].positionMm.x).toBe(before.positionMm.x + 120)
  const cold = await browser.newContext()
  try {
    const fresh = await cold.newPage()
    fresh.setDefaultTimeout(12000)
    fresh.on('pageerror', error => errors.push(error.message))
    await fresh.goto(new URL('./#home', page.url()).href)
    const chooser = fresh.waitForEvent('filechooser')
    await fresh.getByTestId('workspace-home').getByRole('button', { name: '打开工程文件', exact: true }).click()
    await (await chooser).setFiles(backup)
    await keyboardWorkspaceSaved(fresh)
    const imported = await keyboardProjectBackup(fresh, info.outputPath('cold-import.sceneweave'))
    expect(imported.document.paths).toEqual(final.paths)
    expect(imported.document.props).toEqual(final.props)
    expect(keyboardResourceHashes(imported.hashes)).toEqual(keyboardResourceHashes(exported.hashes))
    const restoredObjects = await openSceneObjects(fresh, '结构')
    await restoredObjects.locator('[data-entity-id="' + timber.id + '"]').click()
    const restored = fresh.getByRole('region', { name: '室外对象属性', exact: true })
    await restored.getByLabel('桥梁结构饰面', { exact: true }).selectOption('steel')
    await restored.getByRole('button', { name: '预览更新沿线构件' }).click()
    await applied(fresh)
    const edited = await keyboardProjectBackup(fresh, info.outputPath('cold-edited.sceneweave'))
    expect(edited.document.paths[timber.id].assembly?.bridge?.finish).toBe('steel')
    expect(edited.document.paths[timber.id].surfaceStyle).toEqual(timber.surfaceStyle)
    expect(edited.document.paths[timber.id].assembly?.recipe.section.kind).toBe('timber')
    expect(edited.document.paths[timber.id].assembly?.members).toEqual(timber.assembly?.members)
    await restored.getByLabel('桥上道路材质', { exact: true }).selectOption('')
    await restored.getByRole('button', { name: '预览更新道路铺装', exact: true }).click()
    await applied(fresh)
    const repaved = await keyboardProjectBackup(fresh, info.outputPath('cold-repaved.sceneweave'))
    expect(repaved.document.paths).toEqual({ ...edited.document.paths, [timber.id]: { ...edited.document.paths[timber.id], surfaceStyle: null } })
    expect(repaved.document.terrainAreas).toEqual(edited.document.terrainAreas)
    expect(repaved.document.props).toEqual(edited.document.props)
  } finally { await cold.close() }
  expect(errors).toEqual([])
})



async function size(form: Locator, label: string, value: string) {
  const input = form.getByLabel(label, { exact: true })
  await input.fill(value)
  await input.press('Tab')
}

async function moveMemberX(page: Page, prop: Prop, shiftMm: number) {
  await selectKeyboardProp(page, prop.id)
  const input = page.getByLabel('物件 X', { exact: true })
  await input.fill(String((prop.positionMm.x + shiftMm) / 1000))
  await input.press('Enter')
  await keyboardWorkspaceSaved(page)
}

async function selectOutdoorObject(page: Page, id: string) {
  const objects = await openSceneObjects(page, '结构')
  await objects.getByLabel('搜索场景对象', { exact: true }).fill(id)
  await objects.locator(`[data-entity-id="${id}"]`).click()
  return page.getByRole('region', { name: '室外对象属性', exact: true })
}

async function replayEdit(page: Page, name: '撤销编辑' | '重做编辑') {
  await page.getByRole('button', { name, exact: true }).click()
  await keyboardWorkspaceSaved(page)
}

async function assertRenderedOpening(page: Page, info: TestInfo, name: string, bounds: BoundsMm, center: PointMm, closeGap: () => Promise<void>) {
  const canvas = page.getByLabel('材质场景主持人预览', { exact: true })
  const fraction = { x: (center.x - bounds.x) / bounds.width, y: (center.y - bounds.y) / bounds.height }
  const canvasPixel = () => canvas.evaluate((node: HTMLCanvasElement, at) => {
    const x = Math.floor(at.x * node.width), y = Math.floor(at.y * node.height)
    return [...node.getContext('2d')!.getImageData(x, y, 1, 1).data]
  }, fraction)
  const { PNG } = createRequire(import.meta.url)('../node_modules/playwright-core/lib/utilsBundle.js')
  const pngPixel = (bytes: Buffer): number[] => {
    const raster = PNG.sync.read(bytes)
    const x = Math.floor(fraction.x * raster.width), y = Math.floor(fraction.y * raster.height)
    const i = (y * raster.width + x) * 4
    return [...raster.data.subarray(i, i + 4)]
  }
  const visibleDifference = (first: number[], second: number[]) =>
    first.slice(0, 3).reduce((sum, value, i) => sum + Math.abs(value - second[i]), 0)
  const openCanvas = await canvasPixel()
  await canvas.screenshot({ path: info.outputPath(`${name}-canvas.png`) })
  await png(page, info, 'gm', name)
  const player = await png(page, info, 'player', name)
  // Change only the presence of the gap to compare the same world point against a solid span.
  await closeGap()
  expect(visibleDifference(openCanvas, await canvasPixel())).toBeGreaterThan(30)
  const closed = await png(page, info, 'player', `${name}-gap-closed`)
  expect(visibleDifference(pngPixel(player), pngPixel(closed))).toBeGreaterThan(30)
  await replayEdit(page, '撤销编辑')
  expect(await canvasPixel()).toEqual(openCanvas)
  return player
}

async function browseLineStyles(page: Page, scope: 'project' | 'mine') {
  await openWorkspaceModule(page, '素材')
  const library = page.getByRole('region', { name: '组件素材库', exact: true })
  await library.getByRole('button', { name: '浏览素材', exact: true }).click()
  await library.getByLabel('素材来源', { exact: true }).selectOption(scope)
  await expect(library).toHaveAttribute('aria-busy', 'false')
  return library
}

async function manageLineStyles(library: Locator) {
  await library.getByRole('button', { name: /^导入\/管理/ }).click()
  await openDetailsBySummary(library, /^批量添加与个人素材管理/)
}

async function publishStyle(page: Page, label: '预览新建样式' | '预览发布新版') {
  await page.getByRole('button', { name: label, exact: true }).click()
  await applied(page)
}

test('reuses and reopens the same industrial structure on a straight and an edited bent bridge', async ({ page, browser }, info) => {
  test.setTimeout(210000)
  page.setDefaultTimeout(14000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await createKeyboardProject(page, '工业桥梁 · 直桥与折桥', { widthMeters: 34, heightMeters: 20 })

  const resources = await openWorkspaceModule(page, '素材')
  await openDetailsBySummary(resources, /^素材专题$/)
  const packs = page.getByRole('region', { name: '主题素材包', exact: true })
  await openDetailsBySummary(packs, /^主题素材包 · 场景与画风$/)
  await packs.getByLabel('选择主题包', { exact: true }).selectOption('modern')
  await packs.getByRole('button', { name: '加载所选主题包', exact: true }).click()
  await packs.getByRole('checkbox', { name: '选择主题素材 城市细粒沥青', exact: true }).check({ timeout: 45000 })
  await packs.getByRole('button', { name: '预览添加所选 1 项主题素材', exact: true }).click()
  await adoptCatalogChange(page)

  const terrain = await openOutdoorTask(page, '地形与高程')
  await openDetailsBySummary(terrain, /^精确坐标 · 区域轮廓$/)
  const addTerrain = async (points: string) => {
    await terrain.getByLabel('室外坐标', { exact: true }).fill(points)
    await terrain.getByRole('button', { name: '创建地面', exact: true }).click()
    await applied(page)
  }
  await size(terrain, '地形高程', '-0.35')
  await terrain.getByLabel('区域阻挡移动', { exact: true }).check()
  await addTerrain('9000,0\n25300,0\n25300,20000\n9000,20000')
  const objects = await openSceneObjects(page, '结构')
  await objects.locator('[data-entity-id^="terrain-"]').click()
  const inspector = page.getByRole('region', { name: '室外对象属性', exact: true })
  await openDetailsBySummary(inspector, /^水面与静态浪纹$/)
  await inspector.getByLabel('水色', { exact: true }).fill('#146361')
  await inspector.getByLabel('浪花颜色', { exact: true }).fill('#80c0b1')
  await inspector.getByRole('button', { name: '预览水面外观', exact: true }).click()
  await applied(page)

  await openOutdoorTask(page, '地形与高程')
  await openDetailsBySummary(terrain, /^精确坐标 · 区域轮廓$/)
  await size(terrain, '地形高程', '0')
  await terrain.getByLabel('区域阻挡移动', { exact: true }).uncheck()
  await terrain.getByLabel('地形材质', { exact: true }).selectOption({ label: '城市细粒沥青' })
  await addTerrain('0,0\n9000,0\n9000,20000\n0,20000')
  await addTerrain('25300,0\n34000,0\n34000,20000\n25300,20000')

  const styles = await openOutdoorTask(page, '沿线样式'), publishing = styles.locator('details').first()
  const styleName = '铆接环岸工业桥'
  await publishing.getByLabel('样式名称').fill(styleName)
  await publishing.getByLabel('重复源节').selectOption('profile:boxGirder')
  await openDetailsBySummary(publishing, /^工业桥构件$/)
  await size(publishing, '支座间距', '3.4')
  await size(publishing, '支座长度', '0.72')
  await size(publishing, '桥头搭接长度', '1.35')
  await publishing.getByLabel('显示梁腹和下层投影').check()
  await size(publishing, '梁腹显示厚度', '1.65')
  await publishing.getByLabel('沿线灯具').selectOption('default')
  await publishing.getByLabel('每隔几处支座放灯').fill('2')
  await publishing.getByLabel('沿线灯具照地').check()
  await size(publishing, '照地半径', '1.8')
  await publishStyle(page, '预览新建样式')

  const bridge = await openOutdoorTask(page, '桥梁')
  const route = bridge.getByLabel('沿线构件坐标', { exact: true })
  await bridge.getByLabel('重复源节').selectOption({ label: styleName + ' · v1' })
  await openDetailsBySummary(bridge, /^精确坐标 · 桥梁路线$/)
  await route.fill('9400,4750\n24900,4750')
  await bridge.getByRole('button', { name: '预览桥梁', exact: true }).click()
  await applied(page)
  const straight = await keyboardProjectBackup(page, info.outputPath('industrial-straight.sceneweave'))
  const straightPath = Object.values(straight.document.paths)[0]

  await openOutdoorTask(page, '桥梁')
  await openDetailsBySummary(bridge, /^精确坐标 · 桥梁路线$/)
  await bridge.getByLabel('重复源节').selectOption({ label: styleName + ' · v1' })
  await route.fill('6500,11700\n15100,11700\n15100,16100\n24900,16100')
  await size(bridge, '装配通行净宽', '2.85')
  await openDetailsBySummary(bridge, /^边带与入口留空$/)
  await bridge.getByRole('button', { name: '添加沿线开口' }).click()
  await size(bridge, '开口开始里程 1', '1.45')
  await size(bridge, '开口结束里程 1', '2.25')
  await bridge.getByRole('button', { name: '预览桥梁', exact: true }).click()
  await applied(page)
  const both = await keyboardProjectBackup(page, info.outputPath('industrial-before-manual.sceneweave'))
  const bentPath = Object.values(both.document.paths).find(path => path.id !== straightPath.id)!
  expect(bentPath.assembly!.recipe.section).toEqual(straightPath.assembly!.recipe.section)
  expect(bentPath.assembly!.recipe.structure).toEqual(straightPath.assembly!.recipe.structure)
  const previousCorner = bentPath.assembly!.members['left:1:0:corner']
  if (previousCorner?.state !== 'placed') throw new Error('Missing fitted corner')

  const manualMember = Object.entries(bentPath.assembly!.members).find(([key]) => /^right:2:\d+:supportLamp$/.test(key))?.[1]
  if (manualMember?.state !== 'placed') throw new Error('Missing last-leg lamp')
  const lamp = both.document.props[manualMember.propId]
  await moveMemberX(page, lamp, 320)
  const beforeReroute = await keyboardProjectBackup(page, info.outputPath('industrial-before-reroute.sceneweave'))
  const movedLamp = beforeReroute.document.props[lamp.id]
  expect(movedLamp.positionMm).toEqual({ x: lamp.positionMm.x + 320, y: lamp.positionMm.y })

  await selectOutdoorObject(page, bentPath.id)
  await openDetailsBySummary(inspector, /^精确坐标 · 桥梁路线$/)
  await inspector.getByLabel('沿线构件坐标', { exact: true }).fill('6500,11700\n15100,12100\n15100,16100\n24750,16100')
  await size(inspector, '装配通行净宽', '3.25')
  await inspector.getByRole('button', { name: '预览更新沿线构件', exact: true }).click()
  await applied(page)

  const rerouted = await keyboardProjectBackup(page, info.outputPath('industrial-rerouted.sceneweave'))
  await replayEdit(page, '撤销编辑')
  const undone = await keyboardProjectBackup(page, info.outputPath('industrial-undone.sceneweave'))
  expect(undone.document.paths).toEqual(beforeReroute.document.paths)
  expect(undone.document.props).toEqual(beforeReroute.document.props)
  await replayEdit(page, '重做编辑')
  const redone = await keyboardProjectBackup(page, info.outputPath('industrial-redone.sceneweave'))
  expect(redone.document.paths).toEqual(rerouted.document.paths)
  expect(redone.document.props).toEqual(rerouted.document.props)
  const redonePath = redone.document.paths[bentPath.id]
  const edgeOffset = (redonePath.widthMm + redonePath.assembly!.recipe.shoulderMm) / 2
  const run = Math.hypot(8600, 400)
  const openingCenter = { x: 6500 + (1850 * 8600 + edgeOffset * 400) / run, y: 11700 + (1850 * 400 - edgeOffset * 8600) / run }
  const playerPng = await assertRenderedOpening(page, info, 'industrial', redone.document.exportBoundsMm, openingCenter, async () => {
    await selectOutdoorObject(page, bentPath.id)
    await openDetailsBySummary(inspector, /^边带与入口留空$/)
    await inspector.getByRole('button', { name: '移除开口', exact: true }).click()
    await inspector.getByRole('button', { name: '预览更新沿线构件', exact: true }).click()
    await applied(page)
  })
  const file = info.outputPath('industrial-bridges.sceneweave'), delivered = await keyboardProjectBackup(page, file)
  expect(delivered.document.paths).toEqual(redone.document.paths)
  expect(delivered.document.props).toEqual(redone.document.props)
  expect(delivered.document.props[lamp.id]).toEqual(movedLamp)
  const final = delivered.document.paths[bentPath.id], floorId = final.floorId
  expect(final.widthMm).toBe(3250)
  expect(final.assembly!.recipe.gaps).toEqual([{ side: 'left', fromMm: 1450, toMm: 2250 }])
  expect(final.assembly!.members['left:1:0:corner']).toMatchObject({ propId: previousCorner.propId })
  const corner = delivered.document.props[previousCorner.propId]
  expect(corner.rotationDeg).not.toBe(both.document.props[previousCorner.propId].rotationDeg)
  expect(corner.footprintMm).toEqual({ width: 470, height: 340 })
  const straightWalk = checkTerrainRoute(delivered.document, { floorId, pointsMm: [{ x: 7000, y: 4750 }, { x: 27700, y: 4750 }], widthMm: 2400 })
  expect(straightWalk).toMatchObject({ ok: true, lengthMm: 20700 })
  const approach = [{ x: 4350, y: 11600 }, ...final.centerlineMm, { x: 27700, y: 16100 }]
  const bentWalk = checkTerrainRoute(delivered.document, { floorId, pointsMm: approach, widthMm: final.widthMm })
  expect(bentWalk.issues).toEqual([])
  expect(bentWalk.lengthMm).toBeCloseTo(Math.hypot(10750, 500) + 4000 + 12600)

  const definition = Object.values(delivered.document.prefabDefinitions).find(row => row.name === styleName)!
  const library = await browseLineStyles(page, 'project')
  await library.getByLabel('搜索组件素材').fill(styleName)
  await library.locator(`article[data-definition-id="${definition.id}"]`).getByRole('checkbox').check()
  await manageLineStyles(library)
  await library.getByRole('button', { name: '保存到我的素材（1）', exact: true }).click()
  await expect(library.locator('.catalog-operation-status')).toContainText('已完整安装1项', { timeout: 30000 })
  const libraryDownload = page.waitForEvent('download')
  const libraryFile = info.outputPath('industrial-bridge.sceneweave-library')
  await library.getByRole('button', { name: '备份所选内容与整理（1）', exact: true }).click()
  await (await libraryDownload).saveAs(libraryFile)

  const cold = await browser.newContext()
  try {
    const fresh = await cold.newPage()
    fresh.on('pageerror', error => errors.push(error.message))
    await fresh.goto(new URL('./#home', page.url()).href)
    const chooser = fresh.waitForEvent('filechooser')
    await fresh.getByTestId('workspace-home').getByRole('button', { name: '打开工程文件', exact: true }).click()
    await (await chooser).setFiles(file)
    await keyboardWorkspaceSaved(fresh)
    const reopened = await keyboardProjectBackup(fresh, info.outputPath('industrial-cold.sceneweave'))
    expect(reopened.document.paths).toEqual(delivered.document.paths)
    expect(reopened.document.props).toEqual(delivered.document.props)
    expect(keyboardResourceHashes(reopened.hashes)).toEqual(keyboardResourceHashes(delivered.hashes))
    expect(await png(fresh, info, 'player', 'industrial-cold')).toEqual(playerPng)
    await (await openSceneObjects(fresh, '结构')).locator(`[data-entity-id="${bentPath.id}"]`).click()
    const form = fresh.getByRole('region', { name: '室外对象属性', exact: true })
    await openDetailsBySummary(form, /^工业桥构件$/)
    await expect(form.getByLabel('支座长度', { exact: true })).toHaveValue('0.72')
    await expect(form.getByLabel('梁腹显示厚度', { exact: true })).toHaveValue('1.65')
    await expect(form.getByLabel('照地半径', { exact: true })).toHaveValue('1.8')
    await size(form, '梁腹显示厚度', '1.2')
    await form.getByLabel('照地强度', { exact: true }).fill('0.65')
    await form.getByLabel('工业桥构件外观', { exact: true }).selectOption('alloy')
    await form.getByRole('button', { name: '预览更新沿线构件', exact: true }).click()
    await applied(fresh)
    const edited = await keyboardProjectBackup(fresh, info.outputPath('industrial-cold-edited.sceneweave'))
    expect(edited.document.props[corner.id].appearance).toMatchObject({ bridgeArt: 'alloyCorner' })
    expect(edited.document.props[corner.id].footprintMm).toEqual(corner.footprintMm)
    const updatedPath = edited.document.paths[bentPath.id]
    expect(updatedPath.assembly?.recipe.structure?.relief).toEqual({ depthMm: 1200, shadowOpacity: .55 })
    expect(updatedPath.assembly?.recipe.lamps?.glow).toEqual({ color: '#FFC477', radiusMm: 1800, intensity: .65 })
    expect(updatedPath.surfaceStyle).toEqual(final.surfaceStyle)
    expect(updatedPath.supportRefs).toEqual(final.supportRefs)
    expect(edited.document.terrainAreas).toEqual(reopened.document.terrainAreas)

    const target = await cold.newPage()
    target.setDefaultTimeout(14000)
    target.on('pageerror', error => errors.push(error.message))
    await target.goto(new URL('./#home', page.url()).href)
    await createKeyboardProject(target, '跨工程复用工业桥')
    const importedLibrary = await browseLineStyles(target, 'mine')
    await manageLineStyles(importedLibrary)
    await importedLibrary.getByLabel('导入素材库备份', { exact: true }).setInputFiles(libraryFile)
    await importedLibrary.getByRole('button', { name: '确认导入所选1项', exact: true }).click({ timeout: 30000 })
    await expect(importedLibrary.locator('.catalog-operation-status')).toContainText('已原子导入1项')
    await browseLineStyles(target, 'mine')
    await importedLibrary.getByLabel('搜索组件素材').fill(styleName)
    await importedLibrary.locator(`article[data-definition-id="${definition.id}"]`).getByRole('checkbox').check()
    await manageLineStyles(importedLibrary)
    await importedLibrary.getByRole('button', { name: '预览采用到本工程', exact: true }).click()
    await adoptCatalogChange(target)
    const reusedForm = await openOutdoorTask(target, '桥梁')
    await reusedForm.getByLabel('重复源节').selectOption({ label: styleName + ' · v1' })
    await openDetailsBySummary(reusedForm, /^精确坐标 · 桥梁路线$/)
    await reusedForm.getByLabel('沿线构件坐标').fill('2800,2600\n9200,2600\n11000,6800')
    await reusedForm.getByRole('button', { name: '预览桥梁', exact: true }).click()
    await applied(target)
    const reused = await keyboardProjectBackup(target, info.outputPath('industrial-cross-project.sceneweave'))
    const newPath = Object.values(reused.document.paths)[0]
    expect(newPath.assembly!.recipe.structure).toEqual(definition.pathStyle!.structure)
    expect(newPath.assembly!.recipe.lamps).toEqual(definition.pathStyle!.lamps)
    expect(Object.values(reused.document.props).some(prop => prop.appearance.kind === 'symbol' && prop.appearance.bridgeArt === 'rivetedCorner')).toBe(true)
  } finally { await cold.close() }
  expect(errors).toEqual([])
})

test('publishes and batch-upgrades fixed line styles on a bridge and closed fence', async ({ page, browser }, info) => {
  test.setTimeout(180000)
  page.setDefaultTimeout(14000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await createKeyboardProject(page, '沿线构件 · 灯带桥与闭合围栏', { widthMeters: 34, heightMeters: 20 })

  const terrain = await openOutdoorTask(page, '地形与高程')
  await openDetailsBySummary(terrain, /^精确坐标 · 区域轮廓$/)
  await terrain.getByLabel('室外坐标', { exact: true }).fill('12500,0\n22500,0\n22500,20000\n12500,20000')
  await size(terrain, '地形高程', '-0.35')
  await terrain.getByLabel('区域阻挡移动', { exact: true }).check()
  await terrain.getByRole('button', { name: '创建地面', exact: true }).click()
  await applied(page)
  const shoreObjects = await openSceneObjects(page, '结构')
  await shoreObjects.locator('[data-entity-id^="terrain-"]').click()
  const river = page.getByRole('region', { name: '室外对象属性', exact: true })
  await openDetailsBySummary(river, /^水面与静态浪纹$/)
  await river.getByLabel('水色', { exact: true }).fill('#21434E')
  await river.getByLabel('浪花颜色', { exact: true }).fill('#88C0B8')
  await river.getByRole('button', { name: '预览水面外观', exact: true }).click()
  await applied(page)

  const styles = await openOutdoorTask(page, '沿线样式'), publish = styles.locator('details').first()
  await publish.getByLabel('样式名称').fill('深青合金灯带')
  await publish.getByLabel('重复源节').selectOption('profile:neonAlloy')
  await size(publish, '外观横向宽度', '0.5')
  await size(publish, '实际占地宽度', '0.32')
  await publish.getByLabel('沿线灯具').selectOption('default')
  await publishStyle(page, '预览新建样式')

  const bridge = await openOutdoorTask(page, '桥梁')
  await bridge.getByLabel('重复源节').selectOption({ label: '深青合金灯带 · v1' })
  await openDetailsBySummary(bridge, /^精确坐标 · 桥梁路线$/)
  await bridge.getByLabel('沿线构件坐标').fill('3500,5700\n30000,5700')
  await openDetailsBySummary(bridge, /^边带与入口留空$/)
  await size(bridge, '单侧边带宽', '0.64')
  await bridge.getByRole('button', { name: '预览桥梁', exact: true }).click()
  await applied(page)

  const fence = await openOutdoorTask(page, '实体围栏')
  await fence.getByLabel('闭合围栏', { exact: true }).check()
  await openDetailsBySummary(fence, /^精确坐标 · 围栏路线$/)
  await fence.getByLabel('沿线构件坐标').fill('2800,10300\n10800,10300\n10800,17400\n2800,17400')
  await openDetailsBySummary(fence, /^入口与端部留空$/)
  await fence.getByRole('button', { name: '添加沿线开口' }).click()
  await size(fence, '开口开始里程 1', '2.2')
  await size(fence, '开口结束里程 1', '4.2')
  await fence.getByRole('button', { name: '预览实体围栏', exact: true }).click()
  await applied(page)

  await openOutdoorTask(page, '沿线样式')
  await publish.getByLabel('样式系列', { exact: true }).selectOption({ label: '深青合金灯带 · v1' })
  await size(publish, '外观横向宽度', '0.6')
  await publish.getByLabel('细节粗细').fill('147')
  await publishStyle(page, '预览发布新版')
  await openDetailsBySummary(styles, /^批量更换工程中的沿线样式$/)
  const batch = styles.locator('summary').filter({ hasText: /^批量更换工程中的沿线样式$/ }).locator('..')
  await batch.getByLabel('重复源节').selectOption({ label: '深青合金灯带 · v2' })
  await batch.getByLabel('采用新样式的默认尺寸、节距和灯具').check()
  await batch.getByRole('button', { name: '选择全部可编辑路线' }).click()
  await batch.getByRole('button', { name: '预览批量更换 · 2 条', exact: true }).click()
  await applied(page)
  const versioned = await keyboardProjectBackup(page, info.outputPath('batch-upgraded.sceneweave'))
  const defs = Object.values(versioned.document.prefabDefinitions).filter(item => item.pathStyle)
  expect(defs.map(item => item.version).sort()).toEqual([1, 2])
  const version2 = defs.find(item => item.version === 2)!
  const path = Object.values(versioned.document.paths)[0], boundary = Object.values(versioned.document.visual.base.base.boundaries).find(row => row.fence)!
  expect(path.assembly!.recipe.section).toMatchObject({ ref: { id: version2.id, version: 2 } })
  expect(boundary.fence!.recipe.section).toEqual(path.assembly!.recipe.section)
  expect(boundary.fence!.recipe.gaps).toEqual([{ side: 'both', fromMm: 2200, toMm: 4200 }])
  expect(Object.values(versioned.document.props).some(prop => prop.appearance.kind === 'symbol' && prop.appearance.bridgeArt === 'neonAlloy'
    && prop.appearance.detailPercent === 147 && prop.visualBoundsMm.height === 600 && prop.footprintMm.height === 320)).toBe(true)

  await openOutdoorTask(page, '实体围栏')
  await fence.getByLabel('实体围栏', { exact: true }).selectOption(boundary.id)
  await fence.getByLabel('重复源节').selectOption('profile:wireMesh')
  await fence.getByRole('button', { name: '预览更新实体围栏', exact: true }).click()
  await applied(page)

  const resources = await openWorkspaceModule(page, '素材')
  await openDetailsBySummary(resources, /^素材专题$/)
  const packs = page.getByRole('region', { name: '主题素材包', exact: true })
  await openDetailsBySummary(packs, /^主题素材包 · 场景与画风$/)
  await packs.getByLabel('选择主题包', { exact: true }).selectOption('modern')
  await packs.getByRole('button', { name: '加载所选主题包', exact: true }).click()
  await packs.getByRole('checkbox', { name: '选择主题素材 城市细粒沥青', exact: true }).check({ timeout: 45000 })
  await packs.getByRole('button', { name: '预览添加所选 1 项主题素材', exact: true }).click()
  await adoptCatalogChange(page)

  const road = await openOutdoorTask(page, '道路')
  await openDetailsBySummary(road, /^精确坐标 · 道路中心线$/)
  await road.getByLabel('室外坐标', { exact: true }).fill('27500,9900\n27500,15800\n30800,15800')
  await size(road, '室外通路净宽', '2.4')
  const supports = road.getByLabel('道路支撑表面', { exact: true })
  const ground = await supports.locator('option[value^="floor:"]').getAttribute('value')
  expect(ground).toBeTruthy()
  await supports.selectOption(ground!)
  await road.getByLabel('道路材质', { exact: true }).selectOption({ label: '城市细粒沥青' })
  await road.getByRole('button', { name: '铺设道路', exact: true }).click()
  await applied(page)
  const routes = await openSceneObjects(page, '结构')
  await routes.locator('[data-entity-id^="path-"]').click()
  const roadInspector = page.getByRole('region', { name: '室外对象属性', exact: true })
  await openDetailsBySummary(roadInspector, /^沿线铺设构件$/)
  const roadAssembly = roadInspector.getByRole('group', { name: '沿线构件参数', exact: true })
  await roadAssembly.getByLabel('重复源节', { exact: true }).selectOption('profile:concreteBarrier')
  await roadAssembly.getByLabel('铺设侧', { exact: true }).selectOption('left')
  await roadAssembly.getByLabel('沿线灯具').selectOption('default')
  await openDetailsBySummary(roadAssembly, /^边带与入口留空$/)
  await size(roadAssembly, '单侧边带宽', '0.7')
  await roadAssembly.getByRole('button', { name: '预览更新沿线构件', exact: true }).click()
  await applied(page)

  await openOutdoorTask(page, '沿线样式')
  await openDetailsBySummary(styles, /^批量更换工程中的沿线样式$/)
  await batch.getByLabel('重复源节').selectOption('profile:safetyBeam')
  await batch.getByRole('checkbox', { name: /道路 .*拼装混凝土隔离墩/ }).check()
  await batch.getByRole('button', { name: '预览批量更换 · 1 条', exact: true }).click()
  await applied(page)

  await png(page, info, 'gm')
  await png(page, info, 'player')
  const file = info.outputPath('line-styles.sceneweave'), exported = await keyboardProjectBackup(page, file)
  const adoptedRoad = Object.values(exported.document.paths).find(item => item.id.startsWith('path-'))!
  expect(exported.document.materials[adoptedRoad.surfaceStyle!.base.materialRef.id].name).toBe('城市细粒沥青')
  expect(adoptedRoad.assembly!.recipe).toMatchObject({ sides: 'left', dimensions: { visualWidthMm: 540, footprintWidthMm: 540 },
    section: { kind: 'profile', profile: 'safetyBeam', lengthMm: 2300 }, lamps: { every: 3 } })
  const own = await browseLineStyles(page, 'project')
  await own.getByLabel('搜索组件素材').fill(version2.name)
  await own.locator(`article[data-definition-id="${version2.id}"]`).getByRole('checkbox').check()
  await manageLineStyles(own)
  await own.getByRole('button', { name: '保存到我的素材（1）', exact: true }).click()
  await expect(own.locator('.catalog-operation-status')).toContainText('已完整安装1项', { timeout: 30000 })
  const pendingLibrary = page.waitForEvent('download'), libraryFile = info.outputPath('line-styles.sceneweave-library')
  await own.getByRole('button', { name: '备份所选内容与整理（1）', exact: true }).click()
  await (await pendingLibrary).saveAs(libraryFile)

  const cold = await browser.newContext()
  try {
    const fresh = await cold.newPage()
    fresh.on('pageerror', error => errors.push(error.message))
    await fresh.goto(new URL('./#home', page.url()).href)
    const chooser = fresh.waitForEvent('filechooser')
    await fresh.getByTestId('workspace-home').getByRole('button', { name: '打开工程文件', exact: true }).click()
    await (await chooser).setFiles(file)
    await keyboardWorkspaceSaved(fresh)
    const restored = await keyboardProjectBackup(fresh, info.outputPath('line-styles-cold.sceneweave'))
    expect(restored.document.visual).toEqual(exported.document.visual)
    expect(restored.document.paths).toEqual(exported.document.paths)
    expect(restored.document.prefabDefinitions).toEqual(exported.document.prefabDefinitions)
    expect(keyboardResourceHashes(restored.hashes)).toEqual(keyboardResourceHashes(exported.hashes))
    const restoredFence = await openOutdoorTask(fresh, '实体围栏')
    await restoredFence.getByLabel('实体围栏', { exact: true }).selectOption(boundary.id)
    await expect(restoredFence.getByLabel('重复源节')).toHaveValue('profile:wireMesh')

    const target = await cold.newPage()
    target.on('pageerror', error => errors.push(error.message))
    await target.goto(new URL('./#home', page.url()).href)
    await createKeyboardProject(target, '从个人素材库复用沿线样式')
    const library = await browseLineStyles(target, 'mine')
    await manageLineStyles(library)
    await library.getByLabel('导入素材库备份', { exact: true }).setInputFiles(libraryFile)
    await library.getByRole('button', { name: '确认导入所选1项', exact: true }).click({ timeout: 30000 })
    await expect(library.locator('.catalog-operation-status')).toContainText('已原子导入1项')
    await browseLineStyles(target, 'mine')
    await library.getByLabel('搜索组件素材').fill(version2.name)
    await library.locator(`article[data-definition-id="${version2.id}"]`).getByRole('checkbox').check()
    await manageLineStyles(library)
    await library.getByRole('button', { name: '预览采用到本工程', exact: true }).click()
    await adoptCatalogChange(target)
    const secondProject = await openOutdoorTask(target, '实体围栏')
    await secondProject.getByLabel('重复源节').selectOption({ label: '深青合金灯带 · v2' })
    await expect(secondProject.getByLabel('外观横向宽度')).toHaveValue('0.6')
    await expect(secondProject.getByLabel('实际占地宽度')).toHaveValue('0.32')
    await openDetailsBySummary(secondProject, /^精确坐标 · 围栏路线$/)
    await secondProject.getByLabel('沿线构件坐标').fill('1600,1600\n8000,1600\n8000,6100')
    await secondProject.getByRole('button', { name: '预览实体围栏', exact: true }).click()
    await applied(target)
    const reused = await keyboardProjectBackup(target, info.outputPath('reused-line-style.sceneweave'))
    const [newFence] = Object.values(reused.document.visual.base.base.boundaries)
    expect(newFence.fence!.recipe.section).toMatchObject({ ref: { id: version2.id, version: 2 } })
    expect(newFence.fence!.recipe.dimensions).toMatchObject({ visualWidthMm: 600, footprintWidthMm: 320 })
    expect(Object.values(reused.document.props).some(prop => prop.appearance.kind === 'symbol' && prop.appearance.bridgeArt === 'neonAlloy')).toBe(true)
  } finally { await cold.close() }
  expect(errors).toEqual([])
})


test('reroutes a woodland palisade with a usable opening and preserves hand placement through undo, redo, and clean import', async ({ page, browser }, info) => {
  test.setTimeout(180000)
  page.setDefaultTimeout(15000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await createKeyboardProject(page, '林地围场 · 木栅栏与入口', { widthMeters: 18, heightMeters: 14 })

  const terrain = await openOutdoorTask(page, '地形与高程')
  await openDetailsBySummary(terrain, /^精确坐标 · 区域轮廓$/)
  await terrain.getByLabel('室外坐标', { exact: true }).fill('0,0\n18000,0\n18000,14000\n0,14000')
  await terrain.getByLabel('地形材质', { exact: true }).selectOption({ label: '簇生草地' })
  await terrain.getByRole('button', { name: '创建地面', exact: true }).click()
  await applied(page)

  await openWorkspaceModule(page, '素材')
  const library = page.getByRole('region', { name: '组件素材库', exact: true })
  await library.getByLabel('素材来源', { exact: true }).selectOption('starter')
  await library.getByLabel('搜索组件素材', { exact: true }).fill('阔叶树冠')
  for (const [x, y] of [['2.5', '2.6'], ['15.5', '2.9'], ['2.5', '11.4']]) {
    await library.getByRole('button', { name: '放置组件 阔叶树冠', exact: true }).click()
    const placement = page.getByTestId('workspace-inspector')
    await size(placement, '放置 X', x)
    await size(placement, '放置 Y', y)
    const support = placement.getByLabel('放置表面', { exact: true })
    const meadow = await support.locator('option[value^="terrainArea:"]:not([value^="terrainArea:canvas-ground-"])').getAttribute('value')
    await support.selectOption(meadow!)
    const place = placement.getByRole('button', { name: '在此放置', exact: true })
    await place.click()
    await expect(place).toHaveCount(0)
    await page.getByRole('button', { name: '选择地图对象', exact: true }).click()
    await keyboardWorkspaceSaved(page)
  }

  const fence = await openOutdoorTask(page, '实体围栏')
  await fence.getByLabel('闭合围栏', { exact: true }).check()
  await fence.getByLabel('重复源节', { exact: true }).selectOption('profile:woodPalisade')
  await openDetailsBySummary(fence, /^精确坐标 · 围栏路线$/)
  await fence.getByLabel('沿线构件坐标', { exact: true }).fill('3800,4700\n14000,4700\n14000,10700\n3800,10700')
  await openDetailsBySummary(fence, /^入口与端部留空$/)
  await fence.getByRole('button', { name: '添加沿线开口', exact: true }).click()
  await size(fence, '开口开始里程 1', '2.8')
  await size(fence, '开口结束里程 1', '4.6')
  await fence.getByRole('button', { name: '预览实体围栏', exact: true }).click()
  await applied(page)

  const original = await keyboardProjectBackup(page, info.outputPath('woodland-first-fence.sceneweave'))
  const trees = Object.values(original.document.props).filter(prop => prop.definitionRef
    && original.document.propDefinitions[prop.definitionRef.id].name === '阔叶树冠')
  expect(trees).toHaveLength(3)
  expect(trees.every(tree => tree.visibility === 'public' && tree.supportRef.kind === 'terrainArea')).toBe(true)
  const boundary = Object.values(original.document.visual.base.base.boundaries).find(row => row.fence)!
  const [manual, automatic] = ['right:2:1:', 'right:1:1:'].map(prefix => {
    const row = Object.entries(boundary.fence!.members).find(([key]) => key.startsWith(prefix))?.[1]
    if (row?.state !== 'placed') throw new Error(`Missing fence member ${prefix}`)
    return original.document.props[row.propId]
  })
  await moveMemberX(page, manual, 360)
  const beforeReroute = await keyboardProjectBackup(page, info.outputPath('woodland-before-reroute.sceneweave'))
  const moved = beforeReroute.document.props[manual.id]
  expect(moved.positionMm).toEqual({ x: manual.positionMm.x + 360, y: manual.positionMm.y })

  const editFence = async () => {
    const form = await openOutdoorTask(page, '实体围栏')
    await form.getByLabel('实体围栏', { exact: true }).selectOption(boundary.id)
    return form
  }
  const edit = await editFence()
  await openDetailsBySummary(edit, /^精确坐标 · 围栏路线$/)
  await edit.getByLabel('沿线构件坐标', { exact: true }).fill('3800,4700\n13500,4700\n14800,10700\n3800,10700')
  await edit.getByRole('button', { name: '预览更新实体围栏', exact: true }).click()
  await applied(page)
  const updated = await keyboardProjectBackup(page, info.outputPath('woodland-rerouted.sceneweave'))
  const updatedBoundary = updated.document.visual.base.base.boundaries[boundary.id]
  expect(updatedBoundary.fence!.recipe.section).toMatchObject({ kind: 'profile', profile: 'woodPalisade' })
  expect(updatedBoundary.fence!.recipe.gaps).toEqual([{ side: 'both', fromMm: 2800, toMm: 4600 }])
  expect(updated.document.props[manual.id]).toEqual(moved)
  expect(updated.document.props[automatic.id]?.positionMm).toBeDefined()
  expect(updated.document.props[automatic.id].positionMm).not.toEqual(automatic.positionMm)
  const cross = (x: number) => checkTerrainRoute(updated.document, { floorId: boundary.floorId, widthMm: 700, pointsMm: [{ x, y: 3500 }, { x, y: 6400 }] })
  expect(cross(7500)).toMatchObject({ ok: true })
  const fenceMembers = Object.values(updatedBoundary.fence!.members).flatMap(member => member.state === 'placed' ? [member.propId] : [])
  expect(cross(9800).issues.some(issue => issue.code === 'TERRAIN_TRAVEL_OBSTACLE' && fenceMembers.includes(issue.entityId ?? ''))).toBe(true)

  await replayEdit(page, '撤销编辑')
  const undone = await keyboardProjectBackup(page, info.outputPath('woodland-undone.sceneweave'))
  expect(undone.document.visual).toEqual(beforeReroute.document.visual)
  expect(undone.document.props).toEqual(beforeReroute.document.props)
  await replayEdit(page, '重做编辑')
  const redone = await keyboardProjectBackup(page, info.outputPath('woodland-redone.sceneweave'))
  expect(redone.document.visual).toEqual(updated.document.visual)
  expect(redone.document.props).toEqual(updated.document.props)

  const playerPng = await assertRenderedOpening(page, info, 'woodland', updated.document.exportBoundsMm, { x: 7500, y: 4700 }, async () => {
    const form = await editFence()
    await openDetailsBySummary(form, /^入口与端部留空$/)
    await form.getByRole('button', { name: '移除开口', exact: true }).click()
    await form.getByRole('button', { name: '预览更新实体围栏', exact: true }).click()
    await applied(page)
  })
  const file = info.outputPath('woodland-fence.sceneweave')
  const delivered = await keyboardProjectBackup(page, file)
  expect(delivered.document.visual).toEqual(updated.document.visual)
  expect(delivered.document.props).toEqual(updated.document.props)
  const cold = await browser.newContext()
  try {
    const fresh = await cold.newPage()
    fresh.on('pageerror', error => errors.push(error.message))
    await fresh.goto(new URL('./#home', page.url()).href)
    const chooser = fresh.waitForEvent('filechooser')
    await fresh.getByTestId('workspace-home').getByRole('button', { name: '打开工程文件', exact: true }).click()
    await (await chooser).setFiles(file)
    await keyboardWorkspaceSaved(fresh)
    const reopened = await keyboardProjectBackup(fresh, info.outputPath('woodland-cold.sceneweave'))
    expect(reopened.document.visual).toEqual(delivered.document.visual)
    expect(reopened.document.props).toEqual(delivered.document.props)
    expect(reopened.document.terrainAreas).toEqual(delivered.document.terrainAreas)
    expect(keyboardResourceHashes(reopened.hashes)).toEqual(keyboardResourceHashes(delivered.hashes))
    expect(await png(fresh, info, 'player', 'woodland-cold')).toEqual(playerPng)
  } finally { await cold.close() }
  expect(errors).toEqual([])
})
