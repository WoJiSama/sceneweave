import { expect, test, type Locator, type Page } from '@playwright/test'
import { filterWorldForAudience, type WorldDocumentV2 } from '../src/v2/core/index.js'
import { chooseMapTool, openBlueprint, openStudioPanel, useSidebarLayout } from './home-actions'

useSidebarLayout()

type MetrePoint = readonly [number, number]
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const canvas = (page: Page) => page.getByLabel('编辑战术地图')
const relationToggle = (page: Page) => page.getByRole('checkbox', { name: '智能空间联动与万物融合', exact: true })
const handle = (page: Page, name: string) => page.locator(`.sw-viewport-2d [data-handle="${name}"]`)

async function blueprint(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const data = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  return data
}

async function openMap(page: Page) {
  await page.goto('./')
  await button(page, '新建地图').click()
  const dialog = page.getByRole('dialog', { name: '新建地图' })
  await dialog.getByRole('button', { name: '空白地图' }).click()
  await dialog.getByLabel('宽度（米）').fill('20')
  await dialog.getByLabel('深度（米）').fill('16')
  await dialog.getByRole('button', { name: '创建地图' }).click()
  await expect(canvas(page)).toBeVisible()
  await button(page, '适应画布').click()
}

async function position(page: Page, [x, y]: MetrePoint) {
  const box = (await canvas(page).boundingBox())!
  const scale = Math.min((box.width - 56) / 20, (box.height - 56) / 16, 260)
  return { x: Math.round(box.x + box.width / 2 + (x - 10) * scale), y: Math.round(box.y + box.height / 2 + (y - 8) * scale) }
}

async function clickAt(page: Page, point: MetrePoint) {
  const where = await position(page, point)
  await page.mouse.click(where.x, where.y)
}

async function pickAt(page: Page, point: MetrePoint, inspector: Locator) {
  await expect(async () => {
    await clickAt(page, point)
    await expect(inspector).toBeVisible({ timeout: 450 })
  }).toPass({ timeout: 4000 })
}

async function stroke(page: Page, points: readonly MetrePoint[]) {
  const start = await position(page, points[0])
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  for (const p of points.slice(1)) {
    const step = await position(page, p)
    await page.mouse.move(step.x, step.y, { steps: 5 })
  }
  await page.mouse.up()
}

async function road(page: Page, locations: readonly MetrePoint[]) {
  await chooseMapTool(page, '道路')
  for (const point of locations) await clickAt(page, point)
  await button(page, '完成绘制').click()
  await chooseMapTool(page, '选择')
}

async function setRelations(page: Page, enabled: boolean) {
  if (!(await relationToggle(page).isVisible())) await openStudioPanel(page, '场景')
  await relationToggle(page).setChecked(enabled)
  await expect(relationToggle(page)).toBeChecked({ checked: enabled })
  if (await button(page, '属性').getAttribute('aria-expanded') !== 'true') await button(page, '属性').click()
}

async function dragHandle(page: Page, target: Locator, dx: number, dy: number, cancel = false) {
  await expect(target).toBeVisible()
  const box = (await target.boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 6 })
  const readout = page.locator('.sw-handle-value')
  await expect(readout).toBeVisible()
  const label = await readout.innerText()
  if (cancel) await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(readout).toHaveCount(0)
  return label
}

function derived(doc: WorldDocumentV2, key: 'party-door' | 'road-door' | 'bridge') {
  const view = filterWorldForAudience(doc, 'gm')
  const record = view.derivedRelations?.records.find(item => key === 'party-door' ? item.key.startsWith('fusion-door:')
    : item.kind === (key === 'road-door' ? 'room-road-door' : 'path-water-bridge'))
  const wall = view.walls.find(item => item.id === record?.wallId)
  const opening = wall?.openings.find(item => item.id === record?.entityId)
  const path = view.paths.find(item => item.id === record?.entityId)
  return { record, wall, opening, path }
}

async function drawRoom(page: Page, from: MetrePoint, to: MetrePoint) {
  await chooseMapTool(page, '房间')
  await button(page, '矩形').click()
  await stroke(page, [from, to])
}

test('the room fusion toggle creates a shared door and keeps the chosen automatic door style', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await openMap(page)
  await drawRoom(page, [2, 2], [8, 7])
  await drawRoom(page, [8, 2], [14, 7])
  await chooseMapTool(page, '选择')
  const original = await blueprint(page)
  expect(original.rooms).toHaveLength(2)
  const commonWall = original.walls.find(wall => wall.roomIds.length === 2)!
  expect(commonWall).toBeDefined()
  expect(commonWall.openings).toHaveLength(0)
  expect(derived(original, 'party-door').record).toBeUndefined()

  await setRelations(page, true)
  await clickAt(page, [5, 4])
  const mode = page.getByRole('combobox', { name: '融合模式', exact: true })
  await mode.selectOption('party-door')
  const current = await blueprint(page)
  const link = derived(current, 'party-door')
  expect(link.record).toMatchObject({ wallId: commonWall.id, sourceIds: expect.arrayContaining(original.rooms.map(room => room.id)) })
  expect(link.opening).toMatchObject({ kind: 'door', style: 'archway' })
  expect(current.walls.find(wall => wall.id === commonWall.id)?.openings).toHaveLength(0)

  const style = page.getByRole('combobox', { name: '自动门样式', exact: true })
  await style.selectOption('double')
  const styled = await blueprint(page)
  expect(styled.rooms[0].autoDoorIntent?.style).toBe('double')
  expect(derived(styled, 'party-door').opening?.style).toBe('double')
  const styledLink = derived(styled, 'party-door')
  const host = styledLink.wall!
  const ratio = styledLink.opening!.centerOffsetMm / Math.hypot(host.endMm.x - host.startMm.x, host.endMm.y - host.startMm.y)
  await button(page, '适应画布').click()
  await clickAt(page, [18, 12])
  await pickAt(page, [
    (host.startMm.x + (host.endMm.x - host.startMm.x) * ratio) / 1000,
    (host.startMm.y + (host.endMm.y - host.startMm.y) * ratio) / 1000,
  ], button(page, '固定为独立门窗'))
  await button(page, '固定为独立门窗').click()
  const pinned = await blueprint(page)
  const fixed = pinned.walls.find(wall => wall.id === commonWall.id)!
  expect(fixed.pinnedRelationKeys).toEqual([styledLink.record!.key])
  expect(fixed.openings[0].pinnedSource).toEqual({ kind: 'wall', id: fixed.id, key: styledLink.record!.key })
  await button(page, '恢复自动联动').click()
  expect(await blueprint(page)).toEqual(styled)
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(pinned)
  await button(page, '重做').click()
  expect(await blueprint(page)).toEqual(styled)
  await setRelations(page, false)
  const disabled = await blueprint(page)
  expect(disabled.relations?.enabled).toBe(false)
  expect(derived(disabled, 'party-door').record).toBeUndefined()
  expect(disabled.rooms[0].autoDoorIntent?.style).toBe('double')
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(styled)
  expect(errors).toEqual([])
})

test('a road-facing door migrates to a new exterior wall with the same style', async ({ page }) => {
  await openMap(page)
  await drawRoom(page, [4, 3], [10, 7])
  await road(page, [[3, 8.5], [12, 8.5]])
  await setRelations(page, true)
  await clickAt(page, [7, 5])
  await page.getByRole('combobox', { name: '自动门样式', exact: true }).selectOption('double')
  const original = await blueprint(page)
  const old = derived(original, 'road-door')
  expect(old.opening?.style).toBe('double')
  expect(old.wall?.startMm.y).toBe(7000)

  await clickAt(page, [18, 12])
  await clickAt(page, [7, 8.5])
  await stroke(page, [[7, 8.5], [7, 1.5]])
  const moved = await blueprint(page)
  expect(moved.paths[0].centerlineMm).not.toEqual(original.paths[0].centerlineMm)
  const facing = derived(moved, 'road-door')
  expect(facing.wall?.id).not.toBe(old.wall?.id)
  expect(facing.wall?.startMm.y).toBe(3000)
  expect(facing.opening?.style).toBe('double')
  expect(moved.rooms[0].autoDoorIntent).toEqual(original.rooms[0].autoDoorIntent)
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(original)
})

test('keeps a pinned doorway while it is used as a cross-map entrance', async ({ page }) => {
  await openMap(page)
  await drawRoom(page, [4, 3], [10, 7])
  await road(page, [[3, 8.5], [12, 8.5]])
  await setRelations(page, true)
  const original = await blueprint(page)
  const link = derived(original, 'road-door')
  const wall = link.wall!
  const t = link.opening!.centerOffsetMm / Math.hypot(wall.endMm.x - wall.startMm.x, wall.endMm.y - wall.startMm.y)
  const at: MetrePoint = [(wall.startMm.x + (wall.endMm.x - wall.startMm.x) * t) / 1000,
    (wall.startMm.y + (wall.endMm.y - wall.startMm.y) * t) / 1000]
  await button(page, '适应画布').click()
  await clickAt(page, [18, 12])
  await pickAt(page, at, button(page, '固定为独立门窗'))
  await button(page, '固定为独立门窗').click()
  const pinned = await blueprint(page)
  await button(page, '关联另一张地图').click()
  const dialog = page.getByRole('dialog', { name: '地图与入口' })
  await dialog.getByRole('button', { name: '新建商店地图' }).click()
  await dialog.getByRole('button', { name: '保存入口' }).click()
  await expect(dialog.getByRole('button', { name: '移除关联' })).toBeEnabled()
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(button(page, '恢复自动联动')).toBeDisabled()
  await button(page, '撤销').click()
  await expect(page.getByText(/请先解除门的地图关联/).first()).toBeVisible()
  expect(await blueprint(page)).toEqual(pinned)
  await pickAt(page, [7, 5], button(page, '恢复自动朝路开门（保留已选门样式）'))
  await button(page, '恢复自动朝路开门（保留已选门样式）').click()
  expect(await blueprint(page)).toEqual(pinned)
  await button(page, '地图与入口').click()
  page.once('dialog', confirmation => confirmation.accept())
  await dialog.getByRole('button', { name: '移除关联' }).click()
  await expect(dialog.getByText(/尚未设置入口/)).toBeVisible()
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await button(page, '恢复自动朝路开门（保留已选门样式）').click()
  expect(await blueprint(page)).toEqual(original)
  await button(page, '地图与入口').click()
  await dialog.getByRole('button', { name: '新建跨图入口' }).click()
  await expect(dialog.getByRole('combobox', { name: '入口位置' }).locator('option')).toHaveCount(1)
})

test('a road over a river remembers the bridge material and recomputes after width and move handles', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await openMap(page)
  await chooseMapTool(page, '水域')
  await page.getByLabel('水域形态').selectOption('river')
  await page.getByLabel('河流画笔宽度').fill('1400')
  await stroke(page, [[4, 8], [10, 8], [16, 8]])
  await road(page, [[10, 3], [10, 13]])
  await setRelations(page, true)
  const original = await blueprint(page)
  const bridge = derived(original, 'bridge')
  expect(bridge.path?.kind).toBe('bridge')
  expect(original.paths).toHaveLength(1)
  expect(original.paths[0].kind).toBe('road')
  await button(page, '适应画布').click()
  const [start, end] = bridge.path!.centerlineMm
  await clickAt(page, [18, 12])
  await pickAt(page, [(start.x + end.x) / 2000, (start.y + end.y) / 2000], button(page, '固定为独立路径'))
  await page.getByLabel('所选路径材质').selectOption('stone-floor')
  const styled = await blueprint(page)
  expect(styled.paths[0].autoBridgeIntent?.material).toBe('stone-floor')
  expect(derived(styled, 'bridge').path?.material).toBe('stone-floor')
  await button(page, '固定为独立路径').click()
  const fixedBridge = await blueprint(page)
  expect(fixedBridge.paths).toHaveLength(2)
  expect(fixedBridge.paths[1].pinnedSource).toMatchObject({ kind: 'path', id: styled.paths[0].id, key: bridge.record!.key })
  await button(page, '恢复自动联动').click()
  expect(await blueprint(page)).toEqual(styled)
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(fixedBridge)
  await button(page, '重做').click()
  expect(await blueprint(page)).toEqual(styled)

  await clickAt(page, [10, 3.4])
  const width = handle(page, 'width')
  expect(await dragHandle(page, width, -24, 0, true)).toContain('宽度')
  expect(await blueprint(page)).toEqual(styled)
  await dragHandle(page, width, -24, 0)
  const widened = await blueprint(page)
  expect(widened.paths[0].widthMm).toBeGreaterThan(styled.paths[0].widthMm)
  expect(derived(widened, 'bridge').path?.material).toBe('stone-floor')
  expect(derived(widened, 'bridge').path?.widthMm).toBeGreaterThan(bridge.path!.widthMm)
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(styled)
  await button(page, '重做').click()
  expect(await blueprint(page)).toEqual(widened)

  await clickAt(page, [7, 8])
  const move = handle(page, 'line-move')
  expect(await dragHandle(page, move, 0, 24)).toContain('平移')
  const moved = await blueprint(page)
  expect(moved.terrainAreas.find(area => area.kind === 'water')?.polygonMm).not.toEqual(widened.terrainAreas.find(area => area.kind === 'water')?.polygonMm)
  expect(derived(moved, 'bridge').path?.centerlineMm).not.toEqual(derived(widened, 'bridge').path?.centerlineMm)
  expect(derived(moved, 'bridge').path?.material).toBe('stone-floor')
  await button(page, '撤销').click()
  expect(await blueprint(page)).toEqual(widened)
  expect(errors).toEqual([])
})
