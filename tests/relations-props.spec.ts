import { expect, test, type Locator, type Page } from '@playwright/test'
import { createBlankWorld, filterWorldForAudience, joinedPropIds, WorldStore,
  type PointMm, type PropV2, type WorldDocumentV2 } from '../src/v2/core/index.js'
import { exportProjectArchiveV2 } from '../src/v2/storage/project-archive.js'
import { allowLongThreeSequence, chooseMapTool, expectThreeReady, openBlueprint, openStudioPanel, useSidebarLayout } from './home-actions'

useSidebarLayout()

const mapSize = { widthMm: 20_000, heightMm: 16_000 }
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const canvas = (page: Page) => page.getByLabel('编辑战术地图', { exact: true })
const propPanel = (page: Page) => page.getByRole('region', { name: '所选物件', exact: true })
const counterIds = ['left', 'middle', 'right']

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

async function selectProp(page: Page, prop: Pick<PropV2, 'name' | 'positionMm'>) {
  await expect(async () => {
    await clickPoint(page, prop.positionMm)
    await expect(propPanel(page).getByLabel('物件名称')).toHaveValue(prop.name, { timeout: 500 })
  }).toPass({ timeout: 5000 })
}

async function editNumber(field: Locator, value: string) {
  await field.fill(value)
  await field.press('Enter')
}

async function setRelations(page: Page, enabled: boolean) {
  const toggle = page.getByRole('checkbox', { name: '智能空间联动与万物融合', exact: true })
  if (!(await toggle.isVisible())) await openStudioPanel(page, '场景')
  await toggle.setChecked(enabled)
  await expect(toggle).toBeChecked({ checked: enabled })
  if (await button(page, '属性').getAttribute('aria-expanded') !== 'true') await button(page, '属性').click()
}

async function reopenProject(page: Page, name: string) {
  await expect(page.locator('.sw-save-status')).toHaveAttribute('data-saved', 'true')
  await page.reload()
  await page.locator('.sw-project-row').filter({ hasText: name }).getByRole('button', { name: '继续编辑' }).click()
  await expect(canvas(page)).toBeVisible()
  await chooseMapTool(page, '选择')
  await button(page, '适应画布').click()
}

function authoredLamp(doc: WorldDocumentV2) {
  return doc.props.find(prop => prop.id === 'lamp-fixture')!
}

function effectiveLamp(doc: WorldDocumentV2) {
  return filterWorldForAudience(doc, 'gm').props.find(prop => prop.id === 'lamp-fixture')!
}

test('a wall lamp uses source dimensions, stops emitting and restores its fixed pose through undo and reopen', async ({ page }) => {
  allowLongThreeSequence(page, 5)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (/WebGLProgram|GL_INVALID|Shader Error|feedback loop/i.test(message.text())) errors.push(message.text())
  })
  const initial = createBlankWorld({ theme: 'indoor', name: '挂灯回归', ...mapSize })
  const store = new WorldStore(initial), floorId = initial.floors[0].id
  const wallId = store.addWall({ floorId, startMm: { x: 2800, y: 5000 }, endMm: { x: 11_500, y: 5000 }, heightMm: 2800 })
  expect(wallId).toBeTruthy()
  expect(store.addProp({ id: 'lamp-fixture', floorId, category: 'generic', moduleKind: 'lamp', name: '试挂路灯', layer: 'object',
    positionMm: { x: 6600, y: 5440 }, rotationDeg: 30, elevationMm: 0, visibility: 'public',
    sizeMm: { width: 500, depth: 380, height: 2400 } })).toBeTruthy()
  expect(store.setWorldRelations({ enabled: true })).toBe(true)
  store.setEnvironment({ timeOfDay: 'dusk' })
  const before = store.getSnapshot(), derived = effectiveLamp(before)
  expect(derived.mount).toMatchObject({ kind: 'wall', hostId: wallId })
  await openProject(page, before)
  await selectProp(page, derived)

  const height = propPanel(page).getByRole('spinbutton', { name: /高 H/ })
  await expect(height).toHaveValue('2.4')
  await editNumber(height, '2.8')
  expect(authoredLamp(await blueprint(page)).sizeMm.height).toBe(2800)
  await button(page, '固定当前挂点与造型').click()
  await expect(button(page, '恢复自动挂接')).toBeVisible()
  const fixed = await blueprint(page)
  expect(authoredLamp(fixed)).toMatchObject({ pinnedMount: 'wall', autoMount: false,
    positionMm: derived.positionMm, sizeMm: derived.sizeMm, mountSource: { sizeMm: { height: 2800 } } })
  await expect(height).toHaveValue(String(derived.sizeMm.height / 1000))
  await button(page, '撤销').click()
  await expect(button(page, '固定当前挂点与造型')).toBeVisible()
  await expect(height).toHaveValue('2.8')
  await button(page, '重做').click()
  await expect(button(page, '恢复自动挂接')).toBeVisible()
  await reopenProject(page, before.name)
  await selectProp(page, authoredLamp(fixed))
  await button(page, '恢复自动挂接').click()
  await expect(button(page, '固定当前挂点与造型')).toBeVisible()
  await expect(height).toHaveValue('2.8')
  const restored = await blueprint(page)
  expect(authoredLamp(restored)).toMatchObject({ autoMount: true, positionMm: authoredLamp(before).positionMm,
    sizeMm: { height: 2800 }, elevationMm: 0, rotationDeg: 30 })
  expect(authoredLamp(restored).pinnedMount).toBeUndefined()
  expect(authoredLamp(restored).mountSource).toBeUndefined()

  await button(page, '联动分屏').click()
  await expectThreeReady(page)
  const liveLights = () => page.evaluate(() => window.__sceneweave3dMetrics?.()?.effects?.activeLocalLights)
  await expect.poll(liveLights).toBe(1)
  await propPanel(page).getByText('高级属性', { exact: true }).click()
  const glow = propPanel(page).getByRole('checkbox', { name: '启用自发光', exact: true })
  await expect(glow).toBeChecked()
  await glow.uncheck()
  await expect.poll(liveLights).toBe(0)
  expect(authoredLamp(await blueprint(page)).glow).toBeNull()
  await button(page, '撤销').click()
  await expect(glow).toBeChecked()
  await expect.poll(liveLights).toBe(1)
  expect(errors).toEqual([])
})

function counterFixture(name: string) {
  const doc = createBlankWorld({ theme: 'indoor', name, ...mapSize })
  doc.relations = { enabled: true }
  const floorId = doc.floors[0].id
  for (const [id, x, name] of [['left', 5000, '左段吧台'], ['middle', 6900, '中段吧台'], ['right', 8800, '右段吧台']] as const) {
    doc.props.push({ id, floorId, category: 'generic', moduleKind: 'counter', name, layer: 'object', visibility: 'public',
      positionMm: { x, y: 8000 }, rotationDeg: 0, elevationMm: 0, sizeMm: { width: 1500, depth: 600, height: 1040 } })
  }
  return doc
}

function leftCounterSeam(doc: WorldDocumentV2) {
  const view = filterWorldForAudience(doc, 'gm')
  expect(joinedPropIds(view, 'left')).toEqual(counterIds)
  const seam = view.props[0].joint!.ends.end!.polygonMm!
  return { name: view.props[0].name, positionMm: {
    x: Math.round(seam.reduce((sum, point) => sum + point.x, 0) / seam.length),
    y: Math.round(seam.reduce((sum, point) => sum + point.y, 0) / seam.length),
  } }
}

test('selects a connected counter chain from its seam and rotates the independent source pieces in one edit', async ({ page }) => {
  const doc = counterFixture('吧台拼接回归')
  await openProject(page, doc)
  await selectProp(page, leftCounterSeam(doc))
  await button(page, '选中整组拼接物件').click()
  const group = page.getByRole('region', { name: '多选批量编辑', exact: true })
  await expect(group.getByRole('heading', { name: '已选中 3 个对象' })).toBeVisible()
  await group.getByText('已选对象清单（3）', { exact: true }).click()
  for (const name of ['左段吧台', '中段吧台', '右段吧台']) await expect(group.getByText(name, { exact: true })).toBeVisible()
  await group.getByRole('button', { name: '旋转 90°', exact: true }).click()
  const rotated = await blueprint(page)
  expect(rotated.props.map(prop => prop.rotationDeg)).toEqual([90, 90, 90])
  expect(rotated.props[0].positionMm).not.toEqual(doc.props[0].positionMm)
  expect(joinedPropIds(filterWorldForAudience(rotated, 'gm'), 'left')).toEqual(counterIds)
  await button(page, '撤销').click()
  expect((await blueprint(page)).props).toEqual(doc.props)

  await chooseMapTool(page, '物件')
  const catalog = page.getByRole('region', { name: '物件目录' })
  await catalog.getByRole('searchbox', { name: '搜索物件' }).fill('吧台')
  await catalog.getByRole('button', { name: '吧台', exact: true }).click()
  await clickPoint(page, { x: 13_000, y: 10_000 })
  await expect(page.locator('.sw-map-counts')).toContainText('物件 4')
  const next = await blueprint(page)
  expect(next.props.at(-1)).toMatchObject({ name: '吧台', moduleKind: 'counter', category: 'generic' })
})

test('keeps a baked counter chain through a disabled relation switch, reopen, release, and re-enable', async ({ page }) => {
  const doc = counterFixture('固化拼接组合回归')
  const seam = leftCounterSeam(doc)

  await openProject(page, doc)
  await selectProp(page, seam)
  await button(page, '固化拼接组合').click()
  const baked = await blueprint(page)
  const groupId = baked.props[0].bakedJoinGroup
  expect(groupId).toBeTruthy()
  expect(baked.props).toEqual(doc.props.map(prop => ({ ...prop, bakedJoinGroup: groupId })))

  await setRelations(page, false)
  await expect(button(page, '选中整组拼接物件')).toBeVisible()
  await reopenProject(page, doc.name)
  await selectProp(page, seam)
  await expect(button(page, '解除拼接组合')).toBeVisible()
  const reopened = await blueprint(page)
  expect(reopened.relations?.enabled).toBe(false)
  expect(reopened.props).toEqual(baked.props)
  expect(joinedPropIds(filterWorldForAudience(reopened, 'gm'), 'left')).toEqual(counterIds)
  expect(joinedPropIds(filterWorldForAudience(reopened, 'player'), 'left')).toEqual(counterIds)

  await button(page, '解除拼接组合').click()
  const released = await blueprint(page)
  expect(released.props).toEqual(doc.props)
  expect(joinedPropIds(filterWorldForAudience(released, 'gm'), 'left')).toEqual(['left'])

  await setRelations(page, true)
  await expect(button(page, '固化拼接组合')).toBeVisible()
  const restored = await blueprint(page)
  expect(joinedPropIds(filterWorldForAudience(restored, 'gm'), 'left')).toEqual(counterIds)
})

test('pins stone-wall vegetation and restores the authored plant and automatic growth', async ({ page }) => {
  const doc = createBlankWorld({ theme: 'outdoor', name: '攀附造型回归', ...mapSize })
  doc.relations = { enabled: true }
  const floorId = doc.floors[0].id
  doc.walls.push({ id: 'stone-wall', floorId, roomIds: [], style: 'ruins-stone',
    startMm: { x: 1800, y: 4000 }, endMm: { x: 12500, y: 4000 }, elevationMm: 0, thicknessMm: 200,
    heightMm: 2700, openings: [], blocksSight: true, blocksMovement: true })
  const plant: PropV2 = { id: 'grass-fixture', floorId, name: '墙脚草丛', category: 'grass-tuft', layer: 'ground',
    visibility: 'public', positionMm: { x: 5000, y: 4140 }, rotationDeg: 0, elevationMm: 0,
    sizeMm: { width: 360, depth: 220, height: 135 } }
  doc.props.push(plant)
  const [growth] = filterWorldForAudience(doc, 'gm').props
  expect(growth).toMatchObject({ growth: 'moss', positionMm: { x: 5000, y: 4164 } })

  await openProject(page, doc)
  await selectProp(page, growth)
  await button(page, '固定攀附造型').click()
  await expect(button(page, '恢复自动攀附')).toBeVisible()
  const [fixed] = (await blueprint(page)).props
  expect(fixed).toMatchObject({ id: plant.id, pinnedGrowth: 'moss', autoVegetation: false,
    positionMm: growth.positionMm, sizeMm: growth.sizeMm, mountSource: { sizeMm: plant.sizeMm } })

  await button(page, '恢复自动攀附').click()
  await expect(button(page, '固定攀附造型')).toBeVisible()
  const restored = await blueprint(page)
  expect(restored.props).toEqual([{ ...plant, autoVegetation: true }])
  expect(filterWorldForAudience(restored, 'gm').props[0]).toEqual({ ...growth, autoVegetation: true })
})
