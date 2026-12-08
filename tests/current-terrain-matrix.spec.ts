import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { TERRAIN_FIXED_SEEDS } from '../src/shared/terrain-generation/generate'
import { getLegacyGeneration } from '../src/shared/terrain-generation/composition-contracts'
import { validateSceneDocument } from '../src/shared/validation/scene'
import { createKeyboardProject, keyboardProjectBackup, keyboardWorkspaceSaved } from './keyboard-ux-helpers'
import { openGenerationTask, setGenerationDimensions } from './workspace-navigation-helpers'
import { mapExportButton, openDetailsBySummary } from './workspace-ux-helpers'

const kinds = { island: '岩岛', coast: '海岸', river: '河谷', lake: '内湖', forest: '森林', hill: '丘陵', mixed: '混合' } as const

// This is the complete published seven-kind/five-seed matrix at the standard
// review size. The explicit production configuration keeps it out of daily CI.
for (const [kind, label] of Object.entries(kinds)) for (const seed of TERRAIN_FIXED_SEEDS) {
  test(`${kind} ${seed}: normal generation, complete save and cold audience output`, async ({ page, browser }, info) => {
    test.setTimeout(240000)
    if (!process.env.SCENEWEAVE_TERRAIN_MATRIX) throw Error('Use the frozen production matrix configuration')
    const errors: string[] = [], workers: string[] = []
    page.on('pageerror', error => errors.push(error.message)); page.on('worker', worker => workers.push(worker.url()))
    await createKeyboardProject(page, `地形固定种子 · ${kind} · ${seed}`, { widthMeters: 24, heightMeters: 18 })
    const before = await keyboardProjectBackup(page, info.outputPath('before.sceneweave'))
    await openGenerationTask(page, '自然地形')
    await page.getByRole('button', { name: `选择${label}地形`, exact: true }).click()
    await setGenerationDimensions(page, 24, 18)
    await openDetailsBySummary(page.getByRole('dialog', { name: '自然地形', exact: true }), /^高级与精细参数$/)
    await page.getByLabel('地形方案种子', { exact: true }).fill(seed)
    await page.getByRole('button', { name: '生成地形预览', exact: true }).click()
    const candidate = page.getByRole('article', { name: '当前地形候选', exact: true })
    const preview = page.getByRole('group', { name: '当前画布生成预览', exact: true })
    await preview.getByRole('button', { name: '候选详情', exact: true }).click({ timeout: 90000 })
    await expect(candidate).toBeVisible()
    await expect(page.locator('.workspace-unified')).toHaveAttribute('data-revision', String(before.document.revision))
    await expect(candidate).toContainText(seed)
    await expect(candidate.locator('[data-status="failed"], [data-status="unchecked"]')).toHaveCount(0)
    const count = async (name: string) => Number(await candidate.locator('.terrain-generation-facts > div').filter({ has: page.locator('dt', { hasText: name }) }).locator('dd').textContent())
    const expectedCounts = { terrainAreas: await count('地形分区'), props: await count('树石物件'), terrainConnections: await count('高差连接') }
    await expect(preview.getByRole('button', { name: '加入当前画布', exact: true })).toBeEnabled()
    await page.screenshot({ path: info.outputPath('candidate.png') })
    await preview.getByRole('button', { name: '加入当前画布', exact: true }).click()
    await expect(candidate).toHaveCount(0, { timeout: 90000 }); await keyboardWorkspaceSaved(page)
    const warm = await keyboardProjectBackup(page, info.outputPath('warm.sceneweave'))
    expect(warm.document.sceneId).toBe(before.document.sceneId)
    expect(warm.document.revision).toBe(before.document.revision + 1)
    expect(validateSceneDocument(warm.document).ok).toBe(true)
    expect(warm.document.exportBoundsMm).toEqual({ x: 0, y: 0, width: 24000, height: 18000 })
    for (const [collection, expected] of Object.entries(expectedCounts)) {
      const key = collection as keyof typeof expectedCounts
      expect(Object.keys(warm.document[key])).toHaveLength(Object.keys(before.document[key]).length + expected)
      for (const [id, record] of Object.entries(before.document[key])) expect(warm.document[key][id]).toEqual(record)
    }
    const generation = getLegacyGeneration(warm.document)
    expect(generation).toBeDefined()
    expect(Object.values(generation!.recipes).some(recipe => recipe.seed === seed)).toBe(true)
    for (const audience of ['gm', 'player'] as const) {
      const pending = page.waitForEvent('download', { timeout: 60000 })
      await (await mapExportButton(page, audience)).click(); await (await pending).saveAs(info.outputPath(`warm-${audience}.png`))
      await keyboardWorkspaceSaved(page); await page.locator('.workspace-export-menu > summary').click()
    }
    await page.getByRole('button', { name: '回到首页', exact: true }).click(); await page.reload()
    await page.locator(`[data-project-key="native:${warm.document.sceneId}"]`).getByRole('button', { name: '打开', exact: true }).click()
    await keyboardWorkspaceSaved(page)
    const cold = await keyboardProjectBackup(page, info.outputPath('cold.sceneweave'))
    expect(cold.hashes).toEqual(warm.hashes)
    for (const audience of ['gm', 'player'] as const) {
      const pending = page.waitForEvent('download', { timeout: 60000 })
      await (await mapExportButton(page, audience)).click(); await (await pending).saveAs(info.outputPath(`cold-${audience}.png`))
      await keyboardWorkspaceSaved(page); await page.locator('.workspace-export-menu > summary').click()
    }
    expect(errors).toEqual([])
    await writeFile(info.outputPath('facts.json'), JSON.stringify({ kind, seed, sizeMm: [24000, 18000], expectedCounts,
      sceneId: warm.document.sceneId, beforeRevision: before.document.revision, generation,
      errors, workers, browserVersion: browser.version() }, null, 2))
  })
}
