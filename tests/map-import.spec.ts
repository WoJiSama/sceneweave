import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { WorldDocumentV2 } from '../src/v2/core/world.js'
import { createBlankMap, openBlueprint } from './home-actions'

async function openImportPanel(page: Page) {
  await expect(page.getByLabel('编辑战术地图')).toHaveAttribute('data-tool', 'select')
  await page.getByRole('button', { name: '工具：物件', exact: true }).click()
  await page.getByText('导入本地物件与个人素材库', { exact: true }).click()
}

async function importFile(page: Page, label: string, name: string, mimeType: string, buffer: Buffer) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: label, exact: true }).click(),
  ])
  await chooser.setFiles({ name, mimeType, buffer })
  return page.getByRole('dialog', { name: '导入物件或棋子' })
}

async function readBlueprint(page: Page): Promise<WorldDocumentV2> {
  await openBlueprint(page)
  const dialog = page.getByRole('dialog', { name: '工程蓝图' })
  await dialog.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
  const doc = JSON.parse(await dialog.getByLabel('格式化工程蓝图').innerText())
  await dialog.getByRole('button', { name: '关闭' }).click()
  return doc
}

async function downloadProjectFiles(page: Page) {
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const exporter = page.getByRole('dialog', { name: '导出场景' })
  await exporter.getByRole('radio', { name: /主持人视角/ }).check()
  const [download] = await Promise.all([
    page.waitForEvent('download'), exporter.getByRole('button', { name: /完整可编辑工程包/ }).click(),
  ])
  return unzipSync(await readFile(await download.path()))
}

test('imports a sized OBJ as a static token, keeps JPEG aspect ratio and reuses both from the library', async ({ page }) => {
  test.setTimeout(90_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('./')
  await createBlankMap(page)
  await openImportPanel(page)
  const triangle = Buffer.from(['o Roof', 'v 0 0 0 1 0 0', 'v 0 1 1 0 1 0', 'v 2 0 0 0 0 1', 'f 1 2 3'].join('\n'))
  const dialog = await importFile(page, '导入 GLB / glTF / OBJ / ZIP', '石像.obj', 'model/obj', triangle)
  await expect(dialog).toContainText('顶点色')
  await dialog.getByLabel('作为').selectOption('token')
  await dialog.getByLabel('模型最长边').fill('2.4')
  await dialog.getByRole('button', { name: '确认导入' }).click()
  await expect(page.getByRole('combobox', { name: '战术占地方式', exact: true })).toHaveValue('cells')
  await openImportPanel(page)
  const modelRow = page.locator('.sw-personal-library li').filter({ hasText: '石像' })
  await expect(modelRow).toBeVisible({ timeout: 25000 })
  const doc = await readBlueprint(page)
  expect(doc.props).toHaveLength(1)
  const [token] = doc.props
  expect(token.sizeMm).toEqual({ width: 2400, height: 1200, depth: 1200 })
  expect(token.token).toEqual({ footprint: { mode: 'cells', columns: 1, rows: 1 } })
  // Blueprint previews carry asset metadata. Inspect the actual media in the downloaded archive below.
  expect(doc.assets[token.modelAssetId!].mimeType).toBe('model/gltf-binary')
  expect(doc.assets[token.textureAssetId!].mimeType).toBe('image/png')
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  expect((await readBlueprint(page)).assets).toEqual({})
  await modelRow.getByRole('button', { name: '放置' }).click()
  expect((await readBlueprint(page)).props[0].token).toEqual(token.token)
  const jpeg = await page.evaluate(() => {
    const image = document.createElement('canvas')
    image.width = 24
    image.height = 10
    image.getContext('2d')!.fillRect(0, 0, 24, 10)
    return image.toDataURL('image/jpeg').split(',')[1]
  })
  await openImportPanel(page)
  await importFile(page, '导入 PNG / WebP / JPG', '路牌.jpg', 'image/jpeg', Buffer.from(jpeg, 'base64'))
  await dialog.getByLabel('图片长边').fill('1.2')
  await dialog.getByRole('button', { name: '确认导入' }).click()
  await openImportPanel(page)
  await expect(page.locator('.sw-personal-library li').filter({ hasText: '路牌' })).toBeVisible()
  const image = (await readBlueprint(page)).props[1]
  expect(image).toMatchObject({ name: '路牌', volumeKind: 'flat', sizeMm: { width: 1200, depth: 500 } })
  expect(image.token).toBeUndefined()
  const files = await downloadProjectFiles(page)
  const world = JSON.parse(strFromU8(files['world.json']))
  expect(world.props[0].token).toEqual(token.token)
  expect(strFromU8(files[world.assets[world.props[0].modelAssetId].archiveEntry].slice(0, 4))).toBe('glTF')
  expect([...files[world.assets[world.props[0].textureAssetId].archiveEntry].slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
  expect(Buffer.from(files[world.assets[image.textureAssetId!].archiveEntry]).toString('base64')).toBe(jpeg)
  expect(errors).toEqual([])
})

test('imports a local glTF ZIP with a WebP texture, preserves size and reuses the embedded model', async ({ page }) => {
  test.setTimeout(90_000)
  const external: string[] = []
  await page.route('https://example.invalid/**', route => {
    external.push(route.request().url())
    return route.abort()
  })
  await page.goto('./')
  await createBlankMap(page)
  await openImportPanel(page)
  const encoded = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 4
    canvas.height = 2
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#376b54'
    ctx.fillRect(0, 0, 4, 2)
    return canvas.toDataURL('image/webp').split(',')[1]
  })
  const texture = Buffer.from(encoded, 'base64')
  expect(texture.toString('ascii', 8, 12)).toBe('WEBP')
  const geometry = new Uint8Array(new Float32Array([0, 0, 0, 2, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 1]).buffer)
  const pack = (uri: string) => Buffer.from(zipSync({
    'pack/model.gltf': strToU8(JSON.stringify({
      asset: { version: '2.0' }, buffers: [{ uri: 'mesh.bin', byteLength: 60 }],
      bufferViews: [{ buffer: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 24 }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
        { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
      nodes: [{ mesh: 0, scale: [1.5, 2, 1] }], scenes: [{ nodes: [0] }],
      images: [{ uri }], textures: [{ source: 0 }], materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    })),
    'pack/mesh.bin': [geometry, { level: 0 }],
    'pack/textures/table top.webp': new Uint8Array(texture),
  }))

  const label = '导入 GLB / glTF / OBJ / ZIP'
  const dialog = await importFile(page, label, '坏压缩包.zip', 'application/zip', pack('https://example.invalid/remote.webp'))
  await dialog.getByRole('button', { name: '确认导入' }).click()
  await expect(page.getByText(/无法导入物件.*不安全路径/)).toBeVisible()
  expect((await readBlueprint(page)).assets).toEqual({})
  expect(external).toEqual([])

  await importFile(page, label, '苔石.zip', 'application/zip', pack('textures/table%20top.webp'))
  await expect(dialog).toContainText('PNG、JPEG 或 WebP')
  await dialog.getByLabel('模型最长边').fill('4.5')
  await expect(dialog).toContainText('长边约 4.5 格')
  await dialog.getByRole('button', { name: '确认导入' }).click()
  await openImportPanel(page)
  const item = page.locator('.sw-personal-library li').filter({ hasText: '苔石' })
  await expect(item).toBeVisible({ timeout: 25000 })
  const imported = await readBlueprint(page)
  expect(imported.props[0].sizeMm).toEqual({ width: 4500, height: 3000, depth: 1500 })
  expect(imported.assets[imported.props[0].modelAssetId!].mimeType).toBe('model/gltf-binary')
  await item.getByRole('button', { name: '放置' }).click()
  const reused = await readBlueprint(page)
  expect(reused.props.map(prop => prop.sizeMm)).toEqual([imported.props[0].sizeMm, imported.props[0].sizeMm])

  const files = await downloadProjectFiles(page)
  const world = JSON.parse(strFromU8(files['world.json']))
  const saved = Buffer.from(files[world.assets[world.props[0].modelAssetId].archiveEntry])
  expect(saved.toString('ascii', 0, 4)).toBe('glTF')
  const jsonLength = saved.readUInt32LE(12)
  const embedded = JSON.parse(saved.toString('utf8', 20, 20 + jsonLength))
  expect(embedded.buffers[0].uri).toBeUndefined()
  expect(embedded.images[0]).toMatchObject({ mimeType: 'image/webp' })
  expect(embedded.images[0].uri).toBeUndefined()
  expect(embedded.textures[0].extensions.EXT_texture_webp.source).toBe(0)
  const { byteOffset, byteLength } = embedded.bufferViews[embedded.images[0].bufferView]
  const start = 28 + jsonLength + byteOffset
  expect(saved.subarray(start, start + byteLength)).toEqual(texture)
  expect(external).toEqual([])
})

test('keeps the diffuse texture from an OBJ ZIP with a single MTL', async ({ page }) => {
  test.setTimeout(90_000)
  await page.goto('./')
  await createBlankMap(page)
  await openImportPanel(page)
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 2
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#50b150'
    ctx.fillRect(0, 0, 2, 1)
    ctx.fillStyle = '#98345e'
    ctx.fillRect(0, 1, 2, 1)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  const object = ['mtllib "mats/Stone Wall.mtl"', 'o Wall', 'v 0 0 0', 'v 2 0 0', 'v 2 1 1', 'v 0 1 1',
    'vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1', 'usemtl Green stone', 'f 1/1 2/2 3/3 4/4'].join('\n')
  const material = 'newmtl Green stone\nKd 1 1 1\nd 0.75\nmap_Kd "tile/Color Stone.png"\n'
  const bytes = Buffer.from(zipSync({ 'house/wall.obj': strToU8(object), 'house/mats/Stone Wall.mtl': strToU8(material),
    'house/mats/tile/Color Stone.png': new Uint8Array(Buffer.from(png, 'base64')) }))
  const dialog = await importFile(page, '导入 GLB / glTF / OBJ / ZIP', '石墙.zip', 'application/zip', bytes)
  await expect(dialog).toContainText('单个 MTL')
  await dialog.getByRole('button', { name: '确认导入' }).click()
  await openImportPanel(page)
  await expect(page.locator('.sw-personal-library li').filter({ hasText: '石墙' })).toBeVisible({ timeout: 25000 })

  const files = await downloadProjectFiles(page)
  const world = JSON.parse(strFromU8(files['world.json']))
  const bytesGlb = Buffer.from(files[world.assets[world.props[0].modelAssetId].archiveEntry])
  const jsonLength = bytesGlb.readUInt32LE(12)
  const gltf = JSON.parse(bytesGlb.toString('utf8', 20, 20 + jsonLength))
  expect(gltf.materials[0]).toMatchObject({ name: 'Green stone', alphaMode: 'BLEND',
    pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 0.75], baseColorTexture: { index: 0 } } })
  expect(gltf.images[0]).toMatchObject({ mimeType: 'image/png' })
  const { byteOffset, byteLength } = gltf.bufferViews[gltf.images[0].bufferView]
  const imageStart = 28 + jsonLength + byteOffset
  const embeddedPng = bytesGlb.subarray(imageStart, imageStart + byteLength).toString('base64')
  const samples = await page.evaluate(async encoded => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(encoded), char => char.charCodeAt(0))], { type: 'image/png' }))
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(image, 0, 0)
    image.close()
    return Array.from(ctx.getImageData(0, 0, 1, 2).data)
  }, embeddedPng)
  expect(samples).toEqual([152, 52, 94, 255, 80, 177, 80, 255])
})
