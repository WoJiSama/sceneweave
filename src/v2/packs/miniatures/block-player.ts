import { attachTokenKit, tokenSchema } from '@sceneweave/core'
import type { TokenDesign, TokenForm, TokenKit, TokenPaint, TokenPart, TokenSkinArms, TokenVector } from '@sceneweave/core'
import { form, node } from './sculpt.js'

const texelMm = 56
const sleeveFamily = 'player-skin-arm'
const cube = (paint: TokenPaint, at: TokenVector, radii: TokenVector, rotation?: TokenVector) => form('cuboid', paint, at, radii, rotation)

function skinLayers(paint: TokenPaint, at: TokenVector, size: TokenVector, base: [number, number], overlay: [number, number], inflate = 14): TokenForm[] {
  const radii = size.map(texels => texels * texelMm / 2) as TokenVector
  return [
    { ...cube(paint, at, radii), atlas: { origin: base, size: [...size] } },
    { ...cube(paint, at, radii.map(radius => radius + inflate) as TokenVector), atlas: { origin: overlay, size: [...size], cutout: true } },
  ]
}

const staff = node('block-staff', null, '方块法杖', 'gear', [0, -20, 112], [
  cube('wood', [0, 52, 0], [24, 310, 24]),
  cube('leather', [0, -43, 0], [30, 52, 30]),
  cube('metal', [0, 302, 0], [36, 22, 36]),
  cube('gold', [0, 356, 0], [58, 20, 58]),
  cube('warpaint', [0, 417, 0], [48, 59, 48], [0, 0, 17]),
  cube('bone', [9, 460, 13], [21, 24, 22], [0, 0, 17]),
])
export const blockStaffKit: TokenKit = { name: staff.name, parts: [staff] }

export function setPlayerSkinArms(design: TokenDesign, arms: TokenSkinArms) {
  const skin = design.playerSkin
  if (!skin) return
  skin.arms = arms
  const width = arms === 'slim' ? 3 : 4
  for (const part of design.parts.filter(p => p.kitFamily === sleeveFamily)) {
    const current = part.forms.find(f => f.atlas)?.atlas?.size[0]
    if (!current || current === width) continue
    const delta = (width - current) * texelMm / 2
    part.at[0] += Math.sign(part.at[0]) * delta
    for (const f of part.forms) if (f.atlas) {
      f.radii[0] += delta
      f.atlas.size[0] = width
    }
  }
}

export function attachBlockPlayerPart(design: TokenDesign, kit: TokenKit, parent: TokenPart, at?: TokenVector) {
  const id = attachTokenKit(design, kit, parent.id, at)
  if (design.playerSkin) setPlayerSkinArms(design, design.playerSkin.arms)
  return id
}

export function createBlockPlayer(): TokenDesign {
  const body = node('body', null, '躯干', 'body', [0, 686, 0], skinLayers('cloth', [0, 336, 0], [8, 12, 4], [16, 16], [16, 32]))
  const head = node('head', body.id, '头部', 'head', [0, 686, 0], skinLayers('skin', [0, 224, 0], [8, 8, 8], [0, 0], [32, 0], 28))
  const parts = [body, head]
  for (const side of ['right', 'left'] as const) {
    const left = side === 'left', sign = left ? 1 : -1, name = left ? '左' : '右'
    const arm = node(side + '-arm', body.id, name + '手臂', 'upperArm', [sign * 350, 616, 0],
      skinLayers('cloth', [0, -280, 0], [4, 12, 4], left ? [32, 48] : [40, 16], left ? [48, 48] : [40, 32]))
    arm.kitFamily = sleeveFamily
    const hand = node(side + '-grip', arm.id, name + '手挂点', 'detail', [0, -542, 0], [])
    const leg = node(side + '-leg', body.id, name + '腿', 'thigh', [sign * 117, 0, 0],
      skinLayers('leather', [0, -336, 0], [4, 12, 4], left ? [16, 48] : [0, 16], left ? [0, 48] : [0, 32]))
    parts.push(arm, hand, leg)
  }
  const design: TokenDesign = {
    version: 1, style: 'block', playerSkin: { assetId: 'player-skin', arms: 'classic', sample: true }, parts,
    palette: { skin: '#b9825d', shell: '#605c4d', cloth: '#546768', leather: '#47352e', metal: '#535b60',
      bone: '#dfdbc3', wood: '#714e32', stone: '#525950', gold: '#b88143', eye: '#dadcce', ink: '#24292a', warpaint: '#418d81' },
    base: 'none', footprintMm: 1200, activePose: 'standing',
    poses: [
      { id: 'standing', name: '立定', turns: {}, targets: {} },
      { id: 'guide', name: '举杖照路', turns: {
        head: [-9, -17, -3], 'right-arm': [-69, 3, -22], 'right-grip': [51, 0, 14],
        'left-arm': [12, 3, 11], 'right-leg': [-10, 0, -4], 'left-leg': [12, 0, 3],
      }, targets: {} },
    ],
  }
  attachTokenKit(design, blockStaffKit, 'right-grip')
  return tokenSchema.parse(design)
}
