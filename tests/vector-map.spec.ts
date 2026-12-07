import { expect, test, type Page } from '@playwright/test'
import { clickKeyboardWorldPoint, createKeyboardProject, keyboardProjectBackup, keyboardWorkspaceSaved, placeKeyboardLamp, selectKeyboardProp } from './keyboard-ux-helpers'
import { openDetailsBySummary, reloadSaved } from './workspace-ux-helpers'

test.use({ actionTimeout: 15_000 })

const floorSelect = (page: Page) => page.getByLabel('当前楼层', { exact: true })
async function maps(page: Page) {
  const view = await mapViewOptions(page)
  const toggle = view.getByRole('button', { name: '切换地图', exact: true })
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  const lists = view.getByRole('region', { name: '地编列表', exact: true })
  await expect(lists).toBeVisible()
  return lists
}

async function mapViewOptions(page: Page) {
  await openDetailsBySummary(page.locator('details.workspace-view-more'), /^视图选项$/)
  return page.getByRole('region', { name: '视图选项', exact: true })
}

async function importFile(page: Page, path: string) {
  await page.goto('./#home')
  const pending = page.waitForEvent('filechooser')
  await page.getByTestId('workspace-home').getByRole('button', { name: '打开工程文件', exact: true }).click()
  await (await pending).setFiles(path)
  await keyboardWorkspaceSaved(page)
}

test('creates a square grid, expands an edge and keeps a two-way entrance in a complete backup', async ({ page, browser, baseURL }, info) => {
  test.setTimeout(150_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await createKeyboardProject(page, '海图与灯塔')
  await placeKeyboardLamp(page)
  const original = await keyboardProjectBackup(page, info.outputPath('original.sceneweave'))
  const outside = Object.values(original.document.floors)[0]
  expect(outside.mapGrid?.visible).toBe(true)
  const gridMm = outside.mapGrid!.sizeMm
  expect(outside.boundsMm).toEqual({ x: 0, y: 0, width: gridMm * 24, height: gridMm * 24 })

  await page.getByRole('button', { name: '向右扩格', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  let list = await maps(page)
  await list.getByLabel('新地图名称', { exact: true }).fill('灯塔内部')
  await list.getByRole('button', { name: '新建地图', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  await expect(floorSelect(page).locator('option:checked')).toHaveText('灯塔内部')
  const insideId = await floorSelect(page).inputValue()
  await (await maps(page)).getByRole('button', { name: outside.name, exact: true }).click()
  await keyboardWorkspaceSaved(page)
  const [marker] = Object.keys(original.document.props)
  await selectKeyboardProp(page, marker)
  list = await maps(page)
  await openDetailsBySummary(list, /^连接与路线总览$/)
  await list.getByLabel('目标地图', { exact: true }).selectOption(insideId)
  await list.getByLabel('入口名称', { exact: true }).fill('灯塔入口')
  await list.getByRole('button', { name: '链接到其他地图', exact: true }).click()
  await expect(floorSelect(page)).toHaveValue(insideId)
  await keyboardWorkspaceSaved(page)
  await clickKeyboardWorldPoint(page, { x: gridMm * 8, y: gridMm * 8 }, outside.boundsMm)
  await keyboardWorkspaceSaved(page)
  await page.getByRole('button', { name: '进入 灯塔入口', exact: true }).click()
  await expect(floorSelect(page)).toHaveValue(outside.id)
  await keyboardWorkspaceSaved(page)
  await page.getByRole('button', { name: '进入 灯塔入口', exact: true }).click()
  await expect(floorSelect(page)).toHaveValue(insideId)
  await (await mapViewOptions(page)).getByRole('button', { name: '返回入口', exact: true }).click()
  await expect(floorSelect(page)).toHaveValue(outside.id)
  await keyboardWorkspaceSaved(page)

  const path = info.outputPath('linked.sceneweave')
  const linked = await keyboardProjectBackup(page, path)
  expect(linked.document.floors[outside.id].boundsMm.width).toBe(gridMm * 32)
  expect(linked.document.floors[insideId].boundsMm).toEqual(outside.boundsMm)
  expect(Object.values(linked.document.mapLayout!.links)).toEqual([
    expect.objectContaining({ direction: 'both', from: expect.objectContaining({ floorId: outside.id, anchor: { kind: 'prop', id: marker } }),
      to: expect.objectContaining({ floorId: insideId }) }),
  ])
  const fresh = await browser.newContext({ baseURL })
  try {
    const restored = await fresh.newPage()
    restored.on('pageerror', error => errors.push(error.message))
    await importFile(restored, path)
    await expect(floorSelect(restored)).toHaveValue(outside.id)
    await restored.getByRole('button', { name: '进入 灯塔入口', exact: true }).click()
    await expect(floorSelect(restored)).toHaveValue(insideId)
    await keyboardWorkspaceSaved(restored)
    await restored.getByRole('button', { name: '向下扩格', exact: true }).click()
    await keyboardWorkspaceSaved(restored)
    await reloadSaved(restored)
    await keyboardWorkspaceSaved(restored)
    const updated = await keyboardProjectBackup(restored, info.outputPath('linked-restored.sceneweave'))
    expect(updated.document.floors[insideId].boundsMm.height).toBe(gridMm * 32)
    expect(updated.document.mapLayout).toEqual(linked.document.mapLayout)
    const assetPath = Object.keys(linked.hashes).find(key => key.startsWith('assets/'))!
    expect(updated.hashes[assetPath]).toBe(linked.hashes[assetPath])
  } finally { await fresh.close() }
  expect(errors).toEqual([])
})

test('publishes a ship blueprint and restores the edited and still unopened ships from one file', async ({ page, browser, baseURL }, info) => {
  test.setTimeout(150_000)
  await createKeyboardProject(page, '港口与两艘商船')
  await placeKeyboardLamp(page)
  await placeKeyboardLamp(page, { x: 12, y: 8 })
  const original = await keyboardProjectBackup(page, info.outputPath('ships-starting.sceneweave'))
  const outside = Object.values(original.document.floors)[0]
  const firstMarker = Object.values(original.document.props).find(prop => prop.positionMm.x === 4000)!.id
  const secondMarker = Object.values(original.document.props).find(prop => prop.positionMm.x === 12000)!.id
  let list = await maps(page)
  await list.getByLabel('新地图名称', { exact: true }).fill('商船甲板')
  await list.getByRole('button', { name: '新建地图', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  const deckId = await floorSelect(page).inputValue()
  list = await maps(page)
  await openDetailsBySummary(list, /^地点与楼层$/)
  await list.getByLabel('地点名称', { exact: true }).fill('商船')
  await list.getByRole('button', { name: '将当前地图设为地点', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  await list.getByLabel('新地图名称', { exact: true }).fill('商船货舱')
  await list.getByRole('button', { name: '新建楼层', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  const holdId = await floorSelect(page).inputValue()
  await placeKeyboardLamp(page)
  list = await maps(page)
  await openDetailsBySummary(list, /^地点与楼层$/)
  await list.getByRole('button', { name: '当前层前移', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  await list.getByLabel('叠看楼层', { exact: true }).selectOption(deckId)
  await expect(page.getByTestId('map-reference')).toBeVisible()
  await list.getByRole('button', { name: '点选两层落点对齐', exact: true }).click()
  await clickKeyboardWorldPoint(page, { x: 7000, y: 8000 }, outside.boundsMm)
  await expect(floorSelect(page)).toHaveValue(deckId)
  await keyboardWorkspaceSaved(page)
  await clickKeyboardWorldPoint(page, { x: 6200, y: 7200 }, outside.boundsMm)
  await expect(floorSelect(page)).toHaveValue(holdId)
  await keyboardWorkspaceSaved(page)
  list = await maps(page)
  const target = page.getByLabel('材质场景主持人预览', { exact: true })
  const canvas = await target.boundingBox()
  if (!canvas) throw new Error('Expected the rendered hold canvas.')
  await list.getByRole('button', { name: '商船甲板', exact: true }).dragTo(target, {
    targetPosition: { x: canvas.width * .42, y: canvas.height * .68 },
  })
  await expect(floorSelect(page)).toHaveValue(deckId)
  await keyboardWorkspaceSaved(page)
  await clickKeyboardWorldPoint(page, { x: 10000, y: 14000 }, outside.boundsMm)
  await keyboardWorkspaceSaved(page)
  list = await maps(page)
  await openDetailsBySummary(list, /^基准与实例$/)
  await list.getByRole('button', { name: '另存为新基准', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  await list.getByRole('button', { name: outside.name, exact: true }).click()
  await keyboardWorkspaceSaved(page)

  for (const [marker, name] of [[firstMarker, '逐潮号'], [secondMarker, '白鹭号']]) {
    await selectKeyboardProp(page, marker)
    list = await maps(page)
    await openDetailsBySummary(list, /^基准与实例$/)
    await list.getByLabel('基准图', { exact: true }).selectOption({ label: '商船' })
    await list.getByRole('combobox', { name: '抵达楼层', exact: true }).selectOption(holdId)
    await list.getByLabel('实例名称', { exact: true }).fill(name)
    await list.getByRole('button', { name: '为选中入口采用基准', exact: true }).click()
    await keyboardWorkspaceSaved(page)
  }
  await page.getByRole('button', { name: '进入 逐潮号', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  const firstHold = await floorSelect(page).inputValue()
  expect(firstHold).not.toBe(holdId)
  await page.getByRole('button', { name: '向下扩格', exact: true }).click()
  await keyboardWorkspaceSaved(page)
  const path = info.outputPath('two-ships.sceneweave')
  const first = await keyboardProjectBackup(page, path)
  const instances = Object.values(first.document.mapLayout!.instances!)
  const firstShip = instances.find(instance => instance.name === '逐潮号')!
  const secondShip = instances.find(instance => instance.name === '白鹭号')!
  const base = Object.values(first.document.mapLayout!.bases!)[0].versions[0]
  expect(base.levels[0].sourceFloorId).toBe(holdId)
  expect(base.levels[0].offsetMm.x).toBeLessThan(-500)
  expect(base.levels[0].offsetMm.y).toBeLessThan(-500)
  expect(firstShip.levels?.[holdId].floorId).toBe(firstHold)
  expect(secondShip.levels).toBeUndefined()
  const expandedHeight = first.document.floors[firstHold].boundsMm.height
  expect(expandedHeight).toBe(outside.mapGrid!.sizeMm * 32)
  expect(Object.values(first.document.props).some(prop => prop.floorId === firstHold)).toBe(true)
  expect(Object.values(first.document.mapLayout!.links).some(link => link.from.floorId === firstHold && link.name === '通往商船甲板')).toBe(true)

  const fresh = await browser.newContext({ baseURL })
  try {
    const restored = await fresh.newPage()
    await importFile(restored, path)
    await restored.getByRole('button', { name: '进入 逐潮号', exact: true }).click()
    await expect(floorSelect(restored)).toHaveValue(firstHold)
    await keyboardWorkspaceSaved(restored)
    await (await mapViewOptions(restored)).getByRole('button', { name: '返回入口', exact: true }).click()
    await keyboardWorkspaceSaved(restored)
    await restored.getByRole('button', { name: '进入 白鹭号', exact: true }).click()
    await keyboardWorkspaceSaved(restored)
    const secondHold = await floorSelect(restored).inputValue()
    expect(secondHold).not.toBe(firstHold)
    await restored.getByRole('button', { name: '向右扩格', exact: true }).click()
    await keyboardWorkspaceSaved(restored)
    await reloadSaved(restored)
    await keyboardWorkspaceSaved(restored)
    const result = await keyboardProjectBackup(restored, info.outputPath('two-ships-restored.sceneweave'))
    expect(result.document.mapLayout!.instances![secondShip.id].levels?.[holdId].floorId).toBe(secondHold)
    expect(result.document.floors[secondHold].boundsMm).toMatchObject({ width: expandedHeight, height: outside.boundsMm.height })
    expect(result.document.floors[firstHold].boundsMm.height).toBe(expandedHeight)
    expect(Object.values(result.document.props).some(prop => prop.floorId === secondHold)).toBe(true)
    const assets = (hashes: Record<string, string>) => Object.fromEntries(Object.entries(hashes).filter(([name]) => name.startsWith('assets/')))
    expect(assets(result.hashes)).toEqual(assets(first.hashes))
  } finally { await fresh.close() }
})
