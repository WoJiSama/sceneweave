import { readFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { createBlankWorld, WorldStore, type RenderFeatures, type RenderPresetId } from '../src/v2/core/index.js'
import { exportProjectArchiveV2 } from '../src/v2/storage/project-archive.js'
import { allowLongThreeSequence, expectThreeReady, openStudioPanel, useSidebarLayout } from './home-actions'

useSidebarLayout()

const label = { clay: '结构白模', draft: '极速编辑', balanced: '流畅模式', high: '高画质' }
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const presets = (page: Page) => page.getByRole('group', { name: '3D 画质档位', exact: true })
const current = (page: Page) => page.evaluate(() => window.__sceneweave3dMetrics?.())
const rectangle = (x: number, y: number, w: number, h: number) => [
  { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h },
]

const runtimeErrors = new WeakMap<Page, string[]>()

test.beforeEach(({ page }) => {
  const errors: string[] = []
  runtimeErrors.set(page, errors)
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (/shader error|WebGL.*(?:INVALID_|context lost)|program not valid|VALIDATE_STATUS.*false/i.test(message.text())) {
      errors.push(message.text().slice(0, 1200))
    }
  })
})
test.afterEach(({ page }) => { expect(runtimeErrors.get(page)).toEqual([]) })

async function openProfileFixture(page: Page, crossFloor = false) {
  const store = new WorldStore(createBlankWorld({ theme: 'outdoor', widthMm: 16_000, heightMm: 12_000 }))
  const floorId = store.getSnapshot().floors[0].id
  const maskFloor = crossFloor ? store.addFloor({ name: '观察平台', elevationMm: 5200 })! : floorId
  if (crossFloor) {
    expect(store.addTerrainArea({ floorId: maskFloor, kind: 'ground', polygonMm: rectangle(8800, 5000, 5200, 5200),
      material: 'ground-rock', elevationMm: 5200, priority: 0, visibility: 'public' })).toBeTruthy()
  }
  expect(store.addRoom({ floorId, polygonMm: rectangle(1300, 1800, 5200, 4100) })).toBeTruthy()
  expect(store.addRoom({ floorId: maskFloor, polygonMm: rectangle(9400, 5400, 2900, 3500), visibility: 'gm' })).toBeTruthy()
  expect(store.addPrivacyMask({ floorId: maskFloor, polygonMm: rectangle(8800, 5000, 4400, 4700),
    preservePublicRooms: false })).toBeTruthy()
  for (const [x, y, propFloor, visibility] of [[3800, 7800, floorId, 'public'], [10_350, 6900, maskFloor, 'gm']] as const) {
    expect(store.addProp({ floorId: propFloor, name: visibility === 'public' ? '公开石块' : '秘密石块', category: 'boulder',
      visibility, positionMm: { x, y }, sizeMm: { width: 800, depth: 650, height: 750 }, rotationDeg: 0,
      elevationMm: propFloor === floorId ? 0 : 5200, layer: 'object', volumeKind: 'box' })).toBeTruthy()
  }
  expect(store.addLight({ floorId: maskFloor, positionMm: { x: 10_350, y: 6900 }, elevationMm: 6600,
    color: '#55ff22', radiusMm: 3000, intensity: 2, visibility: 'gm', airborne: true })).toBeTruthy()
  expect(store.addTerrainArea({ floorId, kind: 'water', polygonMm: rectangle(1000, 9250, 14_000, 2000),
    material: 'water-stream', elevationMm: -400, priority: 1, visibility: 'public' })).toBeTruthy()
  expect(store.addEnclosure({ floorId, centerMm: { x: 5400, y: 8100 }, baseElevationMm: 0, rotationDeg: 0,
    visibility: 'public', shape: { kind: 'dome', radiusMm: 2200, heightMm: 2700 }, frame: 'ribbed', sealMedium: true })).toBeTruthy()
  store.setEnvironment({ timeOfDay: 'noon', weather: 'clear', globalWaterLevelMm: -600, landscape: { baseFloorId: floorId } })
  const viewpoint = store.addCameraViewpoint({ name: '回归机位', floorId, visibility: 'public', roofMode: 'exterior',
    composition: crossFloor ? 'world' : 'single', verticalFovDeg: 52,
    positionMm: { x: 13_200, y: 10_800, elevationMm: 5700 }, targetMm: { x: 6500, y: 6500, elevationMm: 1700 } })!
  store.setOpening3D({ kind: 'viewpoint', viewpointId: viewpoint })
  await page.goto('./')
  await page.locator('input[type=file][accept*=".zip"]').setInputFiles({
    name: '画质检查.sceneweave2.zip', mimeType: 'application/zip', buffer: Buffer.from(exportProjectArchiveV2(store.getSnapshot())),
  })
  await expect(page.getByLabel('编辑战术地图', { exact: true })).toBeVisible()
  await openStudioPanel(page, '场景')
  await button(page, '3D 沙盘').click()
  await expectThreeReady(page)
}

async function selectPreset(page: Page, preset: RenderPresetId) {
  const settings = presets(page)
  if (await settings.isVisible()) {
    await settings.getByRole('button', { name: label[preset], exact: true }).click()
  } else {
    const rail = page.getByRole('group', { name: '视口3D 画质档位', exact: true })
    if (!(await rail.isVisible())) await button(page, '展开视口画质').click()
    await rail.getByRole('button', { name: '视口' + label[preset], exact: true }).click()
  }
  await expect.poll(async () => (await current(page))?.effects?.preset, { timeout: 60_000 }).toBe(preset)
}

async function expectFeatures(page: Page, features: Partial<RenderFeatures>) {
  await expect.poll(async () => (await current(page))?.effects?.features, { timeout: 60_000 }).toMatchObject(features)
}

async function report(page: Page, name: string) {
  const { preset, features, directForward, shadowBytes, targetBytes, pendingResources, profileTiming, transmissionAllowed,
    performance, passes } = (await current(page))!.effects!
  const summary = { preset, features, directForward, shadowBytes, targetBytes, pendingResources, profileTiming,
    transmissionAllowed, installations: performance!.installations, passes }
  await test.info().attach(name, { contentType: 'application/json', body: JSON.stringify(summary, null, 2) })
  console.log(name, JSON.stringify(summary))
  return summary
}

test('switches four profiles and individual passes without reinstalling the view', async ({ page }) => {
  allowLongThreeSequence(page, 10)
  await openProfileFixture(page)
  await expect.poll(async () => (await current(page))?.effects?.preset).toBe('balanced')
  await expect(page.getByRole('checkbox', { name: '自动稳帧', exact: true })).not.toBeChecked()
  const initial = (await current(page))!
  const canvas = await page.locator('.sw-three-host canvas').elementHandle()
  expect(canvas).toBeTruthy()

  await selectPreset(page, 'draft')
  await expectFeatures(page, { motion: 'off', shadows: 'off', localLights: 'off', worldMedium: 'simple', waterOptics: 'flat' })
  const draft = await report(page, 'draft-direct')
  expect(draft).toMatchObject({
    directForward: true, shadowBytes: 0, targetBytes: 0, transmissionAllowed: false,
    passes: { shadow: { calls: 0 }, reflection: { calls: 0 }, refraction: { calls: 0 }, transparent: { calls: 0 }, composite: { calls: 0 } },
  })
  expect(draft.pendingResources).toBeGreaterThanOrEqual(0)
  expect(draft.profileTiming?.responseMs).toBeGreaterThanOrEqual(0)
  expect(draft.profileTiming?.firstFrameMs).toBeGreaterThanOrEqual(0)

  await page.locator('summary[aria-label="自定义开关"]').click()
  const medium = page.getByRole('combobox', { name: '空间介质', exact: true })
  await medium.selectOption('full')
  await expectFeatures(page, { worldMedium: 'full' })
  await expect.poll(async () => (await current(page))?.effects?.directForward, { timeout: 60_000 }).toBe(false)
  expect((await report(page, 'draft-full-medium')).targetBytes).toBeGreaterThan(0)
  await medium.selectOption('off')
  await expectFeatures(page, { worldMedium: 'off' })
  await expect.poll(async () => (await current(page))?.effects?.targetBytes).toBe(0)
  await medium.selectOption('simple')
  await expectFeatures(page, { worldMedium: 'simple' })

  const grading = page.getByRole('checkbox', { name: '调色', exact: true })
  await grading.check()
  await expectFeatures(page, { postFx: { ao: false, volumetrics: false, bloom: false, dof: false, colorGrading: true } })
  await expect.poll(async () => (await current(page))?.effects?.directForward).toBe(false)
  await button(page, '恢复预设默认').click()
  await expect.poll(async () => (await current(page))?.effects?.targetBytes).toBe(0)

  await selectPreset(page, 'balanced')
  await expectFeatures(page, { motion: 'reduced', shadows: 'low', worldMedium: 'simple' })
  await button(page, '暂停动效').click()
  await expectFeatures(page, { motion: 'off' })
  await button(page, '播放动效').click()
  await expectFeatures(page, { motion: 'reduced' })

  await selectPreset(page, 'high')
  await expectFeatures(page, { shadows: 'high', motion: 'full', worldMedium: 'full' })
  await expect.poll(async () => (await current(page))?.effects?.pendingResources, { timeout: 60_000 }).toBe(0)
  const high = await report(page, 'high-composed')
  expect(high.directForward).toBe(false)
  expect(high.shadowBytes).toBeGreaterThan(0)
  expect(high.targetBytes).toBeGreaterThan(0)
  expect(high.profileTiming?.completeMs).toBeGreaterThanOrEqual(high.profileTiming?.firstFrameMs ?? 0)
  await selectPreset(page, 'clay')
  await expectFeatures(page, { clay: true, motion: 'off', worldMedium: 'off' })
  await button(page, '退出白模').click()
  await expect.poll(async () => (await current(page))?.effects?.preset).toBe('high')
  const final = (await current(page))!
  expect(final.effects?.performance?.installations).toBe(initial.effects?.performance?.installations)
  expect(final.azimuth).toBe(initial.azimuth)
  expect(final.propCount).toBe(initial.propCount)
  expect(await canvas!.evaluate(element => element === document.querySelector('.sw-three-host canvas'))).toBe(true)
})

test('cold draft enables individual effects and releases their targets', async ({ page }) => {
  allowLongThreeSequence(page, 10)
  const rockRequests: string[] = []
  page.on('request', request => {
    if (request.url().includes('/assets/materials/rock/')) rockRequests.push(request.url())
  })
  await page.addInitScript(() => localStorage.setItem('sceneweave-v2-render-profile', JSON.stringify({ preset: 'draft' })))
  await openProfileFixture(page)
  const first = (await current(page))!
  expect(first.effects).toMatchObject({ preset: 'draft', directForward: true, targetBytes: 0, shadowBytes: 0, rockPbrGpuBytes: 0 })
  expect(first.grass).toBeUndefined()
  expect(rockRequests).toEqual([])
  await page.locator('summary[aria-label="自定义开关"]').click()
  const choose = (name: string, value: string) => page.getByRole('combobox', { name, exact: true }).selectOption(value)
  for (const [key, name] of [['ao', '环境光遮蔽'], ['volumetrics', '体积光雾'], ['bloom', '辉光'],
    ['dof', '景深'], ['colorGrading', '调色']] as const) {
    const checkbox = page.getByRole('checkbox', { name, exact: true })
    await checkbox.check()
    await expect.poll(async () => (await current(page))?.effects?.targetBytes, { timeout: 40_000 }).toBeGreaterThan(0)
    const enabled = (await current(page))!.effects!
    expect(enabled.features!.postFx).toEqual({ ...first.effects!.features!.postFx, [key]: true })
    expect(enabled.directForward).toBe(false)
    await checkbox.uncheck()
    await expect.poll(async () => (await current(page))?.effects?.targetBytes).toBe(0)
  }
  await choose('阴影', 'low')
  await expect.poll(async () => (await current(page))?.effects?.shadowBytes).toBeGreaterThan(0)
  await choose('阴影', 'off')
  await expect.poll(async () => (await current(page))?.effects?.shadowBytes).toBe(0)
  await choose('局部光', 'low')
  await expectFeatures(page, { localLights: 'low' })
  await choose('水体光学', 'refraction')
  await expectFeatures(page, { waterOptics: 'refraction' })
  await choose('草地', 'reduced')
  await choose('水下装饰', 'full')
  await expect.poll(async () => (await current(page))?.effects?.features?.detail)
    .toMatchObject({ grass: 'reduced', waterDecorations: 'full' })
  await button(page, '恢复预设默认').click()
  await expect.poll(async () => (await current(page))?.effects?.features).toEqual(first.effects!.features)
  const rail = page.locator('.sw-render-quality[data-variant="rail"]')
  await button(page, '展开视口画质').click()
  await button(page, '视口结构白模').click()
  await expectFeatures(page, { clay: true })
  await button(page, '视口退出白模').click()
  await expect(button(page, '视口极速编辑')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(rail.locator('summary')).toBeHidden()
  await expect(button(page, '展开视口画质')).toBeFocused()
  await expect.poll(async () => (await current(page))?.effects?.features).toEqual(first.effects!.features)
  expect((await current(page))?.effects).toMatchObject({
    directForward: true, shadowBytes: 0, targetBytes: 0, performance: { installations: first.effects!.performance!.installations },
  })
})

test('a sibling floor mask suppresses sampling in every player profile', async ({ page }) => {
  allowLongThreeSequence(page, 8)
  await openProfileFixture(page, true)
  await selectPreset(page, 'high')
  await expect.poll(async () => (await current(page))?.worldFloors).toBe(2)
  await expect.poll(async () => (await current(page))?.propCount).toBe(2)
  await button(page, '玩家').click()
  await expectThreeReady(page)
  await expect.poll(async () => (await current(page))?.propCount).toBe(1)
  for (const preset of ['high', 'balanced', 'draft', 'clay'] as const) {
    await selectPreset(page, preset)
    await expect.poll(async () => (await current(page))?.effects, { timeout: 45_000 }).toMatchObject({
      composition: 'world', transmissionAllowed: false, reflectionDraws: 0, aoSamples: 0,
      passes: { reflection: { calls: 0 }, refraction: { calls: 0 } },
    })
    expect((await current(page))?.propCount).toBe(1)
    await report(page, `player-${preset}`)
  }
})

async function readDownload(page: Page, control: Locator) {
  await expect(control).toBeEnabled({ timeout: 60_000 })
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 75_000 }), control.click()])
  return readFile(await download.path())
}

async function readPng(page: Page, control: Locator) {
  const bytes = await readDownload(page, control)
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  expect(bytes.length).toBeGreaterThan(1024)
  return bytes
}

async function exportPlayerFiles(page: Page) {
  await button(page, '导出').click()
  const dialog = page.getByRole('dialog', { name: '导出', exact: true })
  await expect(dialog.getByRole('radio', { name: /玩家视角/ })).toBeChecked()
  await dialog.getByLabel('长边分辨率').selectOption('1024')
  await dialog.getByLabel('渲染引擎').selectOption('ortho')
  await dialog.getByLabel('显示战术网格').uncheck()
  await expect(dialog.getByAltText('玩家版地图')).toBeVisible({ timeout: 75_000 })
  const ortho = await readPng(page, dialog.getByRole('link', { name: '保存 PNG', exact: true }))
  await dialog.getByRole('button', { name: '其他格式', exact: true }).click()
  const format = dialog.getByRole('combobox', { name: '格式', exact: true })
  await format.selectOption('capture')
  const perspective = await readPng(page, dialog.getByRole('button', { name: '导出 3D PNG', exact: true }))

  await format.selectOption('uvtt')
  await expect(dialog.getByLabel('渲染引擎')).toHaveValue('ortho')
  await dialog.getByLabel('仅导出时补齐整格').uncheck()
  const uvttBytes = await readDownload(page, dialog.getByRole('button', { name: '导出 .dd2vtt', exact: true }))
  const uvtt = JSON.parse(uvttBytes.toString('utf8')) as {
    image: string
    lights: unknown[]
    resolution: { map_origin: { x: number; y: number }; map_size: { x: number; y: number } }
    line_of_sight: { x: number; y: number }[][]
  }
  expect(uvtt.image).toMatch(/^iVBORw0KGgo/)
  expect(uvtt.lights).toEqual([])
  expect(uvtt.line_of_sight.length).toBeGreaterThan(0)
  const { map_origin: origin, map_size: size } = uvtt.resolution
  const insidePrivateRoom = ({ x, y }: { x: number; y: number }) => {
    const worldX = (x - origin.x) * 16_000 / size.x
    const worldY = (y - origin.y) * 12_000 / size.y
    return worldX > 9000 && worldX < 13_000 && worldY > 5200 && worldY < 9500
  }
  expect(uvtt.line_of_sight.flat().some(insidePrivateRoom)).toBe(false)

  await format.selectOption('glb')
  const glb = await readDownload(page, dialog.getByRole('button', { name: '导出 .glb', exact: true }))
  expect(glb.toString('ascii', 0, 4)).toBe('glTF')
  expect(glb.readUInt32LE(4)).toBe(2)
  expect(glb.readUInt32LE(8)).toBe(glb.length)
  const gltf = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12))) as {
    meshes: unknown[]
    nodes: { name?: string; matrix?: number[]; translation?: number[] }[]
  }
  expect(gltf.meshes.length).toBeGreaterThan(0)
  expect(gltf.nodes.some(node => node.name === 'player-privacy-mask')).toBe(true)
  const props = gltf.nodes.filter(node => node.name === 'prop')
  expect(props).toHaveLength(1)
  const position = props[0].translation ?? props[0].matrix?.slice(12, 15)
  expect(position).toBeDefined()
  expect(position![0]).toBeCloseTo(3.8)
  expect(position![2]).toBeCloseTo(7.8)

  await format.selectOption('echois')
  const kit = unzipSync(await readDownload(page, dialog.getByRole('button', { name: /WorldKit 发布包/ })))
  const staticModels = Object.keys(kit).filter(key => key.endsWith('-static.glb'))
  expect(staticModels).toHaveLength(1)
  expect(glb.equals(kit[staticModels[0]])).toBe(true)
  const zone = Buffer.from(kit['zone-pack.js']).toString('utf8')
  expect(zone).not.toContain('秘密石块')
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  return { ortho, perspective, uvtt, glb, zone }
}

test('fixed player exports agree across all four editing profiles', async ({ page }) => {
  allowLongThreeSequence(page, 20)
  await openProfileFixture(page)
  await button(page, '玩家').click()
  await expectThreeReady(page)
  await expect.poll(async () => (await current(page))?.propCount).toBe(1)

  await selectPreset(page, 'high')
  const expected = await exportPlayerFiles(page)
  for (const preset of ['balanced', 'draft', 'clay'] as const) {
    await selectPreset(page, preset)
    // Capture instances must ignore the interactive debug URL, even if
    // it was enabled after the editor and its current camera were created.
    if (preset === 'clay') await page.evaluate(() => history.replaceState(history.state, '', '?clay=1'))
    const actual = await exportPlayerFiles(page)
    expect(actual.ortho.equals(expected.ortho), `Orthographic PNG differs after switching to ${preset}`).toBe(true)
    expect(actual.perspective.equals(expected.perspective), `Perspective PNG differs after switching to ${preset}`).toBe(true)
    expect(actual.uvtt, `UVTT differs after switching to ${preset}`).toEqual(expected.uvtt)
    expect(actual.zone, `WorldKit zone differs after switching to ${preset}`).toBe(expected.zone)
    expect(actual.glb.equals(expected.glb), `GLB differs after switching to ${preset}`).toBe(true)
  }
})
