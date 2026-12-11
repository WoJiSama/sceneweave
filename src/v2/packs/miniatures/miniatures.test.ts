import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { attachTokenKit, collectTokenKit, createBlankWorld, editableTokenPose, editToken, ExtensionRegistry, filterWorldForAudience,
  MINIATURE_ID, removeTokenBranch, removeTokenSegment, tokenDescriptor, tokenKitSchema, tokenSchema, WorldStore } from '@sceneweave/core'
import { createMiniatureLibrary, exportProjectArchiveV2, importProjectArchiveV2 } from '@sceneweave/storage'
import { attachCrawlerPart, crawlerKits, createMiniature, dressMiniature, fitCrawlerSaddle, miniatureKits, repeatCrawlerSegment } from './index.js'

describe('editable miniatures', () => {
  it('keeps cave jaws independently scalable and exports every cave component as a reusable kit', () => {
    const burrower = createMiniature('burrower'), worm = createMiniature('sandworm')
    expect(burrower.bodyPlan).toBe('segmented')
    expect(worm.bodyPlan).toBe('segmented')
    const major = burrower.parts.find(p => p.name === '左裂钳（大）')!
    const minor = burrower.parts.find(p => p.name === '右裂钳（小）')!
    expect(major.parent).toBe(minor.parent)
    expect(major.at[0]).toBeGreaterThan(0)
    expect(minor.at[0]).toBeLessThan(0)
    expect(burrower.poses[1].turns[major.id][0]).toBeLessThan(-30)
    const larger = editToken(burrower, d => { d.parts.find(p => p.id === major.id)!.scale[0] = 1.35 })
    expect(larger.parts.find(p => p.id === minor.id)).toEqual(minor)
    const mouth = worm.parts.find(p => p.role === 'head')!
    const lobes = worm.parts.filter(p => p.parent === mouth.id && p.name.endsWith('颚瓣'))
    expect(lobes).toHaveLength(3)
    expect(lobes.every(p => worm.poses[1].turns[p.id])).toBe(true)
    expect(worm.parts.flatMap(p => p.forms).some(f => f.paint === 'eye')).toBe(false)
    const draft = createMiniature('larva')
    for (const item of crawlerKits.slice(-9)) {
      expect(tokenKitSchema.parse(item)).toEqual(item)
      const newId = attachCrawlerPart(draft, item, draft.parts[0])
      const newPart = draft.parts.find(p => p.id === newId)!
      expect(newPart.parent).toBe(draft.parts[0].id)
      expect(newPart.forms).toEqual(item.parts[0].forms)
    }
    expect(tokenSchema.parse(draft)).toEqual(draft)
  })
  it('inserts a plated segment with its own legs and accessory poses, then contracts the same chain', () => {
    const d = createMiniature('crawler'), middle = d.parts.find(p => p.name === '中体节')!
    const front = d.parts.find(p => p.name === '前体节')!
    const saddle = fitCrawlerSaddle(d,middle)
    d.parts.find(p => p.id === saddle)!.name = '邮袋'
    expect(fitCrawlerSaddle(d,middle)).toBe(saddle)
    d.poses[1].turns[saddle] = [5,7,-8]
    const before = tokenSchema.parse(d)
    const id = repeatCrawlerSegment(d,middle)
    const children = d.parts.filter(p => p.parent === id)
    expect(children.filter(p => p.role === 'leg')).toHaveLength(2)
    const copiedSaddle = children.find(p => p.name === '邮袋')!
    expect(copiedSaddle.id).not.toBe(saddle)
    expect(d.poses[1].turns[copiedSaddle.id]).toEqual([5,7,-8])
    expect(front.parent).toBe(id)
    expect(tokenSchema.parse(d)).toEqual(d)
    removeTokenSegment(d,id)
    expect(d).toEqual(before)
  })
  it('fits the same spike on a head, a back plate and a tail, and can regrow a stripped body', () => {
    const d = createMiniature('larva')
    const spike = crawlerKits.find(k => k.name === '分叉棘')!
    for (const role of ['head','segment','tail']) {
      const p = d.parts.find(p => p.role === role)!
      const id = attachCrawlerPart(d,spike,p)
      const item = d.parts.find(x => x.id === id)!
      expect(item.parent).toBe(p.id)
      expect(Math.sign(item.rotation[0])).toBe(role === 'head' ? 1 : -1)
    }
    for (const p of d.parts.filter(p => p.role === 'segment')) removeTokenSegment(d,p.id)
    expect(d.parts.find(p => p.role === 'head')!.parent).toBe(d.parts[0].id)
    const added = repeatCrawlerSegment(d,d.parts[0])
    expect(d.parts.find(p => p.role === 'head')!.parent).toBe(added)
    expect(tokenSchema.parse(d)).toEqual(d)
    expect(createMiniature('ogre').palette.shell).toBeUndefined()
  })
  it('keeps two independent head branches and original geometry through a project archive and undo', () => {
    const design = createMiniature('ogre'), left = design.parts.find(p => p.name === '左颈')!, right = design.parts.find(p => p.name === '右颈')!
    const registry = new ExtensionRegistry()
    registry.register(tokenDescriptor)
    const store = new WorldStore({ ...createBlankWorld(), packId: 'miniatures', extensions: { [MINIATURE_ID]: design } }, registry)
    const updated = editToken(design, d => {
      d.parts.find(p => p.id === left.id)!.scale[1] = 1.35
      const pose = editableTokenPose(d)
      pose.turns[left.id] = [28, -18, 1]; pose.turns[right.id] = [-5, 54, 2]
    })
    expect(store.setExtensionData(MINIATURE_ID, updated)).toBe(true)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().extensions![MINIATURE_ID]).toEqual(design)
    expect(store.redo()).toBe(true)
    const restored = importProjectArchiveV2(exportProjectArchiveV2(store.getSnapshot()))
    expect(tokenSchema.parse(restored.extensions![MINIATURE_ID])).toEqual(updated)
    expect(filterWorldForAudience(restored, 'player').extensions?.[MINIATURE_ID]).toBeUndefined()
    expect(updated.poses[0]).toEqual(design.poses[0])
  })
  it('copies complete editable subtrees, mirrors relative transforms and prunes deleted pose references', () => {
    const d = createMiniature('blank')
    const head = d.parts.find(p => p.role === 'head')!
    const horn = miniatureKits.find(k => k.name === '弯角')!
    const id = attachTokenKit(d, horn, head.id)
    attachTokenKit(d, horn, id, [20, 55, 0])
    const kit = collectTokenKit(d.parts, id)
    const mirrored = attachTokenKit(d, kit, head.id, undefined, true)
    const branch = collectTokenKit(d.parts, mirrored)
    expect(branch.parts[0].at[0]).toEqual(-kit.parts[0].at[0])
    expect(branch.parts[1].parent).toEqual(mirrored)
    expect(branch.parts[1].at[0]).toBe(-20)
    expect(branch.parts[0].forms[0].bend).toBe(-kit.parts[0].forms[0].bend!)
    editableTokenPose(d).turns[mirrored] = [14, 0, 0]
    removeTokenBranch(d, mirrored)
    expect(tokenSchema.parse(d).parts.some(p => p.parent === id)).toBe(true)
    expect(Object.hasOwn(d.poses.at(-1)!.turns, mirrored)).toBe(false)
  })
  it('reuses a stored shoulder on another body and applying a suit twice is idempotent', async () => {
    const ogre = createMiniature('ogre'), shaman = createMiniature('shaman')
    const plate = ogre.parts.find(p => p.name === '纹章骨肩甲')!
    const first = createMiniatureLibrary()
    const saved = await first.add(collectTokenKit(ogre.parts, plate.id))
    first.close()
    const reopened = createMiniatureLibrary()
    try {
      const kit = (await reopened.list()).find(k => k.id === saved.id)!.kit
      const id = attachTokenKit(shaman, kit, shaman.parts.find(p => p.name === '右上臂')!.id)
      expect(shaman.parts.find(p => p.id === id)!.forms).toEqual(plate.forms)
      dressMiniature(shaman)
      const count = shaman.parts.length
      dressMiniature(shaman)
      expect(shaman.parts).toHaveLength(count)
      expect(tokenSchema.parse(shaman)).toEqual(shaman)
    } finally { reopened.close() }
  })
  it('rejects broken joint references and cycles before rendering a stored project', () => {
    const d = createMiniature('shaman')
    expect(() => editToken(d, draft => { draft.parts[1].parent = draft.parts[1].id })).toThrow()
    expect(() => editToken(d, draft => { draft.poses[0].targets.missing = [0, 0, 0] })).toThrow()
    expect(() => editToken(d, draft => { draft.parts[0].scale[0] = 0 })).toThrow()
    expect(() => editToken(d, draft => { draft.parts[0].at[0] = 1.5 })).toThrow()
  })
})
