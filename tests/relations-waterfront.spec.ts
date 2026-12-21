import { expect, test, type Locator, type Page } from '@playwright/test'
import { createBlankWorld, filterWorldForAudience, type PointMm, type RoomV2, type TerrainAreaV2, type WallV2, type WorldDocumentV2 } from '../src/v2/core/index.js'
import { exportProjectArchiveV2 } from '../src/v2/storage/project-archive.js'
import { chooseMapTool, openBlueprint, openStudioPanel, useSidebarLayout } from './home-actions'

useSidebarLayout()

const mapSize = { widthMm: 20_000, heightMm: 16_000 }
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const canvas = (page: Page) => page.getByLabel('编辑战术地图', { exact: true })
const roomPanel = (page: Page) => page.getByRole('region', { name: '所选房间', exact: true })
const waterPanel = (page: Page) => page.getByRole('region', { name: '所选水域', exact: true })

async function blueprint(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const data = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  return data
}

async function openProject(page: Page, doc: WorldDocumentV2) {
  await page.goto('./')
  await page.locator('input[type=file][accept*=".zip"]').setInputFiles({ name: `${doc.name}.sceneweave2.zip`,
    mimeType: 'application/zip', buffer: Buffer.from(exportProjectArchiveV2(doc)) })
  await expect(canvas(page)).toBeVisible()
  await chooseMapTool(page, '选择')
  await button(page, '适应画布').click()
}

async function clickPoint(page: Page, point: PointMm) {
  const box = (await canvas(page).boundingBox())!
  const scale = Math.min((box.width - 56) / mapSize.widthMm, (box.height - 56) / mapSize.heightMm, .26)
  await page.mouse.click(Math.round(box.x + box.width / 2 + (point.x - mapSize.widthMm / 2) * scale),
    Math.round(box.y + box.height / 2 + (point.y - mapSize.heightMm / 2) * scale))
}

async function selectAt(page: Page, point: PointMm, panel: Locator) {
  await expect(async () => {
    await clickPoint(page, point)
    await expect(panel).toBeVisible({ timeout: 500 })
  }).toPass({ timeout: 5000 })
}

async function setRelations(page: Page, enabled: boolean) {
  const toggle = page.getByRole('checkbox', { name: '智能空间联动与万物融合', exact: true })
  if (!(await toggle.isVisible())) await openStudioPanel(page, '场景')
  await toggle.setChecked(enabled)
  await expect(toggle).toBeChecked({ checked: enabled })
  if (await button(page, '属性').getAttribute('aria-expanded') !== 'true') await button(page, '属性').click()
}

function rect(x: number, y: number, right: number, bottom: number): PointMm[] {
  return [{ x, y }, { x: right, y }, { x: right, y: bottom }, { x, y: bottom }]
}

function waterfrontFixture(): WorldDocumentV2 {
  const doc = createBlankWorld({ theme: 'indoor', name: '固化水域与桩台组合回归', ...mapSize })
  doc.relations = { enabled: true }
  const room: RoomV2 = { id: 'dock-room', floorId: doc.floors[0].id, name: '临水仓房', purpose: 'house', visibility: 'public',
    floorMaterial: 'wood-floor', elevationMm: 950, polygonMm: rect(4000, 2500, 7000, 5500) }
  const wall: WallV2 = { id: 'dock-room-wall', floorId: doc.floors[0].id, roomIds: [room.id], startMm: { x: 7000, y: 2500 }, endMm: { x: 7000, y: 5500 },
    elevationMm: 950, heightMm: 2600, thicknessMm: 180, style: 'timber-cabin', blocksMovement: true, blocksSight: true,
    openings: [{ id: 'dock-room-door', wallId: 'dock-room-wall', kind: 'door', centerOffsetMm: 1500, heightMm: 2100, widthMm: 1100,
      sillMm: 0, state: 'open', locked: false, secret: false, revealed: true }] }
  const water = (id: string, polygonMm: PointMm[]): TerrainAreaV2 => ({ id, kind: 'water', floorId: doc.floors[0].id, visibility: 'public', priority: 1,
    material: 'water-stream', elevationMm: -700, polygonMm,
    fluid: { liquid: 'water', mode: 'still', bank: 'rock', surfaceElevationMm: 100 } })
  doc.rooms.push(room)
  doc.walls.push(wall)
  doc.terrainAreas.push(water('bay-west', rect(5000, 1500, 10000, 12000)), water('bay-east', rect(10000, 1500, 13500, 6000)))
  return doc
}

function waterfrontGeometry(doc: WorldDocumentV2, audience: 'gm' | 'player' = 'gm') {
  const relations = filterWorldForAudience(doc, audience).derivedRelations
  return { regions: relations?.waterRegions ?? [], piers: relations?.waterfronts ?? [] }
}

test('keeps merged water and waterfront supports through a disabled switch, reopen, release, and re-enable', async ({ page }) => {
  const doc = waterfrontFixture()
  const baseline = waterfrontGeometry(doc)
  expect(baseline.regions.map(region => region.sourceIds)).toEqual([['bay-east', 'bay-west']])
  expect(baseline.piers.map(pier => pier.roomId)).toEqual(['dock-room'])
  expect(baseline.piers[0].supports.length).toBeGreaterThan(0)
  expect(baseline.piers[0].platforms.length).toBeGreaterThan(0)

  await openProject(page, doc)
  await selectAt(page, { x: 4500, y: 4000 }, roomPanel(page))
  await roomPanel(page).getByRole('button', { name: '固化水域与桩台组合', exact: true }).click()
  const baked = await blueprint(page)
  const groupId = baked.rooms[0].bakedWaterGroup
  expect(groupId).toBeTruthy()
  expect(baked.rooms).toEqual(doc.rooms.map(room => ({ ...room, bakedWaterGroup: groupId })))
  expect(baked.terrainAreas).toEqual(doc.terrainAreas.map(area => area.kind === 'water' ? { ...area, bakedWaterGroup: groupId } : area))
  expect(waterfrontGeometry(baked)).toEqual(baseline)

  await setRelations(page, false)
  await expect(roomPanel(page).getByRole('button', { name: '解除水域与桩台组合', exact: true })).toBeVisible()
  await expect(page.locator('.sw-save-status')).toHaveAttribute('data-saved', 'true')

  await page.reload()
  await page.locator('.sw-project-row').filter({ hasText: doc.name }).getByRole('button', { name: '继续编辑' }).click()
  await expect(canvas(page)).toBeVisible()
  await chooseMapTool(page, '选择')
  await button(page, '适应画布').click()
  await selectAt(page, { x: 8500, y: 2000 }, waterPanel(page))
  const reopened = await blueprint(page)
  expect(reopened.relations?.enabled).toBe(false)
  expect(reopened.rooms).toEqual(baked.rooms)
  expect(reopened.terrainAreas).toEqual(baked.terrainAreas)
  expect(waterfrontGeometry(reopened)).toEqual(baseline)
  expect(waterfrontGeometry(reopened, 'player')).toEqual(baseline)

  await waterPanel(page).getByRole('button', { name: '解除水域与桩台组合', exact: true }).click()
  const released = await blueprint(page)
  expect(released.rooms).toEqual(doc.rooms)
  expect(released.walls).toEqual(doc.walls)
  expect(released.terrainAreas).toEqual(doc.terrainAreas)
  expect(waterfrontGeometry(released)).toEqual({ regions: [], piers: [] })

  await setRelations(page, true)
  await expect(waterPanel(page).getByRole('button', { name: '固化水域与桩台组合', exact: true })).toBeVisible()
  expect(waterfrontGeometry(await blueprint(page))).toEqual(baseline)
})
