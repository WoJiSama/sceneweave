import { expect, test, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { createKeyboardProject, keyboardProjectBackup, keyboardWorkspaceSaved, openKeyboardPanel } from './keyboard-ux-helpers'
import { closeWorkspaceDrawers, openGenerationTask, openTerrainTask } from './workspace-navigation-helpers'
import { openDetailsBySummary } from './workspace-ux-helpers'
import { visualBase } from '../src/shared/visual/base'
import { getLegacyGeneration } from '../src/shared/terrain-generation/composition-contracts'

async function selectCurve(page: Page, boundaryId: string, expand: boolean) {
  await openTerrainTask(page, '修改地形')
  const tools = page.getByTestId('workspace-resources').getByRole('region', { name: '局部地形编辑', exact: true })
  await tools.getByLabel('地形编辑轮廓', { exact: true }).selectOption(boundaryId)
  if (!expand) {
    await openDetailsBySummary(tools, /^精确调整可写范围$/)
    for (const [label, value] of [['地形编辑范围 X', '0'], ['地形编辑范围 Y', '0'], ['地形编辑范围宽', '1'], ['地形编辑范围高', '1']]) {
      const input = tools.getByLabel(label, { exact: true })
      await input.fill(value)
      await input.press('Tab')
    }
  } else {
    const expandButton = tools.getByRole('button', { name: '按完整曲线扩大范围', exact: true })
    if (await expandButton.count()) await expandButton.click()
  }
  await closeWorkspaceDrawers(page)
  await page.getByRole('button', { name: '适应全图', exact: true }).click()
}

async function dragCurve(page: Page) {
  const handles = page.locator('svg.visual-controls circle[data-testid^="curve-handle-"]')
  await expect(handles.first()).toBeVisible()
  const count = await handles.count()
  let chosen: { handle: ReturnType<Page['locator']>; point: { x: number; y: number }; segment: number; key: 'start' | 'control1' | 'control2' | 'end' } | null = null
  for (let index = 0; index < count; index++) {
    const handle = handles.nth(index)
    const testId = await handle.getAttribute('data-testid')
    const match = testId?.match(/^curve-handle-(\d+)-(start|control1|control2|end)$/)
    const box = await handle.boundingBox()
    if (!match || !box) continue
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    if (await handle.evaluate((node, p) => document.elementFromPoint(p.x, p.y) === node, point)) {
      chosen = { handle, point, segment: Number(match[1]), key: match[2] as 'start' | 'control1' | 'control2' | 'end' }
      break
    }
  }
  if (!chosen) throw new Error('Expected at least one directly hit-testable curve handle.')
  const { handle, point, segment, key } = chosen
  expect(await handle.evaluate((node, point) => document.elementFromPoint(point.x, point.y) === node, point)).toBe(true)
  await page.mouse.move(point.x, point.y); await page.mouse.down()
  await page.mouse.move(point.x + 2, point.y + 1, { steps: 2 })
  const next = { x: Number(await handle.getAttribute('cx')), y: Number(await handle.getAttribute('cy')) }
  await page.mouse.up()
  return { segment, key, point: next }
}

for (const width of [1512, 390]) test(`production curve scope recovery, preview, adoption and cold read at ${width}px`, async ({ page }, info) => {
  test.setTimeout(240_000)
  await page.setViewportSize({ width, height: width === 390 ? 844 : 982 })
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message))
  await createKeyboardProject(page, '岸线范围与采用', { widthMeters: 24, heightMeters: 18 })
  await openGenerationTask(page, '自然地形')
  await page.getByRole('button', { name: '生成地形预览', exact: true }).click()
  const preview = page.getByRole('group', { name: '当前画布生成预览', exact: true })
  const add = preview.getByRole('button', { name: '加入当前画布', exact: true })
  await expect(add).toBeEnabled({ timeout: 90_000 })
  await add.click()
  await expect(preview).toHaveCount(0, { timeout: 90_000 })
  await keyboardWorkspaceSaved(page); await closeWorkspaceDrawers(page)
  const before = await keyboardProjectBackup(page, info.outputPath('curve-before.sceneweave'))
  const visual = visualBase(before.document)!
  const shore = Object.values(visual.edgeLooks).find(look => look.kind === 'shore')
  const contour = shore && visual.boundaries[shore.boundaryId]
  if (contour?.binding.kind !== 'terrain') throw new Error('Expected the adopted shoreline to bind to real terrain.')
  const land = contour.binding.sides.find(side => before.document.terrainAreas[side.areaId]?.blocksMovement === false)
  if (!land) throw new Error('Expected a walkable land surface along the adopted shoreline.')
  const revision = page.locator('.workspace-unified')
  const impact = page.getByTestId('workspace-inspector').getByRole('article', { name: '本次地形影响', exact: true })
  await selectCurve(page, contour.id, false)
  await dragCurve(page)
  const tools = (await openKeyboardPanel(page, 'resources')).getByRole('region', { name: '局部地形编辑', exact: true })
  await expect(tools.getByRole('alert')).toContainText('实际写入超出冻结范围', { timeout: 90_000 })
  await expect(impact).toHaveCount(0)
  await expect(revision).toHaveAttribute('data-revision', String(before.document.revision))
  await tools.getByRole('button', { name: '按完整曲线扩大范围', exact: true }).click()
  await tools.getByRole('button', { name: '预览局部地形修改', exact: true }).click()
  await expect(impact).toBeVisible({ timeout: 90_000 })
  const adopt = impact.getByRole('button', { name: '保护并采用地形修改', exact: true })
  await expect(adopt).toBeDisabled()
  await impact.getByRole('button', { name: '取消本次地形修改', exact: true }).click()
  await keyboardWorkspaceSaved(page); await closeWorkspaceDrawers(page)
  expect((await keyboardProjectBackup(page, info.outputPath('curve-cancelled.sceneweave'))).hashes).toEqual(before.hashes)

  await selectCurve(page, contour.id, true)
  const dragged = await dragCurve(page)
  const point = dragged.point
  await expect(impact).toBeVisible({ timeout: 90_000 })
  await impact.getByRole('checkbox', { name: '确认本次地形影响范围', exact: true }).check()
  await adopt.scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('curve-review.png') })
  const summary = await impact.ariaSnapshot()
  await adopt.click()
  await keyboardWorkspaceSaved(page); await closeWorkspaceDrawers(page)
  const adopted = await keyboardProjectBackup(page, info.outputPath('curve-adopted.sceneweave'))
  expect(visualBase(adopted.document)!.boundaries[contour.id].segments[dragged.segment][dragged.key]).toEqual(point)
  expect(adopted.document.terrainAreas[land.areaId].boundaryMm).not.toEqual(before.document.terrainAreas[land.areaId].boundaryMm)
  expect(adopted.document.revision).toBe(before.document.revision + 1)
  expect(Object.values(getLegacyGeneration(adopted.document)!.ownership).some(owner => owner.manualFields.includes('geometry'))).toBe(true)
  for (const [id, source] of Object.entries(before.appearance.sources)) expect(adopted.appearance.sources[id]).toEqual(source)
  await page.getByRole('button', { name: '撤销编辑', exact: true }).click(); await keyboardWorkspaceSaved(page)
  const undone = await keyboardProjectBackup(page, info.outputPath('curve-undone.sceneweave'))
  expect(undone.document.terrainAreas).toEqual(before.document.terrainAreas)
  expect(undone.document.generation).toEqual(before.document.generation)
  expect(undone.appearance).toEqual(before.appearance)
  await page.getByRole('button', { name: '重做编辑', exact: true }).click(); await keyboardWorkspaceSaved(page)
  const redone = await keyboardProjectBackup(page, info.outputPath('curve-redone.sceneweave'))
  expect(redone.document.terrainAreas).toEqual(adopted.document.terrainAreas)
  expect(redone.appearance).toEqual(adopted.appearance)
  await page.reload(); await expect(page.locator('.asset-save')).toHaveText('未打开地图')
  await page.getByRole('button', { name: '回到首页', exact: true }).click()
  await page.getByTestId('workspace-home').locator(`[data-project-key="native:${before.document.sceneId}"]`).getByRole('button', { name: '打开', exact: true }).click()
  await keyboardWorkspaceSaved(page); await closeWorkspaceDrawers(page)
  expect((await keyboardProjectBackup(page, info.outputPath('curve-cold.sceneweave'))).hashes).toEqual(redone.hashes)
  expect(errors).toEqual([])
  await writeFile(info.outputPath('curve-submit-facts.json'), JSON.stringify({ width, point, summary, revision: redone.document.revision, errors }, null, 2))
})
