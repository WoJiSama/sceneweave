import { test, expect } from '@playwright/test'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createKeyboardProject, keyboardProjectBackup, keyboardWorkspaceSaved } from './keyboard-ux-helpers'
import { openGenerationTask, setGenerationDimensions } from './workspace-navigation-helpers'
import { mapExportButton, openDetailsBySummary } from './workspace-ux-helpers'

test.describe.configure({ mode: 'parallel' })

for (const [kind, name] of [['coast', '海岸'], ['island', '岩岛']] as const) for (const [widthMeters, heightMeters] of [[36, 20], [48, 36]]) for (const seed of ['ocean-final-0', 'ocean-final-1', 'ocean-final-2']) {
  const size = `${widthMeters * 1000}x${heightMeters * 1000}`
  test(`ocean generation matrix ${kind} ${size} ${seed}`, async ({ page }, info) => {
    if (info.timeout < 300_000) test.setTimeout(300_000)
    await createKeyboardProject(page, `海洋生成组合-${kind}`, { widthMeters, heightMeters })
    await openGenerationTask(page, '自然地形')
    await page.getByRole('button', { name: `选择${name}地形`, exact: true }).click()
    await setGenerationDimensions(page, widthMeters, heightMeters)
    await openDetailsBySummary(page.getByRole('dialog', { name: '自然地形', exact: true }), /^高级与精细参数$/)
    await page.getByLabel('地形方案种子', { exact: true }).fill(seed)
    await page.getByLabel('生成海洋水面与布景', { exact: true }).check()
    await page.getByRole('button', { name: '生成地形预览', exact: true }).click()
    const preview = page.getByRole('group', { name: '当前画布生成预览', exact: true })
    await expect(preview).toBeVisible({ timeout: 150000 })
    await preview.getByRole('button', { name: '候选详情', exact: true }).click()
    const candidate = page.getByRole('article', { name: '当前地形候选', exact: true })
    await expect(candidate).toBeVisible({ timeout: 150000 })
    const oceanReport = candidate.getByText(/海洋步骤：/)
    await expect(oceanReport).toBeVisible()
    const report = await oceanReport.locator('..').innerText()
    await preview.getByRole('button', { name: '加入当前画布', exact: true }).click()
    await expect(preview).toHaveCount(0, { timeout: 90000 }); await keyboardWorkspaceSaved(page)
    const stem = `${kind}-${size}-${seed}`, file = info.outputPath(`${stem}.sceneweave`)
    const project = await keyboardProjectBackup(page, file)
    expect(Object.values(project.document.terrainAreas).some(a => a.waterSurface)).toBe(true)
    const props = Object.values(project.document.props).filter(p => p.waterAppearance)
    expect(props.length).toBeGreaterThan(0)
    for (const prop of props) expect(prop.visualBoundsMm).toEqual(project.document.propDefinitions[prop.definitionRef!.id].defaultVisualBoundsMm)
    const dir = join(process.env.SCENEWEAVE_OCEAN_DELIVERY_DIR ?? 'work/ocean-finalization-20261117/delivery', 'matrix')
    await mkdir(dir, { recursive: true }); await writeFile(join(dir, `${stem}.sceneweave`), await readFile(file))
    for (const audience of ['gm', 'player'] as const) {
      await keyboardWorkspaceSaved(page)
      const button = await mapExportButton(page, audience)
      await expect(button).toBeEnabled()
      const [download] = await Promise.all([page.waitForEvent('download'), button.click()])
      await download.saveAs(join(dir, `${stem}-${audience}.png`))
      await keyboardWorkspaceSaved(page)
      await page.locator('.workspace-export-menu > summary').click()
    }
    await writeFile(info.outputPath('facts.json'), JSON.stringify({ kind, size, seed, report, props: props.map(p => ({ id: p.id, size: p.visualBoundsMm })) }, null, 2))
  })
}
