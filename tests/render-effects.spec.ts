import { expect, test, type Page } from '@playwright/test'
import { createBlankWorld, WorldStore } from '../src/v2/core/index.js'
import { allowLongThreeSequence, expectThreeReady, openStudioPanel, useSidebarLayout } from './home-actions'

useSidebarLayout()

const metrics = (page: Page) => page.evaluate(() => window.__sceneweave3dMetrics?.())
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const camera = (page: Page) => page.getByRole('combobox', { name: '取景', exact: true })
const box = (x: number, y: number, w: number, h: number) => [
  { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h },
]

function waterfront(masked: boolean) {
  const doc = createBlankWorld({ theme: 'outdoor', widthMm: 28_000, heightMm: 22_000 })
  const store = new WorldStore(doc)
  const floorId = doc.floors[0].id
  const inn = store.addRoom({ floorId, polygonMm: box(4800, 4600, 8200, 6000) })!
  expect(store.updateBuildingProfile(inn.buildingId, { facadeStyle: 'half-timber',
    attachments: { chimney: true, ivy: 'lush', flowerboxes: true, doorLantern: true, dormers: 'auto' } })).toBe(true)
  const tower = store.addRoundTower({ floorId, centerMm: { x: 15300, y: 8000 }, radiusMm: 2150 })!
  expect(store.updateBuildingProfile(tower.buildingId, { attachments: { towerPennant: true, pennantColor: '#ae3447' } })).toBe(true)
  expect(store.addRoom({ floorId, polygonMm: box(20300, 4500, 5000, 4900), visibility: 'gm' })).toBeTruthy()
  if (masked) expect(store.addPrivacyMask({ floorId, polygonMm: box(19600, 3900, 6600, 8000), preservePublicRooms: false })).toBeTruthy()
  expect(store.addTerrainArea({ floorId, kind: 'water', polygonMm: box(1000, 13000, 26000, 5200),
    material: 'water-stream', elevationMm: -400, priority: 2, visibility: 'public' })).toBeTruthy()
  expect(store.addPath({ floorId, kind: 'road', centerlineMm: [{ x: 9000, y: 10700 }, { x: 9000, y: 21100 }],
    elevationMm: 0, widthMm: 2000, material: 'path-gravel', autoBridge: true, visibility: 'public' })).toBeTruthy()
  for (const [x, visibility] of [[5500, 'public'], [21500, 'gm']] as const) {
    expect(store.addLight({ floorId, positionMm: { x, y: 11100 }, elevationMm: 1800, intensity: 2, radiusMm: 3800,
      color: '#ffd49f', visibility })).toBeTruthy()
  }
  store.setEnvironment({ timeOfDay: 'dusk', weather: 'clear' })
  store.setVisualModule('motion', { props: 0 })
  return store.getSnapshot()
}

async function openWaterfront(page: Page, masked: boolean) {
  const doc = waterfront(masked)
  const requested: string[] = []
  page.on('request', request => {
    if (/\/(?:render-three-[^/?]+\.js|v2\/render\/three\/index\.ts)(\?|$)/.test(request.url())) requested.push(request.url())
  })
  await page.goto('./')
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), button(page, '导入地图 / 工程').click(),
  ])
  await chooser.setFiles({ name: 'waterfront.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)) })
  await expect(page.getByLabel('编辑战术地图', { exact: true })).toBeVisible()
  expect(requested).toEqual([])
  await openStudioPanel(page, '场景')
  await button(page, '3D 沙盘').click()
  await expectThreeReady(page)
  expect(requested.length).toBeGreaterThan(0)
  await button(page, '高画质').click()
  await button(page, '带顶').click()
  await camera(page).selectOption('overview')
}

async function shot(page: Page, id: string) {
  const output = process.env.SCENEWEAVE_EFFECT_SHOTS
  if (!output) return
  console.log(id, JSON.stringify(await metrics(page)))
  await page.locator('.sw-three-host canvas').screenshot({ path: output + '/' + id + '.png' })
}

function renderErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error' || /GL_INVALID|WebGLProgram|Shader Error|feedback loop/i.test(message.text())) errors.push(message.text())
  })
  return errors
}

test('docking properties keeps the stationary street and its live river', async ({ page }) => {
  allowLongThreeSequence(page, 4)
  const errors = renderErrors(page)
  // Hold quality fixed so resizing the dock is the only change to the frame.
  await page.addInitScript(() => localStorage.setItem('sceneweave-v2-render-profile', JSON.stringify({ preset: 'high', adaptiveFallback: false })))
  await page.goto('./')
  await page.getByRole('button', { name: '经典', exact: true }).click()
  await page.locator('[data-open-3d="terraced"]').click()
  await expectThreeReady(page)
  const panel = button(page, '属性')
  const canvas = page.locator('.sw-three-host canvas')
  const size = () => canvas.evaluate((el: HTMLCanvasElement) =>
    ({ visible: el.clientWidth, width: el.width, height: el.height }))
  const reuse = async () => (await metrics(page))?.effects?.staticReuseCount ?? 0
  const timeout = test.info().project.metadata.softwareWebGL ? 90_000 : 30_000
  await expect(panel).toHaveAttribute('aria-expanded', 'false')
  await expect.poll(reuse, { timeout }).toBeGreaterThan(2)
  const full = await size()
  const initial = (await metrics(page))!
  for (const open of [true, false]) {
    await panel.click()
    await expect(panel).toHaveAttribute('aria-expanded', String(open))
    const previous = await reuse()
    await expect.poll(reuse, { timeout }).toBeGreaterThan(previous + 1)
    const current = await size()
    if (open) expect(current.visible).toBeLessThan(full.visible)
    else expect(current.visible).toBe(full.visible)
    expect([current.width, current.height]).toEqual([full.width, full.height])
    const state = (await metrics(page))!
    expect(state.effects!.staticCaptureCount).toBe(initial.effects!.staticCaptureCount)
    expect(state.fluid!.elapsed).toBeGreaterThan(initial.fluid!.elapsed)
  }
  expect(errors).toEqual([])
})

test('a lit waterfront reuses stationary geometry, restores quality after orbit and drops private effects', async ({ page }) => {
  allowLongThreeSequence(page, 6)
  const renderTimeout = test.info().project.metadata.softwareWebGL ? 90_000 : 30_000
  const errors = renderErrors(page)
  await openWaterfront(page, true)
  await shot(page, 'opening')
  expect(errors).toEqual([])
  await camera(page).selectOption('street')
  await shot(page, 'street')
  expect(errors).toEqual([])
  await expect.poll(async () => (await metrics(page))?.effects?.tileInstances ?? 0, { timeout: 30_000 }).toBeGreaterThan(0)
  await shot(page, 'high')
  expect(errors).toEqual([])
  // Reuses accumulate across camera presets. Only count frames after the street's tiles appear.
  const street = (await metrics(page))!
  await expect.poll(async () => (await metrics(page))?.effects?.staticReuseCount ?? 0, { timeout: 30_000 })
    .toBeGreaterThan(street.effects!.staticReuseCount + 1)
  const first = (await metrics(page))!
  expect(first.effects!.activeLocalLights).toBeGreaterThan(0)
  expect(first.effects!.targetBytes).toBeGreaterThan(0)
  await expect.poll(async () => (await metrics(page))?.effects?.staticReuseCount ?? 0)
    .toBeGreaterThan(first.effects!.staticReuseCount + 5)
  const steady = (await metrics(page))!
  expect(steady.effects!.staticCaptureCount).toBe(first.effects!.staticCaptureCount)
  expect(steady.effects!.aoSamples).toBe(0)
  expect(steady.fluid!.elapsed).toBeGreaterThan(first.fluid!.elapsed)
  await shot(page, 'steady')
  const canvas = page.locator('.sw-three-host canvas')
  const bounds = (await canvas.boundingBox())!
  const x = bounds.x + bounds.width * .65, y = bounds.y + bounds.height * .7
  await page.mouse.move(x, y)
  await page.mouse.down({ button: 'middle' })
  try {
    const observed = page.waitForFunction(() => {
      const state = window.__sceneweave3dMetrics?.()?.effects
      return state?.fast && state.aoSamples === 0 && state.reflectionDraws === 0
    })
    await page.mouse.move(x - 130, y - 50, { steps: 13 })
    await observed
    await shot(page, 'orbit')
  } finally { await page.mouse.up({ button: 'middle' }) }
  await expect.poll(async () => (await metrics(page))?.effects?.fast).toBe(false)
  // The manually moved view must settle and build a new stationary background.
  await expect.poll(async () => (await metrics(page))?.effects?.staticCaptureCount ?? 0, { timeout: renderTimeout })
    .toBeGreaterThan(steady.effects!.staticCaptureCount)
  const settled = (await metrics(page))!
  expect(Math.cos(settled.azimuth! - steady.azimuth!)).toBeLessThan(0.99)
  await button(page, '流畅模式').click()
  await expect.poll(async () => (await metrics(page))?.quality, { timeout: renderTimeout }).toBe('balanced')
  await expect.poll(async () => (await metrics(page))?.effects?.particles ?? 0).toBeGreaterThan(0)
  await shot(page, 'balanced')
  await button(page, '高画质').click()
  await expect.poll(async () => (await metrics(page))?.quality, { timeout: renderTimeout }).toBe('high')
  await camera(page).selectOption('overview')
  await expect.poll(async () => (await metrics(page))?.effects?.activeLocalLights ?? 0).toBeGreaterThan(16)
  const gm = (await metrics(page))!
  await button(page, '玩家').click()
  await expectThreeReady(page)
  await expect.poll(async () => (await metrics(page))?.effects?.activeLocalLights ?? Infinity).toBeLessThan(gm.effects!.activeLocalLights)
  const player = (await metrics(page))!
  expect(player.effects!.reflectionDraws).toBe(0)
  expect(player.effects!.aoSamples).toBe(0)
  expect(player.effects!.particles).toBe(0)
  await shot(page, 'player')
  expect(errors).toEqual([])
})

test('a close unmasked water surface has a mirror and the idle view reuses it', async ({ page }) => {
  allowLongThreeSequence(page, 5)
  const errors = renderErrors(page)
  await openWaterfront(page, false)
  const mirrored = page.waitForFunction(() => {
    const effect = window.__sceneweave3dMetrics?.()?.effects
    return effect?.reflectionDraws === 1 && effect.aoSamples === 18
  })
  await camera(page).selectOption('waterside')
  await mirrored
  const prior = (await metrics(page))!
  await expect.poll(async () => (await metrics(page))?.effects?.staticReuseCount ?? 0, { timeout: 30_000 })
    .toBeGreaterThan(prior.effects!.staticReuseCount + 4)
  const cached = (await metrics(page))!
  expect(cached.effects!.reflectionDraws).toBe(0)
  expect(cached.fluid!.elapsed).toBeGreaterThan(prior.fluid!.elapsed)
  await shot(page, 'waterside')
  expect(errors).toEqual([])
})
