import { expect, test, type Page } from '@playwright/test'
import { addRoomWithSharedWalls, createBlankWorld, type WorldDocumentV2 } from '../src/v2/core/index.js'
import { sampleHeightfieldMm } from '../src/v2/terrain/index.js'
import { chooseMapTool, openBlueprint, useSidebarLayout } from './home-actions'

useSidebarLayout()

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const lakes = (doc: WorldDocumentV2) => doc.terrainAreas.filter(a => a.kind === 'water')
const height = (doc: WorldDocumentV2, x: number, y: number) =>
  sampleHeightfieldMm(doc.floors[0].heightfield!, x * 1000, y * 1000)

async function blueprint(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const doc = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  return doc
}

async function metres(page: Page, label: string, value: number) {
  const input = page.getByRole('spinbutton', { name: label + '（米）', exact: true })
  await input.fill(String(value))
  await input.press('Enter')
  await expect(input).toHaveValue(String(value))
}

const emptyFloor = () => createBlankWorld({ theme: 'outdoor', widthMm: 12000, heightMm: 8000 })

async function legacyMap(page: Page, doc = emptyFloor()) {
  await page.goto('./')
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, '导入地图 / 工程').click()])
  await picker.setFiles({ name: '旧地图.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)) })
  const canvas = page.getByLabel('编辑战术地图')
  // A cold project import can outlast a UI assertion, especially in parallel WebKit contexts.
  // Wait only while Studio is importing. Keep the usual visibility check for the editor itself.
  const importing = page.getByRole('status').filter({ hasText: '正在导入工程' })
  await importing.or(canvas).or(page.getByRole('alert')).first().waitFor()
  await importing.waitFor({ state: 'hidden' })
  await expect(canvas).toBeVisible()
  await canvas.press('t')
  await expect(canvas).toHaveAttribute('data-tool', 'terrain-sculpt')
  await button(page, '适应画布').click()
  const box = (await canvas.boundingBox())!
  const scale = Math.min((box.width - 56) / 12, (box.height - 56) / 8, 260)
  const move = (x: number, y: number, steps = 1) => page.mouse.move(
    box.x + box.width / 2 + (x - 6) * scale, box.y + box.height / 2 + (y - 4) * scale, { steps })
  const stroke = async (x: number, y: number, endX?: number) => {
    await move(x, y)
    await page.mouse.down()
    if (endX !== undefined) await move(endX, y, 8)
    await page.mouse.up()
  }
  return { canvas, stroke }
}

test('sculpts beyond the last surviving ground patch on an auto-sized legacy heightfield', async ({ page }) => {
  const doc = emptyFloor()
  const floor = doc.floors[0]
  floor.boundsMm = { x: 0, y: 0, width: 0, height: 0 }
  floor.heightfield = { originMm: { x: 0, y: 0 }, cellSizeMm: 1000, cols: 13, rows: 9, rleMm: [117, 250] }
  doc.terrainAreas[0].polygonMm = [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 3000 }, { x: 0, y: 3000 }]
  const { stroke } = await legacyMap(page, doc)
  await button(page, '台地').click()
  await metres(page, '高差', 1.5)
  await stroke(10, 6)
  const graded = await blueprint(page)
  expect(height(graded, 10, 6)).toBe(1750)
  expect(height(graded, 1, 1)).toBe(250)
  expect(graded.floors[0].boundsMm).toEqual(floor.boundsMm)
  await button(page, '撤销').click()
  expect((await blueprint(page)).floors[0].heightfield).toEqual(floor.heightfield)
})

test('fills separate basins on a legacy floor, edits one water bed and undoes the entire fill', async ({ page }) => {
  const { canvas, stroke } = await legacyMap(page)
  const before = await blueprint(page)
  expect(before.floors[0].heightfield).toBeUndefined()
  expect(before.floors[0].nature).toBeUndefined()
  await button(page, '盆地').click()
  await stroke(3, 4)
  await stroke(9, 4)
  const dug = await blueprint(page)
  expect(height(dug, 3, 4)).toBeLessThan(-100)
  expect(height(dug, 6, 4)).toBe(0)
  expect(height(dug, 9, 4)).toBeLessThan(-100)
  await chooseMapTool(page, '水域')
  await page.getByText('海平面与低地注水', { exact: true }).click()
  await metres(page, '海平面', -0.1)
  await metres(page, '水深', 0.8)
  await metres(page, '岸坡宽', 0.6)
  await button(page, '按海平面注水').click()
  const report = page.getByText('已生成 2 片可编辑水域。')
  await expect(report).toBeVisible()
  await button(page, '撤销').click()
  await expect(report).toHaveCount(0)
  await button(page, '重做').click()
  await expect(report).toBeVisible()
  const filled = await blueprint(page)
  expect(lakes(filled)).toHaveLength(2)
  for (const lake of lakes(filled)) {
    expect(lake).toMatchObject({ visibility: 'public', elevationMm: -900, fluid: {
      liquid: 'water', mode: 'still', surfaceElevationMm: -100, depthMm: 800, bankWidthMm: 600,
    } })
  }
  expect(filled.floors).toEqual(dug.floors)
  await chooseMapTool(page, '选择')
  await stroke(3, 4)
  await metres(page, '视觉深度', 1.2)
  const edited = await blueprint(page)
  const changed = lakes(edited).filter(a => a.fluid?.depthMm === 1200)
  expect(changed).toHaveLength(1)
  expect(changed[0].elevationMm).toBe(-900)
  await canvas.press('t')
  await page.getByText('工程整地', { exact: true }).click()
  await expect(page.getByRole('combobox', { name: '整地对象' })).toHaveValue(changed[0].id)
  await button(page, '开挖所选河床').click()
  const excavated = await blueprint(page)
  expect(height(excavated, 3, 4)).toBe(-1300)
  expect(height(excavated, 9, 4)).toBe(height(dug, 9, 4))
  expect(lakes(excavated).find(a => a.id === changed[0].id)?.elevationMm).toBe(-1300)
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(edited)
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(filled)
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(dug)
  await button(page, '重做').click()
  expect(await blueprint(page)).toEqual(filled)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('grades only the chosen public pad and room, leaving private and locked targets unavailable', async ({ page }) => {
  const rectangle = (left: number, right: number) => [
    { x: left, y: 2000 }, { x: right, y: 2000 }, { x: right, y: 6000 }, { x: left, y: 6000 },
  ]
  const { doc, roomId } = addRoomWithSharedWalls(emptyFloor(), {
    floorId: 'ground', name: '驿站', elevationMm: 900, polygonMm: rectangle(1000, 4000),
  })
  doc.layers = [{ id: 'protected', name: '锁定层', order: 0, visible: true, locked: true }]
  const ground = doc.terrainAreas[0]
  doc.terrainAreas.push(
    { ...ground, id: 'block', priority: 1, polygonMm: rectangle(5000, 8000) },
    { ...ground, id: 'private', priority: 2, polygonMm: rectangle(9000, 11000), visibility: 'gm' },
    { ...ground, id: 'locked', priority: 3, polygonMm: rectangle(4000, 5000), layerId: 'protected' },
  )
  const { canvas, stroke } = await legacyMap(page, doc)
  await chooseMapTool(page, '选择')
  await stroke(10, 4)
  await canvas.press('t')
  await page.getByText('工程整地', { exact: true }).click()
  const target = page.getByRole('combobox', { name: '整地对象' })
  await expect(target).toHaveValue('')
  await expect(target.locator('option[value="private"], option[value="locked"]')).toHaveCount(0)
  await expect(button(page, '整平街区地块')).toHaveCount(0)
  await target.selectOption('block')
  await page.getByLabel('指定整地标高').check()
  await metres(page, '地块标高', 1.2)
  await metres(page, '边坡过渡', 0)
  await button(page, '整平街区地块').click()
  const graded = await blueprint(page)
  expect([2, 7, 10].map(x => height(graded, x, 4))).toEqual([0, 1200, 0])
  await target.selectOption(roomId)
  await expect(page.getByLabel('指定整地标高')).toHaveCount(0)
  await button(page, '整平建筑地基').click()
  const foundation = await blueprint(page)
  expect([2, 7, 10].map(x => height(foundation, x, 4))).toEqual([900, 1200, 0])
  expect(foundation.terrainAreas).toEqual(graded.terrainAreas)
  expect(foundation.rooms).toEqual(graded.rooms)
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(graded)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('grades a new road in one undo step and regrades the same route between explicit heights', async ({ page }) => {
  const { canvas, stroke } = await legacyMap(page)
  await button(page, '台地').click()
  await stroke(6, 4)
  const hill = await blueprint(page)
  expect(height(hill, 6, 4)).toBeGreaterThan(0)
  await canvas.press('p')
  const auto = page.getByRole('checkbox', { name: '新建道路时自动挖填' })
  await expect(auto).not.toBeChecked()
  await auto.check()
  await metres(page, '路肩过渡', 1)
  await stroke(2, 4, 10)
  const road = await blueprint(page)
  expect(road.paths).toHaveLength(1)
  expect(road.paths[0]).toMatchObject({ kind: 'road', centerlineMm: [{ x: 2000, y: 4000 }, { x: 10000, y: 4000 }] })
  expect(height(road, 6, 4)).toBe(0)
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(hill)
  await button(page, '重做').click()
  expect(await blueprint(page)).toEqual(road)
  await canvas.press('t')
  await page.getByText('工程整地', { exact: true }).click()
  await expect(page.getByRole('combobox', { name: '整地对象' })).toHaveValue(road.paths[0].id)
  await page.getByRole('checkbox', { name: '指定整地标高' }).check()
  await metres(page, '起点标高', -1)
  await metres(page, '终点标高', 2)
  await metres(page, '边坡过渡', 1)
  await button(page, '道路挖填').click()
  await expect(page.getByText(/估算挖方.*填方/)).toBeVisible()
  const graded = await blueprint(page)
  expect(graded.paths).toEqual(road.paths)
  expect([2, 6, 10].map(x => height(graded, x, 4))).toEqual([-1000, 500, 2000])
  expect(height(graded, 6, 0)).toBe(height(road, 6, 0))
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(road)
  await expect(page.getByRole('alert')).toHaveCount(0)
})
