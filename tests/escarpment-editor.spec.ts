import { expect, test } from '@playwright/test'
import { createBlankWorld, escarpmentSeed, WorldStore, type WorldDocumentV2 } from '../src/v2/core/index.js'
import { exportProjectArchiveV2 } from '../src/v2/storage/project-archive.js'
import { allowLongThreeSequence, createBlankMap, expectThreeReady, openBlueprint } from './home-actions'

test('立体崖壁可画线、拖动岩檐并撤销，蓝图保留有符号位移', async ({ page }) => {
  await page.goto('./')
  await createBlankMap(page, 'outdoor')
  await page.getByRole('button', { name: '更多工具', exact: true }).click()
  await page.getByRole('menuitem', { name: '世界建造', exact: true }).click()
  const panel = page.getByRole('region', { name: '世界建造工具' })
  await panel.getByRole('button', { name: '立体崖壁', exact: true }).click()
  await panel.getByRole('button', { name: '拉线成崖' }).click()
  const overlay = page.getByLabel('绘制崖线')
  const rect = (await overlay.boundingBox())!
  await page.mouse.move(rect.x + rect.width * .3, rect.y + rect.height * .56)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * .66, rect.y + rect.height * .56, { steps: 6 })
  await page.mouse.up()
  await expect(panel.getByRole('status', { name: '崖壁倾角' })).toHaveText('90.0°')
  const lip = page.getByRole('button', { name: '调整悬挑量' })
  const bounds = (await lip.boundingBox())!
  expect(bounds.width).toBeGreaterThanOrEqual(24)
  expect(bounds.height).toBeGreaterThanOrEqual(24)
  const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + 34, { steps: 5 })
  await page.mouse.up()
  await expect(panel.getByRole('status', { name: '崖壁倾角' })).not.toHaveText('90.0°')
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(panel.getByRole('status', { name: '崖壁倾角' })).toHaveText('90.0°')
  const offset = panel.getByRole('spinbutton', { name: '崖顶悬挑量' })
  await offset.fill('-3')
  await offset.press('Enter')
  await expect(panel.getByRole('status', { name: '崖壁倾角' })).toHaveText('116.6°')
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const doc = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText()) as WorldDocumentV2
  expect(doc.escarpments).toHaveLength(1)
  const cliff = doc.escarpments![0]
  expect(cliff.seed).toBe(escarpmentSeed(cliff.guideMm))
  expect(cliff.stations[0].overhangMm).toBe(-3000)
  expect(doc.relations).toEqual({ enabled: false, spatialVersion: 2 })
})

test('工程回读后可在 3D 编辑崖檐，切回 2D 并切换玩家受众', async ({ page }) => {
  allowLongThreeSequence(page, 6)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (/INVALID_OPERATION|Shader Error|warning X\d+|GL_INVALID|WebGL: .*error/i.test(message.text())) errors.push(message.text())
  })
  const store = new WorldStore(createBlankWorld({ widthMm: 26000, heightMm: 24000 }))
  const id = store.addEscarpment({
    floorId: 'ground', highSide: 'left', visibility: 'gm',
    guideMm: [{ x: 6000, y: 11000 }, { x: 20000, y: 11000 }],
    stations: [{ distanceMm: 7000, bottomElevationMm: 0, topElevationMm: 3000, overhangMm: 1000 }],
  })
  expect(id).toBeTruthy()
  await page.goto('./')
  await page.locator('input[type=file][accept*=".zip"]').setInputFiles({
    name: '崖壁灰盒.sceneweave2.zip', mimeType: 'application/zip',
    buffer: Buffer.from(exportProjectArchiveV2(store.getSnapshot())),
  })
  await expect(page.getByLabel('编辑战术地图')).toBeVisible()
  await page.getByRole('button', { name: '3D 沙盘', exact: true }).click()
  await expectThreeReady(page)
  await page.getByRole('button', { name: '更多工具', exact: true }).click()
  await page.getByRole('menuitem', { name: '世界建造', exact: true }).click()
  const panel = page.getByRole('region', { name: '世界建造工具' })
  await panel.getByRole('button', { name: '立体崖壁', exact: true }).click()
  await panel.getByRole('combobox', { name: '编辑崖壁' }).selectOption(id!)
  const lip = page.getByRole('button', { name: '调整悬挑量' })
  await expect(lip).toBeVisible()
  await lip.press('ArrowDown')
  await expect(panel.getByRole('spinbutton', { name: '崖顶悬挑量' })).toHaveValue('1.1')
  await page.getByRole('button', { name: '2D 平面', exact: true }).click()
  await expect(page.getByLabel('调整立体崖壁')).toBeVisible()
  await page.getByRole('button', { name: '玩家', exact: true }).click()
  await expect(page.getByLabel('调整立体崖壁')).toHaveCount(0)
  await page.getByRole('button', { name: '主持人 GM', exact: true }).click()
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const doc = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText()) as WorldDocumentV2
  const cliff = doc.escarpments?.[0]
  expect(cliff).toMatchObject({ id, visibility: 'gm', stations: [{ overhangMm: 1100 }] })
  expect(cliff).not.toHaveProperty('seed')
  expect(errors).toEqual([])
})
