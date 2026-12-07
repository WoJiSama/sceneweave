import { expect, test } from '@playwright/test'
import { clickKeyboardWorldPoint, createKeyboardProject, keyboardProjectBackup, keyboardResourceHashes, keyboardWorkspaceSaved } from './keyboard-ux-helpers'
import { openBuildingTask, openOutdoorTask } from './workspace-navigation-helpers'
import { expectDirectEdit } from './workspace-ux-helpers'

test('production rectangle Enter requires two corners, preserves guards and commits one undoable edit', async ({ page }, info) => {
  test.setTimeout(180000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await createKeyboardProject(page, 'Enter 矩形绘图自检')
  const original = await keyboardProjectBackup(page, info.outputPath('enter-before.sceneweave'))
  const bounds = original.document.exportBoundsMm
  const viewport = page.getByRole('group', { name: '地图视口', exact: true })
  const review = page.getByRole('region', { name: '候选审阅', exact: true })
  const notice = page.locator('.asset-notice[role="alert"]')
  const unchanged = async () => {
    await expect(review).toHaveCount(0)
    await expect(page.locator('.workspace-unified')).toHaveAttribute('data-revision', String(original.document.revision))
  }

  // A menu owns its keyboard focus. Returning focus to the canvas does not turn Enter into a map write.
  await viewport.focus()
  await viewport.press('Shift+F10')
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await viewport.focus()
  await viewport.press('Enter')
  await unchanged()
  await expect(menu).toBeVisible()
  await menu.locator('[role="menuitem"]:not(:disabled)').first().press('Escape')
  await expect(menu).toHaveCount(0)

  await openBuildingTask(page)
  await page.getByLabel('房间形状', { exact: true }).selectOption('rectangle')
  const start = page.getByRole('button', { name: '在图上画房间', exact: true })
  await start.click()
  await viewport.focus()
  await viewport.press('Enter')
  await unchanged()
  await expect(notice).toContainText('矩形房间需要 2 个角点，当前 0 点')
  await clickKeyboardWorldPoint(page, { x: 3000, y: 3000 }, bounds)
  await viewport.focus()
  await viewport.press('Enter')
  await unchanged()
  await expect(notice).toContainText('矩形房间需要 2 个角点，当前 1 点')
  await clickKeyboardWorldPoint(page, { x: 7000, y: 6000 }, bounds)
  await expect(page.getByRole('button', { name: '完成房间', exact: true })).toBeVisible()

  // Enter in a NumberInput confirms that field; it must not submit the room form or finish the canvas.
  const thickness = page.getByLabel('新房间墙厚', { exact: true })
  await thickness.focus()
  await thickness.press('Enter')
  await unchanged()
  await viewport.focus()
  for (const guard of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
    await viewport.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, ...guard })
    await unchanged()
  }
  for (const combination of ['Control+Enter', 'Meta+Enter', 'Alt+Enter', 'Shift+Enter']) {
    await viewport.press(combination)
    await unchanged()
  }
  await page.locator('.workspace-help > summary').click()
  await viewport.focus()
  await viewport.press('Enter')
  await unchanged()
  await page.getByRole('button', { name: '关闭操作帮助', exact: true }).click()
  // Existing tools reject opening a context menu during drawing, retaining the current points.
  await viewport.focus()
  await viewport.press('Shift+F10')
  await expect(menu).toHaveCount(0)
  await unchanged()

  await viewport.press('Escape')
  await expect(page.getByTestId('building-sketch')).toHaveCount(0)
  await page.getByRole('button', { name: '取消建筑草稿', exact: true }).click()
  await unchanged()
  expect((await keyboardProjectBackup(page, info.outputPath('enter-cancelled.sceneweave'))).hashes).toEqual(original.hashes)

  await openBuildingTask(page)
  await start.click()
  for (const point of [{ x: 3000, y: 3000 }, { x: 7000, y: 6000 }]) await clickKeyboardWorldPoint(page, point, bounds)
  await viewport.focus()
  await viewport.press('Enter')
  await expectDirectEdit(page)
  await viewport.press('Enter')
  await keyboardWorkspaceSaved(page)
  await page.screenshot({ path: info.outputPath('enter-rectangle-created.png') })
  const adopted = await keyboardProjectBackup(page, info.outputPath('enter-adopted.sceneweave'))
  expect(adopted.document.revision).toBe(original.document.revision + 1)
  expect(Object.keys(adopted.document.rooms)).toHaveLength(1)
  expect(Object.keys(adopted.document.walls)).toHaveLength(4)
  const room = Object.values(adopted.document.rooms)[0]
  expect(room.boundaryVertexIds.map(id => ({ x: adopted.document.vertices[id].xMm, y: adopted.document.vertices[id].yMm }))).toEqual([
    { x: 3000, y: 3000 }, { x: 7000, y: 3000 }, { x: 7000, y: 6000 }, { x: 3000, y: 6000 },
  ])
  expect(keyboardResourceHashes(adopted.hashes)).toEqual(keyboardResourceHashes(original.hashes))
  await page.getByRole('button', { name: '撤销编辑', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  const undone = await keyboardProjectBackup(page, info.outputPath('enter-undone.sceneweave'))
  expect(undone.document).toEqual({ ...original.document, revision: original.document.revision + 2, updatedAt: undone.document.updatedAt })
  expect(keyboardResourceHashes(undone.hashes)).toEqual(keyboardResourceHashes(original.hashes))
  expect(errors).toEqual([])
})

test('production polygon, terrain and path Enter commit once and incomplete connections retain the draft', async ({ page }, info) => {
  test.setTimeout(180000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await createKeyboardProject(page, 'Enter 多边形与室外绘图自检')
  const original = await keyboardProjectBackup(page, info.outputPath('enter-outdoor-before.sceneweave'))
  const bounds = original.document.exportBoundsMm
  const viewport = page.getByRole('group', { name: '地图视口', exact: true })
  const review = page.getByRole('region', { name: '候选审阅', exact: true })
  const notice = page.locator('.asset-notice[role="alert"]')
  const revision = page.locator('.workspace-unified')
  const undo = page.getByRole('button', { name: '撤销编辑', exact: true })
  let currentRevision = original.document.revision
  const restored = async (name: string) => {
    await undo.click()
    await keyboardWorkspaceSaved(page)
    const backup = await keyboardProjectBackup(page, info.outputPath(`${name}-undone.sceneweave`))
    expect(backup.document).toEqual({ ...original.document, revision: ++currentRevision, updatedAt: backup.document.updatedAt })
    expect(keyboardResourceHashes(backup.hashes)).toEqual(keyboardResourceHashes(original.hashes))
  }
  await openBuildingTask(page)
  await page.getByLabel('房间形状', { exact: true }).selectOption('polygon')
  await page.getByRole('button', { name: '在图上画房间', exact: true }).click()
  for (const point of [{ x: 3000, y: 3000 }, { x: 7000, y: 3000 }]) await clickKeyboardWorldPoint(page, point, bounds)
  await viewport.focus()
  await viewport.press('Enter')
  await expect(review).toHaveCount(0)
  await expect(notice).toContainText('多边形房间至少需要 3 个顶点')
  await clickKeyboardWorldPoint(page, { x: 7000, y: 6000 }, bounds)
  await viewport.focus()
  await viewport.press('Enter')
  await expectDirectEdit(page)
  await expect(revision).toHaveAttribute('data-revision', String(++currentRevision))
  await restored('polygon')

  for (const [task, points, incomplete] of [
    ['地形与高程', [{ x: 3000, y: 3000 }, { x: 7000, y: 3000 }, { x: 7000, y: 6000 }], '地形和区域至少需要 3 个顶点'],
    ['道路', [{ x: 3000, y: 3000 }, { x: 7000, y: 3000 }], '道路和连接至少需要 2 个点'],
  ] as const) {
    const parameters = await openOutdoorTask(page, task)
    await parameters.getByRole('button', { name: '在画布逐点绘制', exact: true }).click()
    for (const point of points.slice(0, -1)) await clickKeyboardWorldPoint(page, point, bounds)
    await viewport.focus()
    await viewport.press('Enter')
    await expect(review).toHaveCount(0)
    await expect(notice).toContainText(incomplete)
    await expect(revision).toHaveAttribute('data-revision', String(currentRevision))
    await clickKeyboardWorldPoint(page, points.at(-1)!, bounds)
    await viewport.focus()
    await viewport.press('Enter')
    await expectDirectEdit(page)
    await expect(revision).toHaveAttribute('data-revision', String(++currentRevision))
    await restored(task === '道路' ? 'path' : 'terrain')
  }

  const beforeConnection = await keyboardProjectBackup(page, info.outputPath('connection-before.sceneweave'))
  const connection = await openOutdoorTask(page, '台阶 / 坡道')
  await connection.getByRole('button', { name: '在画布逐点绘制', exact: true }).click()
  await clickKeyboardWorldPoint(page, { x: 3000, y: 3000 }, bounds)
  await viewport.focus()
  await viewport.press('Enter')
  await expect(review).toHaveCount(0)
  await expect(notice).toContainText('道路和连接至少需要 2 个点')
  await expect(page.getByRole('button', { name: '结束画布取点', exact: true })).toBeVisible()
  await viewport.press('Escape')
  await page.getByRole('button', { name: '取消室外草稿', exact: true }).click()
  await expect(revision).toHaveAttribute('data-revision', String(currentRevision))
  expect((await keyboardProjectBackup(page, info.outputPath('enter-outdoor-cancelled.sceneweave'))).hashes).toEqual(beforeConnection.hashes)
  expect(errors).toEqual([])
})
