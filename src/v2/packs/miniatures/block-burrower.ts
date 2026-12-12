import { attachTokenKit, tokenSchema } from '@sceneweave/core'
import type { TokenDesign, TokenKit, TokenPaint, TokenPart, TokenVector } from '@sceneweave/core'
import { form, node } from './sculpt.js'

const block = (paint: TokenPaint, at: TokenVector, radii: TokenVector, rotation?: TokenVector) => form('cuboid', paint, at, radii, rotation)
const kit = (part: TokenPart): TokenKit => ({ name: part.name, parts: [part] })

const breast = node('block-segment', null, '方岩体节', 'segment', [0, 12, 257], [
  block('skin', [0, -8, 0], [252, 94, 175]),
  block('shell', [0, 48, -31], [296, 71, 118]),
  block('shell', [0, 92, -8], [248, 48, 150]),
  block('metal', [0, 124, 46], [207, 24, 104]),
  ...[-1, 1].map(s => block('leather', [s * 269, 26, 58], [36, 37, 75])),
])
export const blockSegmentKit = kit(breast)

const crest = node('offset-plates', null, '阶梯背甲', 'gear', [0, 126, -38], [
  block('metal', [0, 7, -11], [215, 30, 137]),
  block('shell', [-56, 35, 16], [144, 23, 102]),
  block('shell', [94, 33, -62], [108, 20, 51]),
  block('bone', [-147, 55, -42], [42, 7, 23]),
  block('warpaint', [-55, 58, 79], [61, 5, 15]),
  block('warpaint', [51, 53, -76], [56, 5, 11]),
])
const head = node('block-head', null, '棱壳掘首', 'head', [0, -20, 201], [
  block('skin', [0, -9, 9], [175, 71, 144]),
  block('shell', [0, 38, 22], [194, 38, 129]),
  block('metal', [0, 74, 14], [157, 19, 103]),
  block('ink', [0, -4, 140], [144, 26, 22]),
  ...[-1, 1].flatMap(s => [
    block('gold', [s * 109, 1, 165], [29, 12, 5]),
    block('bone', [s * 92, -48, 155], [44, 19, 35], [-10, s * 13, 0]),
  ]),
])

function claw(side: 1 | -1) {
  const left = side === 1
  const p = (x: number, y: number, z: number): TokenVector => [side * x, y, z]
  const part = node(left ? 'block-crush' : 'block-shear', null, left ? '左方钳（大）' : '右方钳（小）', 'detail', p(240, -6, 47), [
    block('leather', p(65, -15, 43), [106, 51, 63], [0, -side * 24, 0]),
    block('shell', p(144, -1, 115), [101, 57, 97], [0, -side * 15, 0]),
    block('metal', p(154, 47, 109), [76, 23, 76], [0, -side * 15, 0]),
    block('shell', p(224, -3, 207), [53, 50, 110], [0, side * 14, 0]),
    block('shell', p(230, -1, 304), [48, 44, 54], [0, -side * 22, 0]),
    block('bone', p(204, 1, 348), [48, 32, 26], [0, -side * 38, 0]),
    block('shell', p(85, -11, 213), [47, 42, 88], [0, -side * 10, 0]),
    block('bone', p(95, -8, 302), [36, 32, 50], [0, side * 18, 0]),
    block('bone', p(206, 31, 216), [19, 8, 22]),
    block('warpaint', p(150, 71, 78), [44, 4, 13], [0, -side * 15, 0]),
  ])
  if (!left) part.scale = [.71, .78, .75]
  return kit(part)
}

const foot = kit(node('block-digger-foot', null, '左方岩掘足', 'leg', [236, -14, 0], [
  block('leather', [52, -14, 0], [64, 43, 40], [0, 0, -17]),
  block('shell', [110, -44, -8], [65, 40, 43], [0, 10, -28]),
  block('metal', [150, -83, 3], [44, 47, 39], [0, 0, -23]),
  block('shell', [183, -111, 23], [57, 28, 58]),
  ...[-1, 0, 1].map(i => block('bone', [183 + i * 33, -115, 82 - Math.abs(i) * 9], [12, 14, 28])),
]))
const major = claw(1), minor = claw(-1)
export const blockBurrowerKits = [blockSegmentKit, foot, kit(head), kit(crest), major, minor]

export function createBlockBurrower(): TokenDesign {
  const body = node('block-abdomen', null, '方岩腹甲', 'body', [0, 161, -250], [
    block('skin', [0, -17, 0], [230, 93, 178]),
    block('shell', [0, 39, -39], [262, 61, 144]),
    block('metal', [0, 78, -38], [214, 49, 159]),
    block('shell', [0, 111, -78], [171, 28, 116]),
    block('warpaint', [5, 136, -69], [132, 6, 26]),
  ])
  const design: TokenDesign = {
    version: 1, style: 'block', bodyPlan: 'segmented', parts: [body], base: 'round', footprintMm: 1670, activePose: 'dig',
    palette: { skin: '#383b39', leather: '#4e3930', shell: '#69615a', metal: '#716b60', bone: '#cbb78b',
      wood: '#634b39', cloth: '#515048', stone: '#555951', gold: '#e3a455', eye: '#d4a56b', ink: '#222426', warpaint: '#a5805b' },
    poses: [{ id: 'dig', name: '伏地掘行', turns: {}, targets: {} }, { id: 'raise', name: '抬钳戒备', turns: {}, targets: {} }],
  }
  const chest = attachTokenKit(design, blockSegmentKit, body.id)
  const snout = attachTokenKit(design, kit(head), chest)
  attachTokenKit(design, kit(crest), chest)
  const large = attachTokenKit(design, major, chest)
  const small = attachTokenKit(design, minor, chest, [-264, -6, 93])
  for (const side of [1, -1]) {
    const positions: [string, number, number, number][] = [[body.id, 204, -126, 27], [body.id, 227, 10, 6], [chest, 262, -85, -19]]
    for (const [parent, x, z, yaw] of positions) {
      const id = attachTokenKit(design, foot, parent, [side * x, -14, z], side < 0)
      design.poses[0].turns[id] = [0, side * yaw, 0]
    }
  }
  Object.assign(design.poses[0].turns, { [large]: [-2, 8, 0], [small]: [0, -16, 0] })
  design.poses[1].turns = { ...design.poses[0].turns, [chest]: [-3, 6, 0], [snout]: [-9, 4, 0],
    [large]: [-43, 2, -24], [small]: [5, -24, 10] }
  return tokenSchema.parse(design)
}
