import { openGenerationSettings, openGenerationTask, openWorkspaceModule } from './workspace-navigation-helpers'
import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { generateTerrainDocument } from '../src/shared/terrain-generation/generate.js'
import { canonicalJson } from '../src/shared/validation/json.js'
import { sha256Text } from '../src/shared/validation/hash.js'
import type { SceneDocument } from '../src/shared/model/scene.js'
import type { Workspace } from '../src/application/workspace/workspace.js'
import { createKeyboardProject } from './keyboard-ux-helpers'
import { openDetailsBySummary } from './workspace-ux-helpers'

type Dev={workspace:Workspace}
test('natural terrain disables custom bridge requests and explains why a requested route cannot fit', async ({ page }) => {
  test.setTimeout(120_000)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await createKeyboardProject(page, '指定路线反馈', { widthMeters: 24, heightMeters: 18 })
  await openGenerationTask(page, '自然地形')
  const dialog = page.getByRole('dialog', { name: '自然地形', exact: true })
  await dialog.getByRole('button', { name: '选择河谷地形', exact: true }).click()
  await openDetailsBySummary(dialog, /^高级与精细参数$/)
  await dialog.getByLabel('生成指定路线', { exact: true }).check()
  const crossing = dialog.getByLabel('路线渡水方式', { exact: true })
  await expect(crossing.locator('option[value="bridge"]')).toBeDisabled()
  await expect(crossing).toHaveAccessibleDescription(/指定路线可走地面或已有浅滩/)
  await crossing.selectOption('ground')
  const startX = dialog.getByLabel('路线起点X', { exact: true })
  const startY = dialog.getByLabel('路线起点Y', { exact: true })
  await startX.fill('0')
  await startY.fill('0')
  const workbench = page.getByTestId('outdoor-workbench')
  const revision = await workbench.getAttribute('data-revision')
  const generate = dialog.getByRole('button', { name: '生成地形预览', exact: true })
  await generate.click()
  await expect(dialog.getByRole('alert')).toContainText('请移动起点或终点、调小净宽', { timeout: 45_000 })
  await expect(startX).toHaveValue('0')
  await expect(crossing).toHaveValue('ground')
  await expect(workbench).toHaveAttribute('data-revision', revision!)

  await startX.fill('3000')
  await startY.fill('13500')
  await crossing.selectOption('ford')
  await dialog.getByRole('button', { name: '选择混合地形', exact: true }).click()
  await generate.click()
  await expect(page.getByRole('button', { name: '加入当前画布', exact: true })).toBeEnabled({ timeout: 60_000 })
})

test('T8 largest and custom canvases preserve exact Node and Worker results',async({page},info)=>{
  test.setTimeout(180000)
  await page.goto('/')
  const vectors=await page.evaluate(async()=>{
    const refinedBlankPath='/src/platform/browser/content/refined-blank.ts'
    const terrainClientPath='/src/platform/browser/terrain-generation/client.ts'
    const canonicalJsonPath='/src/shared/validation/json.ts'
    const sha256TextPath='/src/shared/validation/hash.ts'
    const {createRefinedBlankDocument}=await import(/* @vite-ignore */ refinedBlankPath)
    const {createTerrainGenerationClient}=await import(/* @vite-ignore */ terrainClientPath)
    const {canonicalJson}=await import(/* @vite-ignore */ canonicalJsonPath)
    const {sha256Text}=await import(/* @vite-ignore */ sha256TextPath)
    const vectors=[]
    for(const kind of ['island','coast','river','lake','forest','hill','mixed'] as const){
      const input={sceneId:`t8-max-parity-${kind}`,kind,seed:'terrain-v1-0',widthMm:120000,heightMm:90000}
      const base=createRefinedBlankDocument(kind==='coast'?'coast':'island',{sceneId:input.sceneId,title:'T8最大尺寸确定性',widthMm:input.widthMm,heightMm:input.heightMm,preset:'narrative',now:'2026-10-28T00:00:00.000Z'})
      const client=createTerrainGenerationClient()
      try{const result=await client.generate({sceneId:input.sceneId,checkpoint:0,operationEpoch:1,base,input});vectors.push({base,input,hash:sha256Text(canonicalJson(result))})}
      finally{client.dispose()}
    }
    const input={sceneId:'t8-custom-parity',kind:'coast' as const,seed:'terrain-v1-0',widthMm:37123,heightMm:23456}
    const base=createRefinedBlankDocument('coast',{sceneId:input.sceneId,title:'T8毫米尺寸确定性',widthMm:input.widthMm,heightMm:input.heightMm,preset:'narrative',now:'2026-10-28T00:00:00.000Z'})
    const client=createTerrainGenerationClient()
    try{const result=await client.generate({sceneId:input.sceneId,checkpoint:0,operationEpoch:1,base,input});vectors.push({base,input,hash:sha256Text(canonicalJson(result))})}
    finally{client.dispose()}
    return vectors
  })
  for(const vector of vectors)expect(sha256Text(canonicalJson(generateTerrainDocument(vector.base as SceneDocument,vector.input)))).toBe(vector.hash)
  await info.attach('t8-node-worker-parity.json',{body:JSON.stringify(vectors.map(({input,hash})=>({input,hash}))),contentType:'application/json'})
})

test('current full-v1 backup retains source pixels and selected complete history through an independent import', async ({ page }, info) => {
  test.setTimeout(180000)
  await page.goto('/#workspace')
  await page.waitForFunction(() => Boolean(Reflect.get(window, '__sceneweaveOutdoorDev')))
  const result = await page.evaluate(async () => {
    const runtimePath = '/src/platform/browser/runtime.ts', samplePath = '/src/platform/browser/content/refined-island.ts'
    const projectPath = '/src/application/workspace/project.ts', renderPath = '/src/platform/browser/render/renderer.ts'
    const binaryPath = '/src/shared/project/binary.ts', validatePath = '/src/shared/project/validate.ts', filePath = '/src/shared/project/file.ts'
    const { projectRepository, validation } = await import(runtimePath) as typeof import('../src/platform/browser/runtime')
    const { createRefinedIslandProject } = await import(samplePath) as typeof import('../src/platform/browser/content/refined-island')
    const { toBundle } = await import(projectPath) as typeof import('../src/application/workspace/project')
    const { exportPng } = await import(renderPath) as typeof import('../src/platform/browser/render/renderer')
    const { sha256Bytes } = await import(binaryPath) as typeof import('../src/shared/project/binary')
    const { projectContentHash } = await import(validatePath) as typeof import('../src/shared/project/validate')
    const { exportHistoryArchive, importHistoryArchive } = await import(filePath) as typeof import('../src/shared/project/file')
    const workspace = (Reflect.get(window, '__sceneweaveOutdoorDev') as Dev).workspace, source = await createRefinedIslandProject()
    await projectRepository.save(toBundle(source), null); await workspace.openPersisted(source)
    await workspace.createNamedSnapshot('完整样板备份')
    const snapshots = await projectRepository.listSnapshots(source.document.sceneId), selected = snapshots.find(row => row.name === '完整样板备份')!
    const snapshot = await projectRepository.loadSnapshot(source.document.sceneId, selected.id)
    if (!snapshot) throw new Error('Expected selected full snapshot')
    const beforeHash = projectContentHash(toBundle(source).project), pngBefore = await exportPng(toBundle(source), { audience: 'gm', longEdgePx: 1024 })
    const bytes = await exportHistoryArchive({ current: toBundle(source), snapshots: [snapshot] }, validation)
    const archive = await importHistoryArchive(bytes, validation), imported = await projectRepository.importArchive(archive)
    const cold = await projectRepository.load(imported.project.project.document.sceneId)
    if (!cold) throw new Error('Independent import must cold read')
    const pngAfter = await exportPng(cold, { audience: 'gm', longEdgePx: 1024 })
    const preserved = await projectRepository.load(source.document.sceneId)
    return { sourceId: source.document.sceneId, targetId: cold.project.document.sceneId, schemaVersion: cold.project.schemaVersion,
      beforeHash, sourceHash: projectContentHash(preserved!.project), pngBefore: sha256Bytes(new Uint8Array(await pngBefore.arrayBuffer())),
      pngAfter: sha256Bytes(new Uint8Array(await pngAfter.arrayBuffer())), namedCount: imported.snapshots.filter(row => row.kind === 'named').length,
      importedColdHash: projectContentHash(cold.project), archiveCurrentHash: projectContentHash(archive.current.project) }
  })
  expect(result.schemaVersion).toBe(1); expect(result.targetId).not.toBe(result.sourceId)
  expect(result.sourceHash).toBe(result.beforeHash); expect(result.pngAfter).toBe(result.pngBefore)
  expect(result.namedCount).toBe(1)
  await info.attach('complete-source-pixel-baseline.json', { body: JSON.stringify(result), contentType: 'application/json' })
})
test('T0 Node and real browser Worker replay exactly the same frozen input',async({page},info)=>{
  test.setTimeout(120000)
  await page.goto('/')
  const result=await page.evaluate(async()=>{
    const blankPath='/src/platform/browser/content/refined-blank.ts',clientPath='/src/platform/browser/terrain-generation/client.ts',jsonPath='/src/shared/validation/json.ts',hashPath='/src/shared/validation/hash.ts'
    const {createRefinedBlankDocument}=await import(blankPath) as typeof import('../src/platform/browser/content/refined-blank')
    const {createTerrainGenerationClient}=await import(clientPath) as typeof import('../src/platform/browser/terrain-generation/client')
    const {canonicalJson}=await import(jsonPath) as typeof import('../src/shared/validation/json')
    const {sha256Text}=await import(hashPath) as typeof import('../src/shared/validation/hash')
    const base=createRefinedBlankDocument('island',{sceneId:'terrain-browser-parity',title:'固定重放向量',widthMm:24000,heightMm:18000,preset:'narrative',now:'2026-10-26T00:00:00.000Z'})
    const input={sceneId:base.sceneId,kind:'island' as const,seed:'terrain-v1-0'},client=createTerrainGenerationClient()
    try {const result=await client.generate({sceneId:'current-workspace',checkpoint:7,operationEpoch:3,base,input});return {base,input,resultHash:sha256Text(canonicalJson(result))}}
    finally{client.dispose()}
  })
  const nodeResult=generateTerrainDocument(result.base as SceneDocument,result.input)
  expect(sha256Text(canonicalJson(nodeResult))).toBe(result.resultHash)
  await info.attach('node-browser-determinism.json',{body:JSON.stringify({hash:result.resultHash,seed:result.input.seed,cost:nodeResult.cost}),contentType:'application/json'})
})

test('T3 Node and real Worker replay the same explicit route for all five recipes',async({page},info)=>{
  test.setTimeout(180000)
  await page.goto('/')
  const results=await page.evaluate(async()=>{
    const blankPath='/src/platform/browser/content/refined-blank.ts',clientPath='/src/platform/browser/terrain-generation/client.ts',jsonPath='/src/shared/validation/json.ts',hashPath='/src/shared/validation/hash.ts'
    const {createRefinedBlankDocument}=await import(blankPath) as typeof import('../src/platform/browser/content/refined-blank')
    const {createTerrainGenerationClient}=await import(clientPath) as typeof import('../src/platform/browser/terrain-generation/client')
    const {canonicalJson}=await import(jsonPath) as typeof import('../src/shared/validation/json')
    const {sha256Text}=await import(hashPath) as typeof import('../src/shared/validation/hash')
    const outputs=[]
    for(const kind of ['river','lake','forest','hill','mixed'] as const){
      const base=createRefinedBlankDocument('island',{sceneId:`t3-parity-${kind}`,title:'T3固定路线',widthMm:24000,heightMm:18000,preset:'narrative',now:'2026-10-26T00:00:00.000Z'})
      const input={sceneId:base.sceneId,kind,seed:'terrain-v1-0',route:{from:{x:3000,y:13500},to:{x:21000,y:13500},widthMm:1000,crossing:'ford' as const}},client=createTerrainGenerationClient()
      try{const result=await client.generate({sceneId:'current-workspace',checkpoint:7,operationEpoch:3,base,input});outputs.push({base,input,resultHash:sha256Text(canonicalJson(result))})}
      finally{client.dispose()}
    }
    return outputs
  })
  const facts=[]
  for(const result of results){
    const nodeResult=generateTerrainDocument(result.base as SceneDocument,result.input)
    expect(sha256Text(canonicalJson(nodeResult))).toBe(result.resultHash)
    facts.push({kind:result.input.kind,hash:result.resultHash,cost:nodeResult.cost,route:nodeResult.route})
  }
  await info.attach('t3-node-browser-determinism.json',{body:JSON.stringify(facts),contentType:'application/json'})
})

test('T3 real browser mixed terrain preview, adoption and cold persistence',async({page})=>{
  test.setTimeout(240000)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const errors:string[]=[]
  page.on('pageerror',error=>errors.push(error.message))
  await page.goto('/#workspace')
  await openGenerationTask(page, '自然地形')
  const dialog = page.getByRole('dialog', { name: '自然地形', exact: true })
  await dialog.getByRole('button',{name:'选择混合地形',exact:true}).click()
  await openDetailsBySummary(dialog, /^高级与精细参数$/)
  await dialog.getByLabel('生成指定路线',{exact:true}).check()
  await dialog.getByRole('button',{name:'生成地形预览',exact:true}).click()
  await expect(page.getByRole('article',{name:'当前地形候选'})).toBeVisible({timeout:60000})
  await expect(page.getByRole('article',{name:'当前地形候选'})).toContainText('混合地貌')
  await expect(page.getByText('指定路线与完整转角净宽',{exact:true})).toBeVisible()
  await expect(page.getByText('地形分区',{exact:true})).toBeVisible()
  await expect(page.getByLabel('材质场景主持人预览', { exact: true })).toBeVisible({ timeout: 60000 })
  await expect(page.getByTestId('generation-sketch')).toHaveCount(0)
  await expect(page.getByRole('button',{name:'采用当前地形方案',exact:true})).toBeEnabled({timeout:60000})
  await page.getByRole('button',{name:'采用当前地形方案',exact:true}).click()
  await expect(page.locator('.asset-save')).toHaveText('已保存',{timeout:60000})
  const persisted=await page.evaluate(async()=>{
    const runtimePath='/src/platform/browser/runtime.ts',contractsPath='/src/shared/terrain-generation/composition-contracts.ts'
    const {projectRepository,validation}=await import(runtimePath) as typeof import('../src/platform/browser/runtime')
    const resourcePath='/src/shared/project/resources.ts',hashPath='/src/shared/validation/hash.ts'
    const {validateProjectBundle}=await import(resourcePath) as typeof import('../src/shared/project/resources')
    const {sha256Bytes}=await import(hashPath) as typeof import('../src/shared/validation/hash')
    const {getLegacyGeneration}=await import(contractsPath) as typeof import('../src/shared/terrain-generation/composition-contracts')
    const workspace=(Reflect.get(window,'__sceneweaveOutdoorDev') as Dev).workspace
    await workspace.flush()
    const project=workspace.getState().project
    if(!project)throw new Error('T3采用后缺少当前工程。')
    const cold=await projectRepository.load(project.document.sceneId)
    if(!cold)throw new Error('T3采用后冷读工程失败。')
    await validateProjectBundle(cold,validation)
    const generation=getLegacyGeneration(cold.project.document)!
    const variants=Object.values(cold.project.appearance.variants)
    const variantResources=await Promise.all(variants.map(async variant=>{
      const source=cold.project.document.assets[variant.sourceAssetId],output=cold.project.document.assets[variant.outputAssetId]
      const bytes=await cold.resources.read(output.sha256)
      return {source:source.id,output:output.id,hash:output.sha256,actualHash:sha256Bytes(bytes),bytes:bytes.length,record:cold.project.assets[output.sha256]}
    }))
    return {sceneId:project.document.sceneId,revision:cold.project.document.revision,terrainAreas:Object.keys(cold.project.document.terrainAreas),connections:Object.keys(cold.project.document.terrainConnections),generation:!!cold.project.document.generation,route:cold.project.document.paths['terrain-route'],routeCheck:generation.checks['terrain-route-check'],variants,variantResources,assets:Object.keys(cold.project.assets),rules:Object.values(generation.rules),ownership:Object.values(generation.ownership)}
  })
  expect(persisted.revision).toBeGreaterThanOrEqual(0)
  expect(persisted.route.widthMm).toBe(1000)
  expect(persisted.routeCheck.state).toBe('passed')
  expect(persisted.variants.map(variant=>({sourceAssetId:variant.sourceAssetId,tint:variant.tint,brightness:variant.brightness}))).toEqual([{sourceAssetId:'shore-v1-art-rock-dry',tint:'#CCAE85',brightness:1}])
  for(const resource of persisted.variantResources){
    expect(resource.actualHash).toBe(resource.hash)
    expect(resource.bytes).toBe(resource.record.sizeBytes)
    expect(persisted.assets).toContain(resource.hash)
  }
  expect(persisted.rules.every(rule=>rule.state==='active')).toBe(true)
  expect(persisted.ownership.every(row=>row.state==='managed')).toBe(true)
  expect(persisted.generation).toBe(true)
  expect(persisted.terrainAreas).toEqual(expect.arrayContaining(['terrain-water-north','terrain-water-south','terrain-shallow','terrain-forest']))
  expect(persisted.connections).toEqual(expect.arrayContaining(['terrain-stairs','terrain-shallow-left','terrain-shallow-right']))
  expect(errors).toEqual([])
})

test('T8 exposes a bounded non-default canvas size and carries it into the candidate',async({page})=>{
  test.setTimeout(180000)
  await page.goto('/#workspace')
  await openGenerationTask(page, '自然地形')
  const dialog = page.getByRole('dialog', { name: '自然地形', exact: true })
  await dialog.getByRole('button',{name:'选择森林地形',exact:true}).click()
  await openDetailsBySummary(dialog, /^高级与精细参数$/)
  const generate=dialog.getByRole('button',{name:'生成地形预览',exact:true})
  const size=dialog.getByLabel('地形画布尺寸',{exact:true})
  const width=dialog.getByLabel('地形宽度（米）',{exact:true})
  const route=dialog.getByLabel('生成指定路线',{exact:true})
  const close=dialog.getByRole('button',{name:'关闭生成设置',exact:true})
  await expect(size.locator('option')).toHaveCount(6)
  await size.selectOption('36000x20000')
  await size.selectOption('custom')
  await width.fill('36')
  await dialog.getByLabel('地形高度（米）',{exact:true}).fill('20')
  await route.check()
  await expect(dialog.getByLabel('路线终点X',{exact:true})).toHaveAttribute('max','36000')
  await expect(dialog.getByLabel('路线终点Y',{exact:true})).toHaveAttribute('max','20000')
  await route.uncheck()
  await expect(generate).toBeEnabled()
  await generate.click()
  const candidate=page.getByRole('article',{name:'当前地形候选',exact:true})
  const adopt=candidate.getByRole('button',{name:'采用当前地形方案',exact:true})
  await expect(candidate).toBeVisible({timeout:60000})
  await expect(candidate).toContainText('36 × 20 米')
  await openGenerationTask(page, '自然地形')
  await openDetailsBySummary(dialog, /^高级与精细参数$/)
  await width.fill('48')
  await expect(generate).toBeDisabled()
  await expect(dialog.getByRole('alert')).toContainText('宽高比')
  await close.click()
  await expect(adopt).toBeDisabled()
  await openGenerationTask(page, '自然地形')
  await openDetailsBySummary(dialog, /^高级与精细参数$/)
  await width.fill('36')
  await close.click()
  await adopt.click()
  await expect(page.locator('.asset-save')).toHaveText('已保存',{timeout:60000})
  const bounds=await page.evaluate(async()=>{
    const runtimePath='/src/platform/browser/runtime.ts'
    const {projectRepository}=await import(runtimePath) as typeof import('../src/platform/browser/runtime')
    const workspace=(Reflect.get(window,'__sceneweaveOutdoorDev') as Dev).workspace
    await workspace.flush()
    const current=workspace.getDocument()!
    const persisted=await projectRepository.load(current.sceneId)
    return {current:current.exportBoundsMm,persisted:persisted?.project.document.exportBoundsMm}
  })
  expect(bounds).toEqual({current:{x:0,y:0,width:36000,height:20000},persisted:{x:0,y:0,width:36000,height:20000}})
})

test('T1 retains all five untouched island and coast packages, neutral whole views and identical closeup regions',async({page},info)=>{
  test.setTimeout(600000)
  await page.goto('/')
  for(const kind of ['island','coast'] as const){
    const output=await page.evaluate(async(kind)=>{
      const blankPath='/src/platform/browser/content/refined-blank.ts',corePath='/src/shared/terrain-generation/generate.ts',preparePath='/src/application/workspace/terrain.ts',runtimePath='/src/platform/browser/runtime.ts',filePath='/src/shared/project/file.ts',rendererPath='/src/platform/browser/render/renderer.ts',projectPath='/src/application/workspace/project.ts',validatePath='/src/shared/project/validate.ts'
      const {createRefinedBlankProject}=await import(blankPath) as typeof import('../src/platform/browser/content/refined-blank')
      const {TERRAIN_FIXED_SEEDS}=await import(corePath) as typeof import('../src/shared/terrain-generation/generate')
      const {prepareTerrainProject}=await import(preparePath) as typeof import('../src/application/workspace/terrain')
      const {runtime,validation}=await import(runtimePath) as typeof import('../src/platform/browser/runtime')
      const {exportProject,importProject}=await import(filePath) as typeof import('../src/shared/project/file')
      const {exportPng,exportPublicViewportPng}=await import(rendererPath) as typeof import('../src/platform/browser/render/renderer')
      const {toBundle,captureEditableDraft}=await import(projectPath) as typeof import('../src/application/workspace/project')
      const {projectContentHash}=await import(validatePath) as typeof import('../src/shared/project/validate')
      const budgetPath='/src/shared/budget/task-budget.ts'
      const {taskBudgetProfile}=await import(budgetPath) as typeof import('../src/shared/budget/task-budget')
      const profile=taskBudgetProfile('small')
      const base=await createRefinedBlankProject(kind,{sceneId:`terrain-review-${kind}`,title:'未修图固定组',widthMm:24000,heightMm:18000,preset:'narrative',now:'2026-10-26T00:00:00.000Z'})
      const encode=(bytes:Uint8Array)=>{let value='';for(let i=0;i<bytes.length;i+=32768)value+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(value)}
      const outputs=[]
      for(const seed of TERRAIN_FIXED_SEEDS){
        const independent=captureEditableDraft(base);independent.document.sceneId=`terrain-review-${kind}-${seed}`;independent.historyIdentity.rootSceneId=independent.document.sceneId;independent.historyIdentity.lineageId=`terrain-review-lineage-${kind}-${seed}`
        const prepared=await prepareTerrainProject(independent,{sceneId:independent.document.sceneId,kind,seed,algorithmVersion:4,budgetProfileId:profile.profileId,quality:'standard'},{runtime,validation,budget:profile})
        const bundle=toBundle(prepared.project),bytes=await exportProject(bundle,validation),cold=await importProject(bytes,validation)
        if(projectContentHash(cold.project)!==projectContentHash(bundle.project))throw new Error('Cold roundtrip hash mismatch')
        const full=await exportPng(cold,{audience:'gm',longEdgePx:2048}),close=await exportPublicViewportPng(cold,{x:6000,y:4500,width:12000,height:9000},1024)
        outputs.push({seed,kind,cost:prepared.cost,coreCost:prepared.result.cost,skeleton:prepared.result.skeleton,activity:prepared.result.activity,
          props:Object.keys(cold.project.document.props).length,stairs:cold.project.document.terrainConnections['terrain-stairs'],checks:cold.project.document.generation!.checks,
          hash:projectContentHash(cold.project),package:encode(bytes),full:encode(new Uint8Array(await full.arrayBuffer())),close:encode(new Uint8Array(await close.arrayBuffer()))})
      }
      return outputs
    },kind)
    for(const item of output){
      expect(item.cost.limit).toBe(512);expect(item.cost.total).toBeLessThanOrEqual(item.cost.limit);expect(item.props).toBeGreaterThanOrEqual(4);expect(item.stairs.widthMm).toBe(1500)
      const name=`${item.kind}-${item.seed}`
      await writeFile(info.outputPath(`${name}.sceneweave`),Buffer.from(item.package,'base64'))
      await writeFile(info.outputPath(`${name}-whole.png`),Buffer.from(item.full,'base64'))
      await writeFile(info.outputPath(`${name}-close.png`),Buffer.from(item.close,'base64'))
      const {package:_package,full:_full,close:_close,...facts}=item
      await writeFile(info.outputPath(`${name}.json`),JSON.stringify(facts,null,2))
    }
  }
})

test('T1 manual preview cancellation, independent adoption, tree and coast edits survive cold storage, undo and complete dual4K export',async({page},info)=>{
  test.setTimeout(300000)
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message))
  await page.goto('/#workspace')
  await openWorkspaceModule(page, '生成')
  await openGenerationSettings(page)
  // The lightweight island recipe supplies generated trees for the movement check.
  await page.getByLabel('程序底图生成配方', { exact: true }).selectOption('lightweight')
  await openGenerationTask(page, '自然地形')
  await page.getByRole('button', { name: '选择岩岛地形', exact: true }).click()
  await page.getByRole('button',{name:'生成地形预览',exact:true}).click()
  await expect(page.getByRole('article',{name:'当前地形候选'})).toBeVisible({timeout:60000})
  await page.getByRole('button',{name:'取消当前地形候选',exact:true}).click()
  await expect(page.getByRole('article',{name:'当前地形候选'})).toHaveCount(0)
  await openGenerationTask(page, '自然地形')
  await page.getByRole('button',{name:'生成地形预览',exact:true}).click()
  await expect(page.getByRole('button',{name:'采用当前地形方案',exact:true})).toBeEnabled({timeout:60000})
  await page.getByRole('button',{name:'采用当前地形方案',exact:true}).click()
  await expect(page.locator('.asset-save')).toHaveText('已保存',{timeout:60000})
  const result=await page.evaluate(async()=>{
    const workspace=(Reflect.get(window,'__sceneweaveOutdoorDev') as Dev).workspace
    const runtimePath='/src/platform/browser/runtime.ts',projectPath='/src/application/workspace/project.ts',filePath='/src/shared/project/file.ts',renderPath='/src/platform/browser/render/renderer.ts',basePath='/src/shared/visual/base.ts',jsonPath='/src/shared/validation/json.ts',validatePath='/src/shared/project/validate.ts'
    const {projectRepository,validation}=await import(runtimePath) as typeof import('../src/platform/browser/runtime')
    const {toBundle,fromBundle}=await import(projectPath) as typeof import('../src/application/workspace/project')
    const {exportProject,importProject}=await import(filePath) as typeof import('../src/shared/project/file')
    const {exportPng}=await import(renderPath) as typeof import('../src/platform/browser/render/renderer')
    const {visualBase}=await import(basePath) as typeof import('../src/shared/visual/base')
    const contractsPath='/src/shared/terrain-generation/composition-contracts.ts'
    const {getLegacyGeneration}=await import(contractsPath) as typeof import('../src/shared/terrain-generation/composition-contracts')
    const {cloneJson}=await import(jsonPath) as typeof import('../src/shared/validation/json')
    const {projectContentHash}=await import(validatePath) as typeof import('../src/shared/project/validate')
    const geometryPath='/src/shared/geometry/geometry.ts'
    const {propFootprint,supportedPolygon}=await import(geometryPath) as typeof import('../src/shared/geometry/geometry')
    const original=workspace.getDocument()
    if(!original)throw new Error('The adopted island project is missing')
    const tree=Object.values(original.props).find(prop=>{
      if(!prop.definitionRef || !original.propDefinitions[prop.definitionRef.id]?.tags.includes('tree'))return false
      const moved={...prop,positionMm:{x:prop.positionMm.x+50,y:prop.positionMm.y}}
      return supportedPolygon(original,propFootprint(moved),prop.supportRef,prop.floorId)
    })
    if(!tree)throw new Error('The lightweight island must have a generated tree that can move 50 mm east within its support')
    const originalCurve=visualBase(original)?.boundaries['terrain-coast-curve']
    if(!originalCurve?.segments.length)throw new Error('The generated island shoreline curve is missing')
    await workspace.updateProp(tree.id,{positionMm:{x:tree.positionMm.x+50,y:tree.positionMm.y}})
    const curve=cloneJson(originalCurve)
    curve.segments[0].control1.y+=50
    await workspace.execute([{type:'upsertVisualBoundary',boundary:curve}]);await workspace.flush()
    workspace.undo()
    const undoneCurve=visualBase(workspace.getDocument()!)?.boundaries[curve.id]
    workspace.redo()
    await workspace.flush()
    const saved=toBundle(workspace.getState().project!).project
    const savedHash=projectContentHash(saved)
    const cold=await projectRepository.load(saved.document.sceneId)
    if(!cold)throw new Error('The edited island is missing from cold storage')
    const coldHash=projectContentHash(cold.project),coldEditable=await fromBundle(cold,validation)
    await workspace.openPersisted(coldEditable)
    const bytes=await exportProject(toBundle(workspace.getState().project!),validation),imported=await importProject(bytes,validation)
    const encode=(bytes:Uint8Array)=>{let value='';for(let i=0;i<bytes.length;i+=32768)value+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(value)}
    const pngs=[]
    for(const audience of ['gm','player'] as const){const blob=await exportPng(imported,{audience,longEdgePx:4096});pngs.push({audience,png:encode(new Uint8Array(await blob.arrayBuffer()))})}
    const generation=getLegacyGeneration(imported.project.document)!
    return {schemaVersion:imported.project.schemaVersion,savedHash,coldHash,contentHash:projectContentHash(imported.project),tree:imported.project.document.props[tree.id],originalTree:tree,
      originalCurve,undoneCurve,curve,importedCurve:visualBase(imported.project.document)?.boundaries[curve.id],
      ownership:generation.ownership,rules:generation.rules,checks:generation.checks,
      package:encode(bytes),pngs}
  })
  expect(result.schemaVersion).toBe(1);expect(result.tree.positionMm.x).toBe(result.originalTree.positionMm.x+50)
  expect(Object.values(result.ownership).some(row=>row.target.entityId===result.tree.id&&row.manualFields.includes('geometry'))).toBe(true)
  expect(Object.values(result.rules).every(rule=>rule.state==='paused')).toBe(true)
  expect(Object.values(result.checks).every(check=>check.state==='unchecked')).toBe(true)
  expect(result.undoneCurve).toEqual(result.originalCurve)
  expect(result.importedCurve).toEqual(result.curve)
  expect(result.coldHash).toBe(result.savedHash)
  expect(result.contentHash).toBe(result.savedHash)
  for(const png of result.pngs){
    const bytes=Buffer.from(png.png,'base64')
    expect(Math.max(bytes.readUInt32BE(16),bytes.readUInt32BE(20))).toBe(4096)
    await writeFile(info.outputPath(`edited-${png.audience}-4096.png`),bytes)
  }
  await writeFile(info.outputPath('edited.sceneweave'),Buffer.from(result.package,'base64'))
  expect(errors).toEqual([])
})
