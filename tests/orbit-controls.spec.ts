import { expect, test, type Page } from '@playwright/test'
import { createBlankWorld, WorldStore } from '../src/v2/core/index.js'
import { exportProjectArchiveV2 } from '../src/v2/storage/project-archive.js'
import { allowLongThreeSequence, createBlankMap, expectThreeReady } from './home-actions'

async function readCamera(page: Page) {
  const result = await page.evaluate(() => {
    const metrics = window.__sceneweave3dMetrics?.()
    return { azimuth: metrics?.azimuth, pitch: metrics?.orbitPitch, x: metrics?.orbitTargetX, z: metrics?.orbitTargetZ }
  })
  expect(result.azimuth).toBeDefined()
  expect(result.pitch).toBeDefined()
  expect(result.x).toBeDefined()
  expect(result.z).toBeDefined()
  return { azimuth: result.azimuth!, pitch: result.pitch!, target: { x: result.x!, z: result.z! } }
}

function angleDifference(a: number, b: number) {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b))
}

async function enter3D(page: Page) {
  await page.getByRole('button', { name: '3D 沙盘', exact: true }).click()
  await expectThreeReady(page)
  const box = await page.locator('.sw-three-host canvas').boundingBox()
  expect(box).not.toBeNull()
  return box!
}

async function rejectPointerLock(page: Page) {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.requestPointerLock = () => Promise.reject(new DOMException('Unavailable in this test', 'NotAllowedError'))
  })
}

async function frameSettled(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => {
    function wait(frames: number) {
      if (frames <= 0) resolve()
      else requestAnimationFrame(() => wait(frames - 1))
    }
    wait(3)
  }))
}

test('standard and classic orbit gestures are distinct and the classic preset persists', async ({ page }) => {
  allowLongThreeSequence(page, 4)
  await rejectPointerLock(page)
  await page.goto('./')
  await createBlankMap(page)
  const box = await enter3D(page)
  const x = box.x + box.width * .47, y = box.y + box.height * .65
  const drag = async (button: 'left' | 'middle' | 'right', key?: string) => {
    await page.mouse.move(x, y)
    if (key) await page.keyboard.down(key)
    try {
      await page.mouse.down({ button })
      await page.mouse.move(x + 95, y, { steps: 6 })
      await page.mouse.up({ button })
    } finally {
      if (key) await page.keyboard.up(key)
    }
  }

  const initial = await readCamera(page)
  await drag('right')
  await frameSettled(page)
  expect(Math.abs(angleDifference((await readCamera(page)).azimuth, initial.azimuth))).toBeLessThan(.015)
  await drag('middle')
  await expect.poll(async () => Math.abs(angleDifference((await readCamera(page)).azimuth, initial.azimuth))).toBeGreaterThan(.18)

  await expect.poll(async () => {
    const a = (await readCamera(page)).azimuth
    await frameSettled(page)
    return Math.abs(angleDifference((await readCamera(page)).azimuth, a))
  }).toBeLessThan(.003)
  const middle = await readCamera(page)
  await drag('left', 'Alt')
  await expect.poll(async () => Math.abs(angleDifference((await readCamera(page)).azimuth, middle.azimuth))).toBeGreaterThan(.18)

  await expect.poll(async () => {
    const a = (await readCamera(page)).azimuth
    await frameSettled(page)
    return Math.abs(angleDifference((await readCamera(page)).azimuth, a))
  }).toBeLessThan(.003)
  const alt = await readCamera(page)
  await drag('left', 'Space')
  await expect.poll(async () => {
    const { target } = await readCamera(page)
    return Math.hypot(alt.target.x - target.x, alt.target.z - target.z)
  }).toBeGreaterThan(.05)

  const spacePan = await readCamera(page)
  await drag('middle', 'Shift')
  await expect.poll(async () => {
    const { target } = await readCamera(page)
    return Math.hypot(spacePan.target.x - target.x, spacePan.target.z - target.z)
  }).toBeGreaterThan(.05)
  expect(Math.abs(angleDifference((await readCamera(page)).azimuth, spacePan.azimuth))).toBeLessThan(.02)

  await page.keyboard.press('Shift+Slash')
  const help = page.getByRole('dialog', { name: '快捷键与操作指南' })
  const classic = help.getByRole('button', { name: '经典右键旋转', exact: true })
  await classic.click()
  await expect(classic).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await expect(help).toBeHidden()
  const standard = await readCamera(page)
  await drag('right')
  await expect.poll(async () => Math.abs(angleDifference((await readCamera(page)).azimuth, standard.azimuth))).toBeGreaterThan(.18)
  await page.reload()
  await createBlankMap(page)
  await expect(page.getByLabel('编辑战术地图')).toBeVisible()
  await page.keyboard.press('Shift+Slash')
  await expect(classic).toHaveAttribute('aria-pressed', 'true')
})

test('keyboard and edge fallback carry a low camera around a full turn at the map boundary', async ({ page }) => {
  allowLongThreeSequence(page, 4)
  await rejectPointerLock(page)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const store = new WorldStore(createBlankWorld({ widthMm: 18000, heightMm: 18000 }))
  const platform = store.addFloor({ name: '上层平台', elevationMm: 9000 })!
  store.addTerrainArea({ floorId: platform, kind: 'ground', material: 'ground-rock', groundSupport: { mode: 'flat', depthMm: 1000 },
    visibility: 'public', elevationMm: 9000, priority: 0, polygonMm: [
      { x: 11000, y: 11000 }, { x: 17000, y: 11000 }, { x: 17000, y: 17000 }, { x: 11000, y: 17000 },
    ] })
  const id = store.addCameraViewpoint({ name: '边界低角', floorId: 'ground', roofMode: 'exterior', composition: 'world', visibility: 'public',
    verticalFovDeg: 52, positionMm: { x: -4600, y: 9000, elevationMm: 1200 }, targetMm: { x: 100, y: 9000, elevationMm: 3500 } })!
  store.setOpening3D({ kind: 'viewpoint', viewpointId: id })
  await page.goto('./')
  await page.locator('input[type=file][accept*=".zip"]').setInputFiles({
    name: '边界低角.sceneweave2.zip', mimeType: 'application/zip', buffer: Buffer.from(exportProjectArchiveV2(store.getSnapshot())),
  })
  await expect(page.getByLabel('编辑战术地图')).toBeVisible()
  const box = await enter3D(page)
  await page.getByLabel('切换故事机位').selectOption(id)
  await expect.poll(async () => (await readCamera(page)).pitch).toBeLessThan(-.2)
  const initial = await readCamera(page)
  expect(initial.target.x).toBeCloseTo(.1, 2)
  await page.mouse.move(box.x + box.width * .48, box.y + box.height * .62)
  await page.keyboard.down('ArrowRight')
  try {
    await expect.poll(async () => Math.abs(angleDifference((await readCamera(page)).azimuth, initial.azimuth))).toBeGreaterThan(.15)
  } finally { await page.keyboard.up('ArrowRight') }

  const x = box.x + box.width * .48, y = box.y + box.height * .62
  await page.mouse.move(x, y)
  await page.mouse.down({ button: 'middle' })
  try {
    await page.mouse.move(box.x + box.width - 2, y, { steps: 7 })
    // Sample each rendered position and unwrap atan2 around its discontinuity.
    const turned = await page.evaluate(() => new Promise<number>((resolve, reject) => {
      const start = performance.now()
      let angle = window.__sceneweave3dMetrics?.().azimuth ?? 0
      let travel = 0
      function sample() {
        const metrics = window.__sceneweave3dMetrics?.()
        if (!metrics || (metrics.orbitPitch ?? 0) > -.15) return reject(new Error('Orbit left its low pitch'))
        const next = metrics.azimuth ?? angle
        travel += Math.atan2(Math.sin(next - angle), Math.cos(next - angle))
        angle = next
        if (Math.abs(travel) >= 2 * Math.PI || performance.now() - start > 35_000) resolve(Math.abs(travel))
        else requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    }))
    expect(turned).toBeGreaterThanOrEqual(2 * Math.PI)
  } finally { await page.mouse.up({ button: 'middle' }) }
  expect(errors).toEqual([])
})

test('native pointer lock releases on pointerup and leaves another rotation available', async ({ page }) => {
  allowLongThreeSequence(page, 3)
  await page.goto('./')
  await createBlankMap(page)
  const box = await enter3D(page)
  const x = box.x + box.width * .48, y = box.y + box.height * .62
  const canvas = page.locator('.sw-three-host canvas')
  const supported = await canvas.evaluate(node => typeof node.requestPointerLock === 'function')
  test.skip(!supported, 'This browser has no Pointer Lock API')
  for (const gesture of ['middle', 'left'] as const) {
    const before = await readCamera(page)
    await page.mouse.move(x, y)
    if (gesture === 'left') await page.keyboard.down('Alt')
    await page.mouse.down({ button: gesture })
    try {
      await page.mouse.move(x + 25, y, { steps: 3 })
      const lock = await canvas.evaluate(node => new Promise<boolean>(resolve => {
        const until = performance.now() + 1600
        function check() {
          if (document.pointerLockElement === node) resolve(true)
          else if (performance.now() > until) resolve(false)
          else requestAnimationFrame(check)
        }
        check()
      }))
      if (gesture === 'middle') test.skip(!lock, 'The browser declined native Pointer Lock in this environment')
      else expect(lock).toBe(true)
      await page.mouse.move(x + 155, y, { steps: 5 })
      await expect.poll(async () => Math.abs(angleDifference((await readCamera(page)).azimuth, before.azimuth))).toBeGreaterThan(.1)
    } finally {
      await page.mouse.up({ button: gesture })
      if (gesture === 'left') await page.keyboard.up('Alt')
    }
    await expect.poll(() => page.evaluate(() => document.pointerLockElement === null)).toBe(true)
  }
})
