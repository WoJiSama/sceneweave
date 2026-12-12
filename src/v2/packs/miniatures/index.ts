import { attachTokenKit, tokenSchema } from '@sceneweave/core'
import type { TokenDesign, TokenKit, TokenPart, TokenVector } from '@sceneweave/core'
import { elderMane, headKit } from './faces.js'
import { limbKit } from './limbs.js'
import { apron, armWrap, boot, club, cuff, greave, harness, hood, ironCap, mantle, riteMask, robe, shoulder, sleeve, staff, stoneGround } from './regalia.js'
import { flesh, form, node, oval, tip } from './sculpt.js'
import { createCrawler } from './crawler.js'
import { createBurrower, createSandworm } from './cavern.js'
import { blockStaffKit, createBlockPlayer } from './block-player.js'
import { createBlockBurrower } from './block-burrower.js'
export { attachCrawlerPart, crawlerKits, fitCrawlerSaddle, repeatCrawlerSegment } from './crawler.js'
export { blockBurrowerKits } from './block-burrower.js'
export { attachBlockPlayerPart, setPlayerSkinArms } from './block-player.js'
export { miniatureBaseDecorations, miniatureBasePresets } from './bases.js'

export const miniatureNames = { crawler: '岩甲兽', larva: '虫形胚子', burrower: '裂钳穴兽', sandworm: '盲脊沙虫',
  blockBurrower: '方块裂钳穴兽', blockPlayer: '方块人', ogre: '双头食人魔', shaman: '独眼萨满', blank: '人形胚子' }
export type MiniaturePreset = keyof typeof miniatureNames
const horn = node('horn', null, '弯角', 'detail', [78, 185, 1], [
  tip('bone', [0, 51, 0], [32, 76, 33], [0, 0, -16], -0.85),
])
const stair = node('rock', null, '断阶', 'scenery', [0, 60, 0], [
  form('box', 'stone', [0, 0, 0], [148, 60, 184], [0, 12, 0]),
  form('box', 'stone', [37, 86, -47], [95, 29, 113], [0, -7, 0]),
])
const relic = node('relic', null, '兽骨图腾', 'scenery', [0, 63, 0], [
  oval('bone', [0, 0, 0], [75, 62, 92]), ...[-1, 1].map(s => tip('bone', [s * 65, 33, -24], [21, 77, 25], [0, 0, -s * 43])),
  ...[-1, 1].map(s => oval('ink', [s * 29, 8, 75], [17, 19, 10])),
])
const mark = node('mark', null, '双线战纹', 'mark', [0, 8, 150], [])
const kitOf = (p: TokenPart): TokenKit => ({ name: p.name, parts: [p] })
export const miniatureKits: TokenKit[] = [headKit(), headKit(true), limbKit(true, 1), limbKit(false, 1),
  ...[horn, ...headKit().parts.filter(p => ['eye1', 'ear1', 'tusk1', 'nose'].includes(p.id)).map(p => ({ ...p, parent: null })),
    shoulder, sleeve, armWrap, cuff, apron, harness, hood, riteMask, mantle, robe, ironCap, elderMane, staff, club, greave, boot, mark, stair, relic, stoneGround()].map(kitOf)]
export const blockPlayerKits = [blockStaffKit, kitOf(stair), kitOf(stoneGround())]

export function dressMiniature(design: TokenDesign, outfit: 'warrior' | 'ogre' | 'shaman' = 'warrior') {
  const attach = (gear: TokenPart, parent: TokenPart) => {
    if (!design.parts.some(p => p.parent === parent.id && p.name === gear.name)) {
      const mirror = parent.name.startsWith('右')
      const id = attachTokenKit(design, kitOf(gear), parent.id, undefined, mirror)
      design.parts.find(p => p.id === id)!.scale = [...parent.scale]
    }
  }
  for (const p of [...design.parts]) {
    if (p.role === 'upperArm') {
      if (outfit === 'ogre' && p.name.startsWith('右')) attach(armWrap, p)
      else {
        attach(sleeve, p)
        if (outfit !== 'shaman') attach(shoulder, p)
      }
    }
    if (p.role === 'forearm') attach(cuff, p)
    if (p.role === 'shin') attach(greave, p)
    if (p.role === 'foot' && outfit === 'shaman') attach(boot, p)
    if (p.role === 'body' && outfit === 'shaman') attach(robe, p)
    if (p.role === 'body' && !design.parts.some(item => item.parent === p.id && item.name === robe.name)) attach(apron, p)
  }
  const chest = design.parts.filter(p => p.role === 'spine').at(-1)
  if (chest) attach(outfit === 'shaman' ? mantle : harness, chest)
}

export function createMiniature(preset: MiniaturePreset): TokenDesign {
  if (preset === 'crawler' || preset === 'larva') return createCrawler(preset === 'crawler')
  if (preset === 'burrower') return createBurrower()
  if (preset === 'sandworm') return createSandworm()
  if (preset === 'blockBurrower') return createBlockBurrower()
  if (preset === 'blockPlayer') return createBlockPlayer()
  const lean = preset === 'shaman', ogre = preset === 'ogre'
  const body = node('pelvis', null, '骨盆', 'body', [0, ogre ? 699 : 826, ogre ? -44 : 0], [flesh([0, 17, 0], [249, 170, 170], undefined, 0.28)])
  const waist = node('waist', 'pelvis', '腰椎', 'spine', [lean ? -24 : 0, ogre ? 163 : 195, -3], [
    flesh([0, 8, 0], [228, 177, 172], undefined, 0.24), flesh([0, -17, 71], [186, 138, 130], [-9,0,0], 0.25),
  ], 132)
  const chest = node('chest', 'waist', '胸椎', 'spine', [lean ? -21 : 0, ogre ? 251 : 281, ogre ? 19 : 0], [
    flesh([0, 19, -9], [ogre ? 399 : 326, 192, 170], undefined, 0.23),
    flesh([0, 123, -48], [ogre ? 361 : 279, 137, 162], [-11,0,0], 0.18),
  ], 147)
  for (const s of [-1, 1]) {
    chest.forms.push(flesh([s * 151, 54, 108], [168, 101, 112], [-13, s * 13, s * 8], 0.28),
      flesh([s * 194, 142, -15], [156, 97, 126], [-12, s * 11, -s * 19], 0.19))
    waist.forms.push(flesh([s * 139, 42, 50], [94, 159, 98], [0,s * 9,s * 17], 0.21))
  }
  if (lean) { body.scale = [0.77, 1, 0.83]; waist.scale = [0.65, 1.05, 0.73]; chest.scale = [0.76, 0.90, 0.82]; chest.rotation = [18,-6,6] }
  if (ogre) { waist.rotation = [8, 3, 3]; chest.rotation = [11, -6, -3] }
  const design: TokenDesign = {
    version: 1, parts: [body, waist, chest], activePose: 'standing',
    palette: { skin: lean ? '#797c69' : '#797e66', cloth: lean ? '#305755' : '#663932', leather: '#47342b', metal: '#495b60',
      bone: '#cbbc9b', wood: '#5c4334', stone: '#555c59', gold: '#ab8050', eye: lean ? '#c69148' : '#af9b73', ink: '#242320', warpaint: lean ? '#80a99b' : '#829da3' },
    base: 'round', footprintMm: 1500, poses: [{ id: 'standing', name: '站立', turns: {}, targets: {} }],
  }
  for (const s of [1, -1]) {
    attachTokenKit(design, limbKit(false, s, ogre), body.id)
    attachTokenKit(design, limbKit(true, s, ogre), chest.id)
  }
  if (lean || preset === 'blank') attachTokenKit(design, headKit(lean), chest.id)
  else for (const s of [1, -1]) {
    const root = attachTokenKit(design, headKit(false, s < 0), chest.id, [s * 153, s > 0 ? 150 : 169, s > 0 ? 47 : -15])
    const neck = design.parts.find(p => p.id === root)!
    neck.name = s === 1 ? '左颈' : '右颈'
    neck.rotation[2] = -s * (s > 0 ? 16 : 23)
    const head = design.parts.find(p => p.parent === root && p.role === 'head')!
    head.name = s === 1 ? '左头' : '右头'
    head.scale = s > 0 ? [1.04, 1.02, 1] : [0.90, 1.07, 0.97]
    if (s > 0) attachTokenKit(design, kitOf(ironCap), head.id)
    else attachTokenKit(design, kitOf(horn), head.id, [-91, 171, -21], true)
  }
  if (preset !== 'blank') {
    if (lean) {
      for (const p of design.parts.filter(p => ['upperArm', 'forearm', 'hand', 'thigh', 'shin', 'foot'].includes(p.role))) p.scale = [0.84, 1, 0.84]
    }
    dressMiniature(design, lean ? 'shaman' : 'ogre')
    const hand = design.parts.find(p => p.name === '左手')!
    const weapon = attachTokenKit(design, kitOf(lean ? staff : club), hand.id)
    design.parts.find(p => p.id === weapon)!.rotation = lean ? [7, 0, -12] : [2, 0, -4]
    const face = design.parts.find(p => p.role === 'head')!
    if (lean) {
      attachTokenKit(design, kitOf(hood), face.id)
      attachTokenKit(design, kitOf(riteMask), face.id)
    }
    attachTokenKit(design, kitOf(mark), face.id, [-71, 42, 144])
    attachTokenKit(design, kitOf(stoneGround()), body.id)
    const pose = design.poses[0]
    const turns: Record<string, TokenVector> = lean ? {
      '头部': [-4,21,-6], '左上臂': [-17, 0, 15], '左前臂': [-22,-6,5], '左手':[15,0,-9],
      '右上臂': [-46,32,-71], '右前臂': [-40,24,27], '右手': [20,-31,-18],
    } : {
      '左头': [-3,17,12], '右头': [-17,-26,-12], '左上臂': [-35,-10,26], '左前臂': [-37,16,14], '左手': [18,-14,-68],
      '右上臂': [6, 4,-19], '右前臂': [-39,12,-12], '右手': [11,24,-7],
    }
    for (const p of design.parts) {
      if (turns[p.name]) pose.turns[p.id] = turns[p.name]
      if (ogre && p.role === 'foot') pose.targets[p.id] = p.name === '左脚' ? [319, 92, -156] : [-299, 92, 139]
    }
  }
  return tokenSchema.parse(design)
}
