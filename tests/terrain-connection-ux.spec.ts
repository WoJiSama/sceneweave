import { expect, test, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { checkTerrainTravel } from '../src/shared/geometry/terrain-travel'
import { canvasGroundId } from '../src/shared/model/canvas-ground'
import { createKeyboardProject, keyboardProjectBackup, keyboardResourceHashes, keyboardWorkspaceSaved } from './keyboard-ux-helpers'
import { openOutdoorTask, closeWorkspaceDrawers } from './workspace-navigation-helpers'
import { expectDirectEdit, openDetailsBySummary, reloadSaved } from './workspace-ux-helpers'

for (const scenario of [
  { kind: 'stairs', label: '台阶', size: { width: 1512, height: 982 } },
  { kind: 'ramp', label: '坡道', size: { width: 390, height: 844 } },
] as const) test(`production ${scenario.label} keyboard drawing, draft cancellation, single undo and cold-read at ${scenario.size.width}px`, async ({ page, browser }, info) => {
  test.setTimeout(180000)
  await page.setViewportSize(scenario.size)
  const errors: string[] = [], focus: unknown[] = [], drawingPoints: unknown[] = []
  page.on('pageerror', error => errors.push(error.message))
  const key = async (value: string, step: string) => {
    await page.keyboard.press(value)
    focus.push({ key: value, step, ...await page.evaluate(() => {
      const node = document.activeElement
      return { tag: node?.tagName, name: node?.getAttribute('aria-label') ?? node?.textContent?.trim().slice(0, 80) }
    }) })
  }
  await createKeyboardProject(page, `高差连接 ${scenario.label} ${scenario.size.width}`, { widthMeters: 16, heightMeters: 12 })
  const tools = await openOutdoorTask(page, '地形与高程')
  const revision = page.locator('.workspace-unified')
  const viewport = page.getByRole('group', { name: '地图视口', exact: true })
  await openDetailsBySummary(tools, /^精确坐标 · 区域轮廓$/)
  await tools.getByLabel('室外坐标', { exact: true }).fill('7300,1000\n12500,1000\n12500,9000\n7300,9000')
  await tools.getByLabel('地形高程', { exact: true }).fill('1.2')
  await tools.getByLabel('地形高程', { exact: true }).press('Tab')
  await openDetailsBySummary(tools, /^重叠地形的显示顺序$/)
  await tools.getByLabel('地形覆盖优先级', { exact: true }).fill('1')
  await tools.getByRole('button', { name: '创建地面', exact: true }).click()
  await expectDirectEdit(page)
  await keyboardWorkspaceSaved(page)
  const before = await keyboardProjectBackup(page, info.outputPath('connection-before.sceneweave'))
  const high = Object.values(before.document.terrainAreas).find(area => area.groundElevationMm === 1200)!
  const floorId = high.floorId, groundId = canvasGroundId(floorId)
  expect(Object.keys(before.document.terrainAreas)).toHaveLength(2)
  expect(before.document.terrainAreas[groundId]).toMatchObject({ groundElevationMm: 0, editLocked: false })
  expect(high.groundElevationMm).toBe(1200)
  expect(Object.keys(before.document.terrainConnections)).toHaveLength(0)
  const from = { x: 4000, y: 5000 }, to = { x: 9000, y: 5000 }
  const travelRequest = { floorId, from, to, widthMm: 800 }
  const beforeTravel = checkTerrainTravel(before.document, travelRequest)
  expect(beforeTravel.ok).toBe(false)
  expect(beforeTravel.issues.some(issue => issue.code === 'TERRAIN_HEIGHT_CONNECTION')).toBe(true)

  const configureAndDraw = async () => {
    const tools = await openOutdoorTask(page, '台阶 / 坡道')
    await tools.getByLabel('连接起点表面', { exact: true }).selectOption(`terrainArea:${groundId}`)
    await tools.getByLabel('连接终点表面', { exact: true }).selectOption(`terrainArea:${high.id}`)
    await tools.getByLabel('高差连接类型', { exact: true }).selectOption(scenario.kind)
    await tools.getByLabel('室外通路净宽', { exact: true }).fill('0.9')
    await tools.getByLabel('室外通路净宽', { exact: true }).press('Tab')
    await tools.getByRole('button', { name: '在画布逐点绘制', exact: true }).click()
    await closeWorkspaceDrawers(page)
    await keyboardWorkspaceSaved(page)
    await page.getByRole('button', { name: '适应全图', exact: true }).click()
    await expect(page.getByLabel('地图缩放比例', { exact: true })).toHaveText('100%')
    const canvas = page.getByLabel('材质场景主持人预览', { exact: true })
    await expect(canvas).toBeInViewport()
    // Use the nearest whole CSS pixel so browser click rounding stays within the intended snap cell.
    const targets = await canvas.evaluate((node, { points, bounds, snapMm }) => {
      const box = node.getBoundingClientRect()
      return points.map(point => {
        const x = Math.round(box.x + (point.x - bounds.x) / bounds.width * box.width)
        const y = Math.round(box.y + (point.y - bounds.y) / bounds.height * box.height)
        const worldX = Math.round(bounds.x + (x - box.x) / box.width * bounds.width)
        const worldY = Math.round(bounds.y + (y - box.y) / box.height * bounds.height)
        const snapped = { x: Math.round(worldX / snapMm) * snapMm, y: Math.round(worldY / snapMm) * snapMm }
        return { x, y, snapped, hitCanvas: document.elementFromPoint(x, y) === node }
      })
    }, { points: [from, to], bounds: before.document.exportBoundsMm, snapMm: before.document.units.snapMm })
    expect(targets.every(point => point.hitCanvas), JSON.stringify(targets)).toBe(true)
    expect(targets.map(point => point.snapped)).toEqual([from, to])
    drawingPoints.push(targets)
    for (const { x, y } of targets) await page.mouse.click(x, y)
    await expect(drawing).toContainText('2 个点')
    await expect(revision).toHaveAttribute('data-revision', String(before.document.revision))
  }
  const drawing = page.getByRole('status', { name: '地形绘制提示', exact: true })
  const finish = drawing.getByRole('button', { name: '完成绘制', exact: true })
  const exit = drawing.getByRole('button', { name: '退出地形绘制', exact: true })
  const cancelDraft = page.getByRole('button', { name: '取消室外草稿', exact: true })

  await configureAndDraw()
  await finish.focus()
  await key('Tab', 'reach the drawing exit')
  await expect(exit).toBeFocused()
  await expect(exit).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('connection-draft.png') })
  const drawingSemantics = await drawing.ariaSnapshot()
  await key('Enter', 'exit drawing with its keyboard action')
  await expect(drawing).toHaveCount(0)
  await cancelDraft.click()
  await keyboardWorkspaceSaved(page)
  expect((await keyboardProjectBackup(page, info.outputPath('connection-cancelled.sceneweave'))).hashes).toEqual(before.hashes)

  await configureAndDraw()
  await viewport.focus()
  await key('Escape', 'exit the second drawing from the canvas')
  await expect(drawing).toHaveCount(0)
  await cancelDraft.click()
  await keyboardWorkspaceSaved(page)
  expect((await keyboardProjectBackup(page, info.outputPath('connection-escaped.sceneweave'))).hashes).toEqual(before.hashes)

  await configureAndDraw()
  await viewport.focus()
  await key('Enter', 'finish the connection as one edit')
  await expectDirectEdit(page)
  await expect(drawing).toHaveCount(0)
  await keyboardWorkspaceSaved(page)
  const adopted = await keyboardProjectBackup(page, info.outputPath('connection-adopted.sceneweave'))
  const [connection] = Object.values(adopted.document.terrainConnections)
  expect(Object.keys(adopted.document.terrainConnections)).toHaveLength(1)
  expect(connection).toMatchObject({
    kind: scenario.kind, floorId, from: { surfaceRef: { kind: 'terrainArea', id: groundId }, positionMm: from },
    to: { surfaceRef: { kind: 'terrainArea', id: high.id }, positionMm: to }, widthMm: 900,
    visibility: 'public', editLocked: false, openingId: null, blocksMovement: false, movementCostMultiplier: 1,
  })
  expect(connection.route).toBeUndefined()
  expect(adopted.document.revision).toBe(before.document.revision + 1)
  expect(adopted.document.terrainAreas).toEqual(before.document.terrainAreas)
  expect(adopted.document.entityLayers[connection.id]).toBe(before.document.entityLayers[high.id])
  expect(adopted.identity.outdoorTokens[connection.id]).toBeTruthy()
  expect(keyboardResourceHashes(adopted.hashes)).toEqual(keyboardResourceHashes(before.hashes))
  const adoptedTravel = checkTerrainTravel(adopted.document, travelRequest)
  expect(adoptedTravel.ok, JSON.stringify(adoptedTravel.issues)).toBe(true)
  const tooWide = checkTerrainTravel(adopted.document, { ...travelRequest, widthMm: 1000 })
  expect(tooWide.ok).toBe(false)
  expect(tooWide.issues.some(issue => issue.code === 'TERRAIN_HEIGHT_CONNECTION')).toBe(true)
  await page.getByRole('button', { name: '适应全图', exact: true }).click()
  await page.screenshot({ path: info.outputPath('connection-adopted.png') })

  await viewport.focus()
  await key('ControlOrMeta+Z', 'undo complete connection transaction')
  await keyboardWorkspaceSaved(page)
  const undone = await keyboardProjectBackup(page, info.outputPath('connection-undone.sceneweave'))
  expect(undone.document).toEqual({ ...before.document, revision: before.document.revision + 2, updatedAt: undone.document.updatedAt })
  expect(keyboardResourceHashes(undone.hashes)).toEqual(keyboardResourceHashes(before.hashes))
  expect(checkTerrainTravel(undone.document, travelRequest).ok).toBe(false)
  await viewport.focus()
  await key('ControlOrMeta+Shift+Z', 'redo complete connection transaction')
  await keyboardWorkspaceSaved(page)
  const redone = await keyboardProjectBackup(page, info.outputPath('connection-redone.sceneweave'))
  expect(redone.document).toEqual({ ...adopted.document, revision: before.document.revision + 3, updatedAt: redone.document.updatedAt })
  expect(checkTerrainTravel(redone.document, travelRequest).ok).toBe(true)
  await reloadSaved(page)
  await keyboardWorkspaceSaved(page)
  const reloaded = await keyboardProjectBackup(page, info.outputPath('connection-reloaded.sceneweave'))
  expect(reloaded.hashes).toEqual(redone.hashes)
  expect(reloaded.document).toEqual(redone.document)
  expect(reloaded.identity).toEqual(redone.identity)
  expect(reloaded.appearance).toEqual(redone.appearance)
  expect(checkTerrainTravel(reloaded.document, travelRequest).ok).toBe(true)
  // A full page reload also discards the in-memory workspace and validators.
  await page.reload()
  await expect(page.locator('.asset-save')).toHaveText('未打开地图')
  await page.getByRole('button', { name: '回到首页', exact: true }).click()
  const savedRow = page.getByTestId('workspace-home').locator(`[data-project-key="native:${before.document.sceneId}"]`)
  await expect(savedRow.getByRole('heading', { name: before.document.title, exact: true })).toBeVisible()
  await savedRow.getByRole('button', { name: '打开', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  const cold = await keyboardProjectBackup(page, info.outputPath('connection-cold.sceneweave'))
  expect(cold.hashes).toEqual(redone.hashes)
  expect(cold.document).toEqual(redone.document)
  expect(cold.identity).toEqual(redone.identity)
  expect(cold.appearance).toEqual(redone.appearance)
  expect(checkTerrainTravel(cold.document, travelRequest).ok).toBe(true)
  const dimensions = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, root: document.documentElement.scrollWidth, body: document.body.scrollWidth }))
  expect(dimensions.root).toBeLessThanOrEqual(dimensions.width)
  expect(dimensions.body).toBeLessThanOrEqual(dimensions.width)
  expect(errors).toEqual([])
  const facts = { kind: scenario.kind, size: scenario.size, browserVersion: browser.version(), dimensions, high, connection, beforeTravel, adoptedTravel, tooWide, drawingPoints, focus, drawingSemantics, coldRead: 'normal reload-saved UI, full page reload, then open the persisted project from the home recent list', revisions: [before.document.revision, adopted.document.revision, undone.document.revision, redone.document.revision, reloaded.document.revision, cold.document.revision], errors, excluded: ['full traversal/pathfinding acceptance', 'curved or room-attached connections', 'all locks and failure matrix', 'real IME or screen-reader speech', 'visual P3'] }
  const path = info.outputPath('connection-facts.json')
  await writeFile(path, JSON.stringify(facts, null, 2))
  await info.attach('connection-facts.json', { path, contentType: 'application/json' })
})
