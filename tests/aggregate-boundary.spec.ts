import { openSceneObjects } from './workspace-navigation-helpers'
import { expect, test } from '@playwright/test'
import { createServer } from 'vite'
import type { AggregateEditBoundaryImpact } from '../src/application/workspace/aggregate-boundary'
import { decodeSceneCoordinates } from '../src/shared/aggregates/scene-coordinates'
import type { SceneDocument } from '../src/shared/model/scene'
import { keyboardProjectBackup, keyboardWorkspaceSaved } from './keyboard-ux-helpers'
import { expectDirectEdit } from './workspace-ux-helpers'

test('grouped prop and wall edits keep aggregate boundary checks and apply directly', async ({ page }, info) => {
  test.setTimeout(120000)
  page.setDefaultTimeout(15000)
  // Fixture assets use Vite's ?raw contract; load them through their owning
  // transform rather than making Playwright parse license text as JavaScript.
  const vite = await createServer({ server: { middlewareMode: true }, appType: 'custom' })
  let bytes: Uint8Array
  let checked: SceneDocument
  try {
    const { fixture, validation, runtime } = await vite.ssrLoadModule('/src/application/workspace/test-fixtures.ts')
    const { exportProject } = await vite.ssrLoadModule('/src/shared/project/file.ts')
    const source = fixture({ building: true }), scene = source.project.document
    const before = structuredClone(scene)
    scene.title = '聚合边界预览开发自检'
    scene.aggregateCoordinates = { encoding: 'world', groups: {
      'boundary-root': { id: 'boundary-root', parentId: null, floorId: 'blank-floor', editLocked: false,
        frame: { translationMm: { x: 200, y: -300 }, quarterTurns: 1 }, members: [{ kind: 'prop', id: 'item' }] },
    } }
    scene.aggregateCoordinates.groups.building = { id: 'building', parentId: null, floorId: 'blank-floor', editLocked: false, frame: { translationMm: { x: 0, y: 0 }, quarterTurns: 0 }, members: [
      { kind: 'room', id: 'room' }, ...Object.keys(scene.walls).map(id => ({ kind: 'wall', id })), ...Object.keys(scene.vertices).map(id => ({ kind: 'vertex', id })),
    ] }
    const { advanceHistoryIdentity } = await vite.ssrLoadModule('/src/shared/history/identity.ts')
    source.project.historyIdentity = advanceHistoryIdentity(source.project.historyIdentity, before, scene, runtime)
    bytes = await exportProject(source, validation)
    const { fromBundle } = await vite.ssrLoadModule('/src/application/workspace/project.ts')
    const { prepareCompositionCommands } = await vite.ssrLoadModule('/src/application/workspace/prepare.ts')
    const reports: AggregateEditBoundaryImpact[] = []
    const settings = { runtime, validation, onAggregateBoundaryImpact: (impact: AggregateEditBoundaryImpact) => reports.push(impact) }
    const project = await fromBundle(source, validation)
    const rotated = await prepareCompositionCommands(project, [{ type: 'updateProp', id: 'item', changes: { rotationDeg: 30 } }], settings)
    checked = (await prepareCompositionCommands(rotated, [{ type: 'setWallThickness', id: 'wall-0', thicknessMm: 300 }], settings)).document
    expect(reports).toHaveLength(2)
    expect(reports[0]).toMatchObject({ groups: [expect.objectContaining({ groupId: 'boundary-root' })], requiresFullDomainValidation: true })
    expect(reports[1]).toMatchObject({ groups: expect.arrayContaining([expect.objectContaining({ groupId: 'building' })]),
      requiresSceneWideFallback: true, requiresFullDomainValidation: true })
  } finally { await vite.close() }
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('./#home')
  const chooser = page.waitForEvent('filechooser')
  await page.getByTestId('workspace-home').getByRole('button', { name: '打开工程文件', exact: true }).click()
  await (await chooser).setFiles({ name: 'aggregate-boundary.sceneweave', mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) })
  const workbench = page.getByTestId('outdoor-workbench')
  await expect(workbench).toBeVisible(); await keyboardWorkspaceSaved(page)
  await openSceneObjects(page, '物件与装饰')
  await page.locator('[data-entity-id="item"]').click()
  const rotation = page.getByRole('spinbutton', { name: '物件旋转', exact: true })
  await rotation.fill('30'); await rotation.press('Escape')
  await expect(rotation).toHaveValue('0')
  await expect(workbench).toHaveAttribute('data-revision', '0')
  await rotation.fill('30'); await rotation.press('Enter')
  await expectDirectEdit(page); await keyboardWorkspaceSaved(page)
  await expect(workbench).toHaveAttribute('data-revision', '1')
  await page.getByRole('button', { name: '撤销编辑', exact: true }).click(); await keyboardWorkspaceSaved(page)
  await expect(workbench).toHaveAttribute('data-revision', '2')
  await expect(rotation).toHaveValue('0')
  await page.getByRole('button', { name: '重做编辑', exact: true }).click(); await keyboardWorkspaceSaved(page)
  await page.reload()
  await page.goto('./#home')
  await page.locator('.home-project-row').filter({ has: page.getByRole('heading', { name: '聚合边界预览开发自检', exact: true }) })
    .getByRole('button', { name: '打开', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  await openSceneObjects(page, '物件与装饰')
  await page.locator('[data-entity-id="item"]').click()
  await expect(page.getByRole('spinbutton', { name: '物件旋转', exact: true })).toHaveValue('30')
  await page.screenshot({ path: info.outputPath('aggregate-boundary.png'), fullPage: true })
  const structures = await openSceneObjects(page, '结构')
  await structures.locator('[data-entity-id="wall-0"]').click()
  const thickness = page.getByRole('spinbutton', { name: '编辑墙厚', exact: true })
  await thickness.fill('30'); await thickness.press('Tab')
  await page.getByRole('button', { name: '取消建筑属性草稿', exact: true }).click()
  await expect(thickness).toHaveValue('20')
  await expect(workbench).toHaveAttribute('data-revision', '3')
  await thickness.fill('30'); await thickness.press('Tab')
  await page.getByRole('button', { name: '预览墙厚修改', exact: true }).click()
  await expectDirectEdit(page); await keyboardWorkspaceSaved(page)
  await expect(workbench).toHaveAttribute('data-revision', '4')
  await page.getByRole('button', { name: '撤销编辑', exact: true }).click(); await keyboardWorkspaceSaved(page)
  await expect(workbench).toHaveAttribute('data-revision', '5')
  await expect(page.getByRole('spinbutton', { name: '编辑墙厚', exact: true })).toHaveValue('20')
  await page.getByRole('button', { name: '重做编辑', exact: true }).click(); await keyboardWorkspaceSaved(page)
  await page.reload(); await page.goto('./#home')
  await page.locator('.home-project-row').filter({ has: page.getByRole('heading', { name: '聚合边界预览开发自检', exact: true }) })
    .getByRole('button', { name: '打开', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  const backup = await keyboardProjectBackup(page, info.outputPath('aggregate-boundary-cold.sceneweave'))
  const cold = decodeSceneCoordinates(backup.document)
  expect(cold.revision).toBe(6)
  expect(cold.props).toEqual(checked.props)
  expect(cold.walls).toEqual(checked.walls)
  expect(cold.aggregateCoordinates).toEqual(checked.aggregateCoordinates)
  await openSceneObjects(page, '结构')
  await structures.locator('[data-entity-id="wall-0"]').click()
  await expect(page.getByRole('spinbutton', { name: '编辑墙厚', exact: true })).toHaveValue('30')
  await page.screenshot({ path: info.outputPath('aggregate-building.png'), fullPage: true })
  expect(errors).toEqual([])
})
