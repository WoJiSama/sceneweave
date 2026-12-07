import { openBuildingTask, openSceneObjects } from './workspace-navigation-helpers'
import { visualBase } from '../src/shared/visual/base.js'
import { expect, test, type Page } from '@playwright/test'
import type { Workspace } from '../src/application/workspace/workspace'
import { createKeyboardProject, keyboardWorkspaceSaved } from './keyboard-ux-helpers'
import { expectDirectEdit, openDetailsBySummary } from './workspace-ux-helpers'

const errors = new WeakMap<Page, string[]>()
test.beforeEach(({ page }) => { const values: string[] = []; errors.set(page, values); page.on('pageerror', error => values.push(error.message)) })
test.afterEach(({ page }) => { expect(errors.get(page)).toEqual([]) })

async function current(page: Page) {
  return page.evaluate(async () => {
    const { workspace } = Reflect.get(window, '__sceneweaveOutdoorDev') as { workspace: Workspace }
    const value = workspace.getState().project
    if (!value) throw new Error('Expected an active project.')
    return structuredClone(value.document)
  })
}
async function number(page: Page, name: string, value: number) {
  if (name.startsWith('房间起点')) await openDetailsBySummary(page, /^精确位置$/)
  const field = page.getByLabel(name, { exact: true }); await field.fill(String(value)); await field.press('Tab')
}
async function createBlank(page: Page) {
  await createKeyboardProject(page, '建筑编辑自检', { widthMeters: 18, heightMeters: 12 })
  await openBuildingTask(page)
}
async function applied(page: Page) {
  await expectDirectEdit(page)
  await keyboardWorkspaceSaved(page)
}
async function undo(page: Page) {
  await page.getByRole('button', { name: '撤销编辑', exact: true }).click(); await keyboardWorkspaceSaved(page)
}
async function rectangle(page: Page, name: string, x: number, y: number, width: number, height: number) {
  await openBuildingTask(page)
  await page.getByLabel('房间形状', { exact: true }).selectOption('rectangle')
  await page.getByLabel('房间名称', { exact: true }).fill(name)
  for (const [label, value] of [['房间起点 X', x], ['房间起点 Y', y], ['房间宽度', width], ['房间高度', height]] as const) await number(page, label, value / 1000)
  const revision = (await current(page)).revision
  await page.getByRole('button', { name: '创建房间', exact: true }).click(); await applied(page)
  expect((await current(page)).revision).toBe(revision + 1)
  return Object.values((await current(page)).rooms).find(room => room.purpose === name)!.id
}
async function selectStructure(page: Page, id: string) {
  const objects = await openSceneObjects(page, '结构')
  await objects.locator(`[data-entity-id="${id}"]`).click()
}
async function selectRoom(page: Page, roomId: string) {
  await selectStructure(page, roomId)
  await expect(page.getByLabel('建筑属性', { exact: true })).toBeVisible()
}
async function openDetail(page: Page, name: string) {
  const detail = page.getByLabel('建筑属性', { exact: true }).locator('details').filter({ has: page.getByText(name, { exact: true }) })
  if (!await detail.evaluate(element => (element as HTMLDetailsElement).open)) await detail.locator('summary').click()
}
async function worldPoint(page: Page, point: { x: number; y: number }) {
  const box = await page.getByLabel('材质场景主持人预览', { exact: true }).boundingBox()
  if (!box) throw new Error('Expected a real native canvas.')
  return { x: box.x + box.width * point.x / 18000, y: box.y + box.height * point.y / 12000 }
}
async function dragWall(page: Page, dx: number, dy: number) {
  const handle = await page.getByTestId('wall-drag-handle').boundingBox()
  const box = await page.getByLabel('材质场景主持人预览', { exact: true }).boundingBox()
  if (!handle || !box) throw new Error('Expected the wall handle on the real canvas.')
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
  await page.mouse.down()
  await page.mouse.move(handle.x + handle.width / 2 + box.width * dx / 18000, handle.y + handle.height / 2 + box.height * dy / 12000, { steps: 6 })
}
function contents(document: Awaited<ReturnType<typeof current>>) {
  const { revision: _revision, updatedAt: _time, ...value } = document
  return value
}

test('orthogonal drawing and shared-wall dragging preserve dependencies in one undoable edit', async ({ page }, info) => {
  test.setTimeout(120_000)
  await createBlank(page)
  await page.getByLabel('房间形状', { exact: true }).selectOption('orthogonal')
  await page.getByLabel('房间名称', { exact: true }).fill('正交房间')
  await page.getByRole('button', { name: '在图上画房间', exact: true }).click()
  for (const point of [{ x: 1000, y: 1000 }, { x: 5000, y: 1100 }, { x: 4900, y: 4000 }]) {
    const at = await worldPoint(page, point); await page.mouse.click(at.x, at.y)
  }
  await openDetailsBySummary(page, /^精确输入顶点坐标$/)
  await expect(page.getByLabel('房间多边形顶点', { exact: true })).toHaveValue('1000,1000\n5000,1000\n5000,4000')
  expect(Object.keys((await current(page)).rooms)).toHaveLength(0)
  await page.getByRole('button', { name: '创建房间', exact: true }).click(); await applied(page)
  const leftId = Object.keys((await current(page)).rooms)[0]
  const rightId = await rectangle(page, '相邻房间', 5000, 1000, 4000, 3000)
  const document = await current(page)
  const wall = Object.values(document.walls).find(wall => document.vertices[wall.startVertexId].xMm === 5000 && document.vertices[wall.endVertexId].xMm === 5000)!
  expect(Object.keys(document.walls)).toHaveLength(7)
  await selectStructure(page, wall.id)
  const secret = page.getByLabel('秘密开口', { exact: true })
  const addOpening = page.getByRole('button', { name: '预览新增门窗', exact: true })
  const review = page.getByRole('region', { name: '候选审阅', exact: true })
  await secret.check(); await addOpening.click()
  await expect(review.getByRole('button', { name: '应用修改', exact: true })).toBeEnabled()
  expect(await current(page)).toEqual(document)
  await review.getByRole('button', { name: '取消结构预览', exact: true }).click()
  await expect(review).toHaveCount(0)
  expect(await current(page)).toEqual(document)
  await secret.uncheck(); await addOpening.click(); await applied(page)
  expect((await current(page)).revision).toBe(document.revision + 1)
  await selectStructure(page, wall.id)
  await openDetail(page, '附着线索 / 文字')
  await page.getByLabel('附着线索内容', { exact: true }).fill('墙体附属线索')
  await page.getByRole('button', { name: '预览附着线索', exact: true }).click(); await applied(page)
  await selectStructure(page, wall.id)
  const before = await current(page)
  const opening = Object.values(before.openings)[0], note = Object.values(before.notes)[0]
  await dragWall(page, 500, 0)
  expect(await current(page)).toEqual(before)
  await page.keyboard.press('Escape'); await page.mouse.up()
  await expect(review).toHaveCount(0)
  await keyboardWorkspaceSaved(page)
  expect(await current(page)).toEqual(before)
  await dragWall(page, 500, 0)
  await page.screenshot({ path: info.outputPath('shared-wall-drag.png') })
  await page.mouse.up(); await applied(page)
  const after = await current(page)
  expect(after.revision).toBe(before.revision + 1)
  expect(after.rooms).toEqual(before.rooms)
  expect(after.walls).toEqual(before.walls)
  for (const id of [leftId, rightId]) expect(after.rooms[id].boundaryVertexIds).toEqual(expect.arrayContaining([wall.startVertexId, wall.endVertexId]))
  expect(after.vertices[wall.startVertexId].xMm).toBe(5500)
  expect(after.vertices[wall.endVertexId].xMm).toBe(5500)
  expect(after.openings[opening.id]).toEqual(opening)
  expect(after.notes[note.id]).toEqual(note)
  await undo(page)
  const undone = await current(page)
  expect(contents(undone)).toEqual(contents(before)); expect(undone.revision).toBe(before.revision + 2)
})

test('whole-building transform preserves shared structure and legal deletion retains a neighbour', async ({ page }, info) => {
  test.setTimeout(120_000)
  await createBlank(page)
  const leftId = await rectangle(page, '左室', 2000, 2000, 3000, 3000)
  const rightId = await rectangle(page, '右室', 5000, 2000, 3000, 3000)
  await selectRoom(page, leftId); await openDetail(page, '整栋建筑变换')
  await number(page, '建筑平移 X', 4000); await number(page, '建筑平移 Y', 1000)
  await number(page, '建筑旋转中心 X', 5000); await number(page, '建筑旋转中心 Y', 3500)
  await page.getByLabel('建筑旋转', { exact: true }).selectOption('1')
  const before = await current(page)
  await page.getByRole('button', { name: '预览整栋变换', exact: true }).click()
  await applied(page)
  await page.screenshot({ path: info.outputPath('building-transformed.png') })
  const after = await current(page)
  expect(after.revision).toBe(before.revision + 1)
  for (const vertex of Object.values(before.vertices)) expect(after.vertices[vertex.id]).toEqual({ ...vertex, xMm: 9000 - (vertex.yMm - 3500), yMm: 4500 + (vertex.xMm - 5000) })
  expect(after.rooms).toEqual(before.rooms)
  await undo(page)
  expect(contents(await current(page))).toEqual(contents(before))
  await selectRoom(page, leftId); await openDetail(page, '删除房间')
  await page.getByLabel('同时删除无邻室外墙', { exact: true }).check()
  const deletionBaseline = await current(page)
  await page.getByRole('button', { name: '预览删除房间', exact: true }).click()
  await applied(page)
  const deleted = await current(page)
  expect(deleted.revision).toBe(deletionBaseline.revision + 1)
  expect(Object.keys(deleted.rooms)).toEqual([rightId]); expect(Object.keys(deleted.walls)).toHaveLength(4)
  expect(deleted.rooms[rightId]).toEqual(before.rooms[rightId])
  await undo(page); expect(contents(await current(page))).toEqual(contents(before))
  await selectRoom(page, leftId); await openDetail(page, '删除房间')
  await page.getByRole('button', { name: '预览删除房间', exact: true }).click(); await applied(page)
  const roomOnlyDeleted = await current(page)
  expect(Object.keys(roomOnlyDeleted.walls)).toHaveLength(7)
  const orphan = Object.values(roomOnlyDeleted.walls).find(wall => !roomOnlyDeleted.rooms[rightId].boundaryVertexIds.includes(wall.startVertexId))!
  await selectStructure(page, orphan.id); await openDetail(page, '删除墙体')
  await page.getByRole('button', { name: '预览删除墙体', exact: true }).click(); await applied(page)
  expect(Object.keys((await current(page)).walls)).toHaveLength(6)
})

test('building transform moves a room-supported path and curve while preserving its edge look on another layer', async ({ page }) => {
  test.setTimeout(120_000)
  await createBlank(page)
  const roomId = await rectangle(page, '带路径房间', 2000, 2000, 6000, 5000)
  // The fixture uses the DEV workspace. The transform uses the real UI.
  await page.evaluate(async roomId => {
    const { workspace } = Reflect.get(window, '__sceneweaveOutdoorDev') as { workspace: Workspace }
    const scene = workspace.getDocument()!, floorId = scene.rooms[roomId].floorId
    const start = { x: 3000, y: 4000 }, end = { x: 6000, y: 4000 }
    await workspace.execute([{ type: 'createLayer', id: 'review-effects', floorId, name: '曲线与边带' }])
    await workspace.execute([
      { type: 'createPath', id: 'review-road', floorId, centerlineMm: [start, end], widthMm: 200, supportRefs: [{ kind: 'room', id: roomId }] },
      { type: 'upsertVisualBoundary', boundary: { id: 'review-curve', floorId, layerId: 'review-effects', visibility: 'public', editLocked: false,
        closed: false, sampleSpacingMm: 20000, toleranceMm: 100, binding: { kind: 'path', pathId: 'review-road' },
        segments: [{ id: 'review-segment', start, control1: start, control2: end, end }] } },
      { type: 'upsertVisualEdgeLook', edgeLook: { id: 'review-look', floorId, layerId: 'review-effects', visibility: 'public', editLocked: false,
        boundaryId: 'review-curve', kind: 'path', side: 'both', widthMm: 100, color: '#112233', accentColor: '#445566', opacity: 1, intensity: 1, seed: 'fixed', repeatMm: 500, enabled: true } },
    ])
    await workspace.flush()
  }, roomId)
  await keyboardWorkspaceSaved(page)
  await selectRoom(page, roomId); await openDetail(page, '整栋建筑变换')
  await number(page, '建筑平移 X', 1000)
  const before = await current(page)
  await page.getByRole('button', { name: '预览整栋变换', exact: true }).click()
  await applied(page)
  const after = await current(page)
  expect(after.revision).toBe(before.revision + 1)
  expect(after.paths['review-road']).toEqual({ ...before.paths['review-road'], centerlineMm: [{ x: 4000, y: 4000 }, { x: 7000, y: 4000 }] })
  expect(visualBase(after)!.boundaries['review-curve'].layerId).toBe('review-effects')
  expect(after.userLayers['review-effects'].name).toBe('曲线与边带')
  expect(visualBase(after)!.boundaries['review-curve'].segments[0].start).toEqual({ x: 4000, y: 4000 })
  expect(visualBase(after)!.edgeLooks['review-look']).toEqual(visualBase(before)!.edgeLooks['review-look'])
  await undo(page); expect(contents(await current(page))).toEqual(contents(before))
})

test('removing a room with eight orphan walls requires review and can be cancelled', async ({ page }) => {
  test.setTimeout(120_000)
  await createBlank(page)
  await page.getByLabel('房间形状', { exact: true }).selectOption('polygon')
  await openDetailsBySummary(page, /^精确输入顶点坐标$/)
  await page.getByLabel('房间多边形顶点', { exact: true }).fill('6000,3000\n8000,3000\n9000,4000\n9000,6000\n8000,7000\n6000,7000\n5000,6000\n5000,4000')
  await page.getByRole('button', { name: '创建房间', exact: true }).click(); await applied(page)
  const before = await current(page)
  const roomId = Object.keys(before.rooms)[0]
  expect(Object.keys(before.walls)).toHaveLength(8)
  const review = page.getByRole('region', { name: '候选审阅', exact: true })
  const proposeDeletion = async () => {
    await selectRoom(page, roomId)
    await openDetail(page, '删除房间')
    await page.getByLabel('同时删除无邻室外墙', { exact: true }).check()
    await page.getByRole('button', { name: '预览删除房间', exact: true }).click()
    await expect(review).toBeVisible()
    expect(await current(page)).toEqual(before)
  }
  await proposeDeletion()
  await review.getByRole('button', { name: '取消结构预览', exact: true }).click()
  await expect(review).toHaveCount(0)
  expect(await current(page)).toEqual(before)
  await proposeDeletion()
  await review.getByRole('button', { name: '应用修改', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  const deleted = await current(page)
  expect(deleted.revision).toBe(before.revision + 1)
  expect(deleted.rooms).toEqual({})
  expect(deleted.walls).toEqual({})
  await undo(page)
  const undone = await current(page)
  expect(contents(undone)).toEqual(contents(before))
  expect(undone.revision).toBe(before.revision + 2)
})

test('topology repair merges a redundant wall joint and rejects deleting a referenced wall', async ({ page }) => {
  test.setTimeout(120_000)
  await createBlank(page)
  await page.getByLabel('房间形状', { exact: true }).selectOption('polygon')
  await page.getByLabel('房间名称', { exact: true }).fill('冗余接点房间')
  await openDetailsBySummary(page, /^精确输入顶点坐标$/)
  await page.getByLabel('房间多边形顶点', { exact: true }).fill('2000,2000\n5000,2000\n8000,2000\n8000,6000\n2000,6000')
  await page.getByRole('button', { name: '创建房间', exact: true }).click(); await applied(page)
  const baseline = await current(page), roomId = Object.keys(baseline.rooms)[0]
  await selectRoom(page, roomId); await openDetail(page, '拓扑修复')
  await page.getByRole('button', { name: '预览合并共线墙', exact: true }).click()
  await applied(page)
  const repaired = await current(page)
  expect(repaired.revision).toBe(baseline.revision + 1)
  expect(repaired.rooms[roomId].boundaryVertexIds).toHaveLength(4)
  expect(Object.keys(repaired.walls)).toHaveLength(4); expect(Object.keys(repaired.vertices)).toHaveLength(4)
  await undo(page); expect(contents(await current(page))).toEqual(contents(baseline))
  const wallId = Object.keys(baseline.walls)[0]
  await selectStructure(page, wallId); await openDetail(page, '删除墙体')
  const before = await current(page)
  await page.getByRole('button', { name: '预览删除墙体', exact: true }).click()
  await expect(page.locator('.asset-notice')).toContainText('房间边界')
  await expect(page.getByRole('region', { name: '候选审阅', exact: true })).toHaveCount(0)
  expect(await current(page)).toEqual(before)
})

test('junction repair splits a contacted room wall and preserves an opening in the same transaction', async ({ page }) => {
  test.setTimeout(120_000)
  await createBlank(page)
  const targetId = await rectangle(page, '接入目标', 2000, 2000, 6000, 4000)
  const sourceId = await rectangle(page, '待拆独立墙', 10000, 4000, 3000, 3000)
  let document = await current(page)
  const targetWall = Object.values(document.walls).find(wall => document.vertices[wall.startVertexId].xMm === 8000 && document.vertices[wall.endVertexId].xMm === 8000)!
  const sourceWall = Object.values(document.walls).find(wall => document.vertices[wall.startVertexId].xMm === 10000 && document.vertices[wall.startVertexId].yMm === 4000 && document.vertices[wall.endVertexId].xMm === 13000)!
  await selectStructure(page, targetWall.id)
  await number(page, '开口近端偏移', 2.5)
  await page.getByRole('button', { name: '预览新增门窗', exact: true }).click(); await applied(page)
  await selectRoom(page, sourceId); await openDetail(page, '删除房间')
  await page.getByRole('button', { name: '预览删除房间', exact: true }).click(); await applied(page)
  await selectStructure(page, sourceWall.id); await openDetail(page, '平移整面墙')
  await number(page, '墙平移 X', -2)
  const before = await current(page), opening = Object.values(before.openings)[0]
  await page.getByRole('button', { name: '预览平移并修复接点', exact: true }).click()
  await applied(page)
  document = await current(page)
  expect(document.rooms[targetId].boundaryVertexIds).toHaveLength(5)
  const mapped = document.openings[opening.id], mappedWall = document.walls[mapped.wallId]
  expect(mapped.wallId).not.toBe(opening.wallId)
  expect(mapped.offsetReferenceVertexId).toBe(sourceWall.startVertexId)
  expect(mapped.offsetMm).toBe(500)
  expect(mappedWall.startVertexId).toBe(sourceWall.startVertexId)
  expect(mapped.widthMm).toBe(opening.widthMm)
  expect(document.revision).toBe(before.revision + 1)
  await undo(page); expect(contents(await current(page))).toEqual(contents(before))
})
