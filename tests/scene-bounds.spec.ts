import { expect, test, type Locator } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createKeyboardProject, keyboardProjectBackup, keyboardWorkspaceSaved } from './keyboard-ux-helpers'
import { closeWorkspaceDrawers } from './workspace-navigation-helpers'
import { expectDirectEdit, mapExportButton, openDetailsBySummary, openExportMenu } from './workspace-ux-helpers'

async function metres(scope: Locator, name: string, millimetres: number) {
  const field = scope.getByLabel(name, { exact: true })
  await field.fill(String(millimetres / 1000))
  await field.press('Tab')
}

test('expanding the map includes the new space in PNG while a deliberate crop stays editable', async ({ page }, info) => {
  test.setTimeout(120_000)
  await createKeyboardProject(page, '旅店新增小院')
  const before = await keyboardProjectBackup(page, info.outputPath('original.sceneweave'))
  const floorId = Object.keys(before.document.floors)[0]
  const world = before.document.floors[floorId].boundsMm
  const expanded = { ...world, x: world.x - 5000, width: world.width + 5000 }
  const settings = page.getByTestId('workspace-inspector').locator('.workspace-project-tools')
  const openBounds = async () => {
    await (await openExportMenu(page)).getByRole('button', { name: '调整导出范围', exact: true }).click()
    await openDetailsBySummary(settings, /^世界与导出范围$/)
  }
  await openBounds()
  const fields = settings.locator('.scene-bounds-settings')
  const wholeMap = fields.getByLabel('导出整张地图', { exact: true })
  const applyBounds = fields.getByRole('button', { name: '预览画布范围', exact: true })
  await expect(wholeMap).toBeChecked()
  await expect(fields.getByLabel('导出宽度', { exact: true })).toHaveCount(0)
  await metres(fields, '世界起点 X', expanded.x)
  await metres(fields, '世界宽度', expanded.width)
  await expect(fields.getByLabel('世界起点 X', { exact: true })).toHaveValue(String(expanded.x / 1000))
  await page.getByRole('button', { name: '取消范围草稿', exact: true }).click()
  expect((await keyboardProjectBackup(page, info.outputPath('bounds-cancelled.sceneweave'))).hashes).toEqual(before.hashes)
  const apply = async () => {
    await applyBounds.click()
    await expectDirectEdit(page)
    await keyboardWorkspaceSaved(page)
  }
  await openBounds()
  await metres(fields, '世界起点 X', expanded.x)
  await metres(fields, '世界宽度', expanded.width)
  await apply()
  await closeWorkspaceDrawers(page)
  const after = await keyboardProjectBackup(page, info.outputPath('expanded.sceneweave'))
  expect(after.document.revision).toBe(before.document.revision + 1)
  expect(after.document.floors[floorId].boundsMm).toEqual(expanded)
  expect(after.document.floors[floorId].outputBoundsMm ?? after.document.exportBoundsMm).toEqual(expanded)
  const downloading = page.waitForEvent('download')
  await (await mapExportButton(page, 'player')).click()
  const path = info.outputPath('full-map.png')
  await (await downloading).saveAs(path)
  const png = await readFile(path)
  expect(png.readUInt32BE(16)).toBe(4096)
  expect(png.readUInt32BE(20)).toBe(Math.round(4096 * expanded.height / expanded.width))
  await keyboardWorkspaceSaved(page)
  await page.locator('.workspace-export-menu > summary').click()

  await openBounds()
  await wholeMap.uncheck()
  await metres(fields, '导出宽度', world.width)
  await apply()
  await closeWorkspaceDrawers(page)
  const cropped = await keyboardProjectBackup(page, info.outputPath('cropped.sceneweave'))
  expect(cropped.document.revision).toBe(after.document.revision + 1)
  expect(cropped.document.floors[floorId].boundsMm).toEqual(expanded)
  expect(cropped.document.floors[floorId].outputBoundsMm ?? cropped.document.exportBoundsMm).toEqual({ ...expanded, width: world.width })
  await openBounds()
  await expect(wholeMap).not.toBeChecked()
  await expect(fields.getByLabel('导出宽度', { exact: true })).toHaveValue(String(world.width / 1000))
})
